// Sharp SM83 (Game Boy / Game Boy Color) CPU core.
//
// Timing is reported in T-cycles (4 per M-cycle) at the CPU clock.
// Flags live in `f` as Z N H C 0 0 0 0 and are computed with plain bit
// arithmetic; opcode decode is a single dense switch so V8 can build a
// jump table.

const FZ = 0x80; // Zero
const FN = 0x40; // Subtract
const FH = 0x20; // Half carry
const FC = 0x10; // Carry

// Bits of CPU.special: rare states that force step() onto its slow path.
const S_HALTED = 1;    // in HALT, waiting for an interrupt
const S_EI = 2;        // EI executed: IME turns on after the next instruction
const S_HALT_BUG = 4;  // next opcode fetch does not increment PC
const S_LOCKED = 8;    // executed an illegal opcode: the CPU hangs until reset()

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

        // State
        this.ime = false;  // Interrupt Master Enable
        this.special = 0;  // S_* bits; exposed as halted / eiPending / haltBug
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

    reset(isCGB = false) {
        if (isCGB) {
            this.a = 0x11;
            this.f = 0x80;
            this.b = 0x00; this.c = 0x00;
            this.d = 0xFF; this.e = 0x56;
            this.h = 0x00; this.l = 0x0D;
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

    // ---- Main loop ----
    // Executes one instruction (or one interrupt dispatch / HALT cycle) and
    // returns the T-cycles it took.
    step() {
        if (this.special !== 0) return this.stepSpecial();

        const mmu = this.mmu;
        if (this.ime) {
            const pending = mmu.ie & mmu.io[0x0F] & 0x1F;
            if (pending !== 0) {
                this.serviceInterrupt(pending);
                this.ticks += 20;
                return 20;
            }
        }

        const pc = this.pc;
        const opcode = mmu.readByte(pc);
        this.pc = (pc + 1) & 0xFFFF;
        const cycles = this.execute(opcode);
        this.ticks += cycles;
        return cycles;
    }

    // Slow path of step(): HALT, delayed EI and the HALT bug.
    stepSpecial() {
        if (this.special & S_LOCKED) { // hung on an illegal opcode: nothing but time passes
            this.ticks += 4;
            return 4;
        }
        const mmu = this.mmu;
        const pending = mmu.ie & mmu.io[0x0F] & 0x1F;

        if (this.special & S_HALTED) {
            if (pending === 0) {
                this.ticks += 4;
                return 4;
            }
            // Any pending interrupt ends HALT (even with IME=0). Leaving HALT
            // costs one extra M-cycle.
            this.special &= ~S_HALTED;
            if (this.ime) {
                this.serviceInterrupt(pending);
                this.ticks += 24;
                return 24;
            }
            this.ticks += 4;
            return 4;
        }

        if (this.ime && pending !== 0) {
            this.serviceInterrupt(pending);
            this.ticks += 20;
            return 20;
        }

        // EI enables interrupts only after the instruction following it.
        if (this.special & S_EI) {
            this.special &= ~S_EI;
            this.ime = true;
        }

        const pc = this.pc;
        const opcode = mmu.readByte(pc);
        if (this.special & S_HALT_BUG) {
            this.special &= ~S_HALT_BUG; // HALT bug: PC is not incremented for this fetch
        } else {
            this.pc = (pc + 1) & 0xFFFF;
        }
        const cycles = this.execute(opcode);
        this.ticks += cycles;
        return cycles;
    }

    // Fast-forward `cycles` T-cycles (a positive multiple of 4) while halted.
    // Equivalent to cycles/4 halted step() calls in which no interrupt became
    // pending; the caller guarantees that (see IO.cyclesUntilNextIrq()).
    idle(cycles) {
        this.ticks += cycles;
        return cycles;
    }

    // Dispatch the highest-priority pending interrupt (lowest bit first:
    // VBlank, LCD STAT, Timer, Serial, Joypad).
    serviceInterrupt(pending) {
        const bit = pending & -pending; // lowest set bit
        this.ime = false;
        this.mmu.io[0x0F] &= ~bit;
        this.push16(this.pc);
        // bit 1,2,4,8,16 -> vector 0x40,0x48,0x50,0x58,0x60
        this.pc = 0x40 + 8 * (31 - Math.clz32(bit));
    }

    // ---- Memory helpers ----
    fetch8() {
        const v = this.mmu.readByte(this.pc);
        this.pc = (this.pc + 1) & 0xFFFF;
        return v;
    }

    fetch16() {
        const mmu = this.mmu;
        const pc = this.pc;
        const lo = mmu.readByte(pc);
        const hi = mmu.readByte((pc + 1) & 0xFFFF);
        this.pc = (pc + 2) & 0xFFFF;
        return (hi << 8) | lo;
    }

    push16(val) {
        const mmu = this.mmu;
        let sp = (this.sp - 1) & 0xFFFF;
        mmu.writeByte(sp, (val >> 8) & 0xFF);
        sp = (sp - 1) & 0xFFFF;
        mmu.writeByte(sp, val & 0xFF);
        this.sp = sp;
    }

    pop16() {
        const mmu = this.mmu;
        const sp = this.sp;
        const lo = mmu.readByte(sp);
        const hi = mmu.readByte((sp + 1) & 0xFFFF);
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
    jr(taken) {
        const e = (this.fetch8() << 24) >> 24;
        if (!taken) return 8;
        this.pc = (this.pc + e) & 0xFFFF;
        return 12;
    }

    jp(taken) {
        const dest = this.fetch16();
        if (!taken) return 12;
        this.pc = dest;
        return 16;
    }

    call(taken) {
        const dest = this.fetch16();
        if (!taken) return 12;
        this.push16(this.pc);
        this.pc = dest;
        return 24;
    }

    ret(taken) {
        if (!taken) return 8;
        this.pc = this.pop16();
        return 20;
    }

    rst(vector) {
        this.push16(this.pc);
        this.pc = vector;
        return 16;
    }

    halt() {
        const pending = this.mmu.ie & this.mmu.io[0x0F] & 0x1F;
        if (pending === 0) {
            this.special |= S_HALTED;
        } else if (!this.ime) {
            // HALT bug: HALT is skipped and the following byte is read twice.
            this.special |= S_HALT_BUG;
        }
        // IME=1 with an interrupt already pending: HALT completes immediately and
        // the interrupt is serviced on the next step (return address = after HALT).
        return 4;
    }

    stop() {
        this.pc = (this.pc + 1) & 0xFFFF; // STOP is 2 bytes (10 00)
        const io = this.mmu.ioHandler;
        if (io && this.mmu.cgbMode && io.prepareSpeedSwitch) {
            io.doubleSpeed = !io.doubleSpeed;
            io.prepareSpeedSwitch = false;
        }
        // STOP resets the DIV counter.
        if (io && typeof io.resetDiv === 'function') io.resetDiv();
        // Low-power STOP mode (wait for joypad) is not emulated: continue execution.
        return 4;
    }

    execute(opcode) {
        const mmu = this.mmu;
        switch (opcode) {
            // ---- 0x00 - 0x3F ----
            case 0x00: return 4; // NOP
            case 0x01: { const v = this.fetch16(); this.b = v >> 8; this.c = v & 0xFF; return 12; }
            case 0x02: mmu.writeByte((this.b << 8) | this.c, this.a); return 8;
            case 0x03: { const v = (((this.b << 8) | this.c) + 1) & 0xFFFF; this.b = v >> 8; this.c = v & 0xFF; return 8; }
            case 0x04: this.b = this.inc8(this.b); return 4;
            case 0x05: this.b = this.dec8(this.b); return 4;
            case 0x06: this.b = this.fetch8(); return 8;
            case 0x07: { // RLCA
                const a = this.a, c = a >> 7;
                this.a = ((a << 1) | c) & 0xFF;
                this.f = c << 4;
                return 4;
            }
            case 0x08: { // LD (nn), SP
                const addr = this.fetch16();
                mmu.writeByte(addr, this.sp & 0xFF);
                mmu.writeByte((addr + 1) & 0xFFFF, this.sp >> 8);
                return 20;
            }
            case 0x09: this.addHL((this.b << 8) | this.c); return 8;
            case 0x0A: this.a = mmu.readByte((this.b << 8) | this.c); return 8;
            case 0x0B: { const v = (((this.b << 8) | this.c) - 1) & 0xFFFF; this.b = v >> 8; this.c = v & 0xFF; return 8; }
            case 0x0C: this.c = this.inc8(this.c); return 4;
            case 0x0D: this.c = this.dec8(this.c); return 4;
            case 0x0E: this.c = this.fetch8(); return 8;
            case 0x0F: { // RRCA
                const a = this.a, c = a & 1;
                this.a = (a >> 1) | (c << 7);
                this.f = c << 4;
                return 4;
            }

            case 0x10: return this.stop();
            case 0x11: { const v = this.fetch16(); this.d = v >> 8; this.e = v & 0xFF; return 12; }
            case 0x12: mmu.writeByte((this.d << 8) | this.e, this.a); return 8;
            case 0x13: { const v = (((this.d << 8) | this.e) + 1) & 0xFFFF; this.d = v >> 8; this.e = v & 0xFF; return 8; }
            case 0x14: this.d = this.inc8(this.d); return 4;
            case 0x15: this.d = this.dec8(this.d); return 4;
            case 0x16: this.d = this.fetch8(); return 8;
            case 0x17: { // RLA
                const a = this.a;
                this.a = ((a << 1) | ((this.f >> 4) & 1)) & 0xFF;
                this.f = (a >> 7) << 4;
                return 4;
            }
            case 0x18: return this.jr(true);
            case 0x19: this.addHL((this.d << 8) | this.e); return 8;
            case 0x1A: this.a = mmu.readByte((this.d << 8) | this.e); return 8;
            case 0x1B: { const v = (((this.d << 8) | this.e) - 1) & 0xFFFF; this.d = v >> 8; this.e = v & 0xFF; return 8; }
            case 0x1C: this.e = this.inc8(this.e); return 4;
            case 0x1D: this.e = this.dec8(this.e); return 4;
            case 0x1E: this.e = this.fetch8(); return 8;
            case 0x1F: { // RRA
                const a = this.a;
                this.a = (a >> 1) | ((this.f & FC) << 3);
                this.f = (a & 1) << 4;
                return 4;
            }

            case 0x20: return this.jr((this.f & FZ) === 0);
            case 0x21: { const v = this.fetch16(); this.h = v >> 8; this.l = v & 0xFF; return 12; }
            case 0x22: { // LD (HL+), A
                const hl = (this.h << 8) | this.l;
                mmu.writeByte(hl, this.a);
                const n = (hl + 1) & 0xFFFF; this.h = n >> 8; this.l = n & 0xFF;
                return 8;
            }
            case 0x23: { const v = (((this.h << 8) | this.l) + 1) & 0xFFFF; this.h = v >> 8; this.l = v & 0xFF; return 8; }
            case 0x24: this.h = this.inc8(this.h); return 4;
            case 0x25: this.h = this.dec8(this.h); return 4;
            case 0x26: this.h = this.fetch8(); return 8;
            case 0x27: this.daa(); return 4;
            case 0x28: return this.jr((this.f & FZ) !== 0);
            case 0x29: this.addHL((this.h << 8) | this.l); return 8;
            case 0x2A: { // LD A, (HL+)
                const hl = (this.h << 8) | this.l;
                this.a = mmu.readByte(hl);
                const n = (hl + 1) & 0xFFFF; this.h = n >> 8; this.l = n & 0xFF;
                return 8;
            }
            case 0x2B: { const v = (((this.h << 8) | this.l) - 1) & 0xFFFF; this.h = v >> 8; this.l = v & 0xFF; return 8; }
            case 0x2C: this.l = this.inc8(this.l); return 4;
            case 0x2D: this.l = this.dec8(this.l); return 4;
            case 0x2E: this.l = this.fetch8(); return 8;
            case 0x2F: this.a ^= 0xFF; this.f |= FN | FH; return 4; // CPL

            case 0x30: return this.jr((this.f & FC) === 0);
            case 0x31: this.sp = this.fetch16(); return 12;
            case 0x32: { // LD (HL-), A
                const hl = (this.h << 8) | this.l;
                mmu.writeByte(hl, this.a);
                const n = (hl - 1) & 0xFFFF; this.h = n >> 8; this.l = n & 0xFF;
                return 8;
            }
            case 0x33: this.sp = (this.sp + 1) & 0xFFFF; return 8;
            case 0x34: { const hl = (this.h << 8) | this.l; mmu.writeByte(hl, this.inc8(mmu.readByte(hl))); return 12; }
            case 0x35: { const hl = (this.h << 8) | this.l; mmu.writeByte(hl, this.dec8(mmu.readByte(hl))); return 12; }
            case 0x36: mmu.writeByte((this.h << 8) | this.l, this.fetch8()); return 12;
            case 0x37: this.f = (this.f & FZ) | FC; return 4; // SCF
            case 0x38: return this.jr((this.f & FC) !== 0);
            case 0x39: this.addHL(this.sp); return 8;
            case 0x3A: { // LD A, (HL-)
                const hl = (this.h << 8) | this.l;
                this.a = mmu.readByte(hl);
                const n = (hl - 1) & 0xFFFF; this.h = n >> 8; this.l = n & 0xFF;
                return 8;
            }
            case 0x3B: this.sp = (this.sp - 1) & 0xFFFF; return 8;
            case 0x3C: this.a = this.inc8(this.a); return 4;
            case 0x3D: this.a = this.dec8(this.a); return 4;
            case 0x3E: this.a = this.fetch8(); return 8;
            case 0x3F: this.f = (this.f & FZ) | ((this.f & FC) ^ FC); return 4; // CCF

            case 0x76: return this.halt();

            // ---- LD r, r' (0x40-0x7F, 0x76 = HALT) ----
            case 0x40: this.b = this.b; return 4;
            case 0x41: this.b = this.c; return 4;
            case 0x42: this.b = this.d; return 4;
            case 0x43: this.b = this.e; return 4;
            case 0x44: this.b = this.h; return 4;
            case 0x45: this.b = this.l; return 4;
            case 0x46: this.b = mmu.readByte((this.h << 8) | this.l); return 8;
            case 0x47: this.b = this.a; return 4;
            case 0x48: this.c = this.b; return 4;
            case 0x49: this.c = this.c; return 4;
            case 0x4A: this.c = this.d; return 4;
            case 0x4B: this.c = this.e; return 4;
            case 0x4C: this.c = this.h; return 4;
            case 0x4D: this.c = this.l; return 4;
            case 0x4E: this.c = mmu.readByte((this.h << 8) | this.l); return 8;
            case 0x4F: this.c = this.a; return 4;
            case 0x50: this.d = this.b; return 4;
            case 0x51: this.d = this.c; return 4;
            case 0x52: this.d = this.d; return 4;
            case 0x53: this.d = this.e; return 4;
            case 0x54: this.d = this.h; return 4;
            case 0x55: this.d = this.l; return 4;
            case 0x56: this.d = mmu.readByte((this.h << 8) | this.l); return 8;
            case 0x57: this.d = this.a; return 4;
            case 0x58: this.e = this.b; return 4;
            case 0x59: this.e = this.c; return 4;
            case 0x5A: this.e = this.d; return 4;
            case 0x5B: this.e = this.e; return 4;
            case 0x5C: this.e = this.h; return 4;
            case 0x5D: this.e = this.l; return 4;
            case 0x5E: this.e = mmu.readByte((this.h << 8) | this.l); return 8;
            case 0x5F: this.e = this.a; return 4;
            case 0x60: this.h = this.b; return 4;
            case 0x61: this.h = this.c; return 4;
            case 0x62: this.h = this.d; return 4;
            case 0x63: this.h = this.e; return 4;
            case 0x64: this.h = this.h; return 4;
            case 0x65: this.h = this.l; return 4;
            case 0x66: this.h = mmu.readByte((this.h << 8) | this.l); return 8;
            case 0x67: this.h = this.a; return 4;
            case 0x68: this.l = this.b; return 4;
            case 0x69: this.l = this.c; return 4;
            case 0x6A: this.l = this.d; return 4;
            case 0x6B: this.l = this.e; return 4;
            case 0x6C: this.l = this.h; return 4;
            case 0x6D: this.l = this.l; return 4;
            case 0x6E: this.l = mmu.readByte((this.h << 8) | this.l); return 8;
            case 0x6F: this.l = this.a; return 4;
            case 0x70: mmu.writeByte((this.h << 8) | this.l, this.b); return 8;
            case 0x71: mmu.writeByte((this.h << 8) | this.l, this.c); return 8;
            case 0x72: mmu.writeByte((this.h << 8) | this.l, this.d); return 8;
            case 0x73: mmu.writeByte((this.h << 8) | this.l, this.e); return 8;
            case 0x74: mmu.writeByte((this.h << 8) | this.l, this.h); return 8;
            case 0x75: mmu.writeByte((this.h << 8) | this.l, this.l); return 8;
            case 0x77: mmu.writeByte((this.h << 8) | this.l, this.a); return 8;
            case 0x78: this.a = this.b; return 4;
            case 0x79: this.a = this.c; return 4;
            case 0x7A: this.a = this.d; return 4;
            case 0x7B: this.a = this.e; return 4;
            case 0x7C: this.a = this.h; return 4;
            case 0x7D: this.a = this.l; return 4;
            case 0x7E: this.a = mmu.readByte((this.h << 8) | this.l); return 8;
            case 0x7F: this.a = this.a; return 4;
            // ADD A, r
            case 0x80: this.add8(this.b); return 4;
            case 0x81: this.add8(this.c); return 4;
            case 0x82: this.add8(this.d); return 4;
            case 0x83: this.add8(this.e); return 4;
            case 0x84: this.add8(this.h); return 4;
            case 0x85: this.add8(this.l); return 4;
            case 0x86: this.add8(mmu.readByte((this.h << 8) | this.l)); return 8;
            case 0x87: this.add8(this.a); return 4;
            // ADC A, r
            case 0x88: this.adc8(this.b); return 4;
            case 0x89: this.adc8(this.c); return 4;
            case 0x8A: this.adc8(this.d); return 4;
            case 0x8B: this.adc8(this.e); return 4;
            case 0x8C: this.adc8(this.h); return 4;
            case 0x8D: this.adc8(this.l); return 4;
            case 0x8E: this.adc8(mmu.readByte((this.h << 8) | this.l)); return 8;
            case 0x8F: this.adc8(this.a); return 4;
            // SUB, r
            case 0x90: this.sub8(this.b); return 4;
            case 0x91: this.sub8(this.c); return 4;
            case 0x92: this.sub8(this.d); return 4;
            case 0x93: this.sub8(this.e); return 4;
            case 0x94: this.sub8(this.h); return 4;
            case 0x95: this.sub8(this.l); return 4;
            case 0x96: this.sub8(mmu.readByte((this.h << 8) | this.l)); return 8;
            case 0x97: this.sub8(this.a); return 4;
            // SBC A, r
            case 0x98: this.sbc8(this.b); return 4;
            case 0x99: this.sbc8(this.c); return 4;
            case 0x9A: this.sbc8(this.d); return 4;
            case 0x9B: this.sbc8(this.e); return 4;
            case 0x9C: this.sbc8(this.h); return 4;
            case 0x9D: this.sbc8(this.l); return 4;
            case 0x9E: this.sbc8(mmu.readByte((this.h << 8) | this.l)); return 8;
            case 0x9F: this.sbc8(this.a); return 4;
            // AND, r
            case 0xA0: this.and8(this.b); return 4;
            case 0xA1: this.and8(this.c); return 4;
            case 0xA2: this.and8(this.d); return 4;
            case 0xA3: this.and8(this.e); return 4;
            case 0xA4: this.and8(this.h); return 4;
            case 0xA5: this.and8(this.l); return 4;
            case 0xA6: this.and8(mmu.readByte((this.h << 8) | this.l)); return 8;
            case 0xA7: this.and8(this.a); return 4;
            // XOR, r
            case 0xA8: this.xor8(this.b); return 4;
            case 0xA9: this.xor8(this.c); return 4;
            case 0xAA: this.xor8(this.d); return 4;
            case 0xAB: this.xor8(this.e); return 4;
            case 0xAC: this.xor8(this.h); return 4;
            case 0xAD: this.xor8(this.l); return 4;
            case 0xAE: this.xor8(mmu.readByte((this.h << 8) | this.l)); return 8;
            case 0xAF: this.xor8(this.a); return 4;
            // OR, r
            case 0xB0: this.or8(this.b); return 4;
            case 0xB1: this.or8(this.c); return 4;
            case 0xB2: this.or8(this.d); return 4;
            case 0xB3: this.or8(this.e); return 4;
            case 0xB4: this.or8(this.h); return 4;
            case 0xB5: this.or8(this.l); return 4;
            case 0xB6: this.or8(mmu.readByte((this.h << 8) | this.l)); return 8;
            case 0xB7: this.or8(this.a); return 4;
            // CP, r
            case 0xB8: this.cp8(this.b); return 4;
            case 0xB9: this.cp8(this.c); return 4;
            case 0xBA: this.cp8(this.d); return 4;
            case 0xBB: this.cp8(this.e); return 4;
            case 0xBC: this.cp8(this.h); return 4;
            case 0xBD: this.cp8(this.l); return 4;
            case 0xBE: this.cp8(mmu.readByte((this.h << 8) | this.l)); return 8;
            case 0xBF: this.cp8(this.a); return 4;

            // ---- 0xC0 - 0xFF ----
            case 0xC0: return this.ret((this.f & FZ) === 0);
            case 0xC1: { const v = this.pop16(); this.b = v >> 8; this.c = v & 0xFF; return 12; }
            case 0xC2: return this.jp((this.f & FZ) === 0);
            case 0xC3: this.pc = this.fetch16(); return 16;
            case 0xC4: return this.call((this.f & FZ) === 0);
            case 0xC5: this.push16((this.b << 8) | this.c); return 16;
            case 0xC6: this.add8(this.fetch8()); return 8;
            case 0xC7: return this.rst(0x00);
            case 0xC8: return this.ret((this.f & FZ) !== 0);
            case 0xC9: this.pc = this.pop16(); return 16;
            case 0xCA: return this.jp((this.f & FZ) !== 0);
            case 0xCB: return this.executeCB();
            case 0xCC: return this.call((this.f & FZ) !== 0);
            case 0xCD: return this.call(true);
            case 0xCE: this.adc8(this.fetch8()); return 8;
            case 0xCF: return this.rst(0x08);

            case 0xD0: return this.ret((this.f & FC) === 0);
            case 0xD1: { const v = this.pop16(); this.d = v >> 8; this.e = v & 0xFF; return 12; }
            case 0xD2: return this.jp((this.f & FC) === 0);
            case 0xD4: return this.call((this.f & FC) === 0);
            case 0xD5: this.push16((this.d << 8) | this.e); return 16;
            case 0xD6: this.sub8(this.fetch8()); return 8;
            case 0xD7: return this.rst(0x10);
            case 0xD8: return this.ret((this.f & FC) !== 0);
            case 0xD9: this.pc = this.pop16(); this.ime = true; return 16; // RETI (no EI delay)
            case 0xDA: return this.jp((this.f & FC) !== 0);
            case 0xDC: return this.call((this.f & FC) !== 0);
            case 0xDE: this.sbc8(this.fetch8()); return 8;
            case 0xDF: return this.rst(0x18);

            case 0xE0: mmu.writeByte(0xFF00 | this.fetch8(), this.a); return 12;
            case 0xE1: { const v = this.pop16(); this.h = v >> 8; this.l = v & 0xFF; return 12; }
            case 0xE2: mmu.writeByte(0xFF00 | this.c, this.a); return 8;
            case 0xE5: this.push16((this.h << 8) | this.l); return 16;
            case 0xE6: this.and8(this.fetch8()); return 8;
            case 0xE7: return this.rst(0x20);
            case 0xE8: this.sp = this.addSPe8(); return 16;
            case 0xE9: this.pc = (this.h << 8) | this.l; return 4;
            case 0xEA: mmu.writeByte(this.fetch16(), this.a); return 16;
            case 0xEE: this.xor8(this.fetch8()); return 8;
            case 0xEF: return this.rst(0x28);

            case 0xF0: this.a = mmu.readByte(0xFF00 | this.fetch8()); return 12;
            case 0xF1: { const v = this.pop16(); this.a = v >> 8; this.f = v & 0xF0; return 12; }
            case 0xF2: this.a = mmu.readByte(0xFF00 | this.c); return 8;
            case 0xF3: this.ime = false; this.special &= ~S_EI; return 4; // DI
            case 0xF5: this.push16((this.a << 8) | this.f); return 16;
            case 0xF6: this.or8(this.fetch8()); return 8;
            case 0xF7: return this.rst(0x30);
            case 0xF8: { const v = this.addSPe8(); this.h = v >> 8; this.l = v & 0xFF; return 12; }
            case 0xF9: this.sp = (this.h << 8) | this.l; return 8;
            case 0xFA: this.a = mmu.readByte(this.fetch16()); return 16;
            case 0xFB: if (!this.ime) this.special |= S_EI; return 4; // EI (delayed)
            case 0xFE: this.cp8(this.fetch8()); return 8;
            case 0xFF: return this.rst(0x38);

            default:
                // Illegal opcodes (D3 DB DD E3 E4 EB EC ED F4 FC FD) hang real
                // hardware: lock the CPU (step() just burns 4 cycles) until reset().
                this.special |= S_LOCKED;
                return 4;
        }
    }

    // ---- CB prefix ----
    executeCB() {
        const op = this.fetch8();
        const r = op & 7;
        const mmu = this.mmu;
        const hl = (this.h << 8) | this.l;

        let v;
        switch (r) {
            case 0: v = this.b; break;
            case 1: v = this.c; break;
            case 2: v = this.d; break;
            case 3: v = this.e; break;
            case 4: v = this.h; break;
            case 5: v = this.l; break;
            case 6: v = mmu.readByte(hl); break;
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
                return r === 6 ? 12 : 8;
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
            case 6: mmu.writeByte(hl, res); return 16;
            default: this.a = res; break;
        }
        return 8;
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
            locked: this.locked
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
        this.ime = !!data.ime;
        this.halted = !!data.halted;
        this.eiPending = !!data.eiPending;
        this.haltBug = !!data.haltBug;
        this.locked = !!data.locked;
    }
}
