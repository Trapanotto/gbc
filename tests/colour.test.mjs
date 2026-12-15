// CGB colour correction (lookup tables), DMG palettes and the related settings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PPU, colorLut, COLOR_CORRECTION_MODES } from '../js/ppu.js';
import { Settings, DEFAULT_SETTINGS, DMG_PALETTES, COLOR_CORRECTION_LABELS, SETTINGS_KEY } from '../js/settings.js';

const LE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const unpack = (v) => (LE ? [v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, v >>> 24] : [v >>> 24, (v >>> 16) & 0xFF, (v >>> 8) & 0xFF, v & 0xFF]);
const c555 = (r, g, b) => r | (g << 5) | (b << 10);

function makePpu() {
    const mmu = { vram: new Uint8Array(16384), oam: new Uint8Array(160), io: new Uint8Array(256), rom: new Uint8Array(0x8000), cgbMode: true, cgbHardware: true, opri: 0, stepHDMA() {} };
    const ppu = new PPU(mmu);
    ppu.reset();
    return ppu;
}

test('colour LUT: raw is floor(c*255/31) for every colour (what tests/screenshot.mjs expects)', () => {
    const lut = colorLut('raw');
    assert.equal(lut.length, 32768);
    for (let v = 0; v < 32768; v++) {
        const [r, g, b, a] = unpack(lut[v]);
        const f = (c) => Math.floor(c * 255 / 31);
        if (r !== f(v & 31) || g !== f((v >> 5) & 31) || b !== f((v >> 10) & 31) || a !== 255) assert.fail('raw entry ' + v);
    }
    assert.equal(colorLut('nonsense'), lut, 'unknown mode -> raw');
    assert.equal(colorLut('cgb'), colorLut('cgb'), 'tables are built once');
});

test('colour LUT: cgb / gba keep black and white, mix the channels, stay monotonic', () => {
    for (const mode of COLOR_CORRECTION_MODES.filter((m) => m !== 'raw')) {
        const lut = colorLut(mode);
        assert.deepEqual(unpack(lut[0]), [0, 0, 0, 255], mode + ' black');
        assert.deepEqual(unpack(lut[0x7FFF]), [255, 255, 255, 255], mode + ' white');
        const red = unpack(lut[c555(31, 0, 0)]);
        if (mode === 'cgb') assert.ok(red[0] > 150 && red[0] < 255 && red[2] > 0, mode + ' pure red is desaturated: ' + red);
        let prev = -1;
        for (let i = 0; i < 32; i++) { const y = unpack(lut[c555(i, i, i)])[0]; assert.ok(y >= prev, mode + ' grey ramp'); prev = y; }
    }
    // the CGB LCD formula changes mid colours visibly compared to raw
    assert.notDeepEqual(unpack(colorLut('cgb')[c555(0, 20, 0)]), unpack(colorLut('raw')[c555(0, 20, 0)]));
    assert.notDeepEqual(unpack(colorLut('gba')[c555(16, 8, 4)]), unpack(colorLut('cgb')[c555(16, 8, 4)]));
});

test('colour LUT: gba = SameBoy AGB conversion (AGB channel curve, green mixed 5:1 with blue at gamma 1.6)', () => {
    const lut = colorLut('gba');
    // scale_channel_with_curve_agb: 16 -> 112, 1 -> 3, 31 -> 255; red and blue pass through the curve alone
    assert.deepEqual(unpack(lut[c555(16, 0, 0)]), [112, 0, 0, 255]);
    assert.deepEqual(unpack(lut[c555(0, 0, 1)]), [0, 1, 3, 255], 'blue 3 leaks into green: (3^1.6 / 6)^(1/1.6) = 1');
    assert.deepEqual(unpack(lut[c555(31, 0, 0)]), [255, 0, 0, 255], 'pure red stays pure');
    // green 16 with blue 0: ((112/255)^1.6 * 5 / 6)^(1/1.6) * 255 = 100; green 0 with blue 31: (1/6)^(1/1.6) * 255 = 83
    assert.deepEqual(unpack(lut[c555(0, 16, 0)]), [0, 100, 0, 255]);
    assert.deepEqual(unpack(lut[c555(0, 0, 31)]), [0, 83, 255, 255]);
    assert.deepEqual(unpack(lut[c555(16, 16, 16)]), [112, 112, 112, 255], 'g == b: no mixing');
});

test('PPU: raw colours by default; setColorCorrection rebuilds the CGB palette caches', () => {
    const ppu = makePpu();
    ppu.writeByte(0xFF68, 0x80);
    ppu.writeByte(0xFF69, 0x1F); ppu.writeByte(0xFF69, 0x00); // BG palette 0 colour 0 = red
    assert.equal(ppu.cgbBg32[0], colorLut('raw')[0x1F]);
    ppu.setColorCorrection('cgb');
    assert.equal(ppu.cgbBg32[0], colorLut('cgb')[0x1F]);
    ppu.writeByte(0xFF68, 0x82);
    ppu.writeByte(0xFF69, 0xE0); ppu.writeByte(0xFF69, 0x03); // colour 1 = green, written after the switch
    assert.equal(ppu.cgbBg32[1], colorLut('cgb')[0x03E0]);
    ppu.setColorCorrection('raw');
    assert.equal(ppu.cgbBg32[1], colorLut('raw')[0x03E0]);
    // a state load keeps the host's mode
    ppu.setColorCorrection('gba');
    ppu.load(JSON.parse(JSON.stringify(ppu.save())));
    assert.equal(ppu.cgbBg32[0], colorLut('gba')[0x1F]);
});

test('DMG palettes: four shades each, applied with setDmgColors', () => {
    for (const [k, p] of Object.entries(DMG_PALETTES)) {
        assert.equal(p.colors.length, 4, k);
        for (const c of p.colors) assert.ok(c.length === 3 && c.every((x) => Number.isInteger(x) && x >= 0 && x <= 255), k);
    }
    const mmu = { vram: new Uint8Array(16384), oam: new Uint8Array(160), io: new Uint8Array(256), rom: new Uint8Array(0x8000), cgbMode: false, opri: 0 };
    const ppu = new PPU(mmu);
    ppu.reset();
    ppu.setDmgColors(DMG_PALETTES.grey.colors);
    assert.deepEqual(unpack(ppu.colors32[0]), [255, 255, 255, 255]);
    assert.deepEqual(unpack(ppu.colors32[3]), [0, 0, 0, 255]);
});

test('settings: SGB / colour defaults, persistence and validation', () => {
    const mem = new Map();
    const storage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)) };
    const s = new Settings(storage);
    assert.equal(s.get('sgb'), true);
    assert.equal(s.get('sgbBorder'), true);
    assert.equal(s.get('colorCorrection'), 'cgb');
    assert.equal(s.get('dmgPalette'), 'green');
    assert.ok('colorCorrection' in DEFAULT_SETTINGS);
    for (const m of COLOR_CORRECTION_MODES) assert.ok(m in COLOR_CORRECTION_LABELS, m);
    s.set('sgb', false); s.set('sgbBorder', false); s.set('colorCorrection', 'gba'); s.set('dmgPalette', 'pocket');
    const t = new Settings(storage);
    assert.deepEqual([t.get('sgb'), t.get('sgbBorder'), t.get('colorCorrection'), t.get('dmgPalette')], [false, false, 'gba', 'pocket']);
    mem.set(SETTINGS_KEY, JSON.stringify({ sgb: 'yes', sgbBorder: 1, colorCorrection: 'toString', dmgPalette: '__proto__' }));
    const u = new Settings(storage);
    assert.deepEqual([u.get('sgb'), u.get('sgbBorder'), u.get('colorCorrection'), u.get('dmgPalette')], [true, true, 'cgb', 'green']);
});
