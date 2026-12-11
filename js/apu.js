// Pulse duty waveforms: 12.5%, 25%, 50%, 75%
const DUTY_TABLE = [
    [0, 0, 0, 0, 0, 0, 0, 1],
    [1, 0, 0, 0, 0, 0, 0, 1],
    [1, 0, 0, 0, 0, 1, 1, 1],
    [0, 1, 1, 1, 1, 1, 1, 0]
];

const MAX_RATE_ADJ = 0.005;     // dynamic rate control limit (+-0.5 %)
const WORKLET_RING_FRAMES = 8192; // must match audio-worklet.js

// DMG wave-channel quirks, in APU cycles as seen by readByte/writeByte (the APU is
// stepped after each instruction, so an access sees the state at the start of its
// instruction; trigger writes are shifted the same way, so relative timing holds).
// Both are pinned down by blargg dmg_sound 09/10/12 (neighbouring values fail).
// Exact only when the trigger and the access use instructions whose memory
// access falls in the same M-cycle (the tests use LDH for both).
const WAVE_DMG_ACCESS_WINDOW = 2; // wave RAM reachable only right after a sample read (age < 2)
const WAVE_CORRUPT_MIN = 1;       // retrigger corrupts wave RAM if MIN < timer <= MAX,
const WAVE_CORRUPT_MAX = 3;       // i.e. the next sample read is 2-3 cycles away

export class APU {
    constructor() {
        this.ctx = null;
        this.enabled = false;

        // Hardware model for model-specific APU quirks (power-off length counters,
        // wave RAM access while playing, DMG wave retrigger corruption).
        // Set apu.cgbMode explicitly, or set apu.mmu (anything with a boolean
        // cgbMode) and reset()/load() pick it up. Unknown -> CGB behaviour (no
        // DMG-only quirks).
        this.cgbMode = true;
        this.mmu = null;

        // Audio Registers
        this.nr10 = 0; this.nr11 = 0; this.nr12 = 0; this.nr13 = 0; this.nr14 = 0;
        this.nr21 = 0; this.nr22 = 0; this.nr23 = 0; this.nr24 = 0;
        this.nr30 = 0; this.nr31 = 0; this.nr32 = 0; this.nr33 = 0; this.nr34 = 0;
        this.nr41 = 0; this.nr42 = 0; this.nr43 = 0; this.nr44 = 0;
        this.nr50 = 0; this.nr51 = 0; this.nr52 = 0;

        // Internal State
        this.leftEn = [false, false, false, false];
        this.rightEn = [false, false, false, false];
        this.leftMask = 0;  // bit i set = channel i+1 routed left (mirrors leftEn)
        this.rightMask = 0;

        // Frame Sequencer
        this.fsTimer = 0;
        this.fsStep = 0;

        // Channels
        this.ch1 = new PulseChannel(1);
        this.ch2 = new PulseChannel(2);
        this.ch3 = new WaveChannel();
        this.ch4 = new NoiseChannel();

        // Sample Generation
        this.sampleRate = 44100;
        this.baseCyclesPerSample = 4194304 / this.sampleRate;
        this.cyclesPerSample = this.baseCyclesPerSample; // after rate control (+-0.5 %)
        this.speed = 1;                                   // emulation speed multiplier
        this.sampleInterval = this.cyclesPerSample;       // cycles per output sample = cyclesPerSample * speed
        this.sampleTimer = 0;

        // Dynamic rate control
        this.rateAdj = 0;                 // current relative adjustment, |rateAdj| <= MAX_RATE_ADJ
        this.targetFrames = Math.round(this.sampleRate * 0.05);
        this.fillFrames = 0;              // last reported worklet fill (frames)
        this.fillKnown = false;
        this.underruns = 0;

        // Accumulators for Oversampling (Boxcar Filter)
        this.accum1 = 0;
        this.accum2 = 0;
        this.accum3 = 0;
        this.accum4 = 0;
        this.accumCount = 0;

        // DC blocker state
        this.leftHP = 0;
        this.rightHP = 0;
        this.prevLeft = 0;
        this.prevRight = 0;
        this.lastOutL = 0;
        this.lastOutR = 0;

        // Ring Buffer (Fixed Size, Float32)
        // Used when no worklet is attached (Node tests, ScriptProcessor fallback).
        // Size must be a power of two (index masking).
        this.ringSize = 32768;
        this.ringMask = this.ringSize - 1;
        this.ringBuffer = new Float32Array(this.ringSize);
        this.head = 0; // Write index
        this.tail = 0; // Read index
        this.count = 0; // Available samples (pairs)

        // Output routing: 'ring' (internal ring: tests / ScriptProcessor),
        // 'pending' (AudioContext exists, worklet loading: samples discarded),
        // 'worklet' (samples batched and posted to this.port)
        this.mode = 'ring';
        this.port = null;
        this.batchFrames = 512;
        this.batch = null;
        this.batchLen = 0; // floats used in batch

        // Web Audio
        this.node = null;
        this.masterGain = null;
    }

    init() {
        if (this.ctx) return;
        if (typeof window === 'undefined') return;
        const AudioContext = window.AudioContext || window.webkitAudioContext;
        if (!AudioContext) return;

        let ctx;
        try {
            ctx = new AudioContext({ latencyHint: 'interactive' });
        } catch (e) {
            ctx = new AudioContext();
        }
        this.ctx = ctx;
        this.sampleRate = ctx.sampleRate;
        this.baseCyclesPerSample = 4194304 / this.sampleRate;
        this.targetFrames = Math.round(this.sampleRate * 0.05);
        this.applyRate();

        this.masterGain = ctx.createGain();
        this.masterGain.gain.value = 0.5;
        this.masterGain.connect(ctx.destination);

        // Drop stale audio whenever the context starts/stops running
        ctx.onstatechange = () => this.flush();

        if (ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
            this.mode = 'pending'; // discard samples until the worklet is ready
            let url;
            try {
                url = new URL('./audio-worklet.js', import.meta.url).href;
            } catch (e) {
                url = null;
            }
            if (url) {
                ctx.audioWorklet.addModule(url).then(() => {
                    if (this.ctx === ctx && this.mode === 'pending') this.startWorklet();
                }).catch(() => {
                    if (this.ctx === ctx && this.mode === 'pending') this.startScriptProcessor();
                });
            } else {
                this.startScriptProcessor();
            }
        } else {
            this.startScriptProcessor();
        }
    }

    startWorklet() {
        try {
            const node = new AudioWorkletNode(this.ctx, 'gb-audio', {
                numberOfInputs: 0,
                numberOfOutputs: 1,
                outputChannelCount: [2]
            });
            node.onprocessorerror = () => {
                if (this.node !== node) return;
                try { node.disconnect(); } catch (e) { /* ignore */ }
                this.detachPort();
                this.startScriptProcessor();
            };
            node.connect(this.masterGain);
            this.node = node;
            this.attachPort(node.port);
        } catch (e) {
            this.startScriptProcessor();
        }
    }

    startScriptProcessor() {
        this.detachPort();
        this.node = this.ctx.createScriptProcessor(4096, 0, 2);
        this.node.onaudioprocess = (e) => this.fillBuffer(e);
        this.node.connect(this.masterGain);
        // Ring-based path: fill is sampled after each 4096-frame callback, so aim lower
        this.targetFrames = 2048;
        this.mode = 'ring';
        this.flush();
    }

    // Attach a message sink (the AudioWorkletNode's port, or a mock in tests).
    // APU -> worklet: {type:'samples', data:Float32Array (interleaved L,R)} (buffer transferred)
    //                 {type:'flush'}
    // worklet -> APU: {type:'fill', frames, underruns}
    attachPort(port) {
        this.port = port;
        this.mode = 'worklet';
        port.onmessage = (e) => this.onPortMessage(e.data);
        this.targetFrames = Math.round(this.sampleRate * 0.05);
        this.flush();
    }

    detachPort() {
        if (this.port) this.port.onmessage = null;
        this.port = null;
        if (this.mode === 'worklet') this.mode = 'ring';
        this.batch = null;
        this.batchLen = 0;
    }

    onPortMessage(msg) {
        if (msg && msg.type === 'fill') {
            this.underruns = msg.underruns | 0;
            this.fillFrames = msg.frames;
            this.fillKnown = true;
            this.updateRate(msg.frames + (this.batchLen >> 1));
        }
    }

    // Proportional rate controller. Fill above target -> produce samples more
    // slowly (larger cycles/sample), below target -> faster. Max +-0.5 %.
    updateRate(fillFrames) {
        const err = (fillFrames - this.targetFrames) / this.targetFrames;
        let desired = err * 0.01;
        if (desired > MAX_RATE_ADJ) desired = MAX_RATE_ADJ;
        else if (desired < -MAX_RATE_ADJ) desired = -MAX_RATE_ADJ;
        let adj = this.rateAdj + (desired - this.rateAdj) * 0.2;
        if (adj > MAX_RATE_ADJ) adj = MAX_RATE_ADJ;
        else if (adj < -MAX_RATE_ADJ) adj = -MAX_RATE_ADJ;
        this.rateAdj = adj;
        this.applyRate();
    }

    applyRate() {
        this.cyclesPerSample = this.baseCyclesPerSample * (1 + this.rateAdj);
        this.sampleInterval = this.cyclesPerSample * this.speed;
    }

    // Emulation speed multiplier (turbo). Output stays at the real sample rate,
    // so one sample is produced per cyclesPerSample * mult emulated cycles.
    setSpeed(mult) {
        mult = Number(mult);
        if (!(mult > 0) || !isFinite(mult)) mult = 1;
        if (mult === this.speed) return;
        this.speed = mult;
        this.applyRate();
        this.flush();
    }

    // Drop all buffered audio and reset the rate controller.
    flush() {
        this.head = 0;
        this.tail = 0;
        this.count = 0;
        this.batchLen = 0;
        this.rateAdj = 0;
        this.fillKnown = false;
        this.fillFrames = 0;
        this.sampleTimer = 0;
        this.accum1 = 0; this.accum2 = 0; this.accum3 = 0; this.accum4 = 0;
        this.accumCount = 0;
        this.applyRate();
        if (this.port) this.port.postMessage({ type: 'flush' });
    }

    updateMasks() {
        let l = 0, r = 0;
        for (let i = 0; i < 4; i++) {
            if (this.leftEn[i]) l |= 1 << i;
            if (this.rightEn[i]) r |= 1 << i;
        }
        this.leftMask = l;
        this.rightMask = r;
    }

    setMasterVolume(val) {
        if (this.masterGain) this.masterGain.gain.value = val;
    }

    syncModel() {
        const m = this.mmu;
        if (m && typeof m.cgbHardware === 'boolean') this.cgbMode = m.cgbHardware;
        else if (m && typeof m.cgbMode === 'boolean') this.cgbMode = m.cgbMode;
    }

    // Zeroes all NRxx registers, channel state and output routing.
    // Wave RAM is deliberately left untouched. Length counters are left alone
    // (power-off on DMG keeps them; callers reset them where needed).
    clearRegisters() {
        this.nr10 = 0; this.nr11 = 0; this.nr12 = 0; this.nr13 = 0; this.nr14 = 0;
        this.nr21 = 0; this.nr22 = 0; this.nr23 = 0; this.nr24 = 0;
        this.nr30 = 0; this.nr31 = 0; this.nr32 = 0; this.nr33 = 0; this.nr34 = 0;
        this.nr41 = 0; this.nr42 = 0; this.nr43 = 0; this.nr44 = 0;
        this.nr50 = 0; this.nr51 = 0; this.nr52 = 0;

        this.leftEn = [false, false, false, false];
        this.rightEn = [false, false, false, false];
        this.leftMask = 0;
        this.rightMask = 0;

        this.ch1.reset();
        this.ch2.reset();
        this.ch3.reset();
        this.ch4.reset();
    }

    resetLengths(pulse, wave) {
        this.ch1.len = pulse; this.ch2.len = pulse; this.ch3.len = wave; this.ch4.len = pulse;
    }

    reset() {
        this.syncModel();
        this.clearRegisters();
        this.resetLengths(0, 0);

        // The frame sequencer is clocked by DIV; the DIV counter starts at 0 in
        // io.reset(), so starting this timer at 0 keeps them in phase.
        this.fsTimer = 0;
        this.fsStep = 0;
        this.enabled = true;

        // Clear buffers, accumulators and rate controller
        this.flush();

        this.leftHP = 0;
        this.rightHP = 0;
        this.prevLeft = 0;
        this.prevRight = 0;

        this.setPostBootState();
    }

    // Register state the boot ROM leaves behind (its chime ran on channel 1, which is
    // still enabled with the envelope decayed to 0): NR11=80 NR12=F3 NR50=77 NR51=F3 NR52=F1.
    setPostBootState() {
        this.writeByte(0xFF26, 0x80);
        this.writeByte(0xFF11, 0x80);
        this.writeByte(0xFF12, 0xF3);
        this.writeByte(0xFF24, 0x77);
        this.writeByte(0xFF25, 0xF3);
        const ch1 = this.ch1;
        ch1.enabled = true;
        ch1.vol = 0;
        ch1.envRunning = false;
    }

    step(cycles) {
        // Large steps (HALT fast-forward passes hundreds of cycles at once) must be
        // split: the sampler below averages everything accumulated in one call into
        // a single sample, so a step spanning several output samples would emit one
        // real sample followed by zeros (audible as rattling). 16 cycles is shorter
        // than one output sample at any realistic sample rate.
        while (cycles > 16) {
            this.step(16);
            cycles -= 16;
        }

        // Frame Sequencer (512 Hz, DIV-APU): GB Clock = 4194304 Hz, 512 Hz = every
        // 8192 cycles. Free-running (like DIV) even while powered off, so its
        // phase is preserved across power cycles.
        this.fsTimer += cycles;
        if (this.enabled) {
            while (this.fsTimer >= 8192) {
                this.fsTimer -= 8192;
                this.stepFrameSequencer();
            }

            // Accumulate integrated samples (Band-limited Synthesis)
            this.accum1 += this.ch1.step(cycles);
            this.accum2 += this.ch2.step(cycles);
            this.accum3 += this.ch3.step(cycles);
            this.accum4 += this.ch4.step(cycles);
        } else {
            // Powered off: no sequencer clocks or channel stepping, output silence
            if (this.fsTimer >= 8192) this.fsTimer %= 8192;
            this.accum1 = 0; this.accum2 = 0; this.accum3 = 0; this.accum4 = 0;
        }
        this.accumCount += cycles;

        // Sample Generation: one sample every cyclesPerSample CPU cycles.
        // Keeps running while powered off so the ring buffer keeps flowing.
        this.sampleTimer += cycles;
        if (this.sampleTimer >= this.sampleInterval) {
            do {
                this.sampleTimer -= this.sampleInterval;
                this.queueSample();
            } while (this.sampleTimer >= this.sampleInterval);
        }
    }

    stepFrameSequencer() {
        // Step 0: Length
        // Step 1: -
        // Step 2: Length, Sweep
        // Step 3: -
        // Step 4: Length
        // Step 5: -
        // Step 6: Length, Sweep
        // Step 7: Vol Env

        // fsStep is the step about to run (used by the NRx4 extra-clocking rules).
        const step = this.fsStep;

        if ((step & 1) === 0) { // 0, 2, 4, 6 -> Length
            this.ch1.tickLength();
            this.ch2.tickLength();
            this.ch3.tickLength();
            this.ch4.tickLength();
        }

        if (step === 2 || step === 6) { // 2, 6 -> Sweep
            this.ch1.tickSweep();
        }

        if (step === 7) { // 7 -> Envelope
            this.ch1.tickEnvelope();
            this.ch2.tickEnvelope();
            this.ch4.tickEnvelope();
        }

        this.fsStep = (this.fsStep + 1) % 8;
    }

    queueSample() {
        const mode = this.mode;
        if (mode === 'pending' || (mode === 'ring' && this.count >= (this.ringSize >> 1))) {
            // Nowhere to put the sample (worklet still loading, or ring full):
            // still reset accumulators to avoid overflow/bias
            this.accum1 = 0; this.accum2 = 0; this.accum3 = 0; this.accum4 = 0;
            this.accumCount = 0;
            return;
        }

        let left = 0;
        let right = 0;

        // Average the accumulated samples
        // Avoid div by zero (shouldn't happen if cycles > 0)
        const div = this.accumCount > 0 ? this.accumCount : 1;
        const s1 = this.accum1 / div;
        const s2 = this.accum2 / div;
        const s3 = this.accum3 / div;
        const s4 = this.accum4 / div;

        // Reset accumulators
        this.accum1 = 0; this.accum2 = 0; this.accum3 = 0; this.accum4 = 0;
        this.accumCount = 0;

        const lm = this.leftMask;
        const rm = this.rightMask;
        if (lm & 1) left += s1;
        if (lm & 2) left += s2;
        if (lm & 4) left += s3;
        if (lm & 8) left += s4;

        if (rm & 1) right += s1;
        if (rm & 2) right += s2;
        if (rm & 4) right += s3;
        if (rm & 8) right += s4;

        // Master Volume (NR50)
        // Vol is 0-7, mapped to 1-8.
        const leftVol = (this.nr50 & 0x70) >> 4;
        const rightVol = (this.nr50 & 0x07);

        left *= (leftVol + 1) / 8;
        right *= (rightVol + 1) / 8;

        // Scale the mixed sum down, then apply a DC-blocking high-pass filter.
        left = left / 100;
        right = right / 100;

        // DC Blocker (High-Pass Filter)
        const R = 0.996;

        const nextLeftHP = left - this.prevLeft + R * this.leftHP;
        const nextRightHP = right - this.prevRight + R * this.rightHP;

        this.prevLeft = left;
        this.prevRight = right;
        this.leftHP = nextLeftHP;
        this.rightHP = nextRightHP;

        left = nextLeftHP;
        right = nextRightHP;

        if (mode === 'worklet') {
            // Batch interleaved frames and post full chunks to the worklet
            let batch = this.batch;
            if (batch === null) {
                batch = this.batch = new Float32Array(this.batchFrames * 2);
                this.batchLen = 0;
            }
            let n = this.batchLen;
            batch[n++] = left;
            batch[n++] = right;
            this.batchLen = n;
            if (n >= batch.length) this.postBatch();
            return;
        }

        // Write to Ring Buffer
        const mask = this.ringMask;
        this.ringBuffer[this.head] = left;
        this.head = (this.head + 1) & mask;
        this.ringBuffer[this.head] = right;
        this.head = (this.head + 1) & mask;

        this.count++;
    }

    postBatch() {
        const batch = this.batch;
        this.batch = null;
        this.batchLen = 0;
        const port = this.port;
        if (!port || !batch) return;
        // Safety net: don't queue into a context that isn't running (messages would
        // pile up in the port) or into a worklet that is nearly full.
        if (this.ctx && this.ctx.state !== 'running') return;
        if (this.fillKnown && this.fillFrames > WORKLET_RING_FRAMES * 0.75) return;
        port.postMessage({ type: 'samples', data: batch }, [batch.buffer]);
    }

    // ScriptProcessor fallback consumer
    fillBuffer(e) {
        const leftOut = e.outputBuffer.getChannelData(0);
        const rightOut = e.outputBuffer.getChannelData(1);
        const ring = this.ringBuffer;
        const mask = this.ringMask;
        const n = leftOut.length;

        let tail = this.tail;
        let count = this.count;
        let i = 0;
        for (; i < n && count > 0; i++, count--) {
            leftOut[i] = ring[tail];
            rightOut[i] = ring[(tail + 1) & mask];
            tail = (tail + 2) & mask;
        }
        this.tail = tail;
        this.count = count;

        if (i < n) {
            // Underrun: fade the last sample out instead of a hard step to silence
            this.underruns++;
            let l = i > 0 ? leftOut[i - 1] : this.lastOutL;
            let r = i > 0 ? rightOut[i - 1] : this.lastOutR;
            const fadeEnd = Math.min(n, i + 64);
            for (let k = 0; i < n; i++, k++) {
                const g = 1 - (k + 1) / 64;
                if (i < fadeEnd && g > 0) {
                    leftOut[i] = l * g;
                    rightOut[i] = r * g;
                } else {
                    leftOut[i] = 0;
                    rightOut[i] = 0;
                }
            }
            this.lastOutL = 0;
            this.lastOutR = 0;
        } else {
            this.lastOutL = leftOut[n - 1];
            this.lastOutR = rightOut[n - 1];
        }

        this.updateRate(count);
    }

    // Wave RAM index a CPU access at addr really reaches, or -1 (inaccessible).
    waveIndex(addr) {
        const ch3 = this.ch3;
        if (!ch3.enabled) return addr - 0xFF30;
        return ch3.accessIndex(this.cgbMode);
    }

    readByte(addr) {
        if (addr >= 0xFF30 && addr <= 0xFF3F) {
            const i = this.waveIndex(addr);
            return i < 0 ? 0xFF : this.ch3.waveRam[i];
        }

        // Write-only bits read as 1
        switch (addr) {
            case 0xFF10: return this.nr10 | 0x80;
            case 0xFF11: return this.nr11 | 0x3F;
            case 0xFF12: return this.nr12;
            case 0xFF14: return this.nr14 | 0xBF;

            case 0xFF16: return this.nr21 | 0x3F;
            case 0xFF17: return this.nr22;
            case 0xFF19: return this.nr24 | 0xBF;

            case 0xFF1A: return this.nr30 | 0x7F;
            case 0xFF1C: return this.nr32 | 0x9F;
            case 0xFF1E: return this.nr34 | 0xBF;

            case 0xFF21: return this.nr42;
            case 0xFF22: return this.nr43;
            case 0xFF23: return this.nr44 | 0xBF;

            case 0xFF24: return this.nr50;
            case 0xFF25: return this.nr51;
            case 0xFF26: {
                let val = (this.enabled ? 0x80 : 0);
                if (this.ch1.enabled) val |= 1;
                if (this.ch2.enabled) val |= 2;
                if (this.ch3.enabled) val |= 4;
                if (this.ch4.enabled) val |= 8;
                return val | 0x70;
            }
        }
        // NR13, NR23, NR31, NR33, NR41 (write-only), FF15, FF1F, FF27-FF2F (unused)
        return 0xFF;
    }

    // NRx4 length-enable / trigger bookkeeping shared by all channels.
    // Returns true when the channel should be triggered.
    // Extra length clocking: if the next frame sequencer step doesn't clock
    // length, enabling length (0 -> 1) clocks it once now, and a trigger that
    // reloads an expired counter with length enabled loads max - 1.
    writeLenTrigger(ch, val, maxLen) {
        const extra = (this.fsStep & 1) !== 0;
        const wasEnabled = ch.lenEnabled;
        ch.lenEnabled = (val & 0x40) !== 0;
        if (extra && !wasEnabled && ch.lenEnabled && ch.len > 0) {
            ch.len--;
            if (ch.len === 0 && !(val & 0x80)) ch.enabled = false;
        }
        if (!(val & 0x80)) return false;
        if (ch.len === 0) {
            ch.len = maxLen;
            if (extra && ch.lenEnabled) ch.len--;
        }
        return true;
    }

    writeByte(addr, val) {
        // Wave RAM stays accessible while the APU is powered off
        if (addr >= 0xFF30 && addr <= 0xFF3F) {
            const i = this.waveIndex(addr);
            if (i >= 0) this.ch3.waveRam[i] = val;
            return;
        }
        if (!this.enabled && addr !== 0xFF26) {
            // Powered off: writes ignored, except the length counters on DMG
            if (this.cgbMode) return;
            if (addr === 0xFF11 || addr === 0xFF16) val &= 0x3F; // duty stays 0
            else if (addr !== 0xFF1B && addr !== 0xFF20) return;
        }

        switch (addr) {
            case 0xFF10: this.nr10 = val; this.ch1.updateSweep(val); break;
            case 0xFF11: this.nr11 = val; this.ch1.len = 64 - (val & 0x3F); this.ch1.duty = (val >> 6) & 3; break;
            case 0xFF12: this.nr12 = val; this.ch1.updateEnvelope(val); break;
            case 0xFF13: this.nr13 = val; this.ch1.freq = (this.ch1.freq & 0x700) | val; break;
            case 0xFF14:
                this.nr14 = val;
                this.ch1.freq = (this.ch1.freq & 0x0FF) | ((val & 7) << 8);
                if (this.writeLenTrigger(this.ch1, val, 64)) this.ch1.trigger(this.fsStep);
                break;

            case 0xFF16: this.nr21 = val; this.ch2.len = 64 - (val & 0x3F); this.ch2.duty = (val >> 6) & 3; break;
            case 0xFF17: this.nr22 = val; this.ch2.updateEnvelope(val); break;
            case 0xFF18: this.nr23 = val; this.ch2.freq = (this.ch2.freq & 0x700) | val; break;
            case 0xFF19:
                this.nr24 = val;
                this.ch2.freq = (this.ch2.freq & 0x0FF) | ((val & 7) << 8);
                if (this.writeLenTrigger(this.ch2, val, 64)) this.ch2.trigger(this.fsStep);
                break;

            case 0xFF1A: this.nr30 = val; this.ch3.dacEnabled = (val & 0x80) !== 0; if (!this.ch3.dacEnabled) this.ch3.enabled = false; break;
            case 0xFF1B: this.nr31 = val; this.ch3.len = 256 - val; break;
            case 0xFF1C: this.nr32 = val; this.ch3.volCode = (val >> 5) & 3; break;
            case 0xFF1D: this.nr33 = val; this.ch3.freq = (this.ch3.freq & 0x700) | val; break;
            case 0xFF1E: {
                this.nr34 = val;
                this.ch3.freq = (this.ch3.freq & 0x0FF) | ((val & 7) << 8);
                const wasPlaying = this.ch3.enabled;
                if (this.writeLenTrigger(this.ch3, val, 256)) this.ch3.trigger(wasPlaying && !this.cgbMode);
                break;
            }

            case 0xFF20: this.nr41 = val; this.ch4.len = 64 - (val & 0x3F); break;
            case 0xFF21: this.nr42 = val; this.ch4.updateEnvelope(val); break;
            case 0xFF22: this.nr43 = val; this.ch4.updateFreq(val); break;
            case 0xFF23:
                this.nr44 = val;
                if (this.writeLenTrigger(this.ch4, val, 64)) this.ch4.trigger(this.fsStep);
                break;

            case 0xFF24: this.nr50 = val; break;
            case 0xFF25:
                this.nr51 = val;
                for (let i = 0; i < 4; i++) {
                    this.rightEn[i] = (val & (1 << i)) !== 0;
                    this.leftEn[i] = (val & (1 << (i + 4))) !== 0;
                }
                this.updateMasks();
                break;
            case 0xFF26:
                if (!(val & 0x80)) {
                    if (this.enabled) { // Power off
                        this.enabled = false;
                        this.clearRegisters();
                        // DMG keeps the length counters; CGB resets them
                        if (this.cgbMode) this.resetLengths(64, 256);
                    }
                } else if (!this.enabled) { // Power on
                    this.enabled = true;
                    this.clearRegisters(); // duty positions and wave sample buffer start at 0
                    this.fsStep = 0;       // next DIV-APU event is step 0
                }
                this.nr52 = val & 0x80;
                break;
        }
    }

    // Stub mute for UI
    setMute(ch, mute) {
        if (ch === 1) this.ch1.muted = mute;
        if (ch === 2) this.ch2.muted = mute;
        if (ch === 3) this.ch3.muted = mute;
        if (ch === 4) this.ch4.muted = mute;
    }

    save() {
        return {
            enabled: this.enabled,
            nr10: this.nr10, nr11: this.nr11, nr12: this.nr12, nr13: this.nr13, nr14: this.nr14,
            nr21: this.nr21, nr22: this.nr22, nr23: this.nr23, nr24: this.nr24,
            nr30: this.nr30, nr31: this.nr31, nr32: this.nr32, nr33: this.nr33, nr34: this.nr34,
            nr41: this.nr41, nr42: this.nr42, nr43: this.nr43, nr44: this.nr44,
            nr50: this.nr50, nr51: this.nr51, nr52: this.nr52,
            leftEn: [...this.leftEn],
            rightEn: [...this.rightEn],
            fsTimer: this.fsTimer,
            fsStep: this.fsStep,
            ch1: this.ch1.save(),
            ch2: this.ch2.save(),
            ch3: this.ch3.save(),
            ch4: this.ch4.save()
        };
    }

    load(data) {
        if (!data) return;
        this.syncModel();
        this.enabled = data.enabled;
        this.nr10 = data.nr10; this.nr11 = data.nr11; this.nr12 = data.nr12; this.nr13 = data.nr13; this.nr14 = data.nr14;
        this.nr21 = data.nr21; this.nr22 = data.nr22; this.nr23 = data.nr23; this.nr24 = data.nr24;
        this.nr30 = data.nr30; this.nr31 = data.nr31; this.nr32 = data.nr32; this.nr33 = data.nr33; this.nr34 = data.nr34;
        this.nr41 = data.nr41; this.nr42 = data.nr42; this.nr43 = data.nr43; this.nr44 = data.nr44;
        this.nr50 = data.nr50; this.nr51 = data.nr51; this.nr52 = data.nr52;
        if (Array.isArray(data.leftEn) && Array.isArray(data.rightEn)) {
            this.leftEn = data.leftEn.map(Boolean);
            this.rightEn = data.rightEn.map(Boolean);
        } else {
            // Older savestates: derive output routing from NR51
            for (let i = 0; i < 4; i++) {
                this.rightEn[i] = (this.nr51 & (1 << i)) !== 0;
                this.leftEn[i] = (this.nr51 & (1 << (i + 4))) !== 0;
            }
        }
        this.updateMasks();
        this.fsTimer = data.fsTimer;
        this.fsStep = data.fsStep;
        this.flush();
        if (data.ch1) this.ch1.load(data.ch1);
        if (data.ch2) this.ch2.load(data.ch2);
        if (data.ch3) this.ch3.load(data.ch3);
        if (data.ch4) this.ch4.load(data.ch4);
    }
}

// ---------------------------------------------------------------------------
// Channels. Length counters count DOWN (len = max - NRx1 length field); 0 means
// expired. The APU handles NRx4 length/trigger bookkeeping (it needs the frame
// sequencer phase) and then calls trigger().
// ---------------------------------------------------------------------------

class PulseChannel {
    constructor(id) {
        this.id = id;
        this.enabled = false;
        this.freq = 0;
        this.duty = 0; // 0-3
        this.len = 0;
        this.lenEnabled = false;

        this.timer = 0;
        this.dutyPos = 0;

        this.vol = 0;
        this.envVol = 0;
        this.envDir = 0;
        this.envPeriod = 0;
        this.envTimer = 0;
        this.envRunning = false; // stops once the volume hits 0 or 15

        this.sweepPeriod = 0;
        this.sweepDir = 0;
        this.sweepShift = 0;
        this.sweepTimer = 0;
        this.shadowFreq = 0;
        this.sweepEnabled = false;
        this.sweepNegUsed = false; // a negate-mode calculation happened since the last trigger

        this.muted = false;
        this.dacEnabled = false;
    }

    // Power-off / power-on state. The length counter is handled by the caller
    // (kept on DMG, reset to max on CGB).
    reset() {
        this.enabled = false;
        this.freq = 0; this.duty = 0; this.lenEnabled = false;
        this.timer = 0; this.dutyPos = 0;
        this.vol = 0; this.envTimer = 0; this.envRunning = false;
        this.updateEnvelope(0);
        this.updateSweep(0);
        this.sweepTimer = 0; this.shadowFreq = 0;
        this.sweepEnabled = false; this.sweepNegUsed = false;
    }

    updateEnvelope(val) {
        this.envVol = (val >> 4) & 0xF;
        this.envDir = (val & 8) ? 1 : -1;
        this.envPeriod = (val & 7);
        this.dacEnabled = (val & 0xF8) !== 0;
        if (!this.dacEnabled) this.enabled = false;
    }

    updateSweep(val) {
        // Leaving negate mode after a negate calculation disables the channel
        if (this.sweepEnabled && this.sweepNegUsed && !(val & 8)) this.enabled = false;
        this.sweepPeriod = (val >> 4) & 7;
        this.sweepDir = (val & 8) ? -1 : 1;
        this.sweepShift = val & 7;
    }

    // fsStep: the frame sequencer step that will run next.
    trigger(fsStep) {
        this.enabled = true;
        this.vol = this.envVol;
        this.envTimer = this.envPeriod || 8;
        if (fsStep === 7) this.envTimer++; // next step clocks the envelope
        this.envRunning = true;
        // The low two bits of the frequency timer are not modified
        this.timer = (this.timer & 3) + (2048 - this.freq) * 4;

        if (this.id === 1) {
            this.shadowFreq = this.freq;
            this.sweepNegUsed = false;
            this.sweepTimer = this.sweepPeriod || 8;
            this.sweepEnabled = (this.sweepPeriod > 0 || this.sweepShift > 0);
            if (this.sweepShift > 0) this.calcSweep(false); // overflow check only
        }
        if (!this.dacEnabled) this.enabled = false;
    }

    // New frequency from the shadow register; disables the channel on overflow.
    // With update, writes it back (shadow + channel frequency) when shift > 0.
    calcSweep(update) {
        let delta = this.shadowFreq >> this.sweepShift;
        if (this.sweepDir === -1) {
            delta = -delta;
            this.sweepNegUsed = true;
        }
        const newFreq = this.shadowFreq + delta;
        if (newFreq > 2047) {
            this.enabled = false;
        } else if (update && this.sweepShift > 0) {
            this.shadowFreq = newFreq;
            this.freq = newFreq;
        }
    }

    step(cycles) {
        if (!this.enabled) return 0;

        // Quick exit if output is silence (optimization)
        if (this.muted || this.vol === 0) {
            // Fast forward timer
            this.timer -= cycles;
            while (this.timer <= 0) {
                this.timer += (2048 - this.freq) * 4;
                this.dutyPos = (this.dutyPos + 1) & 7;
            }
            return 0; // Integrated silence is 0
        }

        let total = 0;
        let remaining = cycles;

        while (remaining > 0) {
            // Current Output
            const currentOut = DUTY_TABLE[this.duty][this.dutyPos] * this.vol;

            if (remaining < this.timer) {
                total += currentOut * remaining;
                this.timer -= remaining;
                remaining = 0;
            } else {
                const run = this.timer;
                total += currentOut * run;
                remaining -= run;

                // Update State
                this.timer = (2048 - this.freq) * 4;
                this.dutyPos = (this.dutyPos + 1) & 7;
            }
        }
        return total;
    }

    tickLength() {
        if (this.lenEnabled && this.len > 0) {
            this.len--;
            if (this.len === 0) this.enabled = false;
        }
    }

    // Period 0 counts as 8 for the timer but never changes the volume.
    tickEnvelope() {
        if (--this.envTimer > 0) return;
        this.envTimer = this.envPeriod || 8;
        if (!this.envRunning || this.envPeriod === 0) return;
        const newVol = this.vol + this.envDir;
        if (newVol >= 0 && newVol <= 15) this.vol = newVol;
        else this.envRunning = false;
    }

    // Period 0 counts as 8 for the timer; calculations need period > 0.
    tickSweep() {
        if (--this.sweepTimer > 0) return;
        this.sweepTimer = this.sweepPeriod || 8;
        if (this.sweepEnabled && this.sweepPeriod > 0) {
            this.calcSweep(true);
            this.calcSweep(false);
        }
    }

    getOutput() {
        if (!this.enabled || this.muted || !this.dacEnabled) return 0;

        const val = DUTY_TABLE[this.duty][this.dutyPos];
        return val * this.vol; // 0-15
    }

    save() {
        return {
            enabled: this.enabled,
            freq: this.freq,
            duty: this.duty,
            len: this.len,
            lenEnabled: this.lenEnabled,
            timer: this.timer,
            dutyPos: this.dutyPos,
            vol: this.vol,
            envVol: this.envVol,
            envDir: this.envDir,
            envPeriod: this.envPeriod,
            envTimer: this.envTimer,
            envRunning: this.envRunning,
            sweepPeriod: this.sweepPeriod,
            sweepDir: this.sweepDir,
            sweepShift: this.sweepShift,
            sweepTimer: this.sweepTimer,
            shadowFreq: this.shadowFreq,
            sweepEnabled: this.sweepEnabled,
            sweepNegUsed: this.sweepNegUsed,
            dacEnabled: this.dacEnabled
        };
    }

    load(data) {
        this.enabled = data.enabled;
        this.freq = data.freq;
        this.duty = data.duty;
        this.len = data.len;
        this.lenEnabled = data.lenEnabled;
        this.timer = data.timer;
        this.dutyPos = data.dutyPos;
        this.vol = data.vol;
        this.envVol = data.envVol;
        this.envDir = data.envDir;
        this.envPeriod = data.envPeriod;
        this.envTimer = data.envTimer;
        this.envRunning = data.envRunning ?? true;
        this.sweepPeriod = data.sweepPeriod;
        this.sweepDir = data.sweepDir;
        this.sweepShift = data.sweepShift;
        this.sweepTimer = data.sweepTimer;
        this.shadowFreq = data.shadowFreq;
        this.sweepEnabled = data.sweepEnabled;
        this.sweepNegUsed = !!data.sweepNegUsed;
        this.dacEnabled = data.dacEnabled;
    }
}

class WaveChannel {
    constructor() {
        this.enabled = false;
        this.dacEnabled = false;
        this.len = 0;
        this.lenEnabled = false;
        this.freq = 0;
        this.volCode = 0;
        this.waveRam = new Uint8Array(16);
        this.timer = 0;     // cycles until the next sample read
        this.pos = 0;       // index (0-31) of the last sample read
        this.sampleBuf = 0; // wave RAM byte holding the last sample read
        this.readAge = -1;  // cycles since the last sample read, -1 = none since trigger (DMG wave access)
        this.muted = false;
    }

    reset() {
        this.enabled = false;
        this.lenEnabled = false;
        this.dacEnabled = false;
        this.freq = 0; this.volCode = 0;
        this.timer = 0; this.pos = 0; this.sampleBuf = 0; this.readAge = -1;
    }

    // corruptDmg: DMG retrigger while playing; if the channel is about to read a
    // byte, the first bytes of wave RAM get overwritten.
    trigger(corruptDmg) {
        if (corruptDmg && this.dacEnabled && this.timer > WAVE_CORRUPT_MIN && this.timer <= WAVE_CORRUPT_MAX) {
            const pos = ((this.pos + 1) & 31) >> 1; // byte about to be read
            const ram = this.waveRam;
            if (pos < 4) {
                ram[0] = ram[pos];
            } else {
                const base = pos & ~3;
                ram[0] = ram[base]; ram[1] = ram[base + 1]; ram[2] = ram[base + 2]; ram[3] = ram[base + 3];
            }
        }
        this.enabled = this.dacEnabled;
        // Position resets but the sample buffer is not refilled: the buffered
        // sample plays first, the next read is index 1. Reload has a 6-cycle delay.
        this.pos = 0;
        this.timer = (2048 - this.freq) * 2 + 6;
        this.readAge = -1;
    }

    // Wave RAM index the CPU reaches while the channel plays, or -1 (DMG: only
    // right when the channel reads wave RAM; CGB: always the byte being played).
    accessIndex(cgb) {
        if (cgb) return this.pos >> 1;
        return (this.readAge >= 0 && this.readAge < WAVE_DMG_ACCESS_WINDOW) ? (this.pos >> 1) : -1;
    }

    step(cycles) {
        if (!this.enabled) return 0;

        if (this.muted || this.volCode === 0) {
            let timer = this.timer - cycles;
            if (timer <= 0) {
                const per = (2048 - this.freq) * 2;
                const n = Math.floor(-timer / per) + 1; // samples read during this step
                timer += n * per;
                this.pos = (this.pos + n) & 31;
                this.sampleBuf = this.waveRam[this.pos >> 1];
                this.readAge = per - timer;
            } else if (this.readAge >= 0) {
                this.readAge += cycles;
            }
            this.timer = timer;
            return 0;
        }

        let total = 0;
        let remaining = cycles;
        const shift = this.volCode - 1;

        while (remaining > 0) {
            // Upper nibble first (even index), then lower nibble
            const b = this.sampleBuf;
            const currentOut = (((this.pos & 1) === 0) ? (b >> 4) : (b & 0xF)) >> shift;

            if (remaining < this.timer) {
                total += currentOut * remaining;
                this.timer -= remaining;
                if (this.readAge >= 0) this.readAge += remaining;
                remaining = 0;
            } else {
                const run = this.timer;
                total += currentOut * run;
                remaining -= run;

                // Read the next sample
                this.timer = (2048 - this.freq) * 2;
                this.pos = (this.pos + 1) & 31;
                this.sampleBuf = this.waveRam[this.pos >> 1];
                this.readAge = 0;
            }
        }
        return total;
    }

    tickLength() {
        if (this.lenEnabled && this.len > 0) {
            this.len--;
            if (this.len === 0) this.enabled = false;
        }
    }

    getOutput() {
        if (!this.enabled || !this.dacEnabled || this.muted) return 0;
        if (this.volCode === 0) return 0;
        const b = this.sampleBuf;
        // Vol shift: 0=Mute, 1=100%, 2=50% (>>1), 3=25% (>>2)
        return (((this.pos & 1) === 0) ? (b >> 4) : (b & 0xF)) >> (this.volCode - 1);
    }

    save() {
        return {
            enabled: this.enabled,
            dacEnabled: this.dacEnabled,
            len: this.len,
            lenEnabled: this.lenEnabled,
            freq: this.freq,
            volCode: this.volCode,
            waveRam: Array.from(this.waveRam),
            timer: this.timer,
            pos: this.pos,
            sampleBuf: this.sampleBuf,
            readAge: this.readAge
        };
    }

    load(data) {
        this.enabled = data.enabled;
        this.dacEnabled = data.dacEnabled;
        this.len = data.len;
        this.lenEnabled = data.lenEnabled;
        this.freq = data.freq;
        this.volCode = data.volCode;
        if (data.waveRam) this.waveRam = new Uint8Array(data.waveRam);
        this.timer = data.timer;
        this.pos = data.pos;
        this.sampleBuf = data.sampleBuf ?? this.waveRam[(this.pos & 31) >> 1];
        this.readAge = data.readAge ?? -1;
    }
}

class NoiseChannel {
    constructor() {
        this.enabled = false;
        this.len = 0;
        this.lenEnabled = false;
        this.vol = 0;
        this.envVol = 0;
        this.envDir = 0;
        this.envPeriod = 0;
        this.envTimer = 0;
        this.envRunning = false;
        this.muted = false;
        this.dacEnabled = false;

        this.clockShift = 0;
        this.lfsrWidth = 0;
        this.divisorCode = 0;

        this.timer = 0;
        this.lfsr = 0x7FFF;
    }

    reset() {
        this.enabled = false;
        this.lenEnabled = false;
        this.vol = 0; this.envTimer = 0; this.envRunning = false;
        this.updateEnvelope(0);
        this.updateFreq(0);
        this.timer = 0;
        this.lfsr = 0x7FFF;
    }

    updateEnvelope(val) {
        this.envVol = (val >> 4) & 0xF;
        this.envDir = (val & 8) ? 1 : -1;
        this.envPeriod = (val & 7);
        this.dacEnabled = (val & 0xF8) !== 0;
        if (!this.dacEnabled) this.enabled = false;
    }

    updateFreq(val) {
        this.clockShift = (val >> 4) & 0xF;
        this.lfsrWidth = (val & 8) ? 1 : 0; // 0=15, 1=7
        this.divisorCode = val & 7;
    }

    getPeriod() {
        const base = this.divisorCode === 0 ? 8 : this.divisorCode * 16;
        return base << this.clockShift;
    }

    clockLfsr() {
        const xor = (this.lfsr & 1) ^ ((this.lfsr >> 1) & 1);
        this.lfsr >>= 1;
        this.lfsr |= (xor << 14);
        if (this.lfsrWidth) {
            this.lfsr &= ~(1 << 6);
            this.lfsr |= (xor << 6);
        }
    }

    trigger(fsStep) {
        this.enabled = this.dacEnabled;
        this.vol = this.envVol;
        this.envTimer = this.envPeriod || 8;
        if (fsStep === 7) this.envTimer++; // next step clocks the envelope
        this.envRunning = true;
        this.lfsr = 0x7FFF;
        this.timer = this.getPeriod();
    }

    step(cycles) {
        if (!this.enabled) return 0;

        if (this.muted || this.vol === 0) {
            this.timer -= cycles;
            while (this.timer <= 0) {
                this.timer += this.getPeriod();
                this.clockLfsr();
            }
            return 0;
        }

        let total = 0;
        let remaining = cycles;

        while (remaining > 0) {
            const currentOut = ((this.lfsr & 1) ^ 1) * this.vol; // Bit 0 inverted

            if (remaining < this.timer) {
                total += currentOut * remaining;
                this.timer -= remaining;
                remaining = 0;
            } else {
                const run = this.timer;
                total += currentOut * run;
                remaining -= run;

                // Update State
                this.timer = this.getPeriod();
                this.clockLfsr();
            }
        }
        return total;
    }

    tickLength() {
        if (this.lenEnabled && this.len > 0) {
            this.len--;
            if (this.len === 0) this.enabled = false;
        }
    }

    // Period 0 counts as 8 for the timer but never changes the volume.
    tickEnvelope() {
        if (--this.envTimer > 0) return;
        this.envTimer = this.envPeriod || 8;
        if (!this.envRunning || this.envPeriod === 0) return;
        const newVol = this.vol + this.envDir;
        if (newVol >= 0 && newVol <= 15) this.vol = newVol;
        else this.envRunning = false;
    }

    getOutput() {
        if (!this.enabled || this.muted || !this.dacEnabled) return 0;
        return ((this.lfsr & 1) ^ 1) * this.vol; // Bit 0 inverted
    }

    save() {
        return {
            enabled: this.enabled,
            len: this.len,
            lenEnabled: this.lenEnabled,
            vol: this.vol,
            envVol: this.envVol,
            envDir: this.envDir,
            envPeriod: this.envPeriod,
            envTimer: this.envTimer,
            envRunning: this.envRunning,
            clockShift: this.clockShift,
            lfsrWidth: this.lfsrWidth,
            divisorCode: this.divisorCode,
            timer: this.timer,
            lfsr: this.lfsr,
            dacEnabled: this.dacEnabled
        };
    }

    load(data) {
        this.enabled = data.enabled;
        this.len = data.len;
        this.lenEnabled = data.lenEnabled;
        this.vol = data.vol;
        this.envVol = data.envVol;
        this.envDir = data.envDir;
        this.envPeriod = data.envPeriod;
        this.envTimer = data.envTimer;
        this.envRunning = data.envRunning ?? true;
        this.clockShift = data.clockShift;
        this.lfsrWidth = data.lfsrWidth;
        this.divisorCode = data.divisorCode;
        this.timer = data.timer;
        this.lfsr = data.lfsr;
        this.dacEnabled = data.dacEnabled;
    }
}
