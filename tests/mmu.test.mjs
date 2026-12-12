import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MMU, cameraProcess, cameraTestPattern } from '../js/mmu.js';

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
    assert.equal(m.dmaState, 0);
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
    const m = mk({ type: 0x20, banks: 4 }); // MBC6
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
