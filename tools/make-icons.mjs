// Generates the PWA icons (icons/icon.svg, icon-192.png, icon-512.png) from one list of
// shapes, so the SVG and the PNGs match. No dependencies. Usage: node tools/make-icons.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'icons');

// 100x100 design grid. The console is scaled to 85% so it stays inside the "maskable" safe zone.
const K = 0.85;
const t = (v) => 50 + (v - 50) * K;
const rect = (x, y, w, h, fill, rx = 0) => ({ kind: 'rect', x: t(x), y: t(y), w: w * K, h: h * K, rx: rx * K, fill });
const circle = (cx, cy, r, fill) => ({ kind: 'circle', cx: t(cx), cy: t(cy), r: r * K, fill });
const SHAPES = [
    { kind: 'rect', x: 0, y: 0, w: 100, h: 100, rx: 0, fill: '#151515' },
    rect(22, 8, 56, 84, '#cfcfd6', 6),
    rect(27, 14, 46, 36, '#3a3a4a', 3),
    rect(32, 19, 36, 26, '#9bbc0f', 1),
    rect(30, 63, 18, 6, '#333333', 1),
    rect(36, 57, 6, 18, '#333333', 1),
    circle(61, 71, 5.5, '#6d5ce8'),
    circle(71, 63, 5.5, '#6d5ce8'),
    rect(38, 83, 9, 3, '#777777', 1.5),
    rect(52, 83, 9, 3, '#777777', 1.5),
];

const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const inside = (s, x, y) => {
    if (s.kind === 'circle') return (x - s.cx) ** 2 + (y - s.cy) ** 2 <= s.r * s.r;
    if (x < s.x || y < s.y || x > s.x + s.w || y > s.y + s.h) return false;
    if (!s.rx) return true;
    const cx = Math.min(Math.max(x, s.x + s.rx), s.x + s.w - s.rx);
    const cy = Math.min(Math.max(y, s.y + s.rx), s.y + s.h - s.rx);
    return (x - cx) ** 2 + (y - cy) ** 2 <= s.rx * s.rx;
};

function render(size) {
    const colors = SHAPES.map((s) => hex(s.fill));
    const raw = Buffer.alloc((size * 4 + 1) * size);
    const SS = 3;
    let o = 0;
    for (let py = 0; py < size; py++) {
        raw[o++] = 0; // filter: none
        for (let px = 0; px < size; px++) {
            let r = 0, g = 0, b = 0;
            for (let sy = 0; sy < SS; sy++) {
                for (let sx = 0; sx < SS; sx++) {
                    const x = ((px + (sx + 0.5) / SS) / size) * 100;
                    const y = ((py + (sy + 0.5) / SS) / size) * 100;
                    let c = colors[0];
                    for (let i = SHAPES.length - 1; i > 0; i--) if (inside(SHAPES[i], x, y)) { c = colors[i]; break; }
                    r += c[0]; g += c[1]; b += c[2];
                }
            }
            const n = SS * SS;
            raw[o++] = Math.round(r / n); raw[o++] = Math.round(g / n); raw[o++] = Math.round(b / n); raw[o++] = 255;
        }
    }
    return raw;
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
});
function crc32(buf) {
    let c = 0xFFFFFFFF;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
}
function chunk(type, data) {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
}
function png(size) {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
    ihdr[8] = 8; ihdr[9] = 6; // 8 bit RGBA
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
        chunk('IHDR', ihdr), chunk('IDAT', deflateSync(render(size), { level: 9 })), chunk('IEND', Buffer.alloc(0)),
    ]);
}

function svg() {
    const f = (n) => +n.toFixed(2);
    const body = SHAPES.map((s) => (s.kind === 'circle'
        ? `<circle cx="${f(s.cx)}" cy="${f(s.cy)}" r="${f(s.r)}" fill="${s.fill}"/>`
        : `<rect x="${f(s.x)}" y="${f(s.y)}" width="${f(s.w)}" height="${f(s.h)}"${s.rx ? ` rx="${f(s.rx)}"` : ''} fill="${s.fill}"/>`)).join('\n  ');
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="512" height="512">\n  ${body}\n</svg>\n`;
}

mkdirSync(dir, { recursive: true });
writeFileSync(path.join(dir, 'icon.svg'), svg());
writeFileSync(path.join(dir, 'icon-192.png'), png(192));
writeFileSync(path.join(dir, 'icon-512.png'), png(512));
console.log('icons written to ' + dir);
