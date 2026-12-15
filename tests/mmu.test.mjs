import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MMU, cameraProcess, cameraTestPattern } from '../js/mmu.js';
import { CPU } from '../js/cpu.js';
import { PPU } from '../js/ppu.js';
import { APU } from '../js/apu.js';
import { IO } from '../js/io.js';
import { SGB } from '../js/sgb.js';

// ---- helpers ----
function makeRom({ type = 0, banks = 2, ramCode = 0, cgb = 0 } = {}) {
    const rom = new Uint8Array(banks * 16384);
    for (let b = 0; b < banks; b++) {
        rom[b * 16384 + 0x100] = b & 0xFF;        // marker (low)
        rom[b * 16384 + 0x101] = (b >> 8) & 0xFF; // marker (high)
        rom[b * 16384 + 0x3FFF] = 0xE0 | (b & 0x0F);
    }
    // header lives in bank 0; keep markers distinct from header bytes
    rom[0x143] = cgb;
    rom[0x147] = type;
    rom[0x149] = ramCode;
    return rom;
}

function mk(opts) {
    const m = new MMU();
    m.verbose = false;
    m.loadRom(makeRom(opts));
    return m;
}

const bankAt4000 = (m) => m.readByte(0x4100) | (m.readByte(0x4101) << 8);
const bankAt0000 = (m) => m.readByte(0x0100) | (m.readByte(0x0101) << 8);

test('ROM only ignores writes to ROM area', () => {
    const m = mk({ type: 0, banks: 2 });
    m.writeByte(0x2000, 0x05);
    m.writeByte(0x0000, 0x0A);
    assert.equal(bankAt4000(m), 1);
    m.writeByte(0xA000, 0x12);
    assert.equal(m.readByte(0xA000), 0xFF);
});

test('MBC1 bank switching, bank 0 quirk, >32 banks, mode 1', () => {
    const m = mk({ type: 0x01, banks: 128 });
    assert.equal(bankAt4000(m), 1);
    m.writeByte(0x2000, 0x00);
    assert.equal(bankAt4000(m), 1);
    m.writeByte(0x2000, 0x05);
    assert.equal(bankAt4000(m), 5);
    m.writeByte(0x2000, 0x1F);
    assert.equal(bankAt4000(m), 31);
    // high bits (mode 0): selects 0x20-0x7F range
    m.writeByte(0x4000, 0x01);
    assert.equal(bankAt4000(m), 0x20 | 31);
    assert.equal(bankAt0000(m), 0); // mode 0: bank0 area fixed
    m.writeByte(0x2000, 0x00); // 0 -> 1 on the 5-bit register => 0x21
    assert.equal(bankAt4000(m), 0x21);
    m.writeByte(0x4000, 0x03);
    m.writeByte(0x2000, 0x02);
    assert.equal(bankAt4000(m), 0x62);
    // mode 1: 0x0000 area follows high bits
    m.writeByte(0x6000, 0x01);
    assert.equal(bankAt0000(m), 0x60);
    assert.equal(bankAt4000(m), 0x62);
    m.writeByte(0x6000, 0x00);
    assert.equal(bankAt0000(m), 0);
});

test('MBC1 RAM enable/disable and banking only in mode 1', () => {
    const m = mk({ type: 0x03, banks: 8, ramCode: 3 });
    assert.equal(m.readByte(0xA000), 0xFF);
    m.writeByte(0xA000, 0x55);
    assert.equal(m.eram[0], 0);
    m.writeByte(0x0000, 0x0A);
    m.writeByte(0xA000, 0x55);
    assert.equal(m.readByte(0xA000), 0x55);
    // mode 0: ram bank forced 0 even if reg2 != 0
    m.writeByte(0x4000, 0x02);
    assert.equal(m.readByte(0xA000), 0x55);
    m.writeByte(0x6000, 0x01);
    assert.equal(m.readByte(0xA000), 0x00);
    m.writeByte(0xA000, 0x77);
    assert.equal(m.eram[2 * 8192], 0x77);
    m.writeByte(0x4000, 0x00);
    assert.equal(m.readByte(0xA000), 0x55);
    // disable
    m.writeByte(0x0000, 0x00);
    assert.equal(m.readByte(0xA000), 0xFF);
    m.writeByte(0xA000, 0x99);
    assert.equal(m.eram[0], 0x55);
});

test('MBC1 RAM sized from header (2K mirrors, 8K masks banks)', () => {
    const m2 = mk({ type: 0x03, banks: 4, ramCode: 1 });
    assert.equal(m2.eram.length, 2048);
    m2.writeByte(0x0000, 0x0A);
    m2.writeByte(0xA000, 0x11);
    assert.equal(m2.readByte(0xA800), 0x11); // mirrored
    const m8 = mk({ type: 0x03, banks: 4, ramCode: 2 });
    assert.equal(m8.eram.length, 8192);
    m8.writeByte(0x0000, 0x0A);
    m8.writeByte(0x6000, 1);
    m8.writeByte(0x4000, 3);
    m8.writeByte(0xA000, 0x22);
    assert.equal(m8.eram[0], 0x22); // bank 3 masked to the single bank
    const m0 = mk({ type: 0x01, banks: 4, ramCode: 0 });
    m0.writeByte(0x0000, 0x0A);
    m0.writeByte(0xA000, 1);
    assert.equal(m0.readByte(0xA000), 0xFF);
});

test('MBC2 banking and 4-bit RAM', () => {
    const m = mk({ type: 0x06, banks: 16 });
    m.writeByte(0x2100, 0x03);
    assert.equal(bankAt4000(m), 3);
    m.writeByte(0x2100, 0x00);
    assert.equal(bankAt4000(m), 1);
    m.writeByte(0x0000, 0x0A); // bit 8 clear: RAM enable
    m.writeByte(0xA000, 0xAB);
    assert.equal(m.readByte(0xA000), 0xFB);
    assert.equal(m.readByte(0xA200), 0xFB); // mirrored
    assert.equal(m.eram.length, 512);
    assert.ok(m.hasBattery);
});

test('MBC3 ROM banking (7 bit, 0 -> 1)', () => {
    const m = mk({ type: 0x13, banks: 128, ramCode: 3 });
    m.writeByte(0x2000, 0x00);
    assert.equal(bankAt4000(m), 1);
    m.writeByte(0x2000, 0x45);
    assert.equal(bankAt4000(m), 0x45);
    m.writeByte(0x2000, 0x7F);
    assert.equal(bankAt4000(m), 0x7F);
    m.writeByte(0x2000, 0xFF); // 7 bit mask
    assert.equal(bankAt4000(m), 0x7F);
    assert.equal(bankAt0000(m), 0);
});

test('MBC3 RAM enable, banking and RTC select does not corrupt RAM', () => {
    const m = mk({ type: 0x10, banks: 8, ramCode: 3 });
    m.writeByte(0xA000, 0x42);
    assert.equal(m.eram[0], 0);
    m.writeByte(0x0000, 0x0A);
    for (let b = 0; b < 4; b++) {
        m.writeByte(0x4000, b);
        m.writeByte(0xA000, 0x10 + b);
    }
    for (let b = 0; b < 4; b++) {
        m.writeByte(0x4000, b);
        assert.equal(m.readByte(0xA000), 0x10 + b);
        assert.equal(m.eram[b * 8192], 0x10 + b);
    }
    const snapshot = Uint8Array.from(m.eram);
    // select RTC regs and write to them
    for (let r = 0x08; r <= 0x0C; r++) {
        m.writeByte(0x4000, r);
        m.writeByte(0xA000, 0x01);
        m.writeByte(0xA123, 0x01);
    }
    assert.deepEqual(m.eram, snapshot);
    m.writeByte(0x4000, 0);
    assert.equal(m.readByte(0xA000), 0x10);
    m.writeByte(0x0000, 0x00);
    assert.equal(m.readByte(0xA000), 0xFF);
});

test('MBC3 RTC counts time, latches, halts and carries', () => {
    const m = mk({ type: 0x10, banks: 4, ramCode: 3 });
    let t = 1_000_000;
    m.now = () => t;
    m.rtcLast = t;
    m.writeByte(0x0000, 0x0A);
    const latch = () => { m.writeByte(0x6000, 0); m.writeByte(0x6000, 1); };
    const rd = (r) => { m.writeByte(0x4000, r); return m.readByte(0xA000); };

    t += 3_725_000; // 1h 2m 5s
    assert.equal(rd(0x08), 0); // not latched yet
    latch();
    assert.equal(rd(0x08), 5);
    assert.equal(rd(0x09), 2);
    assert.equal(rd(0x0A), 1);
    assert.equal(rd(0x0B), 0);
    t += 60_000;
    assert.equal(rd(0x09), 2); // latched value stays
    latch();
    assert.equal(rd(0x09), 3);

    // set day to 511 via writes then roll over
    m.writeByte(0x4000, 0x0B); m.writeByte(0xA000, 0xFF);
    m.writeByte(0x4000, 0x0C); m.writeByte(0xA000, 0x01);
    m.writeByte(0x4000, 0x0A); m.writeByte(0xA000, 23);
    m.writeByte(0x4000, 0x09); m.writeByte(0xA000, 59);
    m.writeByte(0x4000, 0x08); m.writeByte(0xA000, 59);
    t += 1000;
    latch();
    assert.equal(rd(0x08), 0);
    assert.equal(rd(0x0B), 0);
    assert.equal(rd(0x0C) & 0x81, 0x80); // carry set, day bit 8 cleared

    // halt
    m.writeByte(0x4000, 0x0C); m.writeByte(0xA000, 0x40);
    t += 10_000;
    latch();
    const before = rd(0x08);
    t += 20_000;
    latch();
    assert.equal(rd(0x08), before);
});

test('MBC5 9-bit ROM bank, bank 0 allowed, RAM bank', () => {
    const m = mk({ type: 0x1B, banks: 512, ramCode: 4 });
    m.writeByte(0x2000, 0x00);
    assert.equal(bankAt4000(m), 0); // bank 0 mapped at 4000
    m.writeByte(0x2000, 0x45);
    assert.equal(bankAt4000(m), 0x45);
    m.writeByte(0x3000, 0x01);
    assert.equal(bankAt4000(m), 0x145);
    m.writeByte(0x2000, 0xFF);
    assert.equal(bankAt4000(m), 0x1FF);
    m.writeByte(0x3000, 0x00);
    assert.equal(bankAt4000(m), 0xFF);
    // RAM: 128K = 16 banks
    assert.equal(m.eram.length, 131072);
    m.writeByte(0x0000, 0x0A);
    m.writeByte(0x4000, 0x0F);
    m.writeByte(0xA010, 0x66);
    assert.equal(m.eram[15 * 8192 + 0x10], 0x66);
    m.writeByte(0x4000, 0x00);
    assert.equal(m.readByte(0xA010), 0x00);
});

test('non power-of-two ROM bank count wraps by modulo', () => {
    const m = mk({ type: 0x19, banks: 6 });
    m.writeByte(0x2000, 7);
    assert.equal(bankAt4000(m), 1);
    m.writeByte(0x2000, 5);
    assert.equal(bankAt4000(m), 5);
});

test('battery export/import round trip and ramDirty', () => {
    const m = mk({ type: 0x1B, banks: 4, ramCode: 3 });
    assert.ok(m.hasBattery);
    assert.equal(m.ramDirty, false);
    m.writeByte(0x0000, 0x0A);
    m.writeByte(0xA005, 0x99);
    assert.equal(m.ramDirty, true);
    m.ramDirty = false;
    m.writeByte(0xC000, 1); // WRAM write doesn't dirty
    assert.equal(m.ramDirty, false);
    const out = m.exportBatteryRam();
    assert.ok(out instanceof Uint8Array);
    assert.equal(out.length, 32768);
    assert.equal(out[5], 0x99);
    out[5] = 0x11; // copy, not a view
    assert.equal(m.eram[5], 0x99);

    const m2 = mk({ type: 0x1B, banks: 4, ramCode: 3 });
    m2.importBatteryRam(m.exportBatteryRam());
    m2.writeByte(0x0000, 0x0A);
    assert.equal(m2.readByte(0xA005), 0x99);
    // tolerant of size mismatch
    const m3 = mk({ type: 0x1B, banks: 4, ramCode: 2 });
    m3.importBatteryRam(m.exportBatteryRam());
    assert.equal(m3.eram[5], 0x99);
    const m4 = mk({ type: 0x1B, banks: 4, ramCode: 3 });
    m4.importBatteryRam(new Uint8Array([1, 2, 3]));
    assert.deepEqual([...m4.eram.subarray(0, 4)], [1, 2, 3, 0]);

    // no battery -> null
    assert.equal(mk({ type: 0x01, banks: 2 }).exportBatteryRam(), null);
    assert.equal(mk({ type: 0x1A, banks: 2, ramCode: 3 }).hasBattery, false);
    assert.equal(mk({ type: 0x1B, banks: 2, ramCode: 0 }).exportBatteryRam(), null);
});

test('battery export/import keeps RTC state and elapsed time', () => {
    const m = mk({ type: 0x10, banks: 4, ramCode: 2 });
    let t = 5_000_000;
    m.now = () => t; m.rtcLast = t;
    m.writeByte(0x0000, 0x0A);
    m.writeByte(0xA000, 0x77);
    m.writeByte(0x4000, 0x09); m.writeByte(0xA000, 10); // minutes = 10
    const out = m.exportBatteryRam();
    assert.equal(out.length, 8192 + 13);
    const m2 = mk({ type: 0x10, banks: 4, ramCode: 2 });
    m2.now = () => t + 90_000; // 90 s later
    m2.importBatteryRam(out);
    m2.writeByte(0x0000, 0x0A);
    m2.writeByte(0x4000, 0); assert.equal(m2.readByte(0xA000), 0x77);
    m2.writeByte(0x4000, 0x09); assert.equal(m2.readByte(0xA000), 11);
    m2.writeByte(0x4000, 0x08); assert.equal(m2.readByte(0xA000), 30);
});

test('echo RAM mirrors WRAM both ways', () => {
    const m = mk({ type: 0 });
    m.writeByte(0xC123, 0x5A);
    assert.equal(m.readByte(0xE123), 0x5A);
    m.writeByte(0xE456, 0xA5);
    assert.equal(m.readByte(0xC456), 0xA5);
    m.writeByte(0xD010, 0x33);
    assert.equal(m.readByte(0xF010), 0x33);
    m.writeByte(0xFDFF, 0x44);
    assert.equal(m.readByte(0xDDFF), 0x44);
});

test('CGB WRAM and VRAM banking', () => {
    const m = mk({ type: 0, cgb: 0x80 });
    assert.equal(m.cgbMode, true);
    for (let b = 1; b <= 7; b++) {
        m.writeByte(0xFF70, b);
        m.writeByte(0xD000, 0x20 + b);
        m.writeByte(0xF001, 0x30 + b); // echo of D001
    }
    for (let b = 1; b <= 7; b++) {
        m.writeByte(0xFF70, b);
        assert.equal(m.readByte(0xD000), 0x20 + b);
        assert.equal(m.readByte(0xD001), 0x30 + b);
        assert.equal(m.readByte(0xFF70), 0xF8 | b);
    }
    m.writeByte(0xFF70, 0); // 0 -> 1
    assert.equal(m.readByte(0xD000), 0x21);
    m.writeByte(0xC000, 0x77);
    assert.equal(m.readByte(0xC000), 0x77); // bank 0 fixed

    m.writeByte(0xFF4F, 0);
    m.writeByte(0x8000, 0xAA);
    m.writeByte(0xFF4F, 1);
    assert.equal(m.readByte(0x8000), 0);
    m.writeByte(0x8000, 0xBB);
    assert.equal(m.vram[0x2000], 0xBB);
    assert.equal(m.readByte(0xFF4F), 0xFF);
    m.writeByte(0xFF4F, 0);
    assert.equal(m.readByte(0x8000), 0xAA);
    assert.equal(m.readByte(0xFF4F), 0xFE);
});

test('non-CGB mode: CGB registers read 0xFF, IF keeps 0xE0 bits', () => {
    const m = mk({ type: 0 });
    for (const a of [0xFF4F, 0xFF70, 0xFF55, 0xFF6C]) assert.equal(m.readByte(a), 0xFF, a.toString(16));
    m.writeByte(0xFF70, 3);
    assert.equal(m.wramBank, 1);
    m.writeByte(0xFF0F, 0x05);
    assert.equal(m.readByte(0xFF0F), 0xE5);
    assert.equal(m.io[0x0F], 0x05);
    assert.equal(m.readByte(0xFEA0), 0);
});

test('IO dispatch goes to ppu/apu/ioHandler', () => {
    const m = mk({ type: 0 });
    const log = [];
    const mkDev = (n) => ({ readByte: (a) => { log.push(`${n}r${a.toString(16)}`); return 0x42; }, writeByte: (a, v) => log.push(`${n}w${a.toString(16)}`) });
    m.attachPPU(mkDev('p')); m.attachAPU(mkDev('a')); m.attachIO(mkDev('i'));
    m.readByte(0xFF40); m.readByte(0xFF6A); m.readByte(0xFF11); m.readByte(0xFF3F);
    m.readByte(0xFF04); m.readByte(0xFF4D); m.readByte(0xFF01); m.readByte(0xFF02);
    // DMG: KEY1 and the CGB palette registers do not exist and never reach a handler
    assert.deepEqual(log, ['pr' + 'ff40', 'arff11', 'arff3f', 'irff04', 'irff01', 'irff02']);
    assert.equal(m.readByte(0xFF6A), 0xFF);
    log.length = 0;
    m.writeByte(0xFF41, 1); m.writeByte(0xFF26, 1); m.writeByte(0xFF05, 1);
    m.writeByte(0xFF01, 1); m.writeByte(0xFF02, 0x81); m.writeByte(0xFF4D, 1);
    assert.deepEqual(log, ['pwff41', 'awff26', 'iwff05', 'iwff01', 'iwff02']);
    // FF46 OAM DMA (timed: copied while the DMA is stepped)
    m.writeByte(0xC000, 0x99);
    m.writeByte(0xFF46, 0xC0);
    m.stepDma(162);
    assert.equal(m.oam[0], 0x99);
});

function cgbWithSource() {
    const m = mk({ type: 0, cgb: 0xC0 });
    for (let i = 0; i < 0x200; i++) m.writeByte(0xC000 + i, (i * 7 + 3) & 0xFF);
    m.writeByte(0xFF51, 0xC0); m.writeByte(0xFF52, 0x00);
    m.writeByte(0xFF53, 0x00); m.writeByte(0xFF54, 0x10); // dest 0x8010
    return m;
}

test('HDMA general purpose DMA', () => {
    const m = cgbWithSource();
    m.writeByte(0xFF4F, 1); // current VRAM bank is the target
    m.writeByte(0xFF55, 0x01); // 2 blocks, general
    assert.equal(m.readByte(0xFF55), 0xFF);
    for (let i = 0; i < 32; i++) assert.equal(m.vram[0x2000 + 0x10 + i], (i * 7 + 3) & 0xFF);
    assert.equal(m.vram[0x10 + 0], 0); // bank 0 untouched
});

test('HDMA general DMA destination wraps inside VRAM', () => {
    const m = cgbWithSource();
    m.writeByte(0xFF53, 0x1F); m.writeByte(0xFF54, 0xF0); // 0x9FF0
    m.writeByte(0xFF55, 0x01);
    assert.equal(m.vram[0x1FF0], 3);
    assert.equal(m.vram[0x0000], ((16 * 7) + 3) & 0xFF); // wrapped to 0x8000
});

test('HDMA HBlank transfer steps per block and finishes', () => {
    const m = cgbWithSource();
    m.writeByte(0xFF55, 0x82); // 3 blocks, HBlank
    assert.equal(m.readByte(0xFF55), 0x02);
    assert.equal(m.vram[0x10], 0);
    m.stepHDMA();
    assert.equal(m.vram[0x10], 3);
    assert.equal(m.readByte(0xFF55), 0x01);
    m.stepHDMA();
    assert.equal(m.readByte(0xFF55), 0x00);
    m.stepHDMA();
    assert.equal(m.readByte(0xFF55), 0xFF);
    assert.equal(m.hdmaActive, false);
    assert.equal(m.vram[0x10 + 47], (47 * 7 + 3) & 0xFF);
    m.stepHDMA(); // no-op
    assert.equal(m.vram[0x10 + 48], 0);
});

test('HDMA HBlank cancel (the write loads the length: SameSuite hdma_lcd_off/hdma_mode0)', () => {
    const m = cgbWithSource();
    m.writeByte(0xFF55, 0x83); // 4 blocks
    m.stepHDMA();
    assert.equal(m.readByte(0xFF55), 0x02);
    m.writeByte(0xFF55, 0x00); // cancel (does not start a general DMA)
    assert.equal(m.hdmaActive, false);
    assert.equal(m.readByte(0xFF55), 0x80);
    m.stepHDMA();
    assert.equal(m.vram[0x10 + 16], 0);
    m.writeByte(0xFF55, 0x85);
    m.writeByte(0xFF55, 0x02); // cancel again: low bits come from this write
    assert.equal(m.readByte(0xFF55), 0x82);
    // after cancel, bit7=0 write is a general DMA; it continues where the last block stopped
    m.writeByte(0xFF55, 0x00);
    assert.equal(m.readByte(0xFF55), 0xFF);
    assert.equal(m.vram[0x10 + 15], (15 * 7 + 3) & 0xFF);
    assert.equal(m.vram[0x10 + 16], (16 * 7 + 3) & 0xFF);
});

test('HDMA: source/destination counters continue across transfers, low bits ignored', () => {
    const m = cgbWithSource();
    m.writeByte(0xFF55, 0x00); // GDMA 1 block
    m.writeByte(0xFF55, 0x00); // another one continues right after it
    for (let i = 0; i < 32; i++) assert.equal(m.vram[0x10 + i], (i * 7 + 3) & 0xFF, 'byte ' + i);
    // masked addresses: source low nibble ignored, destination bits 13-15 and low nibble ignored
    const n = cgbWithSource();
    n.writeByte(0xFF51, 0xC0); n.writeByte(0xFF52, 0x2F);    // source C020
    n.writeByte(0xFF53, 0x68); n.writeByte(0xFF54, 0x0F);    // dest 6800 -> VRAM 0800
    n.writeByte(0xFF55, 0x00);
    for (let i = 0; i < 16; i++) assert.equal(n.vram[0x800 + i], ((0x20 + i) * 7 + 3) & 0xFF);
    // source E000-FFFF and VRAM do not reach the DMA (reads FF)
    n.writeByte(0xFF51, 0xE0); n.writeByte(0xFF52, 0x00);
    n.writeByte(0xFF53, 0x01); n.writeByte(0xFF54, 0x00);
    n.writeByte(0xFF55, 0x00);
    assert.equal(n.vram[0x100], 0xFF);
});

test('HDMA: an HBlank transfer started in mode 0 or with the LCD off copies a block at once', () => {
    const ppu = { mode: 0, lcdc: 0x91, readByte: () => 0, writeByte(a, v) { if (a === 0xFF40) this.lcdc = v; } };
    const m = cgbWithSource();
    m.attachPPU(ppu);
    m.writeByte(0xFF55, 0x83); // mode 0: first block right away
    assert.equal(m.readByte(0xFF55), 0x02);
    assert.equal(m.vram[0x10], 3);
    ppu.mode = 3;
    m.writeByte(0xFF55, 0x00); // stop
    m.writeByte(0xFF55, 0x81); // mode 3: waits for the HBlank
    assert.equal(m.readByte(0xFF55), 0x01);
    assert.equal(m.vram[0x10 + 16], 0);
    m.writeByte(0xFF40, 0x11); // LCD off outside mode 0: one block
    assert.equal(m.readByte(0xFF55), 0x00);
    assert.equal(m.vram[0x10 + 16], (16 * 7 + 3) & 0xFF);
    // LCD off: STAT mode reads 0, so a new start copies at once as well
    m.writeByte(0xFF55, 0x00);
    m.writeByte(0xFF55, 0x81);
    assert.equal(m.readByte(0xFF55), 0x00);
});

test('HDMA: no block for an HBlank that begins while the CPU is halted', () => {
    const m = cgbWithSource();
    const cpu = { halted: true };
    m.attachIO({ cpu, readByte: () => 0xFF, writeByte() {} });
    m.writeByte(0xFF55, 0x81);
    m.stepHDMA();
    assert.equal(m.readByte(0xFF55), 0x01);
    cpu.halted = false;
    m.stepHDMA();
    assert.equal(m.readByte(0xFF55), 0x00);
});

// A PPU double with the timing the MMU predicts HBlank DMA from: mode 3 ends in `next` dots (at
// clk + next), the request follows m0Lag() + 1 dots later (ppu.js HDMA_AFTER_IRQ); in mode 0
// `next` is the dots to the end of mode 0 (L; line 143: VB_EARLY = 3 dots before L). The double gives
// them the way the PPU does: predictMode3Len() / mode3Len, hbAdj, `cycles` (ppu.js LINE_DOTS 456,
// MODE2_DOTS 81).
function timedPpu(o = {}) {
    return Object.assign({
        mode: 3, lcdc: 0x91, ly: 10, clk: 1000, cycles: 0, halfT: 0, hdmaDue: false, hdmaAt: 0,
        m2a: false, inV: false, lcdOnLine: false, next: 10, lag: 2, hbAdj: 0, accuracy: 'accurate',
        predictMode3Len() { return this.cycles + this.next; },
        get mode3Len() { return 456 - 81 + this.hbAdj - this.cycles - this.next - (this.ly === 143 ? 3 : 0); },
        m0Lag() { return this.lag; },
        readByte: () => 0, writeByte() {},
    }, o);
}

test('HDMA: the HBlank DMA period (Gambatte isHdmaPeriod) from the PPU request through L', () => {
    const ppu = timedPpu();
    const m = cgbWithSource();
    m.attachPPU(ppu);
    m.writeByte(0xFF55, 0x83);
    assert.equal(m.readByte(0xFF55), 0x03, 'mode 3, request 13 T-cycles on: none at once');
    // mode 3: the request comes at clk + next + m0Lag() + 1 = 1013
    assert.equal(m.hdmaPeriodAt(12), false);
    assert.equal(m.hdmaPeriodAt(13), true);
    // mode 0 before the request (hdmaDue): from hdmaAt on
    Object.assign(ppu, { mode: 0, hdmaDue: true, hdmaAt: 5, cycles: 2 });
    assert.equal(m.hdmaPeriodAt(2), false);
    assert.equal(m.hdmaPeriodAt(3), true);
    // mode 0 after the request: through L (cc + 3 < next LY time = L + 4 dots)
    Object.assign(ppu, { hdmaDue: false, next: 50 });
    assert.equal(m.hdmaPeriodAt(50), true);
    assert.equal(m.hdmaPeriodAt(51), false);
    ppu.ly = 143; // mode 0 ends VB_EARLY dots before L
    assert.equal(m.hdmaPeriodAt(53), true);
    assert.equal(m.hdmaPeriodAt(54), false);
    ppu.ly = 144;
    assert.equal(m.hdmaPeriodAt(0), false);
    // at L itself the previous line's period still holds (STAT mode 2 of the next line, m2a)
    Object.assign(ppu, { mode: 2, m2a: true, ly: 11, cycles: 0 });
    assert.equal(m.hdmaPeriodAt(0), true);
    assert.equal(m.hdmaPeriodAt(1), false);
    ppu.ly = 0;
    assert.equal(m.hdmaPeriodAt(0), false);
    // double speed (CPU T-cycles, 2 per dot): cc + 6 < 2 (L + 4), i.e. through 2L + 1
    m.attachIO({ doubleSpeed: true, readByte: () => 0xFF, writeByte() {} });
    Object.assign(ppu, { mode: 0, ly: 20, m2a: false, next: 50 });
    assert.equal(m.hdmaPeriodAt(101), true);
    assert.equal(m.hdmaPeriodAt(102), false);
    // HBlank DMA off: never
    m.writeByte(0xFF55, 0x00);
    assert.equal(m.hdmaPeriodAt(0), false);
});

test('HDMA: enabling it copies a block at once when the period holds one M-cycle on (LCD::enableHdma)', () => {
    for (const [next, block] of [[1, true], [2, false]]) { // request at 1000 + next + 2 + 1
        const m = cgbWithSource();
        m.attachPPU(timedPpu({ next }));
        m.writeByte(0xFF55, 0x83);
        assert.equal(m.readByte(0xFF55), block ? 0x02 : 0x03, `request ${next + 3} T-cycles after the write`);
    }
});

test('HDMA: waking from HALT samples the line one M-cycle on; a PPU request made up to then is ignored', () => {
    const LOW = 0, HIGH = 1, REQ = 2; // MMU HDMA_HALT_*
    // [latched at HALT, mode-3 dots left, block copied now, withdrawn returned, request then ignored]
    const cases = [
        [LOW, 1, true, false, true],   // request due at the sample: the wake copies it
        [LOW, 2, false, false, false], // due after the sample: the PPU's own request copies it
        [HIGH, 1, false, false, true], // high at HALT: nothing for this HBlank
        [HIGH, 2, false, false, false],
        [REQ, 10, true, true, false],  // withdrawn at HALT: copied now, without the setup M-cycle
    ];
    for (const [h, next, copied, withdrawn, ignored] of cases) {
        const ppu = timedPpu({ next: 100 });
        const m = cgbWithSource();
        m.attachPPU(ppu);
        m.writeByte(0xFF55, 0x83);   // enabled well before (no block at once)
        ppu.next = next;
        m.hdmaHalt = h;
        const msg = `latch ${h}, ${next} dots of mode 3`;
        assert.equal(m.unhaltHdma(), withdrawn, msg);
        assert.equal(m.readByte(0xFF55), copied ? 0x02 : 0x03, msg);
        assert.equal(m.hdmaHalt, LOW);
        assert.equal(m.hdmaDropLy, ignored ? 10 : -1, msg);
        m.stepHDMA(); // the PPU's request for line 10
        assert.equal(m.readByte(0xFF55), (copied ? 0x02 : 0x03) - (ignored ? 0 : 1), msg);
        assert.equal(m.hdmaDropLy, -1);
        ppu.ly = 11;
        m.stepHDMA(); // the next line's request is taken
        assert.equal(m.readByte(0xFF55), (copied ? 0x02 : 0x03) - (ignored ? 0 : 1) - 1, msg);
    }
    // in mode 0 before the request the PPU's pending request (hdmaDue) is withdrawn instead
    const ppu = timedPpu({ mode: 0, hdmaDue: true, hdmaAt: 5, cycles: 2 }); // request at 1003
    const m = cgbWithSource();
    m.attachPPU(ppu);
    m.writeByte(0xFF55, 0x83);   // in the period one M-cycle on: a block at once
    assert.equal(m.readByte(0xFF55), 0x02);
    m.hdmaHalt = HIGH;
    m.unhaltHdma();
    assert.equal(ppu.hdmaDue, false);
    assert.equal(m.hdmaDropLy, -1);
    assert.equal(m.readByte(0xFF55), 0x02);
    // the marker is in savestates; older states have none
    m.hdmaDropLy = 7;
    const s = JSON.parse(JSON.stringify(m.save()));
    const n = mk({ type: 0, cgb: 0xC0 });
    n.load(s);
    assert.equal(n.hdmaDropLy, 7);
    delete s.hdmaDropLy;
    n.load(s);
    assert.equal(n.hdmaDropLy, -1);
});

test('HDMA with a CPU attached: the block runs at the end of the instruction and stalls the CPU', () => {
    // pend >= 0: in the middle of an instruction -> deferred to the next stepDma with pend < 0
    const io = { cpu: { halted: false, pend: 0, bus: {} }, doubleSpeed: false, readByte: () => 0xFF, writeByte() {} };
    const m = cgbWithSource();
    m.attachIO(io);
    m.writeByte(0xFF55, 0x01); // GDMA, 2 blocks
    assert.equal(m.hdmaRun, true);
    assert.equal(m.dmaState, 1);
    assert.equal(m.vram[0x10], 0);
    m.stepDma(1); // still inside the instruction: nothing yet
    assert.equal(m.vram[0x10], 0);
    io.cpu.pend = -4; // end of the instruction
    m.stepDma(1);
    assert.equal(m.hdmaRun, false);
    // the copy keeps the DMA path busy (the PPU's HBlank DMA requests are lost meanwhile)
    assert.equal(m.dmaState, 1);
    assert.equal(m.hdmaStall, 2 * 32 + 4); // + HDMA_ACK_T (the setup M-cycle)
    assert.equal(m.readByte(0xFF55), 0xFF);
    assert.equal(m.vram[0x10 + 31], (31 * 7 + 3) & 0xFF);
    assert.equal(io.cpu.pend, -4 + 4 + 2 * 32); // 8 M-cycles per block + 1
    // double speed: 16 fast M-cycles per block + 1
    io.doubleSpeed = true; io.cpu.pend = -4;
    m.writeByte(0xFF55, 0x80);
    m.stepHDMA();
    assert.equal(io.cpu.pend, -4 + 4 + 64);
    // a pending transfer survives a savestate
    io.cpu.pend = 0;
    m.writeByte(0xFF55, 0x00);
    const s = JSON.parse(JSON.stringify(m.save()));
    assert.equal(s.hdmaRun, true);
    const n = mk({ type: 0, cgb: 0xC0 });
    n.load(s);
    assert.equal(n.hdmaRun, true);
    assert.equal(n.dmaState, 1);
    delete s.hdmaRun; // older state: none pending
    n.load(s);
    assert.equal(n.hdmaRun, false);
});

test('savestate round trip (new encoding is compact and JSON-safe)', () => {
    const m = mk({ type: 0x10, banks: 128, ramCode: 3, cgb: 0x80 });
    m.writeByte(0x0000, 0x0A);
    m.writeByte(0x2000, 0x33);
    m.writeByte(0x4000, 2);
    m.writeByte(0xA010, 0x5C);
    m.writeByte(0xFF70, 4); m.writeByte(0xD000, 0x66);
    m.writeByte(0xFF4F, 1); m.writeByte(0x8123, 0x77);
    m.writeByte(0xFF6C, 1);
    m.writeByte(0xFF80, 0x12); m.writeByte(0xFFFF, 0x1F);
    m.writeByte(0xFE10, 0x34); m.writeByte(0xFF0F, 0x03);
    m.writeByte(0xFF51, 0xC0); m.writeByte(0xFF53, 0x00); m.writeByte(0xFF54, 0x20);
    m.writeByte(0xFF55, 0x84);
    m.stepHDMA();
    const json = JSON.stringify(m.save());
    assert.ok(json.length < 200000, `json size ${json.length}`);

    const r = mk({ type: 0x10, banks: 128, ramCode: 3, cgb: 0x80 });
    r.load(JSON.parse(json));
    assert.equal(bankAt4000(r), 0x33);
    assert.equal(r.romBank, 0x33);
    assert.equal(r.ramEnabled, true);
    assert.equal(r.readByte(0xA010), 0x5C);
    assert.equal(r.readByte(0xD000), 0x66);
    assert.equal(r.readByte(0x8123), 0x77);
    assert.equal(r.vramBank, 1);
    assert.equal(r.wramBank, 4);
    assert.equal(r.opri, 1);
    assert.equal(r.readByte(0xFF80), 0x12);
    assert.equal(r.ie, 0x1F);
    assert.equal(r.oam[0x10], 0x34);
    assert.equal(r.readByte(0xFF0F), 0xE3);
    assert.equal(r.hdmaActive, true);
    assert.equal(r.readByte(0xFF55), m.readByte(0xFF55));
    assert.deepEqual(r.vram, m.vram);
    assert.deepEqual(r.wram, m.wram);
    assert.deepEqual(r.eram, m.eram);
    r.stepHDMA();
    m.stepHDMA();
    assert.deepEqual(r.vram, m.vram);
});

test('savestate round trip preserves MBC1 registers and mode', () => {
    const m = mk({ type: 0x03, banks: 128, ramCode: 3 });
    m.writeByte(0x2000, 0x07); m.writeByte(0x4000, 0x02); m.writeByte(0x6000, 1);
    const r = mk({ type: 0x03, banks: 128, ramCode: 3 });
    r.load(JSON.parse(JSON.stringify(m.save())));
    assert.equal(bankAt4000(r), 0x47);
    assert.equal(bankAt0000(r), 0x40);
    r.writeByte(0x2000, 0x08);
    assert.equal(bankAt4000(r), 0x48);
});

test('load accepts old-format state (plain arrays, erom)', () => {
    const m = mk({ type: 0x1B, banks: 64, ramCode: 3 });
    const old = {
        biosLocked: true, romBank: 9, mbcType: 5, ramEnabled: true, ramBank: 2, bankingMode: 0,
        erom: new Array(32768).fill(0), vram: new Array(16384).fill(0), vramBank: 0,
        wram: new Array(32768).fill(0), wramBank: 1, hram: new Array(127).fill(0),
        io: new Array(128).fill(0), oam: new Array(160).fill(0), ie: 5, cgbMode: false,
        vbk: 0, svbk: 0, hdma1: 0, hdma2: 0, hdma3: 0, hdma4: 0, hdma5: 0,
        hdmaActive: false, hdmaSource: 0, hdmaDest: 0, hdmaLength: 0
    };
    old.erom[2 * 8192 + 4] = 0xAB;
    old.wram[0x10] = 0xCD;
    old.vram[0x20] = 0xEF;
    old.io[0x0F] = 0x01;
    m.load(old);
    assert.equal(bankAt4000(m), 9);
    m.writeByte(0x4000, 2);
    assert.equal(m.readByte(0xA004), 0xAB);
    assert.equal(m.readByte(0xC010), 0xCD);
    assert.equal(m.readByte(0x8020), 0xEF);
    assert.equal(m.ie, 5);
    assert.equal(m.readByte(0xFF0F), 0xE1);
    assert.equal(m.opri, 0);
});

test('benchmark: readByte throughput (informational)', () => {
    const m = mk({ type: 0x19, banks: 64, ramCode: 0 });
    m.writeByte(0x2000, 17);
    // Old-style implementation of the switchable ROM read, for comparison.
    const old = {
        rom: m.rom, romBank: 17,
        readByte(addr) {
            if (addr < 0x4000) { if (addr < this.rom.length) return this.rom[addr]; return 0xFF; }
            if (addr < 0x8000) {
                const offset = addr - 0x4000;
                const numBanks = Math.max(1, Math.floor(this.rom.length / 16384));
                const bank = this.romBank % numBanks;
                const target = (bank * 16384) + offset;
                if (target < this.rom.length) return this.rom[target];
                return 0xFF;
            }
            return 0;
        }
    };
    const N = 20_000_000;
    const run = (o) => {
        let s = 0;
        const t0 = performance.now();
        for (let i = 0; i < N; i++) s += o.readByte(0x4000 + (i & 0x3FFF));
        return [performance.now() - t0, s];
    };
    run(old); run(m); // warm up
    const [tOld, sOld] = run(old);
    const [tNew, sNew] = run(m);
    assert.equal(sOld, sNew);
    console.log(`# readByte switchable ROM, ${N} reads: old-style ${tOld.toFixed(0)} ms, new ${tNew.toFixed(0)} ms`);
});

// ---- serial routing, KEY1, FF46, word access ----
test('FF01/FF02 are routed to the IO handler (also for writes) on DMG and CGB', () => {
    for (const cgb of [0, 0x80]) {
        const m = mk({ type: 0, cgb });
        const log = [];
        m.attachIO({ readByte: (a) => { log.push('r' + a.toString(16)); return 0x5A; }, writeByte: (a, v) => log.push('w' + a.toString(16) + '=' + v) });
        assert.equal(m.readByte(0xFF01), 0x5A);
        assert.equal(m.readByte(0xFF02), 0x5A);
        m.writeByte(0xFF01, 0x12); m.writeByte(0xFF02, 0x81);
        assert.deepEqual(log, ['rff01', 'rff02', 'wff01=18', 'wff02=129']);
    }
});

test('KEY1 (FF4D): 0xFF and write-ignored on DMG, routed on CGB', () => {
    const m = mk({ type: 0 });
    const log = [];
    m.attachIO({ readByte: () => 0x7E, writeByte: (a, v) => log.push(v) });
    assert.equal(m.readByte(0xFF4D), 0xFF);
    m.writeByte(0xFF4D, 1);
    assert.deepEqual(log, []);
    const c = mk({ type: 0, cgb: 0x80 });
    c.attachIO({ readByte: () => 0x7E, writeByte: (a, v) => log.push(v) });
    assert.equal(c.readByte(0xFF4D), 0x7E);
    c.writeByte(0xFF4D, 1);
    assert.deepEqual(log, [1]);
});

test('FF46 reads back the last written byte even with a PPU attached', () => {
    const m = mk({ type: 0 });
    m.attachPPU({ readByte: () => 0x00, writeByte: () => { } });
    assert.equal(m.readByte(0xFF46), 0);
    m.writeByte(0xC123, 0x77);
    m.writeByte(0xFF46, 0xC1);
    assert.equal(m.readByte(0xFF46), 0xC1);
    m.stepDma(162);
    assert.equal(m.oam[0x23], 0x77);
    // savestate keeps it (lives in io[])
    const m2 = mk({ type: 0 }); m2.load(JSON.parse(JSON.stringify(m.save())));
    assert.equal(m2.readByte(0xFF46), 0xC1);
});

test('readWord/writeWord wrap at 0xFFFF', () => {
    const m = mk({ type: 0 });
    m.writeByte(0xC000, 0x00);
    m.writeWord(0xFFFF, 0xABCD);
    assert.equal(m.ie, 0xCD);
    // high byte goes to 0x0000 (ROM: ignored by the ROM-only mapper)
    assert.equal(m.readWord(0xDFFF), m.readByte(0xDFFF) | (m.readByte(0xE000) << 8));
    m.writeByte(0xFF80, 0x34); m.writeByte(0xFF81, 0x12);
    assert.equal(m.readWord(0xFF80), 0x1234);
    m.ie = 0x1F;
    assert.equal(m.readWord(0xFFFF), 0x1F | (m.readByte(0x0000) << 8));
});

// ---- OAM DMA timing (one byte per M-cycle after a 1 M-cycle setup) ----
test('OAM DMA: setup M-cycle, 160 byte copies, OAM blocked until one M-cycle after the last', () => {
    const m = mk({ type: 0 });
    for (let i = 0; i < 160; i++) m.writeByte(0xC100 + i, i + 1);
    m.oam.fill(0xEE);
    m.writeByte(0xFF46, 0xC1);
    assert.equal(m.readByte(0xFE00), 0xEE);   // nothing happened yet
    m.stepDma(1);                              // setup M-cycle: OAM still accessible
    assert.equal(m.readByte(0xFE00), 0xEE);
    m.stepDma(1);                              // byte 0 copied, OAM now owned by the DMA
    assert.equal(m.oam[0], 1);
    assert.equal(m.oam[1], 0xEE);
    assert.equal(m.readByte(0xFE00), 0xFF);
    m.writeByte(0xFE10, 0x55);                 // CPU writes are ignored
    m.stepDma(159);                            // bytes 1..159
    assert.equal(m.oam[159], 160);
    assert.equal(m.readByte(0xFE00), 0xFF);    // still blocked in the M-cycle of the last copy
    m.stepDma(1);
    assert.equal(m.dmaState, 0);
    assert.equal(m.readByte(0xFE00), 1);
    assert.equal(m.readByte(0xFE10), 0x11);
    // HRAM and other memory stay accessible
    m.writeByte(0xFF46, 0xC1); m.stepDma(5);
    m.writeByte(0xFF90, 0x12); assert.equal(m.readByte(0xFF90), 0x12);
    assert.equal(m.readByte(0xC100), 1);
});

test('OAM DMA restart: the old transfer runs through the new setup M-cycle', () => {
    const m = mk({ type: 0 });
    for (let i = 0; i < 160; i++) { m.writeByte(0xC000 + i, 0xA0); m.writeByte(0xC100 + i, 0xB0); }
    m.writeByte(0xFF46, 0xC0);
    m.stepDma(11);                    // setup + bytes 0..9 of the first transfer
    m.writeByte(0xFF46, 0xC1);
    m.stepDma(1);                     // setup of the second: first copies byte 10
    assert.equal(m.oam[10], 0xA0);
    assert.equal(m.readByte(0xFE00), 0xFF);
    m.stepDma(1);                     // second transfer starts again at byte 0
    assert.equal(m.oam[0], 0xB0);
    assert.equal(m.oam[11], 0);
    m.stepDma(200);
    assert.equal(m.dmaState, 0);
    for (let i = 0; i < 160; i++) assert.equal(m.oam[i], 0xB0);
});

test('OAM DMA bus conflicts (DMG): ROM/SRAM/WRAM accesses reach the byte the DMA just read', () => {
    const m = mk({ type: 0 });
    for (let i = 0; i < 160; i++) m.writeByte(0xC100 + i, i + 1);
    m.writeByte(0xFF46, 0xC1);
    m.stepDma(1);                                        // setup M-cycle: no conflict yet
    assert.equal(m.dmaBusAddr(0xC000), 0xC000);
    m.stepDma(1);                                        // byte 0 copied
    assert.equal(m.dmaBusAddr(0xC000), 0xC100);          // WRAM: same bus
    assert.equal(m.dmaBusAddr(0x0150), 0xC100);          // ROM: same external bus on DMG
    assert.equal(m.dmaBusAddr(0xA000), 0xC100);
    assert.equal(m.dmaBusAddr(0x8000), 0x8000);          // VRAM bus is free
    assert.equal(m.dmaBusAddr(0xFF80), 0xFF80);          // HRAM / IO never conflict
    assert.equal(m.dmaBusAddr(0xFE00), 0xFE00);
    assert.equal(m.dmaBusAddr(0xC101), 0xC101);          // the DMA's own next address
    m.stepDma(9);                                        // bytes 1..9
    assert.equal(m.dmaBusAddr(0xD000), 0xC109);
    assert.equal(m.readByte(m.dmaBusAddr(0xD000)), 10);
    m.stepDma(150);                                      // last byte copied: still driving the bus
    assert.equal(m.dmaBusAddr(0xC000), 0xC19F);
    m.stepDma(1);                                        // released
    assert.equal(m.dmaBusAddr(0xC000), 0xC000);
    // a VRAM source only conflicts with VRAM
    m.writeByte(0xFF46, 0x80); m.stepDma(3);
    assert.equal(m.dmaBusAddr(0x9000), 0x8001);
    assert.equal(m.dmaBusAddr(0xC000), 0xC000);
    // restart: no conflict during the new transfer's setup M-cycle
    m.writeByte(0xFF46, 0xC1);
    assert.equal(m.dmaBusAddr(0x9000), 0x9000);
});

test('OAM DMA bus conflicts (CGB): separate cartridge and WRAM buses; E000+ source', () => {
    const m = mk({ type: 0, cgb: 0x80 });
    assert.equal(m.cgbHardware, true);
    m.writeByte(0xFF46, 0x40); m.stepDma(2);             // from ROM (cartridge bus)
    assert.equal(m.dmaBusAddr(0x0100), 0x4000);
    assert.equal(m.dmaBusAddr(0xA000), 0x4000);
    assert.equal(m.dmaBusAddr(0xD234), 0xC234);          // WRAM: bit 12 comes from the DMA address
    m.stepDma(200);
    m.writeByte(0xFF46, 0xC1); m.stepDma(2);             // from WRAM
    assert.equal(m.dmaBusAddr(0x0100), 0x0100);          // cartridge bus is free
    assert.equal(m.dmaBusAddr(0xD000), 0xC100);
    m.stepDma(200);
    m.writeByte(0xFF46, 0xE1); m.stepDma(2);             // from E100 (WRAM echo)
    assert.equal(m.dmaBusAddr(0x0100), -1);              // cartridge access: reads FF, writes lost
    assert.equal(m.dmaBusAddr(0x8000), 0x8000);
});

test('OAM DMA sources E0-FF read the WRAM echo (C0-DF)', () => {
    const m = mk({ type: 0 });
    for (let i = 0; i < 160; i++) m.writeByte(0xDE00 + i, i ^ 0x5A);
    m.writeByte(0xFF46, 0xFE);
    m.stepDma(162);
    for (let i = 0; i < 160; i++) assert.equal(m.oam[i], i ^ 0x5A);
});

test('OAM DMA in flight survives a savestate; old states have none', () => {
    const m = mk({ type: 0 });
    for (let i = 0; i < 160; i++) m.writeByte(0xC000 + i, 7);
    m.writeByte(0xFF46, 0xC0);
    m.stepDma(40);
    const m2 = mk({ type: 0 }); m2.load(JSON.parse(JSON.stringify(m.save())));
    assert.equal(m2.readByte(0xFE00), 0xFF);
    m2.stepDma(200);
    assert.equal(m2.dmaState, 0);
    for (let i = 0; i < 160; i++) assert.equal(m2.oam[i], 7);
    const old = JSON.parse(JSON.stringify(m.save()));
    for (const k of ['dmaStart', 'dmaPendingSrc', 'dmaActive', 'dmaSrc', 'dmaIndex']) delete old[k];
    const m3 = mk({ type: 0 }); m3.load(old);
    assert.equal(m3.dmaState, 0);
});

test('PPU mode blocks CPU VRAM/OAM access (reads FF, writes ignored)', () => {
    const m = mk({ type: 0 });
    const ppu = { mode: 0, readByte: () => 0xFF, writeByte() {},
        vramBlocked() { return this.mode === 3; }, oamBlocked() { return this.mode >= 2; },
        vramWriteBlocked() { return this.mode === 3; }, oamWriteBlocked() { return this.mode >= 2; } };
    m.attachPPU(ppu);
    m.writeByte(0x8000, 0x11); m.writeByte(0xFE00, 0x22);
    ppu.mode = 3;
    assert.equal(m.readByte(0x8000), 0xFF);
    assert.equal(m.readByte(0xFE00), 0xFF);
    m.writeByte(0x8000, 0x33); m.writeByte(0xFE00, 0x44);
    ppu.mode = 2;
    assert.equal(m.readByte(0x8000), 0x11);
    assert.equal(m.readByte(0xFE00), 0xFF);
    ppu.mode = 0;
    assert.equal(m.readByte(0x8000), 0x11);
    assert.equal(m.readByte(0xFE00), 0x22);
});

test('MBC1M multicart: 4-bit low register, high register selects 256 KiB games', () => {
    const rom = makeRom({ type: 1, banks: 64 });
    const logo = [0xCE, 0xED, 0x66, 0x66];
    for (let i = 0x104; i < 0x134; i++) rom[i] = rom[0x40000 + i] = logo[i - 0x104] ?? ((i * 7) & 0xFF);
    const m = new MMU(); m.verbose = false; m.loadRom(rom);
    m.writeByte(0x2000, 0x13);           // only the low 4 bits: bank 3
    assert.equal(bankAt4000(m), 3);
    m.writeByte(0x4000, 0x01);           // game 1: banks 0x10-0x1F
    assert.equal(bankAt4000(m), 0x13);
    m.writeByte(0x6000, 0x01);           // mode 1 maps bank 0x10 at 0000
    assert.equal(bankAt0000(m), 0x10);
    m.writeByte(0x2000, 0x10);           // 0x10 is not 0: low bits 0, no 0 -> 1 fixup
    assert.equal(bankAt4000(m), 0x10);
    // A plain 1 MiB MBC1 ROM keeps the 5-bit register
    const m2 = mk({ type: 1, banks: 64 });
    m2.writeByte(0x2000, 0x13);
    assert.equal(bankAt4000(m2), 0x13);
});

test('CGB hardware running a DMG cart: CGB registers exist, CGB-mode-only ones are locked', () => {
    const m = mk({ cgb: 0 });
    assert.equal(m.cgbMode, false);
    assert.equal(m.cgbHardware, false);
    assert.equal(m.readByte(0xFF4F), 0xFF); // plain DMG: nothing there
    m.cgbHardware = true;
    assert.equal(m.readByte(0xFF4F), 0xFE);
    assert.equal(m.readByte(0xFF55), 0xFF);
    assert.equal(m.readByte(0xFF4D), 0xFF);  // KEY1 locked in compatibility mode
    assert.equal(m.readByte(0xFF70), 0xFF);  // SVBK locked
    m.writeByte(0xFF70, 3);
    assert.equal(m.wramBank, 1);
    m.writeByte(0xFF55, 0x00);               // VRAM DMA locked: no transfer started
    assert.equal(m.readByte(0xFF55), 0xFF);
});

test('a CGB cart implies CGB hardware', () => {
    const m = mk({ cgb: 0x80 });
    assert.equal(m.cgbMode, true);
    assert.equal(m.cgbHardware, true);
    assert.equal(m.readByte(0xFF70), 0xF8);
});

// ---- MBC3 RTC: register ranges and the sub-second prescaler (rtc3test, mealybug mbc3_rtc) ----
function rtcCart() {
    const m = mk({ type: 0x10, banks: 4, ramCode: 3 });
    const clock = { t: 1_000_000 };
    m.now = () => clock.t;
    m.rtcLast = clock.t;
    m.writeByte(0x0000, 0x0A);
    const set = (r, v) => { m.writeByte(0x4000, r); m.writeByte(0xA000, v); };
    const latch = () => { m.writeByte(0x6000, 0); m.writeByte(0x6000, 1); };
    const get = (r) => { m.writeByte(0x4000, r); return m.readByte(0xA000); };
    return { m, clock, set, latch, get };
}

test('MBC3 RTC: out-of-range values are kept (within the bit width) and tick on', () => {
    const { clock, set, latch, get } = rtcCart();
    set(0x0C, 0x40); // halt while writing
    set(0x08, 0xFF); set(0x09, 0xFF); set(0x0A, 0xFF); set(0x0C, 0xFF);
    latch();
    assert.deepEqual([get(0x08), get(0x09), get(0x0A), get(0x0C)], [0x3F, 0x3F, 0x1F, 0xC1]);
    // invalid time 28:63:60 ticks to 28:63:61 (no carry from 60 on the way up)
    set(0x0A, 28); set(0x09, 63); set(0x08, 60); set(0x0B, 5); set(0x0C, 0x00);
    clock.t += 1000; latch();
    assert.deepEqual([get(0x0A), get(0x09), get(0x08), get(0x0B)], [28, 63, 61, 5]);
    // 63 -> 0 wraps without carrying into the minutes
    clock.t += 3000; latch();
    assert.deepEqual([get(0x09), get(0x08)], [63, 0]);
    // minutes 61, seconds 59 -> 62:00 ; hours 30, 59:59 -> 31:00:00 ; hours 31 -> 0, no day carry
    set(0x09, 61); set(0x08, 59); clock.t += 1000; latch();
    assert.deepEqual([get(0x09), get(0x08)], [62, 0]);
    set(0x0A, 30); set(0x09, 59); set(0x08, 59); clock.t += 1000; latch();
    assert.deepEqual([get(0x0A), get(0x09), get(0x08)], [31, 0, 0]);
    set(0x0A, 31); set(0x09, 59); set(0x08, 59); clock.t += 1000; latch();
    assert.deepEqual([get(0x0A), get(0x0B)], [0, 5]);
    // a long absence after an invalid state: ticks until valid, then arithmetic
    set(0x08, 62); clock.t += 3 * 86400_000; latch(); // 62 -> 63 -> 0 (no carry), then 3 days - 2 s
    assert.deepEqual([get(0x0B), get(0x0A), get(0x09), get(0x08)], [7, 23, 59, 58]);
});

test('MBC3 RTC: seconds writes reset the prescaler, other writes, latching and halting keep it', () => {
    const { clock, set, latch, get } = rtcCart();
    set(0x08, 0);
    clock.t += 600; set(0x09, 0);  // minutes write 600 ms into the second
    clock.t += 399; latch(); assert.equal(get(0x08), 0);
    clock.t += 2; latch(); assert.equal(get(0x08), 1);   // ticked 1000 ms after the seconds write
    clock.t += 500; set(0x08, 10);                       // seconds write: next tick 1000 ms later
    clock.t += 999; latch(); assert.equal(get(0x08), 10);
    clock.t += 2; latch(); assert.equal(get(0x08), 11);
    // halt 400 ms before a tick, wait, resume: the tick comes 400 ms after resuming
    clock.t += 599; set(0x0C, 0x40);
    clock.t += 5000; set(0x0C, 0x00);
    clock.t += 399; latch(); assert.equal(get(0x08), 11);
    clock.t += 2; latch(); assert.equal(get(0x08), 12);
});

test('MBC3 RTC: written values are visible only after the next latch', () => {
    const { set, latch, get } = rtcCart();
    set(0x0C, 0x40);
    set(0x09, 0x10); latch();
    set(0x09, 0x20);
    assert.equal(get(0x09), 0x10);
    latch();
    assert.equal(get(0x09), 0x20);
});

test('MBC3 RTC: prescaler survives savestates and battery saves; old states still resume', () => {
    const a = rtcCart();
    a.set(0x08, 0);
    a.clock.t += 700;
    const s = JSON.parse(JSON.stringify(a.m.save()));
    assert.equal(s.rtcSub, 700);
    const b = rtcCart();
    b.clock.t = a.clock.t;
    b.m.load(s);
    b.clock.t += 299; b.latch(); assert.equal(b.get(0x08), 0);
    b.clock.t += 2; b.latch(); assert.equal(b.get(0x08), 1);
    // battery file: same 13-byte trailer, timestamp = start of the current second
    const out = a.m.exportBatteryRam();
    assert.equal(out.length, 32768 + 13);
    const c = rtcCart();
    c.clock.t = a.clock.t + 300;
    c.m.importBatteryRam(out);
    c.latch(); assert.equal(c.get(0x08), 1);
    // a state written before rtcSub existed: the fraction is still in now - rtcLast
    delete s.rtcSub;
    s.rtcLast -= 700;
    const d = rtcCart();
    d.clock.t = a.clock.t;
    d.m.load(s);
    d.clock.t += 299; d.latch(); assert.equal(d.get(0x08), 0);
    d.clock.t += 2; d.latch(); assert.equal(d.get(0x08), 1);
});

// ---- MBC7 ----
function mbc7() {
    const m = mk({ type: 0x22, banks: 8 });
    m.writeByte(0x0000, 0x0A);
    m.writeByte(0x4000, 0x40);
    return m;
}
const ee = (m, v) => m.writeByte(0xA080, v);
const eeBit = (m, b) => { ee(m, 0x80 | (b << 1)); ee(m, 0xC0 | (b << 1)); };
const eeSend = (m, bits, n) => { for (let i = n - 1; i >= 0; i--) eeBit(m, (bits >> i) & 1); };
const eeCmd = (m, cmd10) => { ee(m, 0x00); ee(m, 0x80); eeBit(m, 0); eeBit(m, 1); eeSend(m, cmd10, 10); };
const eeOut = (m, n) => { let v = 0; for (let i = 0; i < n; i++) { ee(m, 0x80); ee(m, 0xC0); v = (v << 1) | (m.readByte(0xA080) & 1); } return v; };
const eeRead = (m, a) => { eeCmd(m, (0b10 << 8) | a); const v = eeOut(m, 16); ee(m, 0x00); return v; };
const eeWrite = (m, a, d) => { eeCmd(m, (0b01 << 8) | a); eeSend(m, d, 16); ee(m, 0x00); };

test('MBC7: ROM banking, both RAM enables, accelerometer latch and tilt input', () => {
    const m = mk({ type: 0x22, banks: 8 });
    assert.equal(m.mbcType, 7);
    assert.ok(m.hasBattery);
    m.writeByte(0x2000, 5); assert.equal(bankAt4000(m), 5);
    m.writeByte(0x2000, 0); assert.equal(bankAt4000(m), 0);
    assert.equal(bankAt0000(m), 0);
    assert.equal(m.readByte(0xA020), 0xFF);   // not enabled
    m.writeByte(0x0000, 0x0A);
    assert.equal(m.readByte(0xA020), 0xFF);   // second enable missing
    m.writeByte(0x4000, 0x40);
    assert.equal(m.readByte(0xA020), 0x00);   // 8000 before the first latch
    assert.equal(m.readByte(0xA030), 0x80);
    assert.equal(m.readByte(0xA060), 0x00);
    assert.equal(m.readByte(0xA070), 0xFF);
    assert.equal(m.readByte(0xA0F0), 0xFF);
    assert.equal(m.readByte(0xB020), 0xFF);
    assert.equal(m.readByte(0xAF25), 0x00);   // bits 0-3 and 8-11 of the address are ignored

    m.setTilt(1, -0.5);                       // right, up
    m.writeByte(0xA000, 0x55); m.writeByte(0xA010, 0xAA);
    const x = m.readByte(0xA020) | (m.readByte(0xA030) << 8);
    const y = m.readByte(0xA040) | (m.readByte(0xA050) << 8);
    assert.equal(x, 0x81D0 - 0x70);
    assert.equal(y, 0x81D0 + 0x38);
    m.setTilt(0, 0);
    m.writeByte(0xA010, 0xAA);                // no re-latch without an erase
    assert.equal(m.readByte(0xA020) | (m.readByte(0xA030) << 8), x);
    m.writeByte(0xA000, 0x55);
    assert.equal(m.readByte(0xA020) | (m.readByte(0xA030) << 8), 0x8000);
    m.writeByte(0xA010, 0xAA);
    assert.equal(m.readByte(0xA040) | (m.readByte(0xA050) << 8), 0x81D0);
    m.setTilt(9, NaN);                        // clamped / sanitised
    m.writeByte(0xA000, 0x55); m.writeByte(0xA010, 0xAA);
    assert.equal(m.readByte(0xA020) | (m.readByte(0xA030) << 8), 0x81D0 - 0x70);
    assert.equal(m.readByte(0xA040) | (m.readByte(0xA050) << 8), 0x81D0);
    m.writeByte(0x0000, 0x00);
    assert.equal(m.readByte(0xA020), 0xFF);
    mk({ type: 0x01 }).setTilt(1, 1);         // ignored by other carts
});

test('MBC7: 93LC56 EEPROM read / write / erase sequences, write protection, busy flag', () => {
    const m = mbc7();
    assert.equal(m.eram.length, 256);
    assert.equal(eeRead(m, 0), 0xFFFF);       // blank EEPROM
    eeWrite(m, 3, 0x1234);                    // EWDS by default: ignored
    assert.equal(eeRead(m, 3), 0xFFFF);
    m.ramDirty = false;
    eeCmd(m, 0b0011000000); ee(m, 0x00);      // EWEN
    eeWrite(m, 3, 0x1234);
    assert.equal(m.ramDirty, true);
    assert.equal(m.eram[6], 0x34); assert.equal(m.eram[7], 0x12); // little-endian words
    // busy then ready on DO after a programming command
    ee(m, 0x80);
    assert.equal(eeOut(m, 3), 0b001);
    ee(m, 0x00);
    assert.equal(eeRead(m, 3), 0x1234);
    assert.equal(eeRead(m, 0x7F), 0xFFFF);
    eeWrite(m, 0x7F, 0xBEEF);
    assert.equal(eeRead(m, 0x7F), 0xBEEF);
    assert.equal(m.readByte(0xA080) & 0xC2, 0x00); // pins read back (CS low)
    ee(m, 0xC2);
    assert.equal(m.readByte(0xA080) & 0xC2, 0xC2);
    ee(m, 0x00);
    eeCmd(m, (0b11 << 8) | 3); ee(m, 0x00);   // ERASE
    assert.equal(eeRead(m, 3), 0xFFFF);
    assert.equal(eeRead(m, 0x7F), 0xBEEF);
    eeCmd(m, 0b0001000000); eeSend(m, 0xA55A, 16); ee(m, 0x00); // WRAL
    for (const a of [0, 1, 64, 127]) assert.equal(eeRead(m, a), 0xA55A);
    eeCmd(m, 0b0010000000); ee(m, 0x00);      // ERAL
    for (const a of [0, 127]) assert.equal(eeRead(m, a), 0xFFFF);
    eeCmd(m, 0b0000000000); ee(m, 0x00);      // EWDS
    eeWrite(m, 5, 0x0000);
    assert.equal(eeRead(m, 5), 0xFFFF);
    // dropping CS in the middle of a command aborts it
    eeCmd(m, 0b0011000000); ee(m, 0x00);
    ee(m, 0x80); eeBit(m, 1); eeSend(m, 0b01, 2); ee(m, 0x00);
    eeWrite(m, 9, 0x4242);
    assert.equal(eeRead(m, 9), 0x4242);
});

test('MBC7: EEPROM is the battery save; savestate round trip mid-transfer', () => {
    const m = mbc7();
    eeCmd(m, 0b0011000000); ee(m, 0x00);
    eeWrite(m, 10, 0xCAFE);
    const bat = m.exportBatteryRam();
    assert.equal(bat.length, 256);
    const m2 = mbc7();
    m2.importBatteryRam(bat);
    assert.equal(eeRead(m2, 10), 0xCAFE);
    m.setTilt(-1, 1);
    m.writeByte(0xA000, 0x55); m.writeByte(0xA010, 0xAA);
    m.writeByte(0x2000, 3);
    eeCmd(m, (0b10 << 8) | 10);
    const first = eeOut(m, 5);                // interrupted read: 5 of 16 bits
    const s = JSON.parse(JSON.stringify(m.save()));
    const m3 = mk({ type: 0x22, banks: 8 });
    m3.load(s);
    assert.equal(bankAt4000(m3), 3);
    assert.equal(m3.readByte(0xA020) | (m3.readByte(0xA030) << 8), 0x81D0 + 0x70);
    assert.equal((first << 11) | eeOut(m3, 11), 0xCAFE);
    const old = { ...s }; delete old.mapper;   // state without mapper data: power-on registers
    m3.load(old);
    assert.equal(m3.readByte(0xA020), 0xFF);
});

// ---- HuC1 ----
test('HuC1: banking, RAM without enable, IR mode reads "no light"', () => {
    const m = mk({ type: 0xFF, banks: 64, ramCode: 3 });
    assert.equal(m.mbcType, 0xC1);
    assert.ok(m.hasBattery);
    m.writeByte(0x2000, 0x3F); assert.equal(bankAt4000(m), 0x3F);
    m.writeByte(0x2000, 0x00); assert.equal(bankAt4000(m), 0);
    m.writeByte(0x2000, 0x07); assert.equal(bankAt4000(m), 7);
    m.writeByte(0xA123, 0x5A);                 // no enable needed
    assert.equal(m.readByte(0xA123), 0x5A);
    assert.equal(m.ramDirty, true);
    m.writeByte(0x4000, 2); m.writeByte(0xA123, 0x77);
    assert.equal(m.eram[2 * 8192 + 0x123], 0x77);
    m.writeByte(0x4000, 0); assert.equal(m.readByte(0xA123), 0x5A);
    m.writeByte(0x0000, 0x0E);                 // IR mode
    assert.equal(m.readByte(0xA123), 0xC0);
    m.writeByte(0xA123, 0x01);                 // LED on, RAM untouched
    m.writeByte(0x0000, 0x0A);                 // back to RAM mode
    assert.equal(m.readByte(0xA123), 0x5A);
    m.writeByte(0x6000, 0x01);                 // no effect
    assert.equal(bankAt4000(m), 7);
    m.writeByte(0x0000, 0x0E); m.writeByte(0x4000, 2);
    const s = JSON.parse(JSON.stringify(m.save()));
    const m2 = mk({ type: 0xFF, banks: 64, ramCode: 3 });
    m2.load(s);
    assert.equal(bankAt4000(m2), 7);
    assert.equal(m2.readByte(0xA123), 0xC0);
    m2.writeByte(0x0000, 0x00);
    assert.equal(m2.readByte(0xA123), 0x77);
});

// ---- HuC-3 ----
function huc3() {
    const m = mk({ type: 0xFE, banks: 64, ramCode: 3 });
    const clock = { t: 50_000_000 };
    m.now = () => clock.t;
    m.loadRom(m.rom); // re-create the mapper with the test clock
    return { m, clock };
}
// command sequence as the games do it; returns the result nybble
function hucCmd(m, cmd, arg = 0) {
    m.writeByte(0x0000, 0x0D);
    assert.equal(m.readByte(0xA000) & 1, 1);   // ready
    m.writeByte(0x0000, 0x0B); m.writeByte(0xA000, (cmd << 4) | arg);
    m.writeByte(0x0000, 0x0D); m.writeByte(0xA000, 0xFE);
    m.writeByte(0x0000, 0x0C);
    const r = m.readByte(0xA000);
    assert.equal((r >> 4) & 7, cmd);
    return r & 0x0F;
}
const hucAddr = (m, a) => { hucCmd(m, 4, a & 0xF); hucCmd(m, 5, a >> 4); };
const hucWrite = (m, a, v, n) => { hucAddr(m, a); for (let i = 0; i < n; i++) hucCmd(m, 3, (v >> (4 * i)) & 0xF); };
const hucRead = (m, a, n) => { hucAddr(m, a); let v = 0; for (let i = 0; i < n; i++) v |= hucCmd(m, 1) << (4 * i); return v; };
const hucSetTime = (m, mins, days) => { hucWrite(m, 0, mins | (days << 12), 6); hucCmd(m, 6, 1); };
const hucTime = (m) => { hucCmd(m, 6, 0); const v = hucRead(m, 0, 6); return [v & 0xFFF, v >> 12]; };

test('HuC-3: register select, RAM read-only mode, IR, ROM banking', () => {
    const { m } = huc3();
    assert.equal(m.mbcType, 0xC3);
    assert.ok(m.hasBattery);
    m.writeByte(0x2000, 0x00); assert.equal(bankAt4000(m), 0);
    m.writeByte(0x2000, 0x3F); assert.equal(bankAt4000(m), 0x3F);
    m.writeByte(0x0000, 0x0A); m.writeByte(0xA010, 0x42);
    m.writeByte(0x4000, 1); m.writeByte(0xA010, 0x43);
    m.writeByte(0x0000, 0x00);                 // RAM read only
    m.writeByte(0xA010, 0x99);
    assert.equal(m.readByte(0xA010), 0x43);
    m.writeByte(0x4000, 0); assert.equal(m.readByte(0xA010), 0x42);
    m.writeByte(0x0000, 0x0E); assert.equal(m.readByte(0xA010), 0xC0);
    m.writeByte(0x0000, 0x07); assert.equal(m.readByte(0xA010), 0xFF);
    m.writeByte(0xA010, 0x11);
    m.writeByte(0x0000, 0x0A); assert.equal(m.readByte(0xA010), 0x42);
    assert.equal(hucCmd(m, 6, 2), 1);          // status request
});

test('HuC-3: RTC commands, time keeping, event time, battery save', () => {
    const { m, clock } = huc3();
    hucSetTime(m, 1430, 7);
    assert.deepEqual(hucTime(m), [1430, 7]);
    clock.t += 59_000; assert.deepEqual(hucTime(m), [1430, 7]);
    clock.t += 1_000; assert.deepEqual(hucTime(m), [1431, 7]);
    clock.t += 9 * 60_000; assert.deepEqual(hucTime(m), [0, 8]); // midnight
    // nybble memory: write, auto-increment, read back
    hucWrite(m, 0x26, 0x2, 1); hucWrite(m, 0x27, 0x1, 1);
    assert.equal(hucRead(m, 0x26, 2), 0x12);
    // setting the time moves the event time along (remaining duration kept)
    hucWrite(m, 0x58, 100, 3); hucWrite(m, 0x5B, 9, 3); // event: day 9, minute 100
    hucSetTime(m, 0, 10);                              // +2 days
    assert.equal(hucRead(m, 0x58, 3), 100);
    assert.equal(hucRead(m, 0x5B, 3), 11);
    // live counters at 10-15
    assert.equal(hucRead(m, 0x13, 3), 10);
    // battery: RAM + 140 byte trailer; time keeps running while "switched off"
    m.writeByte(0x0000, 0x0A); m.writeByte(0xA000, 0x66);
    const bat = m.exportBatteryRam();
    assert.equal(bat.length, 32768 + 140);
    const n = huc3();
    n.clock.t = clock.t + 3 * 3600_000;
    n.m.importBatteryRam(bat);
    assert.deepEqual(hucTime(n.m), [180, 10]);
    assert.equal(hucRead(n.m, 0x27, 1), 1);
    n.m.writeByte(0x0000, 0x0A); assert.equal(n.m.readByte(0xA000), 0x66);
    const short = huc3();                       // RAM-only file (no trailer): clock untouched
    short.m.importBatteryRam(bat.subarray(0, 32768));
    assert.deepEqual(hucTime(short.m), [0, 0]);
});

test('HuC-3: savestate round trip', () => {
    const { m, clock } = huc3();
    hucSetTime(m, 500, 3);
    m.writeByte(0x2000, 9);
    m.writeByte(0x0000, 0x0B); m.writeByte(0xA000, 0x13);
    const s = JSON.parse(JSON.stringify(m.save()));
    const n = huc3();
    n.clock.t = clock.t + 120_000;
    n.m.load(s);
    assert.equal(bankAt4000(n.m), 9);
    n.m.writeByte(0x0000, 0x0C);
    assert.equal((n.m.readByte(0xA000) >> 4) & 7, 1); // mailbox kept
    assert.deepEqual(hucTime(n.m), [502, 3]);
});

// ---- Pocket Camera ----
function camera() {
    const m = mk({ type: 0xFC, banks: 64, ramCode: 4 });
    const clock = { t: 10_000 };
    m.now = () => clock.t;
    return { m, clock };
}
function camSetup(m, { exposure = 0x0300, trigger = 0x03, thresholds = [0x80, 0x90, 0xA0] } = {}) {
    m.writeByte(0x4000, 0x10);
    m.writeByte(0xA001, 0x00);
    m.writeByte(0xA002, exposure >> 8); m.writeByte(0xA003, exposure & 0xFF);
    m.writeByte(0xA004, 0x00); m.writeByte(0xA005, 0x00);
    for (let i = 0; i < 16; i++) for (let k = 0; k < 3; k++) m.writeByte(0xA006 + i * 3 + k, thresholds[k]);
    m.writeByte(0xA000, trigger);
}

test('Pocket Camera: banking, RAM enable, register bank', () => {
    const { m } = camera();
    assert.equal(m.mbcType, 0xCA);
    assert.ok(m.hasBattery);
    assert.equal(m.eram.length, 131072);
    m.writeByte(0x2000, 0x00); assert.equal(bankAt4000(m), 0);
    m.writeByte(0x2000, 0x3F); assert.equal(bankAt4000(m), 0x3F);
    m.writeByte(0xA000, 0x12);                 // RAM writes need the enable...
    assert.equal(m.readByte(0xA000), 0x00);    // ...reads do not
    m.writeByte(0x0000, 0x0A);
    m.writeByte(0x4000, 0x0F); m.writeByte(0xA000, 0x34);
    assert.equal(m.eram[15 * 8192], 0x34);
    m.writeByte(0x4000, 0x10);                 // registers
    assert.equal(m.readByte(0xA000), 0x00);
    m.writeByte(0xA001, 0xFF);
    assert.equal(m.readByte(0xA001), 0x00);    // write-only
    m.writeByte(0xA000, 0xF6);
    assert.equal(m.readByte(0xA000), 0x06);    // 3 bits
    assert.equal(m.readByte(0xA080), 0x06);    // mirrored every 0x80
    m.writeByte(0x4000, 0x0F);
    assert.equal(m.readByte(0xA000), 0x34);
});

test('Pocket Camera: capture timing, busy RAM, image written to A100 from the source', () => {
    const { m, clock } = camera();
    m.writeByte(0x0000, 0x0A);
    m.cameraSource = () => new Uint8Array(128 * 112).fill(255); // white
    camSetup(m);
    assert.equal(m.readByte(0xA000) & 1, 1);   // busy
    m.writeByte(0x4000, 0x00);
    assert.equal(m.readByte(0xA100), 0x00);    // RAM reads 00 while busy
    m.writeByte(0xA100, 0x55);                 // and ignores writes
    // 32446 + 512 + 16 * 0x300 M-cycles = 43.15 ms
    clock.t += 43;
    m.writeByte(0x4000, 0x10);
    assert.equal(m.readByte(0xA000) & 1, 1);
    clock.t += 1;
    assert.equal(m.readByte(0xA000), 0x02);
    m.writeByte(0x4000, 0x00);
    // white: 128 + 127/8 = 143 -> between thresholds 1 and 2 -> colour 2 (00 FF per row)
    assert.equal(m.readByte(0xA100), 0x00);
    assert.equal(m.readByte(0xA101), 0xFF);
    assert.equal(m.readByte(0xA100 + 0xDFE), 0x00);
    assert.equal(m.readByte(0xA100 + 0xDFF), 0xFF);
    assert.equal(m.readByte(0xA0FF), 0x00);    // outside the picture: untouched
    assert.equal(m.readByte(0xAF00), 0x00);
    // black source, given as an array: 112 -> below the first threshold -> colour 3
    m.cameraSource = new Uint8Array(128 * 112);
    camSetup(m);
    clock.t += 100;
    m.writeByte(0x4000, 0x00);
    assert.equal(m.readByte(0xA100), 0xFF);
    assert.equal(m.readByte(0xA101), 0xFF);
    // no source: deterministic test pattern, same as the exported pipeline
    m.cameraSource = null;
    camSetup(m, { thresholds: [0x88, 0x8C, 0x90] });
    clock.t += 100;
    m.writeByte(0x4000, 0x00);
    const regs = new Uint8Array(0x36);
    regs[0] = 0x03; regs[2] = 0x03; regs.fill(0x88, 6); for (let i = 0; i < 16; i++) { regs[7 + i * 3] = 0x8C; regs[8 + i * 3] = 0x90; }
    const expect = cameraProcess(cameraTestPattern(), regs);
    const got = new Uint8Array(0xE00);
    for (let i = 0; i < 0xE00; i++) got[i] = m.readByte(0xA100 + i);
    assert.deepEqual(got, expect);
    assert.ok(new Set(got).size > 2, 'the pattern is not flat');
    // invalid source (too small): falls back to the pattern
    m.cameraSource = () => new Uint8Array(10);
    camSetup(m, { thresholds: [0x88, 0x8C, 0x90] });
    clock.t += 100;
    m.writeByte(0x4000, 0x00);
    for (let i = 0; i < 0xE00; i += 97) assert.equal(m.readByte(0xA100 + i), expect[i]);
});

test('Pocket Camera: stopping a capture, savestate mid-capture, battery save', () => {
    const { m, clock } = camera();
    m.cameraSource = () => new Uint8Array(128 * 112).fill(255);
    camSetup(m);
    m.writeByte(0xA000, 0x00);                 // stop
    clock.t += 100;
    assert.equal(m.readByte(0xA000), 0x00);
    m.writeByte(0x4000, 0x00);
    assert.equal(m.readByte(0xA101), 0x00);    // nothing written
    camSetup(m, { exposure: 0x1000 });         // 32958 + 65536 M-cycles ~ 93.9 ms
    clock.t += 50;
    const s = JSON.parse(JSON.stringify(m.save()));
    const n = camera();
    n.clock.t = 500_000;
    n.m.cameraSource = new Uint8Array(128 * 112); // black: the picture is taken when it completes
    n.m.load(s);
    n.m.writeByte(0x4000, 0x10);
    assert.equal(n.m.readByte(0xA000) & 1, 1);
    n.clock.t += 44;
    assert.equal(n.m.readByte(0xA000) & 1, 0);
    n.m.writeByte(0x4000, 0x00);
    assert.equal(n.m.readByte(0xA101), 0xFF);
    assert.equal(n.m.ramDirty, true);
    const bat = n.m.exportBatteryRam();
    assert.equal(bat.length, 131072);
    assert.equal(bat[0x101], 0xFF);
});

// ---- MMM01 ----
function mmm01Rom({ banks = 16, gameType = 0x01, ramCode = 3 } = {}) {
    const rom = makeRom({ type: gameType, banks, ramCode: 0 });
    const logo = [0xCE, 0xED, 0x66, 0x66, 0xCC, 0x0D];
    const menu = rom.length - 0x8000;
    for (let i = 0; i < logo.length; i++) { rom[0x104 + i] = logo[i]; rom[menu + 0x104 + i] = logo[i]; }
    rom[menu + 0x147] = 0x0D; // MMM01+RAM+BATTERY
    rom[menu + 0x149] = ramCode;
    return rom;
}
function mkMmm01(opts) { const m = new MMU(); m.verbose = false; m.loadRom(mmm01Rom(opts)); return m; }

test('MMM01: detected from the menu header, boots unmapped into the last 32 KiB', () => {
    const m = mkMmm01();
    assert.equal(m.mbcType, 0x0B);
    assert.ok(m.hasBattery);
    assert.equal(m.eram.length, 32768);
    assert.equal(bankAt0000(m), 14);
    assert.equal(bankAt4000(m), 15);
    m.writeByte(0x2000, 0x03);                 // the menu's bank writes do not map anything yet
    assert.equal(bankAt4000(m), 15);
    // a plain MBC1 ROM with the same header layout is not an MMM01
    const plain = mk({ type: 0x01, banks: 16 });
    assert.equal(plain.mbcType, 1);
});

test('MMM01: game selection with masks, then MBC1 behaviour inside the game', () => {
    const m = mkMmm01();
    // select a 64 KiB game at banks 4-7: ROM bank low = 4, mask bits 2-4 (6000 bits 2-5 = 0b1110)
    m.writeByte(0x2000, 0x04);
    m.writeByte(0x6000, 0x38);
    m.writeByte(0x4000, 0x00);
    m.writeByte(0x0000, 0x40);                 // map
    assert.equal(bankAt0000(m), 4);
    assert.equal(bankAt4000(m), 5);            // game bank 0 -> 1
    m.writeByte(0x2000, 0x02); assert.equal(bankAt4000(m), 6);
    m.writeByte(0x2000, 0x1F); assert.equal(bankAt4000(m), 7); // masked bits stay
    m.writeByte(0x2000, 0x60); assert.equal(bankAt4000(m), 5); // mid bits locked after mapping
    m.writeByte(0x0000, 0x00);                 // cannot unmap
    m.writeByte(0x6000, 0x00);                 // mask locked too
    m.writeByte(0x2000, 0x1F); assert.equal(bankAt4000(m), 7);
    // RAM: enable, MBC1 mode 1 banks with RAM bank low
    m.writeByte(0x0000, 0x0A);
    m.writeByte(0x6000, 0x01);
    m.writeByte(0x4000, 0x02);
    m.writeByte(0xA005, 0x77);
    assert.equal(m.eram[2 * 8192 + 5], 0x77);
    assert.equal(m.ramDirty, true);
    m.writeByte(0x6000, 0x00);                 // mode 0: RAM bank 0
    assert.equal(m.readByte(0xA005), 0x00);
    m.writeByte(0x0000, 0x00);
    assert.equal(m.readByte(0xA005), 0xFF);
    // savestate round trip
    m.writeByte(0x0000, 0x0A); m.writeByte(0x6000, 0x01);
    const s = JSON.parse(JSON.stringify(m.save()));
    const n = mkMmm01();
    n.load(s);
    assert.equal(bankAt0000(n), 4);
    assert.equal(bankAt4000(n), 7);
    assert.equal(n.readByte(0xA005), 0x77);
});

test('MMM01: RAM bank mask, ROM bank high/mid select and the MBC1 mode lock', () => {
    const m = mkMmm01({ banks: 512 });         // 8 MiB
    m.writeByte(0x2000, 0x60 | 0x00);          // mid = 3
    m.writeByte(0x6000, 0x3C);                 // mask 11110: 32 KiB game
    m.writeByte(0x4000, 0x40 | 0x20 | 0x04 | 0x01); // mode lock, ROM high 2, RAM high 1, RAM low 1
    m.writeByte(0x0000, 0x30 | 0x40);          // RAM mask 11, map
    const base = (3 << 5) | (2 << 7);
    assert.equal(bankAt0000(m), base);
    assert.equal(bankAt4000(m), base | 1);
    m.writeByte(0x6000, 0x01);                 // mode write disabled: stays 0
    m.writeByte(0x4000, 0x02);                 // RAM bank low is masked: stays 1
    m.writeByte(0x0000, 0x0A);
    m.writeByte(0xA000, 0x99);
    assert.equal(m.eram[((1 | (1 << 2)) % 4) * 8192], 0x99); // 32 KiB RAM wraps the 4-bit bank
});

test('unsupported cartridge types still fall back to no mapper', () => {
    const m = mk({ type: 0x21, banks: 4 }); // no such cartridge type
    assert.equal(m.mbcType, 0);
    assert.equal(m.mapper, null);
    m.writeByte(0x2000, 2);
    assert.equal(bankAt4000(m), 1);
});

test('cheats hook: ROM reads go through cheats.romPatch only while patches exist; ROM image and savestate are untouched', () => {
    const m = mk({ type: 0, banks: 2 });
    assert.equal(m.cheats, null, 'no cheats by default');
    assert.equal(m.readByte(0x0100), 0);
    assert.equal(m.readByte(0x4100), 1);
    const calls = [];
    let patches = true;
    m.cheats = {
        get hasRomPatches() { return patches; },
        romPatch(addr, v) { calls.push([addr, v]); return addr === 0x4100 ? 0x77 : v; },
    };
    assert.equal(m.readByte(0x4100), 0x77, 'switchable bank patched');
    assert.equal(m.readByte(0x0100), 0, 'unpatched address passes the byte through');
    assert.deepEqual(calls, [[0x4100, 1], [0x0100, 0]]);
    assert.equal(m.rom[0x4100], 1, 'the ROM image is not modified');
    assert.equal(m.readByte(0x8000 - 1) , 0xE1 & 0xFF, 'last byte of bank 1');
    // the save format does not know about cheats
    assert.ok(!JSON.stringify(m.save()).includes('cheat'));
    patches = false;
    calls.length = 0;
    assert.equal(m.readByte(0x4100), 1, 'hasRomPatches false: no patching');
    assert.equal(calls.length, 0);
    // non-ROM areas are never passed through
    m.writeByte(0xC000, 0x12);
    patches = true;
    assert.equal(m.readByte(0xC000), 0x12);
    assert.equal(calls.length, 0);
    // header parsing (loadRom) ignores installed cheats
    m.loadRom(makeRom({ type: 1, banks: 2 }));
    assert.equal(m.mbcType, 1);
    assert.equal(calls.length, 0);
});

// ============================================================================
// Boot ROM, MBC6, TAMA5, infrared, rumble, MBC30, common .sav layout, GameShark banks
// ============================================================================
const quiet = (fn) => { const l = console.log; console.log = () => {}; try { return fn(); } finally { console.log = l; } };
const json = (o) => JSON.parse(JSON.stringify(o));

// ---- boot ROM ----
function dmgBoot() {
    const b = new Uint8Array(256).fill(0x00);   // NOP sled
    b[0xFC] = 0x3E; b[0xFD] = 0x01;             // ld a,1
    b[0xFE] = 0xE0; b[0xFF] = 0x50;             // ldh (FF50),a  -> unmap, falls into the cartridge at 0100
    b[0x10] = 0xAB;                              // marker
    return b;
}
function cgbBoot() {
    const b = new Uint8Array(2304);
    for (let i = 0; i < b.length; i++) b[i] = 0xC0 | (i & 0x3F);
    return b;
}

test('boot ROM: DMG overlay 0000-00FF, unmapped by a non-zero write to FF50, one way', () => {
    const m = mk({ type: 0, banks: 2 });
    assert.equal(m.hasBootRom, false);
    assert.deepEqual(m.loadBootRom(new Uint8Array(100)).ok, false);       // wrong size
    assert.equal(m.loadBootRom(dmgBoot()).ok, true);
    assert.equal(m.hasBootRom, true);
    assert.equal(m.bootRomKind, 'dmg');
    assert.equal(m.bootRomActive, false, 'installing does not touch a running game');
    assert.equal(m.startBoot(), true);
    assert.equal(m.bootRomActive, true);
    assert.equal(m.readByte(0x10), 0xAB);
    assert.equal(m.readByte(0x00), 0x00);
    assert.equal(m.readByte(0x100), 0x00, 'cartridge byte 0100 (marker of bank 0) shows above the boot ROM');
    assert.equal(m.readByte(0x3FFF), 0xE0);
    m.writeByte(0xFF50, 0x00);                                            // zero does not unmap
    assert.equal(m.bootRomActive, true);
    m.writeByte(0xFF50, 0x01);
    assert.equal(m.bootRomActive, false);
    assert.equal(m.readByte(0x10), 0x00, 'the cartridge shows through again');
    assert.equal(m.readByte(0xFF50), 0xFF);
    m.writeByte(0xFF50, 0x00);
    assert.equal(m.bootRomActive, false, 'cannot be mapped again by software');
    assert.equal(m.startBoot(), true);
    assert.equal(m.bootRomActive, true, 'a cold start maps it again');
    assert.equal(m.loadBootRom(null).ok, true);
    assert.equal(m.bootRomActive, false);
    assert.equal(m.startBoot(), false);
});

test('boot ROM: CGB image covers 0000-00FF and 0200-08FF, the header page 0100-01FF is the cartridge', () => {
    const m = mk({ type: 0, banks: 2, cgb: 0x80 });
    const boot = cgbBoot();
    assert.equal(m.loadBootRom(boot).kind, 'cgb');
    m.startBoot();
    for (const a of [0x00, 0xFF, 0x200, 0x4AB, 0x8FF]) assert.equal(m.readByte(a), boot[a], a.toString(16));
    assert.equal(m.readByte(0x143), 0x80, 'header byte');
    assert.equal(m.readByte(0x900), 0x00, 'above the boot ROM: cartridge');
    m.writeByte(0xFF50, 0x11);
    assert.equal(m.readByte(0x4AB), 0x00);
});

test('boot ROM: loadRom maps it with power-on state (IF = 0), without it the post-boot IF = E1 stays', () => {
    const m = new MMU(); m.verbose = false;
    m.loadRom(makeRom({ type: 0 }));
    assert.equal(m.bootRomActive, false);
    assert.equal(m.readByte(0xFF0F), 0xE1);
    m.loadBootRom(dmgBoot());
    m.loadRom(makeRom({ type: 0 }));
    assert.equal(m.bootRomActive, true);
    assert.equal(m.readByte(0xFF0F), 0xE0);
    // startBoot keeps cartridge RAM and clears the rest
    const c = mk({ type: 0x1B, banks: 4, ramCode: 3 });
    c.loadBootRom(dmgBoot());
    c.writeByte(0x0000, 0x0A); c.writeByte(0xA000, 0x42); c.writeByte(0xC000, 0x99); c.writeByte(0xFF80, 0x11);
    c.writeByte(0x2000, 3);
    c.startBoot();
    assert.equal(c.eram[0], 0x42);
    assert.equal(c.readByte(0xC000), 0x00);
    assert.equal(c.readByte(0xFF80), 0x00);
    assert.equal(c.ramEnabled, false);
    assert.equal(bankAt4000(c), 1);
});

test('boot ROM: state survives savestates, a CPU runs it from 0000 into the cartridge at 0100', () => {
    const m = new MMU(); m.verbose = false;
    m.loadBootRom(dmgBoot());
    m.loadRom(makeRom({ type: 0 }));
    const s = json(m.save());
    assert.equal(s.bootRomActive, true);
    const m2 = new MMU(); m2.verbose = false;
    m2.loadBootRom(dmgBoot());
    m2.loadRom(makeRom({ type: 0 }));
    m2.writeByte(0xFF50, 1);
    m2.load(s);
    assert.equal(m2.bootRomActive, true);
    const m3 = new MMU(); m3.verbose = false; m3.loadRom(makeRom({ type: 0 })); // no boot ROM installed
    m3.load(s);
    assert.equal(m3.bootRomActive, false);
    delete s.bootRomActive;
    m2.load(s);
    assert.equal(m2.bootRomActive, false, 'old states have no overlay');

    const cpu = new CPU(m);
    quiet(() => cpu.reset());
    Object.assign(cpu, { a: 0, f: 0, b: 0, c: 0, d: 0, e: 0, h: 0, l: 0, sp: 0, pc: 0 });
    let guard = 0;
    while (cpu.pc !== 0x100 && guard++ < 1000) cpu.step();
    assert.equal(cpu.pc, 0x100);
    assert.equal(m.bootRomActive, false);
    assert.equal(m.readByte(0x10), 0x00);
});

// ---- MBC6 ----
function mbc6() {
    const banks16 = 64; // 1 MiB = 128 banks of 8 KiB
    const rom = makeRom({ type: 0x20, banks: banks16, ramCode: 0 });
    for (let b = 0; b < banks16 * 2; b++) rom[b * 0x2000 + 0x20] = b;
    const m = new MMU(); m.verbose = false;
    m.loadRom(rom);
    return m;
}
const aWin = (m) => m.readByte(0x4020), bWin = (m) => m.readByte(0x6020);
// flash command cycle: AA @ 5555, 55 @ 2AAA, then v @ 5555 (chip addresses seen through window A)
function fcmd(m, v, lastBank = 2, lastAddr = 0x5555) {
    m.writeByte(0x2000, 2); m.writeByte(0x5555, 0xAA);
    m.writeByte(0x2000, 1); m.writeByte(0x4AAA, 0x55);
    m.writeByte(0x2000, lastBank); m.writeByte(lastAddr, v);
}
const flashOn = (m, we = false) => { m.writeByte(0x0C00, 1); m.writeByte(0x2800, 8); m.writeByte(0x1000, we ? 1 : 0); };

test('MBC6: two independent 8 KiB ROM windows, two 4 KiB RAM windows', () => {
    const m = mbc6();
    assert.equal(m.mbcType, 6);
    assert.ok(m.hasBattery);
    assert.equal(m.eram.length, 32768, 'header size 0 -> 32 KiB');
    assert.equal(aWin(m), 2); assert.equal(bWin(m), 3);
    m.writeByte(0x2000, 10); assert.equal(aWin(m), 10); assert.equal(bWin(m), 3);
    m.writeByte(0x3000, 11); assert.equal(aWin(m), 10); assert.equal(bWin(m), 11);
    m.writeByte(0x3000, 77); assert.equal(bWin(m), 77);
    m.writeByte(0x2000, 100); m.writeByte(0x3000, 101);
    assert.equal(aWin(m), 100); assert.equal(bWin(m), 101);
    assert.equal(m.readByte(0x4000 + 0x1FFF), m.rom[100 * 0x2000 + 0x1FFF]);
    assert.equal(m.readByte(0x0020), 0, 'bank 0 fixed');
    m.writeByte(0x2000, 0xFF); assert.equal(aWin(m), 0x7F, '7 bit bank numbers');
    // RAM: disabled -> FF; windows are separate views
    m.writeByte(0xA000, 0x11); assert.equal(m.readByte(0xA000), 0xFF);
    m.writeByte(0x0000, 0x0A);
    m.writeByte(0x0400, 1); m.writeByte(0x0800, 2);
    m.writeByte(0xA010, 0x5A); m.writeByte(0xB010, 0xA5);
    assert.equal(m.eram[1 * 4096 + 0x10], 0x5A);
    assert.equal(m.eram[2 * 4096 + 0x10], 0xA5);
    m.writeByte(0x0800, 1); assert.equal(m.readByte(0xB010), 0x5A, 'both windows may show the same bank');
    m.writeByte(0x0400, 7); m.writeByte(0xA000, 1); assert.equal(m.eram[7 * 4096], 1);
    m.writeByte(0x0000, 0x00); assert.equal(m.readByte(0xA010), 0xFF);
    assert.equal(m.ramDirty, true);
});

test('MBC6 flash: ID mode, program (AND, 128 byte page), erase sector / chip, status, exit', () => {
    const m = mbc6();
    // flash not enabled: window shows open bus and writes are ignored
    m.writeByte(0x2800, 8);
    assert.equal(m.readByte(0x4000), 0xFF);
    flashOn(m);
    m.writeByte(0x2000, 0); assert.equal(m.readByte(0x4000), 0xFF, 'erased flash reads FF');
    fcmd(m, 0x90);
    m.writeByte(0x2000, 0);
    assert.equal(m.readByte(0x4000), 0xC2); assert.equal(m.readByte(0x4001), 0x81);
    m.writeByte(0x4000, 0xF0);
    assert.equal(m.readByte(0x4000), 0xFF);

    // program 128 bytes into sector 1 (flash bank 16 = chip 0x20000)
    const prog = (bank, off, f) => {
        fcmd(m, 0xA0);
        m.writeByte(0x2000, bank);
        for (let i = 0; i < 128; i++) m.writeByte(0x4000 + off + i, f(i));
        m.writeByte(0x4000 + off + 127, 0x00); // commit
    };
    prog(16, 0, (i) => i + 1);
    m.writeByte(0x2000, 16);
    assert.equal(m.readByte(0x4000), 0x80, 'status: done');
    m.writeByte(0x4000, 0xF0);
    assert.equal(m.readByte(0x4000), 1); assert.equal(m.readByte(0x407F), 128);
    assert.equal(m.readByte(0x4080), 0xFF, 'next page untouched');
    prog(16, 0, () => 0xF0);                       // programming only clears bits
    m.writeByte(0x2000, 16); m.writeByte(0x4000, 0xF0);
    assert.equal(m.readByte(0x4000), 1 & 0xF0); assert.equal(m.readByte(0x407F), 128 & 0xF0);
    assert.equal(m.ramDirty, true);

    // erase sector 1 (the last byte, 30, is written inside the sector)
    fcmd(m, 0x80);
    m.writeByte(0x2000, 2); m.writeByte(0x5555, 0xAA);
    m.writeByte(0x2000, 1); m.writeByte(0x4AAA, 0x55);
    m.writeByte(0x2000, 20); m.writeByte(0x4000, 0x30);
    assert.equal(m.readByte(0x4000), 0x80);
    m.writeByte(0x4000, 0xF0);
    m.writeByte(0x2000, 16); assert.equal(m.readByte(0x4000), 0xFF);

    // sector 0 needs flash write enable; sectors 1+ do not
    prog(0, 0, () => 0x12);
    m.writeByte(0x2000, 0); m.writeByte(0x4000, 0xF0); assert.equal(m.readByte(0x4000), 0xFF, 'sector 0 is write protected by default');
    m.writeByte(0x1000, 1);
    prog(0, 0, () => 0x12);
    m.writeByte(0x2000, 0); m.writeByte(0x4000, 0xF0); assert.equal(m.readByte(0x4000), 0x12);
    // chip erase clears everything writable
    prog(30, 0, () => 0x55);
    fcmd(m, 0x80); fcmd(m, 0x10);
    m.writeByte(0x4000, 0xF0);
    m.writeByte(0x2000, 0); assert.equal(m.readByte(0x4000), 0xFF);
    m.writeByte(0x2000, 30); assert.equal(m.readByte(0x4000), 0xFF);
    // flash disabled again: nothing is visible or writable
    m.writeByte(0x0C00, 0);
    assert.equal(m.readByte(0x4000), 0xFF);
});

test('MBC6 flash: sector 0 protect/unprotect, hidden region, both windows can address the chip', () => {
    const m = mbc6();
    flashOn(m, true);
    // protect sector 0 (60 / AA 55 / 20): status bit 1 set; the WE bit alone no longer unlocks it
    fcmd(m, 0x60); fcmd(m, 0x20);
    m.writeByte(0x2000, 0);
    assert.equal(m.readByte(0x4000), 0x82);
    m.writeByte(0x4000, 0xF0);
    fcmd(m, 0xA0); m.writeByte(0x2000, 0);
    for (let i = 0; i < 128; i++) m.writeByte(0x4000 + i, 0x00);
    m.writeByte(0x407F, 0x00);
    m.writeByte(0x4000, 0xF0);
    assert.equal(m.readByte(0x4000), 0xFF, 'protected');
    fcmd(m, 0x60); fcmd(m, 0x40);                          // unprotect
    m.writeByte(0x4000, 0xF0);
    fcmd(m, 0xA0); m.writeByte(0x2000, 0);
    for (let i = 0; i < 128; i++) m.writeByte(0x4000 + i, 0x3C);
    m.writeByte(0x407F, 0x00); m.writeByte(0x4000, 0xF0);
    assert.equal(m.readByte(0x4000), 0x3C);
    // hidden region: erase (60 04), program (60 E0), read (77 77)
    fcmd(m, 0x60); fcmd(m, 0x04); m.writeByte(0x4000, 0xF0);
    fcmd(m, 0x60); fcmd(m, 0xE0); m.writeByte(0x2000, 0);
    for (let i = 0; i < 128; i++) m.writeByte(0x4000 + i, i ^ 0x5A);
    m.writeByte(0x4000, 0xF0);
    fcmd(m, 0x77); fcmd(m, 0x77);
    m.writeByte(0x2000, 0);
    assert.equal(m.readByte(0x4000), 0x5A); assert.equal(m.readByte(0x4003), 3 ^ 0x5A);
    m.writeByte(0x4000, 0xF0);
    assert.equal(m.readByte(0x4000), 0x3C, 'array reads again');
    // window B works too (7555 / 6AAA)
    m.writeByte(0x2800, 0); m.writeByte(0x3800, 8);
    m.writeByte(0x3000, 2); m.writeByte(0x7555, 0xAA);
    m.writeByte(0x3000, 1); m.writeByte(0x6AAA, 0x55);
    m.writeByte(0x3000, 2); m.writeByte(0x7555, 0x90);
    m.writeByte(0x3000, 0);
    assert.equal(m.readByte(0x6000), 0xC2); assert.equal(m.readByte(0x6001), 0x81);
    m.writeByte(0x2000, 2);
    assert.equal(m.readByte(0x4020), 2, 'window A shows ROM meanwhile');
});

test('MBC6: flash and RAM persist in battery saves and savestates', () => {
    const m = mbc6();
    flashOn(m, false);
    fcmd(m, 0xA0); m.writeByte(0x2000, 40);
    for (let i = 0; i < 128; i++) m.writeByte(0x4000 + i, i);
    m.writeByte(0x407F, 0); m.writeByte(0x4000, 0xF0);
    m.writeByte(0x0000, 0x0A); m.writeByte(0xA123, 0x77);
    const sav = m.exportSave();
    assert.equal(sav.length, 32768 + 0x100000);
    assert.equal(sav[32768 + 40 * 0x2000 + 5], 5);
    assert.equal(sav[0x123], 0x77);
    const own = m.exportBatteryRam();
    assert.equal(own.length, 32768 + 0x100000 + 257);
    const m2 = mbc6();
    assert.deepEqual(m2.importSave(own), { ok: true, rtc: false });
    flashOn(m2); m2.writeByte(0x2000, 40);
    assert.equal(m2.readByte(0x4005), 5);
    const m3 = mbc6();
    assert.equal(m3.importSave(sav).ok, true);
    assert.equal(m3.importSave(sav.subarray(0, 100)).ok, false);
    flashOn(m3); m3.writeByte(0x2000, 40);
    assert.equal(m3.readByte(0x4005), 5);

    const st = json(m.save());
    const m4 = mbc6(); m4.load(st);
    m4.writeByte(0x2000, 40);
    assert.equal(m4.readByte(0x4005), 5);
    assert.equal(m4.readByte(0xA123), 0x77);
    // mid-command state is part of the savestate
    const m5 = mbc6(); flashOn(m5);
    m5.writeByte(0x2000, 2); m5.writeByte(0x5555, 0xAA);
    const m6 = mbc6(); m6.load(json(m5.save()));
    m6.writeByte(0x2000, 1); m6.writeByte(0x4AAA, 0x55); m6.writeByte(0x2000, 2); m6.writeByte(0x5555, 0x90);
    m6.writeByte(0x2000, 0);
    assert.equal(m6.readByte(0x4000), 0xC2);
});

// ---- TAMA5 ----
function tama(clock) {
    const rom = makeRom({ type: 0xFD, banks: 64, ramCode: 0 });
    const m = new MMU(); m.verbose = false;
    if (clock) m.now = () => clock.t;
    m.loadRom(rom);
    return m;
}
const tw = (m, reg, v) => { m.writeByte(0xA001, reg); m.writeByte(0xA000, v); };
const tr = (m) => { m.writeByte(0xA001, 0x0C); const lo = m.readByte(0xA000) & 0xF; m.writeByte(0xA001, 0x0D); return lo | ((m.readByte(0xA000) & 0xF) << 4); };
const tRtcWrite = (m, page, loc, data) => { tw(m, 6, 8); tw(m, 4, loc); tw(m, 5, data); tw(m, 7, page); };
const tRtcRead = (m, page, loc) => { tw(m, 6, 8); tw(m, 4, loc); tw(m, 7, page + 1); m.writeByte(0xA001, 0x0C); return m.readByte(0xA000) & 0xF; };
const tCmdRead = (m, address) => { tw(m, 6, 4 | ((address >> 4) & 1)); tw(m, 7, address & 0xF); return tr(m); };

test('TAMA5: ROM bank nybbles, ready flag, 32 byte RAM through the register protocol', () => {
    const m = tama();
    assert.equal(m.mbcType, 0xC5);
    assert.ok(m.hasBattery);
    assert.equal(m.eram.length, 32);
    tw(m, 0, 5); tw(m, 1, 2);
    assert.equal(bankAt4000(m), 0x25);
    tw(m, 0, 1); tw(m, 1, 0);
    assert.equal(bankAt4000(m), 1);
    m.writeByte(0xA001, 0x0A);
    assert.equal(m.readByte(0xA000), 0xF1);
    assert.equal(m.readByte(0xA001), 0xFF);
    // RAM write: address 0x13 (address bit 4 comes from register 6 bit 0), data 0xAB
    tw(m, 4, 0xB); tw(m, 5, 0xA); tw(m, 6, 1); tw(m, 7, 3);
    assert.equal(m.eram[0x13], 0xAB);
    assert.equal(m.ramDirty, true);
    // RAM read: register 6 = 2|1 selects read mode; low nybble through C, high through D
    tw(m, 6, 3); tw(m, 7, 3);
    assert.equal(tr(m), 0xAB);
    tw(m, 6, 2); tw(m, 7, 3);
    assert.equal(tr(m), 0x00);
    m.writeByte(0xA001, 0x03);
    assert.equal(m.readByte(0xA000), 0xF1, 'unknown register reads F1');
    m.writeByte(0xB001, 0x0A); assert.equal(m.readByte(0xB000), 0xF1);
});

test('TAMA5: clock counts, time/date commands, 24 hour mode, leap day, timer off', () => {
    const clock = { t: 1_700_000_000_000 };
    const m = tama(clock);
    tRtcWrite(m, 2, 0xA, 1);                       // alarm page: 24 hour mode
    tw(m, 6, 4); tw(m, 7, 1);                      // timer on (seconds reset)
    tw(m, 4, 5); tw(m, 5, 2); tw(m, 6, 4); tw(m, 7, 4);   // minutes = 25
    tw(m, 4, 3); tw(m, 5, 1); tw(m, 6, 4); tw(m, 7, 5);   // hours = 13
    assert.equal(tCmdRead(m, 6), 0x25);
    assert.equal(tCmdRead(m, 7), 0x13);
    clock.t += (2 * 3600 + 90) * 1000;             // 02:01:30 later
    assert.equal(tCmdRead(m, 6), 0x26);
    assert.equal(tCmdRead(m, 7), 0x15);
    assert.equal(tRtcRead(m, 0, 0), 0);            // seconds
    assert.equal(tRtcRead(m, 0, 1), 3);            // 30 s
    // date: 28 Feb of a leap year -> 29 Feb -> 1 Mar; weekday follows
    tRtcWrite(m, 0, 7, 8); tRtcWrite(m, 0, 8, 2); tRtcWrite(m, 0, 9, 2); tRtcWrite(m, 0, 10, 0);
    tRtcWrite(m, 0, 11, 0); tRtcWrite(m, 0, 12, 0); tRtcWrite(m, 0, 6, 3);
    tRtcWrite(m, 0, 4, 0); tRtcWrite(m, 0, 5, 0); tRtcWrite(m, 0, 2, 0); tRtcWrite(m, 0, 3, 0);
    tCmdRead(m, 6); // latch
    clock.t += 86400 * 1000;
    tCmdRead(m, 6);
    assert.equal(tRtcRead(m, 0, 7) + 10 * tRtcRead(m, 0, 8), 29);
    assert.equal(tRtcRead(m, 0, 9), 2);
    assert.equal(tRtcRead(m, 0, 6), 4);
    clock.t += 86400 * 1000;
    tCmdRead(m, 6);
    assert.equal(tRtcRead(m, 0, 7) + 10 * tRtcRead(m, 0, 8), 1);
    assert.equal(tRtcRead(m, 0, 9), 3);
    // timer off: time stands still
    tw(m, 6, 4); tw(m, 7, 0);
    const before = tCmdRead(m, 7);
    clock.t += 5 * 3600 * 1000;
    assert.equal(tCmdRead(m, 7), before);
    // page register reads (page ids in location D)
    assert.equal(tRtcRead(m, 2, 0xD) & 3, 1);
    assert.equal(tRtcRead(m, 6, 0xD) & 3, 3);
});

test('TAMA5: battery save (mGBA layout: RAM + 4 pages + u64 time), elapsed time on import, savestate', () => {
    const clock = { t: 1_700_000_000_000 };
    const m = tama(clock);
    tw(m, 6, 4); tw(m, 7, 1);
    tw(m, 4, 0); tw(m, 5, 1); tw(m, 6, 4); tw(m, 7, 4);   // 10 minutes
    tw(m, 4, 7); tw(m, 5, 7); tw(m, 6, 1); tw(m, 7, 7);   // RAM[0x17] = 0x77
    const sav = m.exportSave();
    assert.equal(sav.length, 32 + 40);
    assert.equal(sav[0x17], 0x77);
    assert.equal(sav[32 + 1], 0x10, 'timer page: minutes 10 -> nybbles 0 (low) and 1 (high) in byte 1');
    const dv = new DataView(sav.buffer);
    assert.equal(dv.getUint32(32 + 32, true), Math.floor(clock.t / 1000));
    const clock2 = { t: clock.t + 3 * 60 * 1000 };
    const m2 = tama(clock2);
    assert.equal(m2.importSave(sav).ok, true);
    assert.equal(m2.eram[0x17], 0x77);
    assert.equal(tCmdRead(m2, 6), 0x13, '3 minutes elapsed while the cartridge was out');
    assert.equal(m2.importSave(sav.subarray(0, 50)).ok, false);
    const m3 = tama(clock2);
    m3.load(json(m2.save()));
    assert.equal(tCmdRead(m3, 6), 0x13);
    clock2.t += 60000;
    assert.equal(tCmdRead(m3, 6), 0x14);
});

// ---- infrared ----
test('FF56: LED bit, read enable, light seen through bit 1; DMG reads FF', () => {
    const m = mk({ type: 0, cgb: 0x80 });
    assert.equal(m.readByte(0xFF56), 0x3E);
    m.writeByte(0xFF56, 0xC0);
    assert.equal(m.readByte(0xFF56), 0xFE, 'enabled, no light');
    m.irIn(true);
    assert.equal(m.readByte(0xFF56), 0xFC, 'light seen: bit 1 = 0');
    m.writeByte(0xFF56, 0x40); assert.equal(m.readByte(0xFF56), 0x7E, 'read enable needs both bits');
    m.writeByte(0xFF56, 0x00); assert.equal(m.readByte(0xFF56), 0x3E);
    m.irIn(false);
    m.writeByte(0xFF56, 0xC1);
    assert.equal(m.readByte(0xFF56), 0xFD, 'the own LED is seen by the own sensor');
    m.writeByte(0xFF56, 0x01);
    assert.equal(m.readByte(0xFF56), 0x3F, 'reading disabled: bit 1 stays 1');
    const d = mk({ type: 0 });
    d.writeByte(0xFF56, 0xC1);
    assert.equal(d.readByte(0xFF56), 0xFF);
});

test('FF56 on the AGB model (cpu.gbaMode): no IR port - nothing is ever seen, the LED drives nothing', () => {
    const m = mk({ type: 0, cgb: 0x80 });
    m.ioHandler = { cpu: { gbaMode: true } }; // the IO wiring the MMU sees (MMU.agbHardware)
    assert.equal(m.agbHardware(), true);
    const log = [];
    m.irOut((on) => log.push(on));
    m.writeByte(0xFF56, 0xC1);
    assert.equal(m.readByte(0xFF56), 0xFF, 'own LED not seen: bit 1 stays 1 (read/write bits kept)');
    m.irIn(true);
    assert.equal(m.readByte(0xFF56) & 2, 2, 'outside light not seen either');
    assert.deepEqual(log, [], 'no LED output');
    m.ioHandler.cpu.gbaMode = false;
    assert.equal(m.readByte(0xFF56) & 2, 0, 'CGB: seen');
});

test('infrared hooks: two linked emulators talk through irOut / irIn', () => {
    const a = mk({ type: 0, cgb: 0x80 }), b = mk({ type: 0, cgb: 0x80 });
    const log = [];
    a.irOut((on) => { log.push(on); b.irIn(on); });
    b.irOut((on) => a.irIn(on));
    a.writeByte(0xFF56, 0xC0); b.writeByte(0xFF56, 0xC0);
    assert.equal(b.readByte(0xFF56) & 2, 2);
    a.writeByte(0xFF56, 0xC1);
    assert.equal(b.readByte(0xFF56) & 2, 0, 'b sees a');
    a.writeByte(0xFF56, 0xC1);               // no change: no event
    a.writeByte(0xFF56, 0xC0);
    assert.equal(b.readByte(0xFF56) & 2, 2);
    b.writeByte(0xFF56, 0xC1);
    assert.equal(a.readByte(0xFF56) & 2, 0, 'a sees b');
    assert.deepEqual(log, [true, false]);
    a.irOut(null); a.writeByte(0xFF56, 0xC1);  // unhooked: no throw
});

test('HuC1 / HuC-3 IR: sensor reads the light from irIn, LED drives irOut, LED is reset by power-on', () => {
    for (const type of [0xFF, 0xFE]) {
        const m = mk({ type, banks: 64, ramCode: 3 });
        const log = [];
        m.irOut((on) => log.push(on));
        m.writeByte(0x0000, 0x0E);
        assert.equal(m.readByte(0xA000), 0xC0);
        m.irIn(true);
        assert.equal(m.readByte(0xA000), 0xC1, 'type ' + type.toString(16));
        m.irIn(false);
        m.writeByte(0xA000, 1); m.writeByte(0xA000, 1); m.writeByte(0xA000, 0);
        assert.deepEqual(log, [true, false]);
        m.writeByte(0xA000, 1);
        m.startBoot();                       // no boot ROM: nothing happens
        assert.deepEqual(log, [true, false, true]);
        m.loadBootRom(dmgBoot()); m.startBoot();
        assert.deepEqual(log, [true, false, true, false], 'power-on turns the LED off');
    }
});

// ---- MBC5 rumble / MBC30 ----
test('MBC5 rumble: bit 3 of the RAM bank register drives onRumble and is not part of the bank', () => {
    const m = mk({ type: 0x1C, banks: 4, ramCode: 3 });
    const log = [];
    m.onRumble((on) => log.push(on));
    m.writeByte(0x0000, 0x0A);
    m.writeByte(0x4000, 0x0A);               // bank 2 + motor
    assert.deepEqual(log, [true]);
    m.writeByte(0xA010, 0x66);
    assert.equal(m.eram[2 * 8192 + 0x10], 0x66);
    m.writeByte(0x4000, 0x0B);               // bank 3, still on: no event
    assert.deepEqual(log, [true]);
    m.writeByte(0x4000, 0x02);
    assert.deepEqual(log, [true, false]);
    assert.equal(m.readByte(0xA010), 0x66);
    m.writeByte(0x4000, 0x08);
    assert.equal(log.length, 3);
    // survives savestates; loading a game stops it
    const s = json(m.save());
    const m2 = mk({ type: 0x1C, banks: 4, ramCode: 3 });
    const log2 = [];
    m2.onRumble((on) => log2.push(on));
    m2.load(s);
    assert.deepEqual(log2, [true]);
    m2.loadRom(m2.rom);
    assert.deepEqual(log2, [true, false]);
    // a plain MBC5 uses all four bits
    const p = mk({ type: 0x1B, banks: 4, ramCode: 4 });
    const lp = []; p.onRumble((on) => lp.push(on));
    p.writeByte(0x0000, 0x0A); p.writeByte(0x4000, 0x0A); p.writeByte(0xA000, 0x42);
    assert.equal(p.eram[10 * 8192], 0x42);
    assert.deepEqual(lp, []);
});

test('MBC30: 8 RAM banks and 256 ROM banks; plain MBC3 keeps 4 RAM banks and 128 ROM banks', () => {
    const m = mk({ type: 0x13, banks: 256, ramCode: 5 });
    assert.equal(m.eram.length, 65536);
    m.writeByte(0x2000, 0xC8); assert.equal(bankAt4000(m), 200);
    m.writeByte(0x2000, 0x00); assert.equal(bankAt4000(m), 1);
    m.writeByte(0x0000, 0x0A);
    for (let b = 0; b < 8; b++) { m.writeByte(0x4000, b); m.writeByte(0xA000, 0x10 + b); }
    for (let b = 0; b < 8; b++) assert.equal(m.eram[b * 8192], 0x10 + b);
    m.writeByte(0x4000, 7); assert.equal(m.readByte(0xA000), 0x17);
    const p = mk({ type: 0x13, banks: 128, ramCode: 3 });
    p.writeByte(0x2000, 0xFF); assert.equal(bankAt4000(p), 0x7F);
    p.writeByte(0x0000, 0x0A); p.writeByte(0x4000, 2); p.writeByte(0xA000, 0x22);
    p.writeByte(0x4000, 5);                  // not a valid RAM bank selection on MBC3: ignored
    assert.equal(p.readByte(0xA000), 0x22);
});

// ---- common .sav layout with RTC trailer ----
function savRtcCart(t) {
    const m = mk({ type: 0x10, banks: 4, ramCode: 2 });
    m.now = () => t.v; m.rtcLast = t.v; m.rtcSub = 0;
    return m;
}
const u32s = (u8, off, n) => { const dv = new DataView(u8.buffer, u8.byteOffset); return Array.from({ length: n }, (_, i) => dv.getUint32(off + 4 * i, true)); };

test('exportSave: RAM + 48 byte trailer (10 x u32, u64 unix time); importSave accepts 44 and 48 bytes', () => {
    const t = { v: 1_700_000_000_000 };
    const m = savRtcCart(t);
    m.writeByte(0x0000, 0x0A); m.writeByte(0xA000, 0x77);
    m.writeByte(0x4000, 0x08); m.writeByte(0xA000, 20);   // seconds
    m.writeByte(0x4000, 0x09); m.writeByte(0xA000, 10);   // minutes
    m.writeByte(0x4000, 0x0A); m.writeByte(0xA000, 5);    // hours
    m.writeByte(0x4000, 0x0B); m.writeByte(0xA000, 0x33); // days low
    m.writeByte(0x6000, 0); m.writeByte(0x6000, 1);       // latch
    m.writeByte(0x4000, 0x08); m.writeByte(0xA000, 40);   // live seconds change after the latch
    const sav = m.exportSave();
    assert.equal(sav.length, 8192 + 48);
    assert.equal(sav[0], 0x77);
    assert.deepEqual(u32s(sav, 8192, 10), [40, 10, 5, 0x33, 0, 20, 10, 5, 0x33, 0]);
    const dv = new DataView(sav.buffer);
    assert.equal(dv.getUint32(8192 + 40, true), 1_700_000_000);
    assert.equal(dv.getUint32(8192 + 44, true), 0);

    // import 48 bytes into a cart whose clock is 100 s later
    const t2 = { v: t.v + 100_000 };
    const m2 = savRtcCart(t2);
    assert.deepEqual(m2.importSave(sav), { ok: true, rtc: true });
    m2.writeByte(0x0000, 0x0A);
    m2.writeByte(0x4000, 0); assert.equal(m2.readByte(0xA000), 0x77);
    m2.writeByte(0x4000, 0x08); assert.equal(m2.readByte(0xA000), 20, 'latched registers come from the file');
    m2.writeByte(0x6000, 0); m2.writeByte(0x6000, 1);
    assert.equal(m2.readByte(0xA000), 20, 'live 40 s + 100 s = 2:20 -> 20 s');
    m2.writeByte(0x4000, 0x09); assert.equal(m2.readByte(0xA000), 12);

    // a 44 byte file (u32 timestamp), as written by VBA-M
    const f44 = new Uint8Array(8192 + 44);
    f44.set(sav.subarray(0, 8192 + 40));
    new DataView(f44.buffer).setUint32(8192 + 40, 1_700_000_000, true);
    const m3 = savRtcCart({ v: t.v + 3_600_000 });
    assert.deepEqual(m3.importSave(f44), { ok: true, rtc: true });
    m3.writeByte(0x0000, 0x0A);
    m3.writeByte(0x6000, 0); m3.writeByte(0x6000, 1);
    m3.writeByte(0x4000, 0x0A); assert.equal(m3.readByte(0xA000), 6, 'an hour elapsed');
    m3.writeByte(0x4000, 0x08); assert.equal(m3.readByte(0xA000), 40);

    // halted clocks do not advance; a timestamp in the future is ignored
    const h = savRtcCart(t); h.writeByte(0x0000, 0x0A);
    h.writeByte(0x4000, 0x0C); h.writeByte(0xA000, 0x40); // halt
    const sh = h.exportSave();
    const h2 = savRtcCart({ v: t.v + 1_000_000 }); h2.importSave(sh); h2.writeByte(0x0000, 0x0A);
    h2.writeByte(0x6000, 0); h2.writeByte(0x6000, 1);
    h2.writeByte(0x4000, 0x08); assert.equal(h2.readByte(0xA000), 0);
    const fut = savRtcCart({ v: t.v - 10_000_000 }); assert.equal(fut.importSave(sav).ok, true);

    // own persistence format stays readable by importSave / importBatteryRam
    const own = m.exportBatteryRam();
    assert.equal(own.length, 8192 + 13);
    const m4 = savRtcCart(t); assert.equal(m4.importSave(own).ok, true);
    m4.writeByte(0x0000, 0x0A); m4.writeByte(0x4000, 0); assert.equal(m4.readByte(0xA000), 0x77);
    // 48 byte export round trips through itself
    const again = m2.exportSave();
    assert.equal(again.length, sav.length);
});

test('importSave: RAM size checks, no-battery carts, RAM-only saves for clock carts', () => {
    const m = mk({ type: 0x1B, banks: 4, ramCode: 3 });
    assert.deepEqual(m.importSave(new Uint8Array(100)).ok, false);
    assert.match(m.importSave(new Uint8Array(100)).reason, /Wrong save size: 100 bytes, expected 32768/);
    const ok = new Uint8Array(32768); ok[3] = 9;
    assert.deepEqual(m.importSave(ok), { ok: true, rtc: false });
    assert.equal(m.eram[3], 9);
    assert.equal(m.ramDirty, true);
    assert.equal(m.importSave(new Uint8Array(32768 + 48)).ok, false, 'a clock trailer on a cart without a clock');
    assert.equal(mk({ type: 0x01, banks: 2 }).importSave(new Uint8Array(0)).ok, false);
    assert.match(mk({ type: 0x01, banks: 2 }).importSave(new Uint8Array(0)).reason, /no battery/);
    assert.equal(mk({ type: 0x01, banks: 2 }).exportSave(), null);
    const c = savRtcCart({ v: 5_000_000 });
    assert.deepEqual(c.importSave(new Uint8Array(8192)), { ok: true, rtc: false });
    assert.equal(c.importSave(new Uint8Array(8192 + 20)).ok, false);
    // MBC2 and HuC-3 keep their own sizes
    const m2 = mk({ type: 0x06, banks: 4 });
    assert.equal(m2.eram.length, 512);
    assert.equal(m2.importSave(new Uint8Array(512)).ok, true);
    const h = mk({ type: 0xFE, banks: 64, ramCode: 3 });
    assert.equal(h.exportSave().length, 32768 + 140);
    assert.equal(h.importSave(h.exportSave()).ok, true);
});

// ---- GameShark bank byte ----
test('cheatWrite: bank byte selects the external RAM bank / CGB WRAM bank without touching game banking', () => {
    const m = mk({ type: 0x1B, banks: 4, ramCode: 3 });
    m.writeByte(0x4000, 1);                                 // the game is in RAM bank 1, RAM disabled
    m.ramDirty = false;
    m.cheatWrite(0xA010, 0x66, 2);
    assert.equal(m.eram[2 * 8192 + 0x10], 0x66);
    assert.equal(m.ramBank, 1);
    assert.equal(m.ramEnabled, false);
    assert.equal(m.ramDirty, true);
    m.cheatWrite(0xA011, 0x67, 0x13);                       // wraps modulo the 4 banks -> bank 3
    assert.equal(m.eram[3 * 8192 + 0x11], 0x67);
    m.cheatWrite(0xA012, 0x68);                             // no bank byte: normal bus write (RAM disabled -> lost)
    assert.equal(m.eram[1 * 8192 + 0x12], 0);
    m.writeByte(0x0000, 0x0A);
    m.cheatWrite(0xA012, 0x68);
    assert.equal(m.eram[1 * 8192 + 0x12], 0x68);
    m.cheatWrite(0xC000, 0x11, 5);
    assert.equal(m.readByte(0xC000), 0x11, 'other addresses ignore the bank byte');
    // small RAM / MBC2 / no RAM
    const small = mk({ type: 0x03, banks: 2, ramCode: 1 });
    small.cheatWrite(0xA005, 0x12, 3);
    assert.equal(small.eram[5], 0x12);
    const m2 = mk({ type: 0x06, banks: 4 });
    m2.cheatWrite(0xA001, 0xAB, 1);
    assert.equal(m2.eram[1], 0x0B);
    const none = mk({ type: 0, banks: 2 });
    none.cheatWrite(0xA000, 1, 0);                          // no RAM: no throw
    // mapper cartridges
    const huc = mk({ type: 0xFF, banks: 64, ramCode: 3 });
    huc.writeByte(0x4000, 1);
    huc.cheatWrite(0xA020, 0x5A, 3);
    assert.equal(huc.eram[3 * 8192 + 0x20], 0x5A);
    assert.equal(huc.mapper.ramBank, 1);
    // CGB WRAM banks
    const c = mk({ type: 0, cgb: 0x80 });
    c.writeByte(0xFF70, 4);
    c.cheatWrite(0xD005, 0x77, 3);
    assert.equal(c.wram[3 * 4096 + 5], 0x77);
    assert.equal(c.svbk, 4); assert.equal(c.wramBank, 4);
    c.cheatWrite(0xD006, 0x78, 0);                          // 0 means bank 1
    assert.equal(c.wram[1 * 4096 + 6], 0x78);
    c.cheatWrite(0xD007, 0x79, 0x0F);                       // low 3 bits
    assert.equal(c.wram[7 * 4096 + 7], 0x79);
    c.cheatWrite(0xD008, 0x7A);                             // no bank: the game's bank 4
    assert.equal(c.wram[4 * 4096 + 8], 0x7A);
    c.cheatWrite(0xC009, 0x7B, 6);
    assert.equal(c.wram[9], 0x7B);
    // DMG hardware has only WRAM bank 1
    const d = mk({ type: 0 });
    d.cheatWrite(0xD00A, 0x7C, 5);
    assert.equal(d.wram[4096 + 0x0A], 0x7C);
});

// ---- HBlank DMA timing predicted from the real PPU (MMU.hdmaPeriodAt / hdmaReqDueT) ----
// A CGB machine in its post-boot state, LCD on, HBlank DMA enabled, the PPU clocked dot by dot.
function cgbPpuMachine() {
    const l = console.log; console.log = () => {};
    try {
        const mmu = new MMU(), cpu = new CPU(mmu), ppu = new PPU(mmu), apu = new APU();
        const sgb = new SGB(ppu), io = new IO(cpu, mmu, sgb);
        mmu.verbose = false;
        mmu.attachPPU(ppu); mmu.attachIO(io); mmu.attachAPU(apu);
        cpu.attachBus({ ppu, apu, io });
        mmu.loadRom(makeRom({ cgb: 0xC0 }));
        cpu.reset(mmu.cgbHardware, mmu.cgbMode); ppu.reset(); apu.reset(); io.reset();
        mmu.writeByte(0xFF51, 0xC0); mmu.writeByte(0xFF52, 0x00); mmu.writeByte(0xFF53, 0x00); mmu.writeByte(0xFF54, 0x00);
        mmu.writeByte(0xFF55, 0xFF); // HBlank DMA, 128 blocks
        return { mmu, ppu };
    } finally { console.log = l; }
}
const toLine = (ppu, ly, mode) => { while (!(ppu.ly === ly && ppu.mode === mode)) ppu.step(1); };

test('HDMA prediction: a delayed STAT request pending (PPU lycIrqAt) does not cut mode 3 short', () => {
    const { mmu, ppu } = cgbPpuMachine();
    toLine(ppu, 10, 3);
    ppu.step(5);
    ppu.lycIrqAt = ppu.clk + 2; // as after an LYC write (FF45) that matches LY
    const predicted = mmu.hdmaReqDueT();
    let actual = -1;
    const orig = mmu.stepHDMA.bind(mmu);
    mmu.stepHDMA = () => { if (actual < 0) actual = mmu.ppuT(); orig(); };
    while (actual < 0) ppu.step(1);
    assert.equal(predicted, actual);
});

test('HDMA prediction: the period after the request lasts through L despite a pending delayed STAT request', () => {
    const { mmu, ppu } = cgbPpuMachine();
    toLine(ppu, 10, 0);
    while (ppu.hdmaDue) ppu.step(1); // the request is made
    ppu.lycIrqAt = ppu.clk + 2;
    const now = mmu.ppuT();
    const until = []; // the period as predicted now, for 0..399 T-cycles on
    for (let dt = 0; dt < 400; dt++) until.push(mmu.hdmaPeriodAt(dt));
    while (ppu.mode === 0) ppu.step(1); // L: the next line's mode 2
    const L = mmu.ppuT() - now;
    assert.equal(until[L], true, 'at L');
    assert.equal(until[L + 1], false, 'after L');
    assert.ok(until.slice(0, L + 1).every(Boolean));
});

test('HDMA prediction: the first mode-0 dot (m0a) without a request due still predicts through L', () => {
    const { mmu, ppu } = cgbPpuMachine();
    toLine(ppu, 10, 0);
    assert.equal(ppu.m0a, true, 'single speed: the mode-0 STAT request is one dot after STAT mode 0');
    ppu.hdmaDue = false; // this HBlank's request already served (as by MMU.unhaltHdma's copy)
    const now = mmu.ppuT();
    const until = [];
    for (let dt = 0; dt < 400; dt++) until.push(mmu.hdmaPeriodAt(dt));
    while (ppu.mode === 0) ppu.step(1);
    const L = mmu.ppuT() - now;
    assert.equal(until[L], true, 'at L');
    assert.equal(until[L + 1], false, 'after L');
});

test('savestate: HALT\'s pending HBlank DMA latch (cpu.hdmaLatch) and its time (mmu.hdmaHaltT, PPU clock) survive', () => {
    for (const ds of [false, true]) {
        const a = cgbPpuMachine();
        const acpu = a.mmu.ioHandler.cpu, aio = a.mmu.ioHandler;
        aio.doubleSpeed = ds;
        a.ppu.step(1000);
        if (ds) a.ppu.halfT = 1;
        acpu.halted = true;
        acpu.hdmaLatch = true;
        a.mmu.haltMark();
        a.ppu.step(1); // one dot after HALT
        const agoA = a.mmu.ppuT() - a.mmu.hdmaHaltT;
        const state = JSON.parse(JSON.stringify({ cpu: acpu.save(), mmu: a.mmu.save(), ppu: a.ppu.save(), io: aio.save() }));
        const b = cgbPpuMachine();
        b.ppu.step(12345); // another PPU clock: the state holds HALT relative to the save
        const bcpu = b.mmu.ioHandler.cpu;
        bcpu.load(state.cpu); b.mmu.load(state.mmu); b.ppu.load(state.ppu); b.mmu.ioHandler.load(state.io);
        assert.equal(bcpu.hdmaLatch, true, `latch (double speed ${ds})`);
        assert.equal(b.mmu.ppuT() - b.mmu.hdmaHaltT, agoA, `HALT ${agoA} T-cycles ago (double speed ${ds})`);
        // an older state (neither field) loads with no latch pending
        delete state.cpu.hdmaLatch; delete state.mmu.hdmaHaltAgo;
        const c = cgbPpuMachine();
        c.mmu.ioHandler.cpu.load(state.cpu); c.mmu.load(state.mmu);
        assert.equal(c.mmu.ioHandler.cpu.hdmaLatch, false);
    }
});
