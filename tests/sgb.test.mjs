// Super Game Boy: packets, palettes, attributes, VRAM transfers from the displayed picture,
// MASK_EN, border, MLT_REQ and savestates. Synthetic data only (packets built by hand).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PPU } from '../js/ppu.js';
import { SGB, SGB_CLOCK_RATIO, sgbBootBits, sgbBootDiv } from '../js/sgb.js';
import { IO } from '../js/io.js';
import { CPU } from '../js/cpu.js';
import { MMU } from '../js/mmu.js';
import { APU } from '../js/apu.js';

function makeMmu() {
    const rom = new Uint8Array(0x8000);
    rom[0x146] = 0x03; rom[0x14B] = 0x33; // SGB support
    return {
        vram: new Uint8Array(16384), oam: new Uint8Array(160), io: new Uint8Array(256), rom,
        cgbMode: false, cgbHardware: false, opri: 0, stepHDMA() {},
    };
}
function makeSgb() {
    const mmu = makeMmu();
    const ppu = new PPU(mmu);
    ppu.reset();
    ppu.writeByte(0xFF47, 0xE4);
    const sgb = new SGB(ppu);
    sgb.reset();
    return { mmu, ppu, sgb };
}
function frame(ppu, n = 1) {
    for (let k = 0; k < n; k++) for (let c = 0; c < 70224; c += 4) ppu.step(4);
}
function px(ppu, x, y) {
    const d = ppu.frameBuffer.data, i = (y * 160 + x) * 4;
    return [d[i], d[i + 1], d[i + 2]];
}
const rgb = (v) => [((v & 31) * 255 / 31) | 0, (((v >> 5) & 31) * 255 / 31) | 0, (((v >> 10) & 31) * 255 / 31) | 0];
const RED = 0x001F, GREEN = 0x03E0, BLUE = 0x7C00, WHITE = 0x7FFF, YELLOW = 0x03FF;

// One packet through the joypad lines, as a game sends it.
function sendPacket(sgb, bytes) {
    sgb.handleJoypadWrite(0x00);
    sgb.handleJoypadWrite(0x30);
    for (let i = 0; i < 128; i++) {
        sgb.handleJoypadWrite((bytes[i >> 3] >> (i & 7)) & 1 ? 0x10 : 0x20);
        sgb.handleJoypadWrite(0x30);
    }
    sgb.handleJoypadWrite(0x20); // stop bit
    sgb.handleJoypadWrite(0x30);
}
// A command (header + data bytes) split into as many packets as needed.
function sendCommand(sgb, cmd, data, packets = 0) {
    const n = packets || Math.max(1, Math.ceil((data.length + 1) / 16));
    const buf = new Uint8Array(n * 16);
    buf[0] = (cmd << 3) | n;
    buf.set(data, 1);
    for (let p = 0; p < n; p++) sendPacket(sgb, buf.subarray(p * 16, p * 16 + 16));
}
const le = (v) => [v & 0xFF, v >> 8];
function pal01(sgb, c0, a, b, cmd = 0x00) {
    sendCommand(sgb, cmd, [...le(c0), ...a.flatMap(le), ...b.flatMap(le)]);
}
// BG shows tile `t` everywhere (tile data at 0x8000, map at 0x9800)
function fillScreen(mmu, t, lo, hi) {
    for (let r = 0; r < 8; r++) { mmu.vram[t * 16 + r * 2] = lo; mmu.vram[t * 16 + r * 2 + 1] = hi; }
    mmu.vram.fill(t, 0x1800, 0x1C00);
}

test('SGB: PAL01 + ATTR_BLK colour the picture per 8x8 cell', () => {
    const { mmu, ppu, sgb } = makeSgb();
    fillScreen(mmu, 1, 0xFF, 0x00); // colour 1 everywhere
    pal01(sgb, WHITE, [RED, 0, 0], [GREEN, 0, 0]);
    assert.equal(ppu.sgbOut, sgb, 'display command attaches the SGB output');
    // inside only (ctrl 1) -> the surrounding line changes too
    sendCommand(sgb, 0x04, [1, 1, 0x01, 2, 2, 5, 5]);
    frame(ppu, 2);
    assert.deepEqual(px(ppu, 0, 0), rgb(RED));
    assert.deepEqual(px(ppu, 3 * 8 + 4, 3 * 8 + 4), rgb(GREEN)); // inside
    assert.deepEqual(px(ppu, 2 * 8, 2 * 8), rgb(GREEN));         // on the line
    assert.deepEqual(px(ppu, 6 * 8, 3 * 8), rgb(RED));           // outside
    // three data sets: a two-packet command; outside-only set changes the line as well
    sendCommand(sgb, 0x04, [3, 4, 0x20, 0, 0, 19, 17, 1, 0x02, 0, 0, 0, 0, 1, 0x03, 10, 10, 12, 12]);
    assert.equal(sgb.attr[1], 2, 'outside only: the line (screen edge) changes');
    assert.equal(sgb.attr[4 * 20 + 4], 1, 'inside of set 1 unchanged');
    assert.equal(sgb.attr[0], 2);
    assert.equal(sgb.attr[11 * 20 + 11], 3);
    assert.equal(sgb.attr[10 * 20 + 10], 3);
});

test('SGB: ATTR_LIN, ATTR_DIV and ATTR_CHR', () => {
    const { sgb } = makeSgb();
    sendCommand(sgb, 0x05, [2, 0x80 | (1 << 5) | 4, (2 << 5) | 7]); // row 4 -> 1, column 7 -> 2
    assert.equal(sgb.attr[4 * 20 + 0], 1);
    assert.equal(sgb.attr[4 * 20 + 7], 2);  // later data set wins
    assert.equal(sgb.attr[0 * 20 + 7], 2);
    assert.equal(sgb.attr[0], 0);
    sendCommand(sgb, 0x06, [0x40 | (3 << 4) | (2 << 2) | 1, 9]);   // split above/below at row 9
    assert.equal(sgb.attr[8 * 20 + 5], 2);
    assert.equal(sgb.attr[9 * 20 + 5], 3);
    assert.equal(sgb.attr[10 * 20 + 5], 1);
    sendCommand(sgb, 0x06, [(3 << 4) | (2 << 2) | 1, 4]);          // left/right at column 4
    assert.deepEqual([sgb.attr[3], sgb.attr[4], sgb.attr[5]], [2, 3, 1]);
    // ATTR_CHR: from (18,0), left to right, wraps to the next row; 5 data sets
    sendCommand(sgb, 0x07, [18, 0, 5, 0, 0, 0b11100100, 0b01000000]);
    assert.deepEqual([sgb.attr[18], sgb.attr[19], sgb.attr[20], sgb.attr[21], sgb.attr[22]], [3, 2, 1, 0, 1]);
    // top to bottom
    sendCommand(sgb, 0x07, [0, 16, 3, 0, 1, 0b10101000]);
    assert.deepEqual([sgb.attr[16 * 20], sgb.attr[17 * 20], sgb.attr[1]], [2, 2, 2]);
});

// Screen shows tiles 0..255 in reading order (20 per row), as games set up for *_TRN.
function transferScreen(mmu, data) {
    mmu.vram.set(data.subarray(0, 4096), 0);
    for (let y = 0; y < 18; y++) for (let x = 0; x < 20; x++) mmu.vram[0x1800 + y * 32 + x] = (y * 20 + x) & 0xFF;
}

test('SGB: PAL_TRN reads the displayed picture; PAL_SET picks palettes and applies an ATF', () => {
    const { mmu, ppu, sgb } = makeSgb();
    const data = new Uint8Array(4096);
    for (let i = 0; i < 2048; i++) { const v = (i * 37) & 0x7FFF; data[i * 2] = v & 0xFF; data[i * 2 + 1] = v >> 8; }
    transferScreen(mmu, data);
    sendCommand(sgb, 0x0B, []);
    frame(ppu, 3);
    assert.deepEqual(Array.from(sgb.sysPal), Array.from(data));

    // ATF 2 via ATTR_TRN: all cells palette 3
    const atf = new Uint8Array(4096);
    atf.fill(0xFF, 2 * 90, 3 * 90);
    transferScreen(mmu, atf);
    sendCommand(sgb, 0x15, []);
    frame(ppu, 3);
    assert.equal(sgb.atf[2 * 90], 0xFF);

    sendCommand(sgb, 0x0A, [...le(5), ...le(6), ...le(7), ...le(8), 0x80 | 0x40 | 2]);
    const col = (id, c) => (id * 4 + c) * 37 & 0x7FFF;
    assert.equal(sgb.pal[1], col(5, 1));
    assert.equal(sgb.pal[3 * 4 + 2], col(8, 2));
    assert.equal(sgb.pal[3 * 4], col(5, 0), 'colour 0 is shared');
    assert.ok(sgb.attr.every((v) => v === 3));
    // ATTR_SET with ATF 0 (all zero)
    sendCommand(sgb, 0x16, [0]);
    assert.ok(sgb.attr.every((v) => v === 0));
});

test('SGB: a transfer sees the picture as displayed (scroll, BGP), not raw VRAM', () => {
    const { mmu, ppu, sgb } = makeSgb();
    const data = new Uint8Array(4096);
    for (let i = 0; i < 4096; i++) data[i] = (i * 7 + 3) & 0xFF;
    transferScreen(mmu, data);
    ppu.writeByte(0xFF47, 0x1B); // inverted shades: every bit pair flips
    sendCommand(sgb, 0x0B, []);
    frame(ppu, 3);
    assert.deepEqual(Array.from(sgb.sysPal.subarray(0, 64)), Array.from(data.subarray(0, 64), (v) => v ^ 0xFF));
});

test('SGB: MASK_EN freeze / black / colour 0; transfers still work while frozen', () => {
    const { mmu, ppu, sgb } = makeSgb();
    fillScreen(mmu, 1, 0xFF, 0x00);
    pal01(sgb, BLUE, [RED, GREEN, YELLOW], [0, 0, 0]);
    frame(ppu, 2);
    assert.deepEqual(px(ppu, 10, 10), rgb(RED));
    sendCommand(sgb, 0x17, [1]); // freeze
    fillScreen(mmu, 1, 0x00, 0xFF); // colour 2 now
    frame(ppu, 2);
    assert.deepEqual(px(ppu, 10, 10), rgb(RED), 'frozen picture');
    // a palette change recolours the frozen picture
    pal01(sgb, BLUE, [WHITE, GREEN, YELLOW], [0, 0, 0]);
    frame(ppu);
    assert.deepEqual(px(ppu, 10, 10), rgb(WHITE));
    // PAL_TRN while frozen reads the live GB picture
    const data = new Uint8Array(4096).fill(0x5A);
    transferScreen(mmu, data);
    sendCommand(sgb, 0x0B, []);
    frame(ppu, 3);
    assert.equal(sgb.sysPal[100], 0x5A);
    sendCommand(sgb, 0x17, [2]);
    frame(ppu);
    assert.deepEqual(px(ppu, 10, 10), [0, 0, 0]);
    sendCommand(sgb, 0x17, [3]);
    frame(ppu);
    assert.deepEqual(px(ppu, 10, 10), rgb(BLUE));
    sendCommand(sgb, 0x17, [0]);
    frame(ppu);
    assert.deepEqual(px(ppu, 9, 10), rgb(YELLOW)); // 0x5A/0x5A: pixel 1 is colour 3
});

test('SGB: CHR_TRN + PCT_TRN make a 256x224 border with the game at (48,40)', () => {
    const { mmu, ppu, sgb } = makeSgb();
    const changes = [];
    sgb.onDisplayChange = (on) => changes.push(on);
    // tile 1: colour 5 everywhere (planes 0 and 2 set); tile 0 transparent
    const chr = new Uint8Array(4096);
    for (let r = 0; r < 8; r++) { chr[32 + r * 2] = 0xFF; chr[32 + 16 + r * 2] = 0xFF; }
    transferScreen(mmu, chr);
    sendCommand(sgb, 0x13, [0]);
    frame(ppu, 3);
    assert.equal(sgb.chr[32], 0xFF);
    assert.equal(sgb.borderShown, false, 'no border before PCT_TRN');
    // map: tile 1 with palette 5 (index 1 -> bits 10-12 = 5) in row 0; game area cell
    // (tx 6..25, ty 5..22) tile 1 too at (10, 10) to cover the game picture there
    const pct = new Uint8Array(4096);
    const put = (tx, ty, v) => { pct[(ty * 32 + tx) * 2] = v & 0xFF; pct[(ty * 32 + tx) * 2 + 1] = v >> 8; };
    for (let tx = 0; tx < 32; tx++) put(tx, 0, 1 | (5 << 10));
    put(10, 10, 1 | (5 << 10) | 0x4000);
    const p5c5 = 0x800 + 32 + 5 * 2; // palette 5, colour 5
    pct[p5c5] = YELLOW & 0xFF; pct[p5c5 + 1] = YELLOW >> 8;
    transferScreen(mmu, pct);
    sendCommand(sgb, 0x14, []);
    frame(ppu, 3);
    assert.equal(sgb.borderShown, true);
    assert.deepEqual(changes, [true]);

    // game picture: colour 1 in red, backdrop blue
    fillScreen(mmu, 1, 0xFF, 0x00);
    pal01(sgb, BLUE, [RED, 0, 0], [0, 0, 0]);
    frame(ppu, 2);
    const ctx = { img: null, putImageData(img) { this.img = img; } };
    ppu.ctx = ctx;
    ppu.renderFrame();
    const img = ctx.img;
    assert.equal(img.width, 256);
    assert.equal(img.height, 224);
    const at = (x, y) => Array.from(img.data.subarray((y * 256 + x) * 4, (y * 256 + x) * 4 + 3));
    assert.deepEqual(at(3, 3), rgb(YELLOW), 'border tile');
    assert.deepEqual(at(3, 100), rgb(BLUE), 'transparent border shows the backdrop');
    assert.deepEqual(at(48, 40), rgb(RED), 'game picture at (48,40)');
    assert.deepEqual(at(207, 183), rgb(RED));
    assert.deepEqual(at(84, 84), rgb(YELLOW), 'opaque border tiles cover the game');
    // the 160x144 frame buffer stays the plain game picture
    assert.deepEqual(px(ppu, 0, 0), rgb(RED));

    sgb.setShowBorder(false);
    assert.equal(sgb.borderShown, false);
    ctx.img = null; ppu.renderFrame();
    assert.equal(ctx.img, ppu.frameBuffer);
    sgb.setShowBorder(true);
    sgb.reset();
    assert.equal(sgb.borderShown, false);
    assert.deepEqual(changes, [true, false, true, false]);
});

test('SGB: MLT_REQ joypad IDs through P1 (detection) and players 2-4', () => {
    const { ppu, sgb } = makeSgb();
    const io = new IO(null, { io: new Uint8Array(128) }, sgb);
    io.buttons.a = true;
    const p1 = () => io.readJoypad() & 0x0F;
    io.writeJoypad(0x30);
    assert.equal(p1(), 0x0F, 'one player: no ID');
    // the command goes through the real P1 write path
    const send = (cmd, data) => {
        const buf = new Uint8Array(16); buf[0] = (cmd << 3) | 1; buf.set(data, 1);
        io.writeJoypad(0x00); io.writeJoypad(0x30);
        for (let i = 0; i < 128; i++) { io.writeJoypad((buf[i >> 3] >> (i & 7)) & 1 ? 0x10 : 0x20); io.writeJoypad(0x30); }
        io.writeJoypad(0x20); io.writeJoypad(0x30);
    };
    send(0x11, [1]); // two players
    assert.equal(sgb.mlt, 1);
    assert.equal(ppu.sgbOut, null, 'MLT_REQ alone does not change the display');
    const ids = [];
    for (let k = 0; k < 4; k++) {
        ids.push(p1());
        io.writeJoypad(0x20); io.writeJoypad(0x10); io.writeJoypad(0x30); // P15 low -> high: next pad
    }
    assert.deepEqual(new Set(ids), new Set([0x0F, 0x0E]), 'IDs change: SGB detected');
    // player 1 reads its buttons, player 2 has none
    while (p1() !== 0x0F) { io.writeJoypad(0x10); io.writeJoypad(0x30); }
    io.writeJoypad(0x10); // P15 low (buttons): player 1 ...
    assert.equal(io.readJoypad() & 1, 0, 'A of player 1');
    io.writeJoypad(0x30); // ... P15 high: player 2
    io.writeJoypad(0x10);
    assert.equal(io.readJoypad() & 0x0F, 0x0F, 'player 2 has no buttons pressed');
    send(0x11, [3]);
    assert.equal(sgb.mlt, 3);
    send(0x11, [0]);
    assert.equal(sgb.mlt, 0);
    io.writeJoypad(0x30);
    assert.equal(p1(), 0x0F);
});

test('SGB: ignored for non-SGB carts, CGB hardware and when switched off', () => {
    for (const setup of [(m) => { m.rom[0x14B] = 0x01; }, (m) => { m.cgbHardware = true; }, null]) {
        const { mmu, ppu, sgb } = makeSgb();
        if (setup) setup(mmu); else sgb.setEnabled(false);
        sendCommand(sgb, 0x17, [2]);
        sendCommand(sgb, 0x11, [1]);
        assert.equal(sgb.active, false);
        assert.equal(ppu.sgbMask, 0);
        assert.equal(sgb.mlt, 0);
        assert.equal(ppu.sgbOut, null);
        assert.ok(ppu.pix32.buffer === ppu.frameBuffer.data.buffer, 'PPU draws straight into its frame buffer');
    }
});

test('SGB: switching the feature off detaches the output, on re-attaches it', () => {
    const { ppu, sgb } = makeSgb();
    pal01(sgb, WHITE, [RED, 0, 0], [0, 0, 0]);
    sendCommand(sgb, 0x17, [1]);
    assert.equal(ppu.sgbOut, sgb);
    sgb.setEnabled(false);
    assert.equal(ppu.sgbOut, null);
    assert.equal(ppu.sgbMask, 0);
    assert.ok(ppu.pix32.buffer === ppu.frameBuffer.data.buffer);
    sgb.setEnabled(true);
    assert.equal(ppu.sgbOut, sgb);
    assert.ok(ppu.pix32 === sgb.shades);
});

test('SGB: sound / SNES data commands are accepted and ignored', () => {
    const { ppu, sgb } = makeSgb();
    for (const cmd of [0x08, 0x09, 0x0C, 0x0D, 0x0E, 0x0F, 0x10, 0x12, 0x18, 0x1A, 0x1F]) {
        assert.doesNotThrow(() => sendCommand(sgb, cmd, [1, 2, 3, 4, 5]));
    }
    sendCommand(sgb, 0x19, [1]);
    assert.equal(sgb.palPri, true);
    assert.equal(ppu.sgbOut, null);
    assert.equal(sgb.pendCmd, -1);
});

test('SGB: state round-trips through save/load (JSON), old states get defaults', () => {
    const a = makeSgb();
    fillScreen(a.mmu, 1, 0xFF, 0x00);
    pal01(a.sgb, WHITE, [RED, GREEN, BLUE], [YELLOW, 0, 0]);
    sendCommand(a.sgb, 0x06, [0x40 | (1 << 2), 9]);
    sendCommand(a.sgb, 0x11, [3]);
    const data = new Uint8Array(4096).fill(0x33);
    transferScreen(a.mmu, data);
    sendCommand(a.sgb, 0x14, []);
    frame(a.ppu, 3);
    // half a packet in flight
    a.sgb.handleJoypadWrite(0x00); a.sgb.handleJoypadWrite(0x30); a.sgb.handleJoypadWrite(0x10); a.sgb.handleJoypadWrite(0x30);
    const s = JSON.parse(JSON.stringify(a.sgb.save()));

    const b = makeSgb();
    b.sgb.load(s);
    assert.deepEqual(JSON.parse(JSON.stringify(b.sgb.save())), s);
    assert.equal(b.ppu.sgbOut, b.sgb);
    assert.equal(b.sgb.borderShown, true);
    assert.equal(b.sgb.pct[5], 0x33);
    // the same picture after one more frame (shade buffer: same VRAM)
    b.mmu.vram.set(a.mmu.vram);
    frame(a.ppu); frame(b.ppu);
    assert.deepEqual(px(b.ppu, 5, 100), px(a.ppu, 5, 100));
    // unchanged tables give the identical string (shared by rewind snapshots)
    assert.equal(a.sgb.save().chr, a.sgb.save().chr);

    b.sgb.load(undefined); // state from before SGB support
    assert.equal(b.sgb.colour, false);
    assert.equal(b.sgb.mlt, 0);
    assert.equal(b.ppu.sgbOut, null);
    assert.equal(b.sgb.borderShown, false);
    assert.doesNotThrow(() => b.sgb.load({ pal: 'x', attr: 5, mlt: 2, pendCmd: 99, cmdGot: 50, chr: '%%%' }));
    assert.equal(b.sgb.pendCmd, -1);
});

// ---- default border -------------------------------------------------------------------

import { buildDefaultBorder } from '../js/sgb-border.js';

function renderImage(ppu) {
    const ctx = { img: null, putImageData(img) { this.img = img; } };
    ppu.ctx = ctx;
    ppu.renderFrame();
    return ctx.img;
}

test('default border: deterministic, 256x224, window area untouched', () => {
    const a = buildDefaultBorder(), b = buildDefaultBorder();
    assert.equal(a.length, 256 * 224);
    assert.deepEqual(a, b);
    for (let y = 0; y < 224; y++) {
        for (let x = 0; x < 256; x++) {
            const inWin = x >= 48 && x < 208 && y >= 40 && y < 184;
            assert.equal(a[y * 256 + x] === 0, inWin, `pixel ${x},${y}`);
        }
    }
    const x = makeSgb(), y = makeSgb();
    for (const m of [x, y]) {
        m.sgb.setDefaultBorder('sgb-games');
        fillScreen(m.mmu, 1, 0xFF, 0x00);
        frame(m.ppu, 2);
    }
    assert.equal(x.sgb.borderShown, true);
    assert.equal(x.ppu.sgbOut, x.sgb, 'plain output stage attached for the frame');
    const ia = renderImage(x.ppu), ib = renderImage(y.ppu);
    assert.equal(ia.width, 256);
    assert.equal(ia.height, 224);
    assert.deepEqual(Array.from(ia.data), Array.from(ib.data));
    // the 160x144 window shows exactly the frame buffer, nothing of the frame leaks in
    const fb = x.ppu.frameBuffer.data;
    for (let gy = 0; gy < 144; gy++) {
        for (let gx = 0; gx < 160; gx++) {
            const o = ((gy + 40) * 256 + gx + 48) * 4, f = (gy * 160 + gx) * 4;
            if (ia.data[o] !== fb[f] || ia.data[o + 1] !== fb[f + 1] || ia.data[o + 2] !== fb[f + 2] || ia.data[o + 3] !== 255) assert.fail(`window pixel ${gx},${gy}`);
        }
    }
    // the picture is the plain DMG one (shade 1 of BGP $E4 = ppu.colors[1])
    assert.deepEqual(px(x.ppu, 5, 5), x.ppu.colors[1]);
    // the frame itself is not black / not flat
    const set = new Set(Array.from(a).filter((v) => v));
    assert.ok(set.size > 20);
});

test('default border: modes, CGB exclusion, game border wins', () => {
    const changes = [];
    const nonSgb = makeSgb();
    nonSgb.mmu.rom[0x14B] = 0x01;
    nonSgb.sgb.onDisplayChange = (v) => changes.push(v);
    nonSgb.sgb.setDefaultBorder('sgb-games');
    assert.equal(nonSgb.sgb.borderShown, false, 'non-SGB cart in sgb-games mode');
    nonSgb.sgb.setDefaultBorder('always');
    assert.equal(nonSgb.sgb.borderShown, true);
    assert.equal(nonSgb.ppu.sgbOut, nonSgb.sgb);
    nonSgb.sgb.setShowBorder(false);
    assert.equal(nonSgb.sgb.borderShown, false);
    assert.equal(nonSgb.ppu.sgbOut, null, 'no border: normal PPU path');
    nonSgb.sgb.setShowBorder(true);
    nonSgb.sgb.setDefaultBorder('bogus');
    assert.equal(nonSgb.sgb.defaultBorder, 'off');
    assert.equal(nonSgb.sgb.borderShown, false);
    assert.deepEqual(changes, [true, false, true, false]);

    const cgb = makeSgb();
    cgb.mmu.rom[0x14B] = 0x01; cgb.mmu.cgbMode = true;
    cgb.sgb.setDefaultBorder('always');
    assert.equal(cgb.sgb.borderShown, false, 'never for CGB carts');
    const cgbHw = makeSgb();
    cgbHw.mmu.cgbHardware = true;
    cgbHw.sgb.setDefaultBorder('always');
    assert.equal(cgbHw.sgb.borderShown, false, 'never on CGB hardware');

    // game-supplied border replaces the default
    const m = makeSgb();
    m.sgb.setDefaultBorder('always');
    const chr = new Uint8Array(4096);
    for (let r = 0; r < 8; r++) { chr[32 + r * 2] = 0xFF; chr[32 + 16 + r * 2] = 0xFF; }
    transferScreen(m.mmu, chr);
    sendCommand(m.sgb, 0x13, [0]);
    frame(m.ppu, 3);
    const pct = new Uint8Array(4096);
    pct[0] = 1; pct[1] = 5 << 2;
    pct[0x800 + 32 + 5 * 2] = YELLOW & 0xFF; pct[0x800 + 32 + 5 * 2 + 1] = YELLOW >> 8;
    transferScreen(m.mmu, pct);
    sendCommand(m.sgb, 0x14, []);
    frame(m.ppu, 3);
    assert.equal(m.sgb.borderShown, true);
    const img = renderImage(m.ppu);
    assert.deepEqual(Array.from(img.data.subarray(0, 3)), rgb(YELLOW), 'game tile at (0,0)');
    const def = buildDefaultBorder();
    const o = (3 * 256 + 100) * 4;
    assert.notDeepEqual(Array.from(img.data.subarray(o, o + 3)), [def[3 * 256 + 100] & 255, (def[3 * 256 + 100] >> 8) & 255, (def[3 * 256 + 100] >> 16) & 255], 'transparent game border shows the backdrop, not the default frame');
    // reset (game border gone) falls back to the default frame
    m.sgb.reset();
    assert.equal(m.sgb.borderShown, true);
    assert.equal(m.sgb.hasBorder, false);
});

// ---- sound --------------------------------------------------------------------------------

test('SOUND: decoded request, mute on/off, unsubscribe, savestate', () => {
    const { sgb } = makeSgb();
    const sounds = [], mutes = [];
    const off = sgb.onSound((r) => sounds.push(r));
    sgb.onMute((m, o) => mutes.push([m, o.fade]));
    // effect A 0x21 pitch 2 volume 1, effect B 0x05 pitch 3 volume 2, score 7
    sendCommand(sgb, 0x08, [0x21, 0x05, 2 | (1 << 2) | (3 << 4) | (2 << 6), 7]);
    assert.equal(sounds.length, 1);
    const r = sounds[0];
    assert.equal(r.effectA, 0x21); assert.equal(r.effectB, 0x05); assert.equal(r.musicScore, 7);
    assert.deepEqual(r.pitch, { a: 2, b: 3 });
    assert.deepEqual(r.volume, { a: 1, b: 2 });
    assert.equal(r.mute, false);
    assert.equal(sgb.muted, false);
    assert.deepEqual(mutes, []);
    // volume A = 3: mute on (needs both bits)
    sendCommand(sgb, 0x08, [0, 0, 0x0C]);
    assert.equal(sgb.muted, true);
    assert.deepEqual(mutes, [[true, true]]);
    sendCommand(sgb, 0x08, [0, 0, 0x04 | 0x80]); // only bit 2 (and B volume bits): not a mute, turns it off
    assert.equal(sgb.muted, false);
    assert.deepEqual(mutes, [[true, true], [false, true]]);
    sendCommand(sgb, 0x08, [0, 0, 0x08]); // bit 3 alone: not a mute
    assert.equal(sgb.muted, false);
    sendCommand(sgb, 0x08, [0, 0, 0x0C]);
    const s = JSON.parse(JSON.stringify(sgb.save()));
    assert.equal(s.muted, true);
    off();
    sendCommand(sgb, 0x08, [1, 0, 0]);
    assert.equal(sounds.length, 5, 'unsubscribed');
    assert.equal(sgb.muted, false);
    sgb.load(s);
    assert.equal(sgb.muted, true);
    assert.equal(mutes.at(-1)[0], true);
    sgb.reset();
    assert.equal(sgb.muted, false);
    // SOU_TRN: one packet, nothing to do, no output stage
    assert.doesNotThrow(() => sendCommand(sgb, 0x09, []));
    assert.equal(sgb.pendCmd, -1);
});

// ---- remaining commands ---------------------------------------------------------------

test('commands: ATRC_EN, TEST_EN, OBJ_TRN, DATA_SND/TRN, JUMP are parsed without side effects', () => {
    const { ppu, sgb } = makeSgb();
    sendCommand(sgb, 0x0C, [1]);
    sendCommand(sgb, 0x0D, [1]);
    sendCommand(sgb, 0x18, [3, ...le(5), ...le(0x1FF), ...le(0x200 + 7), ...le(0)]);
    assert.equal(sgb.attractDisable, true);
    assert.equal(sgb.testEn, true);
    assert.deepEqual(sgb.obj, { enable: true, changeColour: true, palettes: [5, 0x1FF, 7, 0] });
    sendCommand(sgb, 0x0C, [0]);
    assert.equal(sgb.attractDisable, false);
    for (const c of [0x0F, 0x10, 0x12]) sendCommand(sgb, c, [0x00, 0x18, 0x00, 4, 1, 2, 3, 4]);
    assert.equal(ppu.sgbOut, null);
    assert.equal(sgb.pendCmd, -1);
    const s = JSON.parse(JSON.stringify(sgb.save()));
    const o = makeSgb();
    o.sgb.load(s);
    assert.deepEqual(o.sgb.obj, sgb.obj);
});

test('ICON_EN bit 2 suppresses further commands (except ICON_EN)', () => {
    const { sgb } = makeSgb();
    sendCommand(sgb, 0x0E, [4]);
    sendCommand(sgb, 0x11, [1]);
    sendCommand(sgb, 0x19, [1]);
    pal01(sgb, WHITE, [RED, 0, 0], [0, 0, 0]);
    assert.equal(sgb.mlt, 0);
    assert.equal(sgb.palPri, false);
    assert.equal(sgb.colour, false);
    sendCommand(sgb, 0x0E, [0]);
    sendCommand(sgb, 0x11, [1]);
    assert.equal(sgb.mlt, 1);
    const s = sgb.save();
    sendCommand(sgb, 0x0E, [2]); // other bits do not suppress
    sendCommand(sgb, 0x19, [1]);
    assert.equal(sgb.palPri, true);
    sgb.reset();
    assert.equal(sgb.iconBits, 0);
});

test('MLT_REQ: player counts, per-player input, host with fewer pads', () => {
    const { sgb } = makeSgb();
    const io = new IO(null, { io: new Uint8Array(128) }, sgb);
    const counts = [];
    sgb.onPlayersChange((n) => counts.push(n));
    const send = (cmd, data) => sendCommand({ handleJoypadWrite: (v) => io.writeJoypad(v) }, cmd, data);
    assert.equal(sgb.players, 1);
    send(0x11, [3]);
    assert.equal(sgb.players, 4);
    assert.equal(sgb.player, 0, '1 -> 4 players starts with player 1');
    sgb.setPlayerInput(1, { a: true, right: true });
    sgb.setPlayerInput(2, { start: true });
    sgb.setPlayerInput(3, { down: true });
    // IDs on the idle lines, advancing with P15 low -> high
    const ids = [];
    for (let p = 0; p < 4; p++) { io.writeJoypad(0x30); ids.push(io.readJoypad() & 0x0F); io.writeJoypad(0x10); }
    assert.deepEqual(ids.slice().sort(), [0x0C, 0x0D, 0x0E, 0x0F]);
    // dirs (P14 low) then buttons (P15 low); the next pad is selected when P15 rises
    const readPlayer = (n) => {
        for (let k = 0; k < 8 && sgb.player !== n; k++) { io.writeJoypad(0x10); io.writeJoypad(0x30); }
        io.writeJoypad(0x20); const dir = io.readJoypad() & 0x0F;
        io.writeJoypad(0x10); const btn = io.readJoypad() & 0x0F;
        io.writeJoypad(0x30);
        return [btn, dir];
    };
    assert.deepEqual(readPlayer(1), [0x0E, 0x0E], 'player 2: A and right');
    assert.deepEqual(readPlayer(2), [0x07, 0x0F], 'player 3: start');
    assert.deepEqual(readPlayer(3), [0x0F, 0x07], 'player 4: down');
    sgb.setPlayers(2);
    assert.deepEqual(readPlayer(3), [0x0F, 0x0F], 'no pad connected: nothing pressed');
    assert.deepEqual(readPlayer(1), [0x0E, 0x0E]);
    send(0x11, [1]); // 4 -> 2 players: player & 1
    assert.equal(sgb.players, 2);
    assert.ok(sgb.player <= 1);
    send(0x11, [0]);
    assert.equal(sgb.players, 1);
    assert.deepEqual(counts, [4, 2, 1]);
});

// ---- packet timing ---------------------------------------------------------------------

test('packets: wide pulses, direct data-level changes, reset pulses mid packet', () => {
    const { sgb } = makeSgb();
    const wide = (bytes) => {
        sgb.handleJoypadWrite(0x00); sgb.handleJoypadWrite(0x00); sgb.handleJoypadWrite(0x00);
        sgb.handleJoypadWrite(0x30); sgb.handleJoypadWrite(0x30);
        for (let i = 0; i < 128; i++) {
            const v = (bytes[i >> 3] >> (i & 7)) & 1 ? 0x10 : 0x20;
            for (let k = 0; k < 1 + (i % 5); k++) sgb.handleJoypadWrite(v); // pulse width varies
            for (let k = 0; k < 1 + (i % 3); k++) sgb.handleJoypadWrite(0x30);
        }
        sgb.handleJoypadWrite(0x20); sgb.handleJoypadWrite(0x30);
    };
    const pk = new Uint8Array(16); pk[0] = (0x11 << 3) | 1; pk[1] = 3;
    wide(pk);
    assert.equal(sgb.mlt, 3, 'wide / varying pulses');
    // no idle between the data levels: every write is a bit
    const direct = new Uint8Array(16); direct[0] = (0x11 << 3) | 1; direct[1] = 1;
    sgb.handleJoypadWrite(0x00); sgb.handleJoypadWrite(0x30);
    let prev = 3;
    for (let i = 0; i < 128; i++) {
        const bit = (direct[i >> 3] >> (i & 7)) & 1;
        // alternate levels where bits differ; equal consecutive bits need an idle in between
        const v = bit ? 0x10 : 0x20;
        if (prev !== 3 && prev === v) sgb.handleJoypadWrite(0x30);
        sgb.handleJoypadWrite(v);
        prev = v;
    }
    sgb.handleJoypadWrite(0x30);
    assert.equal(sgb.mlt, 1, 'data levels without idle');

    // a reset pulse in the middle of a packet restarts that packet only
    sgb.reset();
    sendPacket(sgb, Uint8Array.from([(0x04 << 3) | 1, 1, 0x07, 0x01 | (1 << 2), 0, 0, 3, 3, 0, 0, 0, 0, 0, 0, 0, 0]));
    assert.equal(sgb.attr[0], 1, 'ATTR_BLK set 1 sets palette 1 inside and on the line');
    sgb.reset();
    const buf = new Uint8Array(32);
    buf[0] = (0x05 << 3) | 2; buf[1] = 2; buf[2] = 0x80 | (1 << 5) | 4; buf[3] = (2 << 5) | 7;
    sendPacket(sgb, buf.subarray(0, 16));
    // half of packet 2, then reset pulse, then packet 2 again
    sgb.handleJoypadWrite(0x00); sgb.handleJoypadWrite(0x30);
    for (let i = 0; i < 60; i++) { sgb.handleJoypadWrite(0x10); sgb.handleJoypadWrite(0x30); }
    assert.equal(sgb.cmdGot, 1);
    sendPacket(sgb, buf.subarray(16, 32));
    assert.equal(sgb.cmdGot, 0);
    assert.equal(sgb.attr[4 * 20], 1);
    assert.equal(sgb.attr[7], 2);
    // reset pulses back to back and an immediate new packet
    sgb.handleJoypadWrite(0x00); sgb.handleJoypadWrite(0x00); sgb.handleJoypadWrite(0x30); sgb.handleJoypadWrite(0x00);
    assert.equal(sgb.bitIndex, 0);
});

test('*_TRN: read at the first complete frame after the command (VBlank vs active display)', () => {
    const run = (startLy) => {
        const { mmu, ppu, sgb } = makeSgb();
        const data = new Uint8Array(4096).fill(0x11);
        transferScreen(mmu, data);
        frame(ppu, 2);
        while (ppu.ly !== startLy) ppu.step(4);
        sendCommand(sgb, 0x0B, []);
        let frames = 0;
        const done = sgb.frameDone.bind(sgb);
        sgb.frameDone = () => { frames++; done(); };
        const got = [];
        for (let i = 0; i < 4 && sgb.pendCmd !== -1; i++) { frame(ppu); }
        void got;
        return { frames, loaded: sgb.sysPal[0] === 0x11 };
    };
    // during active display: this frame is partial, the next one is read (2 frameDone calls)
    const a = run(60);
    assert.ok(a.loaded);
    // during VBlank: this frame was already handed over, the next VBlank reads
    const { mmu, ppu, sgb } = makeSgb();
    transferScreen(mmu, new Uint8Array(4096).fill(0x22));
    frame(ppu, 2);
    while (ppu.ly < 150) ppu.step(4);
    sendCommand(sgb, 0x0B, []);
    assert.equal(sgb.pendWait, 1);
    while (ppu.ly >= 144 || ppu.ly < 10) ppu.step(4); // into the next frame
    assert.equal(sgb.pendCmd, 0x0B);
    while (sgb.pendCmd !== -1) ppu.step(4);
    assert.equal(sgb.sysPal[0], 0x22);
    assert.ok(ppu.ly >= 144 && ppu.ly < 150, 'read at the next VBlank');
    sendCommand(sgb, 0x0B, []);
    while (ppu.ly >= 144) ppu.step(4);
    sendCommand(sgb, 0x0B, []);
    assert.equal(sgb.pendWait, 2);
});

// ---- the Super Game Boy as hardware (mmu.sgbModel 'sgb' / 'sgb2') ---------------------------------

function sgbMachine(model, patchRom = null) {
    const mmu = new MMU(), cpu = new CPU(mmu), ppu = new PPU(mmu), apu = new APU();
    const sgb = new SGB(ppu), io = new IO(cpu, mmu, sgb);
    mmu.verbose = false;
    mmu.attachPPU(ppu); mmu.attachIO(io); mmu.attachAPU(apu);
    cpu.attachBus({ ppu, apu, io });
    const rom = new Uint8Array(0x8000);
    rom[0x146] = 0x03; rom[0x14B] = 0x33;
    if (patchRom) patchRom(rom);
    mmu.sgbModel = model;
    mmu.loadRom(rom);
    const log = console.log; console.log = () => {};
    try { cpu.reset(mmu.cgbHardware, mmu.cgbMode); ppu.reset(false, true); apu.reset(); io.reset(); } finally { console.log = log; }
    return { mmu, cpu, ppu, apu, io, sgb };
}

test('SGB hardware: CPU registers after the SGB / SGB2 boot ROM (Pan Docs), the cartridge never enters CGB mode', () => {
    for (const [model, a] of [['sgb', 0x01], ['sgb2', 0xFF]]) {
        const { cpu, mmu } = sgbMachine(model);
        assert.deepEqual([cpu.a, cpu.f, cpu.b, cpu.c, cpu.d, cpu.e, cpu.h, cpu.l, cpu.sp, cpu.pc], [a, 0x00, 0x00, 0x14, 0x00, 0x00, 0xC0, 0x60, 0xFFFE, 0x0100], model);
        assert.equal(mmu.cgbHardware, false);
    }
    // a CGB-flagged cartridge runs as a plain Game Boy game on the SGB
    const { mmu, cpu } = sgbMachine('sgb', (r) => { r[0x143] = 0x80; });
    assert.equal(mmu.cgbMode, false);
    assert.equal(mmu.cgbHardware, false);
    assert.equal(cpu.a, 0x01);
    // no model: the DMG values are unchanged
    const dmg = sgbMachine('');
    assert.deepEqual([dmg.cpu.a, dmg.cpu.f, dmg.cpu.c, dmg.cpu.e, dmg.cpu.h, dmg.cpu.l], [0x01, 0xB0, 0x13, 0xD8, 0x01, 0x4D]);
});

test('SGB hardware: register hand-over (JOYP idle, NR52 = F0 without the boot chime, the DMG values elsewhere)', () => {
    for (const model of ['sgb', 'sgb2']) {
        const { io, apu, mmu } = sgbMachine(model);
        assert.equal(io.readByte(0xFF00), 0xFF, 'no group selected');
        assert.equal(apu.readByte(0xFF26), 0xF0, 'sound on, no channel running (no chime)');
        assert.equal(apu.readByte(0xFF10), 0x80);
        assert.equal(apu.readByte(0xFF11), 0xBF);
        assert.equal(apu.readByte(0xFF12), 0xF3);
        assert.equal(apu.readByte(0xFF14), 0xBF);
        assert.equal(apu.readByte(0xFF24), 0x77);
        assert.equal(apu.readByte(0xFF25), 0xF3);
        assert.equal(io.readByte(0xFF07), 0xF8);
        assert.equal(io.readByte(0xFF05), 0x00);
        assert.equal(mmu.io[0x0F] & 0x1F, 0x01);
    }
    const dmg = sgbMachine('');
    assert.equal(dmg.apu.readByte(0xFF26), 0xF1, 'DMG: the chime leaves channel 1 on');
    assert.equal(dmg.io.readByte(0xFF00), 0xCF);
});

test('SGB hardware: the boot ROM sends the header, a set bit one M-cycle faster: DIV depends on the cartridge header', () => {
    const rom = new Uint8Array(0x8000);
    const bits = sgbBootBits(rom);
    // checksum bytes of the packets and the six command bytes already count; one more set bit in the header
    // adds that bit (and perhaps one in the packet checksum)
    const rom2 = rom.slice(); rom2[0x104] = 0x01;
    const rom3 = rom.slice(); rom3[0x14E] = 0xFF; rom3[0x14F] = 0x0F; // 12 set bits in the global checksum
    assert.equal(sgbBootBits(rom2) - bits, 2, 'bit 0 of byte $104: one data bit, one in the packet checksum');
    assert.ok(sgbBootBits(rom3) - bits >= 12, 'at least the 12 set bits of the checksum');
    const d0 = sgbBootDiv(rom), d3 = sgbBootDiv(rom3);
    assert.equal((d0 - d3) & 0xFFFF, 4 * (sgbBootBits(rom3) - bits), '4 T-cycles (one M-cycle) less boot time per set bit: a lower counter');
    // the machine starts with exactly that divider
    for (const model of ['sgb', 'sgb2']) {
        const { io, mmu } = sgbMachine(model, (r) => { r.set(rom3.subarray(0x104, 0x150), 0x104); });
        assert.equal(io.divCounter, sgbBootDiv(mmu.rom));
        assert.equal(io.readByte(0xFF04), sgbBootDiv(mmu.rom) >> 8);
    }
    // sgbBootBits ignores bytes outside the header and works on a short image
    assert.equal(sgbBootBits(new Uint8Array(0x100)), bits);
});

test('SGB hardware: the model is part of the machine state, absent in older states', () => {
    const { mmu } = sgbMachine('sgb2');
    const s = JSON.parse(JSON.stringify(mmu.save()));
    assert.equal(s.sgbModel, 'sgb2');
    const other = sgbMachine('');
    other.mmu.load(s);
    assert.equal(other.mmu.sgbModel, 'sgb2');
    delete s.sgbModel;
    other.mmu.load(s);
    assert.equal(other.mmu.sgbModel, '');
    s.sgbModel = 'bogus';
    other.mmu.load(s);
    assert.equal(other.mmu.sgbModel, '');
    // setSgbModel re-derives the console from the header
    const cgb = sgbMachine('', (r) => { r[0x143] = 0x80; });
    assert.equal(cgb.mmu.cgbMode, true);
    cgb.mmu.setSgbModel('sgb');
    assert.deepEqual([cgb.mmu.sgbModel, cgb.mmu.cgbMode, cgb.mmu.cgbHardware], ['sgb', false, false]);
    cgb.mmu.setSgbModel('');
    assert.equal(cgb.mmu.cgbMode, true);
});

test('SGB clock: SGB1 runs on the SNES clock / 5 (2.41 % fast), SGB2 on its own 4.194 MHz crystal', () => {
    assert.ok(Math.abs(SGB_CLOCK_RATIO - 4295454.5 / 4194304) < 1e-6);
    assert.ok(SGB_CLOCK_RATIO > 1.024 && SGB_CLOCK_RATIO < 1.0242);
});

test('MLT_REQ: every rising edge of P15 steps the joypad (packet pulses too), the invalid mode 2 has a glitched player 3', () => {
    const { sgb } = makeSgb();
    const io = new IO(null, { io: new Uint8Array(128) }, sgb);
    const id = () => { io.writeJoypad(0x30); return io.readJoypad() & 0x0F; };
    const send = (mode) => sendCommand({ handleJoypadWrite: (v) => io.writeJoypad(v) }, 0x11, [mode]);
    send(0); assert.equal(id(), 0x0F);
    send(1);
    assert.equal(id(), 0x0F, 'switching from one player: player 1');
    io.writeJoypad(0x10); io.writeJoypad(0x30);
    assert.equal(id(), 0x0E, 'a P15 low -> high edge: player 2');
    io.writeJoypad(0x20); io.writeJoypad(0x30);
    assert.equal(id(), 0x0E, 'P14 pulses do not step');
    io.writeJoypad(0x00); io.writeJoypad(0x30);
    assert.equal(id(), 0x0F, 'both lines low, then high: one step');
    // the invalid mode 2: three joypads, no stepping on edges, ANDed with 2 after one extra increment
    send(0);
    send(2);
    assert.equal(sgb.mlt, 2);
    assert.equal(sgb.players, 3);
    assert.equal(id(), 0x0F, 'player 1');
    io.writeJoypad(0x10); io.writeJoypad(0x30);
    assert.equal(id(), 0x0F, 'odd player counts never step');
    // 4 players: sending MLT_REQ steps through the pulses of its own packet (mode 1 = 5 edges: reset, 3 + 1 data bits)
    send(3);
    const before = sgb.player;
    sendCommand({ handleJoypadWrite: (v) => io.writeJoypad(v) }, 0x11, [3]);
    assert.equal(sgb.player, (before + 6) & 3, 'reset pulse + 3 + 2 data bits + stop-bit edge counted before the AND');
});
