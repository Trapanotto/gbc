// Pulse duty waveforms: 12.5%, 25%, 50%, 75%
const DUTY_TABLE = [
    [0, 0, 0, 0, 0, 0, 0, 1],
    [1, 0, 0, 0, 0, 0, 0, 1],
    [1, 0, 0, 0, 0, 1, 1, 1],
    [0, 1, 1, 1, 1, 1, 1, 0]
];

// Extra T-cycles before the first duty step after a pulse trigger
const PULSE_START_DELAY = 8;
const PULSE_RESTART_DELAY = 4;
// NRx2 write while the channel is running (CGB-E behaviour, SameSuite channel_*_volume/nrx2_glitch):
// the volume changes depending on the old and new register values (zombie mode).
function envelopeWriteGlitch(ch, val) {
    const oldInc = ch.envDir === 1, newInc = (val & 8) !== 0;
    const oldPeriod = ch.envPeriod, newPeriod = val & 7;
    let v = ch.vol;
    if (newInc) {
        if (oldPeriod === 0) v += 1; else if (!oldInc) v += 2;
        if (!oldInc) v = 16 - v;
    } else {
        if (oldInc) v = 16 - v;
        if (oldPeriod === 0 && newPeriod !== 0) v -= 1;
    }
    ch.vol = v & 15;
    if (oldPeriod === 0 && newPeriod !== 0) {
        // Enabling the envelope reloads its counter and makes the next even DIV-APU event tick it
        ch.envTimer = newPeriod;
        ch.envExtra = true;
    }
}

// Cycles between a sweep update and the overflow check of the following calculation
const SWEEP_CHECK_DELAY = 32;
// Noise: minimum cycles from a trigger to the start of stage 1 (see NoiseChannel.trigger)
const NOISE_START_LOOKAHEAD = 4;
const NOISE_START_LOOKAHEAD_FAST = 8;
const NOISE_RESTART_EXTRA = 8;
// Stage 1 of the noise divider (divisor code > 0) only (re)starts on the ticks of an 8-cycle grid
// anchored at the APU's power-on (APU clk = NOISE_GRID_PHASE mod NOISE_GRID). The same grid places
// the first tick after a trigger and the restart after an NR43 write that lands on a counter tick
// (this replaces the fitted table [2,1,0,3][(clk/2)&3]*2 = (4 - clk) & 7 for the even clk a CPU
// access can have; SameBoy apu.c indexes the same table by its 2-MHz `alignment` counter).
const NOISE_GRID = 8;
const NOISE_GRID_PHASE = 4;
const SWEEP_TRIGGER_CHECK_DELAY = 36;
const SWEEP_OVERFLOW_DELAY = 4;
const SWEEP_TRIGGER_LOCK = 12;
// CGB: restarting a running channel right after a negate-mode sweep update (within the window)
// delays its first duty step a little more (SameSuite channel_1_sweep_restart round 1).
// FITTED (still): SameBoy explains this with channel_1_restart_hold (2 - lf_div [+2 on CGB
// other than D] 2-MHz ticks) interacting with its 2-MHz sweep-calculation pipeline and the
// 1-MHz phase (lf_div); this APU has neither, so the two numbers stand in for them.
const SWEEP_NEG_RESTART_WINDOW = 8;
const SWEEP_NEG_RESTART_EXTRA = 2;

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

        // Frame Sequencer (DIV-APU). It is clocked by the falling edge of system counter
        // bit 12 (DIV bit 4; bit 13 = DIV bit 5 in CGB double speed, where the counter runs
        // at twice the system clock). `fsTimer` is that counter's low bits in system
        // T-cycles: fsTimer === (divCounter >> doubleSpeed) & 0x1FFF at all times. IO keeps
        // it so (reset, DIV write / STOP -> divReset(); the counter stopped during a speed
        // switch -> divStopped), so a DIV-APU event fires exactly when the DIV bit falls.
        this.fsTimer = 0;
        this.divStopped = false; // system counter halted (CGB speed switch): no DIV-APU events
        this.fsStep = 0;
        this.fsSkip = false;
        this.clk = 0; // cycles since power-on (aligns the noise channel's divider)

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
        this.ch1.delayedSweepCheck = this.cgbMode;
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

        // The frame sequencer is clocked by DIV: stay in phase with its counter
        // (io.reset() sets the same phase when it runs after this).
        const io = this.mmu && this.mmu.ioHandler;
        this.fsTimer = io && typeof io.divCounter === 'number' ? io.divCounter & 0x1FFF : 0;
        this.fsStep = 0;
        this.fsSkip = false;
        this.clk = 0;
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
        // Chunks also end exactly at frame sequencer events, so every event happens
        // at its exact cycle relative to channel state (PCM12/PCM34 reads see it).
        while (cycles > 0) {
            let n = cycles > 16 ? 16 : cycles;
            const toFs = 8192 - this.fsTimer;
            if (n > toFs) n = toFs;
            const sc = this.ch1.sweepCheckTimer;
            if (sc > 0 && n > sc) n = sc;
            cycles -= n;
            this.stepChunk(n);
        }
    }

    stepChunk(cycles) {
        // Frame Sequencer (512 Hz, DIV-APU): GB Clock = 4194304 Hz, 512 Hz = every
        // 8192 cycles. Free-running (like DIV) even while powered off, so its
        // phase is preserved across power cycles.
        if (!this.divStopped) this.fsTimer += cycles;
        if (this.enabled) {
            this.clk += cycles;
            // Accumulate integrated samples (Band-limited Synthesis)
            this.accum1 += this.ch1.step(cycles);
            this.accum2 += this.ch2.step(cycles);
            this.accum3 += this.ch3.step(cycles);
            this.accum4 += this.ch4.step(cycles);
            if (this.ch1.sweepCheckTimer > 0) this.ch1.tickSweepCheck(cycles);
            if (this.fsTimer >= 8192) {
                this.fsTimer -= 8192;
                this.stepFrameSequencer();
            }
        } else {
            // Powered off: no sequencer clocks or channel stepping, output silence
            if (this.fsTimer >= 8192) this.fsTimer -= 8192;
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

    // DIV was written (or STOP executed): the divider counter restarts at 0, which is a
    // falling edge of the DIV-APU bit if it was set (second half of the 8192-cycle period).
    divReset() {
        if (this.enabled && this.fsTimer >= 4096) this.stepFrameSequencer();
        this.fsTimer = 0;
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

        // Powered on while the DIV bit was set: the first event is skipped.
        if (this.fsSkip) { this.fsSkip = false; return; }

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

        // Enabling an envelope on a running channel (NRx2 write) arms one extra tick on the next even event
        if ((this.fsStep & 1) === 0) {
            this.ch1.extraTickEnvelope();
            this.ch2.extraTickEnvelope();
            this.ch4.extraTickEnvelope();
        }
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

    // PCM12 (FF76) / PCM34 (FF77): current digital output (0-15) of the channels.
    readPcm(addr) {
        if (addr === 0xFF76) return this.ch1.getOutput() | (this.ch2.getOutput() << 4);
        return this.ch3.getOutput() | (this.ch4.getOutput() << 4);
    }

    // NRx4 length-enable / trigger bookkeeping shared by all channels.
    // Returns true when the channel should be triggered.
    // Extra length clocking: if the next frame sequencer step doesn't clock
    // length, enabling length (0 -> 1) clocks it once now, and a trigger that
    // reloads an expired counter with length enabled loads max - 1.
    writeLenTrigger(ch, val, maxLen) {
        const extra = (this.fsStep & 1) !== 0 || this.fsSkip;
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
            case 0xFF13: this.nr13 = val; this.ch1.setFreq((this.ch1.freq & 0x700) | val); break;
            case 0xFF14:
                this.nr14 = val;
                this.ch1.setFreq((this.ch1.freq & 0x0FF) | ((val & 7) << 8));
                if (this.writeLenTrigger(this.ch1, val, 64)) this.ch1.trigger(this.fsStep);
                break;

            case 0xFF16: this.nr21 = val; this.ch2.len = 64 - (val & 0x3F); this.ch2.duty = (val >> 6) & 3; break;
            case 0xFF17: this.nr22 = val; this.ch2.updateEnvelope(val); break;
            case 0xFF18: this.nr23 = val; this.ch2.setFreq((this.ch2.freq & 0x700) | val); break;
            case 0xFF19:
                this.nr24 = val;
                this.ch2.setFreq((this.ch2.freq & 0x0FF) | ((val & 7) << 8));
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
            case 0xFF22: this.nr43 = val; this.ch4.updateFreq(val, this.clk); break;
            case 0xFF23:
                this.nr44 = val;
                if (this.writeLenTrigger(this.ch4, val, 64)) this.ch4.trigger(this.fsStep, this.clk);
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
                    this.clk = 0;
                    this.clearRegisters(); // duty positions and wave sample buffer start at 0
                    this.fsStep = 0;       // next DIV-APU event is step 0 (but see fsSkip)
                    this.fsSkip = this.fsTimer >= 4096; // DIV bit already set: the first event is skipped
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
            fsSkip: this.fsSkip,
            clk: this.clk,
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
        this.fsSkip = !!data.fsSkip;
        this.clk = data.clk | 0;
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
        this.since = 1000;  // cycles since the last frequency timer reload (capped)
        this.dutyLatch = 0; // duty in effect for the current sample: NRx1 changes apply at the next duty step
        this.suppressed = false; // first sample after a trigger from off is silent until the first duty step

        this.vol = 0;
        this.envVol = 0;
        this.envDir = 0;
        this.envPeriod = 0;
        this.envTimer = 0;
        this.envRunning = false; // stops once the volume hits 0 or 15
        this.envExtra = false;   // extra envelope tick pending (see envelopeWriteGlitch)

        this.sweepPeriod = 0;
        this.sweepDir = 0;
        this.sweepShift = 0;
        this.sweepTimer = 0;
        this.shadowFreq = 0;
        this.sweepEnabled = false;
        this.sweepNegUsed = false; // a negate-mode calculation happened since the last trigger
        this.delayedSweepCheck = true; // CGB: the overflow checks come a few cycles after the update/trigger
        this.sweepForce = false;   // the pending check is an overflow stop, not a recalculation
        this.trigAge = 1000;       // cycles since the last trigger (capped)
        this.sweepCheckTimer = 0;  // cycles until the overflow check that follows a sweep update (0 = none)
        this.sweepUpdAge = 1000;   // cycles since the last sweep frequency update (capped)
        this.sweepUpdNeg = false;  // ... and whether that update was in negate mode

        this.muted = false;
        this.dacEnabled = false;
    }

    // Power-off / power-on state. The length counter is handled by the caller
    // (kept on DMG, reset to max on CGB).
    reset() {
        this.enabled = false;
        this.freq = 0; this.duty = 0; this.lenEnabled = false;
        this.timer = 0; this.dutyPos = 0; this.suppressed = false; this.dutyLatch = 0;
        this.vol = 0; this.envTimer = 0; this.envRunning = false;
        this.updateEnvelope(0);
        this.updateSweep(0);
        this.sweepTimer = 0; this.shadowFreq = 0;
        this.sweepEnabled = false; this.sweepNegUsed = false; this.sweepCheckTimer = 0; this.sweepForce = false; this.trigAge = 1000;
        this.sweepUpdAge = 1000; this.sweepUpdNeg = false;
    }

    updateEnvelope(val) {
        if (this.enabled) envelopeWriteGlitch(this, val);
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

    // Frequency write. The reload at a timer expiry samples the frequency a few
    // cycles late: a write within 3 cycles after the expiry still applies to it.
    setFreq(f) {
        if (this.enabled && this.since < 4) this.timer += (this.freq - f) * 4;
        this.freq = f;
    }

    // fsStep: the frame sequencer step that will run next.
    trigger(fsStep) {
        const wasEnabled = this.enabled;
        this.enabled = true;
        this.vol = this.envVol;
        this.envTimer = this.envPeriod || 8;
        if (fsStep === 7) this.envTimer++; // next step clocks the envelope
        this.envRunning = true;
        this.envExtra = false;
        // The frequency timer counts in 1 MHz ticks aligned to the APU's power-on; its
        // low two bits are that phase and are not modified. The first duty step comes
        // a little later than a plain period (shorter when restarting a running channel).
        this.dutyLatch = this.duty;
        this.since = 1000;
        if (!wasEnabled) this.suppressed = true;
        this.timer = (this.timer & 3) + (2048 - this.freq) * 4 + (wasEnabled ? PULSE_RESTART_DELAY : PULSE_START_DELAY);
        if (this.id === 1 && wasEnabled && this.delayedSweepCheck && this.sweepUpdNeg && this.sweepUpdAge < SWEEP_NEG_RESTART_WINDOW) {
            this.timer += SWEEP_NEG_RESTART_EXTRA;
        }

        if (this.id === 1) {
            this.shadowFreq = this.freq;
            this.sweepNegUsed = false;
            this.sweepCheckTimer = 0;
            this.sweepForce = false;
            this.trigAge = 0;
            this.sweepTimer = this.sweepPeriod || 8;
            this.sweepEnabled = (this.sweepPeriod > 0 || this.sweepShift > 0);
            if (this.sweepShift > 0) { // overflow check only
                if (this.delayedSweepCheck) this.sweepCheckTimer = SWEEP_TRIGGER_CHECK_DELAY;
                else this.calcSweep(false);
            }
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
            if (update && this.delayedSweepCheck) {
                // CGB: the channel stops a few cycles after the overflowing update
                this.sweepCheckTimer = SWEEP_OVERFLOW_DELAY;
                this.sweepForce = true;
            } else {
                this.enabled = false;
            }
        } else if (update && this.sweepShift > 0) {
            this.shadowFreq = newFreq;
            this.freq = newFreq;
            this.sweepUpdAge = 0;
            this.sweepUpdNeg = this.sweepDir === -1;
        }
    }

    step(cycles) {
        if (this.trigAge < 1000) this.trigAge += cycles;
        if (this.sweepUpdAge < 1000) this.sweepUpdAge += cycles;
        if (!this.enabled) {
            // Duty position and countdown stay frozen, but the 1 MHz phase keeps running
            this.timer = (this.timer - cycles) & 3;
            return 0;
        }

        // Quick exit if output is silence (optimization)
        if (this.muted || this.vol === 0) {
            // Fast forward timer
            this.timer -= cycles;
            this.since += cycles;
            while (this.timer <= 0) {
                this.since = -this.timer;
                this.timer += (2048 - this.freq) * 4;
                this.dutyPos = (this.dutyPos + 1) & 7;
                this.dutyLatch = this.duty;
                this.suppressed = false;
            }
            return 0; // Integrated silence is 0
        }

        let total = 0;
        let remaining = cycles;

        while (remaining > 0) {
            // Current Output
            const currentOut = this.suppressed ? 0 : DUTY_TABLE[this.dutyLatch][this.dutyPos] * this.vol;

            if (remaining < this.timer) {
                total += currentOut * remaining;
                this.timer -= remaining;
                this.since += remaining;
                remaining = 0;
            } else {
                const run = this.timer;
                total += currentOut * run;
                remaining -= run;

                // Update State
                this.timer = (2048 - this.freq) * 4;
                this.since = 0;
                this.dutyPos = (this.dutyPos + 1) & 7;
                this.dutyLatch = this.duty;
                this.suppressed = false;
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

    // Armed by enabling the envelope (NRx2 period 0 -> nonzero) on a running channel.
    extraTickEnvelope() {
        if (!this.envExtra) return;
        this.envExtra = false;
        if (!this.enabled) return;
        const newVol = this.vol + this.envDir;
        if (newVol >= 0 && newVol <= 15) this.vol = newVol;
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
        // A trigger just before the tick is still reloading the sweep unit: the tick is lost
        if (this.delayedSweepCheck && this.trigAge < SWEEP_TRIGGER_LOCK) return;
        if (--this.sweepTimer > 0) return;
        this.sweepTimer = this.sweepPeriod || 8;
        if (this.sweepEnabled && this.sweepPeriod > 0) {
            this.calcSweep(true);
            // The overflow check for the next update comes a little later (hardware quirk);
            // a retrigger, or clearing the shift, cancels it.
            if (this.enabled && this.sweepShift > 0) {
                if (this.delayedSweepCheck) this.sweepCheckTimer = SWEEP_CHECK_DELAY;
                else this.calcSweep(false);
            }
        }
    }

    // Advance the delayed overflow check bycycles (the APU never steps past its expiry).
    tickSweepCheck(cycles) {
        this.sweepCheckTimer -= cycles;
        if (this.sweepCheckTimer <= 0) {
            this.sweepCheckTimer = 0;
            if (this.sweepForce) { this.sweepForce = false; this.enabled = false; }
            else if (this.enabled && this.sweepShift > 0) this.calcSweep(false);
        }
    }

    getOutput() {
        if (!this.enabled || this.muted || !this.dacEnabled) return 0;

        if (this.suppressed) return 0;
        return DUTY_TABLE[this.dutyLatch][this.dutyPos] * this.vol; // 0-15
    }

    save() {
        return {
            enabled: this.enabled,
            freq: this.freq,
            duty: this.duty,
            len: this.len,
            lenEnabled: this.lenEnabled,
            timer: this.timer,
            since: this.since,
            dutyPos: this.dutyPos,
            suppressed: this.suppressed,
            dutyLatch: this.dutyLatch,
            vol: this.vol,
            envVol: this.envVol,
            envDir: this.envDir,
            envPeriod: this.envPeriod,
            envTimer: this.envTimer,
            envRunning: this.envRunning,
            envExtra: this.envExtra,
            sweepPeriod: this.sweepPeriod,
            sweepDir: this.sweepDir,
            sweepShift: this.sweepShift,
            sweepTimer: this.sweepTimer,
            shadowFreq: this.shadowFreq,
            sweepEnabled: this.sweepEnabled,
            sweepNegUsed: this.sweepNegUsed,
            sweepCheckTimer: this.sweepCheckTimer,
            sweepForce: this.sweepForce,
            trigAge: this.trigAge,
            sweepUpdAge: this.sweepUpdAge,
            sweepUpdNeg: this.sweepUpdNeg,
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
        this.since = data.since ?? 1000;
        this.dutyPos = data.dutyPos;
        this.suppressed = !!data.suppressed;
        this.dutyLatch = data.dutyLatch ?? data.duty;
        this.vol = data.vol;
        this.envVol = data.envVol;
        this.envDir = data.envDir;
        this.envPeriod = data.envPeriod;
        this.envTimer = data.envTimer;
        this.envRunning = data.envRunning ?? true;
        this.envExtra = !!data.envExtra;
        this.sweepPeriod = data.sweepPeriod;
        this.sweepDir = data.sweepDir;
        this.sweepShift = data.sweepShift;
        this.sweepTimer = data.sweepTimer;
        this.shadowFreq = data.shadowFreq;
        this.sweepEnabled = data.sweepEnabled;
        this.sweepNegUsed = !!data.sweepNegUsed;
        this.sweepCheckTimer = data.sweepCheckTimer | 0;
        this.sweepForce = !!data.sweepForce;
        this.trigAge = data.trigAge ?? 1000;
        this.sweepUpdAge = data.sweepUpdAge ?? 1000;
        this.sweepUpdNeg = !!data.sweepUpdNeg;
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
        this.envExtra = false;
        this.muted = false;
        this.dacEnabled = false;

        this.clockShift = 0;
        this.lfsrWidth = 0;
        this.divisorCode = 0;

        // The LFSR is clocked by a free-running 14-bit counter: stage 1 increments it every
        // 8*divisor cycles (4 for divisor 0), the LFSR steps on a rising edge of counter bit
        // clockShift. A trigger clears the counter, and starts stage 1 on a grid.
        this.running = false; // stage 1 started (the trigger's start delay elapsed)
        this.armTimer = 0;    // cycles until stage 1 starts
        this.timer = 0;       // cycles until the next counter increment
        this.counter = 0;
        this.prevBit = 0;     // selected counter bit after the last increment
        this.lfsr = 0x7FFF;
    }

    reset() {
        this.enabled = false;
        this.lenEnabled = false;
        this.vol = 0; this.envTimer = 0; this.envRunning = false;
        this.updateEnvelope(0);
        this.updateFreq(0);
        this.running = false; this.armTimer = 0; this.timer = 0; this.counter = 0; this.prevBit = 0;
        this.lfsr = 0x7FFF;
    }

    updateEnvelope(val) {
        if (this.enabled) envelopeWriteGlitch(this, val);
        this.envVol = (val >> 4) & 0xF;
        this.envDir = (val & 8) ? 1 : -1;
        this.envPeriod = (val & 7);
        this.dacEnabled = (val & 0xF8) !== 0;
        if (!this.dacEnabled) this.enabled = false;
    }

    updateFreq(val, clk = 0) {
        this.clockShift = (val >> 4) & 0xF;
        this.lfsrWidth = (val & 8) ? 1 : 0; // 0=15, 1=7
        const reloaded = this.running && this.timer === this.getStage1();
        this.divisorCode = val & 7;
        // A write on the very cycle the counter ticked restarts the divider with the new period plus
        // an offset that depends on the alignment (CGB-E); otherwise the running countdown finishes
        // first and the new period applies from the next tick.
        if (reloaded) {
            this.timer = this.getStage1() + (this.divisorCode ? (NOISE_GRID_PHASE - clk) & (NOISE_GRID - 1) : 0);
        }
        // Selecting a different counter bit never steps the LFSR at once (CGB-E): the edge detector
        // just re-latches the newly selected bit.
        if (this.running) this.prevBit = (this.counter >> this.clockShift) & 1;
    }

    // Cycles between counter increments
    getStage1() {
        return this.divisorCode === 0 ? 4 : this.divisorCode * 8;
    }

    // Clock the LFSR on a rising edge of the selected counter bit.
    checkEdge() {
        const bit = (this.counter >> this.clockShift) & 1;
        if (bit && !this.prevBit) this.clockLfsr();
        this.prevBit = bit;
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

    // clk: APU cycles since power-on (stage 1 starts on a grid anchored there).
    trigger(fsStep, clk) {
        const wasRunning = this.enabled && this.running;
        this.enabled = this.dacEnabled;
        this.vol = this.envVol;
        this.envTimer = this.envPeriod || 8;
        if (fsStep === 7) this.envTimer++; // next step clocks the envelope
        this.envRunning = true;
        this.envExtra = false;
        this.lfsr = 0x7FFF;
        this.counter = 0;
        this.prevBit = 0;
        this.running = false;
        // Stage 1 starts at the first tick of an 8-cycle grid (4-cycle for divisor 0)
        // at least NOISE_START_LOOKAHEAD cycles after the trigger.
        const q = this.getStage1();
        const grid = q === 4 ? 4 : NOISE_GRID, phase = q === 4 ? 0 : NOISE_GRID_PHASE;
        const target = clk + (q <= 8 ? NOISE_START_LOOKAHEAD_FAST : NOISE_START_LOOKAHEAD) + (wasRunning ? NOISE_RESTART_EXTRA : 0);
        const tick = phase + Math.ceil((target - phase) / grid) * grid;
        this.armTimer = tick - clk;
    }

    step(cycles) {
        if (!this.enabled) return 0;

        let total = 0;
        let remaining = cycles;
        const audible = !this.muted && this.vol !== 0;

        while (remaining > 0) {
            const next = this.running ? this.timer : this.armTimer;
            const out = audible ? ((this.lfsr & 1) ^ 1) * this.vol : 0; // Bit 0 inverted

            if (remaining < next) {
                total += out * remaining;
                if (this.running) this.timer -= remaining; else this.armTimer -= remaining;
                remaining = 0;
            } else {
                total += out * next;
                remaining -= next;
                if (!this.running) {
                    this.running = true;
                    this.timer = this.getStage1();
                } else {
                    this.timer = this.getStage1();
                    this.counter = (this.counter + 1) & 0x3FFF;
                    this.checkEdge();
                }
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

    // Armed by enabling the envelope (NRx2 period 0 -> nonzero) on a running channel.
    extraTickEnvelope() {
        if (!this.envExtra) return;
        this.envExtra = false;
        if (!this.enabled) return;
        const newVol = this.vol + this.envDir;
        if (newVol >= 0 && newVol <= 15) this.vol = newVol;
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
            envExtra: this.envExtra,
            clockShift: this.clockShift,
            lfsrWidth: this.lfsrWidth,
            divisorCode: this.divisorCode,
            timer: this.timer,
            running: this.running,
            armTimer: this.armTimer,
            counter: this.counter,
            prevBit: this.prevBit,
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
        this.envExtra = !!data.envExtra;
        this.clockShift = data.clockShift;
        this.lfsrWidth = data.lfsrWidth;
        this.divisorCode = data.divisorCode;
        this.timer = data.timer;
        this.running = data.running ?? this.enabled;
        this.armTimer = data.armTimer | 0;
        this.counter = data.counter | 0;
        this.prevBit = data.prevBit | 0;
        this.lfsr = data.lfsr;
        this.dacEnabled = data.dacEnabled;
    }
}
