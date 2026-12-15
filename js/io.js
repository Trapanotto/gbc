// Joypad (FF00), serial port (FF01/FF02), timer (FF04-FF07), gamepad polling
// and CGB speed switch (FF4D).
import { Bindings, BUTTON_ACTIONS, keyToken } from './settings.js';
import { sgbBootDiv } from './sgb.js';

// TIMA is clocked by the falling edge of one bit of the internal 16-bit
// divider counter, selected by TAC bits 0-1 (00: 4096 Hz, 01: 262144 Hz,
// 10: 65536 Hz, 11: 16384 Hz at the normal-speed CPU clock).
const TAC_BIT = [9, 3, 5, 7];

// Serial transfer length in CPU T-cycles (8 bits). The bit clock is 8192 Hz
// normally and 262144 Hz with the CGB fast clock; both are expressed in CPU
// cycles, so they are the same in double-speed mode (the clock doubles too).
const SERIAL_CYCLES_NORMAL = 4096;
const SERIAL_CYCLES_FAST = 128;
const NEVER = 0x10000; // "nothing will fire" horizon for cyclesUntilNextIrq()
const ACK_WINDOW = 2;   // T-cycles after the IF clear in which a request of the same timer/serial source is merged with it (+2 on CGB)
const MCYCLE = 4;       // T-cycles per CPU M-cycle
const RELOAD_DELAY = 4; // T-cycles from a TIMA overflow to the TMA reload + interrupt (one M-cycle)
const DMG_BOOT_DIV = 0xABCC; // internal divider at PC=0100 after the DMG boot ROM (mooneye boot_div)
const CGB_NATIVE_BOOT_DIV = 0x1EA0; // same, for a CGB-flagged cartridge (the compat-mode palette setup is skipped): Gambatte initstate.cpp (cycleCounter 0x102A0 - divLastUpdate -0x1C00), div/start_inc_*_cgb04c
const CGB_BOOT_DIV = 0x2678; // same, after the CGB boot ROM (mooneye boot_div-cgbABCDE; 0x2678..0x267B all satisfy it)

const BUTTON_NAMES = ['right', 'left', 'up', 'down', 'a', 'b', 'select', 'start'];

// Keyboard / gamepad -> button bindings live in js/settings.js (Bindings) and are
// reachable as io.input.bindings; this file only applies them.
const BUTTON_SET = new Set(BUTTON_ACTIONS);
const PAD_EXTRAS = ['turbo', 'rewind', 'pause']; // padMask bits 8..10: emulator actions, not joypad buttons

// Typing in a text field must never reach the game.
function isTypingTarget(t) {
    if (!t || !t.tagName) return false;
    if (t.isContentEditable || t.tagName === 'TEXTAREA') return true;
    if (t.tagName !== 'INPUT') return false;
    return !/^(checkbox|radio|range|button|file|submit|reset|color|image)$/i.test(t.type || 'text');
}

export class IO {
    constructor(cpu, mmu, sgb) {
        this.cpu = cpu;
        this.mmu = mmu;
        this.sgb = sgb; // SGB

        // Joypad: P1 select lines (bits 4-5, active low) as last written.
        this.joypadState = 0xFF;
        this.buttons = {
            right: false, left: false, up: false, down: false,
            a: false, b: false, select: false, start: false
        };

        // Timer
        this.divCounter = 0; // internal 16-bit counter; DIV (FF04) is its upper byte
        this.tima = 0;       // FF05
        this.tma = 0;        // FF06
        this.tac = 0;        // FF07 (3 bits)
        // TIMA overflow delay: T-cycles until TMA is loaded and IF bit 2 is
        // requested (0 = no overflow pending). While > 0, TIMA reads 00.
        this.reloadDelay = 0;
        // T-cycles since TMA was last reloaded into TIMA (-1: long ago). A CPU write
        // in the M-cycle of the reload (reloadedAgo === 0) sees the reload window.
        this.reloadedAgo = -1;
        // T-cycles until a CGB speed switch's DIV reset lands (0 = none; see CPU.speedSwitch)
        this.divResetIn = 0;

        // Serial port
        this.sb = 0;            // FF01
        this.sc = 0;            // FF02 bits 7, 1, 0 as written
        this.serialCycles = 0;  // T-cycles left in a running transfer (0 = none; external clock only with a link partner)
        this.serialRx = -1;     // byte the link partner delivered for the running transfer (-1: none)
        this.serialStall = 0;   // 1: internal-clock transfer past its last bit, waiting for the partner's reply
        // Interrupt requests of the timer / serial port that the CPU's interrupt acknowledge swallows (ackIrq)
        this.ackTimer = false;
        this.ackSerial = false;
        this.serialClock = false; // serial master clock (SameBoy serial_master_clock): flips on every falling edge of divider bit 7 (bit 2 with the CGB fast clock)
        this.serialBits = 0;    // bit clocks of the running internal-clock transfer already shifted into SB (0..8)
        this.onSerialByte = null; // (byte) => void, called when a transfer starts being clocked out
        this.serialIn = null;     // () => byte shifted in; null = no partner (0xFF)
        this.link = null;         // LinkPort (js/link.js) while a link cable is plugged in; null = no cable

        // Joypad sources: which sources (keys, touch, gamepad) hold each button.
        this.holders = {};
        for (const n of BUTTON_NAMES) this.holders[n] = new Set();
        this.padMask = 0; // last polled gamepad state, bit i = BUTTON_NAMES[i] (bits 8..10: turbo, rewind, pause)

        // Host-side input configuration. Not enumerable: it is not machine state.
        //   bindings  key / gamepad bindings (see settings.js)
        //   blocked   true while a dialog is open or a key is being rebound: keys are ignored
        //   onAction  (action, pressed) => void for the non-joypad actions (turbo, rewind, pause, ...)
        Object.defineProperty(this, 'input', {
            value: { bindings: new Bindings(), blocked: false, onAction: null, heldExtras: new Set() },
            enumerable: false, writable: true, configurable: true,
        });

        // CGB Speed (KEY1)
        this.prepareSpeedSwitch = false;
        this.doubleSpeed = false;

        if (typeof document !== 'undefined') this.bindEvents();
    }

    // Set a button's state on behalf of `source` (keyboard key, 'touch',
    // 'gamepad', ...). A button stays down until every source holding it has
    // released it. The joypad interrupt is requested on a released -> pressed
    // transition when the button's group is currently selected in P1.
    setButton(name, pressed, source = 'default') {
        const set = this.holders[name];
        if (!set) return;
        const was = this.buttons[name];
        if (pressed) set.add(source); else set.delete(source);
        const now = set.size > 0;
        this.buttons[name] = now;
        if (now && !was) {
            const bit = (this.joypadState & ((name === 'a' || name === 'b' || name === 'select' || name === 'start') ? 0x20 : 0x10));
            if (bit === 0) this.mmu.io[0x0F] |= 0x10;
        }
    }

    // Poll the first connected gamepad (call once per animation frame).
    pollGamepad() {
        const nav = globalThis.navigator;
        if (!nav || typeof nav.getGamepads !== 'function') return;
        const pads = nav.getGamepads();
        let pad = null;
        if (pads) {
            for (let i = 0; i < pads.length; i++) {
                const p = pads[i];
                if (p && p.connected !== false) {
                    if (p.mapping === 'standard') { pad = p; break; }
                    if (!pad) pad = p;
                }
            }
        }
        let mask = 0;
        if (pad) {
            const b = pad.buttons, ax = pad.axes;
            const bind = this.input.bindings;
            const on = (name) => bind.padPressed(name, b);
            const x = ax && ax.length > 0 ? ax[0] : 0;
            const y = ax && ax.length > 1 ? ax[1] : 0;
            if (on('right') || x > 0.5) mask |= 1;
            if (on('left') || x < -0.5) mask |= 2;
            if (on('up') || y < -0.5) mask |= 4;
            if (on('down') || y > 0.5) mask |= 8;
            if (on('a')) mask |= 16;
            if (on('b')) mask |= 32;
            if (on('select')) mask |= 64;
            if (on('start')) mask |= 128;
            for (let i = 0; i < PAD_EXTRAS.length; i++) if (on(PAD_EXTRAS[i])) mask |= 256 << i;
        }
        const diff = mask ^ this.padMask;
        if (diff === 0) return;
        this.padMask = mask;
        for (let i = 0; i < 8; i++) {
            if (diff & (1 << i)) this.setButton(BUTTON_NAMES[i], (mask & (1 << i)) !== 0, 'gamepad');
        }
        for (let i = 0; i < PAD_EXTRAS.length; i++) {
            const bit = 256 << i;
            if ((diff & bit) && this.input.onAction) this.input.onAction(PAD_EXTRAS[i], (mask & bit) !== 0, 'gamepad');
        }
    }

    // Releases every keyboard-held button and held extra action (window blur, dialog opened).
    releaseKeys() {
        const inp = this.input;
        for (const name of BUTTON_NAMES) {
            for (const src of [...this.holders[name]]) if (src.startsWith('key:')) this.setButton(name, false, src);
        }
        const held = [...inp.heldExtras];
        inp.heldExtras.clear();
        if (inp.onAction) for (const a of held) inp.onAction(a, false, 'key');
    }

    bindEvents() {
        document.addEventListener('keydown', (e) => {
            const inp = this.input;
            if (inp.blocked || isTypingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
            const token = keyToken(e);
            const action = inp.bindings.actionForKey(token);
            if (!action) return;
            e.preventDefault(); // Prevent scrolling / browser shortcuts (F5, Backspace)
            if (BUTTON_SET.has(action)) {
                this.setButton(action, true, 'key:' + token);
            } else if (!e.repeat) {
                inp.heldExtras.add(action);
                if (inp.onAction) inp.onAction(action, true, 'key');
            }
        });

        document.addEventListener('keyup', (e) => {
            const inp = this.input;
            const token = keyToken(e);
            const action = inp.bindings.actionForKey(token);
            if (!action) return;
            if (BUTTON_SET.has(action)) {
                this.setButton(action, false, 'key:' + token); // always release, even while blocked
            } else if (inp.heldExtras.delete(action) && inp.onAction) {
                inp.onAction(action, false, 'key');
            }
            if (!inp.blocked && !isTypingTarget(e.target)) e.preventDefault();
        });

        if (typeof window !== 'undefined' && window.addEventListener) {
            window.addEventListener('blur', () => this.releaseKeys());
        }

        // Touch bindings for mobile gamepad
        // Non-Directional Buttons (Click/Tap style)
        const actionBtns = {
            'btn-a': 'a', 'btn-b': 'b', 'btn-start': 'start', 'btn-select': 'select'
        };

        Object.entries(actionBtns).forEach(([id, key]) => {
            const btn = document.getElementById(id);
            if (btn) {
                const handlePress = (e) => {
                    e.preventDefault();
                    this.setButton(key, true, 'touch');
                    btn.classList.add('active');
                };
                const handleRelease = (e) => {
                    e.preventDefault();
                    this.setButton(key, false, 'touch');
                    btn.classList.remove('active');
                };
                btn.addEventListener('touchstart', handlePress, { passive: false });
                btn.addEventListener('touchend', handleRelease, { passive: false });
                btn.addEventListener('touchcancel', handleRelease, { passive: false });
                btn.addEventListener('mousedown', handlePress);
                btn.addEventListener('mouseup', handleRelease);
                btn.addEventListener('mouseleave', handleRelease);
            }
        });

        // Directional Buttons (Touch & Drag / Multi-touch style)
        const dpadIds = { 'btn-up': 'up', 'btn-down': 'down', 'btn-left': 'left', 'btn-right': 'right' };
        const dpadContainer = document.querySelector('.dpad');

        if (dpadContainer) {
            const handleDpad = (e) => {
                e.preventDefault();
                const next = { up: false, down: false, left: false, right: false };

                // Check all active touches against each button
                const touches = e.touches;
                for (const id of Object.keys(dpadIds)) {
                    const el = document.getElementById(id);
                    if (!el) continue;
                    const rect = el.getBoundingClientRect();
                    // Expand rect slightly for better "diagonal" feel between buttons
                    const buffer = 10;
                    let hit = false;
                    for (let i = 0; i < touches.length; i++) {
                        const x = touches[i].clientX;
                        const y = touches[i].clientY;
                        if (x >= rect.left - buffer && x <= rect.right + buffer &&
                            y >= rect.top - buffer && y <= rect.bottom + buffer) {
                            hit = true;
                            break;
                        }
                    }
                    if (hit) next[dpadIds[id]] = true;
                    el.classList.toggle('active', hit);
                }

                for (const key of Object.keys(next)) this.setButton(key, next[key], 'touch');
            };

            dpadContainer.addEventListener('touchstart', handleDpad, { passive: false });
            dpadContainer.addEventListener('touchmove', handleDpad, { passive: false });
            dpadContainer.addEventListener('touchend', handleDpad, { passive: false });
            dpadContainer.addEventListener('touchcancel', handleDpad, { passive: false });
        }
    }

    // KEY0 (FF4C) as written by a boot ROM, latched when it unmaps itself by writing FF50: the
    // cartridge-compatibility choice. Bit 2 = DMG compatibility mode; otherwise a value with
    // bit 7 set (the header's CGB flag) = CGB mode. Only meaningful on CGB hardware. Called by
    // MMU.writeIO on the first non-zero FF50 write while the boot ROM is mapped:
    //     if (val !== 0) { this.bootRomActive = false; if (this.ioHandler) this.ioHandler.bootLocked(this.io[0x4C]); }
    // (cpu.reset() already picks the mode from the header, so this only matters for a boot ROM
    // that decides differently.)
    bootLocked(key0) {
        if (!this.mmu.cgbHardware) return;
        if (key0 & 0x04) this.mmu.cgbMode = false;
        else if (key0 & 0x80) this.mmu.cgbMode = true;
    }

    reset() {
        this.ackTimer = this.ackSerial = false;
        // FF46 (OAM DMA source) reads back the last value written; neither boot ROM writes it, so it
        // holds its power-on value: FF on DMG, 00 on CGB (mooneye/wilbertpol boot_hwio-G and -C
        // tables, gbmicrotest poweron_dma_000).
        this.mmu.io[0x46] = this.cgbHardware ? 0x00 : 0xFF;
        if (this.mmu.bootRomActive) {
            // Power-on: system counter, timer and IF clear, P1 reads CF, serial idle
            this.joypadState = 0xCF;
            this.divCounter = 0;
            this.serialClock = false;
            if (this.mmu.apu) this.mmu.apu.fsTimer = 0;
            this.tima = 0; this.tma = 0; this.tac = 0;
            this.reloadDelay = 0; this.reloadedAgo = -1; this.divResetIn = 0;
            this.sb = 0; this.sc = 0;
            this.serialCycles = 0; this.serialRx = -1; this.serialStall = 0; this.serialBits = 0;
            this.mmu.io[0x0F] = 0;
            if (this.link !== null) this.link.resync();
            this.prepareSpeedSwitch = false;
            this.doubleSpeed = false;
            if (this.sgb) this.sgb.reset();
            return;
        }
        // Post-boot state: P1 reads CF (both groups selected); the internal divider
        // is at ABCC when the DMG boot ROM hands over at 0100.
        this.joypadState = this.cgbHardware || this.mmu.sgbModel ? 0xFF : 0xCF; // CGB / SGB boot ROM leaves no group selected
        this.divCounter = this.cgbHardware ? (this.mmu.cgbMode ? CGB_NATIVE_BOOT_DIV : CGB_BOOT_DIV) + this.agbBootExtra() : this.mmu.sgbModel ? sgbBootDiv(this.mmu.rom) : DMG_BOOT_DIV;
        this.serialClock = (this.divCounter & 0x100) !== 0; // flipped at each bit-7 fall since power-on, nothing else touched it
        if (this.mmu.apu) this.mmu.apu.fsTimer = this.divCounter & 0x1FFF; // frame sequencer follows DIV
        this.tima = 0;
        this.tma = 0;
        this.tac = 0;
        this.reloadDelay = 0;
        this.reloadedAgo = -1;
        this.divResetIn = 0;
        this.sb = 0;
        this.sc = 0;
        this.serialCycles = 0;
        this.serialRx = -1;
        this.serialStall = 0;
        this.serialBits = 0;
        if (this.link !== null) this.link.resync();
        this.prepareSpeedSwitch = false;
        this.doubleSpeed = false;
        if (this.sgb) this.sgb.reset();
    }

    // The AGB boot ROM ends with one extra instruction (INC B, Pan Docs "Power Up Sequence"), one
    // M-cycle that the divider counts before 0100: mooneye misc/boot_div-A reads DIV one NOP earlier
    // than boot_div-cgbABCDE for the same values; Gambatte initstate: cycleCounter 0x102A0 + agb * 4.
    agbBootExtra() {
        return this.cpu && this.cpu.gbaMode ? MCYCLE : 0;
    }

    // Kept for compatibility: unconditionally requests the joypad interrupt.
    updateJoypadInt() {
        this.mmu.io[0x0F] |= 0x10;
    }

    readJoypad() {
        // SGB / colour: MLT_REQ multiplayer (joypad ID with both lines high, players 2-4 idle)
        if (this.sgb && this.sgb.mlt) { const v = this.sgb.readJoypad(this.joypadState); if (v >= 0) return v; }
        const selectAction = (this.joypadState & 0x20) === 0;
        const selectDirection = (this.joypadState & 0x10) === 0;
        const btn = this.buttons;

        let out = 0x0F;

        if (selectAction) {
            if (btn.a) out &= ~0x01;
            if (btn.b) out &= ~0x02;
            if (btn.select) out &= ~0x04;
            if (btn.start) out &= ~0x08;
        }

        if (selectDirection) {
            if (btn.right) out &= ~0x01;
            if (btn.left) out &= ~0x02;
            if (btn.up) out &= ~0x04;
            if (btn.down) out &= ~0x08;
        }

        // Bits 6-7 are unused and read as 1.
        return 0xC0 | (this.joypadState & 0x30) | out;
    }

    writeJoypad(val) {
        const old = this.joypadState;
        this.joypadState = (val & 0x30) | 0xCF;
        // Newly selecting a group (select line goes low) in which a button is
        // already held pulls an input line low: joypad interrupt.
        const newly = old & ~this.joypadState; // select lines that went 1 -> 0
        if (newly !== 0) {
            const b = this.buttons;
            if (((newly & 0x20) && (b.a || b.b || b.select || b.start)) ||
                ((newly & 0x10) && (b.right || b.left || b.up || b.down))) {
                this.mmu.io[0x0F] |= 0x10;
            }
        }

        // Pass to SGB
        if (this.sgb) this.sgb.handleJoypadWrite(val);
    }

    // ---- Timer ----

    // Selected divider bit is currently 1 and the timer is enabled.
    timerSignal() {
        return (this.tac & 0x04) !== 0 && ((this.divCounter >> TAC_BIT[this.tac & 3]) & 1) !== 0;
    }

    // TIMA overflow (GBCTR "Timer", cycles A and B; mooneye tima_reload /
    // tima_write_reloading / tma_write_reloading), in T-cycles of the counter clock:
    //  - at the falling edge at counter time E that overflows it, TIMA becomes 00;
    //  - cycle A: a CPU access at T in [E, E + RELOAD_DELAY) sees TIMA 00 (further edges
    //    are ignored); a TIMA write there cancels the reload and the interrupt
    //    (reloadDelay = T-cycles left until the reload, > 0);
    //  - at E + RELOAD_DELAY TMA is loaded and IF bit 2 is requested;
    //  - cycle B: an access at T in [E + RELOAD_DELAY, E + RELOAD_DELAY + MCYCLE)
    //    (reloadedAgo in [0, MCYCLE)): a TIMA write is ignored (TMA wins) and a TMA
    //    write is copied into TIMA as well (inReloadCycle()).
    // "Access at T" = the T-cycle of the CPU's read sample / write strobe (cpu.js
    // T_READ / T_WRITE), with the counter clocked through T first.
    inReloadCycle() {
        return this.reloadedAgo >= 0 && this.reloadedAgo < MCYCLE;
    }

    incrementTima() {
        if (this.reloadDelay > 0) return;
        if (this.tima === 0xFF) {
            this.tima = 0;
            this.reloadDelay = RELOAD_DELAY;
        } else {
            this.tima++;
        }
    }

    // Writing DIV (or executing STOP) clears the whole internal counter. If
    // the selected bit was 1 this is a falling edge and TIMA ticks.
    // The serial bit clock (internal clock) is another counter bit: a running transfer
    // is re-timed onto the restarted counter (a set bit falling to 0 is one bit clock).
    // `ahead` (CGB speed switch, see speedSwitchDivReset): T-cycles by which the timer's falling-edge
    // detector runs ahead of the reset.
    resetDiv(ahead = 0) {
        this.ackTimer = false;
        if (this.timerSignal()) this.incrementTima();
        else if (ahead !== 0 && (this.tac & 0x04) !== 0) {
            // the selected bit rises within `ahead` T-cycles: an edge 1 -> 0 all the same
            const half = 1 << TAC_BIT[this.tac & 3];
            if ((this.divCounter & ((half << 1) - 1)) >= half - ahead) this.incrementTima();
        }
        this.syncSb();
        if ((this.divCounter & this.serialMask()) !== 0) this.serialMasterEdge(); // bit 7 (2) falls
        this.divCounter = 0;
        if (this.serialCycles > 0 && this.serialStall === 0 && (this.sc & 0x81) === 0x81 && this.link === null) this.serialCycles = this.serialEnd(8 - this.serialBits);
        // The APU frame sequencer is clocked by a falling edge of a DIV bit
        const cpu = this.cpu;
        if (cpu && cpu.apu) { cpu.flushApu(); cpu.apu.divReset(); }
    }

    // The CPU clock changes speed (CPU.speedSwitch). The APU's frame-sequencer counter counts
    // system cycles and stands for the divider bits above the speed bit (APU.fsTimer ===
    // (divCounter >> doubleSpeed) & 0x1FFF), so it is re-derived from the divider at the change.
    setDoubleSpeed(on) {
        const cpu = this.cpu;
        if (cpu && cpu.apu) cpu.flushApu();
        this.doubleSpeed = on;
        const apu = cpu && cpu.apu;
        if (apu && typeof apu.fsTimer === 'number') apu.fsTimer = (this.divCounter >> (on ? 1 : 0)) & 0x1FFF;
    }

    // The DIV reset of a CGB speed switch (CPU.speedSwitch). Its immediate TIMA increment is decided
    // one M-cycle ahead for the faster timer clocks: a selected bit that is 0 but rises within the
    // next M-cycle still counts as a falling edge. Gambatte Tima::speedChange (lastUpdate_ -= 4 for
    // TAC clocks 1-3, CGB C) and AGE spsw-tima (hardware-verified on CGB B, C and E): on CGB B/C for
    // the 262144, 65536 and 16384 Hz clocks; on CGB E only for 262144 Hz (the OFS of spsw-tima-cgbE).
    // CGB D is assumed to behave like E. 4096 Hz: never (AGE: its edge is "1 m-cycle late").
    speedSwitchDivReset() {
        const clk = this.tac & 3;
        const ppu = this.cpu && this.cpu.ppu;
        const revC = !!ppu && ppu.cgbRevision === 'C';
        this.resetDiv(clk === 1 || (clk !== 0 && revC) ? MCYCLE : 0);
    }

    // CPU write phase of a timer register: T-cycles relative to the CPU's T_WRITE at which the
    // write reaches the timer (0 = at T_WRITE, the end of the M-cycle). SameBoy's cycle_write
    // conflict maps (sm83_cpu.c: dmg / sgb / cgb / cgb_double_conflict_map) have no entry for
    // DIV, TIMA, TMA or TAC, i.e. GB_CONFLICT_READ_OLD: the write lands after all pending
    // cycles. The write races of these registers are modelled by the timer itself (TIMA
    // reload cycles A/B, DIV/TAC falling edges), so every timer register returns 0.
    writePhase(addr) {
        return 0;
    }

    writeTac(val) {
        const before = this.timerSignal();
        this.tac = val & 0x07;
        // Disabling the timer or switching to a bit that is 0 while the old
        // signal was 1 produces a falling edge (DMG behaviour).
        if (before && !this.timerSignal()) this.incrementTima();
    }

    // Advance the divider and serial clock by `cycles` CPU T-cycles. Exact for
    // any `cycles`: one call of n equals n/4 calls of 4.
    updateTimers(cycles) {
        if (this.divResetIn !== 0) {
            const d = this.divResetIn;
            this.divResetIn = 0;
            if (cycles < d) { this.updateTimers(cycles); this.divResetIn = d - cycles; return; }
            this.updateTimers(d);
            this.speedSwitchDivReset();
            if (cycles > d) this.updateTimers(cycles - d);
            return;
        }
        if (this.reloadedAgo >= 0) this.reloadedAgo = this.reloadedAgo + cycles > 8 ? -1 : this.reloadedAgo + cycles;
        const old = this.divCounter;
        this.divCounter = (old + cycles) & 0xFFFF;
        const sh = (this.sc & 0x02) !== 0 && this.mmu.cgbMode ? 3 : 8; // falling edges of divider bit 2 / 7 pass multiples of 8 / 256
        if ((((old + cycles) >> sh) - (old >> sh)) & 1) this.serialClock = !this.serialClock;
        if (this.serialCycles > 0) this.advanceSerial(cycles);
        if (this.link !== null) this.link.advance(cycles); // link partner's request waiting for SC=$80
        if (this.reloadDelay > 0 || (this.tac & 0x04) !== 0) this.timerAdvance(old, cycles);
    }

    // Timer part of updateTimers. `old` is the divider value before the call.
    timerAdvance(old, cycles) {
        let pos = 0; // cycle offset up to which edges are ignored (reload delay)
        if (this.reloadDelay > 0) {
            if (cycles < this.reloadDelay) { this.reloadDelay -= cycles; return; }
            pos = this.reloadDelay;
            this.reloadDelay = 0;
            this.tima = this.tma;
            this.reloadedAgo = cycles - pos;
            if (this.ackTimer) this.ackTimer = false; else this.mmu.io[0x0F] |= 0x04;
        }
        if ((this.tac & 0x04) === 0) return;

        // Falling edges of the selected bit occur whenever the counter reaches
        // a multiple of `period` (which divides 65536, so wrap is harmless).
        const period = 2 << TAC_BIT[this.tac & 3];
        let e = period - (old & (period - 1)); // offset of the first edge, 1..period
        if (e <= pos) e += period * (((pos - e) / period | 0) + 1);
        if (e > cycles) return;
        const ticks = ((cycles - e) / period | 0) + 1;
        if (this.tima + ticks <= 0xFF) { this.tima += ticks; return; }

        while (e <= cycles) {
            if (this.tima === 0xFF) {
                this.tima = 0;
                const reloadAt = e + RELOAD_DELAY;
                if (reloadAt > cycles) { this.reloadDelay = reloadAt - cycles; return; }
                this.tima = this.tma;
                this.reloadedAgo = cycles - reloadAt;
                if (this.ackTimer) this.ackTimer = false; else this.mmu.io[0x0F] |= 0x04;
                e += period; // the next edge is >= 16 cycles later, i.e. after the reload
            } else {
                this.tima++;
                e += period;
            }
        }
    }

    // ---- Serial ----

    get cgb() { return !!this.mmu.cgbMode; }           // cartridge runs in CGB mode (fast serial clock, ...)
    get cgbHardware() { return !!this.mmu.cgbHardware; } // CGB console, even when running a DMG cart

    writeSC(val) {
        const cgb = this.cgb;
        const old = this.sc;
        // SameBoy (GB_IO_SC write): the bit counter restarts, and a master clock that is high
        // is forced through its edge (it shifts a running transfer once more) before SC changes.
        this.syncSb();
        this.serialBits = 0;
        if (this.serialClock) this.serialMasterEdge();
        this.sc = val & (cgb ? 0x83 : 0x81);
        if ((this.sc & 0x81) === 0x81) {
            // Internal clock: the byte in SB starts being shifted out. The serial clock is
            // derived from the divider (bit 8, or bit 3 for the CGB fast clock): the transfer
            // ends on its 8th falling edge, so it is up to one bit period shorter than 8 bits.
            const fast = cgb && (this.sc & 0x02) !== 0;
            this.serialCycles = this.serialEnd(8 - this.serialBits);
            this.serialRx = -1;
            this.serialStall = 0;
            if (this.onSerialByte) this.onSerialByte(this.sb);
            if (this.link !== null) this.link.masterStart(this.sb, fast);
        } else {
            // Start bit clear aborts; external clock waits for a partner (forever without a
            // link cable). An exchange the link partner is already clocking in keeps running.
            if (!((this.sc & 0x80) !== 0 && (old & 0x81) === 0x80 && this.serialRx >= 0 && this.serialCycles > 0)) {
                this.serialCycles = 0;
                this.serialRx = -1;
                this.serialStall = 0;
                this.serialBits = 0;
            }
            if (this.link !== null) this.link.scChanged();
        }
    }

    // Divider bit that clocks the serial port: bit 7 (bit 2 with the CGB fast clock). The master clock
    // flips on each of its falling edges and a bit is shifted when it goes low, i.e. every 512 (16)
    // cycles. (SameBoy GB_serial_master_edge / GB_set_internal_div_counter; Gambatte serial end =
    // counter-aligned-to-256 + 0x1000, memory.cpp case 0x02.)
    serialMask() { return this.cgb && (this.sc & 0x02) !== 0 ? 0x04 : 0x80; }

    // T-cycles from now until the `n`-th bit shift of an internal-clock transfer.
    serialEnd(n) {
        const half = (this.serialMask() << 1) >> 0; // distance between falling edges: 256 or 8
        const toEdge = half - (this.divCounter & (half - 1));
        return toEdge + (this.serialClock ? 0 : half) + (n - 1) * 2 * half;
    }

    // The master clock edge: a bit is shifted when the clock goes low during a running transfer
    // (the 8th raises the interrupt).
    serialMasterEdge() {
        this.serialClock = !this.serialClock;
        if (this.serialClock || (this.sc & 0x81) !== 0x81 || this.link !== null) return;
        this.sb = ((this.sb << 1) | 1) & 0xFF;
        if (++this.serialBits === 8) {
            this.serialBits = 0;
            this.serialCycles = 0;
            this.sc &= 0x7F;
            this.mmu.io[0x0F] |= 0x08;
        }
    }

    // SB shifts left once per serial bit clock (SameBoy advance_serial; Gambatte serial/start_wait_read_sb:
    // a read between the 7th and 8th clock sees 7F). Without a link partner the bits shifted in are 1.
    // Computed lazily from the clocks still to come, since the 8th falls at serialCycles.
    syncSb() {
        if (this.serialCycles <= 0 || this.serialStall !== 0 || (this.sc & 0x81) !== 0x81 || this.link !== null) return;
        const period = this.serialMask() << 2; // 512 or 16
        const done = 8 - Math.ceil(this.serialCycles / period);
        while (this.serialBits < done) { this.sb = ((this.sb << 1) | 1) & 0xFF; this.serialBits++; }
    }

    advanceSerial(cycles) {
        this.serialCycles -= cycles;
        if (this.serialCycles > 0) return;
        // Link cable: the last bit is due but the partner's byte has not arrived yet: the
        // bit clock stalls (up to the link timeout) instead of completing with garbage.
        if (this.serialStall === 0 && this.serialRx < 0 && (this.sc & 0x01) !== 0
            && this.link !== null && this.link.awaitingReply()) {
            this.serialStall = 1;
            this.serialCycles += this.link.timeoutCycles;
            if (this.serialCycles > 0) return;
        }
        const timedOut = this.serialStall !== 0 && this.serialRx < 0;
        const rx = this.serialRx;
        this.serialCycles = 0;
        this.serialRx = -1;
        this.serialStall = 0;
        this.serialBits = 0;
        this.sb = rx >= 0 ? rx : (this.serialIn ? (this.serialIn() & 0xFF) : 0xFF);
        this.sc &= 0x7F;
        if (this.ackSerial) this.ackSerial = false; else this.mmu.io[0x0F] |= 0x08;
        if (this.link !== null) this.link.transferDone(timedOut);
    }

    // Number of T-cycles N >= 1 such that updateTimers(k) for any k < N (in one
    // or several calls) requests no timer/serial interrupt; the interrupt may
    // be requested exactly at k = N. Returns 0x10000 when nothing can fire.
    // Register writes by the CPU can change the answer; call it again after
    // any instruction executed in between.
    cyclesUntilNextIrq() {
        let n = NEVER;
        if (this.serialCycles > 0 && this.serialCycles < n) n = this.serialCycles;
        if (this.reloadDelay > 0) {
            if (this.reloadDelay < n) n = this.reloadDelay;
        } else if ((this.tac & 0x04) !== 0) {
            const period = 2 << TAC_BIT[this.tac & 3];
            const first = period - (this.divCounter & (period - 1));
            // The (256 - TIMA)-th edge overflows; the interrupt follows 4 cycles later.
            const t = first + (255 - this.tima) * period + RELOAD_DELAY;
            if (t < n) n = t;
        }
        return n;
    }

    // The CPU is acknowledging interrupt `bit` (clearing it in IF as the dispatch's last act; call it
    // just before the clear). A request of the same source that is raised within the next ACK_WINDOW
    // T-cycles (one M-cycle more on CGB) is merged with the acknowledged one: Gambatte Memory::ackIrq
    // runs the serial and timer events slightly ahead of the clear (cc + 3 + cgb / cc + 2 + cgb in its
    // clock). The window here is measured from the CPU's clear point and bracketed by Gambatte
    // tima/tc00_irq_late_retrigger_{1,2,3,ds_1,ds_2} and serial/start_wait_trigger_int8_read_if_*
    // (it does not shrink in double speed).
    ackIrq(bit) {
        this.ackTimer = this.ackSerial = false;
        const w = ACK_WINDOW + (this.cgbHardware ? 2 : 0);
        if (bit === 0x04) {
            this.ackTimer = this.timerIrqIn() <= w;
        } else if (bit === 0x08) {
            this.ackSerial = this.serialCycles > 0 && this.serialCycles <= w && this.serialStall === 0 && (this.sc & 0x81) === 0x81;
        }
    }

    // T-cycles until the timer next requests its interrupt (NEVER when none is in sight).
    timerIrqIn() {
        if (this.reloadDelay > 0) return this.reloadDelay;
        if ((this.tac & 0x04) === 0 || this.tima !== 0xFF) return NEVER;
        const period = 2 << TAC_BIT[this.tac & 3];
        return period - (this.divCounter & (period - 1)) + RELOAD_DELAY;
    }

    readByte(addr) {
        switch (addr) {
            case 0xFF00: return this.readJoypad();
            case 0xFF04: return this.divCounter >> 8;
            case 0xFF05: return this.tima;
            case 0xFF06: return this.tma;
            case 0xFF07: return this.tac | 0xF8;
            case 0xFF4D: // KEY1
                return (this.doubleSpeed ? 0x80 : 0x00) | (this.prepareSpeedSwitch ? 0x01 : 0x00) | 0x7E;
            case 0xFF01: this.syncSb(); return this.sb;
            case 0xFF02: return this.sc | (this.cgb ? 0x7C : 0x7E);
        }
        return 0xFF;
    }

    writeByte(addr, val) {
        switch (addr) {
            case 0xFF00: this.writeJoypad(val); return;
            case 0xFF04: this.resetDiv(); return;
            case 0xFF01: this.syncSb(); this.sb = val & 0xFF; return;
            case 0xFF02: this.writeSC(val); return;
            case 0xFF05:
                this.ackTimer = false;
                if (this.inReloadCycle()) return; // cycle B: TMA wins
                this.tima = val & 0xFF;
                this.reloadDelay = 0; // cycle A: cancels the pending reload and its interrupt
                return;
            case 0xFF06:
                this.tma = val & 0xFF;
                if (this.inReloadCycle()) this.tima = this.tma; // cycle B: the new TMA goes through
                return;
            case 0xFF07: this.ackTimer = false; this.writeTac(val); return;
            case 0xFF4D: // KEY1
                this.prepareSpeedSwitch = (val & 0x01) !== 0;
                return;
        }
    }

    save() {
        return {
            joypadState: this.joypadState,
            tima: this.tima,
            tma: this.tma,
            tac: this.tac,
            divCounter: this.divCounter,
            prepareSpeedSwitch: this.prepareSpeedSwitch,
            doubleSpeed: this.doubleSpeed,
            reloadDelay: this.reloadDelay,
            // only a reload within the last 8 T-cycles is observable (a long updateTimers() call can leave a larger value)
            reloadedAgo: this.reloadedAgo >= 0 && this.reloadedAgo <= 8 ? this.reloadedAgo : -1,
            divResetIn: this.divResetIn,
            sb: this.sb,
            sc: this.sc,
            serialCycles: this.serialCycles,
            serialRx: this.serialRx,
            serialStall: this.serialStall,
            serialBits: this.serialBits,
            ackTimer: this.ackTimer,
            ackSerial: this.ackSerial,
            serialClock: this.serialClock
        };
    }

    load(data) {
        if (!data) return;
        this.joypadState = (data.joypadState ?? 0xFF) & 0xFF;
        this.tima = (data.tima ?? 0) & 0xFF;
        this.tma = (data.tma ?? 0) & 0xFF;
        this.tac = (data.tac ?? 0) & 0x07;
        // Old savestates stored an unbounded counter; only the low 16 bits matter.
        this.divCounter = (data.divCounter ?? 0) & 0xFFFF;
        this.prepareSpeedSwitch = !!data.prepareSpeedSwitch;
        this.doubleSpeed = !!data.doubleSpeed;
        this.reloadDelay = (data.reloadDelay ?? 0) & 7;
        // Absent in older states: "long ago"
        this.reloadedAgo = typeof data.reloadedAgo === 'number' && data.reloadedAgo >= 0 && data.reloadedAgo <= 8 ? data.reloadedAgo : -1;
        this.divResetIn = Math.min(2 * MCYCLE, Math.max(0, data.divResetIn | 0)); // absent in older states: none
        this.sb = (data.sb ?? 0) & 0xFF;
        this.sc = (data.sc ?? 0) & 0x83;
        this.serialCycles = Math.max(0, data.serialCycles ?? 0);
        // Link cable state (absent in older states: nothing in flight)
        this.serialRx = Number.isInteger(data.serialRx) && data.serialRx >= 0 && data.serialRx <= 0xFF ? data.serialRx : -1;
        this.serialStall = data.serialStall ? 1 : 0;
        this.serialBits = Math.min(8, Math.max(0, data.serialBits | 0));
        this.ackTimer = !!data.ackTimer;
        this.ackSerial = !!data.ackSerial;
        this.serialClock = typeof data.serialClock === 'boolean' ? data.serialClock : (this.divCounter & 0x100) !== 0;
        if (this.link !== null) this.link.resync(); // re-requests a reply still awaited, or gives up
        else if (this.serialStall !== 0 && this.serialRx < 0 && this.serialCycles > 1) this.serialCycles = 1; // no partner: 0xFF now
    }
}
