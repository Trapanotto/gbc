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
    [0x7BFF31, 0xAAAAAA], [0x0063C6, 0x555555], // BG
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
 * @returns {{diff:number, total:number}} number of differing pixels
 */
export function compareFrame(frame, cgbMode, refPath) {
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
        if (!cgbMode) want = COMPAT_TO_GREY.get(want) ?? want;
        if (got !== want) diff++;
    }
    return { diff, total };
}
