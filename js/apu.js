// Pulse duty waveforms: 12.5%, 25%, 50%, 75%
const DUTY_TABLE = [
    [0, 0, 0, 0, 0, 0, 0, 1],
    [1, 0, 0, 0, 0, 0, 0, 1],
    [1, 0, 0, 0, 0, 1, 1, 1],
    [0, 1, 1, 1, 1, 1, 1, 0]
];

// ---------------------------------------------------------------------------
// Timing model (after SameBoy Core/apu.c, read-only reference).
//
// The APU runs on a 2 MHz clock: one APU tick = APU_TICK system cycles. `clk` counts system
// cycles since the APU was powered on, so the tick count is clk >> 1. The pulse and noise
// units and the channel-1 sweep run at 1 MHz, derived from the 2 MHz clock by a divider
// whose phase SameBoy calls lf_div: 1 at power-on (GB_apu_init), toggled by every 2 MHz tick
// (GB_apu_run: `lf_div ^= cycles & 1`), so lfDiv = 1 ^ ((clk >> 1) & 1). A 1 MHz edge (the
// unit SameBoy counts as sweep_cycles) is a tick on which lf_div becomes 0: clk = 2 mod 4.
// A CPU access sees the APU at the end of its M-cycle (cpu.js T_WRITE / T_READ), which is
// what SameBoy's GB_apu_write / GB_apu_read see after GB_apu_run(force); in single speed an
// M-cycle is 2 ticks (lfDiv is 1 at every access), in CGB double speed 1 tick (it alternates).
//
// Hardware revisions where SameBoy distinguishes them: DMG, CGB-C (also stands for CGB-0..B),
// CGB-D and CGB-E. SameBoy's model enum orders them DMG < CGB-C < CGB-D < CGB-E, and its
// `model <= GB_MODEL_CGB_C` tests include the DMG; the numbers below keep that order.
// ---------------------------------------------------------------------------
const APU_TICK = 2;               // system cycles per 2 MHz APU tick
const CLK_MASK = 0x3FFFFFFF;      // clk wraps here (a multiple of every phase it is used for)
export const MODEL_DMG = 0;
export const MODEL_CGB_C = 3;
export const MODEL_CGB_D = 4;
export const MODEL_CGB_E = 5;
// Game Boy Advance (AGB/AGS) in its GBC mode: SameBoy GB_MODEL_AGB_A = 0x207, above CGB_E (0x205), so every
// `<= CGB_C` / `< CGB_D` test treats it like a late CGB and SameBoy's AGB conditionals read `model > CGB_E`.
export const MODEL_AGB = 7;
const CGB_REVISIONS = { C: MODEL_CGB_C, D: MODEL_CGB_D, E: MODEL_CGB_E, AGB: MODEL_AGB };
// NR10 write while a sweep calculation's reload timer has just expired, CGB-C double speed
// (SameBoy nr10_write_glitch: "Two of my CGB-Cs, CGB-A" instance table).
const NR10_CORRUPTION = [7, 7, 5, 7, 3, 3, 5, 7];
// NR43 write on the tick the noise counter reloaded: extra 2 MHz ticks before the next
// increment, by alignment (SameBoy GB_apu_write NR43: {2,1,0,3} above CGB-C, {2,1,4,3} up to it).
const NOISE_RELOAD_ALIGN = [2, 1, 0, 3];
const NOISE_RELOAD_ALIGN_OLD = [2, 1, 4, 3];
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

const MAX_RATE_ADJ = 0.005;     // dynamic rate control limit (+-0.5 %)
const WORKLET_RING_FRAMES = 8192; // must match audio-worklet.js

// The PSG at the boot ROM's hand-over (PC=0100) as Gambatte sets it, setPostBiosState (initstate.cpp):
//   spu.cycleCounter = (cgb ? 0x1E00 : 0x2400) | (cc >> 1 & 0x1FF)      -> frame sequencer position (>> 12) & 7
//   ch1.duty.pos = cgb ? 6 : 3
//   ch1.duty.nextPosUpdate = (spu.cycleCounter & ~1) + (cgb ? (37 - agb) * 2 : 69 * 2)
// with cc = 0x102A0 (+4 on the AGB) / 0x102A0 + 0x8D2C, so cc >> 1 is even and the next duty step is
// exactly that many 2 MHz ticks ahead. Gambatte's values for the CGB hold for a CGB-flagged cartridge
// (the compat-mode boot path of a DMG cartridge takes longer and is not covered by them).
// DMG cross-check against the boot ROM itself: its listing's instruction sequence (VRAM clear, NR52=80
// NR11=80 NR12=F3, logo, the scroll loop polling LY=90 with the two NR13/NR14 notes at H=62/64, logo and
// header check, FF50 write) run through this core from power-on to PC=0100 takes 23440324 cycles: with
// Gambatte's power-on DIV phase (setInitState: cc = 8, divLastUpdate = 0) DIV ends at 0xABCC (mooneye
// boot_div), the NR52 and last NR14 writing instructions start 23210896 and 5621852 cycles before, and the APU this core
// computes from those writes is at frame-sequencer step 1 with ch1 at duty position 2, 24 cycles before
// its step to 3 - the same steps as Gambatte's position 3 with the next step 276 cycles ahead.
// (No CGB boot ROM listing is at hand; the CGB values rest on Gambatte alone.)
function postBootPsg(cgb, agb) {
    const count = cgb ? 0x1E00 : 0x2400;
    return { fsPos: (count >> 12) & 7, pos: cgb ? 6 : 3, next: cgb ? (37 - (agb ? 1 : 0)) * 2 : 69 * 2 };
}

const DMG_POWER_ON_WAVE = [0x84, 0x40, 0x43, 0xAA, 0x2D, 0x78, 0x92, 0x3C, 0x60, 0x59, 0x59, 0xB0, 0x34, 0xB8, 0x2E, 0xDA];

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
        // CGB revision for the quirks SameBoy models per revision ('C' stands for CGB-0..C,
        // 'D', 'E'; 'AGB' = Game Boy Advance, also selected by cpu.gbaMode). Configuration, not machine state.
        // SameSuite targets CGB-E.
        this.cgbRevision = 'E';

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
        this.fsPending = false; // DIV-APU event due before the next APU tick (see stepChunk)
        // The 2 MHz tick grid is odd relative to the CPU's M-cycles (CGB double speed): the DIV-APU event
        // then reaches the APU one M-cycle later (AGE spsw-ch2-lc-delay: "length counter ticks are delayed
        // by 1 m-cycle" after the first, third, ... switch to double speed, not after the second).
        // Gambatte keeps this as the parity of PSG::lastUpdate_: odd after a power-on in normal speed,
        // even after one in double speed, and flipped by every switch back to normal speed.
        this.gridOdd = true;
        this.mLen = 4;          // system cycles per CPU M-cycle (2 in CGB double speed), set by step()
        // Gambatte's PSG clock bookkeeping (sound.cpp), kept to time a pulse retrigger against a duty
        // step that is just due (see pulseNearStep): gcc = CPU T-cycles (Gambatte's cpu cycle counter, 4
        // per M-cycle in either speed), gLast = PSG::lastUpdate_, gCount = PSG::cycleCounter_ (2 MHz ticks).
        this.gcc = 0;
        this.gLast = 0;
        this.gCount = 0;
        this.clk = 0; // system cycles since power-on, mod CLK_MASK + 1 (lfDiv, noise alignment)
        this.duringDivWrite = false; // a DIV write is clocking the frame sequencer (SameBoy during_div_write)

        // Channel-1 sweep pipeline (SameBoy GB_apu_t fields in brackets). The new frequency is
        // computed at a sweep tick from the addend of the previous calculation; the addend for the
        // next one and its overflow check only complete sweepReload + sweepCalc 1 MHz edges later.
        this.sweepCountdown = 0;     // [square_sweep_countdown] 3-bit, +1 per sweep tick, calculates at 7
        this.sweepCalc = 0;          // [square_sweep_calculate_countdown] 1 MHz edges, starts at the shift
        this.sweepReload = 0;        // [square_sweep_calculate_countdown_reload_timer] 1 MHz edges first
        this.sweepAddend = 0;        // [sweep_length_addend]
        this.sweepShadow = 0;        // [shadow_sweep_sample_length]
        this.sweepUnshifted = false; // [unshifted_sweep] calculation started with shift 0
        this.sweepInstant = false;   // [square_sweep_instant_calculation_done]
        this.ch1RestartHold = 0;     // [channel_1_restart_hold] 2 MHz ticks after a trigger
        this.ch1Completed = 0;       // [channel1_completed_addend]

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

    // Hardware model number (MODEL_*), from cgbMode and cgbRevision.
    get model() {
        if (!this.cgbMode) return MODEL_DMG;
        // AGB: cgbRevision 'AGB', or the machine's AGB switch (cpu.gbaMode, reached through mmu.ioHandler)
        const io = this.mmu && this.mmu.ioHandler;
        return io && io.cpu && io.cpu.gbaMode ? MODEL_AGB : (CGB_REVISIONS[this.cgbRevision] ?? MODEL_CGB_E);
    }

    // CGB double speed: the APU then gets one 2 MHz tick per CPU M-cycle instead of two.
    get doubleSpeed() {
        const io = this.mmu && this.mmu.ioHandler;
        return !!(io && io.doubleSpeed);
    }

    // SameBoy apu.lf_div: the 1 MHz phase, 1 at power-on, toggled every 2 MHz tick. With an odd tick
    // grid in double speed (gridOdd) the CPU's accesses fall on the other 1 MHz phase: a channel
    // triggered from off after a switch to double speed starts one tick later (Gambatte
    // speedchange_ch1_nr4init_duty0_pos6_to_pos7_timing_1/2, hardware). Normal speed is unaffected here:
    // its accesses are at lf_div = 1 as SameBoy has them.
    lfDiv() {
        return (((this.clk >> 1) & 1) ^ 1) ^ (this.doubleSpeed && this.gridOdd ? 1 : 0);
    }

    // SameBoy apu.noise_channel.alignment & 3: 2 MHz ticks since power-on, mod 4.
    alignment() {
        return (this.clk >> 1) & 3;
    }

    // CPU write phase of an APU register: T-cycles relative to the CPU's T_WRITE at which the
    // write reaches the APU (0 = at T_WRITE, the end of the M-cycle). SameBoy's cycle_write
    // conflict maps (sm83_cpu.c) give no APU register a phase of its own: the one entry,
    // NR10 in CGB double speed (GB_CONFLICT_NR10_CGB_DOUBLE), still commits the write after
    // all pending cycles (pending - 1, then 1 more); in between it raises
    // apu_output.square_sweep_disable_stepping for CGB-C and older, a flag apu.c never reads.
    // So every APU register (FF10-FF3F, wave RAM included) is written at T_WRITE.
    writePhase(addr) {
        return 0;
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

        // Power on/off clears the whole sweep pipeline (SameBoy GB_apu_init / NR52 memset)
        this.sweepCountdown = 0; this.sweepCalc = 0; this.sweepReload = 0;
        this.sweepAddend = 0; this.sweepShadow = 0; this.sweepUnshifted = false; this.sweepInstant = false;
        this.ch1RestartHold = 0; this.ch1Completed = 0;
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
        this.fsPending = false;
        this.gridOdd = true;
        this.mLen = 4; // single speed: no speed change at the first step
        this.ch3.waveRam.fill(0); // not the previous game's wave
        // Gambatte initstate: lastUpdate_ one CPU cycle before the counter's start, no duty step pending
        this.gcc = 0; this.gLast = -1; this.gCount = 0;
        for (const ch of [this.ch1, this.ch2]) { ch.gNext = -1; ch.gPos = 0; ch.gPeriod = 4096; }
        this.clk = 0;
        this.enabled = true;

        // Clear buffers, accumulators and rate controller
        this.flush();

        this.leftHP = 0;
        this.rightHP = 0;
        this.prevLeft = 0;
        this.prevRight = 0;

        if (this.mmu !== null && this.mmu.bootRomActive) {
            // Power-on for a user-supplied boot ROM: APU off (NR52=0, all registers 0, set by
            // clearRegisters), frame sequencer in step with DIV = 0, wave RAM as on power-up
            // (Pan Docs "Audio details": DMG a fixed pattern, CGB alternating 00/FF).
            this.enabled = false;
            this.fsTimer = 0;
            const w = this.ch3.waveRam;
            if (this.cgbMode) for (let i = 0; i < 16; i++) w[i] = (i & 1) ? 0xFF : 0x00;
            else w.set(DMG_POWER_ON_WAVE);
            return;
        }
        this.setPostBootState();
        if (this.mmu !== null && this.mmu.sgbModel) this.sgbPostBootState();
    }

    // Super Game Boy: its boot ROM plays no chime (Pan Docs "Power Up Sequence": NR52 = $F0, channel 1 not
    // running). The registers keep what it wrote (NR11 $80, NR12 $F3, NR50 $77, NR51 $F3) and the final NR13 $C1 / NR14 $07 (no trigger).
    // Runs after setPostBootState, whose channel-1 duty state is the chime's (postBootPsg): a channel never triggered
    // since the APU's power-on has its duty unit where power-on left it (position 0, no step pending - PulseChannel.reset;
    // Gambatte DutyUnit: nextPosUpdate disabled until the first trigger). The frame sequencer keeps the DMG hand-over's step.
    sgbPostBootState() {
        const ch1 = this.ch1;
        ch1.enabled = false;
        ch1.vol = 0;
        this.nr14 = 0x07;
        ch1.dutyPos = 0; ch1.timer = 0;
        ch1.gPos = 0; ch1.gNext = -1;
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
        // The chime's last note: NR13=C1 NR14=87 (frequency 7C1, a duty step every 252 cycles).
        this.nr13 = 0xC1; this.nr14 = 0x87;
        ch1.freq = 0x7C1;
        ch1.dutyLatch = ch1.duty;
        const io = this.mmu && this.mmu.ioHandler;
        const p = postBootPsg(this.cgbMode, !!(io && io.cpu && io.cpu.gbaMode));
        // Frame sequencer. Gambatte clocks the length counters when its tick counter crosses a
        // multiple of 0x2000 (length_counter.cpp: ((cc >> 13) + n) << 13), the sweep at multiples of
        // 0x4000 (channel1.cpp SweepUnit: ((cc + 2 + cgb * 2) >> 14) + period) << 14) and the envelopes
        // at 0x1000 mod 0x8000 (envelope_unit.cpp: cc - ((cc - 0x1000) & 0x7FFF) + period * 0x8000).
        // This core's step s (length on even steps, sweep on 2 and 6, envelope on 7) is therefore the
        // crossing into Gambatte position (s + 2) & 7, and fsStep, the step about to run, is the
        // current position - 1: CGB 1 -> 0, DMG 2 -> 1. (The phase within the step, the counter's low
        // 12 bits, is DIV's: (cc >> 1) & 0x1FF over 0xE00 / 0x400 is (DIV counter >> 1) & 0xFFF for
        // DIV 0x1EA0 / 0xABCC, which io.reset() gives fsTimer.)
        this.fsStep = (p.fsPos - 1) & 7;
        // Duty unit: the step at Gambatte's nextPosUpdate, `p.next` 2 MHz ticks = 2 * p.next CPU
        // cycles away (normal speed); this core's countdown counts the same cycles to the same step.
        // (DMG: 276 cycles, more than one period of 252 - Gambatte's position 3 holds that long.)
        ch1.dutyPos = p.pos;
        ch1.timer = p.next * APU_TICK;
        // The shadow of Gambatte's PSG (see pulseNearStep) starts from the same state: ticks counted
        // from the hand-over (lastUpdate_ = cc - 1: PSG::loadState with spu.lastUpdate = 0). Its bits
        // below the step are left 0 (Gambatte: DIV's phase, even like 0): the shadow only uses tick
        // differences and parity, and gDivReset / gPowerOn move the pending steps with the count.
        this.gCount = p.fsPos << 12;
        ch1.gPeriod = (2048 - ch1.freq) * 2;
        ch1.gPos = p.pos;
        ch1.gNext = this.gCount + p.next;
    }

    step(cycles) {
        // Large steps (HALT fast-forward passes hundreds of cycles at once) must be
        // split: the sampler below averages everything accumulated in one call into
        // a single sample, so a step spanning several output samples would emit one
        // real sample followed by zeros (audible as rattling). 16 cycles is shorter
        // than one output sample at any realistic sample rate.
        // Chunks also end exactly at frame sequencer events, so every event happens
        // at its exact cycle relative to channel state (PCM12/PCM34 reads see it).
        // While the sweep pipeline runs, chunks follow the CPU's M-cycles (mLen), which is
        // how SameBoy batches GB_apu_run then (its force condition): within one batch the
        // calculation is processed before the restart hold counts down.
        const io = this.mmu !== null ? this.mmu.ioHandler : null;
        const m = io && io.doubleSpeed ? 2 : 4;
        if (m !== this.mLen) { // speed switch
            this.gSpeedChange(this.mLen === 2);
            if (m === 4) this.gridOdd = !this.gridOdd;
        }
        this.mLen = m;
        this.gcc += m === 2 ? cycles * 2 : cycles;
        const fsAt = this.fsAt(); // see stepChunk
        while (cycles > 0) {
            let n = cycles > 16 ? 16 : cycles;
            const ft = this.fsTimer;
            const toFs = ft < fsAt ? fsAt - ft : 8192 - ft + fsAt;
            if (n > toFs) n = toFs;
            if (this.ch1RestartHold !== 0 || this.sweepReload !== 0 || (this.sweepCalc !== 0 && ((this.nr10 & 7) !== 0 || this.sweepUnshifted))) {
                const toB = m - (this.clk & (m - 1));
                if (n > toB) n = toB;
            }
            const ds4 = this.ch4.delayedStart;
            if (ds4 > 0 && n > ds4) n = ds4;
            cycles -= n;
            this.stepChunk(n);
        }
    }

    // fsTimer at which the DIV-APU event becomes due (see stepChunk): the end of the M-cycle that
    // contains the falling edge, one M-cycle later while the tick grid is odd in double speed.
    fsAt() {
        return (this.mLen === 2 && this.gridOdd ? 8192 : 8192 - this.mLen) & 0x1FFF;
    }

    stepChunk(cycles) {
        // Frame Sequencer (512 Hz, DIV-APU): GB Clock = 4194304 Hz, 512 Hz = every
        // 8192 cycles. Free-running (like DIV) even while powered off, so its
        // phase is preserved across power cycles.
        // The DIV bit falls inside the CPU M-cycle that ends at fsTimer = 8192, before that
        // M-cycle's APU ticks (SameBoy timers_run: GB_apu_div_event runs from the DIV
        // increment, then the step adds its 2 MHz ticks - 2, 1 in double speed). So the event
        // is due when fsTimer reaches 8192 - mLen and runs first thing in the next chunk: an
        // access at that point (the end of the previous M-cycle) does not see it yet.
        if (this.fsPending) {
            this.fsPending = false;
            if (this.enabled) this.stepFrameSequencer();
        }
        if (!this.divStopped) {
            const fsAt = this.fsAt();
            const before = this.fsTimer;
            let t = before + cycles;
            if (before < fsAt ? t >= fsAt : t >= 8192 + fsAt) this.fsPending = true;
            if (t >= 8192) t -= 8192;
            this.fsTimer = t;
        }
        if (this.enabled) {
            const c0 = this.clk, c1 = c0 + cycles;
            this.clk = c1 & CLK_MASK;
            // SameBoy GB_apu_run order: sweep pipeline, restart hold, then the channels
            if (this.ch1RestartHold !== 0 || this.sweepReload !== 0 || this.sweepCalc !== 0) this.runSweep(c0, c1);
            // Accumulate integrated samples (Band-limited Synthesis)
            this.accum1 += this.ch1.step(cycles);
            this.accum2 += this.ch2.step(cycles);
            this.accum3 += this.ch3.step(cycles);
            this.accum4 += this.ch4.step(cycles);
            if (this.ch4.delayedStart > 0 && (this.ch4.delayedStart -= cycles) <= 0) {
                this.ch4.delayedStart = 0;
                this.startNoise(this.nr44 | 0x80);
            }
        } else {
            // Powered off: no sequencer clocks or channel stepping, output silence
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
        this.gDivReset();
        if (this.enabled && this.fsTimer >= 4096) {
            this.duringDivWrite = true; // SameBoy during_div_write (see sweepTick)
            this.stepFrameSequencer();
            this.duringDivWrite = false;
        }
        this.fsTimer = 0;
        this.fsPending = false; // the counter restarted: the edge that was due will not come
    }

    // ---- Channel-1 sweep pipeline (SameBoy apu.c) ----

    // Advance the pipeline over the system cycles (c0, c1] (clk values, c1 unwrapped).
    // SameBoy GB_apu_run: `cycles` 2 MHz ticks, `sweep_cycles` 1 MHz edges.
    runSweep(c0, c1) {
        const ticks = (c1 >> 1) - (c0 >> 1);
        let sc = ((c1 + 2) >> 2) - ((c0 + 2) >> 2);
        if (this.sweepReload > sc) {
            this.sweepReload -= sc;
            sc = 0;
        } else {
            if (this.sweepReload !== 0 && this.sweepCalc === 0 && this.sweepInstant) this.sweepDone();
            this.sweepInstant = false;
            sc -= this.sweepReload;
            this.sweepReload = 0;
        }
        // The calculation is paused while the shift is 0 (unless it started with shift 0)
        if (this.sweepCalc !== 0 && ((this.nr10 & 7) !== 0 || this.sweepUnshifted)) {
            if (this.sweepCalc > sc) this.sweepCalc -= sc;
            else { this.sweepCalc = 0; this.sweepDone(); }
        }
        if (this.ch1RestartHold !== 0) this.ch1RestartHold = this.ch1RestartHold > ticks ? this.ch1RestartHold - ticks : 0;
    }

    // SameBoy sweep_calculation_done: the addend for the next update is ready; overflow check
    // ("APU bug: sweep frequency is checked after adding the sweep delta twice").
    sweepDone() {
        const ch1 = this.ch1;
        if (this.ch1RestartHold === 0) this.sweepShadow = ch1.freq;
        if (this.nr10 & 8) this.sweepAddend ^= 0x7FF;
        if (this.sweepShadow + this.sweepAddend > 0x7FF && !(this.nr10 & 8)) ch1.enabled = false;
        this.ch1Completed = this.sweepAddend;
    }

    // SameBoy trigger_sweep_calculation: at a sweep tick (and on NR10 writes) with the
    // countdown at 7 and a non-zero period, the frequency takes the precomputed value and the
    // next calculation starts. Its overflow check comes `1 + lf_div + shift` 1 MHz edges later.
    sweepTick() {
        const nr10 = this.nr10;
        if ((nr10 & 0x70) === 0 || this.sweepCountdown !== 7) return;
        const shift = nr10 & 7;
        const ch1 = this.ch1;
        if (shift !== 0) ch1.freq = (this.sweepAddend + this.sweepShadow + ((nr10 >> 3) & 1)) & 0x7FF;
        if (this.ch1RestartHold === 0) this.sweepAddend = ch1.freq >> shift;
        this.sweepCalc = shift;
        const ds = this.doubleSpeed;
        // (SameBoy: "a hack because DIV write timing is inaccurate")
        this.sweepReload = !ds && this.duringDivWrite ? 1 : 1 + this.lfDiv();
        this.sweepUnshifted = shift === 0;
        this.sweepCountdown = ((nr10 >> 4) & 7) ^ 7;
        if (shift === 0) this.sweepInstant = true;
    }

    // Channel-1 trigger (SameBoy GB_apu_write NR14): reloads the sweep unit. With a non-zero
    // shift the overflow check of the current frequency runs after 2 (3 on CGB-C and older in
    // one 1 MHz phase) + 1 if the channel was off + shift 1 MHz edges; for restart_hold 2 MHz
    // ticks the sweep neither updates the shadow register nor the addend from the frequency.
    sweepTrigger(wasActive) {
        const nr10 = this.nr10;
        const shift = nr10 & 7;
        const lf = this.lfDiv(), ds = this.doubleSpeed, model = this.model;
        this.sweepInstant = false;
        this.sweepShadow = 0;
        this.ch1Completed = 0;
        if (shift !== 0) {
            this.sweepCalc = shift;
            this.sweepReload = ((lf ^ (ds ? 0 : 1)) !== 0 && model <= MODEL_CGB_C) ? 3 : 2;
            this.sweepUnshifted = false;
            if (!wasActive) this.sweepReload++;
            this.sweepAddend = this.ch1.freq >> shift;
        } else {
            this.sweepAddend = 0;
        }
        this.ch1RestartHold = 2 - lf + (this.cgbMode && model !== MODEL_CGB_D ? 2 : 0);
        this.sweepCountdown = ((nr10 >> 4) & 7) ^ 7;
        // A trigger right before a sweep clock edge does not count that edge (Gambatte
        // channel1.cpp SweepUnit::nr4Init: the first event is `period` edges after
        // `(cc + 2 + cgb * 2) >> 14`, i.e. an edge less than 2 (4 on the CGB) 2 MHz ticks ahead
        // is already behind the trigger). Window measured against the CPU access as this core
        // sees it (end of the M-cycle): the edge is due within 4 (DMG) / 8 (CGB) cycles;
        // hardware: gambatte/sound/ch1_init_reset_sweep_counter_timing_1..12.
        if ((this.fsStep & 3) === 2 && !this.divStopped && 8192 - this.fsTimer <= (this.cgbMode ? 8 : 4)) {
            this.sweepCountdown = (this.sweepCountdown - 1) & 7;
        }
    }

    // NR10 write (SameBoy GB_apu_write NR10 + nr10_write_glitch).
    writeNr10(value) {
        if (this.sweepCalc !== 0 || this.sweepReload !== 0) this.nr10WriteGlitch(value);
        let oldNegate = (this.nr10 & 8) !== 0;
        this.nr10 = value;
        if (this.model <= MODEL_CGB_C) oldNegate = true;
        // Leaving negate mode after a negate calculation disables the channel (the completed
        // addend is the negated delta, so the sum overflows)
        if (this.sweepShadow + this.ch1Completed + (oldNegate ? 1 : 0) > 0x7FF && !(value & 8)) this.ch1.enabled = false;
        this.sweepTick();
    }

    // SameBoy nr10_write_glitch: an NR10 write while a calculation is pending. Called before
    // this.nr10 takes the new value.
    nr10WriteGlitch(value) {
        const lf = this.lfDiv(), ds = this.doubleSpeed;
        if (this.model <= MODEL_CGB_C) {
            if (this.sweepReload === 1 && !lf) {
                if (ds) this.sweepCalc = NR10_CORRUPTION[this.sweepCalc & 7];
            } else if (this.sweepReload > 1) {
                if (ds) this.sweepCalc = value & 7;
            } else if (this.sweepCalc !== 0) {
                let zombieStep = false;
                if (!(this.nr10 & 7)) zombieStep = (lf ^ (ds ? 1 : 0)) !== 0;
                else if (ds && this.sweepCalc === 1) zombieStep = true;
                if (zombieStep) {
                    this.sweepCalc--;
                    if (this.sweepCalc <= 1) { this.sweepCalc = 0; this.sweepDone(); }
                }
            }
        } else {
            if (this.sweepReload === 2) {
                // Countdown just reloaded: it reloads again from the new shift
                this.sweepCalc = value & 7;
                if (this.sweepCalc === 0) this.sweepReload = 0;
            }
            if ((value & 7) && !(this.nr10 & 7) && !lf && this.sweepCalc > 1) {
                this.sweepCalc--;
                if (this.sweepCalc === 0) this.sweepDone();
            }
        }
    }

    // First duty step of a pulse trigger, in 2 MHz ticks (SameBoy GB_apu_write NRx4:
    // sample_countdown = (length ^ 0x7FF) * 2 + delay, the step comes after countdown + 1 ticks;
    // delay = 6 - lf_div from off (6 + lf_div on CGB-C and older in double speed), and
    // 4 - lf_div for a running channel: "if already active, sound starts 2 (2MHz) ticks earlier").
    pulseStartTicks(ch, wasActive) {
        const lf = this.lfDiv();
        const delay = wasActive ? 4 - lf
            : 6 + (this.model < MODEL_CGB_D && this.doubleSpeed ? lf : -lf);
        return (ch.freq ^ 0x7FF) * 2 + delay + 1;
    }

    // ---- Gambatte PSG clock (sound.cpp, duty_unit.cpp) ----
    // The PSG counts 2 MHz ticks (cycleCounter_) up to the CPU time of the last update (lastUpdate_,
    // CPU cycles, 2 per tick in normal speed, 4 in double speed). Each pulse channel keeps the tick of
    // its next duty step (DutyUnit::nextPosUpdate_, gNext, -1 = none), its position and period.
    gSync() {
        const sh = this.mLen === 2 ? 2 : 1;
        const n = Math.floor((this.gcc - this.gLast) / (1 << sh));
        if (n > 0) { this.gLast += n << sh; this.gCount += n; }
    }

    // DutyUnit::updatePos: the steps due by the PSG's tick count have happened.
    gUpdatePos(ch) {
        if (ch.gNext >= 0 && this.gCount >= ch.gNext) {
            const inc = Math.floor((this.gCount - ch.gNext) / ch.gPeriod) + 1;
            ch.gNext += ch.gPeriod * inc;
            ch.gPos = (ch.gPos + inc) & 7;
        }
    }

    // DutyUnit::resetCc: the tick count moves from `old` to gCount; pending steps keep their distance.
    gResetCc(old) {
        const now = this.gCount;
        for (const ch of [this.ch1, this.ch2]) {
            if (ch.gNext < 0) continue;
            this.gCount = old;
            this.gUpdatePos(ch);
            this.gCount = now;
            ch.gNext -= old - now;
        }
    }

    // PSG::divReset: the tick counter's bits below the frame sequencer restart with DIV.
    gDivReset() {
        this.gSync();
        const off = this.mLen === 2 ? this.gLast & 1 : 0;
        const c = this.gCount + off;
        const old = this.gCount;
        this.gCount = (c - (c & 0xFFF)) + 2 * (c & 0x800) - off;
        this.gResetCc(old);
    }

    // PSG::speedChange, `ds` = the speed being left (Gambatte calls it before KEY1 flips): an
    // up-switch takes back half the ticks counted since the DIV reset of the switch and the odd tick.
    gSpeedChange(ds) {
        this.gSync();
        if (ds) { this.gLast -= 1; return; }
        const c = this.gCount;
        this.gCount = c - ((c & 0xFFF) >> 1) - (this.gLast & 1);
        this.gResetCc(c);
    }

    // PSG::reset (NR52 power-on): the counter keeps its frame-sequencer phase, lastUpdate_ is
    // re-aligned to the M-cycle grid; channels start with no duty step pending at position 0.
    gPowerOn() {
        this.gSync();
        const ds = this.mLen === 2 ? 1 : 0;
        const c = this.gCount + (this.gLast & ds);
        this.gCount = (c & 0xFFF) + 2 * (~(c + 1 + (ds ^ 1)) & 0x800);
        this.gLast = ((this.gLast + 3) & -4) - (ds ^ 1);
        for (const ch of [this.ch1, this.ch2]) { ch.gNext = -1; ch.gPos = 0; ch.gPeriod = 4096; }
    }

    // A frequency write (DutyUnit::setFreq): steps up to now at the old period.
    gFreq(ch, f) {
        this.gSync();
        this.gUpdatePos(ch);
        ch.gPeriod = (2048 - f) * 2;
    }

    // CGB-C and older (Gambatte's CGB model; DMG behaves alike: no speed switch), retrigger of a
    // running channel: a duty step the PSG has already counted still happens first (the position is
    // not held), although this core's own countdown has not reached it yet. Gambatte DutyUnit::
    // nr4Change: updatePos(cc) at the access, then the next step at cc - (cc - ref) % 2 + period + 4
    // - 2 * master, ref = !(lastUpdate_ & doubleSpeed) - so a step lands up to two ticks before this
    // core's (SameBoy) countdown, depending on the tick count's parity and lastUpdate_'s phase, which
    // DIV resets, NR52 power-ons and speed switches move (PSG::divReset/reset/speedChange).
    // Hardware: gambatte/sound/ch1_duty0_pos6_to_pos7_timing_*, gambatte/speedchange*_ch1_duty0_*.
    // `ch.gPos` is resynchronised at every trigger, so only that one step can differ.
    pulseNearStep(ch, wasActive) {
        if (wasActive && this.model < MODEL_CGB_D && ch.gNext >= 0 && ch.timer > 0 && ch.gPos === ((ch.dutyPos + 1) & 7)) ch.forceStep();
        const ref = this.mLen === 2 ? (this.gLast & 1) ^ 1 : 1;
        const p = this.gCount;
        ch.gNext = p - ((p - ref) & 1) + ch.gPeriod + 4 - (wasActive ? 2 : 0);
        ch.gPos = ch.dutyPos;
    }

    // A channel trigger in the step before an envelope event, up to 2 ticks (4 cycles) short of
    // it, loads the period counter one longer: the next envelope event does not count (Gambatte
    // envelope_unit.cpp nr4Init: if (((cc + 2) & 0x7000) == 0) ++period, cc being the access
    // as this core sees it, the end of the M-cycle). Hardware: gambatte/sound/
    // ch2_init_reset_env_counter_timing_1..16. Time to the event (the DIV-APU event of step 7):
    envFirstSkipped() {
        const toEv = ((7 - this.fsStep) & 7) * 8192 + 8192 - this.fsTimer;
        return toEv > 4 && toEv <= 8196;
    }

    // Noise trigger (SameBoy GB_apu_write NR44). On the DMG a trigger off the 1 MHz grid
    // (alignment & 3 != 0) only takes effect 6 ticks later (dmg_delayed_start), as a rewrite
    // of NR44 with the trigger bit.
    triggerNoise(val) {
        if (!this.cgbMode && this.alignment() !== 0) {
            this.writeLenTrigger(this.ch4, val, 64, false);
            this.ch4.delayedStart = 6 * APU_TICK;
            return;
        }
        if (this.writeLenTrigger(this.ch4, val, 64)) this.ch4.trigger(this.envFirstSkipped(), this.alignment(), this.model, this.doubleSpeed);
    }

    startNoise(val) {
        if (this.writeLenTrigger(this.ch4, val, 64)) this.ch4.trigger(this.envFirstSkipped(), this.alignment(), this.model, this.doubleSpeed);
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

        // AGB: channel 3 stopped by its length counter keeps another wave byte as its sample (SameBoy GB_apu_div_event,
        // `is_active[GB_WAVE] && model > GB_MODEL_CGB_E`): sample_countdown 0 (read due on the next tick) - the byte
        // ((index + 1) & 0xF) >> 1, countdown 9 - byte 0. Countdown n = a read n + 1 ticks ahead (WaveChannel.trigger).
        const ch3 = this.ch3;
        if ((step & 1) === 0 && ch3.enabled && ch3.lenEnabled && ch3.len === 1 && this.model > MODEL_CGB_E) {
            const n = Math.ceil(ch3.timer / APU_TICK) - 1;
            if (n === 0) ch3.sampleBuf = ch3.waveRam[((ch3.pos + 1) & 0xF) >> 1];
            else if (n === 9) ch3.sampleBuf = ch3.waveRam[0];
        }
        if ((step & 1) === 0) { // 0, 2, 4, 6 -> Length
            this.ch1.tickLength();
            this.ch2.tickLength();
            this.ch3.tickLength();
            this.ch4.tickLength();
        }

        if (step === 2 || step === 6) { // 2, 6 -> Sweep (SameBoy GB_apu_div_event: div_divider & 3 == 3)
            this.sweepCountdown = (this.sweepCountdown + 1) & 7;
            this.sweepTick();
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
        if (this.model > MODEL_CGB_E) { left = this.agbMix(s1, s2, s3, s4, lm); right = this.agbMix(s1, s2, s3, s4, rm); }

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

    // AGB mixer (SameBoy apu.c update_sample_internal / GB_apu_is_DAC_enabled for `model > GB_MODEL_CGB_E`; Pan Docs
    // "Game Boy Advance audio"): mixing is digital, there are no channel DACs. Per channel SameBoy outputs
    // 0xF - x with x = 2 * sample + bias when routed (NR51), else a silence value; bias = the current volume of an
    // active pulse / noise channel; channel 3 is inverted (sample ^ 0xF, bias 0) and its silence is 14 (pulse /
    // noise: 0). This mixer adds samples with the opposite sign and half the scale (CGB: x = 2 * sample, here
    // sample), so the same channel term is x / 2. s1..s4: the channels' mean samples over this output sample.
    agbMix(s1, s2, s3, s4, mask) {
        const c1 = this.ch1, c2 = this.ch2, c4 = this.ch4;
        let v = 0;
        if ((mask & 1) && !c1.muted) v += s1 + (c1.enabled ? c1.vol / 2 : 0);
        if ((mask & 2) && !c2.muted) v += s2 + (c2.enabled ? c2.vol / 2 : 0);
        v += (mask & 4) && !this.ch3.muted ? 15 - s3 : 7;
        if ((mask & 8) && !c4.muted) v += s4 + (c4.enabled ? c4.vol / 2 : 0);
        return v;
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
        // AGB: no access while channel 3 plays - reads FF, writes ignored (SameBoy GB_apu_read / GB_apu_write,
        // `model > GB_MODEL_CGB_E`; Gambatte Channel3::waveRamRead/Write agb_; Pan Docs "Wave pattern RAM")
        if (this.model > MODEL_CGB_E) return -1;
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
    // CGB-C and older: a pulse channel whose duty step lands exactly on the cycle of the read, from
    // a zero sample, still reads 0 (SameBoy pcm_mask, SameSuite channel_1_freq_change_timing-cgb0BC).
    readPcm(addr) {
        if (addr === 0xFF76) {
            const old = this.cgbMode && this.model <= MODEL_CGB_C;
            return (old && this.ch1.pcmGlitch ? 0 : this.ch1.getOutput()) | ((old && this.ch2.pcmGlitch ? 0 : this.ch2.getOutput()) << 4);
        }
        return this.ch3.getOutput() | (this.ch4.getOutput() << 4);
    }

    // PulseChannel.setFreq `old`: SameBoy GB_apu_write NR14/NR24 runs its >= $700 -> < $700 frequency-change step on
    // CGB-D/E always, on every other model only when sample_countdown is odd ("On an AGB, as well as on CGB C and
    // earlier ... it behaves slightly different"): SameSuite channel_1_freq_change_timing-A / -cgb0BC vs -cgbDE.
    oldFreqChange() {
        const m = this.model;
        return m <= MODEL_CGB_C || m > MODEL_CGB_E;
    }

    // NRx4 length-enable / trigger bookkeeping shared by all channels.
    // Returns true when the channel should be triggered.
    // Extra length clocking: if the next frame sequencer step doesn't clock
    // length, enabling length (0 -> 1) clocks it once now, and a trigger that
    // reloads an expired counter with length enabled loads max - 1.
    // reload = false: a trigger whose start is deferred (DMG noise, see triggerNoise) only
    // gets the length-enable clocking now.
    writeLenTrigger(ch, val, maxLen, reload = true) {
        const extra = (this.fsStep & 1) !== 0 || this.fsSkip;
        const wasEnabled = ch.lenEnabled;
        ch.lenEnabled = (val & 0x40) !== 0;
        if (extra && !wasEnabled && ch.lenEnabled && ch.len > 0) {
            ch.len--;
            if (ch.len === 0 && !(val & 0x80)) ch.enabled = false;
        }
        if (!(val & 0x80) || !reload) return false;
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
            case 0xFF10: this.writeNr10(val); break;
            case 0xFF11: this.nr11 = val; this.ch1.len = 64 - (val & 0x3F); this.ch1.duty = (val >> 6) & 3; break;
            case 0xFF12: this.nr12 = val; this.ch1.updateEnvelope(val); break;
            case 0xFF13: this.nr13 = val; this.gFreq(this.ch1, (this.ch1.freq & 0x700) | val); this.ch1.setFreq((this.ch1.freq & 0x700) | val); break;
            case 0xFF14: {
                this.nr14 = val;
                const ch1 = this.ch1;
                this.gFreq(ch1, (ch1.freq & 0x0FF) | ((val & 7) << 8));
                ch1.setFreq((ch1.freq & 0x0FF) | ((val & 7) << 8), this.oldFreqChange());
                const wasActive = ch1.enabled;
                if (this.writeLenTrigger(ch1, val, 64)) {
                    this.pulseNearStep(ch1, wasActive);
                    ch1.trigger(this.envFirstSkipped(), this.pulseStartTicks(ch1, wasActive));
                    this.sweepTrigger(wasActive);
                }
                break;
            }

            case 0xFF16: this.nr21 = val; this.ch2.len = 64 - (val & 0x3F); this.ch2.duty = (val >> 6) & 3; break;
            case 0xFF17: this.nr22 = val; this.ch2.updateEnvelope(val); break;
            case 0xFF18: this.nr23 = val; this.gFreq(this.ch2, (this.ch2.freq & 0x700) | val); this.ch2.setFreq((this.ch2.freq & 0x700) | val); break;
            case 0xFF19: {
                this.nr24 = val;
                const ch2 = this.ch2;
                this.gFreq(ch2, (ch2.freq & 0x0FF) | ((val & 7) << 8));
                ch2.setFreq((ch2.freq & 0x0FF) | ((val & 7) << 8), this.oldFreqChange());
                const wasActive = ch2.enabled;
                if (this.writeLenTrigger(ch2, val, 64)) {
                    this.pulseNearStep(ch2, wasActive);
                    ch2.trigger(this.envFirstSkipped(), this.pulseStartTicks(ch2, wasActive));
                }
                break;
            }

            case 0xFF1A: this.nr30 = val; this.ch3.dacEnabled = (val & 0x80) !== 0; if (!this.ch3.dacEnabled) this.ch3.enabled = false; break;
            case 0xFF1B: this.nr31 = val; this.ch3.len = 256 - val; break;
            case 0xFF1C: this.nr32 = val; this.ch3.volCode = (val >> 5) & 3; break;
            case 0xFF1D: this.nr33 = val; this.ch3.freq = (this.ch3.freq & 0x700) | val; break;
            case 0xFF1E: {
                this.nr34 = val;
                this.ch3.freq = (this.ch3.freq & 0x0FF) | ((val & 7) << 8);
                const wasPlaying = this.ch3.enabled;
                if (this.writeLenTrigger(this.ch3, val, 256)) this.ch3.trigger(wasPlaying, this.cgbMode);
                break;
            }

            case 0xFF20: this.nr41 = val; this.ch4.len = 64 - (val & 0x3F); break;
            case 0xFF21:
                this.nr42 = val;
                if (!(val & 0xF8)) this.ch4.dacOff(this.cgbMode);
                this.ch4.updateEnvelope(val);
                break;
            case 0xFF22: this.nr43 = val; this.ch4.updateFreq(val, this.alignment(), this.model); break;
            case 0xFF23:
                this.nr44 = val;
                if (val & 0x80) this.triggerNoise(val);
                else this.writeLenTrigger(this.ch4, val, 64);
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
                    this.gPowerOn();
                    this.gridOdd = !this.doubleSpeed;
                    this.clk = 0;
                    this.clearRegisters(); // duty positions and wave sample buffer start at 0
                    this.fsStep = 0;       // next DIV-APU event is step 0 (but see fsSkip)
                    this.fsSkip = this.fsTimer + this.mLen >= 4096; // DIV bit already set (as of the end of this M-cycle): the first event is skipped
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
            fsPending: this.fsPending,
            gridOdd: this.gridOdd,
            gcc: this.gcc, gLast: this.gLast, gCount: this.gCount,
            clk: this.clk,
            sweep: {
                countdown: this.sweepCountdown, calc: this.sweepCalc, reload: this.sweepReload,
                addend: this.sweepAddend, shadow: this.sweepShadow, unshifted: this.sweepUnshifted,
                instant: this.sweepInstant, hold: this.ch1RestartHold,
                completed: this.ch1Completed,
            },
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
        // (Older savestates clocked the event at fsTimer = 8192: one within the last M-cycle is due.)
        this.fsPending = 'fsPending' in data ? !!data.fsPending : this.fsTimer >= 8192 - 4;
        this.gridOdd = 'gridOdd' in data ? !!data.gridOdd : false;
        this.clk = (data.clk | 0) & CLK_MASK;
        this.gcc = +data.gcc || 0; this.gLast = +data.gLast || 0; this.gCount = +data.gCount || 0;
        this.flush();
        if (data.ch1) this.ch1.load(data.ch1);
        if (data.ch2) this.ch2.load(data.ch2);
        if (data.ch3) this.ch3.load(data.ch3);
        if (data.ch4) this.ch4.load(data.ch4);
        const s = data.sweep;
        if (s) {
            this.sweepCountdown = s.countdown & 7; this.sweepCalc = s.calc | 0; this.sweepReload = s.reload | 0;
            this.sweepAddend = s.addend & 0x7FF; this.sweepShadow = s.shadow & 0x7FF;
            this.sweepUnshifted = !!s.unshifted; this.sweepInstant = !!s.instant;
            this.ch1RestartHold = s.hold | 0; this.ch1Completed = s.completed & 0x7FF;
        } else {
            // Older savestates (shadowFreq / sweepTimer model): the pipeline is idle, the next
            // update adds the delta of the shadow frequency, the countdown reaches 7 when the
            // old timer would have reached 0.
            const c = data.ch1 || {};
            const shift = this.nr10 & 7;
            this.sweepShadow = (c.shadowFreq | 0) & 0x7FF;
            this.sweepAddend = this.sweepShadow >> shift;
            if ((this.nr10 & 8) && shift) this.sweepAddend ^= 0x7FF;
            this.sweepCountdown = (7 - ((c.sweepTimer | 0) || 8)) & 7;
            this.sweepCalc = 0; this.sweepReload = 0; this.sweepUnshifted = false; this.sweepInstant = false;
            this.ch1RestartHold = 0; this.ch1Completed = c.sweepNegUsed ? this.sweepAddend : 0;
        }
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

        // Gambatte DutyUnit (APU.pulseNearStep): tick of the next duty step (-1 none), position, period
        this.gNext = -1; this.gPos = 0; this.gPeriod = 4096;
        this.pcmGlitch = false; // the last duty step landed on the last cycle stepped, from a zero output (not saved)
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

        // (Channel 1's frequency sweep lives in the APU: SameBoy keeps it in gb->apu too.)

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
    }

    updateEnvelope(val) {
        if (this.enabled) envelopeWriteGlitch(this, val);
        this.envVol = (val >> 4) & 0xF;
        this.envDir = (val & 8) ? 1 : -1;
        this.envPeriod = (val & 7);
        this.dacEnabled = (val & 0xF8) !== 0;
        if (!this.dacEnabled) this.enabled = false;
    }

    // Frequency write. The reload at a timer expiry samples the frequency a few
    // cycles late: a write within 3 cycles after the expiry still applies to it.
    // CGB-C and older (old): a frequency change from >= 0x700 to < 0x700 only counts on the very
    // cycle of the expiry (SameBoy GB_apu_write NR14: sample_countdown & 1 for those models
    // outside CGB-D/E; SameSuite channel_1_freq_change_timing-cgb0BC).
    setFreq(f, old = false) {
        const win = old && (this.freq & 0x700) === 0x700 && (f & 0x700) !== 0x700 ? 2 : 4;
        if (this.enabled && this.since < win) this.timer += (this.freq - f) * 4;
        this.freq = f;
    }

    // envSkip: APU.envFirstSkipped(). startTicks: 2 MHz ticks to the
    // first duty step (APU.pulseStartTicks: it depends on the 1 MHz phase and on whether the
    // channel was running, which is what keeps every duty step on the 1 MHz grid).
    trigger(envSkip, startTicks) {
        const wasEnabled = this.enabled;
        this.enabled = true;
        this.vol = this.envVol;
        this.envTimer = this.envPeriod || 8;
        if (envSkip) this.envTimer++; // the next envelope event does not count
        this.envRunning = true;
        this.envExtra = false;
        this.since = 1000;
        if (!wasEnabled) this.suppressed = true;
        this.timer = startTicks * APU_TICK;
        if (!this.dacEnabled) this.enabled = false;
    }

    step(cycles) {
        this.pcmGlitch = false;
        if (!this.enabled) return 0; // duty position and countdown stay frozen (CGB; SameBoy GB_apu_run)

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
                if (remaining === 0 && currentOut === 0) this.pcmGlitch = true; // see APU.readPcm
            }
        }
        return total;
    }

    // The next duty step happens now (APU.pulseNearStep).
    forceStep() {
        this.dutyPos = (this.dutyPos + 1) & 7;
        this.dutyLatch = this.duty;
        this.suppressed = false;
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
            gNext: this.gNext, gPos: this.gPos, gPeriod: this.gPeriod,
            vol: this.vol,
            envVol: this.envVol,
            envDir: this.envDir,
            envPeriod: this.envPeriod,
            envTimer: this.envTimer,
            envRunning: this.envRunning,
            envExtra: this.envExtra,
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
        // (older savestates: no Gambatte duty step pending, see APU.pulseNearStep)
        this.gNext = typeof data.gNext === 'number' ? data.gNext : -1;
        this.gPos = (data.gPos | 0) & 7;
        this.gPeriod = data.gPeriod > 0 ? data.gPeriod : 4096;
        this.vol = data.vol;
        this.envVol = data.envVol;
        this.envDir = data.envDir;
        this.envPeriod = data.envPeriod;
        this.envTimer = data.envTimer;
        this.envRunning = data.envRunning ?? true;
        this.envExtra = !!data.envExtra;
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

    // NR34 trigger (SameBoy GB_apu_write NR34). wasActive: the channel was playing.
    // A retrigger on the tick right before a sample read (SameBoy sample_countdown == 0: the
    // read is the next 2 MHz tick) refills the sample buffer from byte 0, and on the DMG first
    // corrupts wave RAM: the byte about to be read is copied to byte 0 if it is one of bytes
    // 0-3; otherwise the first byte of its 4-byte block becomes the bitwise majority of
    // bytes 0, block start and the byte itself, and that block is copied to bytes 0-3.
    trigger(wasActive, cgb) {
        if (wasActive && this.timer > 0 && this.timer <= APU_TICK) {
            const ram = this.waveRam;
            if (!cgb) {
                const offset = ((this.pos + 1) >> 1) & 0xF; // byte about to be read
                if (offset < 4) {
                    ram[0] = ram[offset];
                } else {
                    const base = offset & ~3;
                    const a = ram[0], b = ram[base], c = ram[offset];
                    ram[base] = (a & b) | (a & c) | (b & c);
                    ram.copyWithin(0, base, base + 4);
                }
            }
            this.sampleBuf = ram[0];
        }
        this.enabled = this.dacEnabled;
        // Position resets; otherwise the buffered sample plays first and the next read is
        // index 1. SameBoy: sample_countdown = (length ^ 0x7FF) + 3, read after countdown + 1 ticks.
        this.pos = 0;
        this.timer = ((this.freq ^ 0x7FF) + 4) * APU_TICK;
        this.readAge = -1;
    }

    // Wave RAM index the CPU reaches while the channel plays, or -1. CGB: always the byte being
    // played. DMG: only if the 2 MHz tick that ended at the access read wave RAM (SameBoy
    // wave_form_just_read: a read on the last tick of the run before the access).
    accessIndex(cgb) {
        if (cgb) return this.pos >> 1;
        return (this.readAge >= 0 && this.readAge < APU_TICK) ? (this.pos >> 1) : -1;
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

        // The LFSR is clocked by a 14-bit counter that increments every `period()` system
        // cycles (SameBoy: every (NR43 & 7) * 4 2 MHz ticks, 2 for code 0); the LFSR steps on a
        // rising edge of counter bit clockShift. As in SameBoy (apu.c GB_apu_run /
        // prepare_noise_start) the counter is never cleared by a trigger: it keeps counting in
        // the background after the channel stops (until its DAC is turned off or the APU powered
        // off), and a trigger only reloads the countdown to the next increment.
        this.timer = 0;            // [counter_countdown * 2] system cycles to the next increment, 0 = unset
        this.counter = 0;          // [counter]
        this.lfsr = 0x7FFF;        // complement of SameBoy's lfsr (output = bit 0 inverted)
        this.counterActive = false; // [noise_counter_active] DAC was on at the trigger
        this.bgActive = false;      // [noise_background_counter_active] counting after the channel stopped
        this.startedDacOff = false; // [noise_started_with_dac_disabled]
        this.didStep = false;       // [did_step_counter]
        this.reloaded = false;      // [countdown_reloaded] the counter incremented at the end of the last step
        this.delayedStart = 0;      // DMG: system cycles until a deferred trigger takes effect (APU.triggerNoise)
    }

    reset() {
        this.enabled = false;
        this.lenEnabled = false;
        this.vol = 0; this.envTimer = 0; this.envRunning = false;
        this.updateEnvelope(0);
        this.clockShift = 0; this.lfsrWidth = 0; this.divisorCode = 0;
        this.timer = 0; this.counter = 0; this.lfsr = 0x7FFF;
        this.counterActive = false; this.bgActive = false; this.startedDacOff = false;
        this.didStep = false; this.reloaded = false; this.delayedStart = 0;
    }

    updateEnvelope(val) {
        if (this.enabled) envelopeWriteGlitch(this, val);
        this.envVol = (val >> 4) & 0xF;
        this.envDir = (val & 8) ? 1 : -1;
        this.envPeriod = (val & 7);
        this.dacEnabled = (val & 0xF8) !== 0;
        if (!this.dacEnabled) this.enabled = false;
    }

    // NR42 write that turns the DAC off (SameBoy GB_apu_write NR42), before updateEnvelope.
    dacOff(cgb) {
        if (this.enabled && this.divisorCode !== 0) {
            if (this.timer <= 2 * APU_TICK) this.counter = (this.counter + 1) & 0x3FFF;
            this.bgActive = false;
        }
        if (!cgb) this.bgActive = false; // DMG: stops counting, even after length expiry
        this.counterActive = false;
    }

    // NR43 write. a: alignment (2 MHz ticks since power-on, mod 4).
    updateFreq(val, a = 0, model = MODEL_CGB_E) {
        this.clockShift = (val >> 4) & 0xF;
        this.lfsrWidth = (val & 8) ? 1 : 0; // 0=15, 1=7
        this.divisorCode = val & 7;
        // A write on the very tick the counter reloaded restarts the countdown with the new period
        // plus an alignment-dependent offset (SameBoy GB_apu_write NR43, countdown_reloaded);
        // otherwise the running countdown finishes first and the new period applies after it.
        if (this.reloaded) {
            const div = this.divisorCode ? this.divisorCode * 4 : 2; // 2 MHz ticks
            const extra = div === 2 ? 0 : (model > MODEL_CGB_C ? NOISE_RELOAD_ALIGN : NOISE_RELOAD_ALIGN_OLD)[a & 3];
            this.timer = (div + extra) * APU_TICK;
        }
        // Selecting a different counter bit never steps the LFSR at once here: the edge is
        // detected between consecutive counter values (SameBoy's NR43 glitch steps are not modelled).
    }

    // System cycles between counter increments
    period() {
        return this.divisorCode === 0 ? 2 * APU_TICK : this.divisorCode * 4 * APU_TICK;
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

    // NR44 trigger. a: alignment (2 MHz ticks since power-on, mod 4).
    trigger(envSkip, a, model, ds) {
        this.vol = this.envVol;
        this.envTimer = this.envPeriod || 8;
        if (envSkip) this.envTimer++; // the next envelope event does not count
        this.envRunning = true;
        this.envExtra = false;
        this.prepareStart(a, model, ds);
        this.didStep = (a & 3) === 2;
        this.enabled = this.dacEnabled;
    }

    // SameBoy prepare_noise_start: the countdown to the first counter increment after a
    // trigger, in 2 MHz ticks, from the divisor, the alignment, the model and whether the
    // channel / the background counter were running. Called before `enabled` is updated.
    prepareStart(a, model, ds) {
        const active = this.enabled;
        this.counterActive = this.dacEnabled;
        const wasStartedDacOff = this.startedDacOff;
        this.startedDacOff = !this.counterActive;
        let divisor = this.divisorCode;
        const wasBg = this.bgActive;
        this.bgActive = true;
        let instantStep = false, div1Glitch = false;
        const cd = this.timer / APU_TICK; // previous countdown in ticks

        if (divisor > 1 && cd === 1) {
            this.counter = (this.counter + 1) & 0x3FFF;
        } else if (divisor > 1 && cd === 2 && active && model <= MODEL_CGB_C && ds) {
            this.counter = (this.counter + 1) & 0x3FFF;
        } else if (cd === 2 && (a & 3) === 0 && active) {
            if (divisor === 0) {
                divisor = 8;
            } else if (divisor === 1) {
                if (!this.didStep) div1Glitch = true;
                const oldBit = (this.counter >> this.clockShift) & 1;
                this.counter = (this.counter + 1) & 0x3FFF;
                const newBit = (this.counter >> this.clockShift) & 1;
                if (newBit && !oldBit) instantStep = true;
            }
        }
        let t = divisor === 0 ? 6 : divisor * 4 + 6;
        if (a & 1) {
            if (!divisor) {
                if (model <= MODEL_CGB_C) t++;
                else if (wasBg) t--;
                else t++;
            } else if (a & 2) {
                if (divisor === 1 && !active) t++;
                else t -= 3;
            } else {
                t--;
                if (divisor === 1 && active) t -= 4;
            }
        } else if (divisor) {
            if (a & 2) {
                if (ds && model <= MODEL_CGB_C && divisor === 1) t += 2;
                else t -= 2;
            } else if (divisor > 1 && (!ds || model > MODEL_CGB_C)) {
                t -= 4;
            } else if (divisor === 1 && active && this.clockShift === 0) {
                t -= 4;
            }
        } else if (ds && model <= MODEL_CGB_C) {
            t += 2;
        }
        // Background counting glitches
        if (divisor > 1) {
            if (!this.counterActive && !(a & 3)) t += 4;
        } else if (wasBg && !active && !(a & 3)) {
            if (divisor === 0) { if (wasStartedDacOff) t += 28; }
            else t -= 4;
        }
        if (!divisor && model <= MODEL_CGB_C && wasBg && !active && ds) t--;
        if (div1Glitch) t -= 4;
        this.timer = t * APU_TICK;

        // SameBoy: lfsr = 0x0055 in this edge case ("confirmed ... despite being seemingly
        // arbitrary"), else 0; complemented here.
        this.lfsr = (!divisor && active && (a & 3) === 3) ? (0x7FFF & ~0x0055) : 0x7FFF;
        if (instantStep) this.clockLfsr();
    }

    step(cycles) {
        if (!this.enabled) {
            // Background counting: the counter keeps running, the LFSR does not step
            if (this.bgActive || this.counterActive) this.countSilently(cycles);
            return 0;
        }

        let total = 0;
        let remaining = cycles;
        const audible = !this.muted && this.vol !== 0;
        const p = this.period();
        if (this.timer === 0) this.timer = p;
        let out = audible ? ((this.lfsr & 1) ^ 1) * this.vol : 0; // Bit 0 inverted

        while (remaining >= this.timer) {
            const run = this.timer;
            total += out * run;
            remaining -= run;
            this.timer = p;
            const old = this.counter;
            const c = (old + 1) & 0x3FFF;
            this.counter = c;
            this.didStep = true;
            // Clock the LFSR on a rising edge of the selected counter bit
            if (((c & ~old) >> this.clockShift) & 1) {
                this.clockLfsr();
                if (audible) out = ((this.lfsr & 1) ^ 1) * this.vol;
            }
        }
        if (remaining > 0) {
            total += out * remaining;
            this.timer -= remaining;
            this.reloaded = false;
        } else {
            this.reloaded = true;
        }
        return total;
    }

    // Counter increments without LFSR steps (channel stopped, background counter running).
    countSilently(cycles) {
        const p = this.period();
        if (this.timer === 0) this.timer = p;
        if (cycles < this.timer) {
            this.timer -= cycles;
            this.reloaded = false;
            return;
        }
        const rest = cycles - this.timer;
        const n = 1 + Math.floor(rest / p);
        const r = rest - (n - 1) * p;
        this.counter = (this.counter + n) & 0x3FFF;
        this.didStep = true;
        this.timer = r === 0 ? p : p - r;
        this.reloaded = r === 0;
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
            counter: this.counter,
            lfsr: this.lfsr,
            dacEnabled: this.dacEnabled,
            counterActive: this.counterActive,
            bgActive: this.bgActive,
            startedDacOff: this.startedDacOff,
            didStep: this.didStep,
            reloaded: this.reloaded,
            delayedStart: this.delayedStart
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
        this.counter = (data.counter | 0) & 0x3FFF;
        this.lfsr = data.lfsr;
        this.dacEnabled = data.dacEnabled;
        if (typeof data.counterActive === 'boolean') {
            this.timer = data.timer | 0;
            this.counterActive = data.counterActive;
            this.bgActive = !!data.bgActive;
            this.startedDacOff = !!data.startedDacOff;
            this.didStep = !!data.didStep;
            this.reloaded = !!data.reloaded;
            this.delayedStart = data.delayedStart | 0;
        } else {
            // Older savestates (stage-1 start model): a channel still waiting for its start
            // delay (running === false) has armTimer cycles to go, then a full period.
            const running = data.running ?? this.enabled;
            this.timer = running ? (data.timer | 0) : (data.armTimer | 0) + this.period();
            this.counterActive = !!this.enabled;
            this.bgActive = !!this.enabled;
            this.startedDacOff = false;
            this.didStep = false;
            this.reloaded = false;
            this.delayedStart = 0;
        }
    }
}
