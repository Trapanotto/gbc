// Screenshot comparison for the screenshot-based test ROM suites (dmg-acid2, cgb-acid2, Mealybug
// Tearoom, rtc3test), following the colour convention documented by those suites and by
// c-sp/game-boy-test-roms:
//   - DMG shades: #FFFFFF #AAAAAA #555555 #000000 (the runner renders DMG frames with these greys)
//   - CGB: each 5-bit channel c becomes (c << 3) | (c >> 2)
//   - CGB compatibility mode (DMG cart on CGB): the boot ROM palettes BG #FFFFFF #7BFF31 #0063C6 #000000,
//     OBJ #FFFFFF #FF8484 #943939 #000000.
// The emulator renders CGB colours as floor(c * 255 / 31) and compatibility mode with its DMG shade
// table (no boot ROM palette), so both sides are normalised here instead of changing js/:
//   - CGB-mode frames are mapped back to 5-bit channels and re-expanded with the suite formula;
//   - for compatibility-mode / DMG frames the reference's compat colours are folded to the grey shade of
//     the same index (BG/OBJ palettes become indistinguishable, the shade index is still compared).
import { readFileSync } from 'node:fs';
import { decodePng } from './png.mjs';

// floor(c*255/31) -> (c<<3)|(c>>2)
const CGB_LUT = new Int16Array(256).fill(-1);
for (let c = 0; c < 32; c++) CGB_LUT[(c * 255 / 31) | 0] = (c << 3) | (c >> 2);

const COMPAT_TO_GREY = new Map([
    [0x7BFF31, 0xAAAAAA], [0x7BFF4A, 0xAAAAAA], [0x0063C6, 0x555555], // BG (MBC3 tester uses 7BFF4A)
    [0xFF8484, 0xAAAAAA], [0x943939, 0x555555], // OBJ
]);

const refCache = new Map();
function loadRef(path) {
    let img = refCache.get(path);
    if (!img) refCache.set(path, img = decodePng(readFileSync(path)));
    return img;
}

/**
 * Compare an emulator frame (RGBA, 160x144, as returned by runRom with captureFrame) with a reference PNG.
 * @param {Uint8Array} frame
 * @param {boolean} cgbMode whether the ROM ran in CGB mode (CGB colours) rather than DMG / compatibility mode
 * @param {string} refPath
 * @param {Map<number,number>} [refMap] optional reference colour substitutions (applied before the compat folding)
 * @returns {{diff:number, total:number}} number of differing pixels
 */
export function compareFrame(frame, cgbMode, refPath, refMap = null) {
    const ref = loadRef(refPath);
    const total = 160 * 144;
    if (ref.width !== 160 || ref.height !== 144) return { diff: total, total };
    let diff = 0;
    for (let i = 0; i < total; i++) {
        const o = i * 4;
        let r = frame[o], g = frame[o + 1], b = frame[o + 2];
        if (cgbMode) { r = CGB_LUT[r]; g = CGB_LUT[g]; b = CGB_LUT[b]; }
        const got = (r << 16) | (g << 8) | b;
        let want = (ref.data[o] << 16) | (ref.data[o + 1] << 8) | ref.data[o + 2];
        if (refMap) want = refMap.get(want) ?? want; // suite specific colours (e.g. mooneye madness greys)
        if (!cgbMode) want = COMPAT_TO_GREY.get(want) ?? want;
        if (got !== want) diff++;
    }
    return { diff, total };
}

// ---- Gambatte test suite (c-sp/game-boy-test-roms gambatte/howto, gambatte-core test/testrunner.cpp) ----
// Both checks look at the top 5 bits of every channel only (& 0xF8F8F8), as the original test runner does.

// 5-bit channel recovered from floor(c*255/31)
const CGB_5BIT = new Int16Array(256).fill(-1);
for (let c = 0; c < 32; c++) CGB_5BIT[(c * 255 / 31) | 0] = c;

// Result glyphs 0-9, A-F: 8x8 tiles drawn at the top-left of the screen, '#' = black, '.' = light
// (rows transcribed from testrunner.cpp tileFromChar()).
const GLYPHS = {
    0: ['........', '.#######', '.#.....#', '.#.....#', '.#.....#', '.#.....#', '.#.....#', '.#######'],
    1: ['........', '....#...', '....#...', '....#...', '....#...', '....#...', '....#...', '....#...'],
    2: ['........', '.#######', '.......#', '.......#', '.#######', '.#......', '.#......', '.#######'],
    3: ['........', '.#######', '.......#', '.......#', '..######', '.......#', '.......#', '.#######'],
    4: ['........', '.#.....#', '.#.....#', '.#.....#', '.#######', '.......#', '.......#', '.......#'],
    5: ['........', '.#######', '.#......', '.#......', '.######.', '.......#', '.......#', '.######.'],
    6: ['........', '.#######', '.#......', '.#......', '.#######', '.#.....#', '.#.....#', '.#######'],
    7: ['........', '.#######', '.......#', '......#.', '.....#..', '....#...', '...#....', '...#....'],
    8: ['........', '..#####.', '.#.....#', '.#.....#', '..#####.', '.#.....#', '.#.....#', '..#####.'],
    9: ['........', '.#######', '.#.....#', '.#.....#', '.#######', '.......#', '.......#', '.#######'],
    A: ['........', '....#...', '..#...#.', '.#.....#', '.#######', '.#.....#', '.#.....#', '.#.....#'],
    B: ['........', '.######.', '.#.....#', '.#.....#', '.######.', '.#.....#', '.#.....#', '.######.'],
    C: ['........', '..#####.', '.#.....#', '.#......', '.#......', '.#......', '.#.....#', '..#####.'],
    D: ['........', '.######.', '.#.....#', '.#.....#', '.#.....#', '.#.....#', '.#.....#', '.######.'],
    E: ['........', '.#######', '.#......', '.#......', '.#######', '.#......', '.#......', '.#######'],
    F: ['........', '.#######', '.#......', '.#......', '.#######', '.#......', '.#......', '.#......'],
};

/** Does the frame show the hex string `text` (chars 0-9A-F, one 8x8 tile each, from the top-left corner)? */
export function frameShowsHex(frame, text) {
    for (let i = 0; i < text.length; i++) {
        const g = GLYPHS[text[i].toUpperCase()];
        if (!g) return false;
        for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
            const o = (y * 160 + i * 8 + x) * 4;
            const want = g[y][x] === '#' ? 0 : 0xF8;
            if ((frame[o] & 0xF8) !== want || (frame[o + 1] & 0xF8) !== want || (frame[o + 2] & 0xF8) !== want) return false;
        }
    }
    return true;
}

/**
 * Compare a frame with a Gambatte reference PNG. CGB-mode frames are converted with Gambatte's colour
 * formulae (R'=(13R+2G+B)/2, G'=(3G+B)*2, B'=(3R+2G+11B)/2 on 5-bit channels); DMG / compatibility frames
 * are the grey shades 0xFF/0xAA/0x55/0x00, which the references use as well.
 * @param {boolean} [invert] compare with the reference's complement (each channel 255 - x): for references of a ROM build
 *   whose palette writes were the complements of the current build's (see the 'gambatte (agb)' group in roms.test.mjs)
 * @returns {{diff:number,total:number}}
 */
export function compareFrameGambatte(frame, cgbMode, refPath, invert = false) {
    const ref = loadRef(refPath);
    const total = 160 * 144;
    if (ref.width !== 160 || ref.height !== 144) return { diff: total, total };
    let diff = 0;
    for (let i = 0; i < total; i++) {
        const o = i * 4;
        let r = frame[o], g = frame[o + 1], b = frame[o + 2];
        if (cgbMode) {
            const R = CGB_5BIT[r], G = CGB_5BIT[g], B = CGB_5BIT[b];
            if (R < 0 || G < 0 || B < 0) { diff++; continue; }
            r = (R * 13 + G * 2 + B) >> 1; g = (G * 3 + B) << 1; b = (R * 3 + G * 2 + B * 11) >> 1;
        }
        const x = invert ? 0xFF : 0;
        if (((r ^ ref.data[o] ^ x) | (g ^ ref.data[o + 1] ^ x) | (b ^ ref.data[o + 2] ^ x)) & 0xF8) diff++;
    }
    return { diff, total };
}
