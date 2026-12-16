// CPU <-> PPU synchronisation below the M-cycle: the PPU clocked in CPU T-cycles (PPU.tick,
// half dots in CGB double speed), split sync (CPU.syncPpu) for per-register write phases
// (PPU.writePhase, after SameBoy's conflict maps), IF write phase, OAM DMA / PPU interleave and
// the PPU's view of OAM during a DMA, the LCD-on line without OAM scan, and the speed-switch stall.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CPU } from '../js/cpu.js';
import { MMU } from '../js/mmu.js';
import { PPU, NO_PRE } from '../js/ppu.js';
import { APU } from '../js/apu.js';
import { IO } from '../js/io.js';
import { SGB } from '../js/sgb.js';

const BOOT_REGS_A = fileURLToPath(new URL('./roms/mooneye/misc/boot_regs-A.gb', import.meta.url));
const quiet = (fn) => { const l = console.log; console.log = () => {}; try { return fn(); } finally { console.log = l; } };

// 32 KiB ROM-only cartridge: `prog` at 0150 (entry 0100: nop; jp 0150).
function romWith(prog, cgb = false) {
    const rom = new Uint8Array(0x8000);
    rom.set([0x00, 0xC3, 0x50, 0x01], 0x100);
    rom[0x143] = cgb ? 0x80 : 0x00;
    let sum = 0;
    for (let i = 0x134; i <= 0x14C; i++) sum = (sum - rom[i] - 1) & 0xFF;
    rom[0x14D] = sum;
    rom.set(prog, 0x150);
    return rom;
}

function machine(prog, { cgb = false } = {}) {
    return quiet(() => {
        const mmu = new MMU(), cpu = new CPU(mmu), ppu = new PPU(mmu), apu = new APU();
        const sgb = new SGB(ppu), io = new IO(cpu, mmu, sgb);
        mmu.verbose = false;
        mmu.attachPPU(ppu); mmu.attachIO(io); mmu.attachAPU(apu);
        cpu.attachBus({ ppu, apu, io });
        mmu.loadRom(romWith(prog, cgb));
        cpu.reset(mmu.cgbHardware, mmu.cgbMode); ppu.reset(); apu.reset(); io.reset();
        return { mmu, cpu, ppu, apu, io };
    });
}

// Count the dots the PPU is clocked by and record (dots, ppuLag, halfT) at every PPU/IF write.
function instrument(m) {
    const rec = { dots: 0, writes: [] };
    const step = m.ppu.step.bind(m.ppu);
    m.ppu.step = (n) => { rec.dots += n; step(n); };
    const wb = m.mmu.writeByte.bind(m.mmu);
    m.mmu.writeByte = (a, v) => {
        if (a >= 0xFF00) rec.writes.push({ a, dots: rec.dots, lag: m.cpu.ppuLag, half: m.ppu.halfT });
        wb(a, v);
    };
    return rec;
}
const at = (rec, a) => rec.writes.find((w) => w.a === a);

test('PPU.tick: CPU T-cycles in, dots out; double speed keeps the half dot', () => {
    const mk = (ds) => {
        const mmu = new MMU();
        mmu.ioHandler = { doubleSpeed: ds };
        const ppu = new PPU(mmu); ppu.reset();
        return ppu;
    };
    const a = mk(false), b = mk(false);
    for (let i = 0; i < 1000; i++) a.tick(1 + (i % 7));
    b.step(Array.from({ length: 1000 }, (_, i) => 1 + (i % 7)).reduce((s, v) => s + v, 0));
    const sa = a.save(), sb = b.save();
    delete sa.dsLast; delete sb.dsLast; // only tick() follows the speed (see PPU.speedChanged)
    assert.deepEqual(sa, sb);

    const c = mk(true), d = mk(true);
    c.tick(3);
    assert.equal(c.halfT, 1);
    assert.equal(c.cycles, d.cycles + 1);
    let t = 3;
    for (let i = 0; i < 2000; i++) { const n = 1 + (i % 5); c.tick(n); t += n; }
    d.step(t >> 1);
    assert.equal(c.halfT, t & 1);
    const sc = c.save(), sd = d.save();
    sc.halfT = sd.halfT = 0;
    delete sc.dsLast; delete sd.dsLast;
    assert.deepEqual(sc, sd);
});

test('CPU.syncPpu: a PPU register write reaches the PPU at its own T-cycle, the gap closes after', () => {
    // ld a,E4; ldh (45),a [LYC, phase 0]; ldh (47),a [BGP, DMG phase -2]; ldh (4B),a [WX, DMG 0];
    // BGP and WX reach the pixel pipeline PIPE_WP = 1 T-cycle later (FITTED, see ppu.js)
    const m = machine([0x3E, 0xE4, 0xE0, 0x45, 0xE0, 0x47, 0xE0, 0x4B, 0x18, 0xFE]);
    const rec = instrument(m);
    let t = 0;
    for (let i = 0; i < 6; i++) t += m.cpu.step();
    const lyc = at(rec, 0xFF45), bgp = at(rec, 0xFF47), wx = at(rec, 0xFF4B);
    assert.equal(lyc.lag, 0);
    assert.equal(bgp.dots - lyc.dots, 12 - 2 + 1, 'BGP is seen 2 - 1 dots before the end of its M-cycle');
    assert.equal(bgp.lag, 1, 'the PPU stands 1 T-cycle behind timer/APU/DMA meanwhile');
    assert.equal(wx.dots - lyc.dots, 24 + 1, 'WX: end of the M-cycle + 1 (the gap was closed)');
    assert.equal(m.cpu.ppuLag, 0, 'no gap at the instruction boundary');
    assert.equal(rec.dots, t, 'the PPU ran exactly the T-cycles the CPU took (single speed)');
});

test('CPU.syncPpu: CGB write phases (palette -2 on CGB-D, -1 on CGB-C, WX/LYC +1) and double-speed half dots', () => {
    // ld a,0; ldh (45),a; ldh (47),a; ldh (4B),a; ldh (0F),a   (writes 12 T-cycles apart)
    const prog = [0x3E, 0x00, 0xE0, 0x45, 0xE0, 0x47, 0xE0, 0x4B, 0xE0, 0x0F, 0x18, 0xFE];
    // dots after the LYC write at which BGP / WX / IF are seen, and the PPU's half dot at IF.
    // Single speed: LYC +1, BGP -2 (C: -1), WX +1, IF +1; BGP and WX + PIPE_WP (1, FITTED, see
    // ppu.js). Double speed (2 T-cycles a dot): LYC, BGP, WX 0 (+ 2 PIPE_WP), IF +2 (Gambatte
    // memory.cpp FF0F: updateIrqs(cc + 1 + isDoubleSpeed())) -> 19 dots.
    for (const [rev, ds, bgp, wx, iff, half] of [
        ['D', false, 10, 25, 36, 0], ['C', false, 11, 25, 36, 0], ['D', true, 7, 13, 19, 0], ['C', true, 7, 13, 19, 0]]) {
        const m = machine(prog, { cgb: true });
        m.ppu.cgbRevision = rev;
        m.io.doubleSpeed = ds;
        const rec = instrument(m);
        for (let i = 0; i < 7; i++) m.cpu.step();
        const l = at(rec, 0xFF45).dots;
        const ctx = `CGB-${rev} ${ds ? 'double' : 'single'} speed`;
        assert.equal(at(rec, 0xFF47).dots - l, bgp, ctx + ': BGP');
        assert.equal(at(rec, 0xFF4B).dots - l, wx, ctx + ': WX');
        assert.equal(at(rec, 0xFF0F).dots - l, iff, ctx + ': IF');
        assert.equal(at(rec, 0xFF0F).half, half, ctx + ': half dot kept by the PPU');
        assert.equal(m.cpu.ppuLag, 0, ctx);
        assert.equal(m.ppu.halfT, 0, ctx + ': whole dots again at the instruction boundary');
    }
});

test('PPU.writePhase: SameBoy conflict-map phases per model and speed', () => {
    const p = (cgb, ds, rev, addr, val, lcdc = 0x91) => {
        const mmu = new MMU();
        mmu.cgbHardware = cgb;
        mmu.ioHandler = { doubleSpeed: ds };
        const ppu = new PPU(mmu);
        ppu.lcdc = lcdc; ppu.cgbRevision = rev;
        return ppu.writePhase0(addr, val);
    };
    const q = (cgb, ds, addr, val, lcdc = 0x91) => {
        const mmu = new MMU();
        mmu.cgbHardware = cgb;
        mmu.ioHandler = { doubleSpeed: ds };
        const ppu = new PPU(mmu);
        ppu.lcdc = lcdc;
        return ppu.writePhase(addr, val) - ppu.writePhase0(addr, val);
    };
    const w = (cgb, ds, addr, val) => {
        const mmu = new MMU();
        mmu.cgbHardware = cgb;
        mmu.ioHandler = { doubleSpeed: ds };
        const ppu = new PPU(mmu);
        ppu.lcdc = 0x91;
        return ppu.writePhase(addr, val);
    };
    // writePhase = the table + PIPE_WP (1 T-cycle, 2 in double speed; FITTED, see ppu.js) for
    // the registers the pixel pipeline reads; not for STAT, LY, LYC, WY and the LCD enable bit
    for (const ds of [false, true]) for (const cgb of [false, true]) {
        if (ds && !cgb) continue;
        for (const a of [0xFF47, 0xFF4B, 0xFF69]) assert.equal(q(cgb, ds, a, 1), ds ? 2 : 1);
        assert.equal(q(cgb, ds, 0xFF40, 0x95), ds ? 2 : 1); // OBJ size alone
        assert.equal(q(cgb, ds, 0xFF40, 0x93), ds ? 2 : 1);
        // SCX, SCY: Gambatte scxChange / scyChange (cc + 2 * cgb) less SCROLL_LEAD (1 dot)
        for (const a of [0xFF42, 0xFF43]) assert.equal(w(cgb, ds, a, 1), ds ? 0 : (cgb ? 1 : -1));
        for (const a of [0xFF41, 0xFF44, 0xFF45, 0xFF4A]) assert.equal(q(cgb, ds, a, 1), 0);
        assert.equal(q(cgb, ds, 0xFF40, 0x11), 0);
    }
    // DMG: LCDC -2 (but LCD on/off at the M-cycle end; BG_EN / OBJ_EN changes: two steps, the
    // second at -1), palettes -2, STAT two steps (both at 0, see PPU.prePhase); SCX / SCY above
    assert.equal(p(false, false, 'D', 0xFF40, 0x99), -2);
    assert.equal(p(false, false, 'D', 0xFF40, 0x93), -1);
    assert.equal(p(false, false, 'D', 0xFF40, 0x90), -1);
    assert.equal(p(false, false, 'D', 0xFF40, 0x11), 0);
    for (const a of [0xFF47, 0xFF48, 0xFF49]) assert.equal(p(false, false, 'D', a, 1), -2);
    for (const a of [0xFF45, 0xFF4A, 0xFF4B]) assert.equal(p(false, false, 'D', a, 1), 0);
    assert.equal(p(false, false, 'D', 0xFF41, 0), 0);
    // CGB single speed
    assert.equal(p(true, false, 'D', 0xFF47, 1), -2);
    assert.equal(p(true, false, 'C', 0xFF47, 1), -1);
    assert.equal(p(true, false, 'D', 0xFF4B, 1), 1);
    assert.equal(p(true, false, 'D', 0xFF45, 1), 1);
    for (const a of [0xFF40, 0xFF4A, 0xFF69, 0xFF6B]) assert.equal(p(true, false, 'D', a, 0x93), 0);
    // CGB double speed: LCDC -2 unless BG_EN / LCD enable change, the rest 0
    assert.equal(p(true, true, 'D', 0xFF40, 0x93), -2);
    assert.equal(p(true, true, 'D', 0xFF40, 0x90), 0);
    for (const a of [0xFF45, 0xFF47, 0xFF4B]) assert.equal(p(true, true, 'D', a, 1), 0);
});

test('PPU.prePhase: two-step writes (DMG STAT and LCDC, CGB double-speed LCDC)', () => {
    const p = (cgb, ds, addr, val, lcdc = 0x91) => {
        const mmu = new MMU();
        mmu.cgbHardware = cgb;
        mmu.ioHandler = { doubleSpeed: ds };
        const ppu = new PPU(mmu);
        ppu.lcdc = lcdc;
        return ppu.prePhase(addr, val);
    };
    assert.equal(p(false, false, 0xFF41, 0x40), 0, 'DMG STAT: $FF at 0');
    assert.equal(p(true, false, 0xFF41, 0x40), NO_PRE, 'CGB STAT: one step');
    assert.equal(p(true, true, 0xFF41, 0x40), NO_PRE);
    assert.equal(p(false, false, 0xFF40, 0x90), -2 + 1, 'DMG LCDC, BG_EN changes (-2 + PIPE_WP)');
    assert.equal(p(false, false, 0xFF40, 0x99), NO_PRE, 'DMG LCDC, only fetcher bits');
    assert.equal(p(false, false, 0xFF40, 0x10), NO_PRE, 'DMG LCD off: one step at 0');
    assert.equal(p(true, false, 0xFF40, 0x90), NO_PRE, 'CGB single speed LCDC: one step');
    assert.equal(p(true, true, 0xFF40, 0x98), -2 + 2, 'CGB double speed: BG_EN and others change (-2 + 2 PIPE_WP)');
    assert.equal(p(true, true, 0xFF40, 0x90), NO_PRE, 'CGB double speed: only BG_EN');
    assert.equal(p(true, true, 0xFF40, 0x99), NO_PRE, 'CGB double speed: only other bits');
});

// STAT write on the DMG: STAT is $FF for one T-cycle (Pan Docs "Spurious STAT interrupts").
// Runs `ld a,v; ldh (41),a` with the PPU in the given mode / LY=LYC state and returns IF bit 1.
function statWriteIrq({ cgb = false, mode, lyc = false, val = 0x00 }) {
    const m = machine([0x3E, val, 0xE0, 0x41, 0x18, 0xFE], { cgb });
    m.mmu.ie = 0;
    m.ppu.writeByte(0xFF41, 0); // no sources enabled
    m.ppu.writeByte(0xFF45, 0xFF);
    for (let i = 0; i < 200000 && !(m.ppu.mode === mode && m.ppu.ly > 10 && (mode === 1 || m.ppu.cycles < 8)); i++) m.ppu.step(1);
    if (lyc) m.ppu.writeByte(0xFF45, m.ppu.ly);
    m.mmu.io[0x0F] = 0;
    for (let i = 0; i < 4; i++) m.cpu.step(); // nop; jp 0150; ld a,v; ldh (41),a
    return (m.mmu.io[0x0F] & 2) !== 0;
}

test('DMG STAT write bug: a spurious STAT interrupt in HBlank, VBlank or on LY=LYC, not in mode 2/3 or on CGB', () => {
    assert.equal(statWriteIrq({ mode: 0 }), true, 'HBlank');
    assert.equal(statWriteIrq({ mode: 1 }), true, 'VBlank');
    assert.equal(statWriteIrq({ mode: 2 }), false, 'OAM scan');
    assert.equal(statWriteIrq({ mode: 3 }), false, 'pixel transfer');
    assert.equal(statWriteIrq({ mode: 3, lyc: true }), true, 'LY=LYC');
    assert.equal(statWriteIrq({ mode: 0, cgb: true }), false, 'CGB: no such bug');
    // the written value follows one T-cycle later: STAT holds it, and an enabled source that is
    // already high gives no second edge
    const m = machine([0x3E, 0x08, 0xE0, 0x41, 0x18, 0xFE]);
    for (let i = 0; i < 200000 && !(m.ppu.mode === 0 && m.ppu.ly > 10); i++) m.ppu.step(1);
    for (let i = 0; i < 4; i++) m.cpu.step();
    assert.equal(m.ppu.readByte(0xFF41) & 0x78, 0x08);
    assert.equal(m.ppu.statLine, true);
});

test('DMG LCDC write: the fetcher bits at -2, BG_EN / OBJ_EN at -1 (two steps)', () => {
    // ld a,90 (BG off, map bit unchanged) ; ldh (40),a ; then ld a,99 (BG on + BG map 9C00)
    const m = machine([0x3E, 0x90, 0xE0, 0x40, 0x3E, 0x99, 0xE0, 0x40, 0x18, 0xFE]);
    const seen = [];
    const wb = m.ppu.writeByte.bind(m.ppu);
    let dots = 0;
    const step = m.ppu.step.bind(m.ppu);
    m.ppu.step = (n) => { dots += n; step(n); };
    m.ppu.writeByte = (a, v) => { if (a === 0xFF40) seen.push([dots, v]); wb(a, v); };
    for (let i = 0; i < 6; i++) m.cpu.step(); // nop; jp; ld; ldh; ld; ldh
    // first write: 91 -> 90: BG_EN off; first step keeps BG_EN (91), second at +1 dot writes 90
    assert.deepEqual(seen.slice(0, 2).map(([, v]) => v), [0x91, 0x90]);
    assert.equal(seen[1][0] - seen[0][0], 1);
    // second write: 90 -> 99: map bit at once with the old BG_EN (98), BG_EN one dot later
    assert.deepEqual(seen.slice(2).map(([, v]) => v), [0x98, 0x99]);
    assert.equal(seen[3][0] - seen[2][0], 1);
    assert.equal(seen[2][0] - seen[0][0], 20, 'both first steps at -2 of their M-cycle');
});

test('gbaMode: mooneye misc/boot_regs-A passes on CGB hardware with cpu.gbaMode, fails without', { skip: !existsSync(BOOT_REGS_A) && 'tests/roms not downloaded' }, () => {
    const run = (gba) => quiet(() => {
        const mmu = new MMU(), cpu = new CPU(mmu), ppu = new PPU(mmu), apu = new APU();
        const sgb = new SGB(ppu), io = new IO(cpu, mmu, sgb);
        mmu.verbose = false;
        mmu.attachPPU(ppu); mmu.attachIO(io); mmu.attachAPU(apu);
        cpu.attachBus({ ppu, apu, io });
        mmu.loadRom(new Uint8Array(readFileSync(BOOT_REGS_A)));
        mmu.cgbHardware = true; // the ROM has a DMG header: compatibility mode on CGB hardware
        cpu.gbaMode = gba;
        cpu.reset(true, mmu.cgbMode); ppu.reset(); apu.reset(); io.reset();
        for (let i = 0; i < 2000000; i++) {
            if (mmu.readByte(cpu.pc) === 0x40) break; // LD B,B: done
            cpu.step();
        }
        return [cpu.b, cpu.c, cpu.d, cpu.e, cpu.h, cpu.l].join(',');
    });
    assert.equal(run(true), '3,5,8,13,21,34');
    assert.notEqual(run(false), '3,5,8,13,21,34');
});

test('AGB hand-over: DIV, PPU and APU channel 1 one M-cycle further on than on the CGB (Gambatte initstate agb)', () => {
    const boot = (gba) => quiet(() => {
        const mmu = new MMU(), cpu = new CPU(mmu), ppu = new PPU(mmu), apu = new APU();
        const sgb = new SGB(ppu), io = new IO(cpu, mmu, sgb);
        mmu.verbose = false;
        mmu.attachPPU(ppu); mmu.attachIO(io); mmu.attachAPU(apu);
        cpu.attachBus({ ppu, apu, io });
        mmu.loadRom(romWith([0x18, 0xFE], true));
        cpu.gbaMode = gba;
        cpu.reset(true, true); ppu.reset(false, true); apu.reset(); io.reset();
        return { dot: ppu.ly * 456 + ppu.cycles, div: io.divCounter, ch1: apu.ch1.timer, b: cpu.b, agbApu: apu.model };
    });
    const c = boot(false), a = boot(true);
    assert.equal(a.dot - c.dot, 4, 'PPU: videoCycles + agb * 4');
    assert.equal(a.div - c.div, 4, 'DIV: cycleCounter + agb * 4');
    assert.equal(c.ch1 - a.ch1, 4, 'APU ch1: next duty step (37 - agb) * 2 ticks');
    assert.deepEqual([c.b, a.b], [0, 1]);
    assert.ok(a.agbApu > c.agbApu, 'the APU follows cpu.gbaMode');
});

test('IF write: the CPU write lands one T-cycle after the M-cycle edge (PPU one T-cycle ahead)', () => {
    // ld a,0; ldh (45),a; ldh (0F),a
    const m = machine([0x3E, 0x00, 0xE0, 0x45, 0xE0, 0x0F, 0x18, 0xFE]);
    const rec = instrument(m);
    for (let i = 0; i < 8; i++) m.cpu.step();
    const lyc = at(rec, 0xFF45), iff = at(rec, 0xFF0F);
    assert.equal(iff.dots - lyc.dots, 12 + 1);
    assert.equal(iff.lag, -1);
    assert.equal(m.cpu.ppuLag, 0);
});

test('a PPU request raised before the interrupt sample is seen at T_IRQ, also with a gap pending', () => {
    // sync() closes a PPU gap even when no other T-cycles are pending (interrupt dispatch
    // samples IF after it).
    const m = machine([0x18, 0xFE]);
    const rec = instrument(m);
    m.cpu.step();
    const d0 = rec.dots;
    m.cpu.ppuLag = 3;
    m.cpu.pend = 0;
    m.cpu.sync();
    assert.equal(rec.dots - d0, 3);
    assert.equal(m.cpu.ppuLag, 0);
    m.cpu.pend = -4;
    // HALT (IME=0): woken by the LY=LYC request at the first T_IRQ sample at or after its dot.
    // ld a,40; ldh (41),a; ld a,05; ldh (45),a; ld a,02; ldh (FF),a; xor a; ldh (0F),a; halt; nop; jr -2
    const h = machine([0x3E, 0x40, 0xE0, 0x41, 0x3E, 0x05, 0xE0, 0x45, 0x3E, 0x02, 0xE0, 0xFF, 0xAF, 0xE0, 0x0F, 0x76, 0x00, 0x18, 0xFE]);
    const hr = instrument(h);
    let raisedAt = -1;
    const upd = h.ppu.updateStatLine.bind(h.ppu);
    h.ppu.updateStatLine = (r) => {
        const before = h.mmu.io[0x0F] & 2;
        upd(r);
        if (!before && (h.mmu.io[0x0F] & 2) && raisedAt < 0 && h.cpu.halted) raisedAt = hr.dots;
    };
    let wokeAt = -1, wasHalted = false;
    for (let i = 0; i < 20000 && wokeAt < 0; i++) {
        const d = hr.dots;
        h.cpu.step();
        if (wasHalted && !h.cpu.halted) wokeAt = d; // IF & IE sampled at the start of this step
        wasHalted = h.cpu.halted;
    }
    assert.ok(raisedAt > 0 && wokeAt > 0, 'LY=LYC request raised during HALT, CPU woke');
    assert.ok(wokeAt - raisedAt >= 0 && wokeAt - raisedAt < 4, `sampled ${wokeAt - raisedAt} dots after the request`);
});

test('OAM DMA: PPU dots and DMA bytes interleave M-cycle by M-cycle (PPU first, byte at the M-cycle end)', () => {
    // ld a,C0; ldh (46),a; then spin in a loop for the DMA's duration
    const m = machine([0x3E, 0xC0, 0xE0, 0x46, 0x3E, 0x30, 0x3D, 0x20, 0xFD, 0x18, 0xFE]);
    const rec = instrument(m);
    const bytes = [];
    const so = m.mmu.stepOamDma.bind(m.mmu);
    m.mmu.stepOamDma = (n) => { const i = m.mmu.dmaIndex, act = m.mmu.dmaActive; so(n); if (m.mmu.dmaActive && m.mmu.dmaIndex !== i) bytes.push(rec.dots); else if (!act && m.mmu.dmaActive) bytes.push(rec.dots); };
    for (let i = 0; i < 200; i++) m.cpu.step();
    assert.ok(bytes.length >= 160, `DMA copied ${bytes.length} bytes`);
    for (let i = 1; i < 160; i++) assert.equal(bytes[i] - bytes[i - 1], 4, `byte ${i}: one M-cycle after the previous one`);
});

// PPU-only scenes (as in tests/ppu.test.mjs): a mock MMU with an OAM DMA view.
function scene(cgb = false) {
    const mmu = {
        vram: new Uint8Array(16384), oam: new Uint8Array(160), io: new Uint8Array(256), rom: new Uint8Array(0x8000),
        cgbMode: cgb, cgbHardware: cgb, opri: 0, stepHDMA() {},
        dmaActive: false, dmaWord: -1, dmaOamWord() { return this.dmaWord; },
    };
    const ppu = new PPU(mmu); ppu.reset();
    ppu.writeByte(0xFF47, 0xE4); ppu.writeByte(0xFF48, 0xE4);
    ppu.lcdc = 0x93; // objects on
    for (let r = 0; r < 16; r++) { mmu.vram[16 + r] = 0xFF; mmu.vram[32 + r] = r & 1 ? 0xFF : 0; } // tile 1: colour 3, tile 2: colour 2
    for (let i = 0; i < 40; i++) mmu.oam[i * 4] = 0; // all objects off-screen
    return { mmu, ppu };
}
const toLine = (ppu, ly, mode) => { for (let i = 0; i < 100000 && !(ppu.ly === ly && ppu.mode === mode); i++) ppu.step(1); };
const pix = (ppu, x, y) => ppu.pix32[y * 160 + x];
function objectShown(ppu, mmu, x, y) { // object pixel (colour from OBP0 != BG colour 0)?
    return pix(ppu, x, y) !== ppu.colors32[0] && pix(ppu, x, y) === ppu.dmgObj32[3];
}

test('OAM DMA during the OAM scan: entries read meanwhile are off-screen (Pan Docs)', () => {
    const { mmu, ppu } = scene();
    mmu.oam.set([16 + 20, 8 + 40, 1, 0], 0); // object 0 on lines 20-27 at x 40
    toLine(ppu, 21, 2);
    mmu.dmaActive = true; mmu.dmaWord = 8;
    toLine(ppu, 21, 3);
    mmu.dmaActive = false; mmu.dmaWord = -1;
    assert.equal(ppu.spCount, 0);
    toLine(ppu, 22, 3);
    assert.equal(ppu.spCount, 1);
    toLine(ppu, 23, 2);
    assert.ok(!objectShown(ppu, mmu, 40, 21), 'not drawn on the line scanned during the DMA');
    assert.ok(objectShown(ppu, mmu, 40, 22), 'drawn on the next line');
});

test('OAM DMA during mode 3: an object fetch reads tile and attributes from the word the DMA writes', () => {
    const { mmu, ppu } = scene();
    mmu.oam.set([16 + 20, 8 + 80, 1, 0], 0);   // object 0: tile 1 (colour 3)
    mmu.oam.set([0, 0, 2, 0], 8);              // OAM word at offset 8: tile 2 (colour 2), attr 0
    toLine(ppu, 21, 3);
    mmu.dmaActive = true; mmu.dmaWord = 8 + 2; // the DMA writes bytes 10/11
    mmu.oam[10] = 2; mmu.oam[11] = 0;
    toLine(ppu, 22, 2);
    mmu.dmaActive = false; mmu.dmaWord = -1;
    assert.equal(pix(ppu, 80, 21), ppu.dmgObj32[2], 'tile from the DMA word');
    toLine(ppu, 23, 2);
    assert.equal(pix(ppu, 80, 22), ppu.dmgObj32[3], 'own tile again without DMA');
});

test('first line after LCD on: no OAM scan, so no objects (both renderers)', () => {
    for (const accuracy of ['accurate', 'fast']) {
        const { mmu, ppu } = scene();
        ppu.accuracy = accuracy;
        mmu.oam.set([16, 8 + 40, 1, 0], 0); // object on lines 0-7
        ppu.writeByte(0xFF40, 0x11);        // LCD off
        ppu.writeByte(0xFF40, 0x93);        // LCD on, objects on
        // (that frame is not shown - PPU.blankFirstFrame - so the scan results are checked)
        toLine(ppu, 0, 3);
        assert.equal(ppu.spCount, 0, accuracy + ': line 0');
        toLine(ppu, 1, 3);
        assert.equal(ppu.spCount, 1, accuracy + ': line 1');
        toLine(ppu, 2, 2);
        assert.equal(pix(ppu, 40, 1), pix(ppu, 0, 1), accuracy + ': first frame after LCD on not shown');
    }
});

test('speed-switch stall: VRAM/OAM locking frozen as in the mode it began in (Pan Docs KEY1)', () => {
    for (const accuracy of ['accurate', 'fast']) {
        const black = (ppu, y) => { for (let x = 0; x < 160; x++) if ((pix(ppu, x, y) & 0xFFFFFF) !== 0) return false; return true; };
        // begun in HBlank: the lines drawn meanwhile are black
        let { mmu, ppu } = scene(true);
        ppu.accuracy = accuracy;
        mmu.vram.fill(2, 0x1800, 0x1C00); // BG: colour 2 (grey) everywhere
        toLine(ppu, 30, 0);
        ppu.speedStall(true);
        assert.equal(ppu.stallLock, 1);
        toLine(ppu, 33, 2);
        ppu.speedStall(false);
        assert.ok(black(ppu, 31) && black(ppu, 32), accuracy + ': black lines');
        toLine(ppu, 35, 2);
        assert.ok(!black(ppu, 34), accuracy + ': normal again');
        // begun in the OAM scan: background drawn, objects not found
        ({ mmu, ppu } = scene());
        ppu.accuracy = accuracy;
        mmu.oam.set([16 + 50, 8 + 40, 1, 0], 0);
        toLine(ppu, 50, 2);
        ppu.speedStall(true);
        assert.equal(ppu.stallLock, 2);
        toLine(ppu, 52, 2);
        ppu.speedStall(false);
        assert.ok(!objectShown(ppu, mmu, 40, 51), accuracy + ': no objects');
        // begun in mode 3: unaffected
        ppu.step(100);
        toLine(ppu, 53, 3);
        ppu.speedStall(true);
        assert.equal(ppu.stallLock, 0);
        ppu.speedStall(false);
    }
});

test('speed switch: the PPU runs on, unlocked, while the CPU waits (Gambatte Memory::stop)', () => {
    // ld a,01; ldh (4D),a; stop; jr -2
    const m = machine([0x3E, 0x01, 0xE0, 0x4D, 0x10, 0x00, 0x18, 0xFE], { cgb: true });
    const rec = instrument(m);
    const calls = [];
    const ss = m.ppu.speedStall.bind(m.ppu);
    m.ppu.speedStall = (on) => { calls.push([on, rec.dots]); ss(on); };
    for (let i = 0; i < 5; i++) m.cpu.step();
    assert.equal(m.io.doubleSpeed, true);
    assert.equal(calls.length, 0, 'no VRAM/OAM lock: only the CPU halts');
    assert.equal(m.ppu.stallLock, 0);
});

// Loading another game resets the machine it runs on: nothing of the game before may stay.
test('reset after another game: HALT, double speed and SGB output of the old game are gone', () => {
    // ld a,C0; ldh (46),a; jr -2: an OAM DMA in a game that never uses HALT (as Tetris); run from HRAM
    const dma = [0x3E, 0xC0, 0xE0, 0x46, 0x18, 0xFE];
    const swap = (m, rom) => quiet(() => {
        m.mmu.loadRom(rom);
        m.cpu.reset(m.mmu.cgbHardware, m.mmu.cgbMode); m.ppu.reset(false, true); m.apu.reset(); m.io.reset();
    });
    const state = (m) => ({
        dmaFrozen: m.cpu.dmaFrozen, justHalted: m.cpu.justHalted, hdmaLatch: m.cpu.hdmaLatch, ds: m.io.doubleSpeed,
        mode: m.ppu.mode, ly: m.ppu.ly, cycles: m.ppu.cycles, mode3Len: m.ppu.mode3Len, mLen: m.apu.mLen, gLast: m.apu.gLast,
        gridOdd: m.apu.gridOdd, sgbOut: m.ppu.sgbOut,
    });
    const fresh = machine(dma);
    swap(fresh, romWith(dma));
    const want = state(fresh);

    // old game: double speed, then HALT with nothing to wake it
    const m = machine([0x3E, 0x01, 0xE0, 0x4D, 0x10, 0x00, 0xF3, 0xAF, 0xE0, 0xFF, 0x76, 0x00, 0x18, 0xFD], { cgb: true });
    for (let t = 0; t < 400000; ) t += m.cpu.step();
    assert.equal(m.cpu.halted, true);
    assert.equal(m.cpu.dmaFrozen, true);
    assert.equal(m.io.doubleSpeed, true);
    m.ppu.setSgbOutput({ shades: new Uint32Array(160 * 144), frameDone() {} });
    swap(m, romWith(dma));
    assert.deepEqual(state(m), want);

    for (let i = 0; i < 160; i++) m.mmu.wram[i] = i + 1;
    dma.forEach((b, i) => m.mmu.writeByte(0xFF80 + i, b));
    m.cpu.pc = 0xFF80;
    for (let t = 0; t < 2000; ) t += m.cpu.step();
    assert.equal(m.mmu.oam[0], 1);
    assert.equal(m.mmu.oam[159], 160, 'the OAM DMA of the new game runs');
});
