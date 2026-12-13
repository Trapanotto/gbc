// Original, procedurally generated 256x224 frame for the "default SGB border" option.
// Nothing here is taken from Nintendo's built-in borders: a dark blue gradient with a faint
// diagonal weave, a bevelled window around the 160x144 game area (at 48,40), a thin inset rule
// and a diamond in each corner. Deterministic: the same pixels on every call.

const W = 256, H = 224, GX = 48, GY = 40, GW = 160, GH = 144;

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
function pack(r, g, b) {
    r = r < 0 ? 0 : r > 255 ? 255 : r | 0;
    g = g < 0 ? 0 : g > 255 ? 255 : g | 0;
    b = b < 0 ? 0 : b > 255 ? 255 : b | 0;
    return LITTLE_ENDIAN
        ? (((255 << 24) | (b << 16) | (g << 8) | r) >>> 0)
        : (((r << 24) | (g << 16) | (b << 8) | 255) >>> 0);
}

// Returns a Uint32Array(256*224) of packed RGBA pixels (alpha 255); the pixels of the game
// window (x 48..207, y 40..183) are 0 = transparent.
export function buildDefaultBorder() {
    const out = new Uint32Array(W * H);
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const inWin = x >= GX && x < GX + GW && y >= GY && y < GY + GH;
            if (inWin) continue;
            // base: vertical gradient, darker towards the corners
            const t = y / (H - 1);
            let r = 26 - 18 * t, g = 34 - 22 * t, b = 78 - 44 * t;
            const cx = (x - W / 2) / (W / 2), cy = (y - H / 2) / (H / 2);
            const vig = 1 - 0.22 * (cx * cx + cy * cy);
            r *= vig; g *= vig; b *= vig;
            // faint diagonal weave
            if ((((x + y) >> 2) & 1) === 0) { r += 5; g += 6; b += 9; }
            // inset rule 8 px from the screen edge
            const ex = Math.min(x, W - 1 - x), ey = Math.min(y, H - 1 - y), e = Math.min(ex, ey);
            if (e === 8) { r = 70; g = 120; b = 170; }
            else if (e === 9) { r = 14; g = 22; b = 48; }
            // corner diamonds (Manhattan distance to a point 20 px in from each corner)
            const dxc = ex - 20, dyc = ey - 20;
            const man = Math.abs(dxc) + Math.abs(dyc);
            if (man <= 9) { r = 200; g = 170; b = 90; if (man >= 8) { r = 120; g = 96; b = 40; } else if (man <= 3) { r = 250; g = 232; b = 160; } }
            // bevel around the game window
            const dx = x < GX ? GX - x : (x >= GX + GW ? x - (GX + GW - 1) : 0);
            const dy = y < GY ? GY - y : (y >= GY + GH ? y - (GY + GH - 1) : 0);
            const d = Math.max(dx, dy);
            if (d >= 1 && d <= 6) {
                if (d === 1) { r = 2; g = 3; b = 8; }
                else if (d <= 5) {
                    const topLeft = dy >= dx ? y < GY : x < GX;
                    const k = 6 - d; // 4..1, strongest next to the window
                    if (topLeft) { r = 90 + 30 * k; g = 105 + 28 * k; b = 140 + 25 * k; }
                    else { r = 30 - 4 * k; g = 36 - 5 * k; b = 62 - 8 * k; }
                }
            }
            out[y * W + x] = pack(r, g, b);
        }
    }
    return out;
}

export const DEFAULT_BORDER_W = W;
export const DEFAULT_BORDER_H = H;
