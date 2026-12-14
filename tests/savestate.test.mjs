// Savestate completeness: state that is added to the cores must also round-trip through
// save()/load(), and states written before the field existed must still load (default).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CPU } from '../js/cpu.js';
import { MMU } from '../js/mmu.js';
import { PPU } from '../js/ppu.js';
import { APU } from '../js/apu.js';
import { IO } from '../js/io.js';
import { SGB } from '../js/sgb.js';
import { makeRom } from './fake-dom.mjs';

function machine(cgb) {
    const mmu = new MMU(), cpu = new CPU(mmu), ppu = new PPU(mmu), apu = new APU();
    const sgb = new SGB(ppu), io = new IO(cpu, mmu, sgb);
    mmu.verbose = false;
    mmu.attachPPU(ppu); mmu.attachIO(io); mmu.attachAPU(apu);
    cpu.attachBus({ ppu, apu, io });
    mmu.loadRom(makeRom({ cgb }));
    cpu.reset(mmu.cgbHardware, mmu.cgbMode); ppu.reset(); apu.reset(); io.reset();
    return { mmu, cpu, ppu, apu, io };
}
const clone = (o) => JSON.parse(JSON.stringify(o));
const quietLog = (fn) => { const l = console.log; console.log = () => {}; try { return fn(); } finally { console.log = l; } };

test('PPU savestate carries the line timeline; older states (no tl) still load', () => {
    const { ppu } = machine(true);
    for (let i = 0; i < 144 * 456 + 300; i += 4) ppu.step(4); // into line 144 (VBlank timeline)
    const s = clone(ppu.save());
    assert.equal(s.tl, 2);
    const other = machine(true).ppu;
    other.load(s);
    assert.deepEqual(clone(other.save()), s);
    // a state from before the timeline fields: loads, continues in VBlank and reaches line 0
    const old = clone(s);
    for (const k of ['tl', 'm2a', 'm0a', 'inV', 'vline', 'vstep', 'hbAdj', 'hdmaAt', 'lycLine', 'wyAt', 'irqAge']) delete old[k];
    const o = machine(true).ppu;
    o.load(old);
    assert.equal(o.inV, true);
    let guard = 0;
    while (o.mode !== 2 && guard++ < 10000) o.step(4); // (LY reads 0 already in line 153)
    assert.equal(o.ly, 0);
    assert.equal(o.mode, 2);
});

test('CGB line-144 mode-2 STAT request: a save/load in between changes nothing', () => {
    const run = (m, cycles) => { let c = 0; while (c < cycles) c += m.cpu.step(); };
    const a = quietLog(() => machine(true));
    a.mmu.writeByte(0xFF41, 0x20); // STAT: mode 2 (OAM) interrupt enabled
    // run to HBlank of line 143, then up to the line-144 mode-2 request (SameBoy: a mode-2
    // request at the start of line 144 too), stepping the PPU one M-cycle at a time
    let guard = 0;
    while (!(a.ppu.ly === 143 && a.ppu.mode === 0) && guard++ < 200000) a.cpu.step();
    assert.equal(a.ppu.ly, 143);
    a.mmu.io[0x0F] &= ~0x02;
    guard = 0;
    while (!(a.mmu.io[0x0F] & 0x02) && guard++ < 1000) a.ppu.step(4);
    assert.ok(a.mmu.io[0x0F] & 0x02, 'request raised');

    const state = clone({ cpu: a.cpu.save(), mmu: a.mmu.save(), ppu: a.ppu.save(), apu: a.apu.save(), io: a.io.save() });
    const b = quietLog(() => machine(true));
    b.cpu.load(state.cpu); b.mmu.load(state.mmu); b.ppu.load(state.ppu); b.apu.load(state.apu); b.io.load(state.io);

    for (const m of [a, b]) m.mmu.io[0x0F] &= ~0x02; // acknowledge the STAT request already raised
    for (let i = 0; i < 40; i++) {
        run(a, 100); run(b, 100);
        assert.equal(b.mmu.io[0x0F] & 0x02, a.mmu.io[0x0F] & 0x02, 'same STAT requests');
    }
    assert.deepEqual(clone(b.ppu.save()), clone(a.ppu.save()));
});

test('IO savestate carries reloadedAgo (TIMA reload window), default for old states', () => {
    const { io } = machine(false);
    io.reloadedAgo = 4;
    const s = clone(io.save());
    assert.equal(s.reloadedAgo, 4);
    const other = machine(false).io;
    other.load(s);
    assert.equal(other.reloadedAgo, 4);
    delete s.reloadedAgo;
    other.load(s);
    assert.equal(other.reloadedAgo, -1);
    other.load({ ...s, reloadedAgo: 99 }); // out of range -> ignored
    assert.equal(other.reloadedAgo, -1);
});

test('a timer reload straddling a save/load behaves like an uninterrupted run', () => {
    // TIMA overflows, the CPU writes TIMA in the M-cycle of the reload (TMA wins): the
    // window is only visible if reloadedAgo survives the savestate.
    const mk = () => { const m = machine(false); m.io.tac = 0x05; m.io.tma = 0x77; m.io.tima = 0xFF; m.io.divCounter = 0; return m; };
    const a = mk(), b = mk();
    // step single T-cycles until the reload just happened
    let guard = 0;
    while (a.io.reloadedAgo !== 0 && guard++ < 100) a.io.updateTimers(1);
    assert.equal(a.io.reloadedAgo, 0, 'reached the reload cycle');
    const s = clone({ io: a.io.save() });
    b.io.load(s.io);
    assert.equal(b.io.reloadedAgo, 0);
    for (const m of [a, b]) m.io.writeByte(0xFF05, 0x11); // TIMA write in the reload cycle is ignored
    assert.equal(b.io.tima, a.io.tima);
    assert.equal(a.io.tima, 0x77);
});

test('every PPU/MMU/IO/CPU field set by the reset paths is saved (guards against new gaps)', () => {
    // Fields that are deliberately not part of a savestate (derived, scratch or host-side).
    const transient = {
        ppu: ['mmu', 'canvas', 'ctx', 'frameBuffer', 'pix32', 'colors', 'colors32', 'dmgBg32', 'dmgObj32',
            'cgbBg32', 'cgbObj32', 'bgIdx', 'bgPrio', 'sprDone', 'penOrder', 'penSeen', 'spCount',
            'spO', 'spX', 'spRow', 'spOrder', 'lut', 'sgbOut',
            // the PPU's own dot clock, the time of its last interrupt request (saved as irqAge),
            // and step()-internal scratch (late, m2edge)
            'clk', 'irqT', 'late', 'm2edge'],
        io: ['cpu', 'mmu', 'sgb', 'buttons', 'holders', 'padMask', 'onSerialByte', 'serialIn', 'link', 'joypadState'],
        mmu: ['verbose', 'rom', 'romBankCount', 'romBankMask', 'romBank0Offset', 'romBankOffset', 'mbc1Shift',
            'hasBattery', 'hasRtc', 'ramDirty', 'eram', 'ramOffset', 'ramAddrMask', 'ramOr', 'ramWriteMask',
            'rtcReg', 'now', 'vramOffset', 'wramOffset', 'ppu', 'ppuBlocks', 'ioHandler', 'apu',
            'dmaState', 'ramSizeExpected', 'mbcType', 'cameraSource',
            // HALT's HBlank DMA latch window (one M-cycle after HALT, see CPU.latchHdma) and the
            // copy in progress inside an advance: not kept, a state loaded there latches nothing
            'hdmaHaltT', 'hdmaHaltLine', 'hdmaBusy'],
        // ppuLag: like pend, instruction-internal (0 again at every instruction boundary)
        cpu: ['mmu', 'pend', 'flushed', 'bus', 'ppu', 'apu', 'io', 'apuPend', 'special', 'ticks', 'ppuLag', 'hdmaLatch'],
    };
    const m = machine(true);
    const parts = { ppu: m.ppu, io: m.io, mmu: m.mmu, cpu: m.cpu };
    for (const [name, obj] of Object.entries(parts)) {
        const saved = Object.keys(obj.save());
        // every own field must be mirrored in the saved object (same name) or be listed as transient
        for (const field of Object.keys(obj)) {
            if (transient[name].includes(field)) continue;
            assert.ok(saved.includes(field), `${name}.${field} is neither saved nor listed as transient`);
        }
    }
});
