// DEBUGGER: SM83 disassembler, breakpoints / watchpoints, execution control, trace log and the
// debugger panel (CPU / Memory / Video / Breakpoints / Trace).
//
// The first half (disassembler, side-effect-free memory access, condition compiler, Debugger
// class, pixel renderers) has no DOM dependency and is unit tested in tests/debugger.test.mjs.
// DebuggerUI at the end builds the panel with document.createElement inside #dbg-root.
// This module imports nothing, so it can sit anywhere before js/main.js in a bundle.

const hex = (v, d = 2) => (v >>> 0).toString(16).toUpperCase().padStart(d, '0');

// ---------------------------------------------------------------------------
// Disassembler
// ---------------------------------------------------------------------------

const R8 = ['B', 'C', 'D', 'E', 'H', 'L', '(HL)', 'A'];
const ALU = ['ADD A,', 'ADC A,', 'SUB ', 'SBC A,', 'AND ', 'XOR ', 'OR ', 'CP '];
const ROT = ['RLC', 'RRC', 'RL', 'RR', 'SLA', 'SRA', 'SWAP', 'SRL'];

// Operand tokens: d8 / d16 immediates, a16 absolute address, a8 = FF00+n, r8 relative jump,
// e8 signed offset (ADD SP / LD HL,SP+e8). '--' = illegal opcode.
const TOP = [
    'NOP', 'LD BC,d16', 'LD (BC),A', 'INC BC', 'INC B', 'DEC B', 'LD B,d8', 'RLCA', 'LD (a16),SP', 'ADD HL,BC', 'LD A,(BC)', 'DEC BC', 'INC C', 'DEC C', 'LD C,d8', 'RRCA',
    'STOP', 'LD DE,d16', 'LD (DE),A', 'INC DE', 'INC D', 'DEC D', 'LD D,d8', 'RLA', 'JR r8', 'ADD HL,DE', 'LD A,(DE)', 'DEC DE', 'INC E', 'DEC E', 'LD E,d8', 'RRA',
    'JR NZ,r8', 'LD HL,d16', 'LD (HL+),A', 'INC HL', 'INC H', 'DEC H', 'LD H,d8', 'DAA', 'JR Z,r8', 'ADD HL,HL', 'LD A,(HL+)', 'DEC HL', 'INC L', 'DEC L', 'LD L,d8', 'CPL',
    'JR NC,r8', 'LD SP,d16', 'LD (HL-),A', 'INC SP', 'INC (HL)', 'DEC (HL)', 'LD (HL),d8', 'SCF', 'JR C,r8', 'ADD HL,SP', 'LD A,(HL-)', 'DEC SP', 'INC A', 'DEC A', 'LD A,d8', 'CCF',
];
const BOTTOM = [
    'RET NZ', 'POP BC', 'JP NZ,a16', 'JP a16', 'CALL NZ,a16', 'PUSH BC', 'ADD A,d8', 'RST $00', 'RET Z', 'RET', 'JP Z,a16', 'PREFIX CB', 'CALL Z,a16', 'CALL a16', 'ADC A,d8', 'RST $08',
    'RET NC', 'POP DE', 'JP NC,a16', '--', 'CALL NC,a16', 'PUSH DE', 'SUB d8', 'RST $10', 'RET C', 'RETI', 'JP C,a16', '--', 'CALL C,a16', '--', 'SBC A,d8', 'RST $18',
    'LDH (a8),A', 'POP HL', 'LD (C),A', '--', '--', 'PUSH HL', 'AND d8', 'RST $20', 'ADD SP,e8', 'JP HL', 'LD (a16),A', '--', '--', '--', 'XOR d8', 'RST $28',
    'LDH A,(a8)', 'POP AF', 'LD A,(C)', 'DI', '--', 'PUSH AF', 'OR d8', 'RST $30', 'LD HL,SPe8', 'LD SP,HL', 'LD A,(a16)', 'EI', '--', '--', 'CP d8', 'RST $38',
];

const OP_TEXT = new Array(256);
const OP_LEN = new Uint8Array(256);
for (let op = 0; op < 256; op++) {
    let t;
    if (op < 0x40) t = TOP[op];
    else if (op < 0x80) t = op === 0x76 ? 'HALT' : 'LD ' + R8[(op >> 3) & 7] + ',' + R8[op & 7];
    else if (op < 0xC0) t = ALU[(op >> 3) & 7] + R8[op & 7];
    else t = BOTTOM[op - 0xC0];
    OP_TEXT[op] = t;
    let len = 1;
    if (t === 'STOP' || t === 'PREFIX CB') len = 2;
    else if (t.includes('d16') || t.includes('a16')) len = 3;
    else if (/d8|r8|a8|e8/.test(t)) len = 2;
    OP_LEN[op] = len;
}
const CB_TEXT = new Array(256);
for (let cb = 0; cb < 256; cb++) {
    const r = R8[cb & 7];
    const n = (cb >> 3) & 7;
    CB_TEXT[cb] = cb < 0x40 ? ROT[n] + ' ' + r : ['', 'BIT', 'RES', 'SET'][cb >> 6] + ' ' + n + ',' + r;
}
const ILLEGAL = new Set([0xD3, 0xDB, 0xDD, 0xE3, 0xE4, 0xEB, 0xEC, 0xED, 0xF4, 0xFC, 0xFD]);

/** Length in bytes of the instruction starting with `op` (CB prefix: pass the prefix, result 2). */
export function instrLength(op) { return OP_LEN[op & 0xFF]; }

/**
 * Disassembles the instruction at `addr`. `read(addr)` returns a byte (use peek(), not readByte()).
 * Returns { addr, len, bytes, text, kind, cond, target }:
 *   kind: '' | 'jr' | 'jp' | 'jphl' | 'call' | 'rst' | 'ret' | 'reti' | 'illegal'
 *   cond: true for conditional jumps / calls / returns
 *   target: jump / call / rst destination, or -1
 */
export function disassemble(read, addr) {
    addr &= 0xFFFF;
    const op = read(addr) & 0xFF;
    if (op === 0xCB) {
        const cb = read((addr + 1) & 0xFFFF) & 0xFF;
        return { addr, len: 2, bytes: [op, cb], text: CB_TEXT[cb], kind: '', cond: false, target: -1 };
    }
    const len = OP_LEN[op];
    const bytes = [op];
    for (let i = 1; i < len; i++) bytes.push(read((addr + i) & 0xFFFF) & 0xFF);
    if (ILLEGAL.has(op)) {
        return { addr, len: 1, bytes, text: 'DB $' + hex(op), kind: 'illegal', cond: false, target: -1 };
    }
    const b1 = bytes[1] | 0, w = b1 | ((bytes[2] | 0) << 8);
    let target = -1;
    const text = OP_TEXT[op].replace(/d16|a16|d8|r8|a8|e8/g, (tok) => {
        switch (tok) {
            case 'd16': case 'a16': if (tok === 'a16' && (op === 0xC3 || (op & 0xE7) === 0xC2 || (op & 0xE7) === 0xC4 || op === 0xCD)) target = w; return '$' + hex(w, 4);
            case 'd8': return '$' + hex(b1);
            case 'a8': return '$FF' + hex(b1);
            case 'e8': return (b1 & 0x80 ? '-' : '+') + (b1 & 0x80 ? 256 - b1 : b1);
            case 'r8': target = (addr + 2 + (b1 & 0x80 ? b1 - 256 : b1)) & 0xFFFF; return '$' + hex(target, 4);
        }
        return tok;
    });
    let kind = '', cond = false;
    if (op === 0x18 || (op < 0x40 && (op & 0xE7) === 0x20)) { kind = 'jr'; cond = op !== 0x18; }
    else if (op === 0xC3 || (op & 0xE7) === 0xC2) { kind = 'jp'; cond = op !== 0xC3; }
    else if (op === 0xE9) { kind = 'jphl'; }
    else if (op === 0xCD || (op & 0xE7) === 0xC4) { kind = 'call'; cond = op !== 0xCD; }
    else if ((op & 0xC7) === 0xC7) { kind = 'rst'; target = op & 0x38; }
    else if (op === 0xC9) kind = 'ret';
    else if (op === 0xD9) kind = 'reti';
    else if ((op & 0xE7) === 0xC0) { kind = 'ret'; cond = true; }
    return { addr, len, bytes, text, kind, cond, target };
}

// ---------------------------------------------------------------------------
// Side-effect-free memory access (reads the underlying arrays, never mmu.readByte)
// ---------------------------------------------------------------------------

function peekSram(mmu, a) {
    const eram = mmu.eram;
    if (mmu.mapper) { const v = eram[a - 0xA000]; return v === undefined ? 0xFF : v; }
    if (mmu.rtcReg >= 0) return mmu.rtcLatched[mmu.rtcReg];
    const v = eram[mmu.ramOffset + (a & mmu.ramAddrMask)];
    return v === undefined ? 0xFF : (v | mmu.ramOr);
}

function peekIO(mmu, a) {
    if (a === 0xFF0F) return mmu.io[0x0F] | 0xE0;
    const h = mmu.ioHandler, p = mmu.ppu;
    if (a <= 0xFF07 && h) return h.readByte(a);
    if (a === 0xFF4D && h) return h.readByte(a);
    if (a >= 0xFF40 && a <= 0xFF4B && p) return p.readByte(a);
    if (a === 0xFF4F) return mmu.vbk | 0xFE;
    if (a === 0xFF70) return mmu.svbk | 0xF8;
    return mmu.io[a & 0x7F];
}

/** Reads one byte as the CPU would see it, without any side effect and ignoring PPU/DMA blocking. */
export function peek(mmu, addr) {
    const a = addr & 0xFFFF;
    if (a < 0x4000) { const v = mmu.rom[mmu.romBank0Offset + a]; return v === undefined ? 0xFF : v; }
    if (a < 0x8000) { const v = mmu.rom[mmu.romBankOffset + a]; return v === undefined ? 0xFF : v; }
    if (a < 0xA000) return mmu.vram[mmu.vramOffset + a];
    if (a < 0xC000) return peekSram(mmu, a);
    if (a < 0xD000) return mmu.wram[a - 0xC000];
    if (a < 0xE000) return mmu.wram[mmu.wramOffset + a];
    if (a < 0xFE00) return peek(mmu, a - 0x2000);
    if (a < 0xFEA0) return mmu.oam[a - 0xFE00];
    if (a < 0xFF00) return 0;
    if (a < 0xFF80) return peekIO(mmu, a);
    if (a < 0xFFFF) return mmu.hram[a - 0xFF80];
    return mmu.ie;
}

/**
 * Writes straight into the backing array (no MBC / PPU side effects). ROM is patched in place.
 * I/O registers go through mmu.writeByte() on purpose (a debugger edit of LCDC should act like a write).
 */
export function poke(mmu, addr, v) {
    const a = addr & 0xFFFF;
    v &= 0xFF;
    if (a < 0x4000) { if (mmu.romBank0Offset + a < mmu.rom.length) mmu.rom[mmu.romBank0Offset + a] = v; return; }
    if (a < 0x8000) { if (mmu.romBankOffset + a < mmu.rom.length) mmu.rom[mmu.romBankOffset + a] = v; return; }
    if (a < 0xA000) { mmu.vram[mmu.vramOffset + a] = v; return; }
    if (a < 0xC000) {
        const idx = mmu.mapper ? a - 0xA000 : mmu.ramOffset + (a & mmu.ramAddrMask);
        if (mmu.rtcReg < 0 || mmu.mapper) { if (idx < mmu.eram.length) { mmu.eram[idx] = v; mmu.ramDirty = true; } }
        return;
    }
    if (a < 0xD000) { mmu.wram[a - 0xC000] = v; return; }
    if (a < 0xE000) { mmu.wram[mmu.wramOffset + a] = v; return; }
    if (a < 0xFE00) { poke(mmu, a - 0x2000, v); return; }
    if (a < 0xFEA0) { mmu.oam[a - 0xFE00] = v; return; }
    if (a < 0xFF00) return;
    if (a < 0xFF80) { mmu.writeByte(a, v); return; }
    if (a < 0xFFFF) { mmu.hram[a - 0xFF80] = v; return; }
    mmu.ie = v;
}

export const REGIONS = [
    { id: 'rom0', label: 'ROM0', start: 0x0000, end: 0x3FFF },
    { id: 'romx', label: 'ROMx', start: 0x4000, end: 0x7FFF },
    { id: 'vram', label: 'VRAM', start: 0x8000, end: 0x9FFF },
    { id: 'sram', label: 'SRAM', start: 0xA000, end: 0xBFFF },
    { id: 'wram', label: 'WRAM', start: 0xC000, end: 0xDFFF },
    { id: 'oam', label: 'OAM', start: 0xFE00, end: 0xFE9F },
    { id: 'io', label: 'I/O', start: 0xFF00, end: 0xFF7F },
    { id: 'hram', label: 'HRAM', start: 0xFF80, end: 0xFFFF },
];

/** Effective ROM bank mapped at `addr` (0x0000-0x7FFF), or -1 elsewhere. */
export function romBankAt(mmu, addr) {
    if (addr < 0x4000) return mmu.romBank0Offset >> 14;
    if (addr < 0x8000) return (mmu.romBankOffset + 0x4000) >> 14;
    return -1;
}

// ---------------------------------------------------------------------------
// Conditions: "A==0x12", "HL>=0xC000", "zf && [HL]==0", "LY!=144", "SP<$DF00"
// ---------------------------------------------------------------------------

const REG8 = { a: 'a', f: 'f', b: 'b', c: 'c', d: 'd', e: 'e', h: 'h', l: 'l' };
const FLAGS = { zf: 0x80, nf: 0x40, hf: 0x20, cf: 0x10 };

function operandGetter(tok, ctx) {
    tok = tok.trim();
    if (tok === '') throw new Error('missing operand');
    if (/^(0x[0-9a-f]+|\$[0-9a-f]+)$/i.test(tok)) { const n = parseInt(tok.replace('$', '0x'), 16); return () => n; }
    if (/^\d+$/.test(tok)) { const n = parseInt(tok, 10); return () => n; }
    if (tok[0] === '[' && tok[tok.length - 1] === ']') {
        const inner = operandGetter(tok.slice(1, -1), ctx);
        return () => peek(ctx.mmu, inner());
    }
    const t = tok.toLowerCase();
    const cpu = ctx.cpu;
    if (REG8[t]) return () => cpu[REG8[t]];
    switch (t) {
        case 'af': return () => (cpu.a << 8) | cpu.f;
        case 'bc': return () => (cpu.b << 8) | cpu.c;
        case 'de': return () => (cpu.d << 8) | cpu.e;
        case 'hl': return () => (cpu.h << 8) | cpu.l;
        case 'sp': return () => cpu.sp;
        case 'pc': return () => cpu.pc;
        case 'ime': return () => (cpu.ime ? 1 : 0);
        case 'ly': return () => ctx.ppu.ly;
        case 'lcdc': return () => ctx.ppu.lcdc;
        case 'ie': return () => ctx.mmu.ie;
        case 'if': return () => ctx.mmu.io[0x0F] & 0x1F;
        case 'bank': return () => ctx.mmu.romBank;
    }
    if (FLAGS[t]) { const m = FLAGS[t]; return () => ((cpu.f & m) ? 1 : 0); }
    throw new Error('unknown operand "' + tok + '"');
}

/**
 * Compiles a condition into a function returning a boolean. Clauses are joined with "&&";
 * a clause is `lhs op rhs` (op: == != < <= > >= &) or just `lhs` (non-zero). Operands:
 * registers A F B C D E H L AF BC DE HL SP PC, flags zf nf hf cf, ime, ly, lcdc, ie, if, bank,
 * numbers (0x12, $12, 12) and [memory] reads. Throws Error on a syntax problem.
 * ctx = { cpu, mmu, ppu }. An empty text returns null.
 */
export function compileCondition(text, ctx) {
    text = (text || '').trim();
    if (!text) return null;
    const clauses = text.split('&&').map((clause) => {
        const m = /^(.+?)\s*(==|!=|<=|>=|<|>|&)\s*(.+)$/.exec(clause.trim());
        if (!m) { const g = operandGetter(clause, ctx); return () => g() !== 0; }
        const l = operandGetter(m[1], ctx), r = operandGetter(m[3], ctx);
        switch (m[2]) {
            case '==': return () => l() === r();
            case '!=': return () => l() !== r();
            case '<': return () => l() < r();
            case '<=': return () => l() <= r();
            case '>': return () => l() > r();
            case '>=': return () => l() >= r();
            default: return () => (l() & r()) !== 0;
        }
    });
    return clauses.length === 1 ? clauses[0] : () => { for (const c of clauses) if (!c()) return false; return true; };
}

/** Parses a number typed into a panel field: hexadecimal, with or without a 0x / $ prefix. NaN if invalid. */
export function parseNumber(text) {
    const s = String(text == null ? '' : text).trim().replace(/^(0x|\$)/i, '');
    return /^[0-9a-f]{1,8}$/i.test(s) ? parseInt(s, 16) : NaN;
}

// ---------------------------------------------------------------------------
// Debugger (logic)
// ---------------------------------------------------------------------------

const TRACE_DEFAULT = 4096;
const MAX_STEP_CYCLES = 8 * 1048576;     // a synchronous step over / out / run-to gives up after this
const STORAGE_PREFIX = 'gbc_debugger_v1:';

export class Debugger {
    /** gb: { cpu, mmu, ppu, io } (a Gameboy or any object with those). */
    constructor(gb, storage) {
        this.gb = gb;
        this.cpu = gb.cpu;
        this.mmu = gb.mmu;
        this.ppu = gb.ppu;
        this.storage = storage !== undefined ? storage : (typeof localStorage !== 'undefined' ? localStorage : null);
        this.active = false;             // debugger open: the front end routes the frame loop through run()
        this.resume = true;              // the next instruction is exempt from PC breakpoints
        this.hit = null;                 // set by watchpoints / by exec() when it stops
        this.suspended = false;          // watchpoints ignore accesses made by the front end itself
        this.romId = '';

        this.breakpoints = [];           // { id, addr, bank (-1 = any), enabled, cond, hits, fn }
        this.watchpoints = [];           // { id, start, end, read, write, enabled, cond, hits, fn }
        this.nextId = 1;
        this.bpFlags = new Uint8Array(65536);   // 1 = an enabled PC breakpoint is at this address
        this.bpCount = 0;
        this.watchR = new Uint8Array(65536);
        this.watchW = new Uint8Array(65536);
        this.watchInstalled = false;
        this.watchSaved = null;
        this.curPc = 0;                  // pc of the instruction in progress (valid while watching)

        // Trace ring buffer
        this.traceOn = true;
        this.setTraceSize(TRACE_DEFAULT);
    }

    // ---- activation -----------------------------------------------------------

    setActive(on) {
        on = !!on;
        if (on === this.active) return;
        this.active = on;
        this.resume = true;
        this.syncWatch();
    }

    // ---- trace -----------------------------------------------------------------

    setTraceSize(n) {
        n = Math.max(16, Math.min(1 << 20, 1 << Math.ceil(Math.log2(n | 0 || TRACE_DEFAULT))));
        this.tSize = n;
        this.tMask = n - 1;
        this.tPc = new Uint16Array(n);
        this.tBank = new Uint16Array(n);
        this.tOp = new Uint32Array(n);
        this.tRegs = new Uint16Array(n * 5);   // AF BC DE HL SP
        this.tInt = new Uint8Array(n);         // 1 = interrupt dispatch
        this.tHead = 0;
        this.tCount = 0;
    }

    clearTrace() { this.tHead = 0; this.tCount = 0; }

    record(pc) {
        const cpu = this.cpu, mmu = this.mmu;
        const sp = cpu.special;
        const pending = mmu.ie & mmu.io[0x0F] & 0x1F;
        if ((sp & 8) || ((sp & 1) && pending === 0)) return;   // locked / halted idle: nothing executes
        const i = this.tHead;
        this.tHead = (i + 1) & this.tMask;
        if (this.tCount < this.tSize) this.tCount++;
        this.tPc[i] = pc;
        let b0, b1, b2, bank;
        if (pc < 0x3FFD) {
            const rom = mmu.rom, o = mmu.romBank0Offset + pc;
            b0 = rom[o]; b1 = rom[o + 1]; b2 = rom[o + 2]; bank = mmu.romBank0Offset >> 14;
        } else {
            b0 = peek(mmu, pc); b1 = peek(mmu, pc + 1); b2 = peek(mmu, pc + 2);
            bank = pc < 0x8000 ? (mmu.romBankOffset + 0x4000) >> 14 : 0xFFFF;
        }
        this.tBank[i] = bank;
        this.tOp[i] = (b0 | (b1 << 8) | (b2 << 16)) >>> 0;
        const r = i * 5;
        this.tRegs[r] = (cpu.a << 8) | cpu.f;
        this.tRegs[r + 1] = (cpu.b << 8) | cpu.c;
        this.tRegs[r + 2] = (cpu.d << 8) | cpu.e;
        this.tRegs[r + 3] = (cpu.h << 8) | cpu.l;
        this.tRegs[r + 4] = cpu.sp;
        this.tInt[i] = cpu.ime && pending !== 0 ? 1 : 0;
    }

    /** Last `n` executed instructions, oldest first: [{ pc, bank, text, bytes, regs, irq }]. */
    traceEntries(n = this.tCount) {
        n = Math.min(n, this.tCount);
        const out = [];
        for (let k = n; k >= 1; k--) {
            const i = (this.tHead - k) & this.tMask;
            const op = this.tOp[i];
            const bytes = [op & 0xFF, (op >> 8) & 0xFF, (op >> 16) & 0xFF];
            const d = disassemble((a) => bytes[(a - this.tPc[i]) & 0xFFFF] | 0, this.tPc[i]);
            const r = i * 5;
            out.push({
                pc: this.tPc[i], bank: this.tBank[i] === 0xFFFF ? -1 : this.tBank[i], text: d.text, len: d.len,
                bytes: d.bytes, irq: this.tInt[i] === 1,
                regs: { af: this.tRegs[r], bc: this.tRegs[r + 1], de: this.tRegs[r + 2], hl: this.tRegs[r + 3], sp: this.tRegs[r + 4] },
            });
        }
        return out;
    }

    traceText(n = this.tCount) {
        return this.traceEntries(n).map((e) => {
            const where = (e.bank >= 0 ? hex(e.bank) + ':' : '  ') + hex(e.pc, 4);
            const bytes = e.bytes.map((b) => hex(b)).join(' ').padEnd(8);
            const t = (e.irq ? '(IRQ) ' : '') + e.text;
            return `${where}  ${bytes} ${t.padEnd(18)} AF=${hex(e.regs.af, 4)} BC=${hex(e.regs.bc, 4)} DE=${hex(e.regs.de, 4)} HL=${hex(e.regs.hl, 4)} SP=${hex(e.regs.sp, 4)}`;
        }).join('\n');
    }

    // ---- breakpoints -------------------------------------------------------------

    ctx() { return { cpu: this.cpu, mmu: this.mmu, ppu: this.ppu }; }

    /** Adds a PC breakpoint. Throws on a bad condition. Returns the breakpoint. */
    addBreakpoint(addr, { bank = -1, cond = '', enabled = true } = {}) {
        const fn = compileCondition(cond, this.ctx());
        const bp = { id: this.nextId++, addr: addr & 0xFFFF, bank: bank == null ? -1 : bank, enabled, cond: cond || '', hits: 0, fn };
        this.breakpoints.push(bp);
        this.rebuild();
        return bp;
    }

    addWatchpoint(start, end = start, { read = false, write = true, cond = '', enabled = true } = {}) {
        start &= 0xFFFF; end &= 0xFFFF;
        if (end < start) [start, end] = [end, start];
        if (!read && !write) throw new Error('watchpoint needs read and/or write');
        const fn = compileCondition(cond, this.ctx());
        const wp = { id: this.nextId++, start, end, read: !!read, write: !!write, enabled, cond: cond || '', hits: 0, fn };
        this.watchpoints.push(wp);
        this.rebuild();
        return wp;
    }

    remove(id) {
        const n = this.breakpoints.length + this.watchpoints.length;
        this.breakpoints = this.breakpoints.filter((b) => b.id !== id);
        this.watchpoints = this.watchpoints.filter((w) => w.id !== id);
        if (n !== this.breakpoints.length + this.watchpoints.length) this.rebuild();
    }

    setEnabled(id, on) {
        for (const b of this.breakpoints) if (b.id === id) b.enabled = !!on;
        for (const w of this.watchpoints) if (w.id === id) w.enabled = !!on;
        this.rebuild();
    }

    clearAll() { this.breakpoints = []; this.watchpoints = []; this.rebuild(); }

    /** Toggles an "any bank" PC breakpoint at addr (adds it, or removes the existing ones). */
    toggleBreakpointAt(addr) {
        addr &= 0xFFFF;
        const here = this.breakpoints.filter((b) => b.addr === addr);
        if (here.length) { for (const b of here) this.remove(b.id); return false; }
        this.addBreakpoint(addr);
        return true;
    }

    hasBreakpointAt(addr) { return this.breakpoints.some((b) => b.addr === (addr & 0xFFFF)); }

    /** Recomputes the fast flag maps, installs / removes the memory wrappers and persists. */
    rebuild() {
        this.bpFlags.fill(0);
        this.bpCount = 0;
        for (const b of this.breakpoints) if (b.enabled) { this.bpFlags[b.addr] = 1; this.bpCount++; }
        this.watchR.fill(0);
        this.watchW.fill(0);
        for (const w of this.watchpoints) {
            if (!w.enabled) continue;
            for (let a = w.start; a <= w.end; a++) {
                if (w.read) this.watchR[a] = 1;
                if (w.write) this.watchW[a] = 1;
                // Work RAM and its echo are the same memory
                if (a >= 0xC000 && a < 0xDE00) { if (w.read) this.watchR[a + 0x2000] = 1; if (w.write) this.watchW[a + 0x2000] = 1; }
                else if (a >= 0xE000 && a < 0xFE00) { if (w.read) this.watchR[a - 0x2000] = 1; if (w.write) this.watchW[a - 0x2000] = 1; }
            }
        }
        this.syncWatch();
        this.save();
    }

    get watching() { return this.watchpoints.some((w) => w.enabled); }

    /** The wrappers exist only while the debugger is open and an enabled watchpoint exists. */
    syncWatch() {
        const want = this.active && this.watching;
        if (want === this.watchInstalled) return;
        const mmu = this.mmu;
        if (want) {
            this.watchSaved = {
                read: Object.prototype.hasOwnProperty.call(mmu, 'readByte') ? mmu.readByte : null,
                write: Object.prototype.hasOwnProperty.call(mmu, 'writeByte') ? mmu.writeByte : null,
            };
            const origR = mmu.readByte, origW = mmu.writeByte;
            const self = this, rf = this.watchR, wf = this.watchW;
            mmu.readByte = function (addr) {
                const v = origR.call(this, addr);
                if (rf[addr] === 1) self.onWatch(addr, v, false);
                return v;
            };
            mmu.writeByte = function (addr, val) {
                origW.call(this, addr, val);
                if (wf[addr] === 1) self.onWatch(addr, val, true);
            };
            this.watchInstalled = true;
        } else {
            const s = this.watchSaved;
            if (s.read) mmu.readByte = s.read; else delete mmu.readByte;
            if (s.write) mmu.writeByte = s.write; else delete mmu.writeByte;
            this.watchSaved = null;
            this.watchInstalled = false;
        }
    }

    onWatch(addr, value, isWrite) {
        if (this.hit !== null || this.suspended) return;
        // Work RAM and its echo are the same memory
        const alias = addr >= 0xE000 && addr < 0xFE00 ? addr - 0x2000 : (addr >= 0xC000 && addr < 0xDE00 ? addr + 0x2000 : addr);
        for (const w of this.watchpoints) {
            if (!w.enabled || ((addr < w.start || addr > w.end) && (alias < w.start || alias > w.end))) continue;
            if (isWrite ? !w.write : !w.read) continue;
            if (w.fn !== null) { try { if (!w.fn()) continue; } catch (e) { continue; } }
            w.hits++;
            this.hit = {
                kind: 'watch', id: w.id, addr, value: value & 0xFF, write: isWrite, pc: this.curPc,
                text: `Watch ${isWrite ? 'write' : 'read'} ${hex(addr, 4)} = ${hex(value)} (PC ${hex(this.curPc, 4)})`,
            };
            return;
        }
    }

    bpMatches(pc) {
        const bank = pc < 0x8000 ? romBankAt(this.mmu, pc) : -1;
        for (const b of this.breakpoints) {
            if (!b.enabled || b.addr !== pc) continue;
            if (b.bank >= 0 && b.bank !== bank) continue;
            if (b.fn !== null) { try { if (!b.fn()) continue; } catch (e) { continue; } }
            b.hits++;
            this.hit = { kind: 'break', id: b.id, pc, text: `Breakpoint ${bank >= 0 ? hex(bank) + ':' : ''}${hex(pc, 4)}` };
            return true;
        }
        return false;
    }

    // ---- persistence -----------------------------------------------------------

    static romId(rom) {
        if (!rom || rom.length < 0x150) return 'unknown';
        let title = '';
        for (let i = 0x134; i < 0x144; i++) { const c = rom[i]; if (c >= 32 && c < 127) title += String.fromCharCode(c); }
        return `${title.trim()}|${hex(rom[0x14E])}${hex(rom[0x14F])}|${rom.length}`;
    }

    serialize() {
        return JSON.stringify({
            v: 1,
            bp: this.breakpoints.map((b) => ({ a: b.addr, b: b.bank, e: b.enabled, c: b.cond })),
            wp: this.watchpoints.map((w) => ({ s: w.start, t: w.end, r: w.read, w: w.write, e: w.enabled, c: w.cond })),
        });
    }

    save() {
        if (!this.storage || !this.romId) return;
        const key = STORAGE_PREFIX + this.romId;
        try {
            if (this.breakpoints.length || this.watchpoints.length) this.storage.setItem(key, this.serialize());
            else this.storage.removeItem(key);
        } catch (e) { /* quota / private mode: breakpoints just do not persist */ }
    }

    /** Called after a ROM was loaded: switches to that ROM's persisted breakpoints. */
    onRomLoaded() {
        this.romId = Debugger.romId(this.mmu.rom);
        this.breakpoints = [];
        this.watchpoints = [];
        let data = null;
        try {
            const raw = this.storage && this.storage.getItem(STORAGE_PREFIX + this.romId);
            if (raw) data = JSON.parse(raw);
        } catch (e) { data = null; }
        const ctx = this.ctx();
        if (data && typeof data === 'object') {
            for (const b of Array.isArray(data.bp) ? data.bp : []) {
                if (!Number.isInteger(b.a)) continue;
                let fn = null;
                try { fn = compileCondition(b.c, ctx); } catch (e) { continue; }
                this.breakpoints.push({ id: this.nextId++, addr: b.a & 0xFFFF, bank: Number.isInteger(b.b) ? b.b : -1, enabled: b.e !== false, cond: typeof b.c === 'string' ? b.c : '', hits: 0, fn });
            }
            for (const w of Array.isArray(data.wp) ? data.wp : []) {
                if (!Number.isInteger(w.s) || !Number.isInteger(w.t) || (!w.r && !w.w)) continue;
                let fn = null;
                try { fn = compileCondition(w.c, ctx); } catch (e) { continue; }
                this.watchpoints.push({ id: this.nextId++, start: w.s & 0xFFFF, end: w.t & 0xFFFF, read: !!w.r, write: !!w.w, enabled: w.e !== false, cond: typeof w.c === 'string' ? w.c : '', hits: 0, fn });
            }
        }
        this.clearTrace();
        const id = this.romId;
        this.romId = '';          // rebuild() must not rewrite storage while loading
        this.rebuild();
        this.romId = id;
        this.resume = true;
    }

    // ---- execution -------------------------------------------------------------

    /**
     * Runs instructions until a breakpoint / watchpoint / stop condition or `maxCycles` T-cycles.
     * opts: { frameStop: stop when a frame completes, until: (pcBefore) => bool checked after each
     * instruction, pending: nothing }. Returns { cycles, frames, stopped, hit }.
     * `stopped` is true when a breakpoint / watchpoint / `until` ended the run (not just the cycle budget).
     * Frame-complete flags are cleared here (the caller counts them via `frames`).
     */
    exec(maxCycles, opts) {
        const cpu = this.cpu, ppu = this.ppu;
        const flags = this.bpFlags;
        const trace = this.traceOn;
        const watching = this.watchInstalled;
        const until = opts && opts.until ? opts.until : null;
        const frameStop = !!(opts && opts.frameStop);
        const anyBp = this.bpCount > 0;
        let first = this.resume;
        this.resume = false;
        this.hit = null;
        let cycles = 0, frames = 0, stopped = false;
        while (cycles < maxCycles) {
            const pc = cpu.pc;
            if (anyBp && flags[pc] === 1) {
                if (!first && this.bpMatches(pc)) { stopped = true; break; }
            }
            first = false;
            if (trace) this.record(pc);
            if (watching) this.curPc = pc;
            cycles += cpu.step();
            if (ppu.frameComplete) {
                ppu.frameComplete = false;
                frames++;
                if (frameStop) { stopped = true; this.hit = { kind: 'frame', text: 'Frame complete' }; break; }
            }
            if (this.hit !== null) { stopped = true; break; }
            if (until !== null && until(pc)) { stopped = true; break; }
        }
        if (stopped) this.resume = true;
        return { cycles, frames, stopped, hit: this.hit };
    }

    /** One slice of the continuous run (called by the front end's frame loop with its cycle budget). */
    run(budget) { return this.exec(budget, null); }

    peek(addr) { return peek(this.mmu, addr); }

    /** Disassembles one instruction (side-effect free). */
    disasmAt(addr) { return disassemble((a) => peek(this.mmu, a), addr); }

    /** Start address from which decoding lands exactly on `pc` after about `before` instructions. */
    disasmStart(pc, before) {
        pc &= 0xFFFF;
        let best = pc, bestCount = 0;
        for (let k = 1; k <= before * 3; k++) {
            let a = (pc - k) & 0xFFFF, count = 0;
            if (a > pc) break;
            while (a < pc) { a += OP_LEN[peek(this.mmu, a)]; count++; }
            if (a === pc && count <= before && count >= bestCount) { best = pc - k; bestCount = count; }
        }
        return best;
    }

    /** Lines of a disassembly window around `pc`: [{ addr, bank, len, bytes, text, kind, target }]. */
    disasmWindow(pc, before = 6, after = 12) {
        const lines = [];
        let a = this.disasmStart(pc, before);
        for (let n = 0; n < before + after + 1 && lines.length < 64; n++) {
            const d = this.disasmAt(a);
            d.bank = a < 0x8000 ? romBankAt(this.mmu, a) : -1;
            lines.push(d);
            a = (a + d.len) & 0xFFFF;
        }
        return lines;
    }

    /**
     * Synchronous execution control. kind: 'into' | 'over' | 'out' | 'frame' | 'line' | 'to' (arg = address).
     * Returns { stopped, reason, text, cycles }.
     */
    control(kind, arg) {
        const cpu = this.cpu, mmu = this.mmu, ppu = this.ppu;
        this.resume = true;
        let r, until = null, max = MAX_STEP_CYCLES, frameStop = false;
        switch (kind) {
            case 'into':
                r = this.exec(1, null);
                return { stopped: true, reason: this.hit ? this.hit.kind : 'step', text: this.hit ? this.hit.text : 'Step', cycles: r.cycles };
            case 'over': {
                const op = peek(mmu, cpu.pc);
                if (op === 0xCD || (op & 0xE7) === 0xC4 || (op & 0xC7) === 0xC7) {
                    const ret = (cpu.pc + OP_LEN[op]) & 0xFFFF, sp = cpu.sp;
                    until = () => cpu.pc === ret && cpu.sp >= sp;
                } else {
                    r = this.exec(1, null);
                    return { stopped: true, reason: this.hit ? this.hit.kind : 'step', text: this.hit ? this.hit.text : 'Step over', cycles: r.cycles };
                }
                break;
            }
            case 'out': {
                const entry = cpu.sp;
                let prev = cpu.sp;
                until = (pcBefore) => {
                    const sp = cpu.sp, op = peek(mmu, pcBefore);
                    const wasRet = op === 0xC9 || op === 0xD9 || (op & 0xE7) === 0xC0;
                    const popped = ((sp - prev) & 0xFFFF) === 2;
                    prev = sp;
                    return wasRet && popped && sp > entry;
                };
                break;
            }
            case 'frame': frameStop = true; max = 140000; break;
            case 'line': {
                const ly = ppu.ly;
                until = () => ppu.ly !== ly;
                max = 70224 * 2;
                break;
            }
            case 'to': {
                const target = arg & 0xFFFF;
                until = () => cpu.pc === target;
                break;
            }
            default: throw new Error('unknown control ' + kind);
        }
        r = this.exec(max, { until, frameStop });
        const label = { over: 'Step over', out: 'Step out', frame: 'Frame', line: 'Scanline', to: 'Run to cursor' }[kind];
        if (r.hit && (r.hit.kind === 'break' || r.hit.kind === 'watch')) return { stopped: true, reason: r.hit.kind, text: r.hit.text, cycles: r.cycles };
        if (!r.stopped) {
            if (kind === 'frame') return { stopped: true, reason: 'frame', text: 'Frame (LCD off, gave up after one frame time)', cycles: r.cycles };
            return { stopped: true, reason: 'timeout', text: `${label}: gave up after ${r.cycles} cycles`, cycles: r.cycles };
        }
        return { stopped: true, reason: kind, text: label, cycles: r.cycles };
    }

    // ---- registers --------------------------------------------------------------

    /** Sets a register ('a','f','af','sp','pc','ime',...). Returns false for an unknown name. */
    setRegister(name, v) {
        const c = this.cpu;
        v = Number(v) | 0;
        switch (String(name).toLowerCase()) {
            case 'a': c.a = v & 0xFF; break;
            case 'f': c.f = v & 0xF0; break;
            case 'b': c.b = v & 0xFF; break;
            case 'c': c.c = v & 0xFF; break;
            case 'd': c.d = v & 0xFF; break;
            case 'e': c.e = v & 0xFF; break;
            case 'h': c.h = v & 0xFF; break;
            case 'l': c.l = v & 0xFF; break;
            case 'af': c.setAF(v & 0xFFFF); break;
            case 'bc': c.setBC(v & 0xFFFF); break;
            case 'de': c.setDE(v & 0xFFFF); break;
            case 'hl': c.setHL(v & 0xFFFF); break;
            case 'sp': c.sp = v & 0xFFFF; break;
            case 'pc': c.pc = v & 0xFFFF; break;
            case 'ime': c.ime = !!v; break;
            default: return false;
        }
        return true;
    }

    /** 16 words from SP: [{ addr, value, callerLooksLikeCall }]. */
    stackWords(n = 12) {
        const out = [];
        for (let i = 0; i < n; i++) {
            const addr = (this.cpu.sp + i * 2) & 0xFFFF;
            const value = peek(this.mmu, addr) | (peek(this.mmu, addr + 1) << 8);
            const b3 = peek(this.mmu, value - 3), b1 = peek(this.mmu, value - 1);
            const call = value >= 3 && (b3 === 0xCD || (b3 & 0xE7) === 0xC4 || (b1 & 0xC7) === 0xC7);
            out.push({ addr, value, call });
        }
        return out;
    }
}

// ---------------------------------------------------------------------------
// Pixel renderers for the Video views (pure; produce packed Uint32 pixels)
// ---------------------------------------------------------------------------

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
export function packRgb(r, g, b) {
    return LITTLE_ENDIAN ? (((255 << 24) | (b << 16) | (g << 8) | r) >>> 0) : (((r << 24) | (g << 16) | (b << 8) | 255) >>> 0);
}
const CHECK = packRgb(0x30, 0x30, 0x38);

/** Palette (4 packed colours) for a view: kind 'bg' | 'obj0' | 'obj1'; idx = CGB palette number. */
export function viewPalette(mmu, ppu, kind, idx = 0) {
    if (mmu.cgbMode) return (kind === 'bg' ? ppu.cgbBg32 : ppu.cgbObj32).subarray(idx * 4, idx * 4 + 4);
    if (kind === 'bg') return ppu.dmgBg32;
    return ppu.dmgObj32.subarray(kind === 'obj1' ? 4 : 0, kind === 'obj1' ? 8 : 4);
}

/** All 384 tiles of one VRAM bank as a 128x192 picture. */
export function renderTiles(mmu, bank, pal) {
    const out = new Uint32Array(128 * 192);
    const vram = mmu.vram;
    for (let t = 0; t < 384; t++) {
        const tx = (t & 15) * 8, ty = (t >> 4) * 8, base = bank * 0x2000 + t * 16;
        for (let r = 0; r < 8; r++) {
            const lo = vram[base + r * 2], hi = vram[base + r * 2 + 1];
            const o = (ty + r) * 128 + tx;
            for (let x = 0; x < 8; x++) out[o + x] = pal[((lo >> (7 - x)) & 1) | (((hi >> (7 - x)) & 1) << 1)];
        }
    }
    return out;
}

/**
 * A 32x32 tile map as a 256x256 picture with the palettes applied.
 * mapBase: 0x9800 or 0x9C00; unsignedTiles: LCDC bit 4 (tile data at 8000 instead of 8800 signed).
 */
export function renderMap(mmu, ppu, mapBase, unsignedTiles) {
    const out = new Uint32Array(256 * 256);
    const vram = mmu.vram, cgb = !!mmu.cgbMode;
    const dmg = ppu.dmgBg32;
    for (let ty = 0; ty < 32; ty++) {
        for (let tx = 0; tx < 32; tx++) {
            const m = mapBase - 0x8000 + ty * 32 + tx;
            const id = vram[m];
            const attr = cgb ? vram[m + 0x2000] : 0;
            const base = (cgb && (attr & 8) ? 0x2000 : 0) + (unsignedTiles ? id * 16 : 0x1000 + ((id << 24) >> 24) * 16);
            const pal = cgb ? ppu.cgbBg32 : dmg, po = cgb ? (attr & 7) * 4 : 0;
            for (let r = 0; r < 8; r++) {
                const row = cgb && (attr & 0x40) ? 7 - r : r;
                const lo = vram[base + row * 2], hi = vram[base + row * 2 + 1];
                const o = (ty * 8 + r) * 256 + tx * 8;
                for (let x = 0; x < 8; x++) {
                    const bit = cgb && (attr & 0x20) ? x : 7 - x;
                    out[o + x] = pal[po + (((lo >> bit) & 1) | (((hi >> bit) & 1) << 1))];
                }
            }
        }
    }
    return out;
}

/** Sprite sheet: 40 objects in a 10x4 grid of 8x16 cells (80x64 pixels); colour 0 is a dark checker. */
export function renderSprites(mmu, ppu) {
    const W = 80, out = new Uint32Array(W * 64);
    const oam = mmu.oam, vram = mmu.vram, cgb = !!mmu.cgbMode;
    const tall = (ppu.lcdc & 4) !== 0;
    for (let i = 0; i < 40; i++) {
        const tile = oam[i * 4 + 2], attr = oam[i * 4 + 3];
        const cx = (i % 10) * 8, cy = ((i / 10) | 0) * 16;
        const pal = cgb ? viewPalette(mmu, ppu, 'obj0', attr & 7) : viewPalette(mmu, ppu, (attr & 0x10) ? 'obj1' : 'obj0');
        const h = tall ? 16 : 8;
        for (let r = 0; r < h; r++) {
            const sr = attr & 0x40 ? h - 1 - r : r;
            const t = tall ? ((tile & 0xFE) | (sr >> 3)) : tile;
            const base = (cgb && (attr & 8) ? 0x2000 : 0) + t * 16 + (sr & 7) * 2;
            const lo = vram[base], hi = vram[base + 1];
            for (let x = 0; x < 8; x++) {
                const bit = attr & 0x20 ? x : 7 - x;
                const c = ((lo >> bit) & 1) | (((hi >> bit) & 1) << 1);
                out[(cy + r) * W + cx + x] = c === 0 ? CHECK : pal[c];
            }
        }
    }
    return out;
}

/** 40 decoded OAM entries for the sprite table. */
export function oamEntries(mmu) {
    const out = [];
    for (let i = 0; i < 40; i++) {
        const y = mmu.oam[i * 4], x = mmu.oam[i * 4 + 1], tile = mmu.oam[i * 4 + 2], attr = mmu.oam[i * 4 + 3];
        out.push({
            index: i, y: y - 16, x: x - 8, tile, attr,
            visible: y > 0 && y < 160 && x > 0 && x < 168,
            behind: (attr & 0x80) !== 0, yflip: (attr & 0x40) !== 0, xflip: (attr & 0x20) !== 0,
            pal: mmu.cgbMode ? (attr & 7) : ((attr >> 4) & 1), bank: mmu.cgbMode ? (attr >> 3) & 1 : 0,
        });
    }
    return out;
}

export function lcdcFlags(v) {
    return [
        (v & 0x80) ? 'LCD' : '', (v & 0x40) ? 'WIN9C00' : 'WIN9800', (v & 0x20) ? 'WIN' : '',
        (v & 0x10) ? 'TILES8000' : 'TILES8800', (v & 0x08) ? 'BG9C00' : 'BG9800', (v & 0x04) ? 'OBJ8x16' : 'OBJ8x8',
        (v & 0x02) ? 'OBJ' : '', (v & 0x01) ? 'BG' : '',
    ].filter(Boolean).join(' ');
}

export function statFlags(v) {
    const mode = v & 3;
    return `mode ${mode} ${(v & 4) ? 'LY=LYC ' : ''}${(v & 8) ? 'I-HBL ' : ''}${(v & 0x10) ? 'I-VBL ' : ''}${(v & 0x20) ? 'I-OAM ' : ''}${(v & 0x40) ? 'I-LYC' : ''}`.trim();
}

const IRQ_NAMES = ['VBL', 'LCD', 'TMR', 'SER', 'JOY'];
export function irqFlags(v) { return IRQ_NAMES.filter((n, i) => v & (1 << i)).join(' ') || '-'; }

// ---------------------------------------------------------------------------
// DebuggerUI: the panel (browser only)
// ---------------------------------------------------------------------------

function el(tag, props, ...kids) {
    const e = document.createElement(tag);
    if (props) {
        for (const k of Object.keys(props)) {
            const v = props[k];
            if (k === 'class') e.className = v;
            else if (k === 'text') e.textContent = v;
            else if (k === 'style') e.style.cssText = v;
            else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
            else e.setAttribute(k, v);
        }
    }
    for (const c of kids) if (c) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    return e;
}

const TABS = [['cpu', 'CPU'], ['mem', 'Memory'], ['video', 'Video'], ['brk', 'Breakpoints'], ['trace', 'Trace']];
const VIDEO_VIEWS = [['tiles', 'TILES'], ['bg', 'BG MAP'], ['win', 'WINDOW'], ['oam', 'SPRITES'], ['pal', 'PALETTES']];
const REFRESH_MS = 100;

export class DebuggerUI {
    /**
     * gb: the Gameboy (cpu, mmu, ppu, io, running, dbg, dbgControl / dbgContinue / dbgPause).
     * root: the mount element (#dbg-root).
     */
    constructor(gb, root) {
        this.gb = gb;
        this.dbg = gb.dbg;
        this.root = root;
        this.tab = 'cpu';
        this.videoView = 'tiles';
        this.memBase = 0xC000;
        this.memRegion = 'wram';
        this.cursor = -1;          // selected disassembly address
        this.disasmFrom = -1;      // -1 = follow PC
        this.memSel = -1;
        this.dirty = true;
        this.timer = null;
        this.canvases = {};
        this.build();
    }

    // ---- construction ---------------------------------------------------------

    build() {
        const root = this.root;
        this.status = el('div', { class: 'dbg-status', text: 'Debugger ready' });
        this.btnRun = this.button('CONT', 'Continue / pause (F9)', () => this.gb.dbgToggleRun());
        const bar = el('div', { class: 'dbg-bar' },
            this.btnRun,
            this.button('STEP', 'Step into (F11)', () => this.gb.dbgControl('into')),
            this.button('OVER', 'Step over CALL / RST (F10)', () => this.gb.dbgControl('over')),
            this.button('OUT', 'Step out of the function (Shift+F11)', () => this.gb.dbgControl('out')),
            this.button('FRAME', 'Run to the next frame', () => this.gb.dbgControl('frame')),
            this.button('LINE', 'Run to the next scanline', () => this.gb.dbgControl('line')),
            this.button('RUN TO', 'Run to the selected disassembly line', () => {
                if (this.cursor >= 0) this.gb.dbgControl('to', this.cursor);
                else this.setStatus('Select a disassembly line first');
            }));
        this.tabBar = el('div', { class: 'dbg-tabs', role: 'tablist' });
        this.tabButtons = {};
        this.panes = {};
        for (const [id, label] of TABS) {
            const b = el('button', { class: 'dbg-tab', role: 'tab', text: label, onclick: () => this.showTab(id) });
            this.tabButtons[id] = b;
            this.tabBar.appendChild(b);
            this.panes[id] = el('div', { class: 'dbg-pane', role: 'tabpanel' });
        }
        this.buildCpu(this.panes.cpu);
        this.buildMem(this.panes.mem);
        this.buildVideo(this.panes.video);
        this.buildBrk(this.panes.brk);
        this.buildTrace(this.panes.trace);
        root.appendChild(bar);
        root.appendChild(this.status);
        root.appendChild(this.tabBar);
        for (const [id] of TABS) root.appendChild(this.panes[id]);
        this.showTab('cpu');
    }

    button(text, title, fn) {
        return el('button', { class: 'sys-btn dbg-btn', text, title, onclick: fn });
    }

    input(size, onchange, extra) {
        const i = el('input', Object.assign({ class: 'dbg-in', type: 'text', size: String(size), spellcheck: 'false', autocomplete: 'off' }, extra || {}));
        if (onchange) i.addEventListener('change', () => onchange(i));
        return i;
    }

    buildCpu(p) {
        // Registers
        this.regInputs = {};
        const regs = el('div', { class: 'dbg-regs' });
        for (const name of ['AF', 'BC', 'DE', 'HL', 'SP', 'PC']) {
            const i = this.input(4, (inp) => {
                const v = parseNumber(inp.value);
                if (!isNaN(v)) { this.dbg.setRegister(name, v); this.gb.dbgChanged(); } else this.dirty = true;
                this.refresh(true);
            });
            this.regInputs[name] = i;
            regs.appendChild(el('label', { class: 'dbg-reg' }, name, i));
        }
        this.flagBoxes = {};
        const flags = el('div', { class: 'dbg-flags' });
        for (const [n, m] of [['Z', 0x80], ['N', 0x40], ['H', 0x20], ['C', 0x10]]) {
            const cb = el('input', { type: 'checkbox' });
            cb.addEventListener('change', () => { const c = this.gb.cpu; c.f = cb.checked ? (c.f | m) : (c.f & ~m); this.gb.dbgChanged(); this.refresh(true); });
            this.flagBoxes[n] = cb;
            flags.appendChild(el('label', { class: 'dbg-flag' }, cb, n));
        }
        this.imeBox = el('input', { type: 'checkbox' });
        this.imeBox.addEventListener('change', () => { this.gb.cpu.ime = this.imeBox.checked; this.gb.dbgChanged(); this.refresh(true); });
        flags.appendChild(el('label', { class: 'dbg-flag' }, this.imeBox, 'IME'));
        this.haltText = el('span', { class: 'dbg-dim' });
        flags.appendChild(this.haltText);
        // Interrupts, timers, LCD
        this.ieInput = this.input(2, (i) => { const v = parseNumber(i.value); if (!isNaN(v)) this.gb.mmu.ie = v & 0xFF; this.refresh(true); });
        this.ifInput = this.input(2, (i) => { const v = parseNumber(i.value); if (!isNaN(v)) this.gb.mmu.io[0x0F] = v & 0x1F; this.refresh(true); });
        this.irqText = el('span', { class: 'dbg-dim' });
        const irq = el('div', { class: 'dbg-row' }, el('label', null, 'IE ', this.ieInput), el('label', null, ' IF ', this.ifInput), this.irqText);
        this.timerText = el('pre', { class: 'dbg-pre' });
        this.lcdText = el('pre', { class: 'dbg-pre' });
        // Disassembly
        this.disasmGo = this.input(5, (i) => {
            const v = parseNumber(i.value);
            if (i.value.trim() === '') this.disasmFrom = -1; else if (!isNaN(v)) { this.disasmFrom = v & 0xFFFF; this.cursor = this.disasmFrom; }
            this.refresh(true);
        }, { placeholder: 'PC', title: 'Disassemble from this address (empty = follow PC)' });
        const dTools = el('div', { class: 'dbg-row' }, el('label', null, 'GOTO ', this.disasmGo),
            this.button('BP', 'Toggle a breakpoint on the selected line (double click a line too)', () => this.toggleCursorBp()));
        this.disasmEl = el('div', { class: 'dbg-disasm' });
        this.disasmLines = [];
        for (let i = 0; i < 19; i++) {
            const line = el('div', { class: 'dbg-line' });
            line.addEventListener('click', () => { if (line._addr !== undefined) { this.cursor = line._addr; this.refresh(true); } });
            line.addEventListener('dblclick', () => { if (line._addr !== undefined) { this.dbg.toggleBreakpointAt(line._addr); this.refresh(true); this.refreshBrk(); } });
            this.disasmLines.push(line);
            this.disasmEl.appendChild(line);
        }
        this.stackText = el('pre', { class: 'dbg-pre' });
        p.appendChild(regs);
        p.appendChild(flags);
        p.appendChild(irq);
        p.appendChild(dTools);
        p.appendChild(this.disasmEl);
        p.appendChild(el('div', { class: 'dbg-cols' }, this.stackText, el('div', null, this.timerText, this.lcdText)));
    }

    buildMem(p) {
        const regionBar = el('div', { class: 'dbg-row dbg-wrap' });
        this.regionButtons = {};
        for (const r of REGIONS) {
            const b = el('button', { class: 'dbg-tab dbg-small', text: r.label, onclick: () => { this.memRegion = r.id; this.memBase = r.start & 0xFFF0; this.refresh(true); } });
            this.regionButtons[r.id] = b;
            regionBar.appendChild(b);
        }
        this.memGo = this.input(5, (i) => {
            const v = parseNumber(i.value);
            if (!isNaN(v)) { this.memBase = v & 0xFFF0; this.memSel = v & 0xFFFF; this.memRegion = ''; }
            this.refresh(true);
        }, { placeholder: 'ADDR' });
        const nav = el('div', { class: 'dbg-row' }, el('label', null, 'GO ', this.memGo),
            this.button('<', 'Previous page', () => { this.memBase = (this.memBase - 256) & 0xFFF0; this.refresh(true); }),
            this.button('>', 'Next page', () => { this.memBase = (this.memBase + 256) & 0xFFF0; this.refresh(true); }),
            this.button('SP', 'Show the stack', () => { this.memBase = this.gb.cpu.sp & 0xFFF0; this.refresh(true); }),
            this.button('HL', 'Show HL', () => { this.memBase = this.gb.cpu.getHL() & 0xFFF0; this.refresh(true); }));
        this.memRows = [];
        const grid = el('div', { class: 'dbg-mem' });
        for (let r = 0; r < 16; r++) {
            const row = { addr: el('span', { class: 'dbg-maddr' }), bytes: [], ascii: el('span', { class: 'dbg-mascii' }) };
            const line = el('div', { class: 'dbg-mrow' }, row.addr);
            for (let c = 0; c < 16; c++) {
                const s = el('span', { class: 'dbg-mb' });
                s.addEventListener('click', () => { if (s._addr !== undefined) { this.memSel = s._addr; this.memAddrIn.value = hex(s._addr, 4); this.memValIn.value = hex(peek(this.gb.mmu, s._addr)); this.refresh(true); } });
                row.bytes.push(s);
                line.appendChild(s);
            }
            line.appendChild(row.ascii);
            this.memRows.push(row);
            grid.appendChild(line);
        }
        this.memAddrIn = this.input(5, null, { placeholder: 'ADDR' });
        this.memValIn = this.input(2, null, { placeholder: 'VAL' });
        const setByte = () => {
            const a = parseNumber(this.memAddrIn.value), v = parseNumber(this.memValIn.value);
            if (isNaN(a) || isNaN(v)) { this.setStatus('Bad address or value'); return; }
            poke(this.gb.mmu, a, v);
            this.gb.dbgChanged();
            this.refresh(true);
        };
        this.memValIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') setByte(); });
        const edit = el('div', { class: 'dbg-row' }, this.memAddrIn, '=', this.memValIn, this.button('SET', 'Write the byte (I/O goes through the bus, ROM is patched in place)', setByte),
            this.button('WATCH', 'Add a write watchpoint on this address', () => {
                const a = parseNumber(this.memAddrIn.value);
                if (!isNaN(a)) { this.dbg.addWatchpoint(a, a, { read: false, write: true }); this.refreshBrk(); this.setStatus('Write watch on ' + hex(a, 4)); }
            }));
        p.appendChild(regionBar);
        p.appendChild(nav);
        p.appendChild(grid);
        p.appendChild(edit);
    }

    canvas(id, w, h, scale) {
        const c = el('canvas', { class: 'dbg-canvas', width: String(w), height: String(h) });
        c.style.width = (w * scale) + 'px';
        c.style.height = (h * scale) + 'px';
        this.canvases[id] = c;
        return c;
    }

    buildVideo(p) {
        const bar = el('div', { class: 'dbg-row dbg-wrap' });
        this.videoButtons = {};
        this.videoPanes = {};
        for (const [id, label] of VIDEO_VIEWS) {
            const b = el('button', { class: 'dbg-tab dbg-small', text: label, onclick: () => { this.videoView = id; this.refresh(true); } });
            this.videoButtons[id] = b;
            bar.appendChild(b);
            this.videoPanes[id] = el('div', { class: 'dbg-vpane' });
        }
        p.appendChild(bar);
        // tiles
        this.tilePal = el('select', { class: 'dbg-in', title: 'Palette used to draw the tiles' });
        const opts = [['bg', 'BG pal 0']];
        for (let i = 1; i < 8; i++) opts.push(['bg' + i, 'BG pal ' + i]);
        for (let i = 0; i < 8; i++) opts.push(['obj' + i, 'OBJ pal ' + i]);
        for (const [v, t] of opts) this.tilePal.appendChild(el('option', { value: v, text: t }));
        this.tilePal.addEventListener('change', () => this.refresh(true));
        this.tileInfo = el('span', { class: 'dbg-dim' });
        this.videoPanes.tiles.appendChild(el('div', { class: 'dbg-row' }, this.tilePal, this.tileInfo));
        this.videoPanes.tiles.appendChild(el('div', { class: 'dbg-row dbg-wrap' }, this.canvas('tiles0', 128, 192, 2), this.canvas('tiles1', 128, 192, 2)));
        // maps
        this.bgMapSel = el('select', { class: 'dbg-in' }, el('option', { value: 'auto', text: 'map: LCDC' }), el('option', { value: '9800', text: 'map: 9800' }), el('option', { value: '9C00', text: 'map: 9C00' }));
        this.bgMapSel.addEventListener('change', () => this.refresh(true));
        this.bgInfo = el('span', { class: 'dbg-dim' });
        this.videoPanes.bg.appendChild(el('div', { class: 'dbg-row' }, this.bgMapSel, this.bgInfo));
        this.videoPanes.bg.appendChild(this.canvas('bg', 256, 256, 1));
        this.winMapSel = el('select', { class: 'dbg-in' }, el('option', { value: 'auto', text: 'map: LCDC' }), el('option', { value: '9800', text: 'map: 9800' }), el('option', { value: '9C00', text: 'map: 9C00' }));
        this.winMapSel.addEventListener('change', () => this.refresh(true));
        this.winInfo = el('span', { class: 'dbg-dim' });
        this.videoPanes.win.appendChild(el('div', { class: 'dbg-row' }, this.winMapSel, this.winInfo));
        this.videoPanes.win.appendChild(this.canvas('win', 256, 256, 1));
        // sprites
        this.oamText = el('pre', { class: 'dbg-pre dbg-oam' });
        this.videoPanes.oam.appendChild(this.canvas('oam', 80, 64, 3));
        this.videoPanes.oam.appendChild(this.oamText);
        // palettes
        this.palEl = el('div', { class: 'dbg-pal' });
        this.palSwatches = [];
        const addPal = (label, count) => {
            const row = el('div', { class: 'dbg-palrow' }, el('span', { class: 'dbg-palname', text: label }));
            const sw = [];
            for (let i = 0; i < count; i++) { const s = el('span', { class: 'dbg-sw' }); sw.push(s); row.appendChild(s); }
            this.palEl.appendChild(row);
            return sw;
        };
        this.palDmg = [addPal('BGP', 4), addPal('OBP0', 4), addPal('OBP1', 4)];
        this.palCgbBg = []; this.palCgbObj = [];
        for (let i = 0; i < 8; i++) this.palCgbBg.push(addPal('BG' + i, 4));
        for (let i = 0; i < 8; i++) this.palCgbObj.push(addPal('OBJ' + i, 4));
        this.palCgbRows = [...this.palEl.children].slice(3);
        this.videoPanes.pal.appendChild(this.palEl);
        for (const [id] of VIDEO_VIEWS) p.appendChild(this.videoPanes[id]);
    }

    buildBrk(p) {
        this.bpAddr = this.input(5, null, { placeholder: 'ADDR' });
        this.bpBank = this.input(3, null, { placeholder: 'BANK', title: 'Optional ROM bank' });
        this.bpCond = this.input(14, null, { placeholder: 'cond e.g. A==0x12', title: 'A==0x12, HL>=0xC000, zf && [HL]==0' });
        const addBp = () => {
            const a = parseNumber(this.bpAddr.value);
            if (isNaN(a)) { this.setStatus('Bad breakpoint address'); return; }
            const bank = this.bpBank.value.trim() === '' ? -1 : parseNumber(this.bpBank.value);
            try { this.dbg.addBreakpoint(a, { bank: isNaN(bank) ? -1 : bank, cond: this.bpCond.value.trim() }); this.setStatus('Breakpoint added at ' + hex(a, 4)); } catch (e) { this.setStatus('Condition: ' + e.message); }
            this.refreshBrk(); this.refresh(true);
        };
        this.wpStart = this.input(5, null, { placeholder: 'START' });
        this.wpEnd = this.input(5, null, { placeholder: 'END' });
        this.wpRead = el('input', { type: 'checkbox' });
        this.wpWrite = el('input', { type: 'checkbox', checked: 'checked' });
        this.wpWrite.checked = true;
        this.wpCond = this.input(14, null, { placeholder: 'cond', title: 'Evaluated at the access, mid-instruction' });
        const addWp = () => {
            const s = parseNumber(this.wpStart.value);
            const e = this.wpEnd.value.trim() === '' ? s : parseNumber(this.wpEnd.value);
            if (isNaN(s) || isNaN(e)) { this.setStatus('Bad watchpoint range'); return; }
            try { this.dbg.addWatchpoint(s, e, { read: this.wpRead.checked, write: this.wpWrite.checked, cond: this.wpCond.value.trim() }); this.setStatus('Watchpoint added'); } catch (err) { this.setStatus(err.message); }
            this.refreshBrk();
        };
        p.appendChild(el('div', { class: 'dbg-sub', text: 'PC BREAKPOINT' }));
        p.appendChild(el('div', { class: 'dbg-row dbg-wrap' }, this.bpAddr, this.bpBank, this.bpCond, this.button('ADD', 'Add breakpoint', addBp)));
        p.appendChild(el('div', { class: 'dbg-sub', text: 'WATCHPOINT' }));
        p.appendChild(el('div', { class: 'dbg-row dbg-wrap' }, this.wpStart, this.wpEnd, el('label', null, this.wpRead, 'R'), el('label', null, this.wpWrite, 'W'), this.wpCond, this.button('ADD', 'Add watchpoint', addWp)));
        this.brkList = el('div', { class: 'dbg-list' });
        p.appendChild(this.brkList);
        p.appendChild(el('div', { class: 'dbg-row' }, this.button('DELETE ALL', 'Remove every breakpoint and watchpoint', () => { this.dbg.clearAll(); this.refreshBrk(); this.refresh(true); })));
    }

    buildTrace(p) {
        this.traceBox = el('input', { type: 'checkbox' });
        this.traceBox.checked = true;
        this.traceBox.addEventListener('change', () => { this.dbg.traceOn = this.traceBox.checked; });
        this.traceCount = this.input(4, null, { value: '200', title: 'Number of lines shown / copied' });
        this.traceCount.value = '200';
        this.traceText = el('textarea', { class: 'dbg-trace', readonly: 'readonly', rows: '12', spellcheck: 'false' });
        this.traceCopy = this.button('COPY', 'Copy the shown trace', () => this.copyTrace());
        p.appendChild(el('div', { class: 'dbg-row dbg-wrap' }, el('label', null, this.traceBox, 'record'),
            el('label', null, 'last ', this.traceCount), this.button('REFRESH', 'Reload the trace', () => this.refreshTrace()),
            this.button('CLEAR', 'Empty the trace buffer', () => { this.dbg.clearTrace(); this.refreshTrace(); }), this.traceCopy));
        p.appendChild(this.traceText);
    }

    // ---- behaviour ---------------------------------------------------------------

    setStatus(text) { this.status.textContent = text; }

    showTab(id) {
        this.tab = id;
        for (const [t] of TABS) {
            this.panes[t].style.display = t === id ? 'block' : 'none';
            this.tabButtons[t].classList.toggle('active', t === id);
            this.tabButtons[t].setAttribute('aria-selected', t === id ? 'true' : 'false');
        }
        this.refresh(true);
    }

    toggleCursorBp() {
        if (this.cursor < 0) { this.setStatus('Select a disassembly line first'); return; }
        const on = this.dbg.toggleBreakpointAt(this.cursor);
        this.setStatus((on ? 'Breakpoint set at ' : 'Breakpoint removed at ') + hex(this.cursor, 4));
        this.refreshBrk(); this.refresh(true);
    }

    async copyTrace() {
        const text = this.dbg.traceText(Math.max(1, parseInt(this.traceCount.value, 10) || 200));
        let ok = false;
        try { if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); ok = true; } } catch (e) { ok = false; }
        if (!ok) { this.traceText.value = text; this.traceText.select(); ok = document.execCommand('copy'); }
        this.traceCopy.textContent = ok ? 'COPIED!' : 'FAILED';
        setTimeout(() => { this.traceCopy.textContent = 'COPY'; }, 1000);
    }

    /** Starts / stops the 10 Hz refresh (panel open / closed). */
    setOpen(open) {
        if (open && this.timer === null) {
            this.timer = setInterval(() => this.tick(), REFRESH_MS);
            this.refresh(true);
        } else if (!open && this.timer !== null) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }

    tick() {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        if (this.gb.running || this.dirty) this.refresh(false);
    }

    refresh(force) {
        this.dirty = false;
        const running = !!this.gb.running;
        this.btnRun.textContent = running ? 'PAUSE' : 'CONT';
        if (!this.gb.romLoaded) return;
        if (this.tab === 'cpu') this.refreshCpu(running);
        else if (this.tab === 'mem') this.refreshMem();
        else if (this.tab === 'video') this.refreshVideo();
        else if (this.tab === 'brk') this.refreshBrk();
        else if (this.tab === 'trace' && (force || running)) this.refreshTrace();
    }

    setIf(input, text) { if (document.activeElement !== input) input.value = text; }

    refreshCpu(running) {
        const gb = this.gb, c = gb.cpu, m = gb.mmu, p = gb.ppu, io = gb.io;
        const vals = { AF: c.getAF(), BC: c.getBC(), DE: c.getDE(), HL: c.getHL(), SP: c.sp, PC: c.pc };
        for (const k of Object.keys(vals)) { this.setIf(this.regInputs[k], hex(vals[k], 4)); this.regInputs[k].disabled = running; }
        for (const [n, mk] of [['Z', 0x80], ['N', 0x40], ['H', 0x20], ['C', 0x10]]) { this.flagBoxes[n].checked = (c.f & mk) !== 0; this.flagBoxes[n].disabled = running; }
        this.imeBox.checked = !!c.ime; this.imeBox.disabled = running;
        this.haltText.textContent = (c.halted ? ' HALT' : '') + (c.locked ? ' LOCKED' : '') + (c.eiPending ? ' EI-PENDING' : '');
        const ie = m.ie, iff = m.io[0x0F] & 0x1F;
        this.setIf(this.ieInput, hex(ie)); this.setIf(this.ifInput, hex(iff));
        this.ieInput.disabled = this.ifInput.disabled = running;
        this.irqText.textContent = ` IE:${irqFlags(ie)}  IF:${irqFlags(iff)}`;
        const tac = io.tac & 7;
        this.timerText.textContent = `DIV ${hex(io.divCounter >> 8)}  TIMA ${hex(io.tima)}  TMA ${hex(io.tma)}  TAC ${hex(tac)} (${tac & 4 ? [4096, 262144, 65536, 16384][tac & 3] + ' Hz' : 'off'})\nSB ${hex(io.sb)}  SC ${hex(io.sc)}  speed ${io.doubleSpeed ? 'double' : 'normal'}  ROM bank ${m.romBank}  RAM bank ${m.ramBank}`;
        this.lcdText.textContent = `LCDC ${hex(p.lcdc)} ${lcdcFlags(p.lcdc)}\nSTAT ${hex(p.stat | 0x80)} ${statFlags(p.stat)}  mode ${p.mode}\nLY ${p.ly}  LYC ${p.lyc}  SCX ${p.scx}  SCY ${p.scy}  WX ${p.wx}  WY ${p.wy}  winLine ${p.windowLine}`;
        // disassembly
        const center = this.disasmFrom >= 0 ? this.disasmFrom : c.pc;
        const lines = this.dbg.disasmWindow(center, this.disasmFrom >= 0 ? 2 : 6, this.disasmFrom >= 0 ? 16 : 12);
        for (let i = 0; i < this.disasmLines.length; i++) {
            const e = this.disasmLines[i], d = lines[i];
            if (!d) { e.textContent = ''; e._addr = undefined; continue; }
            const isPc = d.addr === c.pc, bp = this.dbg.hasBreakpointAt(d.addr);
            e._addr = d.addr;
            e.className = 'dbg-line' + (isPc ? ' pc' : '') + (d.addr === this.cursor ? ' cur' : '') + (bp ? ' bp' : '');
            const where = (d.bank >= 0 ? hex(d.bank) + ':' : '  ') + hex(d.addr, 4);
            e.textContent = `${isPc ? '>' : ' '}${bp ? '*' : ' '}${where}  ${d.bytes.map((b) => hex(b)).join(' ').padEnd(8)} ${d.text}`;
        }
        // stack
        let s = 'STACK\n';
        for (const w of this.dbg.stackWords(8)) s += `${hex(w.addr, 4)}: ${hex(w.value, 4)}${w.call ? ' <-ret' : ''}\n`;
        this.stackText.textContent = s;
    }

    refreshMem() {
        const m = this.gb.mmu;
        for (const r of REGIONS) this.regionButtons[r.id].classList.toggle('active', r.id === this.memRegion);
        for (let r = 0; r < 16; r++) {
            const row = this.memRows[r], base = (this.memBase + r * 16) & 0xFFFF;
            row.addr.textContent = hex(base, 4);
            let ascii = '';
            for (let c = 0; c < 16; c++) {
                const a = (base + c) & 0xFFFF, v = peek(m, a), s = row.bytes[c];
                s._addr = a;
                const t = hex(v);
                if (s.textContent !== t) s.textContent = t;
                s.className = 'dbg-mb' + (a === this.memSel ? ' sel' : '');
                ascii += v >= 32 && v < 127 ? String.fromCharCode(v) : '.';
            }
            row.ascii.textContent = ascii;
        }
    }

    draw(id, w, h, pixels, overlay) {
        const cv = this.canvases[id];
        const ctx = cv.getContext('2d');
        if (!ctx) return;
        let img = cv._img;
        if (!img) { img = cv._img = ctx.createImageData(w, h); cv._u32 = new Uint32Array(img.data.buffer); }
        cv._u32.set(pixels);
        ctx.putImageData(img, 0, 0);
        if (overlay) overlay(ctx);
    }

    refreshVideo() {
        const gb = this.gb, m = gb.mmu, p = gb.ppu;
        for (const [id] of VIDEO_VIEWS) {
            this.videoPanes[id].style.display = id === this.videoView ? 'block' : 'none';
            this.videoButtons[id].classList.toggle('active', id === this.videoView);
        }
        const cgb = !!m.cgbMode;
        switch (this.videoView) {
            case 'tiles': {
                const sel = this.tilePal.value;
                const kind = sel.startsWith('obj') ? 'obj' : 'bg';
                const idx = cgb ? parseInt(sel.replace(/\D/g, '') || '0', 10) : 0;
                const pal = cgb ? viewPalette(m, p, kind, idx) : viewPalette(m, p, kind === 'obj' ? (idx === 1 ? 'obj1' : 'obj0') : 'bg', 0);
                this.draw('tiles0', 128, 192, renderTiles(m, 0, pal));
                this.canvases.tiles1.style.display = cgb ? '' : 'none';
                if (cgb) this.draw('tiles1', 128, 192, renderTiles(m, 1, pal));
                this.tileInfo.textContent = cgb ? 'bank 0 / bank 1' : 'DMG: obj palette 0 / 1 = OBJ pal 0 / 1';
                break;
            }
            case 'bg': {
                const sel = this.bgMapSel.value;
                const base = sel === 'auto' ? ((p.lcdc & 8) ? 0x9C00 : 0x9800) : parseInt(sel, 16);
                const unsigned = (p.lcdc & 0x10) !== 0;
                this.draw('bg', 256, 256, renderMap(m, p, base, unsigned), (ctx) => {
                    ctx.strokeStyle = '#ff2040'; ctx.lineWidth = 1;
                    const x = p.scx, y = p.scy;
                    for (const [ox, oy] of [[0, 0], [-256, 0], [0, -256], [-256, -256]]) ctx.strokeRect(x + ox + 0.5, y + oy + 0.5, 159, 143);
                });
                this.bgInfo.textContent = `${hex(base, 4)} tiles ${unsigned ? '8000' : '8800'}  SCX ${p.scx} SCY ${p.scy}`;
                break;
            }
            case 'win': {
                const sel = this.winMapSel.value;
                const base = sel === 'auto' ? ((p.lcdc & 0x40) ? 0x9C00 : 0x9800) : parseInt(sel, 16);
                const unsigned = (p.lcdc & 0x10) !== 0;
                this.draw('win', 256, 256, renderMap(m, p, base, unsigned), (ctx) => {
                    ctx.strokeStyle = '#ff2040'; ctx.lineWidth = 1;
                    const w = Math.max(0, 160 - (p.wx - 7)), h = Math.max(0, 144 - p.wy);
                    ctx.strokeRect(0.5, 0.5, Math.min(w, 256) - 1, Math.min(h, 256) - 1);
                });
                this.winInfo.textContent = `${hex(base, 4)} window ${(p.lcdc & 0x20) ? 'on' : 'off'}  WX ${p.wx} WY ${p.wy}`;
                break;
            }
            case 'oam': {
                this.draw('oam', 80, 64, renderSprites(m, p));
                let s = ' #  Y   X   TILE ATTR  FLAGS\n';
                for (const e of oamEntries(m)) {
                    s += `${String(e.index).padStart(2)} ${String(e.y).padStart(4)} ${String(e.x).padStart(4)}  ${hex(e.tile)}   ${hex(e.attr)}  ${e.visible ? 'vis' : '   '}${e.behind ? ' BG' : '   '}${e.xflip ? ' X' : '  '}${e.yflip ? ' Y' : '  '} pal${e.pal}${cgb ? ' vb' + e.bank : ''}\n`;
                }
                this.oamText.textContent = s;
                break;
            }
            case 'pal': {
                const css = (v) => '#' + (v & 0xFF).toString(16).padStart(2, '0') + ((v >> 8) & 0xFF).toString(16).padStart(2, '0') + ((v >> 16) & 0xFF).toString(16).padStart(2, '0');
                const px = (v) => { const u = v >>> 0; return LITTLE_ENDIAN ? css(u) : css(((u >>> 24) & 0xFF) | (((u >>> 16) & 0xFF) << 8) | (((u >>> 8) & 0xFF) << 16)); };
                const regs = [p.bgp, p.obp0, p.obp1];
                for (let r = 0; r < 3; r++) {
                    const pal = r === 0 ? p.dmgBg32 : p.dmgObj32.subarray((r - 1) * 4, r * 4);
                    for (let i = 0; i < 4; i++) { this.palDmg[r][i].style.background = px(pal[i]); this.palDmg[r][i].title = `shade ${(regs[r] >> (i * 2)) & 3}`; this.palDmg[r][i].textContent = String((regs[r] >> (i * 2)) & 3); }
                }
                for (const row of this.palCgbRows) row.style.display = cgb || m.cgbHardware ? '' : 'none';
                for (let pi = 0; pi < 8; pi++) {
                    for (let i = 0; i < 4; i++) {
                        const bgRaw = p.cgbBgPal[(pi * 4 + i) * 2] | (p.cgbBgPal[(pi * 4 + i) * 2 + 1] << 8);
                        const obRaw = p.cgbObjPal[(pi * 4 + i) * 2] | (p.cgbObjPal[(pi * 4 + i) * 2 + 1] << 8);
                        this.palCgbBg[pi][i].style.background = px(p.cgbBg32[pi * 4 + i]); this.palCgbBg[pi][i].title = hex(bgRaw, 4);
                        this.palCgbObj[pi][i].style.background = px(p.cgbObj32[pi * 4 + i]); this.palCgbObj[pi][i].title = hex(obRaw, 4);
                    }
                }
                break;
            }
        }
    }

    refreshBrk() {
        const list = this.brkList;
        if (!list) return;
        while (list.firstChild) list.removeChild(list.firstChild);
        const row = (item, label) => {
            const cb = el('input', { type: 'checkbox' });
            cb.checked = item.enabled;
            cb.addEventListener('change', () => { this.dbg.setEnabled(item.id, cb.checked); this.refresh(true); });
            list.appendChild(el('div', { class: 'dbg-brow' }, cb,
                el('span', { class: 'dbg-bdesc', text: label }),
                el('span', { class: 'dbg-dim', text: item.hits ? ' x' + item.hits : '' }),
                el('button', { class: 'sys-btn dbg-btn dbg-small', text: 'DEL', title: 'Delete', onclick: () => { this.dbg.remove(item.id); this.refreshBrk(); this.refresh(true); } })));
        };
        for (const b of this.dbg.breakpoints) row(b, `PC ${b.bank >= 0 ? hex(b.bank) + ':' : ''}${hex(b.addr, 4)}${b.cond ? '  if ' + b.cond : ''}`);
        for (const w of this.dbg.watchpoints) row(w, `${w.read ? 'R' : ''}${w.write ? 'W' : ''} ${hex(w.start, 4)}${w.end !== w.start ? '-' + hex(w.end, 4) : ''}${w.cond ? '  if ' + w.cond : ''}`);
        if (!this.dbg.breakpoints.length && !this.dbg.watchpoints.length) list.appendChild(el('div', { class: 'dbg-dim', text: 'No breakpoints. Double click a disassembly line to add one.' }));
    }

    refreshTrace() {
        const n = Math.max(1, parseInt(this.traceCount.value, 10) || 200);
        this.traceText.value = this.dbg.traceText(n);
        this.traceText.scrollTop = this.traceText.scrollHeight;
    }

    onRomLoaded() {
        this.cursor = -1;
        this.disasmFrom = -1;
        this.refreshBrk();
        this.refresh(true);
    }
}
