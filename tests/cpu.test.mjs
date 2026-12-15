import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CPU, SPEED_SWITCH_T } from '../js/cpu.js';

// ---- helpers ----
class FlatMMU {
    constructor() {
        this.mem = new Uint8Array(0x10000);
        this.ie = 0;
        this.io = new Uint8Array(128); // IF at io[0x0F]
        this.cgbMode = false;
        this.ioHandler = null;
    }
    readByte(a) {
        a &= 0xFFFF;
        if (a === 0xFFFF) return this.ie;
        if (a === 0xFF0F) return this.io[0x0F];
        return this.mem[a];
    }
    writeByte(a, v) {
        a &= 0xFFFF; v &= 0xFF;
        if (a === 0xFFFF) this.ie = v;
        else if (a === 0xFF0F) this.io[0x0F] = v;
        else this.mem[a] = v;
    }
    readWord(a) { return this.readByte(a) | (this.readByte(a + 1) << 8); }
    writeWord(a, v) { this.writeByte(a, v & 0xFF); this.writeByte(a + 1, v >> 8); }
}

// CPU with `bytes` loaded at `org` (default 0x0100), PC there, SP=0xDFF0.
function mk(bytes = [], org = 0x100) {
    const mmu = new FlatMMU();
    mmu.mem.set(bytes, org);
    const cpu = new CPU(mmu);
    cpu.a = cpu.f = cpu.b = cpu.c = cpu.d = cpu.e = cpu.h = cpu.l = 0;
    cpu.sp = 0xDFF0;
    cpu.pc = org;
    return { cpu, mmu };
}

const Z = 0x80, N = 0x40, H = 0x20, C = 0x10;
const flags = (z, n, h, c) => (z ? Z : 0) | (n ? N : 0) | (h ? H : 0) | (c ? C : 0);

// ---- 8-bit ALU, exhaustive against straightforward reference formulas ----
const aluRef = [
    /* ADD */ (a, v) => { const r = a + v; return [r & 0xFF, flags((r & 0xFF) === 0, 0, (a & 15) + (v & 15) > 15, r > 0xFF)]; },
    /* ADC */ (a, v, c) => { const r = a + v + c; return [r & 0xFF, flags((r & 0xFF) === 0, 0, (a & 15) + (v & 15) + c > 15, r > 0xFF)]; },
    /* SUB */ (a, v) => { const r = a - v; return [r & 0xFF, flags((r & 0xFF) === 0, 1, (a & 15) < (v & 15), a < v)]; },
    /* SBC */ (a, v, c) => { const r = a - v - c; return [r & 0xFF, flags((r & 0xFF) === 0, 1, (a & 15) < (v & 15) + c, a < v + c)]; },
    /* AND */ (a, v) => { const r = a & v; return [r, flags(r === 0, 0, 1, 0)]; },
    /* XOR */ (a, v) => { const r = a ^ v; return [r, flags(r === 0, 0, 0, 0)]; },
    /* OR  */ (a, v) => { const r = a | v; return [r, flags(r === 0, 0, 0, 0)]; },
    /* CP  */ (a, v) => { const r = a - v; return [a, flags((r & 0xFF) === 0, 1, (a & 15) < (v & 15), a < v)]; },
];
const aluNames = ['ADD', 'ADC', 'SUB', 'SBC', 'AND', 'XOR', 'OR', 'CP'];

test('8-bit ALU immediate ops: result and flags for all A, n, carry-in', () => {
    const { cpu, mmu } = mk();
    for (let op = 0; op < 8; op++) {
        const opcode = 0xC6 | (op << 3);
        for (let cin = 0; cin < 2; cin++) {
            for (let a = 0; a < 256; a++) {
                for (let v = 0; v < 256; v++) {
                    mmu.mem[0x100] = opcode; mmu.mem[0x101] = v;
                    cpu.pc = 0x100; cpu.a = a; cpu.f = cin ? (C | N | H | Z) : 0;
                    const cyc = cpu.step();
                    const [ra, rf] = aluRef[op](a, v, cin);
                    if (cpu.a !== ra || cpu.f !== rf || cyc !== 8 || cpu.pc !== 0x102) {
                        assert.fail(`${aluNames[op]} a=${a} v=${v} c=${cin}: got a=${cpu.a} f=${cpu.f.toString(16)} cyc=${cyc}, want a=${ra} f=${rf.toString(16)}`);
                    }
                }
            }
        }
    }
});

test('ALU register forms and (HL) form agree with reference, with correct timing', () => {
    const { cpu, mmu } = mk();
    for (let op = 0; op < 8; op++) {
        for (let r = 0; r < 8; r++) {
            const opcode = 0x80 | (op << 3) | r;
            for (let t = 0; t < 200; t++) {
                const a = (t * 37 + op) & 0xFF, v = (t * 101 + r * 7) & 0xFF, cin = t & 1;
                cpu.pc = 0x100; mmu.mem[0x100] = opcode;
                cpu.a = a; cpu.f = cin ? C : 0;
                cpu.b = cpu.c = cpu.d = cpu.e = v; cpu.h = 0xC0; cpu.l = 0x12;
                mmu.mem[0xC012] = v;
                const operand = r === 4 ? 0xC0 : r === 5 ? 0x12 : r === 7 ? a : v;
                const [ra, rf] = aluRef[op](a, operand, cin);
                const cyc = cpu.step();
                assert.equal(cpu.a, ra, `${aluNames[op]} r${r}`);
                assert.equal(cpu.f, rf, `${aluNames[op]} r${r} flags`);
                assert.equal(cyc, r === 6 ? 8 : 4);
            }
        }
    }
});

test('INC r / DEC r: flags for all values, carry preserved', () => {
    const { cpu, mmu } = mk();
    for (const cin of [0, C]) {
        for (let v = 0; v < 256; v++) {
            mmu.mem[0x100] = 0x04; cpu.pc = 0x100; cpu.b = v; cpu.f = cin | N;
            assert.equal(cpu.step(), 4);
            const ri = (v + 1) & 0xFF;
            assert.equal(cpu.b, ri);
            assert.equal(cpu.f, flags(ri === 0, 0, (v & 15) === 15, 0) | cin);

            mmu.mem[0x100] = 0x05; cpu.pc = 0x100; cpu.b = v; cpu.f = cin;
            assert.equal(cpu.step(), 4);
            const rd = (v - 1) & 0xFF;
            assert.equal(cpu.b, rd);
            assert.equal(cpu.f, flags(rd === 0, 1, (v & 15) === 0, 0) | cin);
        }
    }
    // (HL) variants take 12 cycles
    const t = mk([0x34, 0x35]);
    t.cpu.h = 0xC0; t.cpu.l = 0x00; t.mmu.mem[0xC000] = 0xFF;
    assert.equal(t.cpu.step(), 12);
    assert.equal(t.mmu.mem[0xC000], 0x00);
    assert.equal(t.cpu.f & Z, Z);
    assert.equal(t.cpu.step(), 12);
    assert.equal(t.mmu.mem[0xC000], 0xFF);
});

// ---- DAA ----
function daaRef(a, f) {
    let n = (f & N) !== 0, h = (f & H) !== 0, c = (f & C) !== 0;
    if (!n) {
        if (c || a > 0x99) { a += 0x60; c = true; }
        if (h || (a & 0x0F) > 0x09) a += 0x06;
    } else {
        if (c) a -= 0x60;
        if (h) a -= 0x06;
    }
    a &= 0xFF;
    return [a, flags(a === 0, n, 0, c)];
}

test('DAA: all 256 A values x 16 flag combinations match reference formula', () => {
    const { cpu, mmu } = mk();
    for (let a = 0; a < 256; a++) {
        for (let f = 0; f < 256; f += 0x10) {
            mmu.mem[0x100] = 0x27; cpu.pc = 0x100; cpu.a = a; cpu.f = f;
            assert.equal(cpu.step(), 4);
            const [ra, rf] = daaRef(a, f);
            assert.equal(cpu.a, ra, `DAA a=${a.toString(16)} f=${f.toString(16)}`);
            assert.equal(cpu.f, rf, `DAA flags a=${a.toString(16)} f=${f.toString(16)}`);
        }
    }
});

test('DAA after ADD/SUB of BCD operands yields correct decimal result', () => {
    const bcd = (x) => ((x / 10) | 0) * 16 + (x % 10);
    for (let x = 0; x < 100; x++) {
        for (let y = 0; y < 100; y++) {
            // ADD A,n ; DAA
            let { cpu } = mk([0xC6, bcd(y), 0x27]);
            cpu.a = bcd(x);
            cpu.step(); cpu.step();
            assert.equal(cpu.a, bcd((x + y) % 100), `${x}+${y}`);
            assert.equal(cpu.getC(), x + y >= 100);
            // SUB n ; DAA
            ({ cpu } = mk([0xD6, bcd(y), 0x27]));
            cpu.a = bcd(x);
            cpu.step(); cpu.step();
            assert.equal(cpu.a, bcd((x - y + 100) % 100), `${x}-${y}`);
            assert.equal(cpu.getC(), x < y);
        }
    }
});

// ---- 16-bit arithmetic ----
test('ADD SP,e and LD HL,SP+e: flags from unsigned low-byte add, Z/N cleared', () => {
    for (const sp of [0x0000, 0x000F, 0x00FF, 0x0FF8, 0x1234, 0xFFFF, 0xFFF0, 0x8001]) {
        for (let e = 0; e < 256; e++) {
            const sext = e < 128 ? e : e - 256;
            const want = (sp + sext) & 0xFFFF;
            const wf = flags(0, 0, (sp & 0xF) + (e & 0xF) > 0xF, (sp & 0xFF) + e > 0xFF);

            let { cpu } = mk([0xE8, e]);
            cpu.sp = sp; cpu.f = Z | N;
            assert.equal(cpu.step(), 16);
            assert.equal(cpu.sp, want);
            assert.equal(cpu.f, wf, `ADD SP sp=${sp.toString(16)} e=${e}`);

            ({ cpu } = mk([0xF8, e]));
            cpu.sp = sp; cpu.f = Z | N;
            assert.equal(cpu.step(), 12);
            assert.equal(cpu.getHL(), want);
            assert.equal(cpu.sp, sp);
            assert.equal(cpu.f, wf, `LD HL,SP+e sp=${sp.toString(16)} e=${e}`);
        }
    }
});

test('ADD HL,rr: H from bit 11, C from bit 15, Z preserved, N cleared', () => {
    const cases = [
        [0x0FFF, 0x0001, 0x1000, H], [0xFFFF, 0x0001, 0x0000, H | C], [0x8000, 0x8000, 0x0000, C],
        [0x1234, 0x1111, 0x2345, 0],
    ];
    for (const [hl, bc, res, fl] of cases) {
        for (const z of [0, Z]) {
            const { cpu } = mk([0x09]);
            cpu.setHL(hl); cpu.setBC(bc); cpu.f = z | N;
            assert.equal(cpu.step(), 8);
            assert.equal(cpu.getHL(), res);
            assert.equal(cpu.f, fl | z);
        }
    }
});

test('POP AF clears the low nibble of F; PUSH/POP round trip', () => {
    const { cpu, mmu } = mk([0xF1, 0xC5, 0xD1]);
    cpu.sp = 0xC000; mmu.mem[0xC000] = 0xFF; mmu.mem[0xC001] = 0x12;
    assert.equal(cpu.step(), 12);
    assert.equal(cpu.a, 0x12);
    assert.equal(cpu.f, 0xF0);
    assert.equal(cpu.sp, 0xC002);
    cpu.setBC(0xBEEF);
    assert.equal(cpu.step(), 16); // PUSH BC
    assert.equal(cpu.sp, 0xC000);
    assert.equal(mmu.mem[0xC001], 0xBE);
    assert.equal(mmu.mem[0xC000], 0xEF);
    assert.equal(cpu.step(), 12); // POP DE
    assert.equal(cpu.getDE(), 0xBEEF);
});

test('rotate accumulator ops always clear Z; CB rotates set Z', () => {
    let { cpu } = mk([0x07, 0x17, 0xCB, 0x07]);
    cpu.a = 0x00; cpu.f = Z;
    cpu.step();                 // RLCA of 0
    assert.equal(cpu.f, 0);
    cpu.a = 0x80; cpu.f = 0;
    cpu.step();                 // RLA: A=0, C=1, Z stays 0
    assert.equal(cpu.a, 0);
    assert.equal(cpu.f, C);
    cpu.a = 0; cpu.f = 0;
    assert.equal(cpu.step(), 8); // RLC A
    assert.equal(cpu.f, Z);
});

test('CB ops: results, flags and timings (reg 8, (HL) 16, BIT (HL) 12)', () => {
    const { cpu, mmu } = mk();
    const ref = (y, v, cin) => {
        switch (y) {
            case 0: return [((v << 1) | (v >> 7)) & 0xFF, v >> 7];
            case 1: return [((v >> 1) | (v << 7)) & 0xFF, v & 1];
            case 2: return [((v << 1) | cin) & 0xFF, v >> 7];
            case 3: return [(v >> 1) | (cin << 7), v & 1];
            case 4: return [(v << 1) & 0xFF, v >> 7];
            case 5: return [(v >> 1) | (v & 0x80), v & 1];
            case 6: return [((v << 4) | (v >> 4)) & 0xFF, 0];
            default: return [v >> 1, v & 1];
        }
    };
    const regs = ['b', 'c', 'd', 'e', 'h', 'l', null, 'a'];
    for (let op = 0; op < 256; op++) {
        const r = op & 7, y = (op >> 3) & 7, grp = op >> 6;
        for (let t = 0; t < 32; t++) {
            const v = (t * 73 + op) & 0xFF, cin = t & 1;
            const fin = cin ? C : 0;
            cpu.pc = 0x100; mmu.mem[0x100] = 0xCB; mmu.mem[0x101] = op;
            cpu.f = fin;
            if (r === 6) { cpu.h = 0xC1; cpu.l = 0x23; mmu.mem[0xC123] = v; }
            else { cpu[regs[r]] = v; }
            const cyc = cpu.step();
            const got = r === 6 ? mmu.mem[0xC123] : cpu[regs[r]];
            if (grp === 0) {
                const [res, cout] = ref(y, v, cin);
                assert.equal(got, res, `CB ${op.toString(16)}`);
                assert.equal(cpu.f, flags(res === 0, 0, 0, cout), `CB ${op.toString(16)} flags`);
                assert.equal(cyc, r === 6 ? 16 : 8);
            } else if (grp === 1) {
                assert.equal(got, v);
                assert.equal(cpu.f, flags(((v >> y) & 1) === 0, 0, 1, 0) | fin);
                assert.equal(cyc, r === 6 ? 12 : 8);
            } else if (grp === 2) {
                assert.equal(got, v & ~(1 << y));
                assert.equal(cpu.f, fin);
                assert.equal(cyc, r === 6 ? 16 : 8);
            } else {
                assert.equal(got, v | (1 << y));
                assert.equal(cyc, r === 6 ? 16 : 8);
            }
            assert.equal(cpu.pc, 0x102);
        }
    }
});

// ---- Timing table for all base opcodes (conditional ones: condition false) ----
// prettier-ignore
const CYCLES = [
    //0  1  2  3  4  5  6  7  8  9  A  B  C  D  E  F
    4, 12, 8, 8, 4, 4, 8, 4, 20, 8, 8, 8, 4, 4, 8, 4,     // 0x
    4, 12, 8, 8, 4, 4, 8, 4, 12, 8, 8, 8, 4, 4, 8, 4,     // 1x
    8, 12, 8, 8, 4, 4, 8, 4, 8, 8, 8, 8, 4, 4, 8, 4,      // 2x
    8, 12, 8, 8, 12, 12, 12, 4, 8, 8, 8, 8, 4, 4, 8, 4,   // 3x
    4, 4, 4, 4, 4, 4, 8, 4, 4, 4, 4, 4, 4, 4, 8, 4,       // 4x
    4, 4, 4, 4, 4, 4, 8, 4, 4, 4, 4, 4, 4, 4, 8, 4,       // 5x
    4, 4, 4, 4, 4, 4, 8, 4, 4, 4, 4, 4, 4, 4, 8, 4,       // 6x
    8, 8, 8, 8, 8, 8, 4, 8, 4, 4, 4, 4, 4, 4, 8, 4,       // 7x
    4, 4, 4, 4, 4, 4, 8, 4, 4, 4, 4, 4, 4, 4, 8, 4,       // 8x
    4, 4, 4, 4, 4, 4, 8, 4, 4, 4, 4, 4, 4, 4, 8, 4,       // 9x
    4, 4, 4, 4, 4, 4, 8, 4, 4, 4, 4, 4, 4, 4, 8, 4,       // Ax
    4, 4, 4, 4, 4, 4, 8, 4, 4, 4, 4, 4, 4, 4, 8, 4,       // Bx
    8, 12, 12, 16, 12, 16, 8, 16, 8, 16, 12, 0, 12, 24, 8, 16,  // Cx
    8, 12, 12, 0, 12, 16, 8, 16, 8, 16, 12, 0, 12, 0, 8, 16,    // Dx
    12, 12, 8, 0, 0, 16, 8, 16, 16, 4, 16, 0, 0, 0, 8, 16,      // Ex
    12, 12, 8, 4, 0, 16, 8, 16, 12, 8, 16, 4, 0, 0, 8, 16,      // Fx
];
const isConditional = (op) => (op & 0xE7) === 0x20 || (op & 0xE7) === 0xC0 || (op & 0xE7) === 0xC2 || (op & 0xE7) === 0xC4;

test('base opcode timings (condition not met for conditional ops)', () => {
    for (let op = 0; op < 256; op++) {
        if (CYCLES[op] === 0) continue; // CB prefix and illegal opcodes
        const { cpu, mmu } = mk([op, 0x00, 0xC0]);
        cpu.setHL(0xC000);
        if (isConditional(op)) {
            const cc = (op >> 3) & 3; // NZ, Z, NC, C -> choose flags that make it false
            cpu.f = [Z, 0, C, 0][cc];
        }
        assert.equal(cpu.step(), CYCLES[op], `opcode ${op.toString(16)}`);
    }
});

test('conditional branch timings and targets when taken', () => {
    const cases = [
        // [opcode, f that makes the condition true, cycles]
        [0x20, 0, 12], [0x28, Z, 12], [0x30, 0, 12], [0x38, C, 12],
        [0xC2, 0, 16], [0xCA, Z, 16], [0xD2, 0, 16], [0xDA, C, 16],
        [0xC4, 0, 24], [0xCC, Z, 24], [0xD4, 0, 24], [0xDC, C, 24],
        [0xC0, 0, 20], [0xC8, Z, 20], [0xD0, 0, 20], [0xD8, C, 20],
    ];
    for (const [op, f, cyc] of cases) {
        const { cpu, mmu } = mk([op, 0x10, 0x20]);
        cpu.f = f;
        cpu.sp = 0xC000; mmu.mem[0xC000] = 0x34; mmu.mem[0xC001] = 0x12;
        assert.equal(cpu.step(), cyc, `opcode ${op.toString(16)}`);
        if ((op & 0xE7) === 0x20) assert.equal(cpu.pc, 0x102 + 0x10);
        else if ((op & 0xE7) === 0xC2) assert.equal(cpu.pc, 0x2010);
        else if ((op & 0xE7) === 0xC4) {
            assert.equal(cpu.pc, 0x2010);
            assert.equal(cpu.sp, 0xBFFE);
            assert.equal(mmu.mem[0xBFFE] | (mmu.mem[0xBFFF] << 8), 0x103);
        } else assert.equal(cpu.pc, 0x1234);
    }
});

test('JR backwards and PC wrap-around stay within 16 bits', () => {
    let { cpu } = mk([0x18, 0xFE]); // JR -2 -> itself
    assert.equal(cpu.step(), 12);
    assert.equal(cpu.pc, 0x100);

    ({ cpu } = mk([0x18, 0x05], 0xFFFE)); // JR +5 from 0x0000 after fetch -> 0x0005
    cpu.mmu.ie = 0x05; // the mock maps 0xFFFF to IE
    cpu.step();
    assert.equal(cpu.pc, 0x0005);

    ({ cpu } = mk([0x00], 0xFFFF)); // NOP at 0xFFFF
    cpu.mmu.ie = 0; // 0xFFFF is IE in the mock; IE=0 is NOP
    cpu.step();
    assert.equal(cpu.pc, 0x0000);
});

// ---- Interrupts ----
test('interrupt dispatch: priority, vector, IF ack, push, 20 cycles, clock', () => {
    const vectors = [0x40, 0x48, 0x50, 0x58, 0x60];
    for (let ifv = 1; ifv < 32; ifv++) {
        const { cpu, mmu } = mk([0x00]);
        cpu.ime = true; mmu.ie = 0x1F; mmu.io[0x0F] = ifv | 0xE0;
        const t0 = cpu.clock.t;
        assert.equal(cpu.step(), 20);
        assert.equal(cpu.clock.t - t0, 20);
        const bit = ifv & -ifv;
        assert.equal(cpu.pc, vectors[Math.log2(bit)]);
        assert.equal(mmu.io[0x0F], (ifv | 0xE0) & ~bit);
        assert.equal(cpu.ime, false);
        assert.equal(cpu.sp, 0xDFEE);
        assert.equal(mmu.mem[0xDFEE] | (mmu.mem[0xDFEF] << 8), 0x100);
    }
    // IE masks requests
    const { cpu, mmu } = mk([0x00]);
    cpu.ime = true; mmu.ie = 0x04; mmu.io[0x0F] = 0x07;
    cpu.step();
    assert.equal(cpu.pc, 0x50);
    assert.equal(mmu.io[0x0F], 0x03);
});

test('no dispatch with IME=0 even if requested', () => {
    const { cpu, mmu } = mk([0x00]);
    mmu.ie = 0x1F; mmu.io[0x0F] = 0x1F;
    assert.equal(cpu.step(), 4);
    assert.equal(cpu.pc, 0x101);
    assert.equal(mmu.io[0x0F], 0x1F);
});

test('EI enables interrupts only after the following instruction', () => {
    const { cpu, mmu } = mk([0xFB, 0x00, 0x00]); // EI; NOP; NOP
    mmu.ie = 0x01; mmu.io[0x0F] = 0x01;
    cpu.step(); // EI
    assert.equal(cpu.ime, false);
    assert.equal(cpu.pc, 0x101);
    assert.equal(cpu.step(), 4); // NOP still executes
    assert.equal(cpu.pc, 0x102);
    assert.equal(cpu.ime, true);
    assert.equal(cpu.step(), 20); // now dispatch
    assert.equal(cpu.pc, 0x40);
    assert.equal(cpu.mmu.mem[0xDFEE], 0x02); // return address 0x0102
});

test('EI followed by DI never enables interrupts', () => {
    const { cpu, mmu } = mk([0xFB, 0xF3, 0x00, 0x00]);
    mmu.ie = 0x01; mmu.io[0x0F] = 0x01;
    cpu.step(); cpu.step(); cpu.step(); cpu.step();
    assert.equal(cpu.ime, false);
    assert.equal(cpu.pc, 0x104);
});

test('RETI enables interrupts immediately', () => {
    const { cpu, mmu } = mk([0xD9]);
    cpu.sp = 0xC000; mmu.mem[0xC000] = 0x00; mmu.mem[0xC001] = 0x20;
    mmu.ie = 0x01; mmu.io[0x0F] = 0x01;
    assert.equal(cpu.step(), 16);
    assert.equal(cpu.pc, 0x2000);
    assert.equal(cpu.ime, true);
    assert.equal(cpu.step(), 20);
    assert.equal(cpu.pc, 0x40);
});

// ---- HALT ----
// The M-cycle in which HALT notices the interrupt is the first M-cycle of the dispatch
// (IME=1) or the opcode fetch of the next instruction (IME=0): no extra wake-up cycle
// (mooneye di_timing-GS, halt_ime1_timing2-GS, halt_ime0_nointr_timing). The timer, serial
// and joypad requests rise in the second half of an M-cycle and cost one wake M-cycle more
// (SameBoy GB_cpu_run, Gambatte Memory::event; gambatte tima/*, wilbertpol timer_if).
test('HALT with IME=1: waits, then wakes and dispatches (20 cycles, no extra wake-up cycle)', () => {
    const { cpu, mmu } = mk([0x76, 0x00]);
    cpu.ime = true; mmu.ie = 0x01;
    assert.equal(cpu.step(), 4);
    assert.equal(cpu.halted, true);
    for (let i = 0; i < 10; i++) assert.equal(cpu.step(), 4);
    assert.equal(cpu.pc, 0x101);
    mmu.io[0x0F] = 0x01;
    assert.equal(cpu.step(), 20);
    assert.equal(cpu.halted, false);
    assert.equal(cpu.pc, 0x40);
    // timer: one wake M-cycle more
    const t = mk([0x76, 0x00]);
    t.cpu.ime = true; t.mmu.ie = 0x04;
    t.cpu.step(); t.cpu.step();
    t.mmu.io[0x0F] = 0x04;
    assert.equal(t.cpu.step(), 24);
    assert.equal(t.cpu.pc, 0x50);
    assert.equal(mmu.mem[0xDFEE] | (mmu.mem[0xDFEF] << 8), 0x101); // returns after HALT
    assert.equal(mmu.io[0x0F], 0);
});

test('HALT with IME=0: wakes on IE&IF without dispatch and continues', () => {
    const { cpu, mmu } = mk([0x76, 0x3C]); // HALT; INC A
    mmu.ie = 0x01;
    cpu.step();
    assert.equal(cpu.halted, true);
    cpu.step(); cpu.step();
    mmu.io[0x0F] = 0x01;
    assert.equal(cpu.step(), 4); // wakes and executes INC A in the same step
    assert.equal(cpu.halted, false);
    assert.equal(cpu.a, 1);
    assert.equal(cpu.pc, 0x102);
    assert.equal(mmu.io[0x0F], 0x01); // not acknowledged
});

test('HALT is not entered when IF is set but IE masks it', () => {
    const { cpu, mmu } = mk([0x76, 0x3C]);
    mmu.ie = 0x00; mmu.io[0x0F] = 0x1F;
    cpu.step();
    assert.equal(cpu.halted, true);
    mmu.ie = 0x02;
    cpu.step();
    assert.equal(cpu.halted, false);
});

test('HALT bug: IME=0 with pending interrupt executes the next byte twice', () => {
    const { cpu, mmu } = mk([0x76, 0x3C, 0x00]); // HALT; INC A; NOP
    mmu.ie = 0x01; mmu.io[0x0F] = 0x01;
    cpu.step(); // HALT (does not halt)
    assert.equal(cpu.halted, false);
    cpu.step(); // INC A (PC not advanced)
    assert.equal(cpu.pc, 0x101);
    cpu.step(); // INC A again
    assert.equal(cpu.a, 2);
    assert.equal(cpu.pc, 0x102);
});

test('EI; HALT with an interrupt already pending: serviced at once, returns to the HALT', () => {
    // EI's delay makes HALT run with IME=0 (HALT bug); the dispatch then pushes the
    // address of the HALT itself (SameSuite interrupt/ei_delay_halt, Pan Docs "halt bug").
    const { cpu, mmu } = mk([0xFB, 0x76, 0x00]);
    mmu.ie = 0x01; mmu.io[0x0F] = 0x01;
    cpu.step();
    cpu.step();
    assert.equal(cpu.halted, false);
    assert.equal(cpu.ime, true);
    assert.equal(cpu.step(), 20);
    assert.equal(cpu.pc, 0x40);
    assert.equal(mmu.mem[0xDFEE] | (mmu.mem[0xDFEF] << 8), 0x101);
});

test('HALT with IME=1 and an interrupt pending at its decision services it, returning to the HALT', () => {
    const { cpu, mmu } = mk([0xFB, 0x00, 0x76, 0x00]); // EI; NOP; HALT
    cpu.step(); cpu.step(); // IME=1 now
    mmu.ie = 0x00; mmu.io[0x0F] = 0x01; // requested but masked by IE
    cpu.step();    // HALT really halts
    assert.equal(cpu.halted, true);
    mmu.ie = 0x01; // now pending, in the M-cycle after HALT's fetch, where HALT decides (Gambatte
    // HALT checks pendingIrqs after prefetching; SameBoy halt() advances 4 T first): no halt, no
    // wake M-cycle, a plain 5-M-cycle dispatch; it pushes the HALT's own address (SameBoy halt():
    // pc-- with IME set), so the HALT runs again after RETI
    assert.equal(cpu.step(), 20);
    assert.equal(cpu.pc, 0x40);
    assert.equal(mmu.mem[0xDFEE] | (mmu.mem[0xDFEF] << 8), 0x102);
});

// ---- STOP / CGB speed switch ----
test('STOP performs the CGB speed switch when armed and resets DIV', () => {
    const { cpu, mmu } = mk([0x10, 0x00, 0x10, 0x00]);
    let divResets = 0;
    mmu.cgbMode = true;
    mmu.ioHandler = { prepareSpeedSwitch: true, doubleSpeed: false, resetDiv() { divResets++; } };
    assert.equal(cpu.step(), 4);
    assert.equal(cpu.pc, 0x102);
    assert.equal(mmu.ioHandler.doubleSpeed, true);
    assert.equal(mmu.ioHandler.prepareSpeedSwitch, false);
    cpu.step(); // not armed: no switch
    assert.equal(mmu.ioHandler.doubleSpeed, true);
    assert.equal(divResets, 2);
    // DMG: no ioHandler at all is fine
    const t = mk([0x10, 0x00]);
    t.cpu.step();
    assert.equal(t.cpu.pc, 0x102);
});

// ---- Misc ----
test('LD (nn),SP and 16-bit immediates', () => {
    const { cpu, mmu } = mk([0x31, 0x34, 0x12, 0x08, 0x00, 0xC0]);
    assert.equal(cpu.step(), 12);
    assert.equal(cpu.sp, 0x1234);
    assert.equal(cpu.step(), 20);
    assert.equal(mmu.mem[0xC000], 0x34);
    assert.equal(mmu.mem[0xC001], 0x12);
});

test('SCF / CCF / CPL flags', () => {
    const { cpu } = mk([0x37, 0x3F, 0x3F, 0x2F]);
    cpu.f = Z | N | H;
    cpu.step(); assert.equal(cpu.f, Z | C);
    cpu.step(); assert.equal(cpu.f, Z);
    cpu.step(); assert.equal(cpu.f, Z | C);
    cpu.a = 0x5A;
    cpu.step(); assert.equal(cpu.a, 0xA5); assert.equal(cpu.f, Z | N | H | C);
});

test('save/load round trip; old savestates without new fields load', () => {
    const { cpu, mmu } = mk([0xFB, 0x76]);
    cpu.a = 0x12; cpu.f = 0xB0; cpu.setBC(0x3456); cpu.setDE(0x789A); cpu.setHL(0xBCDE);
    cpu.step(); // EI -> eiPending
    const s = JSON.parse(JSON.stringify(cpu.save()));
    const c2 = new CPU(mmu);
    c2.load(s);
    assert.deepEqual(c2.save(), cpu.save());
    assert.equal(c2.eiPending, true);
    assert.equal(c2.clock.t, 4);

    const old = { a: 1, f: 0xB0, b: 0, c: 0x13, d: 0, e: 0xD8, h: 1, l: 0x4D, sp: 0xFFFE, pc: 0x100, ime: true, halted: false };
    const c3 = new CPU(mmu);
    c3.load(old);
    assert.equal(c3.eiPending, false);
    assert.equal(c3.haltBug, false);
    assert.equal(c3.clock.t, 0);
    assert.equal(c3.getAF(), 0x01B0);
    assert.equal(c3.ime, true);
});

test('reset sets post-boot register values', () => {
    const { cpu } = mk();
    const log = console.log; console.log = () => {};
    try {
        cpu.reset(false);
        assert.deepEqual([cpu.getAF(), cpu.getBC(), cpu.getDE(), cpu.getHL(), cpu.sp, cpu.pc], [0x01B0, 0x0013, 0x00D8, 0x014D, 0xFFFE, 0x100]);
        cpu.reset(true);
        assert.equal(cpu.a, 0x11);
        assert.equal(cpu.clock.t, 0);
        assert.equal(cpu.halted, false);
    } finally { console.log = log; }
});

// ---- idle / illegal opcodes ----
test('idle(n) equals n/4 halted steps with no pending interrupt', () => {
    const a = mk([0x76, 0x00]); const b = mk([0x76, 0x00]);
    a.cpu.ime = b.cpu.ime = true; a.mmu.ie = b.mmu.ie = 0x04;
    a.cpu.step(); b.cpu.step();
    for (let i = 0; i < 25; i++) assert.equal(a.cpu.step(), 4);
    assert.equal(b.cpu.idle(100), 100);
    assert.equal(b.cpu.ticks, a.cpu.ticks);
    assert.equal(b.cpu.halted, true);
    assert.equal(b.cpu.pc, a.cpu.pc);
    // wakes up normally afterwards
    b.mmu.io[0x0F] = 0x04;
    assert.equal(b.cpu.step(), 24);    // timer wake: one extra M-cycle
    assert.equal(b.cpu.pc, 0x50);
});

test('illegal opcodes lock the CPU until reset()', () => {
    for (const op of [0xD3, 0xDB, 0xDD, 0xE3, 0xE4, 0xEB, 0xEC, 0xED, 0xF4, 0xFC, 0xFD]) {
        const { cpu, mmu } = mk([op, 0x3C, 0x3C]);
        assert.equal(cpu.step(), 4, op.toString(16));
        assert.equal(cpu.locked, true);
        const pc = cpu.pc, a = cpu.a, t = cpu.ticks;
        cpu.ime = true; mmu.ie = 0x1F; mmu.io[0x0F] = 0x1F; // even interrupts do not wake it
        for (let i = 0; i < 10; i++) assert.equal(cpu.step(), 4);
        assert.equal(cpu.pc, pc);
        assert.equal(cpu.a, a);
        assert.equal(cpu.ticks, t + 40);
        // savestate keeps the lock
        const c2 = new CPU(mmu); c2.load(JSON.parse(JSON.stringify(cpu.save())));
        assert.equal(c2.locked, true);
        assert.equal(c2.step(), 4);
        assert.equal(c2.pc, pc);
        const log = console.log; console.log = () => { };
        cpu.reset(); console.log = log;
        assert.equal(cpu.locked, false);
    }
});

// ---- M-cycle bus timing (cpu.attachBus) ----
// Code and stack live in 8000-9FFF, where every access syncs the peripherals first, so the
// mock PPU's clock at each access is the exact time of that access. Times are relative to
// the first opcode fetch.
function mkBus(bytes, org = 0x8000) {
    const { cpu, mmu } = mk(bytes, org);
    mmu.dmaState = 0;
    const ppu = { t: 0, step(c) { this.t += c; }, tick(c) { this.t += c; } };
    const apu = { step() {} };
    const io = { doubleSpeed: false, updateTimers() {}, ackIrq() {} };
    const log = [];
    const rb = mmu.readByte.bind(mmu), wb = mmu.writeByte.bind(mmu);
    mmu.readByte = (a) => { log.push(['r', a, ppu.t]); return rb(a); };
    mmu.writeByte = (a, v) => { log.push(['w', a, ppu.t]); wb(a, v); };
    cpu.attachBus({ ppu, apu, io });
    cpu.sp = 0x9F00;
    const rel = () => log.map(([k, a, t]) => [k, a, t - log[0][2]]);
    return { cpu, mmu, ppu, log, rel };
}

test('DMG OAM bug hooks: IDU and FE00-FEFF accesses report to the PPU at the right M-cycle', () => {
    // kinds: 0 = write (also IDU), 1 = read, 2 = read during increment/decrement
    const cases = [
        { code: [0x13], de: 0xFE00, calls: [[0, 4]] },                 // INC DE
        { code: [0x1B], de: 0xFE00, calls: [[0, 4]] },                 // DEC DE
        { code: [0x13], de: 0xFDFF, calls: [] },                       // value outside FExx
        { code: [0x1B], de: 0xFF00, calls: [] },
        { code: [0x33], sp: 0xFEFF, calls: [[0, 4]] },                 // INC SP
        { code: [0x2A], hl: 0xFE10, calls: [[2, 4]] },                 // LD A,(HL+)
        { code: [0x3A], hl: 0xFE10, calls: [[2, 4]] },                 // LD A,(HL-)
        { code: [0x22], hl: 0xFE10, calls: [[0, 4]] },                 // LD (HL+),A: one write
        { code: [0xC1], sp: 0xFEF0, calls: [[2, 4], [1, 8]] },         // POP: read+inc, read
        { code: [0xC1], sp: 0xFDFF, calls: [[1, 8]] },
        { code: [0xC5], sp: 0xFE10, calls: [[0, 4], [0, 8], [0, 12]] }, // PUSH: IDU, 2 writes
        { code: [0x09], hl: 0xFE00, calls: [] },                       // ADD HL,BC: no IDU
    ];
    for (const c of cases) {
        const { cpu, ppu } = mkBus(c.code);
        const calls = [];
        let t0 = null;
        const step = ppu.step.bind(ppu);
        ppu.step = (n) => { if (t0 === null) t0 = ppu.t; step(n); };
        ppu.oamBug = (k) => calls.push([k, ppu.t - t0]);
        if (c.de !== undefined) { cpu.d = c.de >> 8; cpu.e = c.de & 0xFF; }
        if (c.hl !== undefined) { cpu.h = c.hl >> 8; cpu.l = c.hl & 0xFF; }
        if (c.sp !== undefined) cpu.sp = c.sp;
        cpu.b = 0x12; cpu.c = 0x34;
        cpu.step();
        assert.deepEqual(calls, c.calls, c.code.join(','));
    }
});

test('bus timing: CALL nn reads, internal delay, then pushes high then low', () => {
    const { cpu, rel } = mkBus([0xCD, 0x00, 0x90]);
    assert.equal(cpu.step(), 24);
    assert.deepEqual(rel(), [
        ['r', 0x8000, 0], ['r', 0x8001, 4], ['r', 0x8002, 8],
        ['w', 0x9EFF, 16], ['w', 0x9EFE, 20],
    ]);
});

test('bus timing: PUSH, POP, RET, INC (HL), LD (nn),A and JR access order', () => {
    const cases = [
        { code: [0xC5], cycles: 16, acc: [['r', 0x8000, 0], ['w', 0x9EFF, 8], ['w', 0x9EFE, 12]] },
        { code: [0xC1], cycles: 12, acc: [['r', 0x8000, 0], ['r', 0x9F00, 4], ['r', 0x9F01, 8]] },
        { code: [0xC9], cycles: 16, acc: [['r', 0x8000, 0], ['r', 0x9F00, 4], ['r', 0x9F01, 8]] },
        { code: [0x34], cycles: 12, acc: [['r', 0x8000, 0], ['r', 0x9000, 4], ['w', 0x9000, 8]], hl: 0x9000 },
        { code: [0xCB, 0xC6], cycles: 16, acc: [['r', 0x8000, 0], ['r', 0x8001, 4], ['r', 0x9000, 8], ['w', 0x9000, 12]], hl: 0x9000 },
        { code: [0xEA, 0x34, 0x92], cycles: 16, acc: [['r', 0x8000, 0], ['r', 0x8001, 4], ['r', 0x8002, 8], ['w', 0x9234, 12]] },
        { code: [0x18, 0x05], cycles: 12, acc: [['r', 0x8000, 0], ['r', 0x8001, 4]] },
    ];
    for (const c of cases) {
        const { cpu, rel } = mkBus(c.code);
        if (c.hl) { cpu.h = c.hl >> 8; cpu.l = c.hl & 0xFF; }
        assert.equal(cpu.step(), c.cycles, c.code.join(','));
        assert.deepEqual(rel(), c.acc, c.code.join(','));
    }
});

test('bus timing: peripherals advance by exactly the cycles step() returns, the next fetch prepaid', () => {
    const { cpu, ppu, log } = mkBus([0x00, 0xC5, 0x00, 0x00]);
    let total = 0;
    for (let i = 0; i < 3; i++) total += cpu.step();
    assert.equal(total, 4 + 16 + 4);
    assert.equal(ppu.t, total);
    // the peripherals were already advanced through the next opcode fetch M-cycle at the
    // end of the previous step (interrupts are sampled there), so the fetch needs no sync
    const before = ppu.t;
    cpu.step();
    assert.equal(log[log.length - 1][2], before);
    assert.equal(ppu.t, before + 4);
});

test('interrupt dispatch: 5 M-cycles, PC pushed high then low, IF bit cleared', () => {
    const { cpu, mmu, rel, log } = mkBus([0x00]);
    cpu.ime = true; mmu.ie = 0x04; mmu.io[0x0F] = 0x04;
    log.push(['x', 0, 0]); log.length = 0;
    assert.equal(cpu.step(), 20);
    assert.equal(cpu.pc, 0x50);
    assert.equal(mmu.io[0x0F], 0);
    assert.equal(cpu.ime, false);
    const acc = rel().filter(([k]) => k === 'w');
    assert.deepEqual(acc.map(([k, a]) => [k, a]), [['w', 0x9EFF], ['w', 0x9EFE]]);
    assert.equal(acc[1][2] - acc[0][2], 4);
});

test('interrupt dispatch: pushing PC high into IE can cancel it (ie_push): PC=0000', () => {
    const { cpu, mmu } = mkBus([0x00]);
    cpu.sp = 0x0000;                  // the high byte of PC (0x80) lands in IE at FFFF
    cpu.ime = true; mmu.ie = 0x01; mmu.io[0x0F] = 0x01;
    assert.equal(cpu.step(), 20);
    assert.equal(cpu.pc, 0x0000);
    assert.equal(mmu.ie, 0x80);
    assert.equal(mmu.io[0x0F], 0x01); // not acknowledged
});

test('bus attached: HALT exit and idle() advance the peripherals by the cycles returned', () => {
    const { cpu, mmu, ppu } = mkBus([0x76, 0x00]);
    const start = ppu.t;
    let total = cpu.step();           // HALT
    total += cpu.idle(400);
    for (let i = 0; i < 3; i++) total += cpu.step();
    assert.equal(ppu.t - start, total);
    mmu.ie = 1; mmu.io[0x0F] = 1;     // IME=0: wake and run the next instruction
    total += cpu.step();
    assert.equal(cpu.pc, 0x8002);
    assert.equal(ppu.t - start, total);
});

// ---- T-cycle placement of the observable events ----
// A mock timer that raises IF bit 2 when its clock reaches `at` (T-cycles of the counter
// clock since attachBus). The CPU's clock at the instruction boundary is the peripheral
// clock minus the LOOKAHEAD of the prepaid opcode fetch.
function mkIrqBus(bytes, at) {
    const { cpu, mmu } = mk(bytes);
    mmu.dmaState = 0;
    const ppu = { step() {}, tick() {} };
    const apu = { step() {} };
    const io = { t: 0, doubleSpeed: false, ackIrq() {}, updateTimers(c) { this.t += c; if (this.t >= at) mmu.io[0x0F] |= 4; } };
    cpu.attachBus({ ppu, apu, io });
    return { cpu, mmu, io };
}

test('T-cycles: IF is sampled at T4 of the opcode-fetch M-cycle (EI delay included)', () => {
    // NOPs from 0100; the fetch M-cycle of the k-th instruction (k = 0, 1, ...) ends at T = 4k.
    // An IF raised at T in (4(k-1), 4k] is dispatched instead of instruction k.
    for (let at = 1; at <= 21; at++) {
        const { cpu, mmu } = mkIrqBus(new Array(16).fill(0x00), at);
        cpu.ime = true; mmu.ie = 0x04;
        let n = 0;
        while (cpu.pc !== 0x50 && n < 20) { cpu.step(); n++; }
        assert.equal(n - 1, Math.ceil(at / 4), `IF at T${at}`);
    }
    // EI: the instruction after EI still runs; the sample at the fetch after it dispatches
    for (const at of [1, 4, 5, 8, 9, 13]) {
        const { cpu, mmu } = mkIrqBus([0xFB, 0x00, 0x00, 0x00, 0x00], at);
        mmu.ie = 0x04;
        let pcs = [];
        while (cpu.pc !== 0x50 && pcs.length < 10) { pcs.push(cpu.pc); cpu.step(); }
        // EI fetch T0..4, NOP fetch ..8; IME is 1 from the fetch at T8 on
        assert.deepEqual(pcs.slice(0, 2), [0x100, 0x101], `IF at T${at}`);
        assert.equal(pcs.length, Math.max(2, Math.ceil(at / 4)) + 1, `IF at T${at}`);
    }
});

test('T-cycles: HALT wakes at the first T4 sample after IF rises; HALT bug with IF already set', () => {
    for (let at = 5; at <= 16; at++) {
        const { cpu, mmu, io } = mkIrqBus([0x76, 0x3C, 0x00], at); // HALT; INC A (IME=0)
        mmu.ie = 0x04;
        let t = 0;
        t += cpu.step();                                     // HALT (fetch at T0..4)
        while (cpu.halted) t += cpu.step();
        // halted M-cycle k samples IF at T = 4k; the first one that sees it is also the
        // fetch of INC A, so HALT + halted cycles + INC A take 4 * ceil(at / 4) + 4
        assert.equal(t, 4 * Math.ceil(at / 4) + 4 + 4, `IF at T${at}`); // + the timer wake M-cycle
        assert.equal(cpu.a, 1);
        assert.ok(io.t >= at);
    }
    // HALT bug: IF & IE already set with IME=0 when HALT executes: the next byte is read twice
    const { cpu, mmu } = mkIrqBus([0x76, 0x3C, 0x00], 0);
    mmu.ie = 0x04; mmu.io[0x0F] = 0x04;
    cpu.step(); cpu.step(); cpu.step();
    assert.equal(cpu.a, 2);
    assert.equal(cpu.pc, 0x102);
});

test('T-cycles: CGB speed switch: the CPU waits 0x20000 T-cycles from the operand read, the rest runs', () => {
    // Gambatte Memory::stop / SameBoy speed_switch_halt_countdown (see CPU.speedSwitch): the next
    // opcode fetch comes SPEED_SWITCH_T T-cycles after the operand read; DIV is reset at the
    // operand read, the timer and the APU frame sequencer keep running (AGE spsw-tima, spsw-div).
    const { cpu, mmu } = mk([0x10, 0x00, 0x10, 0x00]);
    mmu.dmaState = 0; mmu.cgbMode = true;
    const ppu = { t: 0, step(c) { this.t += c; }, tick(c) { this.t += io.doubleSpeed ? c / 2 : c; } }; // CPU T-cycles in, dots counted
    const apu = { t: 0, divStopped: false, stopped: 0, step(c) { this.t += c; if (this.divStopped) this.stopped += c; } };
    const io = { t: 0, doubleSpeed: false, ackIrq() {}, prepareSpeedSwitch: true, resets: 0,
        updateTimers(c) { this.t += c; }, resetDiv() { this.resets++; } };
    mmu.ioHandler = io;
    cpu.attachBus({ ppu, apu, io });
    const n = cpu.step();
    assert.equal(n, 4 + SPEED_SWITCH_T);   // opcode fetch, then operand read .. next fetch
    assert.equal(SPEED_SWITCH_T, 0x20000 + 4);
    assert.equal(cpu.pc, 0x102);           // the operand byte is skipped
    assert.equal(io.doubleSpeed, true);
    assert.equal(io.resets, 1);
    assert.equal(io.t, n);                 // DIV/timer/serial run on
    cpu.flushApu();
    assert.equal(apu.stopped, 0);          // nothing is stopped
    // no switch armed: plain STOP, no wait
    assert.equal(cpu.step(), 4);
});
test('T-cycles: an OAM DMA in flight redirects CPU accesses on its bus (bus conflict)', () => {
    const { cpu, mmu } = mk([0x1A, 0x12]);               // LD A,(DE); LD (DE),A
    mmu.dmaState = 1; mmu.dmaActive = true;
    let steps = 0;
    mmu.stepDma = () => { steps++; };
    mmu.stepOamDma = () => { steps++; };
    mmu.dmaBusAddr = (a) => (a < 0xFE00 && a !== 0x100 && a !== 0x101 ? 0xC042 : a);
    mmu.dmaConflictRead = (a) => mmu.readByte(mmu.dmaBusAddr(a));
    mmu.dmaConflictWrite = (a, v) => mmu.writeByte(mmu.dmaBusAddr(a), v);
    mmu.mem[0xC042] = 0x99; mmu.mem[0xC000] = 0x11;
    cpu.attachBus({ ppu: { step() {}, tick() {} }, apu: { step() {} }, io: { doubleSpeed: false, updateTimers() {}, ackIrq() {} } });
    cpu.d = 0xC0; cpu.e = 0x00;
    cpu.step();
    assert.equal(cpu.a, 0x99);                           // read reached the DMA's address
    assert.ok(steps > 0);                                // the DMA was synced before the access
    cpu.a = 0x55;
    cpu.step();
    assert.equal(mmu.mem[0xC042], 0x55);                 // so did the write
    assert.equal(mmu.mem[0xC000], 0x11);
});

test('T-cycles: OAM DMA pauses in HALT up to the dispatch or fetch after the wake, extra M-cycle included', () => {
    // Gambatte Memory::halt: updateOamDma(cc + 4) (HALT's decision M-cycle runs), then nothing is
    // copied while halted; intevent_interrupts: cc += 4 * extra, updateOamDma(cc) still halted.
    // DMG, IME=0, three halted steps, then IF: STAT (no wake M-cycle here: no PPU timing) or
    // timer (one wake M-cycle). Paused: the halted M-cycles after the decision and the wake M-cycle.
    for (const [irq, wake, paused] of [[0x02, 4, 2], [0x04, 8, 3]]) {
        const { cpu, mmu } = mk([0x76, 0x00, 0x00]); // HALT; NOP
        let copied = 0;
        Object.assign(mmu, { dmaState: 1, dmaStart: 0, dmaActive: true, hdmaRun: false, hdmaStall: 0 });
        mmu.stepOamDma = (n) => { copied += n; };
        mmu.stepDma = mmu.stepOamDma;
        mmu.dmaConflictRead = (a) => mmu.readByte(a);
        cpu.attachBus({ ppu: { step() {}, tick() {} }, apu: { step() {} }, io: { doubleSpeed: false, updateTimers() {}, ackIrq() {} } });
        mmu.ie = irq;
        let t = cpu.step();                  // HALT; its decision M-cycle (prepaid) still copies
        for (let i = 0; i < 3; i++) t += cpu.step();
        assert.equal(cpu.halted, true);
        mmu.io[0x0F] = irq;
        t += cpu.step();                     // wake (+ extra M-cycle), NOP
        assert.equal(cpu.halted, false);
        assert.equal(t, 4 + 12 + wake, `IF ${irq}`);
        assert.equal(copied, t / 4 - paused, `IF ${irq}`);
    }
});

test('HALT with the OAM DMA end step pending: completed at the first halted step, other DMAs stay frozen', () => {
    // Gambatte Memory::halt: updateOamDma(cc + 4) runs pos 160 -> endOamDma before intreq_.halt() freezes
    // the DMA (oamdma_late_halt_stat_2). Byte 159 copied (dmaIndex 160): released; bytes left: unchanged.
    for (const [index, viaIdle, active, left] of [[160, false, false, 160], [160, true, false, 160], [150, false, true, 150], [150, true, true, 150]]) {
        const { cpu, mmu } = mk([0x76, 0x00, 0x00]); // HALT; NOP (IME=0, nothing enabled)
        mmu.stepOamDma = (n) => {
            for (; n > 0 && mmu.dmaActive; n--) { if (mmu.dmaIndex < 160) mmu.dmaIndex++; else mmu.dmaActive = false; }
        };
        mmu.stepDma = mmu.stepOamDma;
        mmu.dmaConflictRead = (a) => mmu.readByte(a);
        cpu.attachBus({ ppu: { step() {}, tick() {} }, apu: { step() {} }, io: { doubleSpeed: false, updateTimers() {}, ackIrq() {} } });
        cpu.step();                          // HALT (no DMA yet)
        assert.equal(cpu.halted, true);
        Object.assign(mmu, { dmaState: 1, dmaStart: 0, dmaActive: true, dmaIndex: index, hdmaRun: false, hdmaStall: 0 });
        if (viaIdle) cpu.idle(12); else for (let i = 0; i < 3; i++) cpu.step();
        assert.equal(cpu.halted, true);
        assert.equal(mmu.dmaActive, active, `dmaIndex ${index}${viaIdle ? ' (idle)' : ''}`);
        assert.equal(mmu.dmaIndex, left);
    }
});

test('DMG HALT: a request in the first halted M-cycle after the decision wakes with the extra M-cycle', () => {
    // Gambatte HALT: cc += 4 + 4 * !isCgb(); SameBoy just_halted samples before the step as on CGB.
    // STAT here has no wake M-cycle otherwise (no PPU timing). idle(4) leaves the same phase.
    for (const [halted, viaIdle, wake] of [[1, false, 8], [1, true, 8], [2, false, 4], [3, false, 4]]) {
        const { cpu, mmu } = mk([0x76, 0x00, 0x00]); // HALT; NOP (IME=0)
        mmu.ie = 0x02;
        cpu.step();
        if (viaIdle) cpu.idle(4 * halted); else for (let i = 0; i < halted; i++) cpu.step();
        assert.equal(cpu.halted, true);
        mmu.io[0x0F] = 0x02;
        assert.equal(cpu.step(), wake, `${halted} halted M-cycle(s)${viaIdle ? ' (idle)' : ''}`);
        assert.equal(cpu.pc, 0x102);
    }
});

test('HALT phase in savestates: justHalted is a number, older boolean states load as the decision M-cycle', () => {
    const { cpu, mmu } = mk([0x76, 0x00]);
    mmu.ie = 0x02;
    cpu.step(); cpu.step();                        // HALT, decision M-cycle: now the first halted M-cycle
    const s = JSON.parse(JSON.stringify(cpu.save()));
    assert.equal(s.justHalted, 1);
    const { cpu: c2 } = mk();
    c2.load(s);
    assert.equal(c2.justHalted, 1);
    c2.load({ ...s, justHalted: true });
    assert.equal(c2.justHalted, 2);
    c2.load({ ...s, justHalted: false });
    assert.equal(c2.justHalted, 0);
    const { justHalted, ...old } = s;
    c2.load(old);
    assert.equal(c2.justHalted, 0);
});

test('HALT wake with a withdrawn HBlank DMA block: the latched opcode runs before the dispatch', () => {
    // Gambatte intevent_dma: setMinIntTime(cc), cc -= 4 after the copy; the opcode after HALT runs
    // with PC not advanced, then the dispatch pushes the address after HALT (CPU.wakeHdma).
    const { cpu, mmu } = mk([0x76, 0x3C, 0x00]);     // HALT; INC A; NOP
    let copies = 0;
    Object.assign(mmu, { dmaState: 0, hdmaActive: true, unhaltHdma: () => { copies++; return true; } });
    cpu.attachBus({ ppu: { step() {}, tick() {} }, apu: { step() {} }, io: { doubleSpeed: false, updateTimers() {}, ackIrq() {} } });
    cpu.ime = true; mmu.ie = 0x04;
    cpu.step(); cpu.step(); cpu.step();
    assert.equal(cpu.halted, true);
    mmu.io[0x0F] = 0x04;
    cpu.step();                                      // wake: block copied, INC A runs, no dispatch
    assert.equal(copies, 1);
    assert.deepEqual([cpu.a, cpu.pc, cpu.ime], [1, 0x101, true]);
    cpu.step();                                      // now the dispatch
    assert.equal(cpu.pc, 0x50);
    assert.equal(mmu.mem[cpu.sp] | (mmu.mem[cpu.sp + 1] << 8), 0x101);
    // without a withdrawn block (unhaltHdma false) the wake dispatches at once
    const b = mk([0x76, 0x3C, 0x00]);
    Object.assign(b.mmu, { dmaState: 0, hdmaActive: true, unhaltHdma: () => false });
    b.cpu.attachBus({ ppu: { step() {}, tick() {} }, apu: { step() {} }, io: { doubleSpeed: false, updateTimers() {}, ackIrq() {} } });
    b.cpu.ime = true; b.mmu.ie = 0x04;
    b.cpu.step(); b.cpu.step();
    b.mmu.io[0x0F] = 0x04;
    b.cpu.step();
    assert.deepEqual([b.cpu.a, b.cpu.pc], [0, 0x50]);
});

test('reset(): DMG, CGB-mode cart and DMG cart on CGB hardware', () => {
    const log = console.log; console.log = () => {};
    const { cpu } = mk();
    cpu.reset(false);
    assert.deepEqual([cpu.a, cpu.d, cpu.e, cpu.h, cpu.l], [0x01, 0x00, 0xD8, 0x01, 0x4D]);
    cpu.reset(true);
    assert.deepEqual([cpu.a, cpu.d, cpu.e, cpu.h, cpu.l], [0x11, 0xFF, 0x56, 0x00, 0x0D]);
    cpu.reset(true, false);
    assert.deepEqual([cpu.a, cpu.f, cpu.b, cpu.c, cpu.d, cpu.e, cpu.h, cpu.l], [0x11, 0x80, 0, 0, 0x00, 0x08, 0x00, 0x7C]);
    console.log = log;
});

test('sgbModel: the SGB / SGB2 boot ROM hand-over (Pan Docs: A $01 / $FF, F 0, BC $0014, DE 0, HL $C060)', () => {
    const log = console.log; console.log = () => {};
    const { cpu, mmu } = mk();
    assert.equal(mmu.sgbModel, undefined, 'a bare bus has no model: DMG values');
    cpu.reset(false);
    assert.deepEqual([cpu.a, cpu.f, cpu.b, cpu.c, cpu.d, cpu.e, cpu.h, cpu.l], [0x01, 0xB0, 0x00, 0x13, 0x00, 0xD8, 0x01, 0x4D]);
    mmu.sgbModel = 'sgb';
    cpu.reset(false);
    assert.deepEqual([cpu.a, cpu.f, cpu.b, cpu.c, cpu.d, cpu.e, cpu.h, cpu.l, cpu.sp, cpu.pc], [0x01, 0x00, 0x00, 0x14, 0x00, 0x00, 0xC0, 0x60, 0xFFFE, 0x0100]);
    mmu.sgbModel = 'sgb2';
    cpu.reset(false);
    assert.deepEqual([cpu.a, cpu.f, cpu.b, cpu.c, cpu.d, cpu.e, cpu.h, cpu.l], [0xFF, 0x00, 0x00, 0x14, 0x00, 0x00, 0xC0, 0x60]);
    cpu.reset(true, true); // CGB hardware is not an SGB: the model only applies to DMG-class hardware
    assert.equal(cpu.a, 0x11);
    console.log = log;
});

test('gbaMode: the AGB boot ROM hand-over (B one more, flags of that INC B), kept across reset, in states', () => {
    const log = console.log; console.log = () => {};
    const { cpu } = mk();
    assert.equal(cpu.gbaMode, false, 'off by default');
    cpu.gbaMode = true;
    cpu.reset(true);
    assert.deepEqual([cpu.a, cpu.f, cpu.b, cpu.c, cpu.d, cpu.e, cpu.h, cpu.l], [0x11, 0x00, 0x01, 0, 0xFF, 0x56, 0x00, 0x0D]);
    cpu.reset(true, false); // DMG cartridge: compatibility mode
    assert.deepEqual([cpu.a, cpu.f, cpu.b, cpu.c, cpu.d, cpu.e, cpu.h, cpu.l], [0x11, 0x00, 0x01, 0, 0x00, 0x08, 0x00, 0x7C]);
    cpu.reset(false); // no effect on DMG hardware
    assert.deepEqual([cpu.a, cpu.f, cpu.b, cpu.c], [0x01, 0xB0, 0x00, 0x13]);
    assert.equal(cpu.gbaMode, true, 'a hardware setting: reset() keeps it');
    const s = cpu.save();
    assert.equal(s.gbaMode, true);
    const { cpu: c2 } = mk();
    c2.load(s);
    assert.equal(c2.gbaMode, true);
    delete s.gbaMode; // older state
    c2.load(s);
    assert.equal(c2.gbaMode, false);
    console.log = log;
});
