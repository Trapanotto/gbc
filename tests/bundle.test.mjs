import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { build } from '../tools/build.mjs';

const bundlePath = new URL('../gbc.bundle.js', import.meta.url);

test('gbc.bundle.js is up to date with js/*.js (run: npm run build)', () => {
    assert.ok(existsSync(bundlePath), 'gbc.bundle.js missing - run: npm run build');
    const onDisk = readFileSync(bundlePath, 'utf8').replace(/\r\n/g, '\n');
    assert.ok(onDisk === build(), 'gbc.bundle.js is stale - run: npm run build');
});

test('bundle is a valid classic script and boots without module support', () => {
    const code = build();
    assert.ok(!/^\s*(import|export)\b/m.test(code));
    const listeners = {};
    const el = () => ({ addEventListener() {}, style: {}, classList: { add() {}, remove() {}, toggle() {} }, textContent: '',
        getContext: () => ({ fillRect() {}, putImageData() {}, fillStyle: '' }) });
    const document = { readyState: 'complete', getElementById: el, querySelector: el, hidden: false,
        addEventListener: (t, f) => { listeners[t] = f; } };
    const window = { addEventListener() {} };
    class ImageData { constructor(w, h) { this.data = new Uint8ClampedArray(w * h * 4); } }
    new Function('document', 'window', 'ImageData', 'location', 'localStorage', 'requestAnimationFrame', 'cancelAnimationFrame', code)(
        document, window, ImageData, { protocol: 'file:' }, { getItem: () => null, setItem() {} }, () => 1, () => {});
    assert.ok(window.gb, 'emulator instance created');
    assert.equal(typeof window.gb.loadROM, 'function');
    assert.equal(typeof listeners.drop, 'function');
});
