// Minimal dependency-free PNG decoder (node:zlib) for comparing emulator frames with the
// reference screenshots of the test ROM suites. Supports colour types 0 (grey), 2 (RGB),
// 3 (palette, with tRNS), 4 (grey+alpha) and 6 (RGBA) at bit depths 1/2/4/8/16, non-interlaced.
import { inflateSync } from 'node:zlib';

const SIG = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/**
 * @param {Uint8Array} buf PNG file contents
 * @returns {{width:number, height:number, data:Uint8Array}} data = RGBA, 8 bits per channel
 */
export function decodePng(buf) {
    for (let i = 0; i < 8; i++) if (buf[i] !== SIG[i]) throw new Error('not a PNG file');
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let width = 0, height = 0, depth = 0, type = 0, interlace = 0;
    let palette = null, trns = null;
    const idat = [];
    for (let p = 8; p + 8 <= buf.length;) {
        const len = dv.getUint32(p);
        const name = String.fromCharCode(buf[p + 4], buf[p + 5], buf[p + 6], buf[p + 7]);
        const body = buf.subarray(p + 8, p + 8 + len);
        if (name === 'IHDR') {
            width = dv.getUint32(p + 8); height = dv.getUint32(p + 12);
            depth = body[8]; type = body[9]; interlace = body[12];
        } else if (name === 'PLTE') palette = body;
        else if (name === 'tRNS') trns = body;
        else if (name === 'IDAT') idat.push(body);
        else if (name === 'IEND') break;
        p += 12 + len;
    }
    if (!(type in CHANNELS)) throw new Error('unsupported PNG colour type ' + type);
    if (interlace) throw new Error('interlaced PNGs are not supported');
    if (type === 3 && !palette) throw new Error('palette PNG without PLTE');

    const raw = inflateSync(Buffer.concat(idat));
    const bitsPP = CHANNELS[type] * depth;
    const bpp = Math.max(1, bitsPP >> 3);           // filter byte distance
    const stride = (width * bitsPP + 7) >> 3;
    const pixels = new Uint8Array(stride * height);  // unfiltered scanlines
    for (let y = 0, src = 0; y < height; y++) {
        const ft = raw[src++];
        const row = y * stride, prev = row - stride;
        for (let x = 0; x < stride; x++) {
            const r = raw[src++];
            const a = x >= bpp ? pixels[row + x - bpp] : 0;
            const b = y > 0 ? pixels[prev + x] : 0;
            const c = x >= bpp && y > 0 ? pixels[prev + x - bpp] : 0;
            let v;
            switch (ft) {
                case 0: v = r; break;
                case 1: v = r + a; break;
                case 2: v = r + b; break;
                case 3: v = r + ((a + b) >> 1); break;
                case 4: {
                    const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
                    v = r + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
                    break;
                }
                default: throw new Error('bad PNG filter type ' + ft);
            }
            pixels[row + x] = v & 0xFF;
        }
    }

    // Sample n-th value (bit depth `depth`) of a scanline.
    const sample = (row, n) => {
        if (depth === 8) return pixels[row + n];
        if (depth === 16) return pixels[row + 2 * n]; // high byte
        const bit = n * depth;
        return (pixels[row + (bit >> 3)] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
    };
    const scale = depth < 8 ? 255 / ((1 << depth) - 1) : 1; // grey sample -> 8 bits
    const out = new Uint8Array(width * height * 4);
    const ch = CHANNELS[type];
    for (let y = 0; y < height; y++) {
        const row = y * stride;
        for (let x = 0; x < width; x++) {
            const o = (y * width + x) * 4;
            if (type === 3) {
                const i = sample(row, x);
                out[o] = palette[i * 3]; out[o + 1] = palette[i * 3 + 1]; out[o + 2] = palette[i * 3 + 2];
                out[o + 3] = trns && i < trns.length ? trns[i] : 255;
            } else if (type === 0 || type === 4) {
                const g = Math.round(sample(row, x * ch) * scale);
                out[o] = out[o + 1] = out[o + 2] = g;
                out[o + 3] = type === 4 ? sample(row, x * ch + 1) : 255;
            } else {
                out[o] = sample(row, x * ch); out[o + 1] = sample(row, x * ch + 1); out[o + 2] = sample(row, x * ch + 2);
                out[o + 3] = type === 6 ? sample(row, x * ch + 3) : 255;
            }
        }
    }
    return { width, height, data: out };
}
