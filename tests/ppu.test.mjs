import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PPU, DEFAULT_DMG_COLORS } from '../js/ppu.js';
import { SGB } from '../js/sgb.js';
import { CPU } from '../js/cpu.js';
import { MMU } from '../js/mmu.js';
import { APU } from '../js/apu.js';
import { IO } from '../js/io.js';

function makeMmu(cgb = false) {
    return {
        vram: new Uint8Array(16384),
        oam: new Uint8Array(160),
        io: new Uint8Array(256),
        rom: new Uint8Array(0x8000),
        cgbMode: cgb,
        opri: 0,
        hdma: 0,
        stepHDMA() { this.hdma++; },
    };
}
function makePpu(cgb = false) {
    const mmu = makeMmu(cgb);
    const ppu = new PPU(mmu);
    ppu.reset();
    ppu.writeByte(0xFF47, 0xE4); // identity BG palette (post-boot BGP is FC)
    return { mmu, ppu };
}
function run(ppu, cycles) {
    for (let c = 0; c < cycles; c += 4) ppu.step(4);
}
function frame(ppu) {
    ppu.frameComplete = false;
    run(ppu, 70224);
}
function px(ppu, x, y) {
    const d = ppu.frameBuffer.data, i = (y * 160 + x) * 4;
    return [d[i], d[i + 1], d[i + 2], d[i + 3]];
}
const shade = (n) => [...DEFAULT_DMG_COLORS[n], 255];
function setTile(mmu, id, rows, bank = 0) {
    // rows: 8 [lo, hi] pairs, unsigned addressing (0x8000 base)
    for (let r = 0; r < 8; r++) {
        mmu.vram[bank * 0x2000 + id * 16 + r * 2] = rows[r][0];
        mmu.vram[bank * 0x2000 + id * 16 + r * 2 + 1] = rows[r][1];
    }
}
const solid = (lo, hi) => Array.from({ length: 8 }, () => [lo, hi]);
function setSprite(mmu, i, x, y, tile, attr) {
    mmu.oam.set([y + 16, x + 8, tile, attr], i * 4);
}

test('frame timing: 70224 cycles, LY progression, VBlank IF', () => {
    const { ppu, mmu } = makePpu();
    assert.equal(ppu.ly, 0);
    run(ppu, 456 * 10);
    assert.equal(ppu.ly, 10);
    run(ppu, 456 * 134 - 4);
    assert.equal(ppu.ly, 143);
    assert.equal(mmu.io[0x0F] & 1, 0);
    assert.equal(ppu.frameComplete, false);
    run(ppu, 4 + 200); // into line 144
    assert.equal(ppu.ly, 144);
    assert.equal(ppu.mode, 1);
    assert.equal(ppu.readByte(0xFF41) & 3, 1);
    assert.equal(mmu.io[0x0F] & 1, 1);
    assert.equal(ppu.frameComplete, true);
    run(ppu, 70224 - 456 * 144 - 200);
    assert.equal(ppu.ly, 0);
    assert.equal(ppu.mode, 2);
});

test('large step values advance multiple states', () => {
    const { ppu } = makePpu();
    ppu.step(70224);
    assert.equal(ppu.ly, 0);
    assert.equal(ppu.frameComplete, true);
});

test('HDMA is stepped once per visible line in CGB mode only', () => {
    let { ppu, mmu } = makePpu(true);
    frame(ppu);
    assert.equal(mmu.hdma, 144);
    ({ ppu, mmu } = makePpu(false));
    frame(ppu);
    assert.equal(mmu.hdma, 0);
});

test('reset leaves STAT and mode consistent', () => {
    const { ppu } = makePpu();
    assert.equal(ppu.mode, 2);
    assert.equal(ppu.readByte(0xFF41) & 3, 2);
    assert.equal(ppu.readByte(0xFF41) & 4, 4); // LY==LYC==0
});

test('STAT: LYC interrupt raised once on rising edge', () => {
    const { ppu, mmu } = makePpu();
    ppu.writeByte(0xFF45, 5);
    ppu.writeByte(0xFF41, 0x40);
    run(ppu, 456 * 5 - 4);
    assert.equal(mmu.io[0x0F] & 2, 0);
    run(ppu, 8);
    assert.equal(mmu.io[0x0F] & 2, 2);
    mmu.io[0x0F] = 0;
    ppu.writeByte(0xFF41, 0x40); // line still high: no new edge
    ppu.writeByte(0xFF45, 5);
    run(ppu, 400);
    assert.equal(mmu.io[0x0F] & 2, 0);
    // changing LYC to something else and back is a new edge
    ppu.writeByte(0xFF45, 9);
    assert.equal(ppu.readByte(0xFF41) & 4, 0);
    ppu.writeByte(0xFF45, ppu.ly);
    assert.equal(mmu.io[0x0F] & 2, 2);
});

test('STAT blocking: mode0 source does not re-trigger while LYC line is high', () => {
    const { ppu, mmu } = makePpu();
    ppu.writeByte(0xFF45, 3);
    ppu.writeByte(0xFF41, 0x40 | 0x08);
    // First HBlank of lines 0..2 raises the IRQ
    run(ppu, 456 * 3 - 4);
    assert.equal(mmu.io[0x0F] & 2, 2);
    mmu.io[0x0F] = 0;
    // Enter line 3: HBlank (high) -> OAM. LY=LYC is compared one dot after LY changes and no
    // line in between (SameBoy display.c state 6: ly_for_comparison = -1, the LY=LYC source keeps
    // its old, low value), so the line drops for that dot and LYC=LY gives a new edge
    run(ppu, 8);
    assert.equal(ppu.ly, 3);
    assert.equal(mmu.io[0x0F] & 2, 2);
    mmu.io[0x0F] = 0;
    // Through to HBlank of line 3: still high (LYC), so no new IRQ
    run(ppu, 300);
    assert.equal(ppu.mode, 0);
    assert.equal(mmu.io[0x0F] & 2, 0);
    // Line 4: low during mode 2/3, HBlank gives a fresh edge
    run(ppu, 456);
    assert.equal(mmu.io[0x0F] & 2, 2);
});

test('STAT: mode 2, 1 interrupts and no interrupt when disabled', () => {
    let { ppu, mmu } = makePpu();
    run(ppu, 456 * 20);
    assert.equal(mmu.io[0x0F] & 2, 0);
    ppu.writeByte(0xFF41, 0x20);
    run(ppu, 456 * 2);
    assert.equal(mmu.io[0x0F] & 2, 2);
    ({ ppu, mmu } = makePpu());
    ppu.writeByte(0xFF41, 0x10);
    run(ppu, 456 * 143 + 460);
    assert.equal(ppu.ly, 144);
    assert.equal(mmu.io[0x0F] & 2, 2);
});

test('LCD off: LY=0, mode 0, no stepping; LCD on restarts at line 0 and rechecks LYC', () => {
    const { ppu, mmu } = makePpu();
    run(ppu, 456 * 30 + 100);
    ppu.writeByte(0xFF40, 0x11);
    assert.equal(ppu.ly, 0);
    assert.equal(ppu.mode, 0);
    assert.equal(ppu.readByte(0xFF41) & 3, 0);
    run(ppu, 5000);
    assert.equal(ppu.ly, 0);
    ppu.writeByte(0xFF45, 0);
    ppu.writeByte(0xFF41, 0x40);
    mmu.io[0x0F] = 0;
    ppu.writeByte(0xFF40, 0x91);
    assert.equal(ppu.ly, 0);
    assert.equal(ppu.mode, 0); // first line after turn-on reports mode 0 (no OAM scan)
    assert.equal(ppu.readByte(0xFF41) & 4, 4);
    assert.equal(mmu.io[0x0F] & 2, 2); // LYC=LY=0 evaluated at power on
});

// --- helpers for timing / mid-line tests ----------------------------------

// Step exactly to the next event (mode/LY change) until `pred` holds.
function stepUntil(ppu, pred, limit = 5000) {
    for (let i = 0; i < limit && !pred(); i++) ppu.step(ppu.cyclesUntilNextEvent());
    assert.ok(pred(), 'condition not reached');
}
// Position at the start of mode 3 of line `ly`, then advance to pixel x (without objects or
// window, pixel x is output at mode-3 dot 13 + SCX%8 + x; a write the PPU sees at that dot is seen
// from that pixel on - written directly here, i.e. without the CPU's per-register write phase).
function toPixel(ppu, ly, x) {
    stepUntil(ppu, () => ppu.ly === ly && ppu.mode === 3);
    assert.equal(ppu.cycles, 0);
    const d = 13 + (ppu.scx & 7) + x;
    if (d) ppu.step(d);
}
// The line is completed a few dots into HBlank (the last pixels are output after STAT mode 0).
function finishLine(ppu) {
    stepUntil(ppu, () => ppu.mode === 0);
    ppu.step(8);
    assert.ok(!ppu.linePending);
}

// The first line after LCD on is 4 dots short: line 1 begins (LY = 1, its mode-2 interrupt)
// 452 dots after the write (SameBoy display.c from LCD on; blargg oam_bug 1-lcd_sync, mooneye
// lcdon_timing-GS).
test('LCD turn-on: first line is mode 0 without OAM STAT IRQ, line 1 begins 452 dots later', () => {
    const { ppu, mmu } = makePpu();
    ppu.writeByte(0xFF40, 0x11);
    ppu.writeByte(0xFF45, 99);
    ppu.writeByte(0xFF41, 0x20 | 0x08); // mode 2 + mode 0 sources
    mmu.io[0x0F] = 0;
    ppu.writeByte(0xFF40, 0x91);
    assert.equal(ppu.readByte(0xFF41) & 3, 0);
    assert.equal(mmu.io[0x0F] & 2, 0);
    let dots = 0;
    while (ppu.readByte(0xFF44) === 0) { ppu.step(4); dots += 4; }
    assert.equal(dots, 452);
    assert.equal(ppu.readByte(0xFF41) & 3, 0); // STAT shows mode 2 one dot later
    assert.equal(ppu.readByte(0xFF41) & 4, 0); // LY=LYC flag reads 0 while LY changes
    assert.equal(ppu.mode, 2);
    assert.equal(mmu.io[0x0F] & 2, 2); // real HBlank of line 0 / OAM of line 1 do interrupt
    ppu.step(1);
    assert.equal(ppu.readByte(0xFF41) & 3, 2);
});

test('mid-line SCX write splits the line', () => {
    const { ppu, mmu } = makePpu();
    setTile(mmu, 1, solid(0xF0, 0xF0)); // left half colour 3
    for (let i = 0; i < 32 * 32; i += 2) mmu.vram[0x1800 + i] = 1; // even map columns: tile 1
    toPixel(ppu, 10, 80);
    ppu.writeByte(0xFF43, 12);
    finishLine(ppu);
    assert.deepEqual(px(ppu, 0, 10), shade(3));  // old SCX=0: column 0
    assert.deepEqual(px(ppu, 79, 10), shade(0));
    // the tile for pixels 80-87 was fetched before the write: old SCX
    assert.deepEqual(px(ppu, 80, 10), shade(3));
    assert.deepEqual(px(ppu, 84, 10), shade(0));
    // later fetches use the new coarse scroll (column (88+12)>>3 = 12); the fine scroll
    // (SCX & 7) is only applied at the start of a line
    assert.deepEqual(px(ppu, 88, 10), shade(3));
    assert.deepEqual(px(ppu, 96, 10), shade(0));
    // next line uses SCX=12 throughout: pixel 0 = column 1 pixel 4
    stepUntil(ppu, () => ppu.ly === 11 && ppu.mode === 3);
    finishLine(ppu);
    assert.deepEqual(px(ppu, 0, 11), shade(0));
    assert.deepEqual(px(ppu, 4, 11), shade(3));
});

// CGB-D/E latch the tile row at the tile map read; CGB-C (like the DMG) reads SCY again for each
// bitplane (as of the dot before the data read), so a write between the two reads mixes rows.
test('mid-line SCY write: CGB revision C re-reads SCY per bitplane, D latches the row', () => {
    const shadesFor = (rev, x) => {
        const { ppu, mmu } = makePpu(true);
        mmu.cgbHardware = true;
        ppu.cgbRevision = rev;
        ppu.writeByte(0xFF68, 0x80);
        for (const c of [0x7FFF, 0x001F, 0x03E0, 0x0000]) { ppu.writeByte(0xFF69, c & 0xFF); ppu.writeByte(0xFF69, c >> 8); }
        const rows = Array.from({ length: 8 }, () => [0, 0]);
        rows[0] = [0xFF, 0x00]; // SCY 0 on line 8: colour 1
        rows[4] = [0x00, 0xFF]; // SCY 4: colour 2
        setTile(mmu, 1, rows);
        mmu.vram.fill(1, 0x1800, 0x1800 + 32 * 32);
        toPixel(ppu, 8, x);
        ppu.writeByte(0xFF42, 4);
        stepUntil(ppu, () => ppu.mode === 0 && !ppu.linePending); // CGB: mode 0 starts 2 dots early
        const col = { '255,255,255': 0, '255,0,0': 1, '0,255,0': 2, '0,0,0': 3 };
        return Array.from({ length: 160 }, (_, i) => col[px(ppu, i, 8).slice(0, 3).join()]);
    };
    let mixedC = 0, lateC = 0;
    for (let x = 40; x < 48; x++) {
        const d = shadesFor('D', x), c = shadesFor('C', x);
        assert.ok(d.every((v) => v === 1 || v === 2), 'D: whole tiles use one row');
        assert.deepEqual(d.slice(0, 40), c.slice(0, 40));
        assert.ok(c.slice(64).every((v) => v === 2));
        if (c.some((v) => v === 0 || v === 3)) mixedC++;
        if (c.some((v, i) => v === 2 && d[i] === 1)) lateC++;
    }
    assert.ok(mixedC > 0, 'C: a write between the bitplane reads mixes two rows');
    assert.ok(lateC > 0, 'C: a write after the map read still changes the row');
});

test('mid-line BGP write changes the palette from that pixel on', () => {
    const { ppu, mmu } = makePpu();
    setTile(mmu, 1, solid(0xFF, 0x00)); // colour 1 everywhere
    mmu.vram.fill(1, 0x1800, 0x1800 + 32 * 32);
    toPixel(ppu, 20, 50);
    ppu.writeByte(0xFF47, 0x0C); // colour 1 -> shade 3
    finishLine(ppu);
    assert.deepEqual(px(ppu, 49, 20), shade(1));
    assert.deepEqual(px(ppu, 50, 20), shade(3));
    assert.deepEqual(px(ppu, 159, 20), shade(3));
    assert.deepEqual(px(ppu, 0, 19), shade(1));
    // CGB palette RAM writes split too
    const c = makePpu(true);
    setTile(c.mmu, 1, solid(0xFF, 0x00));
    c.mmu.vram.fill(1, 0x1800, 0x1800 + 32 * 32);
    c.ppu.writeByte(0xFF68, 0x82); c.ppu.writeByte(0xFF69, 0x1F); c.ppu.writeByte(0xFF69, 0x00); // red
    toPixel(c.ppu, 5, 100);
    c.ppu.writeByte(0xFF68, 0x82); c.ppu.writeByte(0xFF69, 0xE0); c.ppu.writeByte(0xFF69, 0x03); // green
    finishLine(c.ppu);
    assert.deepEqual(px(c.ppu, 99, 5), [255, 0, 0, 255]);
    assert.deepEqual(px(c.ppu, 100, 5), [0, 255, 0, 255]);
});

test('mid-line LCDC: sprite enable and window enable toggles', () => {
    const { ppu, mmu } = makePpu();
    setTile(mmu, 9, solid(0xFF, 0xFF));
    setSprite(mmu, 0, 20, 30, 9, 0);
    setSprite(mmu, 1, 100, 30, 9, 0);
    ppu.writeByte(0xFF40, 0x93);
    toPixel(ppu, 30, 60);
    ppu.writeByte(0xFF40, 0x91); // OBJ off from x=60
    finishLine(ppu);
    assert.deepEqual(px(ppu, 20, 30), shade(3));
    assert.deepEqual(px(ppu, 100, 30), shade(0));

    // Window covering the whole line, switched off at x=80 -> BG resumes
    const w = makePpu();
    setTile(w.mmu, 2, solid(0xFF, 0xFF));
    w.mmu.vram.fill(2, 0x1C00, 0x2000); // window map 0x9C00 all colour 3, BG map blank
    w.ppu.writeByte(0xFF4A, 0);
    w.ppu.writeByte(0xFF4B, 7);
    w.ppu.writeByte(0xFF40, 0x91 | 0x20 | 0x40);
    frame(w.ppu); // WY=0 is latched at the start of the next frame
    toPixel(w.ppu, 3, 80);
    assert.equal(w.ppu.windowLine, 3);
    w.ppu.writeByte(0xFF40, 0x91 | 0x40);
    finishLine(w.ppu);
    // LCDC.5 = 0 is seen at the fetcher's next map read: the window tile already fetched
    // for pixels 80-87 is still shown
    assert.deepEqual(px(w.ppu, 87, 3), shade(3));
    assert.deepEqual(px(w.ppu, 88, 3), shade(0));
    assert.equal(w.ppu.windowLine, 4); // drawn on this line: counted once
    // Enabled again mid-line after WX was passed: not drawn on this line, counter unchanged
    toPixel(w.ppu, 4, 40);
    w.ppu.writeByte(0xFF40, 0x91 | 0x20 | 0x40);
    finishLine(w.ppu);
    assert.deepEqual(px(w.ppu, 100, 4), shade(0));
    assert.equal(w.ppu.windowLine, 4);
    stepUntil(w.ppu, () => w.ppu.ly === 5 && w.ppu.mode === 3);
    finishLine(w.ppu);
    assert.deepEqual(px(w.ppu, 100, 5), shade(3));
    assert.equal(w.ppu.windowLine, 5);
});

test('cyclesUntilNextEvent: exact amount triggers the transition, one less does not', () => {
    for (const cgb of [false, true]) {
        const { ppu, mmu } = makePpu(cgb);
        for (let i = 0; i < 10; i++) setSprite(mmu, i, i * 15 - 3, 40, 0, 0);
        ppu.writeByte(0xFF43, 5);
        ppu.writeByte(0xFF4A, 60); ppu.writeByte(0xFF4B, 50);
        ppu.writeByte(0xFF40, 0x93 | 0x20);
        ppu.writeByte(0xFF45, 77);
        ppu.writeByte(0xFF41, 0x78);
        // the timeline state (some events only change which line LYC is compared with, or
        // when the next step of a line is due)
        const snap = () => [ppu.mode, ppu.ly, ppu.stat, mmu.io[0x0F], ppu.frameComplete, mmu.hdma,
            ppu.lyCmp, ppu.m2a, ppu.m0a, ppu.inV, ppu.vline, ppu.vstep, ppu.hdmaDue, ppu.lcdOnLine].join();
        let total = 0, odd = 0;
        while (total < 70224 * 2 + 1000) {
            let n = ppu.cyclesUntilNextEvent();
            assert.ok(Number.isInteger(n) && n >= 1);
            if (n > 2 && (odd++ & 1)) { ppu.step(1); total++; n = ppu.cyclesUntilNextEvent(); } // split steps
            const before = snap();
            if (n > 1) { ppu.step(n - 1); assert.equal(snap(), before); }
            ppu.step(1);
            assert.notEqual(snap(), before);
            mmu.io[0x0F] = 0;
            ppu.frameComplete = false;
            total += n;
        }
        // LCD off: <= 456 and the blank-frame tick lands exactly
        ppu.writeByte(0xFF40, 0x13);
        let n, t = 0;
        while (!ppu.frameComplete) { n = ppu.cyclesUntilNextEvent(); assert.ok(n >= 1 && n <= 456); ppu.step(n); t += n; }
        assert.equal(t, 70224);
    }
});

test('every line is 456 dots; sprites, SCX and window lengthen mode 3 only', () => {
    const { ppu, mmu } = makePpu();
    for (let i = 0; i < 10; i++) setSprite(mmu, i, 8 + i * 9, 20, 0, 0);
    setSprite(mmu, 10, -8, 50, 0, 0); // OAM X = 0: flat 11-dot penalty
    ppu.writeByte(0xFF4A, 60); ppu.writeByte(0xFF4B, 87);
    ppu.writeByte(0xFF40, 0x93 | 0x20);
    assert.ok(ppu.ly === 0 && ppu.mode === 2 && ppu.cycles === 0);
    const m3 = new Array(154).fill(0);
    let dots = 0, lines = 0;
    while (dots < 70224) {
        const n = ppu.cyclesUntilNextEvent();
        const mode = ppu.mode, ly = ppu.ly;
        ppu.step(n);
        dots += n;
        if (mode === 3) m3[ly] = n;
        // every line begins on a 456 boundary: LY of lines 1-143 changes there (SameBoy state
        // 6), LY of lines 144-153 one dot earlier (VBlank lines start 3 dots early, LY 2 dots
        // in); line 153 shows LY = 0 from 3 dots in (DMG), line 0 starts on the boundary
        if (ppu.ly === ly + 1) { lines++; assert.equal(dots % 456, ppu.ly <= 143 ? 0 : 455, `line ${ppu.ly}`); }
        if (ly === 153 && ppu.ly === 0) assert.equal(dots % 456, 3, 'line 153: LY = 0');
        if (mode === 1 && ppu.mode === 2) { lines++; assert.equal(dots % 456, 0, 'line 0'); }
    }
    assert.equal(dots, 70224);
    assert.equal(lines, 154);
    assert.ok(ppu.ly === 0 && ppu.mode === 2 && ppu.cycles === 0);
    assert.equal(m3[10], 172);
    assert.ok(m3[20] > 172 + 60, `sprite line mode 3 = ${m3[20]}`);
    assert.ok(m3[20] <= 289);
    // OAM X = 0: 11-dot penalty (object lines no longer end 3 dots early: that FITTED
    // OBJ_END_EARLY was an offset of the old line start)
    assert.equal(m3[50], 172 + 11);
    assert.equal(m3[70], 172 + 6); // window line
    ppu.writeByte(0xFF43, 3);
    stepUntil(ppu, () => ppu.ly === 10 && ppu.mode === 0);
    assert.equal(ppu.mode3Len, 175);
});

test('LY=153 quirk: LY reads 153 for 4 dots (CGB-D: 8), then 0; LYC=0 matches on line 153', () => {
    // SameBoy display.c, line 153 (V = its start, 3 dots before the 456 boundary): LY = 153 at
    // V + 2. DMG / CGB-C: LY = 0 and LYC compares 153 at V + 6, no line compared from V + 8 (DMG:
    // flag clear), 0 from V + 12. CGB-D/E: 153 compared from V + 4, LY = 0 at V + 8, 0 from V + 12.
    // Samples k dots after LY becomes 153: [LY, LY=LYC flag] with LYC = 153 / 0.
    const seq = (cgb, lyc, n) => {
        const { ppu } = makePpu(cgb);
        if (cgb) ppu.mmu.cgbHardware = true;
        ppu.writeByte(0xFF45, lyc);
        stepUntil(ppu, () => ppu.ly === 153);
        const out = [];
        for (let k = 0; k < n; k++) { out.push([ppu.readByte(0xFF44), (ppu.readByte(0xFF41) >> 2) & 1]); ppu.step(1); }
        return out;
    };
    const rows = (spec) => spec.flatMap(([n, ly, f]) => Array.from({ length: n }, () => [ly, f]));
    assert.deepEqual(seq(false, 153, 12), rows([[2, 153, 0], [2, 153, 1], [2, 0, 1], [4, 0, 0], [2, 0, 0]]));
    assert.deepEqual(seq(false, 0, 12), rows([[4, 153, 0], [2, 0, 0], [4, 0, 0], [2, 0, 1]]));
    // (CGB: the first read, in the dot LY becomes 153, returns 152 & 153 - PPU.lyRead, AGE lcd-align-ly)
    assert.deepEqual(seq(true, 153, 12), rows([[1, 152, 0], [1, 153, 0], [4, 153, 1], [4, 0, 1], [2, 0, 0]]));
    // LYC = 0: the interrupt comes from line 153 (V + 12, requested a dot later: LYC_IRQ_LAG); line 0 gives no new edge
    const { ppu, mmu } = makePpu();
    ppu.writeByte(0xFF45, 0);
    ppu.writeByte(0xFF41, 0x40);
    stepUntil(ppu, () => ppu.ly === 153);
    mmu.io[0x0F] = 0;
    ppu.step(10);
    assert.equal(mmu.io[0x0F] & 2, 0);
    ppu.step(1);
    assert.equal(mmu.io[0x0F] & 2, 2);
    mmu.io[0x0F] = 0;
    stepUntil(ppu, () => ppu.mode === 2);
    assert.equal(ppu.ly, 0);
    assert.equal(ppu.readByte(0xFF41) & 3, 0); // DMG line 0: STAT mode 0 for the first dot
    ppu.step(4);
    assert.equal(ppu.readByte(0xFF41) & 3, 2);
    assert.equal(mmu.io[0x0F] & 2, 0);
    // CGB: mode 1 until line 0's mode 2
    const c = makePpu(true);
    c.mmu.cgbHardware = true;
    stepUntil(c.ppu, () => c.ppu.mode === 2 && c.ppu.ly === 0 && c.ppu.cycles === 0 && c.ppu.frameComplete);
    assert.equal(c.ppu.readByte(0xFF41) & 3, 1);
    c.ppu.step(1);
    assert.equal(c.ppu.readByte(0xFF41) & 3, 2);
});

test('LCD off: a blank frame is presented every 70224 cycles', () => {
    for (const cgb of [false, true]) {
        const { ppu, mmu } = makePpu(cgb);
        setTile(mmu, 1, solid(0xFF, 0xFF));
        mmu.vram.fill(1, 0x1800, 0x1C00);
        frame(ppu);
        assert.notDeepEqual(px(ppu, 5, 5), shade(0));
        ppu.writeByte(0xFF40, 0x11);
        ppu.frameComplete = false;
        run(ppu, 70220);
        assert.equal(ppu.frameComplete, false);
        run(ppu, 4);
        assert.equal(ppu.frameComplete, true);
        assert.deepEqual(px(ppu, 5, 5), cgb ? [255, 255, 255, 255] : shade(0));
        ppu.frameComplete = false;
        ppu.step(70224 * 2);
        assert.equal(ppu.frameComplete, true);
        assert.equal(ppu.ly, 0);
    }
});

test('save/load in the middle of a split line resumes exactly', () => {
    const { ppu, mmu } = makePpu(true);
    setTile(mmu, 1, solid(0xF0, 0x0F));
    mmu.vram.fill(1, 0x1800, 0x1C00);
    setTile(mmu, 9, solid(0xFF, 0xFF));
    setSprite(mmu, 0, 70, 40, 9, 0);
    setSprite(mmu, 1, 120, 40, 9, 0);
    ppu.writeByte(0xFF40, 0x93);
    toPixel(ppu, 40, 90);
    ppu.writeByte(0xFF43, 0x13); // split near x=90: the dot-accurate line model takes over
    ppu.step(5);
    const saved = JSON.parse(JSON.stringify(ppu.save()));
    assert.equal(saved.mode, 3);
    assert.ok(saved.lm && saved.lm.slow && saved.lm.lx > 0 && saved.lm.lx < 160);

    const other = makePpu(true);
    other.mmu.vram.set(mmu.vram);
    other.mmu.oam.set(mmu.oam);
    other.ppu.load(saved);
    assert.deepEqual(other.ppu.save(), ppu.save());
    ppu.writeByte(0xFF47, 0); other.ppu.writeByte(0xFF47, 0); // another catch-up point
    ppu.writeByte(0xFF43, 1); other.ppu.writeByte(0xFF43, 1);
    finishLine(ppu); finishLine(other.ppu);
    const line = (p) => Array.from(p.frameBuffer.data.subarray(40 * 640, 41 * 640));
    assert.deepEqual(line(other.ppu), line(ppu));
    assert.deepEqual(other.ppu.save(), ppu.save());
    run(ppu, 70224); run(other.ppu, 70224);
    assert.deepEqual(Array.from(other.ppu.frameBuffer.data), Array.from(ppu.frameBuffer.data));
});

// The fast path (whole line rendered at once, mode-3 length from computeMode3Len) must give
// exactly what the dot-by-dot line model gives when nothing changes during the line.
test('mode 3: fast path and dot-accurate line model agree (random lines)', () => {
    let seed = 12345;
    const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
    for (let iter = 0; iter < 400; iter++) {
        const cgb = rnd(2) === 1;
        const mmu = makeMmu(cgb);
        mmu.cgbHardware = cgb;
        for (let i = 0; i < mmu.vram.length; i++) mmu.vram[i] = rnd(256);
        const ppu = new PPU(mmu); ppu.reset();
        ppu.accuracy = 'fast';
        for (let i = 0; i < 40; i++) mmu.oam[i * 4] = 200;
        const nspr = rnd(12);
        for (let i = 0; i < nspr; i++) {
            mmu.oam[i * 4] = 36 - rnd(8); // covers LY 20
            mmu.oam[i * 4 + 1] = rnd(3) === 0 ? rnd(12) : rnd(175);
            mmu.oam[i * 4 + 2] = rnd(256); mmu.oam[i * 4 + 3] = rnd(256);
        }
        ppu.scx = rnd(256); ppu.scy = rnd(256);
        ppu.bgp = rnd(256); ppu.obp0 = rnd(256); ppu.obp1 = rnd(256); ppu.rebuildAllPalettes();
        ppu.wy = 0; ppu.wx = rnd(3) === 0 ? rnd(8) : rnd(175);
        ppu.lcdc = 0x80 | rnd(0x80);
        ppu.windowEnableLatch = true;
        ppu.ly = 20; ppu.windowLine = 5; ppu.mode = 2; ppu.cycles = 0;
        ppu.step(81);
        assert.equal(ppu.mode, 3);
        const formula = ppu.mode3Len;
        const line = () => Array.from(ppu.pix32.subarray(20 * 160, 21 * 160));
        const st = ppu.save();
        ppu.finishLine(); ppu.flushLine();
        const fast = line(), wl1 = ppu.windowLine;
        ppu.load(st); ppu.windowLine = 5; ppu.pix32.fill(0);
        ppu.beginSlow();
        const m = ppu.lm, snap = Object.assign({}, m);
        ppu.runLine(1e9, true);
        const len = Math.min(289, m.end - 1); // mode 0 from the last pixel's dot
        Object.assign(m, snap);
        ppu.finishLine(); ppu.flushLine();
        const ctx = `iter ${iter}`;
        assert.equal(len, formula, ctx);
        assert.deepEqual(line(), fast, ctx);
        assert.equal(ppu.windowLine, wl1, ctx);
    }
});

test('render: BG pattern and scroll', () => {
    const { ppu, mmu } = makePpu();
    setTile(mmu, 1, solid(0xAA, 0x00)); // colour 1 on even pixels
    mmu.vram[0x1800] = 1;
    frame(ppu);
    assert.deepEqual(px(ppu, 0, 0), shade(1));
    assert.deepEqual(px(ppu, 1, 0), shade(0));
    assert.deepEqual(px(ppu, 6, 7), shade(1));
    assert.deepEqual(px(ppu, 8, 0), shade(0)); // map entry 1 is tile 0 (blank)
    ppu.writeByte(0xFF43, 1);
    frame(ppu);
    assert.deepEqual(px(ppu, 0, 0), shade(0));
    assert.deepEqual(px(ppu, 1, 0), shade(1)); // tile pixels 2,4,6 -> x=1,3,5
});

test('render: BGP palette mapping and BG disabled', () => {
    const { ppu, mmu } = makePpu();
    setTile(mmu, 1, solid(0xFF, 0x00)); // colour 1 everywhere
    mmu.vram[0x1800] = 1;
    ppu.writeByte(0xFF47, 0x0C); // colour1 -> shade 3
    frame(ppu);
    assert.deepEqual(px(ppu, 0, 0), shade(3));
    ppu.writeByte(0xFF40, 0x90); // BG off
    frame(ppu);
    assert.deepEqual(px(ppu, 0, 0), shade(0));
});

test('render: window position, WX<7 and line counter', () => {
    const { ppu, mmu } = makePpu();
    setTile(mmu, 2, solid(0xFF, 0xFF)); // colour 3
    setTile(mmu, 3, solid(0xFF, 0x00)); // colour 1
    mmu.vram[0x1C00] = 2; // window map 0x9C00 (0,0)
    mmu.vram[0x1C20] = 3; // window map row 1 (tile y=1)
    ppu.writeByte(0xFF40, 0x91 | 0x20 | 0x40);
    ppu.writeByte(0xFF4A, 4);
    ppu.writeByte(0xFF4B, 7 + 16);
    frame(ppu);
    assert.deepEqual(px(ppu, 15, 4), shade(0));
    assert.deepEqual(px(ppu, 16, 4), shade(3));
    assert.deepEqual(px(ppu, 23, 4), shade(3));
    assert.deepEqual(px(ppu, 16, 3), shade(0)); // above WY
    assert.deepEqual(px(ppu, 16, 4 + 8), shade(1)); // window row counter: second tile row
    // WX < 7: window covers the whole line
    ppu.writeByte(0xFF4B, 3);
    frame(ppu);
    assert.deepEqual(px(ppu, 0, 4), shade(3));
    assert.deepEqual(px(ppu, 159, 4), shade(0)); // x=159 -> window col 163 -> tile 20 (blank)
    // Window disabled mid-frame keeps line counter from advancing on hidden lines
    ppu.writeByte(0xFF4B, 7);
    frame(ppu);
    run(ppu, 456 * 4 + 300); // lines 0..4 rendered; window started at line 4
    ppu.writeByte(0xFF40, 0x91 | 0x40);
    run(ppu, 456 * 4);
    ppu.writeByte(0xFF40, 0x91 | 0x20 | 0x40);
    assert.equal(ppu.windowLine, 1);
});

test('render: window with DMG LCDC bit0 clear is blank', () => {
    const { ppu, mmu } = makePpu();
    setTile(mmu, 2, solid(0xFF, 0xFF));
    mmu.vram.fill(2, 0x1800, 0x1C00);
    mmu.vram.fill(2, 0x1C00, 0x2000);
    ppu.writeByte(0xFF40, 0x90 | 0x20);
    frame(ppu);
    assert.deepEqual(px(ppu, 10, 10), shade(0));
});

test('render: sprite flips', () => {
    const { ppu, mmu } = makePpu();
    const rows = Array.from({ length: 8 }, () => [0x00, 0x00]);
    rows[0] = [0x80, 0x00]; // only top-left pixel, colour 1
    setTile(mmu, 5, rows);
    setSprite(mmu, 0, 20, 30, 5, 0x00);
    setSprite(mmu, 1, 40, 30, 5, 0x20); // X flip
    setSprite(mmu, 2, 60, 30, 5, 0x40); // Y flip
    setSprite(mmu, 3, 80, 30, 5, 0x60); // both
    ppu.writeByte(0xFF48, 0xE4); // OBP0: identity (post-boot OBP0 reads FF on DMG)
    ppu.writeByte(0xFF40, 0x93);
    frame(ppu);
    const on = shade(1), off = shade(0);
    assert.deepEqual(px(ppu, 20, 30), on);
    assert.deepEqual(px(ppu, 27, 30), off);
    assert.deepEqual(px(ppu, 47, 30), on);
    assert.deepEqual(px(ppu, 40, 30), off);
    assert.deepEqual(px(ppu, 60, 37), on);
    assert.deepEqual(px(ppu, 60, 30), off);
    assert.deepEqual(px(ppu, 87, 37), on);
});

test('render: 8x16 sprites use consecutive tiles', () => {
    const { ppu, mmu } = makePpu();
    setTile(mmu, 6, solid(0x00, 0x00));
    setTile(mmu, 7, solid(0xFF, 0x00));
    setSprite(mmu, 0, 20, 30, 7, 0); // tile index low bit ignored
    ppu.writeByte(0xFF48, 0xE4); // OBP0: identity
    ppu.writeByte(0xFF40, 0x93 | 0x04);
    frame(ppu);
    assert.deepEqual(px(ppu, 22, 31), shade(0));
    assert.deepEqual(px(ppu, 22, 40), shade(1));
});

test('render: sprite behind BG, and winner resolved before BG priority (DMG)', () => {
    const { ppu, mmu } = makePpu();
    setTile(mmu, 1, solid(0xFF, 0x00)); // BG colour 1 where used
    setTile(mmu, 9, solid(0xFF, 0xFF)); // sprite colour 3
    mmu.vram[0x1800] = 1; // BG tile (0,0) opaque; tile (1,0) blank
    ppu.writeByte(0xFF48, 0xE4); // OBP0: 3 -> shade 3
    ppu.writeByte(0xFF49, 0x00); // OBP1: everything shade 0
    // A (OAM0): high priority, behind BG, OBP0.  B (OAM1): same X, in front, OBP1.
    setSprite(mmu, 0, 4, 2, 9, 0x80);
    setSprite(mmu, 1, 4, 2, 9, 0x10);
    // Over BG colour 1 area (x 4..7) A is hidden and B must NOT show through.
    // Over BG colour 0 area (x 8..11) A is visible.
    ppu.writeByte(0xFF40, 0x93);
    frame(ppu);
    assert.deepEqual(px(ppu, 5, 2), shade(1));
    assert.deepEqual(px(ppu, 9, 2), shade(3));
});

test('render: DMG sprite priority by X then OAM index', () => {
    const { ppu, mmu } = makePpu();
    setTile(mmu, 9, solid(0xFF, 0xFF));
    ppu.writeByte(0xFF48, 0xE4);
    ppu.writeByte(0xFF49, 0x00);
    setSprite(mmu, 0, 14, 20, 9, 0x00); // OBP0, x=14
    setSprite(mmu, 1, 10, 20, 9, 0x10); // OBP1, x=10 (smaller X wins)
    setSprite(mmu, 2, 40, 20, 9, 0x00); // equal X, lower index wins
    setSprite(mmu, 3, 40, 20, 9, 0x10);
    ppu.writeByte(0xFF40, 0x93);
    frame(ppu);
    assert.deepEqual(px(ppu, 10, 20), shade(0)); // sprite 1 only
    assert.deepEqual(px(ppu, 15, 20), shade(0)); // overlap: sprite 1 wins (OBP1 -> shade 0)
    assert.deepEqual(px(ppu, 19, 20), shade(3)); // sprite 0 only
    assert.deepEqual(px(ppu, 42, 20), shade(3)); // sprite 2 wins
});

test('render: 10 sprites per line limit', () => {
    const { ppu, mmu } = makePpu();
    setTile(mmu, 9, solid(0xFF, 0xFF));
    for (let i = 0; i < 11; i++) setSprite(mmu, i, 8 + i * 12, 50, 9, 0);
    ppu.writeByte(0xFF40, 0x93);
    frame(ppu);
    assert.deepEqual(px(ppu, 8 + 9 * 12, 50), shade(3));
    assert.deepEqual(px(ppu, 8 + 10 * 12, 50), shade(0));
});

test('render: CGB palette, bank and flip attributes', () => {
    const { ppu, mmu } = makePpu(true);
    // BG palette 2, colour 1 = pure red; colour 2 = pure blue
    ppu.writeByte(0xFF68, 0x80 | (2 * 8 + 2));
    ppu.writeByte(0xFF69, 0x1F); ppu.writeByte(0xFF69, 0x00); // 0x001F
    ppu.writeByte(0xFF69, 0x00); ppu.writeByte(0xFF69, 0x7C); // 0x7C00
    assert.equal(ppu.readByte(0xFF68), 0x80 | (2 * 8 + 6));
    setTile(mmu, 1, solid(0x80, 0x00), 1); // bank 1: colour 1 at leftmost pixel
    setTile(mmu, 1, solid(0x01, 0x00), 0);
    mmu.vram[0x1800] = 1;
    mmu.vram[0x2000 + 0x1800] = 0x02 | 0x08; // pal 2, bank 1
    mmu.vram[0x1801] = 1;
    mmu.vram[0x2000 + 0x1801] = 0x02 | 0x08 | 0x20; // + xflip
    mmu.vram[0x1802] = 1;
    mmu.vram[0x2000 + 0x1802] = 0x02; // bank 0: colour 1 at rightmost pixel
    ppu.writeByte(0xFF40, 0x91);
    frame(ppu);
    assert.deepEqual(px(ppu, 0, 0), [255, 0, 0, 255]);
    assert.deepEqual(px(ppu, 1, 0), px(ppu, 2, 0)); // transparent pixels share the palette colour 0
    assert.deepEqual(px(ppu, 15, 0), [255, 0, 0, 255]); // xflip, bank 1
    assert.deepEqual(px(ppu, 23, 0), [255, 0, 0, 255]); // bank 0 tile
    // Palette write after render changes colour immediately
    ppu.writeByte(0xFF68, 2 * 8 + 2);
    ppu.writeByte(0xFF69, 0xE0); ppu.writeByte(0xFF68, 2 * 8 + 3); ppu.writeByte(0xFF69, 0x03); // 0x03E0 green
    frame(ppu);
    assert.deepEqual(px(ppu, 0, 0), [0, 255, 0, 255]);
});

test('render: CGB sprite uses OBJ palette; LCDC bit0 clear gives sprites priority', () => {
    const { ppu, mmu } = makePpu(true);
    setTile(mmu, 1, solid(0xFF, 0x00));
    setTile(mmu, 9, solid(0xFF, 0x00));
    mmu.vram[0x1800] = 1; // BG colour 1
    mmu.vram[0x2000 + 0x1800] = 0x80; // BG attr priority
    ppu.writeByte(0xFF6A, 0x80 | (3 * 8 + 2));
    ppu.writeByte(0xFF6B, 0x1F); ppu.writeByte(0xFF6B, 0x00); // pal 3 colour 1 red
    setSprite(mmu, 0, 0, 0, 9, 0x03);
    ppu.writeByte(0xFF40, 0x93);
    frame(ppu);
    assert.notDeepEqual(px(ppu, 0, 0), [255, 0, 0, 255]); // BG priority hides sprite
    ppu.writeByte(0xFF40, 0x92);
    frame(ppu);
    assert.deepEqual(px(ppu, 0, 0), [255, 0, 0, 255]);
});

test('render: CGB sprite priority follows OAM index, OPRI bit 0 switches to X', () => {
    const { ppu, mmu } = makePpu(true);
    setTile(mmu, 9, solid(0xFF, 0x00));
    ppu.writeByte(0xFF6A, 0x80);
    // pal0 colour1 = red, pal1 colour1 = green
    ppu.writeByte(0xFF6A, 0x82); ppu.writeByte(0xFF6B, 0x1F); ppu.writeByte(0xFF6B, 0x00);
    ppu.writeByte(0xFF6A, 0x8A); ppu.writeByte(0xFF6B, 0xE0); ppu.writeByte(0xFF6B, 0x03);
    setSprite(mmu, 0, 20, 10, 9, 0x00); // red, higher X, lower index
    setSprite(mmu, 1, 16, 10, 9, 0x01); // green, lower X
    ppu.writeByte(0xFF40, 0x93);
    frame(ppu);
    assert.deepEqual(px(ppu, 22, 10), [255, 0, 0, 255]);
    mmu.opri = 1;
    frame(ppu);
    assert.deepEqual(px(ppu, 22, 10), [0, 255, 0, 255]);
});

test('works without document/ImageData and exposes RGBA 160x144 buffer', () => {
    const { ppu } = makePpu();
    assert.equal(ppu.frameBuffer.data.length, 160 * 144 * 4);
    assert.doesNotThrow(() => ppu.renderFrame());
});

test('save/load round trip, including old savestates', () => {
    const { ppu, mmu } = makePpu(true);
    setTile(mmu, 1, solid(0xFF, 0x00));
    mmu.vram[0x1800] = 1;
    ppu.writeByte(0xFF68, 0x80 | 10);
    ppu.writeByte(0xFF69, 0x1F); ppu.writeByte(0xFF69, 0x00);
    ppu.writeByte(0xFF47, 0x1B);
    ppu.writeByte(0xFF4A, 12);
    ppu.writeByte(0xFF4B, 30);
    ppu.writeByte(0xFF40, 0x91 | 0x20);
    run(ppu, 456 * 40 + 100);
    const saved = JSON.parse(JSON.stringify(ppu.save()));
    assert.equal(Object.keys(saved).length, new Set(Object.keys(saved)).size);

    const other = makePpu(true);
    other.mmu.vram.set(mmu.vram);
    other.ppu.load(saved);
    assert.deepEqual(other.ppu.save(), ppu.save());
    run(ppu, 70224); run(other.ppu, 70224);
    assert.deepEqual(Array.from(other.ppu.frameBuffer.data), Array.from(ppu.frameBuffer.data));

    // old-style state (no new fields) loads and rebuilds palette caches
    const old = { ...saved };
    for (const k of ['statLine', 'sgbFreezeFrames', 'sgbColorEnabled', 'sgbPal', 'sgbPalettes', 'sgbPalettesLoaded', 'windowLine', 'windowEnableLatch']) delete old[k];
    const third = makePpu(true);
    third.mmu.vram.set(mmu.vram);
    assert.doesNotThrow(() => third.ppu.load(old));
    assert.equal(third.ppu.cgbRevision, 'D'); // no cgbRevision in old states
    third.ppu.load({ ...saved, cgbRevision: 'C' });
    assert.equal(third.ppu.cgbRevision, 'C');
    assert.equal(third.ppu.save().cgbRevision, 'C');
    third.ppu.load(old);
    assert.equal(third.ppu.cgbRevision, 'D');
    frame(third.ppu);
    frame(third.ppu);
    assert.deepEqual(px(third.ppu, 0, 0), px(ppu, 0, 0));
    third.ppu.load(undefined);
});

// --- SGB ----------------------------------------------------------------

function sendPacket(sgb, bytes) {
    sgb.handleJoypadWrite(0x00);
    sgb.handleJoypadWrite(0x30);
    for (let i = 0; i < 128; i++) {
        const bit = (bytes[i >> 3] >> (i & 7)) & 1;
        sgb.handleJoypadWrite(bit ? 0x10 : 0x20);
        sgb.handleJoypadWrite(0x30);
    }
    sgb.handleJoypadWrite(0x20); // stop bit
    sgb.handleJoypadWrite(0x30);
}
function makeSgb(supported) {
    const { ppu, mmu } = makePpu();
    if (supported) { mmu.rom[0x146] = 0x03; mmu.rom[0x14B] = 0x33; }
    const sgb = new SGB(ppu);
    sgb.reset();
    return { ppu, sgb };
}

test('SGB: MASK_EN packet is received when ROM supports SGB', () => {
    const { ppu, sgb } = makeSgb(true);
    const p = new Uint8Array(16); p[0] = (0x17 << 3) | 1; p[1] = 2;
    sendPacket(sgb, p);
    assert.equal(sgb.active, true);
    assert.equal(ppu.sgbMask, 2);
    const q = new Uint8Array(16); q[0] = (0x17 << 3) | 1; q[1] = 0;
    sendPacket(sgb, q);
    assert.equal(ppu.sgbMask, 0);
});

test('SGB: ignored for non-SGB ROMs; OBJ_TRN and unknown commands do not throw', () => {
    let { ppu, sgb } = makeSgb(false);
    const p = new Uint8Array(16); p[0] = (0x17 << 3) | 1; p[1] = 1;
    sendPacket(sgb, p);
    assert.equal(sgb.active, false);
    assert.equal(ppu.sgbMask, 0);
    ({ ppu, sgb } = makeSgb(true));
    const o = new Uint8Array(16); o[0] = (0x18 << 3) | 1; o[1] = 1;
    assert.doesNotThrow(() => sendPacket(sgb, o));
    const u = new Uint8Array(16); u[0] = (0x1E << 3) | 1;
    assert.doesNotThrow(() => sendPacket(sgb, u));
});

test('SGB: multi-packet command and PAL01 colourises DMG output', () => {
    const { ppu, sgb } = makeSgb(true);
    const p = new Uint8Array(16);
    p[0] = (0x00 << 3) | 1;
    const w = (i, v) => { p[i] = v & 0xFF; p[i + 1] = v >> 8; };
    w(1, 0x7FFF); w(3, 0x001F); w(5, 0x03E0); w(7, 0x7C00);
    sendPacket(sgb, p);
    setTile(ppu.mmu, 1, solid(0xFF, 0x00));
    ppu.mmu.vram[0x1800] = 1;
    frame(ppu);
    assert.deepEqual(px(ppu, 0, 0), [255, 0, 0, 255]);
    // two-packet command is only dispatched after both packets
    const a = new Uint8Array(16); a[0] = (0x17 << 3) | 2; a[1] = 2;
    sendPacket(sgb, a);
    assert.equal(ppu.sgbMask, 0);
    sendPacket(sgb, new Uint8Array(16));
    assert.equal(ppu.sgbMask, 2);
});

test('SGB: FREEZE is released after a timeout', () => {
    const { ppu } = makeSgb(true);
    ppu.setSgbMask(1);
    for (let i = 0; i < 400; i++) frame(ppu);
    assert.equal(ppu.sgbMask, 0);
});

test('mode 3: only the first object at OAM X = 0 pays the 11-dot penalty, others 6', () => {
    const { ppu, mmu } = makePpu();
    for (let i = 0; i < 3; i++) setSprite(mmu, i, -8, 20, 0, 0);
    ppu.writeByte(0xFF40, 0x93);
    stepUntil(ppu, () => ppu.ly === 20 && ppu.mode === 0);
    assert.equal(ppu.mode3Len, 172 + 11 + 6 + 6);
});

test('LCD off keeps the LY=LYC flag and STAT line; LCD on compares again', () => {
    const { ppu, mmu } = makePpu();
    ppu.writeByte(0xFF41, 0x40);           // LYC interrupt
    ppu.writeByte(0xFF45, 5);
    stepUntil(ppu, () => ppu.ly === 5);
    ppu.step(1);                           // LY=LYC compares the new line a dot after LY changes
    assert.equal(ppu.readByte(0xFF41) & 4, 4);
    ppu.writeByte(0xFF40, 0x13);           // off: flag frozen, mode 0
    assert.equal(ppu.readByte(0xFF41) & 7, 4);
    ppu.writeByte(0xFF45, 0);              // no compare while off
    assert.equal(ppu.readByte(0xFF41) & 7, 4);
    mmu.io[0x0F] = 0;
    ppu.writeByte(0xFF40, 0x93);           // on: LY 0 == LYC 0, line already high: no IRQ
    assert.equal(ppu.readByte(0xFF41) & 4, 4);
    assert.equal(mmu.io[0x0F] & 2, 0);
    // flag clear before turning off -> set on turn-on: rising edge
    ppu.writeByte(0xFF45, 7);
    ppu.writeByte(0xFF40, 0x13);
    assert.equal(ppu.readByte(0xFF41) & 4, 0);
    ppu.writeByte(0xFF45, 0);
    ppu.writeByte(0xFF40, 0x93);
    assert.equal(mmu.io[0x0F] & 2, 2);
});

test('DMG OAM bug: corrupts the row being scanned in mode 2 only, never on CGB', () => {
    const fill = (mmu) => { for (let i = 0; i < 160; i++) mmu.oam[i] = (i * 7 + 3) & 0xFF; };
    const { ppu, mmu } = makePpu();
    ppu.writeByte(0xFF40, 0x93);
    stepUntil(ppu, () => ppu.ly === 2 && ppu.mode === 2);
    fill(mmu);
    const ref = mmu.oam.slice();
    ppu.step(12);                          // row 3: rows advance every 4 dots from L + 3 (SCAN_DMG)
    ppu.oamBug(0);                         // write corruption
    const a = ref[24] | (ref[25] << 8), b = ref[16] | (ref[17] << 8), c = ref[20] | (ref[21] << 8);
    const w = ((a ^ c) & (b ^ c)) ^ c;
    assert.deepEqual([mmu.oam[24], mmu.oam[25]], [w & 0xFF, w >> 8]);
    assert.deepEqual(Array.from(mmu.oam.slice(26, 32)), Array.from(ref.slice(18, 24)));
    assert.deepEqual(Array.from(mmu.oam.slice(0, 24)), Array.from(ref.slice(0, 24)));
    assert.deepEqual(Array.from(mmu.oam.slice(32)), Array.from(ref.slice(32)));
    // outside mode 2: nothing
    fill(mmu);
    stepUntil(ppu, () => ppu.mode === 3);
    ppu.oamBug(1);
    assert.deepEqual(Array.from(mmu.oam), Array.from(ref));
    // CGB: nothing
    const cgb = makePpu(true);
    cgb.ppu.writeByte(0xFF40, 0x93);
    stepUntil(cgb.ppu, () => cgb.ppu.ly === 2 && cgb.ppu.mode === 2);
    fill(cgb.mmu);
    cgb.ppu.step(8);
    cgb.ppu.oamBug(0);
    assert.deepEqual(Array.from(cgb.mmu.oam), Array.from(ref));
});

// ---- accurate mode (one dot-stepped state machine for every line) -------------------------

// Random VRAM / OAM / registers for one machine (deterministic from `seed`).
function randomScene(seed, cgb) {
    const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
    const { ppu, mmu } = makePpu(cgb);
    ppu.accuracy = 'accurate';
    mmu.cgbHardware = cgb;
    for (let i = 0; i < mmu.vram.length; i++) mmu.vram[i] = rnd(256);
    for (let i = 0; i < 40; i++) {
        mmu.oam[i * 4] = rnd(170); mmu.oam[i * 4 + 1] = rnd(3) === 0 ? rnd(12) : rnd(175);
        mmu.oam[i * 4 + 2] = rnd(256); mmu.oam[i * 4 + 3] = rnd(256);
    }
    if (cgb) for (let i = 0; i < 64; i++) { ppu.writeByte(0xFF68, i); ppu.writeByte(0xFF69, rnd(256)); ppu.writeByte(0xFF6A, i); ppu.writeByte(0xFF6B, rnd(256)); }
    ppu.writeByte(0xFF43, rnd(256)); ppu.writeByte(0xFF42, rnd(256));
    ppu.writeByte(0xFF47, rnd(256)); ppu.writeByte(0xFF48, rnd(256)); ppu.writeByte(0xFF49, rnd(256));
    ppu.writeByte(0xFF4A, rnd(100)); ppu.writeByte(0xFF4B, rnd(3) === 0 ? rnd(8) : rnd(170));
    ppu.writeByte(0xFF40, 0x80 | rnd(0x80));
    ppu.writeByte(0xFF41, 0x78);
    return { ppu, mmu, rnd };
}
const snapPpu = (ppu, mmu) => [ppu.mode, ppu.ly, ppu.readByte(0xFF41), ppu.readByte(0xFF44), mmu.io[0x0F], mmu.hdma].join();

// Lazy evaluation must be invisible: stepping one dot at a time and stepping in random chunks
// (with register writes landing on the same dots) give the same frames, STAT/LY/IF and state.
test('accurate: any split of the dots into step() calls gives the same result as dot by dot', () => {
    const regs = [0xFF40, 0xFF42, 0xFF43, 0xFF47, 0xFF48, 0xFF4A, 0xFF4B, 0xFF69, 0xFF6B];
    for (let iter = 0; iter < 12; iter++) {
        const cgb = (iter & 1) === 1;
        const a = randomScene(1000 + iter, cgb), b = randomScene(1000 + iter, cgb);
        // writes at random dots, mostly in mode 3 of some lines (LCD stays on)
        const writes = [];
        let t = 0;
        for (let k = 0; k < 400; k++) {
            t += 1 + a.rnd(500);
            const r = regs[a.rnd(regs.length)];
            let v = a.rnd(256);
            if (r === 0xFF40) v |= 0x80;
            writes.push([t, r, v]);
        }
        const total = 70224 * 2;
        // state seen at every write instant (where the CPU would read STAT/LY too)
        const drive = ({ ppu: p, mmu: mm }, dotByDot) => {
            let tt = 0, chunk = 7;
            const log = [];
            for (const [wt, r, v] of writes) {
                if (wt > total) break;
                while (tt < wt) {
                    const n = dotByDot ? 1 : Math.min(wt - tt, chunk = (chunk * 13 + 5) % 97 + 1);
                    p.step(n); tt += n;
                }
                log.push(snapPpu(p, mm));
                p.writeByte(r, v);
            }
            while (tt < total) { const n = dotByDot ? 1 : Math.min(total - tt, 61); p.step(n); tt += n; }
            log.push(snapPpu(p, mm));
            return log;
        };
        const la = drive(a, true), lb = drive(b, false);
        assert.deepEqual(lb, la, `iter ${iter}: STAT/LY/IF at the writes`);
        assert.deepEqual(Array.from(b.ppu.pix32), Array.from(a.ppu.pix32), `iter ${iter}: frame`);
        assert.deepEqual(b.ppu.save(), a.ppu.save(), `iter ${iter}: state`);
    }
});

// Without mid-line writes the accurate state machine and the fast renderer must agree on every
// line: same pictures and the same mode 3 length (here emergent from the fetcher/FIFO, there
// the Pan Docs formula), hence the same STAT/LY/IF sequence.
test('accurate and fast renderers agree on whole frames without mid-line writes', () => {
    for (let iter = 0; iter < 40; iter++) {
        const cgb = (iter & 1) === 1;
        const a = randomScene(77 + iter * 31, cgb), f = randomScene(77 + iter * 31, cgb);
        f.ppu.accuracy = 'fast';
        const la = [], lf = [];
        for (let frames = 0; frames < 2;) {
            const n = a.ppu.cyclesUntilNextEvent();
            assert.equal(f.ppu.cyclesUntilNextEvent(), n, `iter ${iter} ly ${a.ppu.ly} mode ${a.ppu.mode}`);
            a.ppu.step(n); f.ppu.step(n);
            la.push(snapPpu(a.ppu, a.mmu)); lf.push(snapPpu(f.ppu, f.mmu));
            if (a.ppu.frameComplete) { a.ppu.frameComplete = f.ppu.frameComplete = false; frames++; }
        }
        assert.deepEqual(la, lf, `iter ${iter}: STAT/LY/IF sequence`);
        assert.deepEqual(Array.from(a.ppu.pix32), Array.from(f.ppu.pix32), `iter ${iter}: frame`);
    }
});

test('accurate: mode 3 length comes from the line model (objects, window, SCX)', () => {
    assert.equal(new PPU(makeMmu()).accuracy, 'accurate'); // the default
    const { ppu, mmu } = makePpu();
    ppu.accuracy = 'accurate';
    for (let i = 0; i < 10; i++) setSprite(mmu, i, 8 + i * 9, 20, 0, 0);
    setSprite(mmu, 10, -8, 50, 0, 0);
    ppu.writeByte(0xFF4A, 60); ppu.writeByte(0xFF4B, 87);
    ppu.writeByte(0xFF40, 0x93 | 0x20);
    const m3 = {};
    for (let dots = 0; dots < 70224;) {
        const n = ppu.cyclesUntilNextEvent(), mode = ppu.mode, ly = ppu.ly;
        ppu.step(n); dots += n;
        if (mode === 3) { m3[ly] = n; assert.equal(ppu.mode3Len, n); }
    }
    assert.equal(m3[10], 172);
    assert.equal(m3[50], 172 + 11);
    assert.equal(m3[70], 172 + 6);
    assert.ok(m3[20] > 232 && m3[20] <= 289);
    // switching objects off in mode 3 ends that line's mode 3 earlier (no formula involved)
    stepUntil(ppu, () => ppu.ly === 20 && ppu.mode === 3);
    ppu.step(20);
    ppu.writeByte(0xFF40, 0x91 | 0x20);
    let n = 20;
    while (ppu.mode === 3) { ppu.step(1); n++; }
    assert.ok(n < m3[20], `mode 3 ${n} < ${m3[20]}`);
});

test('accurate: OAM scan runs during mode 2 (entries read before an OAM change keep old data)', () => {
    const { ppu, mmu } = makePpu();
    ppu.accuracy = 'accurate';
    setTile(mmu, 9, solid(0xFF, 0xFF));
    ppu.writeByte(0xFF40, 0x93);
    stepUntil(ppu, () => ppu.ly === 30 && ppu.mode === 2);
    ppu.step(40);                        // entries 0..19 scanned
    setSprite(mmu, 2, 16, 30, 9, 0);     // too late for entry 2
    setSprite(mmu, 30, 40, 30, 9, 0);    // entry 30 is still ahead
    finishLine(ppu);
    assert.deepEqual(px(ppu, 16, 30), shade(0));
    assert.deepEqual(px(ppu, 40, 30), shade(3));
    // next line: both
    setSprite(mmu, 2, 16, 31, 9, 0); setSprite(mmu, 30, 40, 31, 9, 0);
    stepUntil(ppu, () => ppu.ly === 31 && ppu.mode === 3);
    finishLine(ppu);
    assert.deepEqual(px(ppu, 16, 31), shade(3));
    assert.deepEqual(px(ppu, 40, 31), shade(3));
});

// Whole machine running a test ROM: a state saved in the middle of mode 3 (line model, OAM scan
// result and the pixels drawn so far) restores into a fresh machine, which then produces the
// same frames as the original. Mealybug ROMs write PPU registers during mode 3 on every line.
test('accurate: full-machine savestate taken in mid-mode 3 restores into a fresh machine, frames identical', (t) => {
    const root = fileURLToPath(new URL('..', import.meta.url));
    const roms = [
        ['tests/roms/mealybug-tearoom-tests/ppu/m3_bgp_change_sprites.gb', 'dmg'],
        ['tests/roms/mealybug-tearoom-tests/ppu/m3_lcdc_obj_en_change.gb', 'cgb'],
        ['tests/roms/mealybug-tearoom-tests/ppu/m3_window_timing.gb', 'dmg'],
        ['tests/roms/cgb-acid2/cgb-acid2.gbc', 'auto'],
        ['tests/roms/dmg-acid2/dmg-acid2.gb', 'auto'],
    ].filter(([p]) => existsSync(root + p));
    if (!roms.length) { t.skip('tests/roms not found'); return; }
    const machine = (file, model) => {
        const mmu = new MMU(), cpu = new CPU(mmu), ppu = new PPU(mmu), apu = new APU();
        const sgb = new SGB(ppu), io = new IO(cpu, mmu, sgb);
        mmu.verbose = false;
        mmu.attachPPU(ppu); mmu.attachIO(io); mmu.attachAPU(apu);
        cpu.attachBus({ ppu, apu, io });
        const log = console.log; console.log = () => {};
        try { mmu.loadRom(new Uint8Array(readFileSync(root + file))); } finally { console.log = log; }
        if (model === 'cgb') mmu.cgbHardware = true;
        if (model === 'dmg') mmu.cgbMode = mmu.cgbHardware = false;
        cpu.reset(mmu.cgbHardware, mmu.cgbMode); ppu.reset(); apu.reset(); io.reset();
        ppu.accuracy = 'accurate';
        return { mmu, cpu, ppu, apu, io };
    };
    const frames = (m, n) => {
        const out = [];
        for (let guard = 0; out.length < n && guard < 5e6; guard++) {
            m.cpu.step();
            if (m.ppu.frameComplete) { m.ppu.frameComplete = false; out.push(Array.from(m.ppu.pix32)); }
        }
        return out;
    };
    for (const [file, model] of roms) {
        const a = machine(file, model);
        frames(a, 4);
        let guard = 0;
        while (!(a.ppu.ly === 77 && a.ppu.mode === 3 && a.ppu.cycles >= 60) && guard++ < 5e6) a.cpu.step();
        a.ppu.frameComplete = false; // (set by the VBlank just passed)
        const parts = ['cpu', 'mmu', 'ppu', 'apu', 'io'];
        if (a.cpu.flushApu) a.cpu.flushApu();
        const state = JSON.parse(JSON.stringify(Object.fromEntries(parts.map((k) => [k, a[k].save()]))));
        assert.equal(state.ppu.mode, 3, file);
        assert.ok(state.ppu.lm && state.ppu.lm.slow && state.ppu.lm.dot >= 60, file);
        const b = machine(file, model);
        for (const k of parts) b[k].load(state[k]);
        const fa = frames(a, 3), fb = frames(b, 3);
        // first frame: the lines from the saved one on (earlier lines are not part of a state)
        assert.deepEqual(fb[0].slice(77 * 160), fa[0].slice(77 * 160), `${file}: rest of the frame`);
        assert.deepEqual(fb[1], fa[1], `${file}: next frame`);
        assert.deepEqual(fb[2], fa[2], `${file}: frame after`);
        assert.deepEqual(b.ppu.save(), a.ppu.save(), `${file}: PPU state`);
    }
});

test('accurate: savestate in mid-mode 3 (no writes on the line) resumes exactly', () => {
    for (const cgb of [false, true]) {
        const a = randomScene(4242, cgb), b = randomScene(9, cgb);
        stepUntil(a.ppu, () => a.ppu.ly === 70 && a.ppu.mode === 3);
        a.ppu.step(97);
        const s = JSON.parse(JSON.stringify(a.ppu.save()));
        assert.ok(s.lm && s.lm.slow && s.lm.lx > 0 && s.lm.lx < 160);
        assert.equal(s.mode, 3);
        b.mmu.vram.set(a.mmu.vram); b.mmu.oam.set(a.mmu.oam); b.mmu.io.set(a.mmu.io); b.mmu.hdma = a.mmu.hdma;
        b.ppu.load(s);
        assert.deepEqual(b.ppu.save(), a.ppu.save());
        for (let k = 0; k < 3000; k++) { const n = 1 + (k % 9); a.ppu.step(n); b.ppu.step(n); assert.equal(snapPpu(b.ppu, b.mmu), snapPpu(a.ppu, a.mmu)); }
        run(a.ppu, 70224); run(b.ppu, 70224);
        assert.deepEqual(Array.from(b.ppu.pix32), Array.from(a.ppu.pix32));
        assert.deepEqual(b.ppu.save(), a.ppu.save());
    }
});
