// Small hand-written fake browser environment for tests/main.test.mjs.
// Installs document, window, canvas 2D context, requestAnimationFrame, AudioContext /
// AudioWorkletNode, localStorage, navigator.getGamepads, location and ImageData on globalThis.
// Elements are created from every id="..." found in index.html, so a lookup of an id that
// the page does not define returns null (like a browser) and is recorded in env.missingIds.
import { readFileSync } from 'node:fs';
import { resolveObjectURL } from 'node:buffer';
import { deflateSync } from 'node:zlib';

const PERF_NOW_MS = 10000; // the frozen performance.now() value (ms)

const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
})();

// Minimal RGBA PNG encoder (tests only); rgba = null -> opaque black.
export function encodePng(w, h, rgba) {
    const crc = (buf) => { let c = 0xFFFFFFFF; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
    const chunk = (type, data) => {
        const out = Buffer.alloc(12 + data.length);
        out.writeUInt32BE(data.length, 0);
        out.write(type, 4, 'latin1');
        Buffer.from(data).copy(out, 8);
        out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length);
        return out;
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8; ihdr[9] = 6; // 8 bit RGBA
    const raw = Buffer.alloc((w * 4 + 1) * h);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w * 4; x++) raw[y * (w * 4 + 1) + 1 + x] = rgba ? rgba[y * w * 4 + x] : (x % 4 === 3 ? 255 : 0);
    }
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

class Listeners {
    constructor() { this.map = new Map(); }
    add(type, fn, opts) {
        if (!this.map.has(type)) this.map.set(type, []);
        this.map.get(type).push({ fn, once: !!(opts && typeof opts === 'object' && opts.once) });
    }
    dispatch(target, type, props = {}) {
        const ev = {
            type, target, defaultPrevented: false,
            preventDefault() { this.defaultPrevented = true; },
            ...props,
        };
        const list = this.map.get(type);
        if (list) {
            for (const entry of [...list]) {
                if (entry.once) list.splice(list.indexOf(entry), 1);
                entry.fn(ev);
            }
        }
        return ev;
    }
    count(type) { return (this.map.get(type) || []).length; }
}

class FakeElement {
    constructor(id, tag = 'div') {
        this.id = id;
        this.tagName = tag.toUpperCase();
        this.style = {};
        this.textContent = '';
        this.value = '';
        this.files = [];
        if (tag.toLowerCase() === 'dialog') this.open = false;
        if (tag.toLowerCase() === 'canvas') {
            // like a real canvas, resizing clears it; every image drawn is kept so tests can look at
            // the pixels, and toBlob encodes them as a PNG (white where nothing was drawn)
            let w = 300, h = 150;
            Object.defineProperty(this, 'width', { get: () => w, set: (v) => { w = v; this.clearDrawn(); }, configurable: true, enumerable: true });
            Object.defineProperty(this, 'height', { get: () => h, set: (v) => { h = v; this.clearDrawn(); }, configurable: true, enumerable: true });
            this.toBlob = (cb, type) => {
                const buf = new Uint8ClampedArray(w * h * 4).fill(255);
                const ctx = this._ctx;
                for (const { img, x, y } of ctx ? ctx.images : []) {
                    for (let row = 0; row < img.height; row++) {
                        if (y + row < 0 || y + row >= h) continue;
                        buf.set(img.data.subarray(row * img.width * 4, (row * img.width + Math.min(img.width, w - x)) * 4), ((y + row) * w + x) * 4);
                    }
                }
                const blob = new Blob([encodePng(w, h, buf)], { type });
                queueMicrotask(() => cb(blob));
            };
        }
        this._classes = new Set();
        this._listeners = new Listeners();
        const classes = this._classes;
        this.classList = {
            add: (c) => classes.add(c),
            remove: (c) => classes.delete(c),
            toggle: (c, on) => { if (on === undefined ? !classes.has(c) : on) classes.add(c); else classes.delete(c); },
            contains: (c) => classes.has(c),
        };
    }
    addEventListener(type, fn, opts) { this._listeners.add(type, fn, opts); }
    dispatch(type, props) { return this._listeners.dispatch(this, type, props); }
    listenerCount(type) { return this._listeners.count(type); }
    getBoundingClientRect() { return { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 }; }
    select() {}
    // attributes, <dialog>, canvas thumbnails (used by the menu dialog)
    setAttribute(name, value) { (this._attrs ||= new Map()).set(name, String(value)); }
    getAttribute(name) { return this._attrs && this._attrs.has(name) ? this._attrs.get(name) : null; }
    removeAttribute(name) { if (this._attrs) this._attrs.delete(name); }
    showModal() { this.open = true; }
    close() { if (this.open) { this.open = false; this.dispatch('close'); } }
    scrollIntoView(opts) { this.scrolledTo = opts || true; }
    getContext(kind) { return kind === '2d' ? (this._ctx ||= new FakeCanvasContext(true)) : null; }
    clearDrawn() { if (this._ctx) this._ctx.images.length = 0; }
}

export function parseIndexIds(htmlPath) {
    const html = readFileSync(htmlPath, 'utf8');
    const ids = new Map(); // id -> tag
    for (const m of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"/g)) ids.set(m[2], m[1]);
    return ids;
}

class FakeCanvasContext {
    constructor(record = false) { this.putImageDataCalls = 0; this.lastImage = null; this.fillStyle = ''; this.record = record; this.images = []; }
    putImageData(img, x = 0, y = 0) {
        this.putImageDataCalls++; this.lastImage = img;
        if (this.record) this.images.push({ img, x, y });
    }
    fillRect() {}
}

class FakeAudioContext {
    constructor() {
        this.sampleRate = 48000;
        this.state = 'running';
        this.destination = {};
        this.onstatechange = null;
        this.scriptProcessors = [];
        this.audioWorklet = { addModule: async (url) => { FakeAudioContext.moduleUrls.push(url); } };
        FakeAudioContext.instances.push(this);
    }
    createGain() { return { gain: { value: 1 }, connect() {} }; }
    createScriptProcessor(size, inCh, outCh) {
        const node = { size, inCh, outCh, onaudioprocess: null, connect() {} };
        this.scriptProcessors.push(node);
        return node;
    }
    resume() { this.state = 'running'; return Promise.resolve(); }
}
FakeAudioContext.instances = [];
FakeAudioContext.moduleUrls = [];

class FakeAudioWorkletNode {
    constructor(ctx, name, opts) {
        this.ctx = ctx; this.name = name; this.opts = opts;
        this.onprocessorerror = null;
        this.messages = [];
        const node = this;
        this.port = {
            onmessage: null,
            postMessage(msg, transfer) { node.messages.push(msg); },
        };
        FakeAudioWorkletNode.instances.push(this);
    }
    connect() {}
    disconnect() {}
}
FakeAudioWorkletNode.instances = [];

// Minimal in-memory stand-in for the parts of IndexedDB that StateStore uses
// (values are structured-cloned like the real thing).
export function createFakeIndexedDB() {
    const databases = new Map();
    function makeDb() {
        const stores = new Map();
        return {
            version: 0,
            objectStoreNames: { contains: (name) => stores.has(name) },
            createObjectStore(name) { stores.set(name, new Map()); return stores.get(name); },
            transaction(storeName) {
                const data = stores.get(storeName);
                if (!data) throw new Error('NotFoundError: no such store ' + storeName);
                const tx = {
                    oncomplete: null, onerror: null, onabort: null, error: null, _pending: 0, _done: false,
                    _finish() {
                        if (this._pending === 0 && !this._done) {
                            this._done = true;
                            queueMicrotask(() => this.oncomplete && this.oncomplete({ target: this }));
                        }
                    },
                    objectStore() {
                        const track = (fn) => {
                            const req = { result: undefined, error: null, onsuccess: null, onerror: null };
                            tx._pending++;
                            queueMicrotask(() => {
                                req.result = fn();
                                tx._pending--;
                                if (req.onsuccess) req.onsuccess({ target: req });
                                tx._finish();
                            });
                            return req;
                        };
                        return {
                            get: (key) => track(() => (data.has(key) ? structuredClone(data.get(key)) : undefined)),
                            put: (value, key) => track(() => { data.set(key, structuredClone(value)); return key; }),
                            delete: (key) => track(() => { data.delete(key); return undefined; }),
                        };
                    },
                };
                return tx;
            },
        };
    }
    return {
        databases,
        open(name, version) {
            const req = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
            queueMicrotask(() => {
                let db = databases.get(name);
                if (!db) { db = makeDb(); databases.set(name, db); }
                req.result = db;
                if (db.version < version) {
                    db.version = version;
                    if (req.onupgradeneeded) req.onupgradeneeded({ target: req });
                }
                if (req.onsuccess) req.onsuccess({ target: req });
            });
            return req;
        },
    };
}

function setGlobal(name, value) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

/**
 * Installs the fake environment. Returns an env object (see below); call env.uninstall() to restore.
 * @param {{indexHtml: string}} opts
 */
export function installFakeDom({ indexHtml }) {
    const saved = new Map();
    const names = ['document', 'window', 'ImageData', 'requestAnimationFrame', 'cancelAnimationFrame',
        'localStorage', 'navigator', 'location', 'indexedDB', 'AudioWorkletNode', 'fetch', 'performance'];
    for (const n of names) saved.set(n, Object.getOwnPropertyDescriptor(globalThis, n));

    const idTags = parseIndexIds(indexHtml);
    const elements = new Map();
    for (const [id, tag] of idTags) elements.set(id, new FakeElement(id, tag));
    const missingIds = new Set();

    const ctx = new FakeCanvasContext();
    const screen = elements.get('screen');
    screen.getContext = (kind) => (kind === '2d' ? ctx : null);
    screen.width = 160;
    screen.height = 144;
    // canvas.toBlob: a real PNG of the last image put on the canvas (what the user would get)
    screen.toBlob = (cb, type) => {
        const img = ctx.lastImage;
        const blob = new Blob([encodePng(screen.width, screen.height, img && img.data && img.width === screen.width ? img.data : null)], { type });
        queueMicrotask(() => cb(blob));
    };
    // <a download> clicks are recorded instead of navigating
    const downloads = [];

    const docListeners = new Listeners();
    const dpad = new FakeElement(null, 'div');
    const document = {
        readyState: 'complete',
        visibilityState: 'visible',
        getElementById(id) {
            const el = elements.get(id);
            if (!el) { missingIds.add(id); return null; }
            return el;
        },
        querySelector: (sel) => (sel === '.dpad' ? dpad : null),
        addEventListener: (t, fn, o) => docListeners.add(t, fn, o),
        createElement: (tag) => {
            const el = new FakeElement(null, tag);
            if (tag === 'a') el.click = () => downloads.push({ download: el.download, href: el.href });
            return el;
        },
        execCommand() { return true; },
    };
    const windowListeners = new Listeners();
    const win = {
        AudioContext: FakeAudioContext,
        addEventListener: (t, fn, o) => windowListeners.add(t, fn, o),
    };

    // requestAnimationFrame: callbacks run only when the test calls env.frames(n)
    let rafId = 0;
    const rafQueue = new Map();
    let clock = 1000; // fake ms timestamp passed to the callbacks
    const FRAME_MS = 70224 / 4194.304; // exactly one Game Boy frame

    const storage = new Map();
    const localStorage = {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => { storage.set(k, String(v)); },
        removeItem: (k) => { storage.delete(k); },
        get length() { return storage.size; },
    };

    const gamepads = [null];
    const navigator = { getGamepads: () => gamepads, userAgent: 'fake' };

    setGlobal('document', document);
    setGlobal('window', win);
    setGlobal('ImageData', class {
        constructor(w, h) { this.width = w; this.height = h; this.data = new Uint8ClampedArray(w * h * 4); }
    });
    setGlobal('requestAnimationFrame', (cb) => { const id = ++rafId; rafQueue.set(id, cb); return id; });
    setGlobal('cancelAnimationFrame', (id) => { rafQueue.delete(id); });
    setGlobal('localStorage', localStorage);
    setGlobal('navigator', navigator);
    const location = { protocol: 'http:' };
    setGlobal('location', location);
    setGlobal('AudioWorkletNode', FakeAudioWorkletNode);
    setGlobal('indexedDB', createFakeIndexedDB());
    // performance.now() is frozen, like the frame clock: main.js uses it for the FPS counter, rumble
    // renewal (250 ms gate), rewind timing and the link's ageing of held requests. Only the test
    // harness sees it; a real clock would make those depend on how loaded the machine is.
    setGlobal('performance', { now: () => PERF_NOW_MS });

    const env = {
        location, document, window: win, elements, missingIds, idTags, ctx, localStorage, storage, gamepads, downloads,
        // The bytes of a recorded download (blob: URL created with URL.createObjectURL)
        async downloadBytes(d) { return new Uint8Array(await resolveObjectURL(d.href).arrayBuffer()); },
        FakeAudioContext, FakeAudioWorkletNode, FRAME_MS,
        el: (id) => elements.get(id),
        keydown: (key, extra) => docListeners.dispatch(document, 'keydown', { key, ...extra }),
        keyup: (key, extra) => docListeners.dispatch(document, 'keyup', { key, ...extra }),
        docEvent: (type, props) => docListeners.dispatch(document, type, props),
        winEvent: (type, props) => windowListeners.dispatch(win, type, props),
        pendingFrames: () => rafQueue.size,
        // Runs n animation frames of `ms` fake milliseconds each (default: one GB frame)
        frames(n, ms = FRAME_MS) {
            for (let i = 0; i < n; i++) {
                const entries = [...rafQueue.entries()];
                rafQueue.clear();
                clock += ms;
                for (const [, cb] of entries) cb(clock);
            }
        },
        // Lets pending promises (file reads, IndexedDB fake, addModule) settle
        async settle() { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); },
        uninstall() {
            for (const [n, d] of saved) {
                if (d) Object.defineProperty(globalThis, n, d); else delete globalThis[n];
            }
        },
    };
    return env;
}

// ---- Synthetic ROMs --------------------------------------------------------
//
// 32 KiB, no MBC. Entry: nop; jp 0150h. The program (at 0150h):
//   LCD off, fill VRAM tile 0 with FF (so the whole BG is colour 3), LCD on, then forever:
//     select directions -> C000 = P1;  select buttons -> C002 = P1;  inc (C001)
export function makeRom({ cgb = false, battery = false } = {}) {
    const rom = new Uint8Array(0x8000);
    rom.set([0x00, 0xC3, 0x50, 0x01], 0x100); // nop; jp 0x0150
    const title = 'SYNTH';
    for (let i = 0; i < title.length; i++) rom[0x134 + i] = title.charCodeAt(i);
    rom[0x143] = cgb ? 0x80 : 0x00;
    rom[0x147] = battery ? 0x03 : 0x00; // MBC1+RAM+BATTERY, or ROM only
    rom[0x148] = 0x00; // 32 KiB
    rom[0x149] = battery ? 0x02 : 0x00; // 8 KiB RAM, or none
    let sum = 0;
    for (let i = 0x134; i <= 0x14C; i++) sum = (sum - rom[i] - 1) & 0xFF;
    rom[0x14D] = sum;
    const prog = [
        0xAF,                   // 0150 xor a
        0xE0, 0x40,             // 0151 ldh (40),a      LCD off
        0x21, 0x00, 0x80,       // 0153 ld hl,8000
        0x06, 0x10,             // 0156 ld b,16
        0x3E, 0xFF,             // 0158 ld a,FF
        0x22,                   // 015A ld (hl+),a
        0x05,                   // 015B dec b
        0x20, 0xFC,             // 015C jr nz,015A
        0x3E, 0x91,             // 015E ld a,91
        0xE0, 0x40,             // 0160 ldh (40),a      LCD on
        // loop: 0162
        0x3E, 0x20,             // 0162 ld a,20         select the d-pad
        0xE0, 0x00,             // 0164 ldh (00),a
        0xF0, 0x00,             // 0166 ldh a,(00)
        0xEA, 0x00, 0xC0,       // 0168 ld (C000),a
        0x3E, 0x10,             // 016B ld a,10         select the buttons
        0xE0, 0x00,             // 016D ldh (00),a
        0xF0, 0x00,             // 016F ldh a,(00)
        0xEA, 0x02, 0xC0,       // 0171 ld (C002),a
        0x21, 0x01, 0xC0,       // 0174 ld hl,C001
        0x34,                   // 0177 inc (hl)
        0x18, 0xE8,             // 0178 jr 0162
    ];
    rom.set(prog, 0x150);
    return rom;
}
