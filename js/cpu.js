// Sharp SM83 (Game Boy / Game Boy Color) CPU core.
//
// Timing is reported in T-cycles (4 per M-cycle) at the CPU clock.
// Flags live in `f` as Z N H C 0 0 0 0 and are computed with plain bit
// arithmetic; opcode decode is a single dense switch so V8 can build a
// jump table.
//
// T-cycle timing. The master clock counts T-cycles (`ticks`, CPU clock: 4.19 MHz,
// 8.39 MHz in CGB double speed; the PPU, APU and HDMA run on the system clock,
// which is half the CPU clock in double speed - see advance()). Every opcode
// performs its bus accesses and internal delays in the documented M-cycle order;
// an M-cycle is MCYCLE = 4 T-cycles, T1..T4. The externally observable events of
// an M-cycle sit on fixed T-cycles inside it:
//   T_READ   the CPU latches read data            (end of T4)
//   T_WRITE  the write strobe commits the data     (end of T4)
//   T_IRQ    IF & IE are sampled for dispatch      (end of T4 of the opcode-fetch M-cycle)
// (GBCTR "SM83 CPU core / timing": the data bus is sampled, and a write completes,
// on the clock edge that ends the M-cycle; SameBoy cycle_read/cycle_write flush the
// elapsed T-cycles before the access in the same way.) "At Tn" means: the peripherals
// have been clocked through Tn, so an event a peripheral schedules for that very
// T-cycle (a TIMA reload, a falling DIV edge, an IF bit) is visible to the access.
// `pend` holds the T-cycles of the current instruction the rest of the machine has
// not seen yet; before an access that can observe or change peripheral state (VRAM
// 8000-9FFF, OAM/unusable FE00-FEFF, I/O FF00-FF7F, IE FFFF - and every address while
// an OAM DMA is in flight, for its bus conflicts) the peripherals are advanced by
// exactly `pend` (sync()). ROM, cartridge RAM, WRAM and HRAM accesses only
// accumulate. step() flushes the remainder, so after it returns every component is
// at the same T-cycle.
//
// The system-side clocks driven from here are T-exact for any count (timer: the
// 16-bit system counter with falling-edge detection, serial clock and APU frame
// sequencer derived from its bits; APU channel timers; OAM DMA at the CPU M-cycle
// rate; HDMA cycle stealing in system T-cycles), so the phase constants above are
// the only place the position of an access inside its M-cycle is decided.
//
// Split sync (below the M-cycle). The PPU is clocked in CPU T-cycles (PPU.tick keeps the
// half dot of CGB double speed itself) and can be brought to a T-cycle other than the
// M-cycle edge: a write to a PPU register reaches the PPU at that register's phase
// (PPU.writePhase: -2..+1 T-cycles around T_WRITE, from SameBoy's cycle_write conflict
// maps; STAT and LCDC writes that SameBoy does in two steps first put an intermediate value at
// PPU.prePhase) and a write to IF one T-cycle after the edge (IF_WRITE_PHASE). Timer, serial, APU
// and OAM DMA stay on the edge; the PPU's offset from them (ppuLag) is closed by the next
// advance - at the latest at the end of the instruction - so IF & IE are always sampled at
// T_IRQ with every component at the same T-cycle, and a PPU request raised at or before
// that T-cycle wins the race. Reads see every register at T_READ (as in SameBoy, whose
// cycle_read has no per-register phase). While an OAM DMA runs, advance() interleaves
// DMA bytes and PPU dots M-cycle by M-cycle (stepDmaPpu).
//
// Stepping contract:
//  - With a bus attached (attachBus({ ppu, apu, io })) the CPU advances the
//    PPU, APU, timers/serial and OAM DMA itself (advance() is the single place
//    that knows the order and the CGB double-speed clock ratio). step() and
//    idle() still return the T-cycles they took, but the caller must NOT step
//    the peripherals again.
//  - Without a bus (unit tests with a mock MMU) nothing is advanced: the
//    caller steps the peripherals by the returned cycles, as before, and all
//    accesses of an instruction are seen at its start.

import { NO_PRE } from './ppu.js';

const FZ = 0x80; // Zero
const FN = 0x40; // Subtract
const FH = 0x20; // Half carry
const FC = 0x10; // Carry

// Bits of CPU.special: rare states that force step() onto its slow path.
const S_HALTED = 1;    // in HALT, waiting for an interrupt
const S_EI = 2;        // EI executed: IME turns on after the next instruction
const S_HALT_BUG = 4;  // next opcode fetch does not increment PC
const S_LOCKED = 8;    // executed an illegal opcode: the CPU hangs until reset()
const S_PREFETCH = 16; // the next opcode was fetched before a VRAM DMA (see prefetch)

// T-cycle positions inside an M-cycle (see the header comment).
const MCYCLE = 4;
const T_READ = 4;
const T_WRITE = 4;
const T_IRQ = 4;

// Interrupts are sampled at T_IRQ of the opcode-fetch M-cycle of the next
// instruction (the fetched opcode is then discarded and the dispatch goes on
// for 4 more M-cycles). To sample them with the peripherals up to date, step()
// leaves the peripherals advanced through T_IRQ of that fetch M-cycle: between
// steps they are LOOKAHEAD T-cycles ahead of the instruction boundary and `pend`
// starts at -LOOKAHEAD. The opcode fetch itself (at T_READ >= T_IRQ) then needs
// no further sync when both sit on T4.
const LOOKAHEAD = T_IRQ;
// PPU phase of a CPU write to IF (FF0F), see wr()
const IF_WRITE_PHASE = 1;
// T-cycles from the dispatch's IE & IF sample to the IF clear (see dispatch)
const ACK_DELAY = 2;
const APU_BATCH = 128; // see advance()
// DMG HALT wake (haltExtra): a PPU request raised up to this many T-cycles before the sample
const HALT_LATE_T = 1;

// CGB speed switch: after STOP the CPU waits in HALT mode for 0x20000 CPU T-cycles, counted
// from the start of STOP's operand M-cycle (Gambatte Memory::stop, SameBoy stop(); see
// CPU.speedSwitch). An interrupt request ends the wait like any HALT, which then costs one more
// M-cycle on CGB (Gambatte Memory::event intevent_interrupts: cc += 4 * isCgb()).
export const SPEED_SWITCH_T = 0x20000 + 4;
const SPEED_WAKE_T = 0;

// Kinds of OAM access for PPU.oamBug() (DMG OAM corruption bug)
const OAMBUG_WRITE = 0;
const OAMBUG_READ = 1;
const OAMBUG_READ_INC = 2;

export class CPU {
    constructor(mmu) {
        this.mmu = mmu;

        // Registers
        this.a = 0;
        this.f = 0; // Flags: Z N H C 0 0 0 0
        this.b = 0; this.c = 0;
        this.d = 0; this.e = 0;
        this.h = 0; this.l = 0;
        this.sp = 0;
        this.pc = 0;

        // Timing: total T-cycles executed (see `clock`)
        this.ticks = 0;
        this.pend = -LOOKAHEAD; // T-cycles of the current instruction not yet given to the peripherals
        this.flushed = 0;  // T-cycles of the current instruction already given to them

        // Attached machine (see attachBus); null = caller steps the peripherals
        this.bus = null;
        this.ppu = null;
        this.apu = null;
        this.io = null;
        this.apuPend = 0;  // system cycles not yet given to the APU (see advance())
        this.ppuLag = 0;   // CPU T-cycles the PPU stands behind the others (< 0: ahead; see syncPpu())

        // State
        this.ime = false;  // Interrupt Master Enable
        this.special = 0;  // S_* bits; exposed as halted / eiPending / haltBug
        this.justHalted = 0;     // HALT's decision M-cycle (2) / first halted M-cycle (1), else 0 (see haltExtra)
        this.hdmaLatch = false;  // HALT has not latched the HBlank DMA line yet (see latchHdma)
        this.prefetchOp = 0;     // the opcode fetched before a VRAM DMA (S_PREFETCH, see prefetch)
        // OAM DMA is paused while the CPU is halted (Gambatte updateOamDma copies nothing while
        // halted): it runs through the M-cycle after HALT's opcode fetch (Memory::halt:
        // updateOamDma(cc + 4)) and stands still through the wake M-cycle (intevent_interrupts:
        // cc += 4 while still halted). Gambatte oamdma_late_halt_stat_1, oamdmasrc80_halt_*irq_read8000.
        this.dmaFrozen = false;

        // Hardware: CGB hardware is a Game Boy Advance (AGB) in its Game Boy mode - the AGB model's switch.
        // Here: the boot ROM's register hand-over (see reset()); IO: DIV one M-cycle on; PPU: the boot phase;
        // APU (model MODEL_AGB): mixer, wave RAM, NRx4; MMU: no infrared port. CGB-E otherwise (SameBoy).
        // A hardware property like ppu.cgbRevision: kept across reset(), saved in states.
        this.gbaMode = false;
    }

    // Let the CPU drive the rest of the machine (see the header comment).
    attachBus(bus) {
        this.flushApu();
        this.bus = bus || null;
        this.ppu = bus ? bus.ppu : null;
        this.apu = bus ? bus.apu : null;
        this.io = bus ? bus.io : null;
    }

    // One integer test on the hot path is measurably faster than three boolean fields.
    get halted() { return (this.special & S_HALTED) !== 0; }
    set halted(v) { this.special = v ? (this.special | S_HALTED) : (this.special & ~S_HALTED); }
    get eiPending() { return (this.special & S_EI) !== 0; }
    set eiPending(v) { this.special = v ? (this.special | S_EI) : (this.special & ~S_EI); }
    get haltBug() { return (this.special & S_HALT_BUG) !== 0; }
    set haltBug(v) { this.special = v ? (this.special | S_HALT_BUG) : (this.special & ~S_HALT_BUG); }
    get locked() { return (this.special & S_LOCKED) !== 0; }
    set locked(v) { this.special = v ? (this.special | S_LOCKED) : (this.special & ~S_LOCKED); }

    // isCGB: CGB hardware. cgbFeatures: the cartridge unlocked CGB mode; otherwise the CGB boot
    // ROM leaves the console in DMG compatibility mode (different DE/HL).
    // gbaMode (CGB hardware only): the AGB boot ROM ends with an extra INC B (Pan Docs "Power Up
    // Sequence", CPU registers): B is one more than on the CGB and the flags are those of that
    // INC: CGB mode A=11 F=00 B=01; DMG mode B=01 (B=00 + 1; the CGB's licensee title checksum
    // case is not modelled, as for the CGB) with Z=0 H=0 N=0 C=0, so F=00.
    //
    // Cold start (mmu.bootRomActive, a user-supplied boot ROM: see MMU.startBoot): the machine is
    // in true power-on state, PC=0 with every register 0, and the hardware model is the boot
    // ROM's (mmu.bootRomKind), whatever the arguments say. A CGB boot ROM starts in CGB mode for
    // a CGB cartridge and in DMG compatibility for a DMG-only one (what its KEY0 write selects;
    // see IO.bootLocked for the latch when FF50 is written).
    reset(isCGB = false, cgbFeatures = isCGB) {
        const mmu = this.mmu;
        // HALT state of the machine before the reset (another game, or the same one): a DMA left frozen would never
        // run again in a game that does not use HALT (Tetris: no sprites).
        this.justHalted = 0;
        this.hdmaLatch = false;
        this.prefetchOp = 0;
        this.dmaFrozen = false;
        // Single speed before the PPU and APU resets run (IO.reset comes last): they read it.
        if (this.io !== null) this.io.doubleSpeed = false;
        // First reset after the memory was powered on (MMU.powerOnState): CGB work RAM comes up with
        // noise, DMG work RAM with its bit-8 pattern (MMU.dmgWram).
        if (mmu.wramPristine) { mmu.wramPristine = false; if (isCGB || mmu.cgbHardware) mmu.randomizeWram(); else mmu.dmgWram(); }
        const headerCgb = () => {
            const r = mmu.rom, c = r && r.length > 0x143 ? r[0x143] : 0;
            return c === 0x80 || c === 0xC0;
        };
        if (mmu.bootRomActive && mmu.bootRomKind) {
            const cgb = mmu.bootRomKind === 'cgb';
            mmu.cgbHardware = cgb;
            mmu.cgbMode = cgb && headerCgb();
            mmu.bootHwForced = true;
            this.a = this.f = this.b = this.c = this.d = this.e = this.h = this.l = 0;
            this.sp = 0;
            this.pc = 0;
            this.ticks = 0;
            this.pend = -LOOKAHEAD;
            this.flushed = 0;
            this.apuPend = 0;
            this.ppuLag = 0;
            this.ime = false;
            this.special = 0;
            console.log(`CPU Reset (cold start, ${mmu.bootRomKind} boot ROM)`);
            return;
        }
        if (mmu.bootHwForced) { // the boot ROM was removed after a cold start: back to the cartridge's own model
            mmu.bootHwForced = false;
            mmu.cgbMode = headerCgb();
            mmu.cgbHardware = mmu.cgbMode;
            isCGB = mmu.cgbHardware; cgbFeatures = mmu.cgbMode;
        }
        const agb = isCGB && this.gbaMode;
        if (isCGB && !cgbFeatures) {
            this.a = 0x11;
            this.f = agb ? 0x00 : 0x80;
            this.b = agb ? 0x01 : 0x00; this.c = 0x00;
            this.d = 0x00; this.e = 0x08;
            this.h = 0x00; this.l = 0x7C;
        } else if (isCGB) {
            this.a = 0x11;
            this.f = agb ? 0x00 : 0x80;
            this.b = agb ? 0x01 : 0x00; this.c = 0x00;
            this.d = 0xFF; this.e = 0x56;
            this.h = 0x00; this.l = 0x0D;
        } else if (mmu.sgbModel) {
            // Super Game Boy (Pan Docs "Power Up Sequence"): A = $01 (SGB) / $FF (SGB2), F = 0, BC = $0014, DE = 0, HL = $C060
            this.a = mmu.sgbModel === 'sgb2' ? 0xFF : 0x01;
            this.f = 0x00;
            this.b = 0x00; this.c = 0x14;
            this.d = 0x00; this.e = 0x00;
            this.h = 0xC0; this.l = 0x60;
        } else {
            this.a = 0x01;
            this.f = 0xB0;
            this.b = 0x00; this.c = 0x13;
            this.d = 0x00; this.e = 0xD8;
            this.h = 0x01; this.l = 0x4D;
        }

        this.sp = 0xFFFE;
        this.pc = 0x100;

        this.ticks = 0;
        this.pend = -LOOKAHEAD;
        this.flushed = 0;
        this.apuPend = 0;
        this.ppuLag = 0;
        this.ime = false;
        this.special = 0;

        console.log(`CPU Reset (CGB: ${isCGB})`);
    }

    // ---- Flag helpers (public API; the core itself works on `f` directly) ----
    getZ() { return (this.f & FZ) !== 0; }
    getN() { return (this.f & FN) !== 0; }
    getH() { return (this.f & FH) !== 0; }
    getC() { return (this.f & FC) !== 0; }

    setZ(val) { if (val) this.f |= FZ; else this.f &= ~FZ; }
    setN(val) { if (val) this.f |= FN; else this.f &= ~FN; }
    setH(val) { if (val) this.f |= FH; else this.f &= ~FH; }
    setC(val) { if (val) this.f |= FC; else this.f &= ~FC; }

    // ---- Register pair helpers ----
    getAF() { return (this.a << 8) | this.f; }
    getBC() { return (this.b << 8) | this.c; }
    getDE() { return (this.d << 8) | this.e; }
    getHL() { return (this.h << 8) | this.l; }

    setAF(val) { this.a = (val >> 8) & 0xFF; this.f = val & 0xF0; }
    setBC(val) { this.b = (val >> 8) & 0xFF; this.c = val & 0xFF; }
    setDE(val) { this.d = (val >> 8) & 0xFF; this.e = val & 0xFF; }
    setHL(val) { this.h = (val >> 8) & 0xFF; this.l = val & 0xFF; }

    // `clock` is derived from a single running T-cycle counter (`ticks`) so the
    // hot path only updates one number.
    get clock() { return { m: Math.floor(this.ticks / 4), t: this.ticks }; }
    set clock(v) { this.ticks = (v && +v.t) || 0; }

    // ---- Machine stepping (the only place that knows the order) ----

    // Advance everything but the CPU by `c` CPU T-cycles (a multiple of 4).
    // PPU and APU run at the system clock (half the CPU clock in CGB double
    // speed); the timer/serial unit and OAM DMA at the CPU clock.
    // The APU raises no interrupts and only matters when its registers are
    // accessed, so it is stepped in batches of >= APU_BATCH system cycles;
    // rd()/wr() flush it before an APU register access (flushApu()).
    // OAM DMA moves one byte per CPU M-cycle (so it is twice as fast in double speed);
    // every caller passes whole M-cycles of the timer/APU/DMA side (T_READ, T_WRITE and
    // T_IRQ are all T4; only the PPU is moved off the edge, by syncPpu()).
    // The PPU is clocked in CPU T-cycles (PPU.tick: it knows the speed and keeps the half
    // dot of double speed itself) and may stand up to a few T-cycles off the other
    // peripherals inside an M-cycle (ppuLag, see syncPpu()); advance() closes that gap.
    advance(c) {
        const io = this.io;
        const mmu = this.mmu;
        if (mmu.dmaState !== 0) this.stepDmaPpu(c);
        else { this.ppu.tick(c + this.ppuLag); this.ppuLag = 0; }
        const sys = io.doubleSpeed ? (c >> 1) : c;
        const a = this.apuPend + sys;
        if (a >= APU_BATCH) { this.apuPend = 0; this.apu.step(a); } else this.apuPend = a;
        io.updateTimers(c);
    }

    // DMA due or running. A VRAM DMA due at the instruction end runs first (MMU.stepDma).
    // OAM DMA bytes and PPU dots then go in true time order: the DMA writes its byte at the
    // end of each CPU M-cycle, so the PPU is clocked through that M-cycle first and its OAM
    // reads (scan, object fetch) see OAM, and the DMA's ownership of it, as of that moment.
    // `c` is whole M-cycles of the other peripherals (the PPU may stand ppuLag off them).
    stepDmaPpu(c) {
        const mmu = this.mmu, ppu = this.ppu;
        // a VRAM DMA started here (at the end of an instruction) stalls the CPU after this advance
        let free = 0;
        if (mmu.hdmaRun) { const s0 = mmu.hdmaStall; mmu.stepDma(0); if (mmu.hdmaStall !== s0) free = c; }
        let lag = this.ppuLag;
        this.ppuLag = 0;
        while (c >= 4 && (mmu.dmaStart > 0 || mmu.dmaActive) && !this.dmaFrozen) {
            if (mmu.hdmaStall > 0 && free <= 0) this.tickHdma(4 + lag); else ppu.tick(4 + lag);
            free -= 4;
            lag = 0;
            c -= 4;
            mmu.stepOamDma(1);
        }
        if (c + lag !== 0) {
            if (mmu.hdmaStall > 0 && free < c) {
                if (free > 0) { ppu.tick(free + lag); c -= free; lag = 0; }
                this.tickHdma(c + lag);
            } else ppu.tick(c + lag);
        }
        if (mmu.dmaStart === 0 && !mmu.dmaActive && !mmu.hdmaRun && mmu.hdmaStall === 0) mmu.dmaState = 0;
    }

    // Clock the PPU by `t` T-cycles of which the first ones fall into a VRAM DMA transfer
    // (mmu.hdmaStall): it requests no HBlank DMA meanwhile (MMU.stepHDMA).
    tickHdma(t) {
        const mmu = this.mmu;
        const k = t < mmu.hdmaStall ? t : mmu.hdmaStall;
        mmu.hdmaBusy = true;
        this.ppu.tick(k);
        mmu.hdmaBusy = false;
        mmu.hdmaStall -= k;
        if (t > k) this.ppu.tick(t - k);
    }

    // `c` CPU T-cycles during which the system counter (DIV) is stopped: no timer,
    // serial clock or APU frame sequencer events; PPU, APU channels and DMA run on.
    advanceDivStopped(c) {
        const mmu = this.mmu;
        if (mmu.dmaState !== 0) this.stepDmaPpu(c);
        else { this.ppu.tick(c + this.ppuLag); this.ppuLag = 0; }
        const sys = this.io.doubleSpeed ? (c >> 1) : c;
        const apu = this.apu;
        this.flushApu();
        apu.divStopped = true;
        apu.step(sys);
        apu.divStopped = false;
    }

    // Give the APU the cycles batched by advance(). Call before reading or
    // saving APU state from outside the CPU.
    flushApu() {
        const a = this.apuPend;
        if (a !== 0 && this.apu !== null) { this.apuPend = 0; this.apu.step(a); }
    }

    // Bring the peripherals up to "now" (end of the current M-cycle).
    sync() {
        const c = this.pend;
        if ((c > 0 || this.ppuLag !== 0) && this.bus !== null) {
            this.pend = 0;
            this.flushed += c;
            this.advance(c);
        }
    }

    // Split sync: bring timer/APU/DMA up to "now" and the PPU up to now + `d` CPU T-cycles
    // (-4 < d <= 1), i.e. to a T-cycle other than the end of the current M-cycle. The PPU
    // then stands -d T-cycles off the others (ppuLag) until the next advance() closes the gap.
    // Used for PPU register writes, whose phase depends on the register (PPU.writePhase).
    syncPpu(d) {
        const c = this.pend;
        this.pend = 0;
        this.flushed += c;
        this.ppuLag += d;
        this.advance(c);
        this.ppuLag = -d;
    }

    // End of an instruction: flush the rest plus the next opcode-fetch M-cycle
    // (see LOOKAHEAD) and return the instruction's total T-cycles.
    endStep() {
        const c = this.pend + LOOKAHEAD;
        const total = this.flushed + c;
        this.pend = -LOOKAHEAD;
        this.flushed = 0;
        this.ticks += total;
        if (this.bus !== null) this.advance(c);
        return total;
    }

    // ---- Bus accesses: one M-cycle each ----
    // The peripherals are brought to T_READ / T_WRITE of this M-cycle, the access
    // happens, and the rest of the M-cycle (MCYCLE - T_x, 0 while both are T4) is
    // left pending. While an OAM DMA copies bytes, an access to the bus it reads
    // from conflicts with it (MMU.dmaConflictRead() / dmaConflictWrite()).
    rd(addr) {
        this.pend += T_READ;
        const mmu = this.mmu;
        let v;
        if ((addr >= 0x8000 && (addr < 0xA000 || (addr >= 0xFE00 && (addr < 0xFF80 || addr === 0xFFFF)))) || mmu.dmaState !== 0) {
            this.sync();
            if ((addr >= 0xFF10 && addr < 0xFF40) || addr === 0xFF76 || addr === 0xFF77) this.flushApu();
            else if (addr >= 0xFE00 && addr < 0xFF00 && this.ppu !== null) this.ppu.oamBug(OAMBUG_READ);
            v = mmu.dmaActive ? mmu.dmaConflictRead(addr) : mmu.readByte(addr);
        } else {
            v = mmu.readByte(addr);
        }
        if (MCYCLE !== T_READ) this.pend += MCYCLE - T_READ;
        return v;
    }

    wr(addr, val) {
        this.pend += T_WRITE;
        const mmu = this.mmu;
        if ((addr >= 0x8000 && (addr < 0xA000 || (addr >= 0xFE00 && (addr < 0xFF80 || addr === 0xFFFF)))) || mmu.dmaState !== 0) {
            // PPU registers: the PPU sees the write at its own phase (PPU.writePhase). IF: the
            // CPU's write lands one T-cycle after the M-cycle edge (SameBoy GB_CONFLICT_WRITE_CPU
            // for IF on every model), so a PPU request raised in that T-cycle is overwritten. Double
            // speed: two T-cycles, i.e. one dot as in single speed (Gambatte memory.cpp FF0F write:
            // updateIrqs(cc + 1 + isDoubleSpeed()); m2int_m0irq_scx3_ifw_ds_2 vs scx4_ifw_ds and the
            // IF reads of m2int_m0irq_ds / scx5_ds).
            const ppuReg = ((addr >= 0xFF40 && addr <= 0xFF4B) || (addr >= 0xFF68 && addr <= 0xFF6B)) && this.ppu !== null;
            const d = ppuReg ? this.ppu.writePhase(addr, val) : (addr === 0xFF0F ? IF_WRITE_PHASE + (this.io !== null && this.io.doubleSpeed ? 1 : 0) : 0);
            // Two-step writes (STAT, LCDC; PPU.prePhase): a first value reaches the PPU at its own
            // T-cycle, then the written value at `d`.
            if (ppuReg && addr <= 0xFF41 && !mmu.dmaActive) {
                const p = this.ppu.prePhase(addr, val);
                if (p !== NO_PRE) {
                    if (this.bus !== null) this.syncPpu(p);
                    this.ppu.preWrite(addr, val);
                }
            }
            if (d !== 0 && this.bus !== null) this.syncPpu(d);
            else this.sync();
            if (addr >= 0xFF10 && addr < 0xFF40) this.flushApu();
            else if (addr >= 0xFE00 && addr < 0xFF00 && this.ppu !== null) this.ppu.oamBug(OAMBUG_WRITE);
            if (mmu.dmaActive) mmu.dmaConflictWrite(addr, val); else mmu.writeByte(addr, val);
        } else {
            mmu.writeByte(addr, val);
        }
        if (MCYCLE !== T_WRITE) this.pend += MCYCLE - T_WRITE;
    }

    // ---- DMG OAM corruption bug (see PPU.oamBug) ----
    // The 16-bit increment/decrement unit drives its input onto the address bus: an
    // INC/DEC of a value in FE00-FEFF acts like an OAM write during the OAM scan.
    // `idu(v)` is one internal M-cycle that increments/decrements `v`.
    idu(v) {
        this.pend += 4;
        if ((v & 0xFF00) === 0xFE00 && this.ppu !== null) {
            this.sync();
            this.ppu.oamBug(OAMBUG_WRITE);
        }
    }

    // Read in the same M-cycle as an IDU increment/decrement of the same address
    // (LD A,(HL+/-), first byte of POP/RET): a read and a glitched write at once.
    rdInc(addr) {
        if ((addr & 0xFF00) === 0xFE00 && this.ppu !== null) {
            this.pend += T_READ;
            this.sync();
            this.ppu.oamBug(OAMBUG_READ_INC);
            const v = this.mmu.readByte(addr);
            if (MCYCLE !== T_READ) this.pend += MCYCLE - T_READ;
            return v;
        }
        return this.rd(addr);
    }

    // ---- Main loop ----
    // Executes one instruction (or one interrupt dispatch / HALT cycle) and
    // returns the T-cycles it took.
    step() {
        if (this.special !== 0) return this.stepSpecial();

        const mmu = this.mmu;
        if (this.ime) {
            const pending = mmu.ie & mmu.io[0x0F] & 0x1F;
            if (pending !== 0) {
                this.dispatch();
                return this.endStep();
            }
        }

        const pc = this.pc;
        const opcode = this.rd(pc);
        this.pc = (pc + 1) & 0xFFFF;
        this.execute(opcode);
        return this.endStep();
    }

    // Slow path of step(): HALT, delayed EI and the HALT bug.
    stepSpecial() {
        if (this.special & S_LOCKED) { // hung on an illegal opcode: nothing but time passes
            this.pend += 4;
            return this.endStep();
        }
        const mmu = this.mmu;
        const pending = mmu.ie & mmu.io[0x0F] & 0x1F;
        let hdmaFirst = false; // a withdrawn HBlank DMA block was copied at the wake: the latched opcode runs before any dispatch (see wakeHdma)

        if (this.special & S_HALTED) {
            if (this.justHalted === 2 && pending !== 0) {
                // HALT decides one M-cycle after its opcode fetch (Gambatte HALT: pendingIrqs(cc) after
                // prefetching the next opcode; SameBoy halt(): GB_advance_cycles(gb, 4) before checking):
                // a request raised in that M-cycle still gives the HALT bug (IME=0) or a dispatch without
                // the wake M-cycle (IME=1). Gambatte halt/late_m0irq_halt_dec_scx2_2/_scx3_2, AGE
                // halt-m0-interrupt. With IME=1 the dispatch pushes the address of the HALT itself, which
                // runs again after the handler (SameBoy halt(): gb->pc-- when IME is set; Gambatte
                // halt/late_m0int_halt_m0stat_scx2_3a, _scx3_3a, _scx3_3b).
                this.special &= ~S_HALTED;
                this.justHalted = 0;
                this.hdmaLatch = false;
                if (!this.ime) this.special |= S_HALT_BUG;
                else this.pc = (this.pc - 1) & 0xFFFF;
            }
        }
        if (this.special & S_HALTED) {
            if (this.hdmaLatch) this.latchHdma();
            if (pending === 0) {
                this.freezeDma(); // OAM DMA pauses (see dmaFrozen)
                this.justHalted = this.justHalted === 2 ? 1 : 0;
                this.pend += 4;
                return this.endStep();
            }
            // Any pending interrupt ends HALT (even with IME=0); the wake M-cycle is followed by
            // the dispatch (IME=1) or the opcode fetch (IME=0), one M-cycle later than outside
            // HALT in the cases haltExtra() gives.
            // OAM DMA stays paused up to the dispatch or fetch that follows the wake (Gambatte
            // Memory::event intevent_interrupts: updateOamDma(cc) while still halted, cc after the
            // extra M-cycle). The halted step before this one advanced this step's first M-cycle
            // paused (LOOKAHEAD): with the extra M-cycle that is the extra M-cycle itself; without it
            // that M-cycle is the dispatch's or the fetch's, so its DMA byte is copied now. Gambatte
            // oamdma/oamdmasrc80_halt_lycirq_read8000 on DMG.
            this.special &= ~S_HALTED;
            if (this.haltExtra(pending)) this.pend += 4;
            else if (this.dmaFrozen && this.bus !== null && (mmu.dmaStart > 0 || mmu.dmaActive)) mmu.stepOamDma(1);
            this.justHalted = 0;
            if (this.dmaFrozen) { this.sync(); this.dmaFrozen = false; }
            if (mmu.hdmaActive || mmu.hdmaHalt !== 0) hdmaFirst = this.wakeHdma();
        }

        if (this.ime && pending !== 0 && !hdmaFirst) {
            this.special &= ~S_PREFETCH; // the fetched opcode is discarded
            // EI; HALT with an interrupt pending: the HALT bug meets the dispatch, which
            // pushes the address of the HALT itself (it runs again after RETI).
            if (this.special & S_HALT_BUG) {
                this.special &= ~S_HALT_BUG;
                this.pc = (this.pc - 1) & 0xFFFF;
            }
            this.dispatch();
            return this.endStep();
        }

        // EI enables interrupts only after the instruction following it (that
        // instruction still runs with IME=0, which matters for HALT; a DI wins).
        const ei = (this.special & S_EI) !== 0;
        if (ei) this.special &= ~S_EI;

        const pc = this.pc;
        let opcode;
        if (this.special & S_PREFETCH) { // fetched before a VRAM DMA: its M-cycle is still counted here
            this.special &= ~S_PREFETCH;
            opcode = this.prefetchOp;
            if (opcode > 0xFF) { // VRAM lock as of the fetch (see prefetch)
                const mmu = this.mmu;
                opcode = mmu.ppuBlocks && this.ppu !== null && this.ppu.vramBlocked() ? 0xFF : opcode & 0xFF;
            }
            this.pend += 4;
        } else opcode = this.rd(pc);
        if (this.special & S_HALT_BUG) {
            this.special &= ~S_HALT_BUG; // HALT bug: PC is not incremented for this fetch
        } else {
            this.pc = (pc + 1) & 0xFFFF;
        }
        this.execute(opcode);
        if (ei && opcode !== 0xF3) this.ime = true;
        return this.endStep();
    }

    // OAM DMA pauses for HALT (see dmaFrozen). At the first halted step a DMA whose end step is pending
    // (byte 159 copied, dmaIndex 160: the release M-cycle still to come) completes it first: Gambatte
    // Memory::halt runs updateOamDma(cc + 4) - which reaches pos 160 -> endOamDma there - before
    // intreq_.halt() freezes the DMA. Only that step: a DMA with bytes left stays frozen where it is
    // (stepping every DMA one more M-cycle here breaks oamdmasrc80_halt_*_read8000 and
    // hdma_transition_oamdma_2). Gambatte oamdma_late_halt_stat_2 (DMG and CGB).
    freezeDma() {
        const mmu = this.mmu;
        if (!this.dmaFrozen && this.bus !== null && mmu.dmaActive && mmu.dmaIndex === 160) mmu.stepOamDma(1);
        this.dmaFrozen = true;
    }

    // Fast-forward `cycles` T-cycles (a positive multiple of 4) while halted.
    // Equivalent to cycles/4 halted step() calls in which no interrupt became
    // pending; the caller guarantees that (see IO.cyclesUntilNextIrq()).
    idle(cycles) {
        if (this.hdmaLatch) this.latchHdma();
        this.freezeDma();
        this.justHalted = this.justHalted === 2 && cycles === 4 ? 1 : 0; // as the halted steps would leave it
        this.ticks += cycles;
        if (this.bus !== null) this.advance(cycles);
        return cycles;
    }

    // Waking from HALT costs one M-cycle more than noticing the request outside HALT (SameBoy
    // GB_cpu_run: a halted CGB samples IE & IF before its 4-T-cycle step, a halted DMG after 2 of
    // them, but in its first halted M-cycle (just_halted) like the CGB; Gambatte Memory::event
    // intevent_interrupts: cc += 4 * (isCgb() || cc - irqTime < 2)): always on CGB; on the DMG in
    // the first halted M-cycle after HALT's decision M-cycle (justHalted 1; Gambatte HALT: cc += 4 +
    // 4 * !isCgb(), so a DMG request there is first served one M-cycle later, as on the CGB; a
    // request in the decision M-cycle ends HALT before this, see stepSpecial; Gambatte
    // halt/late_m0int_halt_m0stat_scx3_2b, late_m0irq_halt_m0stat_scx3_2b on DMG), and otherwise
    // when the request was raised in the last HALT_LATE_T + 1 T-cycles up to the sample (this core
    // samples at the end of the M-cycle, SameBoy 2 T-cycles into it). The timer, serial and joypad
    // raise IF on the M-cycle edge.
    haltExtra(pending) {
        if (this.mmu.cgbHardware || (pending & ~0x03) !== 0 || this.justHalted === 1) return true;
        const ppu = this.ppu; // no PPU timing (unit-test buses): an LCD request raised long ago
        return ppu !== null && typeof ppu.irqAge === 'function' && ppu.irqAge() <= HALT_LATE_T;
    }

    // HALT latches the HBlank DMA line one M-cycle after its opcode fetch (Gambatte Memory::halt at
    // the prefetch of the next opcode), i.e. at the end of HALT's LOOKAHEAD: an HBlank DMA requested
    // up to then still counts as requested before HALT (MMU.stepHDMA, MMU.haltHdma).
    latchHdma() {
        this.hdmaLatch = false;
        if (typeof this.mmu.haltHdma === 'function') this.mmu.haltHdma();
    }

    // Leaving HALT with an HBlank DMA armed: the block that HALT held back runs now (MMU.unhaltHdma).
    // A withdrawn request (MMU.haltHdma) is copied without the setup M-cycle and the opcode after
    // HALT then runs twice, as with the HALT bug (Gambatte: HALT's prefetched opcode is kept with PC
    // not incremented; Memory::event intevent_dma: cc -= 4). With an interrupt to dispatch too: the
    // copy sets the earliest dispatch time to its end (setMinIntTime(cc)) and the CPU, 4 cycles before
    // that, runs the latched opcode first; the dispatch then pushes the address after HALT (Gambatte
    // hdma_late_ei_m3halt_m2unhalt_pc/_ly; hdma_transition_ei_halt_late_unhalt_ldaaimm_hdma_scx1_1/2:
    // LD (a16),A runs as LD ($80EA),A before the handler). Returns true then (no dispatch this step).
    wakeHdma() {
        if (this.bus === null || typeof this.mmu.unhaltHdma !== 'function') return false;
        this.sync();
        if (!this.mmu.unhaltHdma()) return false;
        this.special |= S_HALT_BUG;
        return true;
    }

    // A VRAM DMA (MMU.runHdma) runs between the opcode fetch of the next instruction and its
    // execution (SameBoy GB_cpu_run: GB_hdma_run after cycle_read of the opcode; Gambatte
    // intevent_dma: interrupter_.prefetch before Memory::dma): the opcode is read before the copy,
    // its operands after it. Only visible when the CPU executes from VRAM (Gambatte
    // dma/hdma_pc_7ffe, late_gdma_pc_7ffe). Called by the MMU before it copies. An opcode already
    // fetched is kept (Gambatte Interrupter::prefetch: if (!prefetched_)): HALT that withdraws an HBlank
    // DMA request latches the opcode after it at its decision (halt = true, from MMU.haltHdma; Gambatte HALT reads
    // opcode_ and Memory::halt returns prefetched; hdma_transition_7fffhalt_inc_m3unhalt).
    prefetch(halt = false) {
        if ((this.special & S_PREFETCH) !== 0 || (this.pc & 0xE000) !== 0x8000) return;
        if ((this.special & S_LOCKED) !== 0 || (!halt && (this.special & S_HALTED) !== 0)) return;
        const mmu = this.mmu;
        // Before a copy (the M-cycle edge of the fetch is still ahead: the copy runs at the start of the
        // advance that covers the fetch M-cycle) the byte is taken now and the VRAM lock applied at the
        // fetch (prefetchLock); HALT's latch is at its own time.
        if (halt || !mmu.vram) this.prefetchOp = mmu.readByte(this.pc);
        else this.prefetchOp = mmu.vram[(mmu.vramBank | 0) * 8192 + (this.pc & 0x1FFF)] | 0x100;
        this.special |= S_PREFETCH;
    }

    // Interrupt dispatch, 5 M-cycles: two idle cycles, push PC high, push PC
    // low, jump. The interrupt to service is chosen between the two pushes:
    // an interrupt that became pending meanwhile can win, and if the high-byte
    // push overwrote IE (SP=0000) so that nothing is pending any more, the
    // dispatch is cancelled and PC becomes 0000.
    dispatch() {
        const mmu = this.mmu;
        // Five M-cycles (SameBoy GB_cpu_run "Call interrupt", Gambatte Interrupter::interrupt
        // cc += 12): the discarded opcode fetch (already run as the lookahead), PC decrement, SP
        // decrement, PC high push, PC low push.
        this.ime = false;
        this.pend += 4;
        this.idu(this.sp);
        this.pend += 4;
        const pc = this.pc;
        let sp = (this.sp - 1) & 0xFFFF;
        this.wr(sp, pc >> 8);
        // IE & IF are sampled with the low-byte push (Gambatte: pendingIrqs at the PCL write;
        // SameBoy: IF read after it): bring the machine to that M-cycle's end first
        sp = (sp - 1) & 0xFFFF;
        this.pend += 4;
        this.sync();
        const pending = mmu.ie & mmu.io[0x0F] & 0x1F;
        this.pend -= 4; // the write below counts its M-cycle again
        this.wr(sp, pc & 0xFF);
        this.sp = sp;
        if (pending !== 0) {
            const bit = pending & -pending; // lowest set bit = highest priority
            // The IF bit is cleared ACK_DELAY T-cycles past the sample point: a PPU request raised
            // in between merges with the acknowledged one (SameBoy: pending_cycles -= 2 before the
            // clear; Gambatte Memory::ackIrq: lcd_.update(cc + 2)). Timer and serial: IO.ackIrq.
            if (this.ppu !== null && this.bus !== null) { this.sync(); this.syncPpu(ACK_DELAY); }
            if (this.io !== null) this.io.ackIrq(bit);
            mmu.io[0x0F] &= ~bit;
            // bit 1,2,4,8,16 -> vector 0x40,0x48,0x50,0x58,0x60
            this.pc = 0x40 + 8 * (31 - Math.clz32(bit));
        } else {
            this.pc = 0;
        }
    }

    // ---- Memory helpers ----
    fetch8() {
        const pc = this.pc;
        const v = this.rd(pc);
        this.pc = (pc + 1) & 0xFFFF;
        return v;
    }

    fetch16() {
        const pc = this.pc;
        const lo = this.rd(pc);
        const hi = this.rd((pc + 1) & 0xFFFF);
        this.pc = (pc + 2) & 0xFFFF;
        return (hi << 8) | lo;
    }

    // Internal M-cycle (SP decrement), then high byte, then low byte.
    push16(val) {
        this.idu(this.sp);
        let sp = (this.sp - 1) & 0xFFFF;
        this.wr(sp, (val >> 8) & 0xFF);
        sp = (sp - 1) & 0xFFFF;
        this.wr(sp, val & 0xFF);
        this.sp = sp;
    }

    pop16() {
        const sp = this.sp;
        const lo = this.rdInc(sp); // the second SP increment does not glitch
        const hi = this.rd((sp + 1) & 0xFFFF);
        this.sp = (sp + 2) & 0xFFFF;
        return (hi << 8) | lo;
    }

    // Kept for compatibility with older callers.
    pushStack(val) { this.push16(val); }
    popStack() { return this.pop16(); }

    // ---- ALU ----
    add8(v) {
        const a = this.a;
        const r = a + v;
        this.f = ((r & 0xFF) === 0 ? FZ : 0) | (((a ^ v ^ r) & 0x10) << 1) | ((r >> 4) & FC);
        this.a = r & 0xFF;
    }

    adc8(v) {
        const a = this.a;
        const r = a + v + ((this.f >> 4) & 1);
        this.f = ((r & 0xFF) === 0 ? FZ : 0) | (((a ^ v ^ r) & 0x10) << 1) | ((r >> 4) & FC);
        this.a = r & 0xFF;
    }

    sub8(v) {
        const a = this.a;
        const r = a - v; // negative => borrow; bit 8 of the two's complement is set
        this.f = ((r & 0xFF) === 0 ? FZ : 0) | FN | (((a ^ v ^ r) & 0x10) << 1) | ((r >> 4) & FC);
        this.a = r & 0xFF;
    }

    sbc8(v) {
        const a = this.a;
        const r = a - v - ((this.f >> 4) & 1);
        this.f = ((r & 0xFF) === 0 ? FZ : 0) | FN | (((a ^ v ^ r) & 0x10) << 1) | ((r >> 4) & FC);
        this.a = r & 0xFF;
    }

    and8(v) { const r = this.a & v; this.a = r; this.f = (r === 0 ? FZ : 0) | FH; }
    xor8(v) { const r = (this.a ^ v) & 0xFF; this.a = r; this.f = r === 0 ? FZ : 0; }
    or8(v) { const r = (this.a | v) & 0xFF; this.a = r; this.f = r === 0 ? FZ : 0; }

    cp8(v) {
        const a = this.a;
        const r = a - v;
        this.f = ((r & 0xFF) === 0 ? FZ : 0) | FN | (((a ^ v ^ r) & 0x10) << 1) | ((r >> 4) & FC);
    }

    inc8(v) {
        const r = (v + 1) & 0xFF;
        this.f = (this.f & FC) | (r === 0 ? FZ : 0) | ((r & 0x0F) === 0 ? FH : 0);
        return r;
    }

    dec8(v) {
        const r = (v - 1) & 0xFF;
        this.f = (this.f & FC) | FN | (r === 0 ? FZ : 0) | ((r & 0x0F) === 0x0F ? FH : 0);
        return r;
    }

    addHL(v) {
        const hl = (this.h << 8) | this.l;
        const r = hl + v;
        this.f = (this.f & FZ) | (((hl & 0xFFF) + (v & 0xFFF)) > 0xFFF ? FH : 0) | (r > 0xFFFF ? FC : 0);
        this.h = (r >> 8) & 0xFF;
        this.l = r & 0xFF;
    }

    // SP + signed 8-bit immediate; H and C come from the unsigned low-byte add.
    addSPe8() {
        const e = (this.fetch8() << 24) >> 24;
        const sp = this.sp;
        const r = sp + e;
        const x = sp ^ e ^ r;
        this.f = ((x & 0x10) ? FH : 0) | ((x & 0x100) ? FC : 0);
        return r & 0xFFFF;
    }

    daa() {
        const f = this.f;
        let a = this.a;
        let carry = f & FC;
        if (f & FN) {
            if (f & FH) a -= 0x06;
            if (carry) a -= 0x60;
        } else {
            if ((f & FH) || (a & 0x0F) > 0x09) a += 0x06;
            if (carry || this.a > 0x99) { a += 0x60; carry = FC; }
        }
        a &= 0xFF;
        this.a = a;
        this.f = (a === 0 ? FZ : 0) | (f & FN) | carry;
    }


    // ---- Conditional control flow ----
    // JR e: fetch, read e, [internal]
    jr(taken) {
        const e = (this.fetch8() << 24) >> 24;
        if (!taken) return;
        this.pc = (this.pc + e) & 0xFFFF;
        this.pend += 4;
    }

    // JP nn: fetch, lo, hi, [internal]
    jp(taken) {
        const dest = this.fetch16();
        if (!taken) return;
        this.pc = dest;
        this.pend += 4;
    }

    // CALL nn: fetch, lo, hi, [internal, push hi, push lo]
    call(taken) {
        const dest = this.fetch16();
        if (!taken) return;
        this.push16(this.pc);
        this.pc = dest;
    }

    // RET cc: fetch, internal (condition), [pop lo, pop hi, internal]
    retCond(taken) {
        this.pend += 4;
        if (!taken) return;
        this.pc = this.pop16();
        this.pend += 4;
    }

    // RST: fetch, internal, push hi, push lo
    rst(vector) {
        this.push16(this.pc);
        this.pc = vector;
    }

    halt() {
        this.sync(); // the decision is made with IF/IE as of this M-cycle
        const pending = this.mmu.ie & this.mmu.io[0x0F] & 0x1F;
        if (pending === 0) {
            this.special |= S_HALTED;
            this.justHalted = 2;
            if (this.mmu.cgbHardware && typeof this.mmu.haltMark === 'function') { this.hdmaLatch = true; this.mmu.haltMark(); }
        } else if (!this.ime) {
            // HALT bug: HALT is skipped and the following byte is read twice.
            this.special |= S_HALT_BUG;
        }
        // IME=1 with an interrupt already pending: HALT completes immediately and
        // the interrupt is serviced on the next step (return address = after HALT).
    }

    stop() {
        const mmu = this.mmu;
        const io = mmu.ioHandler;
        if (io && mmu.cgbMode && io.prepareSpeedSwitch && this.bus !== null) { this.speedSwitch(io); return; }
        this.pc = (this.pc + 1) & 0xFFFF; // STOP is 2 bytes (10 00)
        this.sync();
        if (io && mmu.cgbMode && io.prepareSpeedSwitch) { // no bus (unit tests): the switch alone
            io.doubleSpeed = !io.doubleSpeed;
            io.prepareSpeedSwitch = false;
        }
        // STOP resets the DIV counter.
        if (io && typeof io.resetDiv === 'function') io.resetDiv();
        // Low-power STOP mode (wait for joypad) is not emulated: continue execution.
    }

    // CGB speed switch (STOP with KEY1 bit 0 set, CGB mode), called after the opcode fetch.
    // Times below are from the operand read: Gambatte's Memory::stop(cc - 4) runs at the
    // operand's access time (Gambatte accesses at the start of an M-cycle, this core at T_READ
    // / T_WRITE, the end: the same instant).
    //  - The operand byte is read and skipped (STOP is 2 bytes; AGE spsw-stop-prefetch).
    //  - DIV is reset at the operand read (Gambatte nontrivial_ff_write(0x04, 0, cc); SameBoy
    //    enter_stop_mode writes DIV).
    //  - The speed changes at once when going back to normal speed, two M-cycles later when
    //    going to double speed (Gambatte: lcd_/psg_ speedChange(cc + 8 * !isDoubleSpeed())).
    //  - The CPU then sits in HALT mode until the next opcode fetch, SPEED_SWITCH_T CPU T-cycles
    //    after the operand read (Gambatte intevent_unhalt at cc + 0x20000 + 4, i.e. the next
    //    access; SameBoy speed_switch_halt_countdown 0x20008). Everything but the CPU runs
    //    meanwhile, DIV and the timer included (AGE spsw-tima: "the timer keeps running"; 0x20000
    //    is a multiple of the 16-bit counter's period, so DIV reads 0 again at the end, AGE
    //    spsw-div). An interrupt request (IE & IF) ends that HALT early, as any HALT (Gambatte
    //    intevent_interrupts unhalts; SameBoy clears speed_switch_halt_countdown; AGE
    //    caution/WARNING.md: "prematurely terminate the HALT mode period that follows STOP").
    //  - With an interrupt already requested when STOP executes there is no HALT and no operand
    //    fetch: the operand byte is the next opcode (SameBoy stop(): "When entering with IF&IE, the
    //    2nd byte of STOP is actually executed"), so an IME=1 dispatch starts right after the opcode
    //    fetch. DIV then restarts later than in the plain switch: at the end of the dispatch's first
    //    M-cycle on CGB E, of its second on CGB B/C (SameBoy: "the CPU-side DIV-reset signal being
    //    held", div_cycles = -4; the one M-cycle more on B/C is the OFS_B of AGE
    //    caution/spsw-interrupts, hardware-verified on CGB B and E, which measures both the DIV and
    //    the TIMA phase against the dispatch). CGB D is assumed to behave like E. The speed changes
    //    when STOP ends (unverified; SameBoy changes it within 6 T-cycles).
    speedSwitch(io) {
        const mmu = this.mmu;
        io.prepareSpeedSwitch = false;
        const divReset = typeof io.speedSwitchDivReset === 'function';
        if ((mmu.ie & mmu.io[0x0F] & 0x1F) !== 0 && divReset) {
            this.sync();
            io.divResetIn = this.ppu && this.ppu.cgbRevision === 'C' ? 2 * MCYCLE : MCYCLE;
            io.setDoubleSpeed(!io.doubleSpeed);
            return;
        }
        // HBlank DMA: the pause is a HALT (see latchHdma), latched at the operand read
        const hd = mmu.cgbHardware && typeof mmu.stopHdma === 'function';
        if (hd) {
            this.sync();
            mmu.haltMark();
            this.special |= S_HALTED;
            this.hdmaLatch = true;
        }
        const pc = this.pc;
        const op = this.rd(pc); // the operand
        this.pc = (pc + 1) & 0xFFFF;
        this.sync();
        const up = !io.doubleSpeed;
        let left = SPEED_SWITCH_T - 4; // to the start of the next opcode fetch M-cycle
        let prefetched = false;
        if (hd) {
            if (mmu.hdmaRun) mmu.runHdma(); // requested before STOP: copied first
            this.latchHdma();
            this.special &= ~S_PREFETCH; // STOP keeps its own opcode latch (the operand, see below)
            const p0 = this.pend;
            prefetched = mmu.stopHdma(up);
            // a block copied during the pause does not stall the CPU beyond it
            this.pend = p0;
        }
        if (divReset) io.speedSwitchDivReset(); else io.resetDiv();
        // OAM DMA stands still from the operand read to the end of the pause, as in HALT (Gambatte
        // Memory::stop(cc) with cc the start of the operand M-cycle: updateOamDma(cc + 4), i.e. through
        // this core's operand access at the M-cycle's end, then intreq_.halt(); see dmaFrozen). Gambatte
        // oamdmasrcC0_speedchange_readC000, hdma_transition_speedchange_oamdma.
        this.dmaFrozen = true;
        if (up) { this.pend += 8; left -= 8; this.sync(); }
        if (divReset) io.setDoubleSpeed(up); else io.doubleSpeed = up;
        while (left > 0) {
            if ((mmu.ie & mmu.io[0x0F] & 0x1F) !== 0) { this.pend += SPEED_WAKE_T; break; }
            this.pend += 4;
            left -= 4;
            this.sync();
        }
        this.sync();
        this.dmaFrozen = false;
        if (hd) {
            this.special &= ~S_HALTED;
            this.sync();
            mmu.unhaltHdma();
            // a block requested in STOP's last M-cycle: the operand byte was taken as the next
            // opcode (Gambatte Memory::stop 'prefetched': the opcode latch holds the operand)
            if (prefetched && !(this.ime && (mmu.ie & mmu.io[0x0F] & 0x1F) !== 0)) {
                this.pend += 4;
                this.execute(op);
            }
        }
    }

    // Executes `opcode` (already fetched: 1 M-cycle counted). Every further
    // M-cycle is counted by rd()/wr() or an explicit `this.pend += 4`.
    execute(opcode) {
        switch (opcode) {
            // ---- 0x00 - 0x3F ----
            case 0x00: return; // NOP
            case 0x01: { const v = this.fetch16(); this.b = v >> 8; this.c = v & 0xFF; return; }
            case 0x02: this.wr((this.b << 8) | this.c, this.a); return;
            case 0x03: { const o = (this.b << 8) | this.c; const v = (o + 1) & 0xFFFF; this.b = v >> 8; this.c = v & 0xFF; this.idu(o); return; }
            case 0x04: this.b = this.inc8(this.b); return;
            case 0x05: this.b = this.dec8(this.b); return;
            case 0x06: this.b = this.fetch8(); return;
            case 0x07: { // RLCA
                const a = this.a, c = a >> 7;
                this.a = ((a << 1) | c) & 0xFF;
                this.f = c << 4;
                return;
            }
            case 0x08: { // LD (nn), SP
                const addr = this.fetch16();
                this.wr(addr, this.sp & 0xFF);
                this.wr((addr + 1) & 0xFFFF, this.sp >> 8);
                return;
            }
            case 0x09: this.addHL((this.b << 8) | this.c); this.pend += 4; return;
            case 0x0A: this.a = this.rd((this.b << 8) | this.c); return;
            case 0x0B: { const o = (this.b << 8) | this.c; const v = (o - 1) & 0xFFFF; this.b = v >> 8; this.c = v & 0xFF; this.idu(o); return; }
            case 0x0C: this.c = this.inc8(this.c); return;
            case 0x0D: this.c = this.dec8(this.c); return;
            case 0x0E: this.c = this.fetch8(); return;
            case 0x0F: { // RRCA
                const a = this.a, c = a & 1;
                this.a = (a >> 1) | (c << 7);
                this.f = c << 4;
                return;
            }

            case 0x10: this.stop(); return;
            case 0x11: { const v = this.fetch16(); this.d = v >> 8; this.e = v & 0xFF; return; }
            case 0x12: this.wr((this.d << 8) | this.e, this.a); return;
            case 0x13: { const o = (this.d << 8) | this.e; const v = (o + 1) & 0xFFFF; this.d = v >> 8; this.e = v & 0xFF; this.idu(o); return; }
            case 0x14: this.d = this.inc8(this.d); return;
            case 0x15: this.d = this.dec8(this.d); return;
            case 0x16: this.d = this.fetch8(); return;
            case 0x17: { // RLA
                const a = this.a;
                this.a = ((a << 1) | ((this.f >> 4) & 1)) & 0xFF;
                this.f = (a >> 7) << 4;
                return;
            }
            case 0x18: this.jr(true); return;
            case 0x19: this.addHL((this.d << 8) | this.e); this.pend += 4; return;
            case 0x1A: this.a = this.rd((this.d << 8) | this.e); return;
            case 0x1B: { const o = (this.d << 8) | this.e; const v = (o - 1) & 0xFFFF; this.d = v >> 8; this.e = v & 0xFF; this.idu(o); return; }
            case 0x1C: this.e = this.inc8(this.e); return;
            case 0x1D: this.e = this.dec8(this.e); return;
            case 0x1E: this.e = this.fetch8(); return;
            case 0x1F: { // RRA
                const a = this.a;
                this.a = (a >> 1) | ((this.f & FC) << 3);
                this.f = (a & 1) << 4;
                return;
            }

            case 0x20: this.jr((this.f & FZ) === 0); return;
            case 0x21: { const v = this.fetch16(); this.h = v >> 8; this.l = v & 0xFF; return; }
            case 0x22: { // LD (HL+), A
                const hl = (this.h << 8) | this.l;
                this.wr(hl, this.a);
                const n = (hl + 1) & 0xFFFF; this.h = n >> 8; this.l = n & 0xFF;
                return;
            }
            case 0x23: { const o = (this.h << 8) | this.l; const v = (o + 1) & 0xFFFF; this.h = v >> 8; this.l = v & 0xFF; this.idu(o); return; }
            case 0x24: this.h = this.inc8(this.h); return;
            case 0x25: this.h = this.dec8(this.h); return;
            case 0x26: this.h = this.fetch8(); return;
            case 0x27: this.daa(); return;
            case 0x28: this.jr((this.f & FZ) !== 0); return;
            case 0x29: this.addHL((this.h << 8) | this.l); this.pend += 4; return;
            case 0x2A: { // LD A, (HL+)
                const hl = (this.h << 8) | this.l;
                this.a = this.rdInc(hl);
                const n = (hl + 1) & 0xFFFF; this.h = n >> 8; this.l = n & 0xFF;
                return;
            }
            case 0x2B: { const o = (this.h << 8) | this.l; const v = (o - 1) & 0xFFFF; this.h = v >> 8; this.l = v & 0xFF; this.idu(o); return; }
            case 0x2C: this.l = this.inc8(this.l); return;
            case 0x2D: this.l = this.dec8(this.l); return;
            case 0x2E: this.l = this.fetch8(); return;
            case 0x2F: this.a ^= 0xFF; this.f |= FN | FH; return; // CPL

            case 0x30: this.jr((this.f & FC) === 0); return;
            case 0x31: this.sp = this.fetch16(); return;
            case 0x32: { // LD (HL-), A
                const hl = (this.h << 8) | this.l;
                this.wr(hl, this.a);
                const n = (hl - 1) & 0xFFFF; this.h = n >> 8; this.l = n & 0xFF;
                return;
            }
            case 0x33: { const o = this.sp; this.sp = (o + 1) & 0xFFFF; this.idu(o); return; }
            case 0x34: { const hl = (this.h << 8) | this.l; const v = this.rd(hl); this.wr(hl, this.inc8(v)); return; }
            case 0x35: { const hl = (this.h << 8) | this.l; const v = this.rd(hl); this.wr(hl, this.dec8(v)); return; }
            case 0x36: { const v = this.fetch8(); this.wr((this.h << 8) | this.l, v); return; }
            case 0x37: this.f = (this.f & FZ) | FC; return; // SCF
            case 0x38: this.jr((this.f & FC) !== 0); return;
            case 0x39: this.addHL(this.sp); this.pend += 4; return;
            case 0x3A: { // LD A, (HL-)
                const hl = (this.h << 8) | this.l;
                this.a = this.rdInc(hl);
                const n = (hl - 1) & 0xFFFF; this.h = n >> 8; this.l = n & 0xFF;
                return;
            }
            case 0x3B: { const o = this.sp; this.sp = (o - 1) & 0xFFFF; this.idu(o); return; }
            case 0x3C: this.a = this.inc8(this.a); return;
            case 0x3D: this.a = this.dec8(this.a); return;
            case 0x3E: this.a = this.fetch8(); return;
            case 0x3F: this.f = (this.f & FZ) | ((this.f & FC) ^ FC); return; // CCF

            case 0x76: this.halt(); return;

            // ---- LD r, r' (0x40-0x7F, 0x76 = HALT) ----
            case 0x40: return;
            case 0x41: this.b = this.c; return;
            case 0x42: this.b = this.d; return;
            case 0x43: this.b = this.e; return;
            case 0x44: this.b = this.h; return;
            case 0x45: this.b = this.l; return;
            case 0x46: this.b = this.rd((this.h << 8) | this.l); return;
            case 0x47: this.b = this.a; return;
            case 0x48: this.c = this.b; return;
            case 0x49: return;
            case 0x4A: this.c = this.d; return;
            case 0x4B: this.c = this.e; return;
            case 0x4C: this.c = this.h; return;
            case 0x4D: this.c = this.l; return;
            case 0x4E: this.c = this.rd((this.h << 8) | this.l); return;
            case 0x4F: this.c = this.a; return;
            case 0x50: this.d = this.b; return;
            case 0x51: this.d = this.c; return;
            case 0x52: return;
            case 0x53: this.d = this.e; return;
            case 0x54: this.d = this.h; return;
            case 0x55: this.d = this.l; return;
            case 0x56: this.d = this.rd((this.h << 8) | this.l); return;
            case 0x57: this.d = this.a; return;
            case 0x58: this.e = this.b; return;
            case 0x59: this.e = this.c; return;
            case 0x5A: this.e = this.d; return;
            case 0x5B: return;
            case 0x5C: this.e = this.h; return;
            case 0x5D: this.e = this.l; return;
            case 0x5E: this.e = this.rd((this.h << 8) | this.l); return;
            case 0x5F: this.e = this.a; return;
            case 0x60: this.h = this.b; return;
            case 0x61: this.h = this.c; return;
            case 0x62: this.h = this.d; return;
            case 0x63: this.h = this.e; return;
            case 0x64: return;
            case 0x65: this.h = this.l; return;
            case 0x66: this.h = this.rd((this.h << 8) | this.l); return;
            case 0x67: this.h = this.a; return;
            case 0x68: this.l = this.b; return;
            case 0x69: this.l = this.c; return;
            case 0x6A: this.l = this.d; return;
            case 0x6B: this.l = this.e; return;
            case 0x6C: this.l = this.h; return;
            case 0x6D: return;
            case 0x6E: this.l = this.rd((this.h << 8) | this.l); return;
            case 0x6F: this.l = this.a; return;
            case 0x70: this.wr((this.h << 8) | this.l, this.b); return;
            case 0x71: this.wr((this.h << 8) | this.l, this.c); return;
            case 0x72: this.wr((this.h << 8) | this.l, this.d); return;
            case 0x73: this.wr((this.h << 8) | this.l, this.e); return;
            case 0x74: this.wr((this.h << 8) | this.l, this.h); return;
            case 0x75: this.wr((this.h << 8) | this.l, this.l); return;
            case 0x77: this.wr((this.h << 8) | this.l, this.a); return;
            case 0x78: this.a = this.b; return;
            case 0x79: this.a = this.c; return;
            case 0x7A: this.a = this.d; return;
            case 0x7B: this.a = this.e; return;
            case 0x7C: this.a = this.h; return;
            case 0x7D: this.a = this.l; return;
            case 0x7E: this.a = this.rd((this.h << 8) | this.l); return;
            case 0x7F: return;
            // ADD A, r
            case 0x80: this.add8(this.b); return;
            case 0x81: this.add8(this.c); return;
            case 0x82: this.add8(this.d); return;
            case 0x83: this.add8(this.e); return;
            case 0x84: this.add8(this.h); return;
            case 0x85: this.add8(this.l); return;
            case 0x86: this.add8(this.rd((this.h << 8) | this.l)); return;
            case 0x87: this.add8(this.a); return;
            // ADC A, r
            case 0x88: this.adc8(this.b); return;
            case 0x89: this.adc8(this.c); return;
            case 0x8A: this.adc8(this.d); return;
            case 0x8B: this.adc8(this.e); return;
            case 0x8C: this.adc8(this.h); return;
            case 0x8D: this.adc8(this.l); return;
            case 0x8E: this.adc8(this.rd((this.h << 8) | this.l)); return;
            case 0x8F: this.adc8(this.a); return;
            // SUB, r
            case 0x90: this.sub8(this.b); return;
            case 0x91: this.sub8(this.c); return;
            case 0x92: this.sub8(this.d); return;
            case 0x93: this.sub8(this.e); return;
            case 0x94: this.sub8(this.h); return;
            case 0x95: this.sub8(this.l); return;
            case 0x96: this.sub8(this.rd((this.h << 8) | this.l)); return;
            case 0x97: this.sub8(this.a); return;
            // SBC A, r
            case 0x98: this.sbc8(this.b); return;
            case 0x99: this.sbc8(this.c); return;
            case 0x9A: this.sbc8(this.d); return;
            case 0x9B: this.sbc8(this.e); return;
            case 0x9C: this.sbc8(this.h); return;
            case 0x9D: this.sbc8(this.l); return;
            case 0x9E: this.sbc8(this.rd((this.h << 8) | this.l)); return;
            case 0x9F: this.sbc8(this.a); return;
            // AND, r
            case 0xA0: this.and8(this.b); return;
            case 0xA1: this.and8(this.c); return;
            case 0xA2: this.and8(this.d); return;
            case 0xA3: this.and8(this.e); return;
            case 0xA4: this.and8(this.h); return;
            case 0xA5: this.and8(this.l); return;
            case 0xA6: this.and8(this.rd((this.h << 8) | this.l)); return;
            case 0xA7: this.and8(this.a); return;
            // XOR, r
            case 0xA8: this.xor8(this.b); return;
            case 0xA9: this.xor8(this.c); return;
            case 0xAA: this.xor8(this.d); return;
            case 0xAB: this.xor8(this.e); return;
            case 0xAC: this.xor8(this.h); return;
            case 0xAD: this.xor8(this.l); return;
            case 0xAE: this.xor8(this.rd((this.h << 8) | this.l)); return;
            case 0xAF: this.xor8(this.a); return;
            // OR, r
            case 0xB0: this.or8(this.b); return;
            case 0xB1: this.or8(this.c); return;
            case 0xB2: this.or8(this.d); return;
            case 0xB3: this.or8(this.e); return;
            case 0xB4: this.or8(this.h); return;
            case 0xB5: this.or8(this.l); return;
            case 0xB6: this.or8(this.rd((this.h << 8) | this.l)); return;
            case 0xB7: this.or8(this.a); return;
            // CP, r
            case 0xB8: this.cp8(this.b); return;
            case 0xB9: this.cp8(this.c); return;
            case 0xBA: this.cp8(this.d); return;
            case 0xBB: this.cp8(this.e); return;
            case 0xBC: this.cp8(this.h); return;
            case 0xBD: this.cp8(this.l); return;
            case 0xBE: this.cp8(this.rd((this.h << 8) | this.l)); return;
            case 0xBF: this.cp8(this.a); return;

            // ---- 0xC0 - 0xFF ----
            case 0xC0: this.retCond((this.f & FZ) === 0); return;
            case 0xC1: { const v = this.pop16(); this.b = v >> 8; this.c = v & 0xFF; return; }
            case 0xC2: this.jp((this.f & FZ) === 0); return;
            case 0xC3: this.jp(true); return;
            case 0xC4: this.call((this.f & FZ) === 0); return;
            case 0xC5: this.push16((this.b << 8) | this.c); return;
            case 0xC6: this.add8(this.fetch8()); return;
            case 0xC7: this.rst(0x00); return;
            case 0xC8: this.retCond((this.f & FZ) !== 0); return;
            case 0xC9: this.pc = this.pop16(); this.pend += 4; return; // RET
            case 0xCA: this.jp((this.f & FZ) !== 0); return;
            case 0xCB: this.executeCB(); return;
            case 0xCC: this.call((this.f & FZ) !== 0); return;
            case 0xCD: this.call(true); return;
            case 0xCE: this.adc8(this.fetch8()); return;
            case 0xCF: this.rst(0x08); return;

            case 0xD0: this.retCond((this.f & FC) === 0); return;
            case 0xD1: { const v = this.pop16(); this.d = v >> 8; this.e = v & 0xFF; return; }
            case 0xD2: this.jp((this.f & FC) === 0); return;
            case 0xD4: this.call((this.f & FC) === 0); return;
            case 0xD5: this.push16((this.d << 8) | this.e); return;
            case 0xD6: this.sub8(this.fetch8()); return;
            case 0xD7: this.rst(0x10); return;
            case 0xD8: this.retCond((this.f & FC) !== 0); return;
            case 0xD9: this.pc = this.pop16(); this.pend += 4; this.ime = true; return; // RETI (no EI delay)
            case 0xDA: this.jp((this.f & FC) !== 0); return;
            case 0xDC: this.call((this.f & FC) !== 0); return;
            case 0xDE: this.sbc8(this.fetch8()); return;
            case 0xDF: this.rst(0x18); return;

            case 0xE0: { const n = this.fetch8(); this.wr(0xFF00 | n, this.a); return; }
            case 0xE1: { const v = this.pop16(); this.h = v >> 8; this.l = v & 0xFF; return; }
            case 0xE2: this.wr(0xFF00 | this.c, this.a); return;
            case 0xE5: this.push16((this.h << 8) | this.l); return;
            case 0xE6: this.and8(this.fetch8()); return;
            case 0xE7: this.rst(0x20); return;
            case 0xE8: this.sp = this.addSPe8(); this.pend += 8; return; // fetch, e, 2 internal
            case 0xE9: this.pc = (this.h << 8) | this.l; return;
            case 0xEA: { const addr = this.fetch16(); this.wr(addr, this.a); return; }
            case 0xEE: this.xor8(this.fetch8()); return;
            case 0xEF: this.rst(0x28); return;

            case 0xF0: { const n = this.fetch8(); this.a = this.rd(0xFF00 | n); return; }
            case 0xF1: { const v = this.pop16(); this.a = v >> 8; this.f = v & 0xF0; return; }
            case 0xF2: this.a = this.rd(0xFF00 | this.c); return;
            case 0xF3: this.ime = false; this.special &= ~S_EI; return; // DI
            case 0xF5: this.push16((this.a << 8) | this.f); return;
            case 0xF6: this.or8(this.fetch8()); return;
            case 0xF7: this.rst(0x30); return;
            case 0xF8: { const v = this.addSPe8(); this.h = v >> 8; this.l = v & 0xFF; this.pend += 4; return; }
            case 0xF9: this.sp = (this.h << 8) | this.l; this.pend += 4; return;
            case 0xFA: { const addr = this.fetch16(); this.a = this.rd(addr); return; }
            case 0xFB: if (!this.ime) this.special |= S_EI; return; // EI (delayed)
            case 0xFE: this.cp8(this.fetch8()); return;
            case 0xFF: this.rst(0x38); return;

            default:
                // Illegal opcodes (D3 DB DD E3 E4 EB EC ED F4 FC FD) hang real
                // hardware: lock the CPU (step() just burns 4 cycles) until reset().
                this.special |= S_LOCKED;
                return;
        }
    }

    // ---- CB prefix ----
    // fetch CB, fetch op, [read (HL)], [write (HL)]
    executeCB() {
        const op = this.fetch8();
        const r = op & 7;
        const hl = (this.h << 8) | this.l;

        let v;
        switch (r) {
            case 0: v = this.b; break;
            case 1: v = this.c; break;
            case 2: v = this.d; break;
            case 3: v = this.e; break;
            case 4: v = this.h; break;
            case 5: v = this.l; break;
            case 6: v = this.rd(hl); break;
            default: v = this.a; break;
        }

        const y = (op >> 3) & 7;
        let res;
        switch (op >> 6) {
            case 0: { // rotates / shifts / swap
                let c;
                switch (y) {
                    case 0: c = v >> 7; res = ((v << 1) | c) & 0xFF; break;                       // RLC
                    case 1: c = v & 1; res = (v >> 1) | (c << 7); break;                            // RRC
                    case 2: c = v >> 7; res = ((v << 1) | ((this.f >> 4) & 1)) & 0xFF; break;       // RL
                    case 3: c = v & 1; res = (v >> 1) | ((this.f & FC) << 3); break;                // RR
                    case 4: c = v >> 7; res = (v << 1) & 0xFF; break;                               // SLA
                    case 5: c = v & 1; res = (v >> 1) | (v & 0x80); break;                          // SRA
                    case 6: c = 0; res = ((v & 0x0F) << 4) | (v >> 4); break;                       // SWAP
                    default: c = v & 1; res = v >> 1; break;                                         // SRL
                }
                this.f = (res === 0 ? FZ : 0) | (c << 4);
                break;
            }
            case 1: // BIT y, r
                this.f = (this.f & FC) | FH | ((v & (1 << y)) === 0 ? FZ : 0);
                return;
            case 2: res = v & ~(1 << y); break; // RES
            default: res = v | (1 << y); break; // SET
        }

        switch (r) {
            case 0: this.b = res; break;
            case 1: this.c = res; break;
            case 2: this.d = res; break;
            case 3: this.e = res; break;
            case 4: this.h = res; break;
            case 5: this.l = res; break;
            case 6: this.wr(hl, res); break;
            default: this.a = res; break;
        }
    }

    // ---- Generic register access (not used on the hot path) ----
    getReg8(index) {
        switch (index) {
            case 0: return this.b;
            case 1: return this.c;
            case 2: return this.d;
            case 3: return this.e;
            case 4: return this.h;
            case 5: return this.l;
            case 6: return this.mmu.readByte(this.getHL());
            case 7: return this.a;
        }
        return 0;
    }

    setReg8(index, val) {
        val &= 0xFF;
        switch (index) {
            case 0: this.b = val; break;
            case 1: this.c = val; break;
            case 2: this.d = val; break;
            case 3: this.e = val; break;
            case 4: this.h = val; break;
            case 5: this.l = val; break;
            case 6: this.mmu.writeByte(this.getHL(), val); break;
            case 7: this.a = val; break;
        }
    }

    getReg16(index) {
        switch (index) {
            case 0: return this.getBC();
            case 1: return this.getDE();
            case 2: return this.getHL();
            case 3: return this.sp;
        }
        return 0;
    }

    setReg16(index, val) {
        val &= 0xFFFF;
        switch (index) {
            case 0: this.setBC(val); break;
            case 1: this.setDE(val); break;
            case 2: this.setHL(val); break;
            case 3: this.sp = val; break;
        }
    }

    save() {
        this.flushApu(); // so an APU saved after the CPU is up to date
        return {
            a: this.a,
            f: this.f,
            b: this.b, c: this.c,
            d: this.d, e: this.e,
            h: this.h, l: this.l,
            sp: this.sp,
            pc: this.pc,
            clock: this.clock,
            ime: this.ime,
            halted: this.halted,
            eiPending: this.eiPending,
            haltBug: this.haltBug,
            locked: this.locked,
            justHalted: this.justHalted,
            dmaFrozen: this.dmaFrozen,
            hdmaLatch: this.hdmaLatch, // HALT's HBlank DMA latch still to come (see latchHdma)
            prefetchOp: (this.special & S_PREFETCH) !== 0 ? this.prefetchOp : -1,
            gbaMode: this.gbaMode
        };
    }

    load(data) {
        if (!data) return;
        this.a = data.a & 0xFF;
        this.f = data.f & 0xF0;
        this.b = data.b & 0xFF; this.c = data.c & 0xFF;
        this.d = data.d & 0xFF; this.e = data.e & 0xFF;
        this.h = data.h & 0xFF; this.l = data.l & 0xFF;
        this.sp = data.sp & 0xFFFF;
        this.pc = data.pc & 0xFFFF;
        this.clock = data.clock;
        this.pend = -LOOKAHEAD;
        this.flushed = 0;
        this.apuPend = 0;
        this.ime = !!data.ime;
        this.halted = !!data.halted;
        this.eiPending = !!data.eiPending;
        this.haltBug = !!data.haltBug;
        this.locked = !!data.locked;
        const jh = data.justHalted; // absent in older states: 0; a boolean in older states (true = 2)
        this.justHalted = typeof jh === 'number' ? Math.min(2, Math.max(0, jh | 0)) : (jh ? 2 : 0);
        this.dmaFrozen = !!data.dmaFrozen && this.halted;
        // HALT's HBlank DMA latch still to come; absent in older states: none (as before)
        this.hdmaLatch = !!data.hdmaLatch && this.halted;
        const pf = data.prefetchOp; // absent in older states: none
        if (typeof pf === 'number' && pf >= 0) { this.prefetchOp = pf & 0x1FF; this.special |= S_PREFETCH; }
        this.gbaMode = !!data.gbaMode; // absent in older states: CGB
    }
}
