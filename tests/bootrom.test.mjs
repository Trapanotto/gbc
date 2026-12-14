// Boot ROM support: a user-supplied boot ROM starts the machine at PC=0 in true power-on state.
// Only synthetic, hand-assembled boot programs are used here (no real boot ROM is shipped or needed).
import './rom-runner.mjs'; // installs the document / ImageData stubs the cores touch at construction
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CPU } from '../js/cpu.js';
import { MMU } from '../js/mmu.js';
import { PPU } from '../js/ppu.js';
import { APU } from '../js/apu.js';
import { IO } from '../js/io.js';
import { SGB } from '../js/sgb.js';
import { makeRom } from './fake-dom.mjs';

const clone = (o) => JSON.parse(JSON.stringify(o));
const quiet = (fn) => { const l = console.log; console.log = () => {}; try { return fn(); } finally { console.log = l; } };

// DMG boot program (256 bytes), in outline what the real one does
const LOCK = [0x3E, 0x01, 0xE0, 0x50];   // ld a,01 ; ldh (50),a   -> the next fetch is 0100
function dmgBoot() {
    const b = new Uint8Array(256).fill(0x00);
    b.set([
        0x31, 0xFE, 0xFF,       // 0000 ld sp,FFFE
        0xF0, 0x04, 0x57,       // 0003 ldh a,(04) ; ld d,a    DIV (still 0: the counter started at 0)
        0xAF,                   // 0006 xor a
        0x21, 0xFF, 0x9F,       // 0007 ld hl,9FFF
        0x32,                   // 000A ld (hl-),a          clear VRAM
        0xCB, 0x7C,             // 000B bit 7,h
        0x20, 0xFB,             // 000D jr nz,000A
        0x06, 0x5A,             // 000F ld b,5A
        0x0E, 0x77,             // 0011 ld c,77
        0x3E, 0xFC, 0xE0, 0x47, // 0013 ld a,FC ; ldh (47),a   BGP
        0x3E, 0x91, 0xE0, 0x40, // 0017 ld a,91 ; ldh (40),a   LCD on
    ], 0);
    b.set(LOCK, 0xFC);
    return b;
}

// CGB boot program (2304 bytes): reads the cartridge header at 0100-01FF (visible while mapped),
// writes KEY0 from header byte 0143, runs its second half at 0200 and jumps back to the lock write.
function cgbBoot() {
    const b = new Uint8Array(2304).fill(0xEE);
    b.fill(0x00, 0, 0x100);
    b.set([
        0x31, 0xFE, 0xFF,       // 0000 ld sp,FFFE
        0xFA, 0x43, 0x01,       // 0003 ld a,(0143)
        0xE0, 0x4C,             // 0006 ldh (4C),a          KEY0
        0x47,                   // 0008 ld b,a
        0xFA, 0x04, 0x01,       // 0009 ld a,(0104)
        0x4F,                   // 000C ld c,a
        0xC3, 0x00, 0x02,       // 000D jp 0200
    ], 0);
    b.set(LOCK, 0xFC);
    b.set([
        0xAF, 0x21, 0xFF, 0x9F, 0x32, 0xCB, 0x7C, 0x20, 0xFB, // 0200 clear VRAM
        0x3E, 0x91, 0xE0, 0x40,                               // 0209 LCD on
        0x16, 0x33,                                           // 020D ld d,33
        0xC3, 0xFC, 0x00,                                     // 020F jp 00FC
    ], 0x200);
    return b;
}

function machine({ boot = null, cgbCart = false, start = true } = {}) {
    const mmu = new MMU(), cpu = new CPU(mmu), ppu = new PPU(mmu), apu = new APU();
    const sgb = new SGB(ppu), io = new IO(cpu, mmu, sgb);
    mmu.verbose = false;
    mmu.attachPPU(ppu); mmu.attachIO(io); mmu.attachAPU(apu);
    cpu.attachBus({ ppu, apu, io });
    if (boot) assert.ok(mmu.loadBootRom(boot).ok);
    mmu.loadRom(makeRom({ cgb: cgbCart }));
    const m = { mmu, cpu, ppu, apu, io };
    if (start) reset(m);
    return m;
}
// The front end's reset(): cold start first, then the same four calls as without a boot ROM
function reset({ mmu, cpu, ppu, apu, io }) {
    quiet(() => {
        const cold = !!mmu.startBoot();
        cpu.reset(mmu.cgbHardware, mmu.cgbMode, cold); ppu.reset(cold); apu.reset(cold); io.reset(cold);
    });
}
const runToCart = (m, limit = 5e6) => { let c = 0; while (m.cpu.pc !== 0x100 && c < limit) c += m.cpu.step(); return c; };
const regs = (cpu) => [cpu.a, cpu.f, cpu.b, cpu.c, cpu.d, cpu.e, cpu.h, cpu.l, cpu.sp, cpu.pc];
const save = (m) => clone({ cpu: m.cpu.save(), mmu: m.mmu.save(), ppu: m.ppu.save(), apu: m.apu.save(), io: m.io.save() });
const load = (m, s) => { m.cpu.load(s.cpu); m.mmu.load(s.mmu); m.ppu.load(s.ppu); m.apu.load(s.apu); m.io.load(s.io); };

test('without a boot ROM the post-boot state is unchanged', () => {
    const m = machine();
    assert.deepEqual(regs(m.cpu), [0x01, 0xB0, 0x00, 0x13, 0x00, 0xD8, 0x01, 0x4D, 0xFFFE, 0x100]);
    assert.equal(m.ppu.lcdc, 0x91);
    assert.equal(m.mmu.readByte(0xFF26) & 0x80, 0x80);
    assert.equal(m.mmu.bootRomActive, false);
});

test('DMG boot ROM: power-on state at PC 0', () => {
    const m = machine({ boot: dmgBoot() });
    assert.deepEqual(regs(m.cpu), [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    assert.equal(m.cpu.ime, false);
    assert.equal(m.cpu.halted, false);
    assert.equal(m.mmu.bootRomActive, true);
    assert.equal(m.mmu.cgbHardware, false);
    // PPU: LCD off, everything 0
    assert.equal(m.ppu.lcdc, 0);
    assert.equal(m.ppu.ly, 0);
    assert.equal(m.ppu.mode, 0);
    assert.equal(m.mmu.readByte(0xFF40), 0);
    assert.equal(m.mmu.readByte(0xFF47), 0);
    assert.equal(m.mmu.readByte(0xFF41) & 3, 0);
    // APU off, all registers 0, DMG wave RAM pattern
    assert.equal(m.mmu.readByte(0xFF26) & 0x80, 0);
    assert.equal(m.apu.nr50, 0); assert.equal(m.apu.nr51, 0);
    assert.deepEqual([...m.apu.ch3.waveRam], [0x84, 0x40, 0x43, 0xAA, 0x2D, 0x78, 0x92, 0x3C, 0x60, 0x59, 0x59, 0xB0, 0x34, 0xB8, 0x2E, 0xDA]);
    // IO: counter, timer, IF, joypad, serial
    assert.equal(m.io.divCounter, 0);
    assert.equal(m.mmu.readByte(0xFF04), 0);
    assert.equal(m.mmu.readByte(0xFF05), 0); assert.equal(m.mmu.readByte(0xFF06), 0);
    assert.equal(m.mmu.readByte(0xFF07), 0xF8);
    assert.equal(m.mmu.readByte(0xFF0F), 0xE0);
    assert.equal(m.mmu.readByte(0xFF00), 0xCF);
    assert.equal(m.io.serialCycles, 0);
    assert.equal(m.mmu.readByte(0xFF02) & 0x81, 0);
    // VRAM and HRAM cleared; WRAM holds the DMG power-on pattern (FF where address bit 8 is clear, 00 where set)
    assert.ok(m.mmu.vram.every((v) => v === 0) && m.mmu.hram.every((v) => v === 0));
    assert.ok(m.mmu.wram.every((v) => v === 0x00 || v === 0xFF));
    assert.equal(m.mmu.readByte(0xDE00), 0xFF);
    assert.equal(m.mmu.readByte(0xDF00), 0x00);
});

test('DMG boot ROM: visible below 0100 until FF50, cartridge after', () => {
    const boot = dmgBoot();
    const m = machine({ boot });
    const cart = makeRom();
    for (const a of [0x00, 0x03, 0x0D, 0x50, 0xFC, 0xFF]) assert.equal(m.mmu.readByte(a), boot[a], 'boot ROM at ' + a);
    assert.equal(m.mmu.readByte(0x100), cart[0x100]);
    assert.equal(m.mmu.readByte(0x143), cart[0x143]);
    runToCart(m);
    assert.equal(m.cpu.pc, 0x100);
    assert.equal(m.mmu.bootRomActive, false);
    for (const a of [0x00, 0x03, 0x50, 0xFC, 0xFF]) assert.equal(m.mmu.readByte(a), cart[a] | 0, 'cartridge at ' + a);
    assert.equal(m.mmu.readByte(0x100), cart[0x100]);
});

test('DMG boot ROM: the registers after it are what the program left', () => {
    const m = machine({ boot: dmgBoot() });
    runToCart(m);
    assert.equal(m.cpu.a, 0x01);
    assert.equal(m.cpu.b, 0x5A);
    assert.equal(m.cpu.c, 0x77);
    assert.equal(m.cpu.sp, 0xFFFE);
    assert.equal((m.cpu.h << 8) | m.cpu.l, 0x7FFF);
    assert.equal(m.cpu.f, 0xA0);
    assert.notDeepEqual(regs(m.cpu).slice(0, 8), [0x01, 0xB0, 0x00, 0x13, 0x00, 0xD8, 0x01, 0x4D]);
    // DIV started from 0 at power-on: the boot program's first read sees 0, not the post-boot 0xAB
    assert.equal(m.cpu.d, 0, 'DIV read in boot');
    // the program turned the LCD on and set BGP
    assert.equal(m.ppu.lcdc, 0x91);
    assert.equal(m.ppu.bgp, 0xFC);
    // IF was empty at power-on; only what ran since can be pending (the LCD has not reached VBlank)
    assert.equal(m.mmu.readByte(0xFF0F) & 1, 0);
});

test('savestate taken mid-boot restores and finishes identically', () => {
    const boot = dmgBoot();
    const a = machine({ boot });
    for (let i = 0; i < 700; i++) a.cpu.step();
    assert.ok(a.cpu.pc < 0x100 && a.mmu.bootRomActive);
    const s = save(a);
    const b = machine({ boot, start: false });
    quiet(() => load(b, s));
    assert.equal(b.mmu.bootRomActive, true);
    assert.equal(b.cpu.pc, a.cpu.pc);
    assert.equal(b.mmu.readByte(0x00), boot[0]);
    runToCart(a); runToCart(b);
    assert.deepEqual(regs(b.cpu), regs(a.cpu));
    assert.equal(b.mmu.bootRomActive, false);
    assert.equal(b.cpu.ticks, a.cpu.ticks);
    assert.equal(b.io.divCounter, a.io.divCounter);
    assert.equal(b.ppu.lcdc, 0x91);
});

test('reset re-runs the boot ROM', () => {
    const boot = dmgBoot();
    const m = machine({ boot });
    runToCart(m);
    const first = regs(m.cpu), ticks = m.cpu.ticks;
    assert.equal(m.mmu.bootRomActive, false);
    reset(m);
    assert.equal(m.mmu.bootRomActive, true);
    assert.deepEqual(regs(m.cpu), [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    assert.equal(m.mmu.readByte(0), boot[0]);
    assert.equal(m.ppu.lcdc, 0);
    assert.equal(m.io.divCounter, 0);
    runToCart(m);
    assert.deepEqual(regs(m.cpu), first);
    assert.equal(m.cpu.ticks, ticks);
});

test('removing the boot ROM restores the post-boot start', () => {
    const m = machine({ boot: dmgBoot() });
    runToCart(m);
    m.mmu.loadBootRom(null);
    reset(m);
    assert.deepEqual(regs(m.cpu), [0x01, 0xB0, 0x00, 0x13, 0x00, 0xD8, 0x01, 0x4D, 0xFFFE, 0x100]);
    assert.equal(m.ppu.lcdc, 0x91);
});

for (const cgbCart of [false, true]) {
    test(`CGB boot ROM with a ${cgbCart ? 'CGB' : 'DMG'} cartridge`, () => {
        const boot = cgbBoot();
        const m = machine({ boot, cgbCart });
        const cart = makeRom({ cgb: cgbCart });
        assert.deepEqual(regs(m.cpu), [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        assert.equal(m.mmu.cgbHardware, true);
        assert.equal(m.mmu.cgbMode, cgbCart);
        assert.equal(m.apu.cgbMode, true);
        assert.deepEqual([...m.apu.ch3.waveRam], [0, 0xFF, 0, 0xFF, 0, 0xFF, 0, 0xFF, 0, 0xFF, 0, 0xFF, 0, 0xFF, 0, 0xFF]);
        assert.equal(m.mmu.readByte(0xFF26) & 0x80, 0);
        assert.equal(m.ppu.lcdc, 0);
        for (let i = 0; i < 64; i += 2) assert.equal(m.ppu.cgbBgPal[i] | (m.ppu.cgbBgPal[i + 1] << 8), 0x7FFF, 'BG palette ' + i);
        // 0000-00FF and 0200-08FF from the boot ROM, the header at 0100-01FF from the cartridge
        assert.equal(m.mmu.readByte(0x0003), boot[3]);
        assert.equal(m.mmu.readByte(0x00FC), boot[0xFC]);
        assert.equal(m.mmu.readByte(0x0100), cart[0x100]);
        assert.equal(m.mmu.readByte(0x0143), cart[0x143]);
        assert.equal(m.mmu.readByte(0x01FF), cart[0x1FF]);
        assert.equal(m.mmu.readByte(0x0200), boot[0x200]);
        assert.equal(m.mmu.readByte(0x08FF), boot[0x8FF]);
        runToCart(m);
        assert.equal(m.cpu.pc, 0x100);
        assert.equal(m.mmu.bootRomActive, false);
        assert.equal(m.cpu.b, cart[0x143], 'header byte read through the window');
        assert.equal(m.cpu.c, cart[0x104]);
        assert.equal(m.cpu.d, 0x33);
        assert.equal(m.cpu.a, 0x01);
        assert.equal(m.mmu.readByte(0x0200), cart[0x200] | 0, 'cartridge back at 0200');
        assert.equal(m.ppu.lcdc, 0x91);
        // savestate mid-boot (in the second half, at 0200+)
        const n = machine({ boot, cgbCart });
        for (let i = 0; i < 800; i++) n.cpu.step();
        assert.ok(n.mmu.bootRomActive);
        const s = save(n);
        const r = machine({ boot, cgbCart, start: false });
        quiet(() => load(r, s));
        runToCart(n); runToCart(r);
        assert.deepEqual(regs(r.cpu), regs(n.cpu));
        assert.equal(r.cpu.ticks, n.cpu.ticks);
        // reset re-runs it
        reset(m);
        assert.equal(m.cpu.pc, 0);
        assert.equal(m.mmu.readByte(0x200), boot[0x200]);
        runToCart(m);
        assert.equal(m.cpu.d, 0x33);
    });
}

test('KEY0 latch (IO.bootLocked): bit 2 selects DMG compatibility, a CGB flag keeps CGB mode', () => {
    const m = machine({ boot: cgbBoot(), cgbCart: true });
    assert.equal(m.mmu.cgbMode, true);
    m.io.bootLocked(0x04);
    assert.equal(m.mmu.cgbMode, false);
    m.io.bootLocked(0x80);
    assert.equal(m.mmu.cgbMode, true);
    const d = machine({ boot: dmgBoot() });
    d.io.bootLocked(0x80);
    assert.equal(d.mmu.cgbMode, false, 'no KEY0 on DMG hardware');
});
