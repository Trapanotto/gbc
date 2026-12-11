// Debugger logic (js/debugger.js): disassembler, side-effect-free memory views, breakpoints,
// watchpoints, step over / out, trace buffer and persistence. Synthetic ROMs only, no DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';

if (!globalThis.document) {
    const ctx = { fillRect() {}, putImageData() {}, fillStyle: '' };
    globalThis.document = { getElementById: (id) => (id === 'screen' ? { getContext: () => ctx } : null), addEventListener() {}, querySelector: () => null };
}
if (!globalThis.ImageData) {
    globalThis.ImageData = class { constructor(w, h) { this.width = w; this.height = h; this.data = new Uint8ClampedArray(w * h * 4); } };
}

const { CPU } = await import('../js/cpu.js');
const { MMU } = await import('../js/mmu.js');
const { PPU } = await import('../js/ppu.js');
const { APU } = await import('../js/apu.js');
const { IO } = await import('../js/io.js');
const { SGB } = await import('../js/sgb.js');
const D = await import('../js/debugger.js');
const { Debugger, disassemble, instrLength, peek, compileCondition, renderTiles, renderMap, renderSprites, oamEntries } = D;

// ---- machine ---------------------------------------------------------------

function machine(rom) {
    const mmu = new MMU(), cpu = new CPU(mmu), ppu = new PPU(mmu), apu = new APU();
    mmu.verbose = false;
    const sgb = new SGB(ppu);
    const io = new IO(cpu, mmu, sgb);
    mmu.attachPPU(ppu); mmu.attachIO(io); mmu.attachAPU(apu);
    cpu.attachBus({ ppu, apu, io });
    mmu.loadRom(rom);
    cpu.reset(mmu.cgbHardware, mmu.cgbMode); ppu.reset(); apu.reset(); io.reset();
    return { mmu, cpu, ppu, apu, io };
}

function header(rom, type = 0x00, size = 0x00) {
    const title = 'DBGTEST';
    for (let i = 0; i < title.length; i++) rom[0x134 + i] = title.charCodeAt(i);
    rom[0x147] = type;
    rom[0x148] = size;
    let sum = 0;
    for (let i = 0x134; i <= 0x14C; i++) sum = (sum - rom[i] - 1) & 0xFF;
    rom[0x14D] = sum;
}

// 0150: ld sp,DFFE; call 0200; ld a,12; ld (C000),a; ld a,(C001); jr -2
// 0200: ld b,3; L: call 0210; dec b; jr nz,L; ret      0210: nop; ld hl,C002; ld (hl),b; ret
function programRom() {
    const rom = new Uint8Array(0x8000);
    rom.set([0x00, 0xC3, 0x50, 0x01], 0x100);
    rom.set([0x31, 0xFE, 0xDF, 0xCD, 0x00, 0x02, 0x3E, 0x12, 0xEA, 0x00, 0xC0, 0xFA, 0x01, 0xC0, 0x18, 0xFE], 0x150);
    rom.set([0x06, 0x03, 0xCD, 0x10, 0x02, 0x05, 0x20, 0xFA, 0xC9], 0x200);
    rom.set([0x00, 0x21, 0x02, 0xC0, 0x70, 0xC9], 0x210);
    header(rom);
    return rom;
}

function setup(rom = programRom()) {
    const m = machine(rom);
    const dbg = new Debugger(m, null);
    dbg.onRomLoaded();
    dbg.setActive(true);
    return { ...m, dbg };
}

// ---- disassembler ----------------------------------------------------------

test('instruction lengths of all 512 opcodes', () => {
    const rows = [
        '1311112131111121', '2311112121111121', '2311112121111121', '2311112121111121',
        '1111111111111111', '1111111111111111', '1111111111111111', '1111111111111111',
        '1111111111111111', '1111111111111111', '1111111111111111', '1111111111111111',
        '1133312111323321', '1131312111313121', '2111112121311121', '2111112121311121',
    ];
    const read = (bytes) => (a) => bytes[a] | 0;
    for (let op = 0; op < 256; op++) {
        const want = Number(rows[op >> 4][op & 15]);
        assert.equal(instrLength(op), want, 'instrLength ' + op.toString(16));
        const d = disassemble(read([op, 0x12, 0x34]), 0);
        // the illegal opcodes decode as one-byte "DB"
        assert.equal(d.len, want, 'disassemble len ' + op.toString(16));
        assert.equal(d.bytes.length, d.len);
        // 0xCB: the prefix itself is covered by the CB table below
        if (op !== 0xCB) assert.ok(d.text.length > 0);
    }
    for (let cb = 0; cb < 256; cb++) {
        const d = disassemble(read([0xCB, cb]), 0);
        assert.equal(d.len, 2, 'CB ' + cb.toString(16));
        assert.deepEqual(d.bytes, [0xCB, cb]);
    }
});

test('mnemonics, operands and jump targets', () => {
    const dis = (bytes, addr = 0x100) => {
        const mem = new Map();
        bytes.forEach((b, i) => mem.set(addr + i, b));
        return disassemble((a) => mem.get(a) | 0, addr);
    };
    assert.equal(dis([0x00]).text, 'NOP');
    assert.equal(dis([0x21, 0x02, 0xC0]).text, 'LD HL,$C002');
    assert.equal(dis([0x08, 0x34, 0x12]).text, 'LD ($1234),SP');
    assert.equal(dis([0x76]).text, 'HALT');
    assert.equal(dis([0x41]).text, 'LD B,C');
    assert.equal(dis([0x7E]).text, 'LD A,(HL)');
    assert.equal(dis([0x86]).text, 'ADD A,(HL)');
    assert.equal(dis([0x97]).text, 'SUB A');
    assert.equal(dis([0xFE, 0xFF]).text, 'CP $FF');
    assert.equal(dis([0xE0, 0x40]).text, 'LDH ($FF40),A');
    assert.equal(dis([0xF0, 0x44]).text, 'LDH A,($FF44)');
    assert.equal(dis([0xE2]).text, 'LD (C),A');
    assert.equal(dis([0x22]).text, 'LD (HL+),A');
    assert.equal(dis([0x3A]).text, 'LD A,(HL-)');
    assert.equal(dis([0xE8, 0xFE]).text, 'ADD SP,-2');
    assert.equal(dis([0xF8, 0x05]).text, 'LD HL,SP+5');
    assert.equal(dis([0xE9]).text, 'JP HL');
    assert.equal(dis([0xFA, 0x00, 0xC0]).text, 'LD A,($C000)');
    assert.equal(dis([0xCB, 0x7C]).text, 'BIT 7,H');
    assert.equal(dis([0xCB, 0x36]).text, 'SWAP (HL)');
    assert.equal(dis([0xCB, 0x11]).text, 'RL C');
    assert.equal(dis([0xCB, 0x86]).text, 'RES 0,(HL)');
    assert.equal(dis([0xCB, 0xFF]).text, 'SET 7,A');
    assert.equal(dis([0xD3]).text, 'DB $D3');
    assert.equal(dis([0xD3]).kind, 'illegal');
    assert.equal(dis([0xFF]).text, 'RST $38');
    // relative jumps: target = address + 2 + signed offset (wrapping)
    let d = dis([0x18, 0xFE], 0x015E);
    assert.equal(d.text, 'JR $015E'); assert.equal(d.target, 0x015E); assert.equal(d.kind, 'jr'); assert.equal(d.cond, false);
    d = dis([0x20, 0x05], 0x0200);
    assert.equal(d.text, 'JR NZ,$0207'); assert.equal(d.target, 0x0207); assert.equal(d.cond, true);
    d = dis([0x38, 0x80], 0x0010);
    assert.equal(d.target, (0x0010 + 2 - 128) & 0xFFFF);
    d = dis([0x18, 0x7F], 0xFFF0);
    assert.equal(d.target, (0xFFF0 + 2 + 127) & 0xFFFF);
    // flow kinds
    d = dis([0xCD, 0x10, 0x02]); assert.equal(d.kind, 'call'); assert.equal(d.target, 0x0210);
    d = dis([0xC4, 0x10, 0x02]); assert.equal(d.kind, 'call'); assert.equal(d.cond, true);
    d = dis([0xC3, 0x50, 0x01]); assert.equal(d.kind, 'jp'); assert.equal(d.target, 0x150);
    d = dis([0xCF]); assert.equal(d.kind, 'rst'); assert.equal(d.target, 8);
    assert.equal(dis([0xC9]).kind, 'ret');
    assert.equal(dis([0xD9]).kind, 'reti');
    assert.equal(dis([0xC8]).cond, true);
});

// ---- side-effect-free memory ----------------------------------------------

test('peek and disassembly never call the bus read functions and follow banking', () => {
    const rom = new Uint8Array(0x10000); // 4 banks, MBC1
    header(rom, 0x01, 0x01);
    rom.set([0x3E, 0x01, 0xC9], 0x4000);   // bank 1 @4000: ld a,1; ret
    rom.set([0x3E, 0x02, 0xC9], 0x8000);   // bank 2 @4000
    rom.set([0x3E, 0x03, 0xC9], 0xC000);   // bank 3 @4000
    const m = setup(rom);
    const { mmu, dbg } = m;
    assert.equal(dbg.disasmAt(0x4000).text, 'LD A,$01');
    mmu.writeByte(0x2000, 2);
    assert.equal(dbg.disasmAt(0x4000).text, 'LD A,$02');
    assert.equal(dbg.disasmWindow(0x4000, 0, 2)[0].bank, 2);
    mmu.writeByte(0x2000, 3);
    assert.equal(dbg.disasmAt(0x4000).text, 'LD A,$03');

    const origR = mmu.readByte, origW = mmu.writeByte;
    mmu.readByte = () => { throw new Error('readByte used'); };
    mmu.writeByte = () => { throw new Error('writeByte used'); };
    try {
        for (let a = 0; a < 0x10000; a++) peek(mmu, a);
        dbg.disasmWindow(0x4001, 6, 12);
        dbg.stackWords(8);
        dbg.traceText();
    } finally { mmu.readByte = origR; mmu.writeByte = origW; }
});

test('peek ignores PPU blocking and does not disturb I/O state', () => {
    const m = setup();
    const { mmu, ppu, io } = m;
    mmu.vram[0x10] = 0xAB;
    ppu.mode = 3; // VRAM is blocked for the CPU while the PPU draws
    assert.equal(peek(mmu, 0x8010), 0xAB);
    mmu.oam[3] = 0x77;
    assert.equal(peek(mmu, 0xFE03), 0x77);
    const before = JSON.stringify([io.divCounter, io.tima, ppu.ly, ppu.stat, mmu.io[0x0F]]);
    for (let a = 0xFF00; a < 0xFF80; a++) peek(mmu, a);
    assert.equal(JSON.stringify([io.divCounter, io.tima, ppu.ly, ppu.stat, mmu.io[0x0F]]), before);
    assert.equal(peek(mmu, 0xFFFF), mmu.ie);
    mmu.wram[0x123] = 0x5A;
    assert.equal(peek(mmu, 0xC123), 0x5A);
    assert.equal(peek(mmu, 0xE123), 0x5A, 'echo RAM');
    D.poke(mmu, 0xD000, 0x42);
    assert.equal(mmu.wram[0x1000], 0x42);
});

// ---- conditions -------------------------------------------------------------

test('conditions compile and evaluate', () => {
    const m = setup();
    const ctx = { cpu: m.cpu, mmu: m.mmu, ppu: m.ppu };
    m.cpu.a = 0x12; m.cpu.h = 0xC1; m.cpu.l = 0x00; m.cpu.f = 0x80;
    assert.equal(compileCondition('', ctx), null);
    assert.equal(compileCondition('A==0x12', ctx)(), true);
    assert.equal(compileCondition('a == $13', ctx)(), false);
    assert.equal(compileCondition('HL>=0xC000', ctx)(), true);
    assert.equal(compileCondition('HL<0xC000', ctx)(), false);
    assert.equal(compileCondition('zf', ctx)(), true);
    assert.equal(compileCondition('cf', ctx)(), false);
    assert.equal(compileCondition('A!=18', ctx)(), false);
    assert.equal(compileCondition('A&0x10', ctx)(), true);
    assert.equal(compileCondition('A==0x12 && zf', ctx)(), true);
    assert.equal(compileCondition('A==0x12 && cf', ctx)(), false);
    m.mmu.wram[0x100] = 7;
    m.cpu.h = 0xC1; m.cpu.l = 0;
    assert.equal(compileCondition('[HL]==7', ctx)(), true);
    assert.equal(compileCondition('[0xC100]>=7', ctx)(), true);
    assert.throws(() => compileCondition('foo==1', ctx));
    assert.throws(() => compileCondition('A==', ctx));
});

// ---- breakpoints ------------------------------------------------------------

test('PC breakpoints stop before the instruction and resume past it', () => {
    const { dbg, cpu } = setup();
    assert.equal(dbg.bpCount, 0);
    dbg.addBreakpoint(0x0200);
    assert.equal(dbg.bpCount, 1);
    assert.equal(dbg.bpFlags[0x0200], 1);
    let r = dbg.run(1000000);
    assert.equal(r.stopped, true);
    assert.equal(r.hit.kind, 'break');
    assert.equal(cpu.pc, 0x0200);
    assert.equal(dbg.breakpoints[0].hits, 1);
    // continuing does not re-trigger on the same instruction
    dbg.addBreakpoint(0x0210);
    r = dbg.run(1000000);
    assert.equal(r.hit.kind, 'break');
    assert.equal(cpu.pc, 0x0210);
    // a disabled breakpoint does not fire; deleting clears the flag
    dbg.setEnabled(dbg.breakpoints[1].id, false);
    assert.equal(dbg.bpFlags[0x0210], 0);
    dbg.remove(dbg.breakpoints[0].id);
    assert.equal(dbg.bpFlags[0x0200], 0);
    r = dbg.run(200000);
    assert.equal(r.stopped, false);
});

test('breakpoint conditions', () => {
    const { dbg, cpu } = setup();
    dbg.addBreakpoint(0x0205, { cond: 'B==1' }); // dec b, third time round the loop
    const r = dbg.run(1000000);
    assert.equal(r.hit.kind, 'break');
    assert.equal(cpu.pc, 0x0205);
    assert.equal(cpu.b, 1);
    assert.throws(() => dbg.addBreakpoint(0x100, { cond: 'bogus' }));
});

test('breakpoints with a ROM bank only fire in that bank', () => {
    const rom = new Uint8Array(0x10000);
    header(rom, 0x01, 0x01);
    // bank 0: ld a,1; ld (2000),a; call 4000; ld a,2; ld (2000),a; call 4000; jr -2
    rom.set([0x31, 0xFE, 0xDF, 0x3E, 0x01, 0xEA, 0x00, 0x20, 0xCD, 0x00, 0x40, 0x3E, 0x02, 0xEA, 0x00, 0x20, 0xCD, 0x00, 0x40, 0x18, 0xFE], 0x150);
    rom.set([0x00, 0xC3, 0x50, 0x01], 0x100);
    rom.set([0x00, 0xC9], 0x4000);   // bank 1
    rom.set([0x00, 0xC9], 0x8000);   // bank 2
    const { dbg, cpu, mmu } = setup(rom);
    dbg.addBreakpoint(0x4000, { bank: 2 });
    const r = dbg.run(1000000);
    assert.equal(r.hit.kind, 'break');
    assert.equal(cpu.pc, 0x4000);
    assert.equal(mmu.romBank, 2, 'did not stop in bank 1');
    assert.match(r.hit.text, /02:4000/);
});

test('no breakpoints: run() just executes the budget', () => {
    const { dbg, cpu } = setup();
    const t = cpu.ticks;
    const r = dbg.run(5000);
    assert.equal(r.stopped, false);
    assert.ok(r.cycles >= 5000);
    assert.equal(cpu.ticks - t, r.cycles);
});

// ---- watchpoints --------------------------------------------------------------

test('watchpoints fire on the right access only and are removed cleanly', () => {
    const { dbg, cpu, mmu } = setup();
    assert.equal(Object.prototype.hasOwnProperty.call(mmu, 'readByte'), false);
    const wp = dbg.addWatchpoint(0xC000, 0xC000, { write: true, read: false });
    assert.equal(Object.prototype.hasOwnProperty.call(mmu, 'writeByte'), true, 'wrappers installed');
    dbg.addWatchpoint(0xC001, 0xC001, { read: true, write: false });
    let r = dbg.run(1000000);
    assert.equal(r.hit.kind, 'watch');
    assert.equal(r.hit.write, true);
    assert.equal(r.hit.addr, 0xC000);
    assert.equal(r.hit.value, 0x12);
    assert.equal(r.hit.pc, 0x0158, 'pc of the writing instruction');
    assert.equal(cpu.pc, 0x015B, 'instruction completed');
    assert.equal(wp.hits, 1);
    // next: the read of C001 (not a write to it, not a read of C000)
    r = dbg.run(1000000);
    assert.equal(r.hit.kind, 'watch');
    assert.equal(r.hit.write, false);
    assert.equal(r.hit.addr, 0xC001);
    // writes to C001 do not trigger the read watch; reads of C000 do not trigger the write watch
    dbg.hit = null;
    mmu.writeByte(0xC001, 5);
    assert.equal(dbg.hit, null);
    mmu.readByte(0xC000);
    assert.equal(dbg.hit, null);
    // echo RAM aliases
    mmu.writeByte(0xE000, 1);
    assert.equal(dbg.hit && dbg.hit.addr, 0xE000);
    // cleanup restores the originals (no own properties left)
    dbg.clearAll();
    assert.equal(Object.prototype.hasOwnProperty.call(mmu, 'readByte'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(mmu, 'writeByte'), false);
    assert.equal(dbg.watchInstalled, false);
});

test('watch ranges, conditions, disable and close', () => {
    const { dbg, mmu } = setup();
    const wp = dbg.addWatchpoint(0xC010, 0xC01F, { write: true, cond: 'A==5' });
    dbg.run(0);
    dbg.cpu.a = 4; mmu.writeByte(0xC012, 1);
    assert.equal(dbg.hit, null, 'condition false');
    dbg.cpu.a = 5; mmu.writeByte(0xC012, 1);
    assert.equal(dbg.hit.addr, 0xC012);
    dbg.hit = null;
    mmu.writeByte(0xC020, 1);
    assert.equal(dbg.hit, null, 'outside the range');
    // disabling the only watchpoint uninstalls; so does closing the debugger
    dbg.setEnabled(wp.id, false);
    assert.equal(dbg.watchInstalled, false);
    dbg.setEnabled(wp.id, true);
    assert.equal(dbg.watchInstalled, true);
    dbg.setActive(false);
    assert.equal(dbg.watchInstalled, false);
    assert.equal(Object.prototype.hasOwnProperty.call(mmu, 'writeByte'), false);
    dbg.setActive(true);
    assert.equal(dbg.watchInstalled, true);
    dbg.clearAll();
    assert.throws(() => dbg.addWatchpoint(1, 2, { read: false, write: false }));
});

// ---- execution control ---------------------------------------------------------

test('step into, step over (CALL), step out, run to cursor', () => {
    const { dbg, cpu, mmu } = setup();
    // run to the CALL at 0153
    dbg.addBreakpoint(0x0153);
    assert.equal(dbg.run(1000000).hit.kind, 'break');
    assert.equal(cpu.pc, 0x0153);
    // step over executes the whole subroutine
    let r = dbg.control('over');
    assert.equal(r.reason, 'over');
    assert.equal(cpu.pc, 0x0156);
    assert.equal(cpu.sp, 0xDFFE);
    assert.equal(mmu.wram[2], 1, 'the call ran to completion');
    // over a non-call is a plain step
    r = dbg.control('over');
    assert.equal(cpu.pc, 0x0158);
    // step into a call
    cpu.pc = 0x0153;
    r = dbg.control('into');
    assert.equal(cpu.pc, 0x0200);
    // step out from inside: runs through the inner calls and returns to the caller
    r = dbg.control('over'); // ld b,3
    r = dbg.control('into'); // call 0210
    assert.equal(cpu.pc, 0x0210);
    r = dbg.control('out');
    assert.equal(r.reason, 'out');
    assert.equal(cpu.pc, 0x0205, 'back after the inner call');
    r = dbg.control('out');
    assert.equal(cpu.pc, 0x0156, 'out of the outer subroutine');
    // run to cursor
    r = dbg.control('to', 0x015E);
    assert.equal(r.reason, 'to');
    assert.equal(cpu.pc, 0x015E);
    assert.equal(mmu.wram[0], 0x12);
});

test('step out is not fooled by deeper calls; step over stops at a breakpoint inside the callee', () => {
    const { dbg, cpu } = setup();
    cpu.pc = 0x0200; cpu.sp = 0xDFFC; // as if called from 0156
    dbg.mmu.wram[0x1FFC & 0x0FFF] = 0; // stack contents are irrelevant until the ret
    dbg.mmu.hram.fill(0);
    dbg.mmu.writeByte(0xDFFC, 0x56); dbg.mmu.writeByte(0xDFFD, 0x01);
    dbg.addBreakpoint(0x0210, { cond: 'B==2' });
    cpu.pc = 0x0200;
    let r = dbg.control('out');
    assert.equal(r.reason, 'break', 'the breakpoint wins');
    assert.equal(cpu.pc, 0x0210);
    assert.equal(cpu.b, 2);
    dbg.remove(dbg.breakpoints[0].id);
    r = dbg.control('out');
    assert.equal(cpu.pc, 0x0205, 'out of the inner call, back in the outer one');
    r = dbg.control('out');
    assert.equal(cpu.pc, 0x0156);
    cpu.pc = 0x0153; cpu.sp = 0xDFFE;
    dbg.addBreakpoint(0x0208);
    r = dbg.control('over');
    assert.equal(r.reason, 'break');
    assert.equal(cpu.pc, 0x0208);
});

test('run to next frame / scanline', () => {
    const { dbg, ppu, cpu } = setup();
    ppu.frameComplete = false;
    const t0 = cpu.ticks;
    let r = dbg.control('frame');
    assert.equal(r.reason, 'frame');
    assert.ok(cpu.ticks - t0 > 1000 && cpu.ticks - t0 <= 70224 * 1.2, 'about one frame: ' + (cpu.ticks - t0));
    assert.equal(ppu.frameComplete, false, 'the flag is consumed');
    const ly = ppu.ly;
    r = dbg.control('line');
    assert.equal(r.reason, 'line');
    assert.notEqual(ppu.ly, ly);
});

test('stack view marks return addresses', () => {
    const { dbg, cpu } = setup();
    dbg.addBreakpoint(0x0210);
    dbg.run(1000000);
    const words = dbg.stackWords(4);
    assert.equal(words[0].value, 0x0205);
    assert.equal(words[0].call, true);
    assert.equal(words[1].value, 0x0156);
    assert.equal(words[1].call, true);
    assert.equal(words[0].addr, cpu.sp);
});

// ---- trace ------------------------------------------------------------------------

test('trace ring buffer keeps the last N executed instructions', () => {
    const { dbg, cpu } = setup();
    dbg.setTraceSize(16);
    dbg.control('into'); // the nop at 0100
    dbg.clearTrace();
    for (let i = 0; i < 5; i++) dbg.control('into');
    let e = dbg.traceEntries();
    assert.equal(e.length, 5);
    assert.deepEqual(e.map((x) => x.pc), [0x0101, 0x0150, 0x0153, 0x0200, 0x0202]);
    assert.equal(cpu.pc, 0x0210);
    // wraps
    dbg.run(100000);
    e = dbg.traceEntries();
    assert.equal(e.length, 16);
    assert.ok(e.every((x) => x.text.length > 0));
    const text = dbg.traceText(3).split('\n');
    assert.equal(text.length, 3);
    assert.match(text[2], /^\S+\s+[0-9A-F ]+ .*AF=[0-9A-F]{4} BC=/);
    // disabled while the debugger records nothing
    dbg.traceOn = false;
    dbg.clearTrace();
    dbg.run(5000);
    assert.equal(dbg.traceEntries().length, 0);
});

test('trace records the instruction that ran, with registers before it, and skips HALT idling', () => {
    const rom = new Uint8Array(0x8000);
    header(rom);
    rom.set([0x00, 0xC3, 0x50, 0x01], 0x100);
    rom.set([0x3E, 0x42, 0x06, 0x07, 0x76, 0x18, 0xFE], 0x150); // ld a,42; ld b,7; halt; jr -2
    const { dbg, cpu } = setup(rom);
    dbg.addBreakpoint(0x0150);
    dbg.run(100000);
    dbg.clearTrace();
    dbg.control('into'); dbg.control('into');
    const e = dbg.traceEntries();
    assert.deepEqual(e.map((x) => x.text), ['LD A,$42', 'LD B,$07']);
    assert.equal(e[1].regs.af >> 8, 0x42, 'registers are those before the instruction');
    assert.equal(e[0].regs.bc >> 8, 0);
    dbg.control('into'); // halt
    const n = dbg.traceEntries().length;
    assert.equal(cpu.halted, true);
    for (let i = 0; i < 20; i++) dbg.control('into');
    assert.equal(dbg.traceEntries().length, n, 'HALT idling is not traced');
});

// ---- persistence -------------------------------------------------------------------

test('breakpoints persist per ROM', () => {
    const store = new Map();
    const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
    const romA = programRom();
    const romB = programRom(); romB[0x134] = 0x5A; // different title: different ROM id
    const a = machine(romA);
    const d1 = new Debugger(a, storage);
    d1.onRomLoaded();
    d1.addBreakpoint(0x0200, { bank: 1, cond: 'A==1' });
    d1.addBreakpoint(0x0210);
    d1.addWatchpoint(0xC000, 0xC00F, { read: true, write: true, cond: 'B==3' });
    d1.setEnabled(d1.breakpoints[1].id, false);
    assert.equal(store.size, 1);

    const d2 = new Debugger(machine(romA), storage);
    d2.onRomLoaded();
    assert.equal(d2.breakpoints.length, 2);
    assert.equal(d2.breakpoints[0].addr, 0x0200);
    assert.equal(d2.breakpoints[0].bank, 1);
    assert.equal(d2.breakpoints[0].cond, 'A==1');
    assert.equal(d2.breakpoints[1].enabled, false);
    assert.equal(d2.bpFlags[0x0200], 1);
    assert.equal(d2.bpFlags[0x0210], 0);
    assert.equal(d2.watchpoints.length, 1);
    assert.deepEqual([d2.watchpoints[0].start, d2.watchpoints[0].end, d2.watchpoints[0].read, d2.watchpoints[0].write, d2.watchpoints[0].cond], [0xC000, 0xC00F, true, true, 'B==3']);

    const d3 = new Debugger(machine(romB), storage);
    d3.onRomLoaded();
    assert.equal(d3.breakpoints.length, 0, 'other ROM');
    assert.notEqual(Debugger.romId(romA), Debugger.romId(romB));

    // switching the ROM on the same debugger swaps the lists
    d2.mmu.loadRom(romB);
    d2.onRomLoaded();
    assert.equal(d2.breakpoints.length, 0);
    assert.equal(store.size, 1, 'the other ROM keeps its entry');

    d1.clearAll();
    assert.equal(store.size, 0, 'empty lists remove the entry');

    // corrupt data and bad conditions are ignored
    store.set('gbc_debugger_v1:' + Debugger.romId(romA), '{not json');
    const d4 = new Debugger(machine(romA), storage);
    d4.onRomLoaded();
    assert.equal(d4.breakpoints.length, 0);
    store.set('gbc_debugger_v1:' + Debugger.romId(romA), JSON.stringify({ v: 1, bp: [{ a: 1, c: 'nonsense==' }, { a: 2 }], wp: [{ s: 1 }] }));
    d4.onRomLoaded();
    assert.deepEqual(d4.breakpoints.map((b) => b.addr), [2]);
    assert.equal(d4.watchpoints.length, 0);
});

// ---- video renderers ---------------------------------------------------------------

test('tile, map and sprite renderers decode VRAM and OAM', () => {
    const { mmu, ppu } = setup();
    // tile 1: first row = 0b10101010 / 0b11001100 -> colours 3,1,2,0 ...
    mmu.vram.fill(0);
    mmu.vram[16] = 0xAA; mmu.vram[17] = 0xCC;
    const pal = new Uint32Array([10, 11, 12, 13]);
    const t = renderTiles(mmu, 0, pal);
    assert.deepEqual([...t.subarray(8, 16)], [13, 12, 11, 10, 13, 12, 11, 10]);
    // map: entry 0 of 9800 = tile 1 (unsigned data), entry 1 = 0xFF (signed: tile -1 at 8FF0)
    mmu.vram[0x1800] = 1;
    mmu.vram[0x1801] = 0xFF;
    mmu.vram[0x1000 - 16] = 0x80;  // tile -1 under signed addressing is at 0x8FF0
    ppu.rebuildAllPalettes();
    const unsigned = renderMap(mmu, ppu, 0x9800, true);
    assert.equal(unsigned.length, 256 * 256);
    assert.equal(unsigned[0], ppu.dmgBg32[3]);
    const signed = renderMap(mmu, ppu, 0x9800, false);
    assert.equal(signed[8], ppu.dmgBg32[1], 'second tile uses signed addressing');
    // sprites
    mmu.oam.fill(0);
    mmu.oam[0] = 16; mmu.oam[1] = 8; mmu.oam[2] = 1; mmu.oam[3] = 0x20; // x flip
    const e = oamEntries(mmu);
    assert.equal(e.length, 40);
    assert.equal(e[0].visible, true); assert.equal(e[0].xflip, true); assert.equal(e[0].x, 0); assert.equal(e[0].y, 0);
    assert.equal(e[5].visible, false);
    const sheet = renderSprites(mmu, ppu);
    assert.equal(sheet.length, 80 * 64);
});
