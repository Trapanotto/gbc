import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MMU } from '../js/mmu.js';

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

test('HDMA HBlank cancel', () => {
    const m = cgbWithSource();
    m.writeByte(0xFF55, 0x83); // 4 blocks
    m.stepHDMA();
    assert.equal(m.readByte(0xFF55), 0x02);
    m.writeByte(0xFF55, 0x00); // cancel (does not start a general DMA)
    assert.equal(m.hdmaActive, false);
    assert.equal(m.readByte(0xFF55), 0x82);
    m.stepHDMA();
    assert.equal(m.vram[0x10 + 16], 0);
    // after cancel, bit7=0 write is a general DMA
    m.writeByte(0xFF55, 0x00);
    assert.equal(m.readByte(0xFF55), 0xFF);
    assert.equal(m.vram[0x10 + 15], (15 * 7 + 3) & 0xFF);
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
