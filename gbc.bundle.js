// GENERATED FILE - do not edit. Source: js/*.js, rebuild with: node tools/build.mjs
(function () {
"use strict";
const __modules = {};
const __workletSource = "// AudioWorklet processor for the Game Boy APU ('gb-audio').\n// Runs in AudioWorkletGlobalScope: no imports, no DOM, self-contained.\n//\n// Messages APU -> worklet (port.onmessage):\n//   { type: 'samples', data: Float32Array }  interleaved L,R frames (buffer transferred)\n//   { type: 'flush' }                        drop everything buffered\n// Messages worklet -> APU (port.postMessage), every ~20 ms:\n//   { type: 'fill', frames, underruns, overflows }\n\n// Plain stereo ring buffer with underrun handling; independent of the Web Audio API.\nclass GBAudioRing {\n    constructor(capacityFrames, primeFrames) {\n        this.capacity = capacityFrames;\n        this.primeFrames = primeFrames;\n        this.left = new Float32Array(capacityFrames);\n        this.right = new Float32Array(capacityFrames);\n        this.head = 0;      // write index (frames)\n        this.tail = 0;      // read index (frames)\n        this.count = 0;     // buffered frames\n        this.playing = false; // false until primed (initially and after an underrun)\n        this.gain = 0;      // fade gain 0..1\n        this.lastL = 0;\n        this.lastR = 0;\n        this.underruns = 0;\n        this.overflows = 0;\n        this.fadeFrames = 64;\n    }\n\n    flush() {\n        this.head = 0;\n        this.tail = 0;\n        this.count = 0;\n        this.playing = false;\n        // gain/last* are kept so the output fades out rather than clicking\n    }\n\n    // data: interleaved L,R floats. If it does not fit, the oldest frames are dropped.\n    push(data) {\n        let frames = data.length >> 1;\n        let src = 0;\n        const cap = this.capacity;\n        if (frames > cap) { // absurdly large chunk: keep only the newest part\n            src = (frames - cap) * 2;\n            this.overflows += frames - cap;\n            frames = cap;\n        }\n        const over = this.count + frames - cap;\n        if (over > 0) {\n            this.tail = (this.tail + over) % cap;\n            this.count -= over;\n            this.overflows += over;\n        }\n        let head = this.head;\n        for (let i = 0; i < frames; i++) {\n            this.left[head] = data[src++];\n            this.right[head] = data[src++];\n            if (++head === cap) head = 0;\n        }\n        this.head = head;\n        this.count += frames;\n    }\n\n    // Fill outL/outR (outR may be null for mono outputs) with n frames.\n    render(outL, outR, n) {\n        const cap = this.capacity;\n        const step = 1 / this.fadeFrames;\n        let gain = this.gain;\n        let lastL = this.lastL, lastR = this.lastR;\n        let tail = this.tail, count = this.count;\n        let playing = this.playing;\n\n        if (!playing && count >= this.primeFrames) playing = true;\n\n        for (let i = 0; i < n; i++) {\n            if (playing && count > 0) {\n                lastL = this.left[tail];\n                lastR = this.right[tail];\n                if (++tail === cap) tail = 0;\n                count--;\n                if (gain < 1) { gain += step; if (gain > 1) gain = 1; }\n            } else {\n                if (playing) { // ran dry: stop until re-primed\n                    playing = false;\n                    this.underruns++;\n                }\n                // Hold the last sample and fade it to silence\n                if (gain > 0) { gain -= step; if (gain < 0) gain = 0; }\n            }\n            outL[i] = lastL * gain;\n            if (outR) outR[i] = lastR * gain;\n        }\n\n        this.tail = tail;\n        this.count = count;\n        this.playing = playing;\n        this.gain = gain;\n        this.lastL = lastL;\n        this.lastR = lastR;\n    }\n}\n\nclass GBAudioProcessor extends AudioWorkletProcessor {\n    constructor() {\n        super();\n        const sr = (typeof sampleRate !== 'undefined') ? sampleRate : 44100;\n        this.ring = new GBAudioRing(8192, 1024);\n        this.reportEvery = Math.max(128, Math.round(sr * 0.02));\n        this.sinceReport = 0;\n        this.port.onmessage = (e) => this.onMessage(e.data);\n    }\n\n    onMessage(msg) {\n        if (!msg) return;\n        if (msg.type === 'samples') {\n            if (msg.data && msg.data.length >= 2) this.ring.push(msg.data);\n        } else if (msg.type === 'flush') {\n            this.ring.flush();\n        }\n    }\n\n    process(inputs, outputs) {\n        const out = outputs[0];\n        if (out && out.length > 0) {\n            const l = out[0];\n            const r = out.length > 1 ? out[1] : null;\n            this.ring.render(l, r, l.length);\n            // Mirror to any extra channels\n            for (let c = 2; c < out.length; c++) out[c].set(l);\n\n            this.sinceReport += l.length;\n            if (this.sinceReport >= this.reportEvery) {\n                this.sinceReport = 0;\n                this.port.postMessage({\n                    type: 'fill',\n                    frames: this.ring.count,\n                    underruns: this.ring.underruns,\n                    overflows: this.ring.overflows\n                });\n            }\n        }\n        return true;\n    }\n}\n\nif (typeof registerProcessor === 'function') {\n    registerProcessor('gb-audio', GBAudioProcessor);\n}\n";
let __workletUrlCache = null;
function __workletUrl() {
    if (!__workletUrlCache) __workletUrlCache = URL.createObjectURL(new Blob([__workletSource], { type: "text/javascript" }));
    return __workletUrlCache;
}

// ---- js/utils.js ----
__modules["utils"] = (function () {
class Utils {
    static hex(value, len = 2) {
        return value.toString(16).toUpperCase().padStart(len, '0');
    }

    static testBit(byte, bit) {
        return (byte & (1 << bit)) !== 0;
    }

    static setBit(byte, bit) {
        return byte | (1 << bit);
    }

    static clearBit(byte, bit) {
        return byte & ~(1 << bit);
    }

    static bytesToBase64(u8) {
        let binary = '';
        const CHUNK = 0x8000;
        for (let i = 0; i < u8.length; i += CHUNK) {
            binary += String.fromCharCode.apply(null, u8.subarray(i, i + CHUNK));
        }
        return btoa(binary);
    }

    static base64ToBytes(str) {
        const binary = atob(str);
        const out = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            out[i] = binary.charCodeAt(i);
        }
        return out;
    }
}

return { Utils };
})();

// ---- js/settings.js ----
__modules["settings"] = (function () {
// Persisted user settings and input bindings. No DOM access (only localStorage, guarded),
// so it can be imported by io.js (key/gamepad mapping) and main.js (everything else).

// Joypad buttons (handled by IO.setButton) and extra emulator actions (handled by main.js).
const BUTTON_ACTIONS = ['up', 'down', 'left', 'right', 'a', 'b', 'start', 'select'];
const EXTRA_ACTIONS = ['turbo', 'rewind', 'pause', 'quicksave', 'quickload', 'nextslot', 'fullscreen', 'mute', 'screenshot'];
const ACTIONS = [...BUTTON_ACTIONS, ...EXTRA_ACTIONS];
// Actions that can also be bound to a gamepad button.
const PAD_ACTIONS = [...BUTTON_ACTIONS, 'turbo', 'rewind', 'pause'];

const DEFAULT_KEYS = {
    up: ['ArrowUp'], down: ['ArrowDown'], left: ['ArrowLeft'], right: ['ArrowRight'],
    a: ['x', 'a'], b: ['z', 'y', 's'], start: ['Enter'], select: ['Shift'],
    turbo: ['Numpad0'], rewind: ['Backspace'], pause: ['p'],
    quicksave: ['F5'], quickload: ['F7'], nextslot: ['F8'], fullscreen: ['f'], mute: ['m'],
    screenshot: ['F2'],
};

// Standard-mapping gamepad button indices.
const DEFAULT_PAD = {
    up: [12], down: [13], left: [14], right: [15],
    a: [0, 3], b: [1, 2], start: [9], select: [8],
    turbo: [5], rewind: [4], pause: [],
};

const ACTION_LABELS = {
    up: 'D-PAD UP', down: 'D-PAD DOWN', left: 'D-PAD LEFT', right: 'D-PAD RIGHT',
    a: 'A', b: 'B', start: 'START', select: 'SELECT',
    turbo: 'TURBO', rewind: 'REWIND (HOLD)', pause: 'PAUSE', quicksave: 'QUICK SAVE',
    quickload: 'QUICK LOAD', nextslot: 'NEXT SLOT', fullscreen: 'FULLSCREEN', mute: 'MUTE',
    screenshot: 'SCREENSHOT',
};

// Identifies a physical key press by a short string: keypad keys by e.code ("Numpad0"),
// single characters by their lower-case character, everything else by e.key ("ArrowUp").
function keyToken(e) {
    if (!e) return '';
    if (typeof e.code === 'string' && e.code.startsWith('Numpad')) return e.code;
    const k = e.key;
    if (typeof k !== 'string' || k === '' || k === 'Dead' || k === 'Unidentified') return '';
    if (k === ' ') return 'Space';
    return k.length === 1 ? k.toLowerCase() : k;
}

function keyLabel(token) {
    if (!token) return '-';
    if (token.startsWith('Arrow')) return token.slice(5).toUpperCase();
    if (/^Numpad\d$/.test(token)) return 'NUM ' + token.slice(6);
    if (token.startsWith('Numpad')) return 'NUM ' + token.slice(6).toUpperCase();
    if (token === 'Backspace') return 'BKSP';
    if (token === 'Escape') return 'ESC';
    return token.toUpperCase();
}

const PAD_NAMES = { 0: 'A/CROSS', 1: 'B/CIRCLE', 2: 'X/SQUARE', 3: 'Y/TRIANGLE', 4: 'LB', 5: 'RB', 6: 'LT', 7: 'RT',
    8: 'SELECT', 9: 'START', 10: 'L3', 11: 'R3', 12: 'PAD UP', 13: 'PAD DOWN', 14: 'PAD LEFT', 15: 'PAD RIGHT', 16: 'HOME' };
function padLabel(idx) {
    return PAD_NAMES[idx] || 'BTN ' + idx;
}

function cleanList(list, valid) {
    const out = [];
    if (Array.isArray(list)) {
        for (const v of list) if (valid(v) && !out.includes(v)) out.push(v);
    }
    return out.slice(0, 4);
}

class Bindings {
    constructor(data) {
        this.keys = {};
        this.pad = {};
        this._keyMap = new Map();
        this.set(data);
    }

    // Replaces all bindings with `data` ({keys, pad}); missing or malformed actions get their defaults.
    // A key / pad button can only belong to one action (the first one in ACTIONS order wins).
    set(data) {
        const k = data && typeof data.keys === 'object' && data.keys ? data.keys : {};
        const p = data && typeof data.pad === 'object' && data.pad ? data.pad : {};
        const usedKeys = new Set();
        const usedPad = new Set();
        this.keys = {};
        this.pad = {};
        for (const a of ACTIONS) {
            const src = Array.isArray(k[a]) ? k[a] : DEFAULT_KEYS[a];
            this.keys[a] = cleanList(src, (v) => typeof v === 'string' && v.length > 0 && v.length < 24 && !usedKeys.has(v));
            this.keys[a].forEach((v) => usedKeys.add(v));
        }
        for (const a of PAD_ACTIONS) {
            const src = Array.isArray(p[a]) ? p[a] : DEFAULT_PAD[a];
            this.pad[a] = cleanList(src, (v) => Number.isInteger(v) && v >= 0 && v < 64 && !usedPad.has(v));
            this.pad[a].forEach((v) => usedPad.add(v));
        }
        this._rebuild();
    }

    reset() { this.set(null); }

    _rebuild() {
        this._keyMap = new Map();
        for (const a of ACTIONS) for (const t of this.keys[a]) this._keyMap.set(t, a);
    }

    actionForKey(token) { return this._keyMap.get(token); }

    // The key becomes the only key of `action` and is taken away from any other action.
    bindKey(action, token) {
        if (!ACTIONS.includes(action) || !token) return false;
        for (const a of ACTIONS) this.keys[a] = this.keys[a].filter((t) => t !== token);
        this.keys[action] = [token];
        this._rebuild();
        return true;
    }

    bindPad(action, index) {
        if (!PAD_ACTIONS.includes(action) || !Number.isInteger(index) || index < 0) return false;
        for (const a of PAD_ACTIONS) this.pad[a] = this.pad[a].filter((i) => i !== index);
        this.pad[action] = [index];
        return true;
    }

    clearKey(action) { if (this.keys[action]) { this.keys[action] = []; this._rebuild(); } }
    clearPad(action) { if (this.pad[action]) this.pad[action] = []; }

    padPressed(action, buttons) {
        const list = this.pad[action];
        if (!list || !buttons) return false;
        for (const i of list) {
            const b = buttons[i];
            if (b !== undefined && b !== null && (b.pressed === true || b === true)) return true;
        }
        return false;
    }

    // Short caption for the on-page legend, e.g. "X" or "Z / Y".
    keysText(action) {
        const l = this.keys[action];
        return l && l.length ? l.map(keyLabel).join(' / ') : '-';
    }

    toJSON() { return { keys: this.keys, pad: this.pad }; }
}

const SETTINGS_KEY = 'gbc_settings_v1';

const DEFAULT_SETTINGS = {
    volume: 1,          // 0..1
    muted: false,
    integerScale: false,
    smoothing: false,
    rewind: true,
    // ---- SGB / colour ----
    sgb: true,                // Super Game Boy features for SGB cartridges
    sgbBorder: true,          // show the SGB border (256x224 picture) when the game sends one
    colorCorrection: 'cgb',   // CGB colours: 'raw' | 'cgb' | 'gba' (see COLOR_CORRECTION_MODES in ppu.js)
    dmgPalette: 'green',      // DMG shades: a key of DMG_PALETTES
    // ---- end SGB / colour ----
    ppuAccuracy: 'accurate',  // 'accurate' (dot-exact PPU) | 'fast' (see ppu.accuracy)
    sgbDefaultBorder: 'off',  // 'off' | 'sgb-games' | 'always' (see sgb.setDefaultBorder)
    sgbModel: '',             // console for DMG cartridges: '' (a Game Boy / Color, by the cartridge) | 'sgb' | 'sgb2' (mmu.sgbModel; read when a game is loaded and at reset)
    rumble: true,             // vibrate the gamepad / phone for rumble cartridges
    gbaMode: false,           // CGB hardware is a Game Boy Advance: the AGB model (cpu.gbaMode; hand-over at the next reset)
    bindings: null,
};

const PPU_ACCURACY_MODES = ['accurate', 'fast'];
const SGB_DEFAULT_BORDER_MODES = ['off', 'sgb-games', 'always'];
const SGB_MODELS = ['', 'sgb', 'sgb2'];

// ---- SGB / colour: DMG palettes (shade 0 = lightest .. 3 = darkest), set via ppu.setDmgColors ----
const DMG_PALETTES = {
    green: { label: 'Classic green', colors: [[224, 248, 208], [136, 192, 112], [52, 104, 86], [8, 24, 32]] },
    grey: { label: 'Grey', colors: [[255, 255, 255], [170, 170, 170], [85, 85, 85], [0, 0, 0]] },
    pocket: { label: 'Pocket', colors: [[196, 207, 161], [139, 149, 109], [77, 83, 60], [31, 31, 31]] },
    dmg: { label: 'Original DMG', colors: [[155, 188, 15], [139, 172, 15], [48, 98, 48], [15, 56, 15]] },
};
const COLOR_CORRECTION_LABELS = { raw: 'Off (raw)', cgb: 'CGB LCD', gba: 'GBA' };
// ---- end SGB / colour ----

// Small persisted settings object. `values` holds the plain settings, `bindings` the input map.
class Settings {
    constructor(storage = (typeof localStorage !== 'undefined' ? localStorage : null)) {
        this.storage = storage;
        this.values = { ...DEFAULT_SETTINGS };
        this.bindings = new Bindings();
        this.onChange = null;
        this.load();
    }

    load() {
        let data = null;
        try {
            const raw = this.storage && this.storage.getItem(SETTINGS_KEY);
            if (raw) data = JSON.parse(raw);
        } catch (e) {
            data = null;
        }
        const v = { ...DEFAULT_SETTINGS };
        if (data && typeof data === 'object') {
            if (typeof data.volume === 'number' && data.volume >= 0 && data.volume <= 1) v.volume = data.volume;
            for (const k of ['muted', 'integerScale', 'smoothing', 'rewind']) if (typeof data[k] === 'boolean') v[k] = data[k];
            // SGB / colour
            for (const k of ['sgb', 'sgbBorder']) if (typeof data[k] === 'boolean') v[k] = data[k];
            if (Object.prototype.hasOwnProperty.call(COLOR_CORRECTION_LABELS, data.colorCorrection)) v.colorCorrection = data.colorCorrection;
            if (Object.prototype.hasOwnProperty.call(DMG_PALETTES, data.dmgPalette)) v.dmgPalette = data.dmgPalette;
            if (PPU_ACCURACY_MODES.includes(data.ppuAccuracy)) v.ppuAccuracy = data.ppuAccuracy;
            if (SGB_DEFAULT_BORDER_MODES.includes(data.sgbDefaultBorder)) v.sgbDefaultBorder = data.sgbDefaultBorder;
            if (SGB_MODELS.includes(data.sgbModel)) v.sgbModel = data.sgbModel;
            for (const k of ['rumble', 'gbaMode']) if (typeof data[k] === 'boolean') v[k] = data[k];
        }
        this.values = v;
        this.bindings.set(data && data.bindings);
    }

    get(name) { return this.values[name]; }

    set(name, value) {
        if (!(name in DEFAULT_SETTINGS) || name === 'bindings') return;
        this.values[name] = value;
        this.save();
    }

    save() {
        try {
            if (this.storage) {
                this.storage.setItem(SETTINGS_KEY, JSON.stringify({ ...this.values, bindings: this.bindings.toJSON() }));
            }
        } catch (e) {
            // private mode / quota: settings just won't persist
        }
        if (this.onChange) this.onChange();
    }

    resetBindings() {
        this.bindings.reset();
        this.save();
    }
}

return { BUTTON_ACTIONS, EXTRA_ACTIONS, ACTIONS, PAD_ACTIONS, DEFAULT_KEYS, DEFAULT_PAD, ACTION_LABELS, keyToken, keyLabel, padLabel, Bindings, SETTINGS_KEY, DEFAULT_SETTINGS, PPU_ACCURACY_MODES, SGB_DEFAULT_BORDER_MODES, SGB_MODELS, DMG_PALETTES, COLOR_CORRECTION_LABELS, Settings };
})();

// ---- js/rewind.js ----
__modules["rewind"] = (function () {
// In-memory ring buffer of emulator snapshots for the rewind feature.
//
// A snapshot is whatever the per-component save() functions return, e.g.
// { cpu, mmu, ppu, apu, io }. Nothing is JSON-stringified: the objects are kept as they
// are. Big string fields (the base64 RAM images in the MMU state) that are identical to
// the same field of the previous snapshot are replaced by a reference to that string, so
// unchanged VRAM / cartridge RAM / OAM are stored once.
//
// The buffer is bounded by a snapshot count and by an estimated byte budget; the oldest
// snapshots are dropped first.

const SHARE_MIN_LENGTH = 256;   // only strings at least this long are worth deduplicating
const OVERHEAD_BYTES = 4096;    // rough cost of the small numeric fields of one snapshot

class RewindBuffer {
    constructor({ maxSnapshots = 600, maxBytes = 64 * 1024 * 1024 } = {}) {
        this.maxSnapshots = maxSnapshots;
        this.maxBytes = maxBytes;
        this.items = [];   // { snap, bytes }
        this.bytes = 0;
    }

    get length() { return this.items.length; }

    clear() {
        this.items = [];
        this.bytes = 0;
    }

    push(snap) {
        const prev = this.items.length ? this.items[this.items.length - 1].snap : null;
        let bytes = OVERHEAD_BYTES;
        for (const part of Object.keys(snap)) {
            const obj = snap[part];
            if (!obj || typeof obj !== 'object') continue;
            const before = prev && prev[part];
            for (const key of Object.keys(obj)) {
                const v = obj[key];
                if (typeof v === 'string') {
                    if (v.length < SHARE_MIN_LENGTH) continue;
                    if (before && before[key] === v) obj[key] = before[key]; // share the old string
                    else bytes += v.length;
                } else if (ArrayBuffer.isView(v)) {
                    bytes += v.byteLength;
                }
            }
        }
        this.items.push({ snap, bytes });
        this.bytes += bytes;
        while (this.items.length > 1 && (this.items.length > this.maxSnapshots || this.bytes > this.maxBytes)) {
            this.bytes -= this.items.shift().bytes;
        }
    }

    // The newest snapshot without removing it (null when empty).
    peek() {
        return this.items.length ? this.items[this.items.length - 1].snap : null;
    }

    // Removes and returns the newest snapshot (null when empty).
    pop() {
        const it = this.items.pop();
        if (!it) return null;
        this.bytes -= it.bytes;
        return it.snap;
    }
}

return { RewindBuffer };
})();

// ---- js/storage.js ----
__modules["storage"] = (function () {
// Promise-based key/value store for savestates, backed by IndexedDB.

class StateStore {
    constructor(dbName = 'gbc-emulator', storeName = 'savestates') {
        this.dbName = dbName;
        this.storeName = storeName;
        this._dbPromise = null;
    }

    // Opens the database once (version 1) and caches the promise.
    _open() {
        if (!this._dbPromise) {
            this._dbPromise = new Promise((resolve, reject) => {
                const factory = globalThis.indexedDB;
                if (!factory) {
                    reject(new Error('IndexedDB is not available'));
                    return;
                }
                const req = factory.open(this.dbName, 1);
                req.onupgradeneeded = () => {
                    const db = req.result;
                    if (!db.objectStoreNames.contains(this.storeName)) {
                        db.createObjectStore(this.storeName);
                    }
                };
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
            });
        }
        return this._dbPromise;
    }

    // Resolves with the stored value, or null when the key is missing.
    async get(key) {
        const db = await this._open();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(this.storeName, 'readonly');
            let value = null;
            const req = tx.objectStore(this.storeName).get(key);
            req.onsuccess = () => {
                value = req.result === undefined ? null : req.result;
            };
            tx.oncomplete = () => resolve(value);
            tx.onerror = () => reject(tx.error || req.error || new Error('IndexedDB get failed'));
            tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
        });
    }

    // Resolves once the write transaction has committed.
    async set(key, value) {
        const db = await this._open();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(this.storeName, 'readwrite');
            tx.objectStore(this.storeName).put(value, key);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error || new Error('IndexedDB put failed'));
            tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
        });
    }

    // Resolves once the delete transaction has committed.
    async delete(key) {
        const db = await this._open();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(this.storeName, 'readwrite');
            tx.objectStore(this.storeName).delete(key);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error || new Error('IndexedDB delete failed'));
            tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
        });
    }
}

return { StateStore };
})();

// ---- js/recent.js ----
__modules["recent"] = (function () {
// "Recent ROMs": ROM files the user picked or dropped, kept in IndexedDB (through a
// StateStore) so they can be reopened without the file picker. ROMs fetched from the
// game list are never stored. Bounded by entry count, size per ROM and total size.

const RECENT_LIMITS = {
    maxEntries: 6,
    maxRomBytes: 8 * 1024 * 1024,     // the largest Game Boy cartridges are 8 MiB
    maxTotalBytes: 24 * 1024 * 1024,
};

const INDEX_KEY = 'recent:index';
const romKey = (name) => 'rom:' + name;

class RecentRoms {
    constructor(store, limits = {}) {
        this.store = store;
        this.limits = { ...RECENT_LIMITS, ...limits };
        this._chain = Promise.resolve();
    }

    // Operations are queued so concurrent add / remove calls cannot corrupt the index.
    _run(fn) {
        const p = this._chain.then(fn);
        this._chain = p.catch(() => {});
        return p;
    }

    async _index() {
        const v = await this.store.get(INDEX_KEY);
        return Array.isArray(v) ? v.filter((e) => e && typeof e.name === 'string') : [];
    }

    // [{ name, size, time }], most recently used first.
    list() {
        return this._run(() => this._index());
    }

    // Stores `bytes` under `name`. Resolves false (and stores nothing) if the ROM is too big.
    add(name, bytes) {
        return this._run(async () => {
            if (!name || !bytes || bytes.length === 0 || bytes.length > this.limits.maxRomBytes) return false;
            let entries = (await this._index()).filter((e) => e.name !== name);
            entries.unshift({ name, size: bytes.length, time: Date.now() });
            const dropped = [];
            let total = entries.reduce((s, e) => s + e.size, 0);
            while (entries.length > 1 && (entries.length > this.limits.maxEntries || total > this.limits.maxTotalBytes)) {
                const old = entries.pop();
                total -= old.size;
                dropped.push(old);
            }
            await this.store.set(romKey(name), new Uint8Array(bytes));
            await this.store.set(INDEX_KEY, entries);
            for (const e of dropped) await this.store.delete(romKey(e.name));
            return true;
        });
    }

    // The stored bytes, or null.
    get(name) {
        return this._run(async () => {
            const v = await this.store.get(romKey(name));
            return v instanceof Uint8Array ? v : (v ? new Uint8Array(v) : null);
        });
    }

    // Moves an entry to the front of the list.
    touch(name) {
        return this._run(async () => {
            const entries = await this._index();
            const i = entries.findIndex((e) => e.name === name);
            if (i <= 0) return;
            const [e] = entries.splice(i, 1);
            e.time = Date.now();
            entries.unshift(e);
            await this.store.set(INDEX_KEY, entries);
        });
    }

    remove(name) {
        return this._run(async () => {
            const entries = (await this._index()).filter((e) => e.name !== name);
            await this.store.set(INDEX_KEY, entries);
            await this.store.delete(romKey(name));
        });
    }
}

return { RECENT_LIMITS, RecentRoms };
})();

// ---- js/cheats.js ----
__modules["cheats"] = (function () {
// Game Genie / GameShark cheat code parsing and application.
// Pure logic: no DOM, no imports.

const HEX_RE = /^[0-9A-F]+$/;

function parseCheat(text) {
  if (typeof text !== 'string') return null;
  // Ignore case, surrounding whitespace and dash placement.
  const s = text.replace(/[\s-]/g, '').toUpperCase();
  if (!HEX_RE.test(s)) return null;
  if (s.length === 6 || s.length === 9) return parseGameGenie(s);
  if (s.length === 8) return parseGameShark(s);
  return null;
}

function parseGameGenie(s) {
  const d = [...s].map((c) => parseInt(c, 16));
  const [A, B, C, D, E, F] = d;
  const value = (A << 4) | B;
  const addr = ((F ^ 0xF) << 12) | (C << 8) | (D << 4) | E;
  if (addr >= 0x8000) return null;

  let code = `${s.slice(0, 3)}-${s.slice(3, 6)}`;
  let compare = null;
  if (s.length === 9) {
    const G = d[6];
    const I = d[8];
    const t = (G << 4) | I;
    // Rotate right by 2 bits within 8 bits.
    const rotated = ((t >> 2) | (t << 6)) & 0xFF;
    compare = rotated ^ 0xBA;
    code += `-${s.slice(6, 9)}`;
  }
  return { type: 'gg', code, addr, value, compare };
}

function parseGameShark(s) {
  const byte = (i) => parseInt(s.slice(i, i + 2), 16);
  const bank = byte(0);
  const value = byte(2);
  const addr = (byte(6) << 8) | byte(4);
  if (addr < 0xA000 || addr > 0xDFFF) return null;
  return { type: 'gs', code: s, bank, value, addr };
}

class CheatSet {
  constructor() {
    this.list = [];
    this._romMap = new Map();
  }

  // Rebuild the addr -> entries lookup for enabled Game Genie entries.
  _rebuild() {
    const map = new Map();
    for (const entry of this.list) {
      if (entry.type !== 'gg' || !entry.enabled) continue;
      let arr = map.get(entry.addr);
      if (!arr) {
        arr = [];
        map.set(entry.addr, arr);
      }
      arr.push(entry);
    }
    this._romMap = map;
  }

  add(text, label = '') {
    const parsed = parseCheat(text);
    if (!parsed) return null;
    if (this.list.some((e) => e.code === parsed.code)) return null;
    const entry = { ...parsed, label: String(label), enabled: true };
    this.list.push(entry);
    this._rebuild();
    return entry;
  }

  remove(index) {
    if (!Number.isInteger(index) || index < 0 || index >= this.list.length) return;
    this.list.splice(index, 1);
    this._rebuild();
  }

  toggle(index) {
    const entry = this.list[index];
    if (!entry) return;
    entry.enabled = !entry.enabled;
    this._rebuild();
  }

  clear() {
    this.list = [];
    this._rebuild();
  }

  get hasRomPatches() {
    return this.list.some((e) => e.type === 'gg' && e.enabled);
  }

  // Called on every ROM read; returns the patched value or `value` unchanged.
  romPatch(addr, value) {
    const entries = this._romMap.get(addr);
    if (entries) {
      for (const entry of entries) {
        if (entry.compare === null || entry.compare === value) return entry.value;
      }
    }
    return value;
  }

  // Applies the enabled GameShark codes. `write(addr, value, bank)` is called per code with the
  // code's bank byte as the third argument (older two-argument callbacks simply ignore it).
  // The MMU honours it in mmu.cheatWrite(addr, value, bank), without touching the game's own
  // banking state: for A000-BFFF the bank byte selects the external RAM bank, for D000-DFFF
  // the CGB WRAM bank (its low 3 bits, 0 meaning 1); other addresses ignore it.
  applyRam(write) {
    for (const entry of this.list) {
      if (entry.type === 'gs' && entry.enabled) write(entry.addr, entry.value, entry.bank);
    }
  }

  toJSON() {
    return this.list.map((e) => ({ code: e.code, label: e.label, enabled: e.enabled }));
  }

  static fromJSON(arr) {
    const set = new CheatSet();
    if (!Array.isArray(arr)) return set;
    for (const item of arr) {
      if (!item || typeof item.code !== 'string') continue;
      const label = typeof item.label === 'string' ? item.label : '';
      const entry = set.add(item.code, label);
      if (entry && item.enabled === false) entry.enabled = false;
    }
    set._rebuild();
    return set;
  }
}

return { parseCheat, CheatSet };
})();

// ---- js/ppu.js ----
__modules["ppu"] = (function () {
// Default DMG look (green LCD). Swap by editing this table or calling ppu.setDmgColors().
// Index = shade 0 (lightest) .. 3 (darkest).
const DEFAULT_DMG_COLORS = [
    [224, 248, 208],
    [136, 192, 112],
    [52, 104, 86],
    [8, 24, 32]
];

// Packed pixel format for the Uint32Array view on the RGBA framebuffer.
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
function pack(r, g, b) {
    return LITTLE_ENDIAN
        ? (((255 << 24) | (b << 16) | (g << 8) | r) >>> 0)
        : (((r << 24) | (g << 16) | (b << 8) | 255) >>> 0);
}
// 15-bit BGR555 -> packed pixel (x*255/31 scaling)
function pack555(v) {
    const r = ((v & 0x1F) * 255 / 31) | 0;
    const g = (((v >> 5) & 0x1F) * 255 / 31) | 0;
    const b = (((v >> 10) & 0x1F) * 255 / 31) | 0;
    return pack(r, g, b);
}

// ---- SGB / colour: CGB colour correction ----------------------------------
// 15-bit BGR555 -> packed pixel lookup tables, one per mode (built once, 32768 entries), so a
// palette write costs one table read. 'raw' is the plain x*255/31 scaling above (the PPU
// default; tests and the ROM runner rely on it). The others mix the channels like Gambatte
// (R = 13r+2g+b, G = 3g+b, B = 3r+2g+11b, normalised so white stays 255) and then apply a
// gamma ratio (LCD gamma / display gamma): 'cgb' is the plain Gambatte CGB LCD look
// (washed-out, slightly shifted colours). Rows sum to 1: white stays white, black black.
// 'gba': the Game Boy Advance screen as SameBoy converts colours for its AGB model (display.c
// GB_convert_rgb15, `model > GB_MODEL_CGB_E`, default mode MODERN_BALANCED): every 5-bit channel through
// the AGB curve (scale_channel_with_curve_agb), then green mixed with blue as ((g^1.6 * 5 + b^1.6) / 6)^(1/1.6)
// (gamma 1.6 of the modes below REDUCE_CONTRAST; the CGB weights are 3:1).
const COLOR_CORRECTION_MODES = ['raw', 'cgb', 'gba'];
const CC_PARAMS = {
    cgb: { gIn: 2.2, gOut: 2.2, m: [13 / 16, 2 / 16, 1 / 16, 0, 12 / 16, 4 / 16, 3 / 16, 2 / 16, 11 / 16] },
};
const AGB_CURVE = [0, 3, 8, 14, 20, 26, 33, 40, 47, 54, 62, 70, 78, 86, 94, 103, 112, 120, 129, 138, 147, 157, 166, 176, 185, 195, 205, 215, 225, 235, 245, 255];
function agb555(v) {
    const r = AGB_CURVE[v & 0x1F], g = AGB_CURVE[(v >> 5) & 0x1F], b = AGB_CURVE[(v >> 10) & 0x1F];
    const mix = (x) => Math.pow(x / 255, 1.6);
    return pack(r, g === b ? g : Math.round(Math.pow((mix(g) * 5 + mix(b)) / 6, 1 / 1.6) * 255), b);
}
const colorLuts = {};
function colorLut(mode) {
    if (!CC_PARAMS[mode] && mode !== 'gba') mode = 'raw';
    if (colorLuts[mode]) return colorLuts[mode];
    const lut = new Uint32Array(32768);
    const p = CC_PARAMS[mode];
    if (mode === 'gba') {
        for (let v = 0; v < 32768; v++) lut[v] = agb555(v);
    } else if (!p) {
        for (let v = 0; v < 32768; v++) lut[v] = pack555(v);
    } else {
        const m = p.m, k = p.gIn / p.gOut;
        const enc = (x) => Math.round(Math.pow(x < 0 ? 0 : (x > 1 ? 1 : x), k) * 255);
        for (let v = 0; v < 32768; v++) {
            const r = (v & 0x1F) / 31, g = ((v >> 5) & 0x1F) / 31, b = ((v >> 10) & 0x1F) / 31;
            lut[v] = pack(enc(m[0] * r + m[1] * g + m[2] * b), enc(m[3] * r + m[4] * g + m[5] * b), enc(m[6] * r + m[7] * g + m[8] * b));
        }
    }
    return (colorLuts[mode] = lut);
}
// ---- end SGB / colour ------------------------------------------------------

// CGB OBJ palette RAM at power-on: measured hardware dump (Gambatte libgambatte/src/initstate.cpp
// cgbObjpDump); see reset().
const CGB_OBJP_POWER_ON = new Uint8Array([
    0x00, 0x00, 0xF2, 0xAB, 0x61, 0xC2, 0xD9, 0xBA, 0x88, 0x6E, 0xDD, 0x63, 0x28, 0x27, 0xFB, 0x9F,
    0x35, 0x42, 0xD6, 0xD4, 0x50, 0x48, 0x57, 0x5E, 0x23, 0x3E, 0x3D, 0xCA, 0x71, 0x21, 0x37, 0xC0,
    0xC6, 0xB3, 0xFB, 0xF9, 0x08, 0x00, 0x8D, 0x29, 0xA3, 0x20, 0xDB, 0x87, 0x62, 0x05, 0x5D, 0xD4,
    0x0E, 0x08, 0xFE, 0xAF, 0x20, 0x02, 0xD7, 0xFF, 0x07, 0x6A, 0x55, 0xEC, 0x83, 0x40, 0x0B, 0x77
]);

const SGB_FREEZE_TIMEOUT_FRAMES = 300; // safety: release a never-cancelled FREEZE

// ---- Line timing (dots = T-cycles at single speed) ----------------------
// Every visible line is 456 dots: mode 2 (80) + mode 3 (variable) + mode 0 (376 - mode 3).
//
// Two renderers, selected by ppu.accuracy:
//  'accurate' (default): every visible line is produced by one dot-stepped state machine.
//    Mode 2 runs the OAM scan entry by entry (2 dots per entry, scanTo), mode 3 is the BG/window
//    fetcher + BG FIFO + object fetch model (beginSlow/runLine) from its first dot, and mode 3
//    ends when that model has pushed its last pixel (m3End): its length is emergent, not taken
//    from a formula. The machine is run lazily up to the current dot whenever the PPU is
//    stepped (the CPU steps it before every VRAM/OAM/IO access) and before every register
//    write, so the result is the same as stepping it one dot at a time.
//  'fast': the previous renderer, kept unchanged for comparison. Mode 3 length follows Pan
//    Docs "Mode 3 length": 172 + SCX%8 + 6 if the window is drawn on the line + the per-OBJ
//    penalty (6..11 dots, see computeMode3Len), capped at 289, and the line is drawn in one go
//    (renderRange). The first pixel-affecting register write during a line's pixel transfer
//    switches that line to the dot model, which replays the line from its first dot and then
//    follows the writes; LCDC/SCX/WX writes re-derive the mode-3 length from the model.
// Both agree exactly when nothing changes during a line (see tests/ppu.test.mjs).
// VARIABLE_MODE3 (fast mode only): false gives the old fixed 172/204 split (e.g. to bisect a
// timing regression).
const VARIABLE_MODE3 = true;
const LINE_DOTS = 456;
// ---- The line timeline (SameBoy Core/display.c, mapped to this core) ----------------------
// Origin L of a line: its mode-2 interrupt (SameBoy display state 6, which also writes LY).
// SameBoy accesses the bus at the start of an M-cycle and this core at its end, so a SameBoy
// event e dots after its state 6 is the same as one here e dots after L. Relative to L:
//   0      LY = n, mode-2 STAT request (line 0: source at +1, interrupt at +2), LY=LYC compares no line (lines 1-143)
//   +1     STAT reads mode 2, LY=LYC compares n (state 7)
//   +1+2i  OAM entry i read (CGB; DMG one entry later: add_object_from_index after the sleep)
//   +81    STAT reads mode 3 (end of the 40 x 2-dot scan); the fetcher starts 5 dots later
//   end-1  STAT reads mode 0 in the dot of the last pixel (single speed; double speed: at end)
//   end    mode-0 STAT request (state 22), end + 2: HBlank DMA requested (state 33)
//   456    next line. Lines 144-153 start 3 dots earlier (V = L - 3, see vbDue).
// After LCD on (DMG; CGB one dot earlier: no display state 23) the first line shows mode 0
// until W + 79, then mode 3, and line 1's L is at W + 452.
const MODE2_DOTS = 81;
const M2_LAG = 1;              // STAT mode 2 / LY=LYC of the new line, dots after L
const SCAN_DMG = 3, SCAN_CGB = 1; // first OAM entry read, dots after L
const VB_EARLY = 3;            // lines 144-153 begin this many dots before their L
const VB_CMP_CLR = VB_EARLY;   // lines 144-152: the previous line compares with LYC until here (dots from V, see vbLine)
// LCD-on line: mode 3 starts this many dots after the write, on both models. SameBoy display.c:
// DMG 79; its CGB skips display state 23 and gives 78. Gambatte has no model difference here:
// PPU::setLcdc starts the line at the write (lyCounter.reset(0, cc), line 1's mode-2 interrupt
// at cc + 452 as here, LCD_ON_HB_ADJ) and getStat shows mode 3 once lineCycles >= 77 and
// !inactivePeriodAfterDisplayEnable(cc + 1), SpriteMapper enableDisplay: lu_ = cc + 80 + 1, the
// same on the DMG and the CGB (M3Start's cgb dot is inside the line, not in this point). So the
// CGB takes the DMG's 79 (78 breaks 250 cases: Mealybug ppu 41, gambatte enable_display 24,
// scx_during_m3 60, ...; 80 breaks 313). Open: Gambatte's STAT point itself is cc + 80, a dot
// after the SameBoy DMG value used here.
const LCD_ON_M3 = 79;
const LCD_ON_HB_ADJ = -2;      // LCD-on line: its HBlank is this much shorter (L(1) = W + 452)
// WY written: the PPU compares WY with LY at its next check point, every 8 dots on a grid that
// starts at LCD on (SameBoy GB_display_run, wy_check_scheduled: 8 - ((modulo + 2) & 7) on DMG,
// + 0 on CGB, + 6 in double speed). With L(1) = W + 452 those points are L + WY_GRID_* + 8k.
const WY_GRID_DMG = 2, WY_GRID_CGB = 4, WY_GRID_2X = 2;
// WY written in mode 3: the window can start on this line from this many dots after the write
// (wyAt; a WY write reaches the PPU at cc, phase 0). Gambatte LCD::wyChange: the WY = LY test
// of plotPixel uses wy2, a copy of WY made after update(cc + 2) on the DMG and by the oneshot
// event memevent_oneshot_updatewy2 at cc + 6 - ds on the CGB (LCD::update runs the PPU up to an
// event's time before the event, so a PPU dot due at that very time still sees the old wy2).
// First dot that sees the new WY: DMG cc + 3, CGB cc + 7; double speed (cc in half dots, PPU
// dots every 2 cc) the first dot after cc + 5 half dots, which is cc/2 + 3 dots for either
// half-dot phase of the write. The window check of the line model (runLine) sees a CGB WY write
// one dot earlier than Gambatte's plotPixel at xpos = WX: CGB 7 - 1 = 6, double speed 3 - 1 = 2.
// The DMG takes cc + 2 here plus its window check lag in runLine (wyLag = 1, see runLine), i.e.
// Gambatte's cc + 3 exactly. Gambatte window/arg/
// late_wy_FFto2_ly2_* (WX 0/7/$0F, SCX 0-5; WY2_2X 1 or 3 breaks _scx5_ds_2 / _ds_1).
const WY2_DMG = 2, WY2_CGB = 6, WY2_2X = 2;
// End-of-line window check, dots before the next L: a window enable (LCDC bit 5) that reaches
// the PPU before this point triggers the window for the next line when LY = WY (winEnableCheck).
// Gambatte ppu.cpp M2_LyNon0::f0 sets weMaster |= window enabled && LY = WY at line cycle 450
// (weMasterCheckPriorToLyIncLineCycle), 2 dots before the next line's mode-2 interrupt (line
// cycle 452 = the next L). PPU::update(cc) runs an event due at t <= cc before the write of cc
// is applied, so the write counts if it is applied at a cc' < L - 2, where LCD::lcdcChange
// applies it at cc' = cc on the DMG, cc + 2 on the CGB (setLcdc(data, cc + 2); double speed:
// 2 cc = 1 dot). Here the write reaches the PPU at cc + the LCDC write phase (writePhase: DMG
// -2 + PIPE_WP = -1, CGB 0 + PIPE_WP = 1, double speed -2 + 2 * PIPE_WP = 0 T). Before L - 2:
// DMG cc < L - 2, i.e. here < L - 3; CGB cc + 2 < L - 2, here (cc + 1) < L - 3; double speed
// cc + 1 dot < L - 2, here (cc) < L - 3. So 3 in all three cases (Gambatte window/
// late_enable_afterVblank_*: 2 or 4 break 1-2 of them). wyWrite uses the same point for WY
// written in HBlank: LCD::wyChange applies WY at cc + 1 + cgb, phase 0 here, which gives 3 on
// the DMG and in double speed as well (window/arg/late_wy_*: 4 breaks 6 of them); CGB single
// speed would give 4, see the CGB rule in wyWrite.
const WIN_EOL = 3, WIN_EOL_2X = 3;
// LY=LYC interrupt, single speed: requested this many dots after the comparison that raises the STAT line
// (SameBoy state 7 compares at L + 1; Gambatte LycIrq schedules the request at line cycle -2 of the
// line, two dots after its mode-2 interrupt at -4, i.e. at L + 2; gbmicrotest lyc1_int_if_edge_c,
// Gambatte ly0/lycint152_lyc0irq_ifw_1). The comparison itself (STAT flag, line) stays at L + 1, as in
// Gambatte an LYC write in the last cycles before the request no longer changes it. Double speed: none
// (with 1 or 2 T-cycles, Gambatte double-speed cases fail).
const LYC_IRQ_LAG = 1;
// LYC write that makes LY=LYC rise, CGB single speed: the interrupt is requested this many dots after
// the write reaches the PPU (Gambatte LCD::lycRegChange: cgb && !ds -> memevent_oneshot_statirq at
// cc + 5; the write is at cc there and at cc + 1 here, WP_CGB). DMG and double speed: at once
// (flagIrq). Gambatte lycEnable/lyc_ff45_trigger_delay_2 (DMG out0, CGB out2).
const LYC_W_IRQ_LAG = 4;
// Mode-2 interrupt of line 0 and of line 144, dots after the STAT line rises (line 0: L + 1 via
// the mode-2 source's last dot; line 144: V + 2 as LY becomes 144, SameBoy state 26). Gambatte
// video.cpp: mode2_irq_line_cycle_ly0 = 456 - 2 (line 0 at L + 2), and doMode2IrqEvent flags line
// 144 at mode2_irq_line_cycle = 456 - 4 like lines 1-143 (L = V + 3). Both models, both speeds.
// The CPU only sees the difference when the LCD is offset by a speed switch (Gambatte
// lcd_offset/offset1/3_lyc99int_m2irq_count_*: reads of IF one dot before / after these requests)
// and in lyc153int_m2irq_ifw_1, late_retrigger_ds_1, window late_enable_afterVblank_ds_lcdoffset1_2.
// The STAT line itself (and what a STAT read or write sees) is unchanged.
// CGB VRAM open at the start of mode 3 (dots; see m3Open)
const VRAM_OPEN_CGB = 2, VRAM_OPEN_CGB_2X = 1;
const M2_IRQ_LAG_LY0 = 1;
const M2_IRQ_LAG_144 = 1;
const HDMA_AFTER_IRQ = 1;     // HBlank DMA request, dots after the mode-0 request (SameBoy states 22 -> 33: 2 dots after STAT mode 0)
// Pixel-pipeline write phase: a CPU write to a register the fetcher / pixel mixer reads (LCDC
// bits other than the LCD enable, palettes, WX; SCX/SCY see SCROLL_LEAD) reaches the line model
// PIPE_WP dots (2 T-cycles in double speed) after the phase of WP_* / prePhase (SameBoy's
// conflict maps). FITTED: 0 fails 253 cases (Mealybug ppu, gambatte bgtiledata/bgtilemap/
// scx_during_m3/scy/window/dmgpalette_during_m3, AGE m3-bg-*). Measured against Gambatte instead
// of SameBoy the same writes are uniform: SCX, SCY and the LCDC fetcher bits (maps, tile data,
// window enable) reach the line model one dot before Gambatte's LCD applies them on the DMG,
// the CGB and in double speed alike (DMG LCDC -2 + 1 = -1 vs lcdcChange at cc; CGB 0 + 1 vs
// cc + 2; double speed -2 T + 2 T = 0 vs cc + 2 cc = 1 dot), i.e. the line model fetches one dot
// ahead of Gambatte's tile reads (see SCROLL_LEAD); WX, read by the window check rather than the
// fetcher, lands at Gambatte's own wxChange point (DMG 0 + 1 vs cc + 1, CGB 1 + 1 vs cc + 2,
// double speed 0 + 2 T vs cc + 2 cc). A derivation needs the dot of Gambatte's tile reads
// (Tile::f0..f5, doFullTiles) on this timeline; with that, PIPE_WP and SCROLL_LEAD would follow.
const PIPE_WP = 1;
// SCX and SCY: a write reaches the line model SCROLL_LEAD dots before Gambatte's LCD::scxChange /
// scyChange apply it (update(cc + 2 * cgb): DMG cc, CGB cc + 2 cc = 2 dots single speed, 1 dot
// double speed). FITTED (the same one dot as the LCDC fetcher bits above, see PIPE_WP). This
// replaces SameBoy's maps for them (DMG SCY READ_NEW -1 and SCX -2, CGB READ_OLD, CGB double
// speed SCY READ_OLD and SCX -2), which needed PIPE_WP on top and two exceptions: DMG SCY at -2
// instead of -1 (Mealybug m3_scy_change@dmg, scy_during_m3_spx08/0A@dmg) and no PIPE_WP for SCY in
// double speed (the 15 gambatte scy/scy_during_m3*_ds_*). Phases (T-cycles): DMG -1, CGB 1,
// double speed 0, the values those exceptions had arrived at.
const SCROLL_LEAD = 1;
const SPD_SHIFT = 1;
const C153 = 4;
const L153 = 7;
const KVB = 4;
const C153D = 4;
const LYDD = 1;
const WOFF = 2;
const WD = 2;
const M2W = 1;
const M2WD = 5;
const W0D = 5;
const W0S = 3;
// WY written just after the line-start window check (lineStart, at L, LY = WY) takes its trigger
// back if the write reaches the PPU less than this many dots after L (double speed W1D, CGB W1S,
// DMG W1S_DMG). Gambatte ppu.cpp M2_LyNon0::f1 makes that check (weMaster |= LY + 1 == WY) at
// line cycle 454 (weMasterCheckAfterLyIncLineCycle) = L + 2 dots, and LCD::wyChange applies WY
// at cc + 1 + cgb (update first, so an event due at that cc runs with the old WY): the write
// counts if cc + 1 + cgb < L + 2. A WY write reaches the PPU here at cc (writePhase0: phase 0).
// DMG: cc < L + 1, i.e. in the dot of L: 1. CGB single speed: cc < L, already before our check:
// 0. Double speed (cc in half dots, L + 2 dots = L + 4 cc): cc + 2 < L + 4, i.e. cc < L + 1 dot:
// 1. Gambatte window/arg late_wy_1toFF_2, late_wy_2toFF_2 (DMG out0, CGB out3) need the DMG take
// back (0 breaks both; 2 and 3 pass too: writes land on a 4-dot grid).
const W1D = 1;
const W1S = 0;
const W1S_DMG = 1;
const WEOLD = 1;
const WEOLS = 1;
const OAMB = 1;
// CGB palette data lock (see palBlocked), dots after STAT shows mode 3 / mode 0. Gambatte
// video.cpp cgbpAccessible: locked from line cycle 80 - double speed (STAT mode 3 from 77, so
// 3 dots, double speed 2) to m0Time + 2 CPU cycles (STAT mode 0 from m0Time - 2: 4 CPU cycles,
// i.e. 4 dots, double speed 2).
const PB3 = 3, PB3D = 2;
const PB0 = 4, PB0D = 2;
// Post-boot PPU phase (no boot ROM run): the dots the PPU has run since LCD on, at PC = $0100,
// on the timeline of this core (SameBoy event e = this core's e + 4, see above). DMG: the boot
// ROM hands over in line 153, 396 dots in (Gambatte initstate / gbmicrotest poweron_*, "57..60
// dots before line 0's OAM scan"); CGB: in line 144, 164 dots in (Gambatte initstate, CGB).
const BOOT_DOTS_DMG = 153 * 456 + 396 + 4;
const BOOT_DOTS_CGB = 144 * 456 + 164 + 4;
const MODE3_MIN = 172;
const MODE3_MAX = 289;
const FRAME_DOTS = 70224;
// ---- Mode 3 dot model (see runLine) ----------------------------------------
// A dot-accurate model of the BG/window fetcher, the BG FIFO, object fetches and the pixel
// output, run lazily up to the current dot. In 'accurate' mode it draws every line; in 'fast'
// mode only lines with a pixel-affecting register write during mode 3 (see the header above).
// Dot numbers below are in units of this.cycles during mode 3. A CPU write reaches the model
// at the T-cycle given by writePhase() (the CPU brings the PPU to exactly that T-cycle first,
// see CPU.syncPpu), so the model needs no per-register write latency of its own.
// First real BG tile enters the FIFO at this dot; a dummy tile (8 discarded pixels) at
// PX0 - 8; then SCX%8 more pixels are discarded, so pixel x is output at dot PX0 + SCX%8 + x
// plus stalls. STAT reports mode 0 from the dot in which the last (160th) pixel is pushed
// (SameBoy Core/display.c: mode 0 is entered in the same dot as position_in_line reaches
// 160, in single speed), i.e. END_LAG = 1 between that dot and `end` (the dot after it).
// With the 172-dot minimum mode 3 (Pan Docs "Mode 3 length") that fixes PX0 = 172 - 160 + 1.
// (Before the CPU wrote PPU registers at their own phase this was 15, with every write
// latency 2 dots larger to compensate.)
const END_LAG = 1;
const PX0 = MODE3_MIN - 160 + END_LAG;
// DMG window start state (Gambatte PPUPriv::winDrawState, see w166S): the line's window decision
// (M3Start::f0, line cycle 83: win_draw_start and window enabled -> window drawn from the first
// tile) is taken at dot W3_START - 1 of mode 3; an LCDC write applied up to that dot (cycles <
// W3_START) is still "before mode 3". Gambatte window/on_screen/wxA6_late_we_reenable_2/3 (writes
// at dot 2 / 6 either side) and window/late_disable_* (the WX = n window start check is
// 4 + SCX % 8 + 1 + n dots after it: DMG M3Start::f1 spin + nextCall(1)) fix it at 4.
const W3_START = 5;
// Cost of a window start (Gambatte StartWindowDraw::f0..f5): the fetcher restarts, FETCH_DOTS dots without output.
const WIN_START_DOTS = 6;
// (Lines with an object fetch no longer end early: the former measured OBJ_END_EARLY = 3 of
// single speed was the old line start's offset; with the SameBoy line timeline it is 0.)
// Accurate mode: mode 3 can only end once the model is within this many dots of its last pixel
// (bounds the look-ahead in m3End).
const END_WINDOW = END_LAG;
// The line is completed (drawn, window line counter advanced) this many dots into mode 0, so
// writes during the last pixels (up to END_LAG + 3 dots after mode 0 started) still count.
const LINE_TAIL = 8;
// BG fetcher: tile map read, tile data low and high read this many dots after the FIFO
// was (re)filled; the fetched tile can be pushed FETCH_DOTS dots after the fetch started.
const F_MAP = 0, F_LO = 2, F_HI = 4, FETCH_DOTS = 6;
const CGB_DATA_LATE = 1; // CGB: tile data reads one dot later
// Object fetch: tile data low/high read when this many stall dots are left.
const OBJ_LO_AT = 2, OBJ_HI_AT = 0;
const CGB_OBJ_LO_AT = 3; // CGB: low byte read a dot earlier (m3_lcdc_obj_size_change_scx)
// CPU write phases of the PPU registers (see writePhase): T-cycles relative to the end of the
// writing M-cycle (the CPU's T_WRITE), from SameBoy Core/sm83_cpu.c cycle_write() and its
// dmg/cgb/cgb_double conflict maps: GB_CONFLICT_READ_OLD 0, READ_NEW -1, WRITE_CPU +1,
// SCX_DMG_AND_CGB_DOUBLE -2, PALETTE_DMG -2 (old | new for one T-cycle, then new),
// PALETTE_CGB -2 on CGB-D/E and -1 on CGB-C and older, DMG_LCDC -2, WX_DMG 0 (with the
// "WX just changed" dot, see runLine), LCDC_CGB 0, LCDC_CGB_DOUBLE -2.
const WP_DMG = new Int8Array(0x30);       // indexed by addr - 0xFF40 (FF40-FF6F)
const WP_CGB = new Int8Array(0x30);
const WP_CGB_2X = new Int8Array(0x30);
WP_DMG[0x00] = -2;                                                  // LCDC (SCX, SCY: see SCROLL_LEAD)
// DMG LCDC fetcher bits at -2 (+ PIPE_WP), not SameBoy's DMG_LCDC -1: Gambatte lcdcChange applies
// them at cc, so this is Gambatte's point less one dot as for SCX/SCY (see PIPE_WP, prePhase).
WP_DMG[0x07] = WP_DMG[0x08] = WP_DMG[0x09] = -2;                    // BGP, OBP0, OBP1
WP_CGB[0x07] = WP_CGB[0x08] = WP_CGB[0x09] = -2;                    // (CGB-C: -1, see writePhase)
WP_CGB[0x0B] = 1; WP_CGB[0x05] = 1;                                 // WX, LYC
// Two-step writes (a first value at one T-cycle, the written value at a later one; see
// prePhase/preWrite, done by CPU.wr): STAT_DMG (the DMG "STAT write" bug: STAT is $FF for one
// T-cycle), DMG_LCDC (BG_EN / OBJ_EN one T-cycle after the other bits; LCDC then has phase -1),
// LCDC_CGB_DOUBLE (BG_EN and the LCD enable 2 T-cycles after the other bits). Not modelled
// from those maps: STAT_CGB(_DOUBLE) (see prePhase) and the TILE_SEL glitch windows of
// LCDC_CGB(_DOUBLE) (the CGB TILE_SEL rule in lmFetch stands in).
WP_CGB_2X[0x00] = -2;                                               // LCDC
// prePhase(): no first step.
const NO_PRE = 99;
// Bit-reversed bytes (horizontal flip of a tile row)
const REV8 = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
    let r = 0;
    for (let b = 0; b < 8; b++) if (i & (1 << b)) r |= 0x80 >> b;
    REV8[i] = r;
}

function newLineModel() {
    return {
        slow: false,   // current line rendered by the dot model
        dot: 0,        // next dot to simulate
        lx: 0,         // X of the next pixel popped from the BG FIFO (< 0: discarded)
        fifoN: 0,      // pixels left in the BG FIFO (one tile)
        p: 0,          // dot at which the FIFO was last (re)filled / the fetcher restarted
        stage: 0,      // fetcher: 0 = map read due, 1 = low, 2 = high, 3 = tile ready
        lo: 0, hi: 0, attr: 0,                  // tile in the FIFO
        fTile: 0, fAttr: 0, fLo: 0, fHi: 0, fRow: 0, fWin: false, // tile being fetched
        stall: 0,      // dots left of an object fetch stall
        sprPend: -1,   // object being fetched
        oLo: 0, oHi: 0, // its tile data
        sprIdx: 0,     // next object in X order
        tileUsed: false, x0Used: false, drawn: false,
        outLcdc: 0,    // LCDC in the dot last run (prevLcdc of the next one)
        prevLcdc: 0,   // LCDC in the previous dot
        win: false,    // fetcher in window mode
        winX: 0, bgX: 0, winCount: 0,
        winLx: 0,      // X at which the window was last activated
        wxDot: -1,     // dot from which a WX written during this line applies
        win0: false,   // window enabled in LCDC when mode 3 started
        insZero: false, // DMG window glitch pixel pending
        // CGB: window in its first fetch, and the BG state when it started (see runLine)
        winPre: false, svLo: 0, svHi: 0, svAttr: 0, svN: 0, svStage: 0, svP: 0, svBgX: 0,
        svFLo: 0, svFHi: 0, svFAttr: 0, svFRow: 0, svFTile: 0, svUsed: false,
        end: -1,       // dot after the last pixel
        hold: 0,       // DMG: dots left of a window start that was cancelled in its first dot (output paused)
        e166: false,   // DMG WX = 166: the window start check of this line (xpos 166) has been made
        g166: -1, g166Seen: false, // early mode-0 source (CGB WX = 166, objects at X 167): its dot, taken (see step)
        scyNow: 0, scyPrev: 0, // SCY in the current / previous dot
        scxNow: 0, scxPrev: 0, // SCX in the current / previous dot
        // accurate mode: `end` / `drawn` as found by a look-ahead of m3End (-1: none). Valid
        // until the next pixel-affecting register write (m3Sync clears it).
        pEnd: -1, pDrawn: false,
        ord: new Uint8Array(10),     // objects in X order (index into spO/spX/spRow)
        oCol: new Uint8Array(176),   // object pixels by X + 8: colour 1..3 (0 = none)
        oAttr: new Uint8Array(176),  // palette base | 0x80 behind BG
        oIdx: new Uint8Array(176),   // OAM offset (CGB priority)
    };
}
// Scratch copy of the line model for timing look-ahead (m3End, predictMode3Len): runLine runs
// on it with dry = true, which only touches its scalar fields (its typed arrays are shared
// with the real model and only read). Module-level: never part of a PPU's state.
const DRY = newLineModel();
const BIG = 0x7FFFFFFF;
// DRY <- m (every scalar field; Object.assign is several times slower here)
function lmToDry(m) {
    const d = DRY;
    d.slow = m.slow; d.dot = m.dot; d.lx = m.lx; d.fifoN = m.fifoN; d.p = m.p; d.stage = m.stage;
    d.lo = m.lo; d.hi = m.hi; d.attr = m.attr;
    d.fTile = m.fTile; d.fAttr = m.fAttr; d.fLo = m.fLo; d.fHi = m.fHi; d.fRow = m.fRow; d.fWin = m.fWin;
    d.stall = m.stall; d.sprPend = m.sprPend; d.oLo = m.oLo; d.oHi = m.oHi; d.sprIdx = m.sprIdx;
    d.tileUsed = m.tileUsed; d.x0Used = m.x0Used; d.drawn = m.drawn;
    d.outLcdc = m.outLcdc; d.prevLcdc = m.prevLcdc;
    d.win = m.win; d.winX = m.winX; d.bgX = m.bgX; d.winCount = m.winCount; d.winLx = m.winLx;
    d.hold = m.hold; d.e166 = m.e166; d.wxDot = m.wxDot; d.win0 = m.win0; d.insZero = m.insZero; d.end = m.end;
    d.winPre = m.winPre; d.svLo = m.svLo; d.svHi = m.svHi; d.svAttr = m.svAttr; d.svN = m.svN;
    d.svStage = m.svStage; d.svP = m.svP; d.svBgX = m.svBgX; d.svFLo = m.svFLo; d.svFHi = m.svFHi;
    d.svFAttr = m.svFAttr; d.svFRow = m.svFRow; d.svFTile = m.svFTile; d.svUsed = m.svUsed;
    d.scyNow = m.scyNow; d.scyPrev = m.scyPrev; d.scxNow = m.scxNow; d.scxPrev = m.scxPrev; d.pEnd = m.pEnd; d.pDrawn = m.pDrawn;
    d.ord = m.ord; d.oCol = m.oCol; d.oAttr = m.oAttr; d.oIdx = m.oIdx;
    return d;
}
// OAM bug: row accessed by the OAM scan = (dots into mode 2) / 4 + this (see PPU.oamBug).
// The CPU calls in at the end of its M-cycle, so the first M-cycle of mode 2 shows
// cycles 0..3 -> row 1 (row 0 is never corrupted); blargg oam_bug 4/5 pin this down.
const OAM_BUG_ROW_OFFSET = 1;

class PPU {
    constructor(mmu) {
        this.mmu = mmu;

        // Registers
        this.lcdc = 0;
        this.stat = 0;
        this.scy = 0;
        this.scx = 0;
        this.ly = 0;
        this.lyc = 0;
        this.bgp = 0;
        this.obp0 = 0;
        this.obp1 = 0;
        this.wy = 0;
        this.wx = 0;
        this.windowLine = 0;
        this.windowEnableLatch = false;

        // CGB Palettes (64 bytes each = 8 palettes x 4 colours x 2 bytes)
        this.cgbBgPal = new Uint8Array(64);
        this.cgbObjPal = new Uint8Array(64);
        this.bgpi = 0; // FF68
        this.obpi = 0; // FF6A

        // Framebuffer: ImageData in the browser, plain RGBA buffer elsewhere (Node tests)
        if (typeof ImageData !== 'undefined') {
            this.frameBuffer = new ImageData(160, 144);
        } else {
            this.frameBuffer = { width: 160, height: 144, data: new Uint8ClampedArray(160 * 144 * 4) };
        }
        this.pix32 = new Uint32Array(this.frameBuffer.data.buffer);
        this.canvas = (typeof document !== 'undefined') ? document.getElementById('screen') : null;
        this.ctx = this.canvas ? this.canvas.getContext('2d') : null;

        this.mode = 2;
        this.cycles = 0;
        this.halfT = 0; this.dsLast = undefined;        // CGB double speed: a CPU T-cycle (half a dot) not yet run (see tick())
        this.stallLock = 0;    // speed-switch stall: 0 none, 1 no VRAM/OAM access, 2 no OAM (see speedStall)
        this.lineBlack = false; // current line's pixels are black (stallLock 1 when its mode 3 began)
        this.frameComplete = false;
        this.statLine = false; // STAT interrupt line (for rising-edge detection)
        this.initTimeline();

        // DMG shades -> RGB (single place to change the look)
        this.colors = DEFAULT_DMG_COLORS.map(c => c.slice());

        // Precomputed packed palettes
        this.colors32 = new Uint32Array(4);
        this.dmgBg32 = new Uint32Array(4);
        this.dmgObj32 = new Uint32Array(8);   // [0..3]=OBP0, [4..7]=OBP1
        this.cgbBg32 = new Uint32Array(32);
        this.cgbObj32 = new Uint32Array(32);

        // Per-line scratch (preallocated)
        this.bgIdx = new Uint8Array(160);     // BG colour index 0..3
        this.bgPrio = new Uint8Array(160);    // CGB BG-attribute priority
        this.sprDone = new Uint8Array(160);   // pixel already claimed by a sprite
        // Sprites selected by the OAM scan of the current line (OAM index order)
        this.spCount = 0;
        this.spO = new Uint8Array(10);        // OAM byte offset (index * 4)
        this.spX = new Int16Array(10);        // screen X of leftmost pixel
        this.spRow = new Uint8Array(10);      // unflipped row within the object (0..15)
        this.spOrder = new Uint8Array(10);    // priority order, winner first
        this.spH16 = false;                   // object height at scan time
        this.penOrder = new Uint8Array(10);   // scratch for computeMode3Len
        this.penSeen = new Int16Array(11);
        this.eCnt = new Int8Array(40); this.eY = new Uint8Array(40); this.eX = new Uint8Array(40); this.eBig = new Uint8Array(40);
        this.szHist = []; this.szHist0 = 0;

        // Line state
        this.lineScx7 = 0;         // SCX & 7 latched at the start of mode 3
        this.selGlitch = 0;        // CGB TILE_SEL glitch data latch (see lmFetch)
        this.hdmaDue = false;      // CGB: this HBlank's DMA block has not been started yet
        this.lm = newLineModel();  // mode 3 dot model (lines with mid-mode-3 writes)
        // CPU-CGB hardware revision modelled by the dot model: 'D' (default, also stands for E) or
        // 'C'. Revision C re-reads SCY for each tile data fetch (see lmFetch), like the DMG.
        // A hardware property: kept across reset(), saved in states (older states: 'D').
        this.cgbRevision = 'D';
        this.linePending = false;  // mode 3 over, line not completed yet (see LINE_TAIL)
        this.mode3Len = MODE3_MIN; // length of the current line's mode 3
        this.winTriggered = false; // window drawn on the current line
        this.lyCmp = -2;           // line compared with LYC if not LY (see updateLycFlag)
        this.skipFrame = false;    // first frame after LCD on: not shown (blankFirstFrame)
        this.lcdOnLine = false;    // first line after LCD turn-on (pseudo mode 0)
        this.m3First = false;      // mode 3 of the LCD-on line (see m3Open)
        // Renderer: 'accurate' (dot-stepped state machine for every line) or 'fast' (whole-line
        // renderer, see the header). Host setting: saved in states for reference, not restored
        // by load(). Change it between frames (a switch in mid-line may leave that one line with
        // the other renderer's timing).
        this.accuracy = 'accurate';
        this.scanIdx = 0;          // accurate: next OAM entry the mode-2 scan looks at (40 = done)
        this.busY = 0; this.busX = 0; // mode-2 bus: Y/X of the last OAM entry the scan read

        // SGB State
        this.sgbMask = 0; // 0=Cancel, 1=Freeze, 2=Black, 3=Color0
        this.sgbFreezeFrames = 0;
        this.sgbPalettes = new Uint16Array(2048); // 4KB system palette memory (PAL_TRN)
        this.sgbPalettesLoaded = false;
        this.sgbPal = new Uint16Array(16);        // 4 palettes x 4 colours, BGR555
        this.sgbColorEnabled = false;
        // SGB / colour (host-side, not saved): CGB colour LUT (see colorLut) and the SGB output
        // hook. While sgbOut is set (an active SGB, see js/sgb.js) the line renderers write
        // shade indices 0..3 into sgbOut.shades instead of RGBA, and sgbOut.frameDone() turns
        // them into colours per 8x8 cell when the frame is finished.
        this.lut = colorLut('raw');
        this.sgbOut = null;

        this.rebuildAllPalettes();
    }

    // Post-boot reset. handOver: also run the PPU to where the boot ROM hands over (the machine's
    // reset; without it, unit tests start at line 0's mode 2). cold: see coldReset (the machine
    // passes it; the boot ROM path ignores handOver).
    reset(cold = false, handOver = false) {
        this.setSgbOutput(null); // an SGB game before this one; SGB.reset attaches it again if needed
        if (this.mmu.bootRomActive) { this.coldReset(); return; }
        this.lcdc = 0x91;
        this.scy = 0;
        this.scx = 0;
        this.ly = 0;
        this.lyc = 0;
        this.bgp = 0xFC; // post-boot value
        // The boot ROMs never write OBP0/OBP1: they keep their power-on value, FF on DMG/SGB and
        // 00 on CGB/AGB (wilbertpol boot_hwio-G/-C, gbmicrotest poweron_obp0/obp1_000).
        this.obp0 = this.obp1 = this.mmu.cgbHardware ? 0x00 : 0xFF;
        this.updateDmgPalette(1); this.updateDmgPalette(2);
        this.wy = 0;
        this.wx = 0;
        this.windowLine = 0;
        this.windowEnableLatch = false;
        this.frameComplete = false;

        // CGB boot ROM in DMG-compatibility mode has already loaded 8 BG and 16 OBJ palette bytes
        // (auto-increment on), leaving the index registers at 0x88 / 0x90.
        const compat = !!this.mmu.cgbHardware && !this.mmu.cgbMode;
        this.bgpi = compat ? 0x88 : 0;
        this.obpi = compat ? 0x90 : 0;
        this.mmu.opri = compat ? 1 : 0; // compat mode: DMG-style object priority

        // CGB palettes start as a grayscale fallback (compat mode)
        const grey = [0x7FFF, 0x56B5, 0x294A, 0x0000];
        for (let i = 0; i < 8; i++) {
            for (let c = 0; c < 4; c++) {
                this.cgbBgPal[i * 8 + c * 2] = grey[c] & 0xFF;
                this.cgbBgPal[i * 8 + c * 2 + 1] = grey[c] >> 8;
                this.cgbObjPal[i * 8 + c * 2] = grey[c] & 0xFF;
                this.cgbObjPal[i * 8 + c * 2 + 1] = grey[c] >> 8;
            }
        }

        // A CGB game on a CGB: the boot ROM only loads OBJ palette RAM for DMG-compatibility games, so
        // it keeps the content it powers up with: a measured hardware power-on dump (Gambatte
        // libgambatte/src/initstate.cpp cgbObjpDump, its initial CGB OBJ palette state). Visible in
        // Gambatte scx_during_m3_spx2*, scx_attrib_during_m3_spx2_ds: the only sprite pixel on screen
        // (OAM X = 2 -> x 0, colour 2 of OBJ palette 0 = $4261) is that stored value, not the grey ramp.
        if (this.mmu.cgbHardware && this.mmu.cgbMode) this.cgbObjPal.set(CGB_OBJP_POWER_ON);

        // SGB state
        this.sgbMask = 0;
        this.sgbFreezeFrames = 0;
        this.sgbPalettes.fill(0);
        this.sgbPalettesLoaded = false;
        this.sgbPal.fill(0);
        this.sgbColorEnabled = false;

        this.cycles = 0;
        this.halfT = 0; this.dsLast = undefined;
        this.stallLock = 0;
        this.lineBlack = false;
        this.mode = 2;
        this.mode3Len = MODE3_MIN;
        this.lineScx7 = 0;
        this.selGlitch = 0;
        this.hdmaDue = false;
        this.lm.slow = false;
        this.linePending = false;
        this.winTriggered = false;
        this.lyCmp = -2; this.skipFrame = false;
        this.lcdOnLine = false; this.m3First = false;
        this.spCount = 0;
        this.scanIdx = 0;
        this.stat = 0x80 | 2;       // writable bits clear, mode 2
        this.statLine = false;
        this.initTimeline();
        // Not modelled yet: the DMG boot ROM hands over in line 153 (LY already 0), 57..60 dots
        // before line 0's OAM scan (gbmicrotest poweron_*: all 61 PPU ones pass there, none at 56
        // or 61). Starting there passes ~36 more suite ROMs but fails 8 gbmicrotest
        // hblank_int_scx{1,2,5,6}_if_d/_nops_a, which then show the DMG mode-0 interrupt 2 dots
        // late for SCX = 1, 2, 5, 6 (see the report); so the PPU still starts at line 0's mode 2.
        this.updateLycFlag();
        this.updateStatLine(false);

        this.rebuildAllPalettes();
        this.bootVram();
        if (handOver) this.runBootPhase();

        // Blank screen (light shade of the DMG palette)
        this.pix32.fill(pack(0x9b, 0xbc, 0x0f));
        if (this.ctx) this.renderFrame();
    }

    // Power-on state for a run through a user-supplied boot ROM (mmu.bootRomActive): LCD off,
    // LY=0, every register 0. CGB palette RAM: BG white (7FFF), OBJ unspecified on hardware, so
    // FF here. VRAM/OAM are cleared by MMU.startBoot().
    coldReset() {
        this.lcdc = 0; this.scy = 0; this.scx = 0; this.ly = 0; this.lyc = 0;
        this.bgp = 0; this.obp0 = 0; this.obp1 = 0; this.wy = 0; this.wx = 0;
        this.windowLine = 0;
        this.windowEnableLatch = false;
        this.frameComplete = false;
        this.bgpi = 0; this.obpi = 0;
        this.mmu.opri = 0;
        for (let i = 0; i < 64; i += 2) { this.cgbBgPal[i] = 0xFF; this.cgbBgPal[i + 1] = 0x7F; }
        this.cgbObjPal.fill(0xFF);

        this.sgbMask = 0;
        this.sgbFreezeFrames = 0;
        this.sgbPalettes.fill(0);
        this.sgbPalettesLoaded = false;
        this.sgbPal.fill(0);
        this.sgbColorEnabled = false;

        // As after writing LCDC with the LCD turned off (see writeByte)
        this.cycles = 0;
        this.halfT = 0; this.dsLast = undefined;
        this.stallLock = 0;
        this.lineBlack = false;
        this.mode = 0;
        this.mode3Len = MODE3_MIN;
        this.lineScx7 = 0;
        this.selGlitch = 0;
        this.hdmaDue = false;
        this.lm.slow = false;
        this.linePending = false;
        this.winTriggered = false;
        this.lyCmp = -2; this.skipFrame = false;
        this.lcdOnLine = false; this.m3First = false;
        this.spCount = 0;
        this.scanIdx = 0;
        this.stat = 0x80;
        this.statLine = false;
        this.initTimeline();
        this.updateLycFlag();
        this.updateStatLine(false);

        this.rebuildAllPalettes();
        this.pix32.fill(pack(0x9b, 0xbc, 0x0f));
        if (this.ctx) this.renderFrame();
    }

    // VRAM as the boot ROM leaves it (the boot ROM itself is not run): the ® tile ($8190,
    // tile $19; on DMG and CGB) and, on DMG, the logo decompressed from the cartridge header
    // into tiles 1-24 plus its tile map. Only done for a cartridge that carries the logo.
    // Post-boot reset: run the PPU from LCD on to where the boot ROM hands over (BOOT_DOTS_*),
    // without interrupts reaching IF (the boot ROM leaves IF as the reset path sets it).
    runBootPhase() {
        if (this.sgbOut) return; // SGB boot ROM: hand-over phase not known
        const iff = this.mmu.io[0x0F], acc = this.accuracy;
        this.accuracy = 'fast';
        // AGB: its boot ROM hands over one M-cycle later (Gambatte initstate: videoCycles + agb * 4)
        const io = this.mmu.ioHandler, agb = this.mmu.cgbHardware && !!(io && io.cpu && io.cpu.gbaMode);
        this.step(this.mmu.cgbHardware ? BOOT_DOTS_CGB + (agb ? 4 : 0) : BOOT_DOTS_DMG);
        this.accuracy = acc;
        this.lm.slow = false;
        this.mmu.io[0x0F] = iff;
        this.frameComplete = false;
    }

    bootVram() {
        const rom = this.mmu.rom, vram = this.mmu.vram;
        if (!rom || rom.length < 0x150 || rom[0x104] !== 0xCE || rom[0x105] !== 0xED || !vram) return;
        const reg = [0x3C, 0x42, 0xB9, 0xA5, 0xB9, 0xA5, 0x42, 0x3C];
        for (let r = 0; r < 8; r++) { vram[0x190 + r * 2] = reg[r]; vram[0x191 + r * 2] = 0; }
        if (this.mmu.cgbHardware) return;
        const dbl = (n) => { let v = 0; for (let b = 0; b < 4; b++) if (n & (1 << b)) v |= 3 << (b * 2); return v; };
        let a = 0x10;
        for (let i = 0; i < 48; i++) {
            const v = rom[0x104 + i];
            for (const n of [v >> 4, v & 15]) {
                for (let k = 0; k < 2; k++) { vram[a] = dbl(n); vram[a + 1] = 0; a += 2; }
            }
        }
        for (let i = 0; i < 12; i++) { vram[0x1904 + i] = i + 1; vram[0x1924 + i] = i + 13; }
        vram[0x1910] = 0x19;
    }

    // ---- Palette caches ------------------------------------------------

    setDmgColors(colors) {
        this.colors = colors.map(c => c.slice());
        this.rebuildDmgPalettes();
    }

    // SGB / colour: CGB colour correction mode ('raw', 'cgb', 'gba'; see colorLut).
    setColorCorrection(mode) {
        this.lut = colorLut(mode);
        this.rebuildAllPalettes();
    }

    // SGB / colour: attach (out = { shades: Uint32Array(160*144), frameDone() }) or detach (null)
    // the SGB output stage. Only an active SGB attaches it; otherwise nothing changes.
    setSgbOutput(out) {
        if (out === this.sgbOut) return;
        this.sgbOut = out || null;
        this.pix32 = out ? out.shades : new Uint32Array(this.frameBuffer.data.buffer);
        this.rebuildDmgPalettes();
    }

    rebuildAllPalettes() {
        this.rebuildDmgPalettes();
        const lut = this.lut;
        for (let i = 0; i < 32; i++) {
            this.cgbBg32[i] = lut[(this.cgbBgPal[i * 2] | (this.cgbBgPal[i * 2 + 1] << 8)) & 0x7FFF];
            this.cgbObj32[i] = lut[(this.cgbObjPal[i * 2] | (this.cgbObjPal[i * 2 + 1] << 8)) & 0x7FFF];
        }
    }

    rebuildDmgPalettes() {
        for (let s = 0; s < 4; s++) {
            if (this.sgbOut) {
                this.colors32[s] = s; // SGB: shade index, coloured by sgbOut.frameDone()
            } else if (this.sgbColorEnabled) {
                this.colors32[s] = pack555(this.sgbPal[s]);
            } else {
                const c = this.colors[s];
                this.colors32[s] = pack(c[0], c[1], c[2]);
            }
        }
        this.updateDmgPalette(0);
        this.updateDmgPalette(1);
        this.updateDmgPalette(2);
    }

    // which: 0=BGP 1=OBP0 2=OBP1
    updateDmgPalette(which) {
        const reg = which === 0 ? this.bgp : (which === 1 ? this.obp0 : this.obp1);
        const dst = which === 0 ? this.dmgBg32 : this.dmgObj32;
        const off = which === 2 ? 4 : 0;
        for (let i = 0; i < 4; i++) dst[off + i] = this.colors32[(reg >> (i * 2)) & 3];
    }

    updateCgbEntry(isObj, byteIdx) {
        const pal = isObj ? this.cgbObjPal : this.cgbBgPal;
        const i = byteIdx >> 1;
        (isObj ? this.cgbObj32 : this.cgbBg32)[i] = this.lut[(pal[i * 2] | (pal[i * 2 + 1] << 8)) & 0x7FFF];
    }

    // ---- Registers ------------------------------------------------------

    readByte(addr) {
        switch (addr) {
            case 0xFF40: return this.lcdc;
            case 0xFF41:
                // First dot of a line (L): the mode bits already read 0 (state 6: STAT &= ~3),
                // mode 2 follows at L + 1; on CGB line 0 keeps mode 1 for that dot (SameBoy), except on
                // CGB-C in single speed, which reads mode 0 there like the DMG (AGE stat-mode, Gambatte
                // ly0/lycint152_ly0stat); CGB-E and double speed read mode 1.
                if (this.m2a && this.mode === 2 && (this.lcdc & 0x80))
                    return (this.stat & ~0x03) | (this.ly === 0 && this.mmu.cgbHardware && (this.cgbRevision !== 'C' || this.dsNow()) ? 0x81 : 0x80);
                return this.stat | 0x80;
            case 0xFF42: return this.scy;
            case 0xFF43: return this.scx;
            case 0xFF44: return this.lyRead();
            case 0xFF45: return this.lyc;
            case 0xFF47: return this.bgp;
            case 0xFF48: return this.obp0;
            case 0xFF49: return this.obp1;
            case 0xFF4A: return this.wy;
            case 0xFF4B: return this.wx;

            case 0xFF68: return this.bgpi;
            case 0xFF69: return this.palBlocked() ? 0xFF : this.cgbBgPal[this.bgpi & 0x3F];
            case 0xFF6A: return this.obpi;
            case 0xFF6B: return this.palBlocked() ? 0xFF : this.cgbObjPal[this.obpi & 0x3F];
        }
        return 0xFF;
    }

    // LY read. CGB: LY changes bit by bit, so a read in the dots just before the change returns the old
    // AND the new value (LY & (LY + 1)). Measured against AGE lcd-align-ly (its expected rows "glitch:
    // LY & (LY + 1)"; SameBoy has no such glitch, it changes LY with one write). On this timeline (L = the
    // start of the next line on the 456-dot grid; the LY register of lines 1-143 changes at L, that of
    // lines 144-153 at V + 2 = L - 1): the glitch covers the reads at L - 1 (CGB-D/E in single speed, all
    // models in double speed) and at L - 2 and L - 1 (CGB-B/C in single speed); L - 3 reads the old, L the
    // new value (lines 144-153: V + 3 - w .. V + 2). Not on the DMG (no data).
    lyRead() {
        const ly = this.ly;
        if (!this.mmu.cgbHardware || !(this.lcdc & 0x80)) return ly;
        const w = !this.dsNow() && this.cgbRevision === 'C' ? 2 : 1;
        if (this.inV) {
            const c = this.cycles;
            return (c >= 3 - w && c <= 2 && this.vstep <= 1) ? ((this.vline - 1) & this.vline) : ly;
        }
        if (this.mode === 0 && !this.lcdOnLine && ly < 143) {
            const rem = LINE_DOTS - MODE2_DOTS - this.mode3Len + this.hbAdj - this.cycles; // dots to L
            if (rem >= 1 && rem <= w) return ly & (ly + 1);
        }
        return ly;
    }

    // At the start of lines 1-153 (see lineStart / vbLine) the PPU compares no line with LYC (SameBoy display.c:
    // ly_for_comparison = -1 for the first dots of every line but line 0). DMG and CGB up to
    // revision C then clear the LY=LYC flag; CGB-D/E keep its last value (SameBoy
    // GB_STAT_update: the flag is only updated while ly_for_comparison != -1 or on <= CGB-C;
    // wilbertpol ly_lyc_144-C).
    // Double speed, lines 1-143: the flag of the old line stays readable through the dot of L (Gambatte getStat:
    // lycCmp.timeToNextLy > 2 with getLycCmpLy's 2 + 2 * ds offset keeps it to G - 6 T = L + 2 T, our compare;
    // single speed it ends at L). lycint_lycflag_ds_3, ly0 lycint152_lyc0flag_ds_3, enable_display
    // frame0/1_m2stat_count_ds_1.
    lycClearsEarly() {
        return (!this.mmu.cgbHardware || this.cgbRevision === 'C') && !(this.dsNow() && !this.inV);
    }

    // CPU access to OAM is blocked during the OAM scan and pixel transfer, and from the
    // moment LY changes at the end of HBlank (next line's OAM scan is about to start).
    oamBlocked() {
        if (!(this.lcdc & 0x80)) return false;
        const m = this.mode;
        if (m === 3) return true;
        const cgb = this.mmu.cgbHardware;
        // From L (SameBoy state 6: oam_read_blocked) to mode 0. Not modelled yet: SameBoy keeps it open at L on
        // CGB-B/C in double speed (!cgb_double_speed || model >= CGB_D); that fixes AGE oam-read-dmgC-cgbBC and
        // Gambatte oam_access/preread_ds_1 but fails preread_ds_lcdoffset1_2 until the speed-switch shift is in.
        if (m === 2) return !(OAMB && this.m2a && cgb && this.cgbRevision === 'C' && this.dsNow() && !this.halfT);
        // Single speed, CGB-D/E: the end of mode 3 sets oam_read_blocked = (model >= CGB_D), so OAM
        // stays blocked for the first mode-0 dot, until the HBlank request (state 22). DMG, CGB-B/C
        // and double speed (no such step) open it with STAT's mode 0.
        return m === 0 && this.m0a && cgb && this.cgbRevision !== 'C';
    }

    // CPU access to VRAM is blocked during pixel transfer, and in the last M-cycle of the
    // OAM scan (not on the first line after LCD on, which has no OAM scan).
    vramBlocked() {
        if (!(this.lcdc & 0x80)) return false;
        const m = this.mode;
        if (m === 3) return !this.m3Open();
        // SameBoy display.c, OAM entry 37 (L + 77): vram_read_blocked = !GB_is_cgb. Only the DMG
        // blocks VRAM in the last 4 dots of the OAM scan; the CGB blocks it as mode 3 starts.
        return m === 2 && !this.mmu.cgbHardware && this.cycles >= MODE2_DOTS - 4;
    }

    // LCD-on line, CGB in single speed: VRAM (read and write) stays open for the first 5 dots of
    // mode 3 (SameBoy display states 37/38: vram_*_blocked = cgb_double_speed as STAT shows mode 3,
    // true 2 + 3 dots later; the DMG and double speed block at once).
    // Other lines, CGB: VRAM (read and write) stays open for the first VRAM_OPEN_CGB dots of mode 3
    // (Gambatte vramReadable / vramWritable: lineCycles + ds < 79, i.e. up to G + 79 = L + 83 single
    // speed, L + 82 double speed). Gambatte vram_m3/preread/prewrite_lcdoffset2_1 and _ds_lcdoffset1_1,
    // dma/hdma_late_enable_lcdoffset3_1 (the CPU access lands one or two dots into mode 3 only when
    // the LCD is offset by a speed switch).
    m3Open() {
        if (!this.mmu.cgbHardware) return false;
        if (!this.m3First) return this.cycles < (this.dsNow() ? VRAM_OPEN_CGB_2X : VRAM_OPEN_CGB);
        return this.cycles < 5 && !this.dsNow();
    }

    // Writes are blocked slightly later than reads: OAM writes during the OAM scan except its
    // last M-cycle (DMG; the CGB blocks it too) and during pixel transfer; VRAM writes during pixel
    // transfer only.
    oamWriteBlocked() {
        if (!(this.lcdc & 0x80)) return false;
        const m = this.mode;
        // LCD-on line: SameBoy sets oam_write_blocked 2 dots before STAT shows mode 3 (display
        // states 2/34: MODE2_LENGTH - 4 dots after the LCD start, then a 2-dot sleep).
        if (this.lcdOnLine && m === 0) return this.cycles >= LCD_ON_M3 - 2;
        // DMG: oam_write_blocked is only set by display state 7 (L + 1); at L itself (state 6, STAT already
        // 0) a write still lands (gbmicrotest oam_write_l0_e, mooneye lcdon_write_timing-GS). The CGB blocks
        // from state 35, 2 dots before L (not changed here).
        if (m === 2 && this.m2a && !this.mmu.cgbHardware) return false;
        // The open last M-cycle of the scan is DMG only: Gambatte video.cpp oamWritable opens mode 2
        // at line cycle 76 for !cgb alone (oam_access/midwrite_2: DMG out1, CGB out0).
        return m === 3 || (m === 2 && (this.cycles < MODE2_DOTS - 4 || this.mmu.cgbHardware));
    }

    vramWriteBlocked() {
        return this.mode === 3 && (this.lcdc & 0x80) !== 0 && !this.m3Open();
    }

    // ---- DMG OAM corruption bug (Pan Docs "OAM Corruption Bug") ----------
    // Called by the CPU (at the end of the M-cycle) for an access to FE00-FEFF or a 16-bit
    // INC/DEC of a value in that range. During the OAM scan the PPU reads one 8-byte row of
    // OAM per M-cycle; a CPU access in the same M-cycle corrupts that row. OAM has a 16-bit
    // data bus, but the patterns are bitwise, so each word is handled as two bytes.
    // kind: 0 = write, 1 = read, 2 = read during increment/decrement.
    oamBug(kind) {
        if (this.mode !== 2 || !(this.lcdc & 0x80) || this.mmu.cgbMode || this.mmu.cgbHardware) return;
        // SameBoy: accessed_oam_row = (index & ~1) * 4 + 8 once entry `index` was read (L + 3 + 2i)
        if (this.cycles < SCAN_DMG) return;
        const row = ((this.cycles - SCAN_DMG) >> 2) + OAM_BUG_ROW_OFFSET;
        if (row < 1 || row > 19) return; // row 0 (objects 0 and 1) is never corrupted
        const oam = this.mmu.oam;
        const r = row << 3, p = r - 8;
        if (kind === 0) {
            for (let i = 0; i < 2; i++) { // first word: ((a ^ c) & (b ^ c)) ^ c
                const a = oam[r + i], b = oam[p + i], c = oam[p + 4 + i];
                oam[r + i] = ((a ^ c) & (b ^ c)) ^ c;
            }
            for (let i = 2; i < 8; i++) oam[r + i] = oam[p + i];
            return;
        }
        if (kind === 2 && row >= 4 && row < 19) {
            // The preceding row's first word is glitched, then that row is copied both to
            // the accessed row and to the row two before it.
            const pp = r - 16;
            for (let i = 0; i < 2; i++) { // (b & (a | c | d)) | (a & c & d)
                const a = oam[pp + i], b = oam[p + i], c = oam[r + i], d = oam[p + 4 + i];
                oam[p + i] = (b & (a | c | d)) | (a & c & d);
            }
            for (let i = 0; i < 8; i++) oam[r + i] = oam[pp + i] = oam[p + i];
        }
        // Read corruption: first word b | (a & c) (also lands in the preceding row),
        // last three words copied from the preceding row.
        for (let i = 0; i < 2; i++) {
            const a = oam[r + i], b = oam[p + i], c = oam[p + 4 + i];
            oam[r + i] = oam[p + i] = b | (a & c);
        }
        for (let i = 2; i < 8; i++) oam[r + i] = oam[p + i];
    }

    // T-cycle at which the PPU sees a CPU write to `addr`, relative to the end of the writing
    // M-cycle (the CPU's T_WRITE), in CPU T-cycles; the CPU brings the PPU to that T-cycle
    // before calling writeByte() (CPU.syncPpu).
    // LCD on/off (LCDC bit 7) is not moved: SameBoy changes the enable bit one T-cycle after
    // the -2 of DMG_LCDC and then delays a DMG LCD start by one more dot (display state 23),
    // CGB LCDC_CGB(_DOUBLE) change it at 0: in all cases the LCD switches at the end of the
    // M-cycle. Likewise BG_EN in double speed (LCDC_CGB_DOUBLE keeps it for 2 T-cycles).
    writePhase(addr, val) {
        const i = addr - 0xFF40;
        if (i < 0 || i >= 0x30) return 0;
        if (i === 1 || i === 4 || i === 5 || i === 0x0A || (i === 0 && ((val ^ this.lcdc) & 0x80))) return this.writePhase0(addr, val);
        const ds = this.dsNow();
        if (i === 2 || i === 3) return (this.mmu.cgbHardware ? 2 : 0) - (ds ? 2 : 1) * SCROLL_LEAD; // SCY, SCX
        return this.writePhase0(addr, val) + (ds ? 2 : 1) * PIPE_WP;
    }

    writePhase0(addr, val) {
        const i = addr - 0xFF40;
        const mmu = this.mmu;
        if (i === 1) return (this.mmu.cgbHardware && this.statPre(val) !== null) ? 1 : 0; // STAT: both steps at 0 (DMG: see prePhase)
        let d;
        if (!mmu.cgbHardware) d = i === 0 && ((val ^ this.lcdc) & 0x03) ? -1 : WP_DMG[i]; // LCDC: see prePhase
        else {
            const io = mmu.ioHandler;
            if (io && io.doubleSpeed) {
                d = WP_CGB_2X[i];
                if (i === 0 && ((val ^ this.lcdc) & 0x81)) d = 0;
                return d;
            }
            d = WP_CGB[i];
            if (d === -2 && this.cgbRevision === 'C') d = -1;
        }
        if (i === 0 && ((val ^ this.lcdc) & 0x80)) d = 0;
        return d;
    }

    // Two-step writes (SameBoy sm83_cpu.c cycle_write): the phase (as in writePhase) at which a
    // first value (preWrite) reaches the PPU before the written value does at writePhase(), or
    // NO_PRE. Only STAT and LCDC have one; CPU.wr asks for FF40/FF41 only.
    //  STAT, DMG (GB_CONFLICT_STAT_DMG; Pan Docs "Spurious STAT interrupts"): STAT is $FF first,
    //    so every source feeding the line now (irqSources) or LY=LYC requests an interrupt,
    //    then the written value, both at the same T-cycle (phase 0): Gambatte memory.cpp FF41 ->
    //    LCD::lcdstatChange(data, cc) runs the events due by cc, then takes the $FF effect
    //    (statChangeTriggersStatIrqDmg(old, cc): the request of a source or LY=LYC match the old
    //    value did not feed) and statReg_ = data at the one cc, so no PPU event ever sees STAT as
    //    $FF. (SameBoy keeps $FF for one T-cycle and writes the value at +1; a PPU event in that
    //    T-cycle then sees $FF: with +1, 11 Gambatte DMG cases fail, among them m0enable
    //    lycdisable_ff41_2, m2enable late_m1disable_ly0_2, lycEnable lyc0_m1disable_2.)
    //  LCDC, CGB double speed (LCDC_CGB_DOUBLE): at -2 with the old BG_EN and LCD enable bits,
    //    at 0 with the new ones (only a two-step write if both kinds of bits change).
    //  LCDC, DMG (DMG_LCDC): at -2 with the old BG_EN and OBJ_EN (see preWrite for the cases in
    //    which they switch off at once), at -1 the written value; the fetcher's bits (maps,
    //    TILE_SEL, OBJ size, window enable) change at -2. This replaces the earlier model of the
    //    same timing (all of LCDC at -2, pixel mixer one dot late) with SameBoy's two steps, with
    //    one difference: SameBoy's first step ORs in the new BG_EN (BG switched on at -2, off at
    //    -1); here BG_EN is switched on at -1 too, as Mealybug m3_lcdc_bg_en_change@dmg
    //    requires (with the OR, the first pixel of every switched-on span differs: 232 pixels).
    //    SameBoy has its fetcher bits at -1: with -1 here m3_lcdc_tile_sel_change,
    //    _bg_map_change, _win_map_change, _obj_size_change(_scx), _tile_sel_win_change and
    //    _win_en_change_multiple_wx fail on DMG. Against Gambatte (lcdcChange: DMG setLcdc at cc)
    //    -2 + PIPE_WP is its point less one dot, the same lead as SCX and SCY (see PIPE_WP,
    //    SCROLL_LEAD), so the offset is uniform there.
    // Not taken from SameBoy: STAT_CGB (old LYC-enable bit for one T-cycle, the value at +1) and
    // STAT_CGB_DOUBLE (old mode-0 enable bit for one T-cycle). With the SameBoy STAT line model
    // (irqSources) they still lose Gambatte cases: single speed 6 miscmstatirq
    // lycstatwirq_trigger_m0_*_08_40 (the one-T-cycle drop of the line when the mode-0 source
    // hands over to LY=LYC is not seen on hardware), double speed 1 m1 case; so CGB STAT is
    // written in one step at 0.
    prePhase(addr, val) {
        const mmu = this.mmu;
        if (addr === 0xFF41) {
            return mmu.cgbHardware ? (this.statPre(val) !== null ? 0 : NO_PRE) : 0;
        }
        if (addr === 0xFF40 && !mmu.cgbHardware) {
            const x = val ^ this.lcdc;
            return (x & 0x03) && !(x & 0x80) ? -2 + PIPE_WP : NO_PRE;
        }
        if (addr === 0xFF40 && mmu.cgbHardware) {
            const io = mmu.ioHandler, x = val ^ this.lcdc;
            if (io && io.doubleSpeed && (x & 0x81) && (x & 0x7E)) return -2 + 2 * PIPE_WP;
        }
        return NO_PRE;
    }

    // CGB single speed, STAT write that clears the LY=LYC enable (SameBoy GB_CONFLICT_STAT_CGB: for
    // one T-cycle STAT holds the new value with the old LYC-enable bit, the written value follows a
    // T-cycle later): the first step (returned here) at the write's phase, the second at +1, where
    // it can only lower the STAT line (see FF41). Gambatte lycEnable ff41_disable_2,
    // lyc0_ff41_disable_2, m2enable lyc0_late_m2enable_lycdisable_2 (LY=LYC compared in the T-cycle
    // after the write). Setting the bit is one step: SameBoy's first step would drop the line for a
    // T-cycle when the mode-0 source hands over to LY=LYC, which hardware does not show (Gambatte
    // miscmstatirq lycstatwirq_trigger_m0_*_08_40). Double speed (STAT_CGB_DOUBLE, old mode-0 enable
    // for a T-cycle): no Gambatte case changes either way, not modelled. Returns null: one step.
    statPre(val) {
        if (!this.mmu.cgbHardware || this.dsNow() || !(this.stat & ~val & 0x40)) return null;
        return val | 0x40;
    }

    // First step of a two-step write (see prePhase), at its phase.
    preWrite(addr, val) {
        if (addr === 0xFF41 && this.mmu.cgbHardware) { this.writeByte(0xFF41, this.statPre(val)); this.statLate = 1; return; }
        if (addr === 0xFF41) {
            // DMG: STAT reads as $FF for this T-cycle, so every source feeding the line now
            // (irqSources) and LY=LYC request an interrupt. From L to L + 1 (state 7) with the HBlank but not the OAM interrupt enabled the
            // value is ~$20 instead (SameBoy STAT_DMG: "the OAM interrupt seems to be blocked by
            // HBlank interrupts in that case").
            const hack = this.mode === 2 && this.m2a && (this.stat & 0x28) === 0x08;
            // In the dot of L (lines 1-143) with the HBlank interrupt enabled before the write, the $FF step
            // requests nothing: Gambatte statChangeTriggersStatIrqDmg, after the line's m0 event (the m2 event
            // at the write's cc is processed first): !(old & m0irqen) && ... miscmstatirq
            // lycstatwirq_trigger_m0_late_ly44_lyc44_08_40_4 (DMG: the LY=LYC source of the old line).
            const hb = this.mode === 2 && this.m2a && this.ly !== 0 && (this.stat & 0x08) !== 0;
            this.stat |= hack ? 0x58 : 0x78;
            if (!(this.lcdc & 0x80)) { this.updateStatLine(true); return; } // LCD off: frozen LY=LYC flag
            const line = (this.irqSources() & (hack ? 0x18 : 0x38)) !== 0 || this.lycLine;
            if (line && !this.statLine && !hb) this.raise(2);
            this.statLine = this.statLine || line;
        } else if (addr === 0xFF40 && !this.mmu.cgbHardware) {
            // DMG: the fetcher's bits now, BG_EN and OBJ_EN (read by the pixel mixer) a T-cycle
            // later - except that switching them off already reaches the first visible pixel
            // (m3_lcdc_bg_en_change, m3_lcdc_obj_en_change; SameBoy: OBJ_EN at position 0), and
            // OBJ_EN off during an object fetch aborts it now (SameBoy: during_object_fetch).
            let old = this.lcdc;
            const m = this.lm;
            if (this.inPx() && (old & 0x80)) {
                this.m3Sync();
                if (m.lx === 0) old &= val | ~0x03;
                if (!(val & 0x02) && m.stall > 0) old &= ~0x02;
            }
            this.writeByte(0xFF40, (val & ~0x03) | (old & 0x03));
        } else if (addr === 0xFF40) {
            this.writeByte(0xFF40, (val & ~0x81) | (this.lcdc & 0x81));
        }
    }

    // Registers that affect pixels call m3Sync() (via inPx()) BEFORE the new value is applied
    // during pixel transfer, so the dot model has drawn the line up to "now" with the old value.
    //
    // Timing: with the CPU bus attached (cpu.attachBus), the CPU advances the PPU before every
    // VRAM/OAM/IO access - for a write to one of these registers to the T-cycle writePhase()
    // gives - so `this.cycles` is the exact dot of the write. Without a bus (callers stepping
    // the PPU per instruction, or writing directly), it is wherever the caller left the PPU.
    writeByte(addr, val) {
        switch (addr) {
            case 0xFF40: {
                const m3 = this.inPx() && val !== this.lcdc && (this.lcdc & 0x80) !== 0;
                if (m3) {
                    this.m3Sync();
                    // DMG: switching objects off during an object fetch aborts it; pixel output
                    // resumes at once and the object is not drawn (m3_lcdc_obj_en_change_variant).
                    const m = this.lm;
                    if (m.stall > 0 && !this.mmu.cgbHardware && (this.lcdc & 0x02) && !(val & 0x02)) {
                        m.stall = 0;
                        m.sprPend = -1;
                    }
                }
                if (this.linePending && !(val & 0x80)) this.flushLine(); // LCD off: complete the line
                if (((val ^ this.lcdc) & 0x04) && (this.lcdc & 0x80) && this.accuracy !== 'fast' && (this.mode === 2 || (this.mode === 3 && this.cycles < 8))) this.objSizeEdge(val);
                const wasOn = (this.lcdc & 0x80) !== 0;
                const winOn = (val & ~this.lcdc & 0x20) !== 0;
                // DMG window start state (see w166S): Gambatte PPU::setLcdc.
                if (wasOn && (val & 0x80) && ((val ^ this.lcdc) & 0x20) && !this.mmu.cgbHardware) {
                    const before = this.mode === 3 && this.w166Pend && this.cycles < W3_START; // M3Start not reached
                    if (!before) this.w166Settle();
                    const on = (val & 0x20) !== 0;
                    if (!on) {
                        if (this.w166S === 2 || this.mode !== 3 || before) this.w166S &= 1;
                    } else if (this.w166S === 1) { this.w166S = 3; this.windowLine++; }
                    if (before) { // the line's window decision depends on this write: start the line over
                        const carry = (this.w166S & 1) !== 0 && on;
                        if (carry !== this.wx166) {
                            this.wx166 = carry;
                            this.beginSlow();
                            this.lm.pEnd = -1;
                            this.runLine(this.cycles, false);
                        }
                    }
                }
                this.lcdc = val;
                if (winOn && wasOn) this.winEnableCheck();
                const isOn = (val & 0x80) !== 0;
                if (m3 && isOn) this.m3Retime();
                if (wasOn && !isOn) {
                    this.lm.slow = false; // the partly drawn line stays as it is
                    if (this.skipFrame) this.blankLine(); // unless it is not shown at all
                    // LCD off: LY=0, mode 0. this.cycles now paces blank frames. The LY=LYC
                    // flag keeps its last value (no comparisons while off; mooneye
                    // stat_lyc_onoff), and so does the STAT line it drives (updateStatLine).
                    this.ly = 0;
                    this.cycles = 0;
                    this.mode = 0;
                    this.stat &= ~0x03;
                    this.windowLine = 0;
                    this.windowEnableLatch = false;
                    this.lyCmp = -2;
                    this.initTimeline();
                    this.updateStatLine(false);
                    this.skipFrame = false;
                    this.lcdOnLine = false;
                } else if (!wasOn && isOn) {
                    // LCD on: line 0 starts without OAM scan, reported as mode 0 (no mode-2 or
                    // mode-0 STAT source on this pseudo mode 0) until mode 3 (see LCD_ON_M3_*).
                    this.cycles = 0;
                    this.hdmaDue = false;
                    this.windowLine = 0;
                    this.windowEnableLatch = (this.wy === 0);
                    this.lyCmp = -2;
                    this.initTimeline();
                    this.hbAdj = LCD_ON_HB_ADJ;
                    this.lcdOnLine = true;
                    this.m3First = false;
                    this.wx166 = false;
                    this.skipFrame = true;
                    this.mode3Len = MODE3_MIN;
                    this.lm.slow = false;
                    this.enter(0, 0);
                }
                break;
            }
            case 0xFF41:
                // CGB: a write less than 2 cycles before VBlank does not count for line 144's
                // requests (see irqSources and vbStep): the OAM source keeps its old enable bit,
                // and the line as it was before the write blocks the VBlank-time OAM request.
                if (this.inV && this.vline === 144 && this.vstep <= 2 && this.mmu.cgbHardware) {
                    const io = this.mmu.ioHandler;
                    const late = this.cycles >= this.vbDue2() - (io && io.doubleSpeed ? 1 : 2);
                    this.m2v144 = !late || (this.stat & val & 0x20) !== 0;
                    if (late) this.hold144 = this.hold144 || this.statLine;
                    // ... and the HBlank enable keeps its old value for the line until VBlank (doM1Event
                    // blocks with the old statReg_; statChangeTriggersM0LycOrM1StatIrqCgb: no HBlank-enable
                    // request in that window). m1 ly143_late_m0enable_2, m1irq_m0disable_2.
                    if (late && this.k144 < 0) this.k144 = this.stat & 0x28;
                }
                // CGB: enabling the LY=LYC source just before a comparison that ends the current match
                // does not request an interrupt (Gambatte LCD::statChangeTriggersStatIrqCgb: lycperiod
                // needs lycCmp.timeToNextLy > 2).
                // Gambatte's comparison point is a dot after ours (see FF45): timeToNextLy <= 2 cc is
                // our last dot in single speed and nothing in double speed.
                if (this.mmu.cgbHardware && this.lycLine && (val & ~this.stat & 0x40) && !this.dsNow()) {
                    const n = this.nextCmp();
                    if (n !== null && n.line !== this.lyc && n.dots <= 1 - this.statLate) this.lycLine = false;
                }
                // CGB: HBlank enable cleared just before the mode-0 source rises: that rise still sees it
                // (Gambatte MStatIrqEvent::statRegChange: statReg_ is only replaced if cc + 2 * cgb < the next
                // event; doM0Event ORs both). A CGB STAT write reaches the PPU at cc (writePhase0). The m0 irq
                // is our mode-0 request, m0Lag() after toM0's point (single speed 1 dot, double speed 0),
                // so: single speed cc + 2 >= len + 1, i.e. len - now <= 1 dot; double speed cc + 2 >= len in
                // T-cycles, i.e. 2 T (m0enable disable_scx5_ds_2 needs >= 2, disable_ds_1 <= 3).
                // The same in the dot between STAT mode 0 and the mode-0 request (m0a, single speed): that
                // request is Gambatte's m0 event. m0enable disable_scx3_2, disable_scx7_2 (CGB).
                if (this.mmu.cgbHardware && (this.stat & ~val & 0x48) && (this.toM0(2 - this.statLate, 1 - this.statLate) || (this.mode === 0 && this.m0a))) {
                    if (this.stat & ~val & 0x08) this.statKeep |= 0x08;
                    // LY=LYC source switched off: it still blocks the mode-0 request (doM0Event uses statReg_)
                    if ((this.stat & ~val & 0x40) && this.lycLine) this.statHold = true;
                }
                // CGB single speed: a STAT write within 2 cc of the LY=LYC event does not replace the enables that
                // event sees (Gambatte LycIrq::regChange: statReg_ only if time_ - cc > 2); an old VBlank (lines
                // 144-153, 0) or OAM enable (lines 1-143) still blocks its request (lycIrqBlockedByM2OrM1StatIrq).
                // Our comparison is a dot before Gambatte's event: 1 dot. Double speed: the same rule leaves
                // nothing (2 T or more breaks lycEnable lyc0_m1disable_ds_1, lyc153_m1disable_ds_1).
                // lycEnable lyc0_m1disable_2, lyc153_late_m1disable_2, lyc153_late_enable_m1disable_2.
                if (this.mmu.cgbHardware && (this.lcdc & 0x80) && !this.dsNow()) {
                    const n = this.nextCmp();
                    if (n !== null && n.line === this.lyc && n.dots <= 1 &&
                        (this.stat & ((n.line === 0 || n.line >= 144) ? 0x10 : 0x20))) this.cmpBlock = true;
                }
                const newEn = val & ~this.stat & 0x38;
                // CGB: OAM enable set just after the mode-2 event requests at once (Gambatte
                // statChangeTriggersM2IrqCgb: timeToNextLy <= (456 - m2 line cycle) * (1 + ds) && > 2 cc, i.e. from
                // the event (L; line 0: L + 2 dots, mode2_irq_line_cycle_ly0) to 2 cc before the next line:
                // single speed L + 1 only (line 0: none), double speed up to L + 5 T, line 0 included).
                // m2enable late_enable_ly0_ds_1, _ds_lcdoffset1_1, late_enable_m1disable_ly0_ds_1.
                const m2late = this.mmu.cgbHardware && (val & ~this.stat & 0x20) && this.mode === 2 && !this.m2a && !this.statLine && (this.lcdc & 0x80) && !this.inV &&
                    (this.dsNow() ? 2 * this.cycles + this.halfT <= M2WD : this.ly !== 0 && this.cycles <= M2W);
                // DMG: OAM enable set in the dot of L (mode-2 source pulse, lines 1-143): the mode-2 event of
                // this line has passed (Gambatte: an event at the write's cc is processed first with the old
                // STAT, mode2IrqSchedule then picks the next line; statChangeTriggersStatIrqDmg gives nothing
                // with the HBlank enable set before) - the line follows the source, but no request. The
                // $FF step has no OAM enable here (preWrite, SameBoy STAT_DMG). m2enable late_enable_m0disable_2.
                const dm2 = !this.mmu.cgbHardware && this.mode === 2 && this.m2a && this.ly !== 0 && (val & ~this.stat & 0x20) !== 0;
                this.stat = (this.stat & 0x07) | (val & 0x78);
                // CGB single speed, from L to the comparison of the new line at L + 1 (lines 1-143: mode 2
                // before L + M2_LAG; VBlank lines: vstep 1 from V + VB_EARLY = L): the old line's LY=LYC
                // match no longer counts as a period that blocks a newly enabled source. Gambatte
                // statChangeTriggersStatIrqCgb: lycperiod = getLycCmpLy line == LYC && its timeToNextLy > 2,
                // where getLycCmpLy takes 2 + 2 * ds cc off the time to the next LY (line cycle 0 = L + 4):
                // the old line's period ends at cc >= L + 4 - 2 - 2 = L, the new line's starts at L + 2
                // (= our comparison at L + 1, which is a dot before Gambatte's), the same on every line.
                // A CGB STAT write reaches the PPU at cc. Double speed: the old period lasts while
                // L + 8 - 4 - cc > 2 cc, i.e. to L + 1 dot, so the old match still counts up to our
                // comparison: no such window. The LY=LYC source itself keeps the line afterwards (SameBoy).
                // m1 m1irq_enable_after_lyc144_2, miscmstatirq m1statwirq_trigger_ly94_lyc94_40_50_2 (and
                // _ds_1: breaks if double speed is included), m2enable late_enable_after_lycint_2, _disable_2,
                // lyc1_late_m2enable_lycdisable_1.
                const nc = this.mmu.cgbHardware && !this.statLate && this.lycLine && !this.dsNow() && newEn !== 0 && ((this.inV && this.vstep === 1 && this.cycles >= VB_EARLY) || (!this.inV && this.mode === 2 && this.m2a));
                if (nc) { this.lycLine = false; this.statLine = false; }
                if (dm2) { this.stat &= ~0x20; this.updateStatLine(true); this.stat |= 0x20; this.updateStatLine(false); }
                else if (this.statLate) { const was = this.statLine; this.updateStatLine(false); this.statLine = this.statLine && was; } else this.updateStatLine(true);
                if (nc) { this.lycLine = true; this.updateStatLine(false); }
                if (m2late && !this.statLine) this.raise(2);
                this.statLate = 0;
                break;
            case 0xFF42: if (this.inPx() && val !== this.scy) this.m3Sync(); this.scy = val; break;
            case 0xFF43:
                if (this.inPx() && val !== this.scx) {
                    this.m3Sync();
                    this.scx = val;
                    if (this.lm.lx < -8) this.m3Retime(); // fine scroll still being discarded
                }
                this.scx = val;
                break;
            case 0xFF44: break;
            case 0xFF45: {
                const oldLyc = this.lyc;
                this.lyc = val;
                if (this.lcdc & 0x80) {
                    const was = this.lycLine;
                    this.updateLycFlag();
                    // CGB: LYC changed shortly before the mode-0 event: the old match still blocks the mode-0
                    // request (Gambatte MStatIrqEvent::lycRegChange keeps the old lycReg_, which doM0Event
                    // tests, unless cc + 5 + 1 - ds < the m0 irq time). That event is our mode-0 request (see
                    // m0Lag): single speed 1 dot after STAT shows mode 0 (toM0's point len), double speed at
                    // it. An LYC write reaches the PPU at cc + 1 (single speed, WP_CGB) or cc (double speed).
                    // Single speed: cc + 6 >= m0 = len + 1 with cc = now - 1, i.e. len - now <= 4 dots; double
                    // speed: cc + 5 >= m0 = len in T-cycles, i.e. 5 T. m0enable lycdisable_ff45_2 (needs >= 4),
                    // lycdisable_ff45_scx1_1 (needs <= 4); double speed not pinned by a test (2-5 T all pass).
                    if (was && !this.lycLine && (this.stat & 0x40) && this.mmu.cgbHardware && this.toM0(5, 4)) this.statHold = true;
                    // DMG: LYC changed in the dot before the mode-0 request (m0a): the old match still blocks it
                    // (Gambatte MStatIrqEvent::lycRegChange, DMG: lycReg_ kept unless cc + 1 < the m0 event).
                    // m0enable lycdisable_ff45_scx3_3 (with the DMG m0a rule in irqSources).
                    if (was && !this.lycLine && (this.stat & 0x40) && !this.mmu.cgbHardware && this.mode === 0 && this.m0a) this.statHold = true;
                    if (was && !this.lycLine && (this.stat & 0x68) === 0x60 && this.mmu.cgbHardware && this.mode === 0 && !this.inV && !this.lcdOnLine && this.ly < 143) {
                        // CGB: LYC changed shortly before the next line's mode-2 event: the old match still blocks
                        // that line's mode-2 request. Gambatte MStatIrqEvent::lycRegChange keeps the old lycReg_
                        // (which doM2Event tests: blockedByLycIrq) unless cc + 5 * cgb + 1 - ds < min(next m0 irq,
                        // next m2 irq). The next m2 irq is the mode-2 event of the next line, at its L, only with
                        // the OAM enable set and the HBlank enable clear (mode2IrqSchedule; with the HBlank enable
                        // set only line 0's is scheduled, and this line's m0 irq has passed): otherwise there is
                        // nothing for the old match to block. An LYC write reaches the PPU at cc + 1 in single
                        // speed (WP_CGB) and at cc in double speed, r dots before L: single speed cc + 6 >= L, i.e.
                        // r <= 5; double speed cc + 5 >= L in T-cycles, i.e. 2r - halfT <= 5.
                        // m2enable lyc1_m2irq_late_lyc255_2/ds_2 (STAT $60).
                        const r = LINE_DOTS - MODE2_DOTS - this.mode3Len + this.hbAdj - this.cycles;
                        if (this.dsNow() ? 2 * r - (this.halfT ? 1 : 0) <= 5 : r <= 5) this.m2Hold = true;
                    }
                    // CGB: LYC changed from the line now matching to the next line's number shortly before the
                    // comparison: that comparison requests nothing (Gambatte LycIrq::regChange keeps the event's
                    // lycReg_ if time_ - cc <= 6 + 4 * ds, time_ = the LY=LYC event a dot after our comparison;
                    // and lycRegChangeTriggersStatIrq: "simultaneous ly/lyc inc", no trigger either). Our
                    // comparison is 1 dot before the event and an LYC write reaches the PPU 1 dot after cc in
                    // single speed (WP_CGB), so: single speed 6 - 1 - 1 = 4 dots, double speed 10 - 2 = 8 T.
                    // lycEnable ff45_enable_weirdpoint_ds_lcdoffset1_2.
                    if (was && oldLyc !== val && this.mmu.cgbHardware) {
                        const n = this.nextCmp(true), ds = this.dsNow();
                        if (n !== null && n.line === val && (ds ? 2 * n.dots - (this.halfT ? 1 : 0) <= 8 : n.dots <= 4)) this.cmpBlock = true;
                    }
                    if (this.lycLine && !was) {
                        const n = this.nextCmp(true), ds = this.dsNow();
                        // Gambatte lycRegChangeTriggersStatIrq: timeToNextLy <= 4 + 4 * ds + 2 * cgb (cc) compares the
                        // next line; that comparison point is a dot after ours (nextCmp), hence the - 1 dot.
                        const w = (4 + (ds ? 4 : 0) + (this.mmu.cgbHardware ? 2 : 0)) - (ds ? WD : (this.mmu.cgbHardware ? WOFF : 1));
                        if (n !== null && n.line !== val && (ds ? 2 * n.dots - (this.halfT ? 1 : 0) : n.dots) <= w) { this.lycLine = false; this.stat &= ~0x04; }
                    }
                    // CGB single speed: an interrupt this write raises is requested LYC_W_IRQ_LAG dots later
                    // (the STAT flag and line change now; see LYC_W_IRQ_LAG).
                    this.updateStatLine(true, false, this.mmu.cgbHardware && !this.dsNow() ? LYC_W_IRQ_LAG : 0);
                }
                break;
            }
            case 0xFF47:
                if (this.inPx() && val !== this.bgp) this.m3PalWrite(0, val);
                this.bgp = val; this.updateDmgPalette(0); break;
            case 0xFF48:
                if (this.inPx() && val !== this.obp0) this.m3PalWrite(1, val);
                this.obp0 = val; this.updateDmgPalette(1); break;
            case 0xFF49:
                if (this.inPx() && val !== this.obp1) this.m3PalWrite(2, val);
                this.obp1 = val; this.updateDmgPalette(2); break;
            case 0xFF4A: if (this.inPx() && val !== this.wy) this.m3Sync(); this.wy = val;
                if (this.wyLs && this.mode === 2 && val !== this.ly && (this.dsNow() ? this.cycles < W1D : this.cycles < (this.mmu.cgbHardware ? W1S : W1S_DMG))) { this.windowEnableLatch = false; this.wyLs = false; }
                if (this.ly === 0 && this.mode === 2 && !this.m2a && !this.inV && this.windowEnableLatch && (this.dsNow() ? this.cycles < W0D : this.cycles < W0S + (this.mmu.cgbHardware ? 1 : 0))) this.windowEnableLatch = val === 0 && (this.lcdc & 0x20) !== 0;
                this.wyWrite();
                break;
            case 0xFF4B:
                if (this.inPx() && val !== this.wx) {
                    this.m3Sync();
                    this.wx = val;
                    this.lm.wxDot = this.lm.dot;
                    this.m3Retime();
                }
                this.wx = val;
                break;

            case 0xFF68: this.bgpi = val; break;
            case 0xFF69: {
                if (this.palBlocked(true)) { if (this.bgpi & 0x80) this.bgpi = 0x80 | ((this.bgpi + 1) & 0x3F); break; }
                if (this.inPx()) this.m3Sync();
                const i = this.bgpi & 0x3F;
                this.cgbBgPal[i] = val;
                this.updateCgbEntry(false, i);
                if (this.bgpi & 0x80) this.bgpi = (this.bgpi & 0x80) | ((this.bgpi + 1) & 0x3F);
                break;
            }
            case 0xFF6A: this.obpi = val; break;
            case 0xFF6B: {
                if (this.palBlocked(true)) { if (this.obpi & 0x80) this.obpi = 0x80 | ((this.obpi + 1) & 0x3F); break; }
                if (this.inPx()) this.m3Sync();
                const i = this.obpi & 0x3F;
                this.cgbObjPal[i] = val;
                this.updateCgbEntry(true, i);
                if (this.obpi & 0x80) this.obpi = (this.obpi & 0x80) | ((this.obpi + 1) & 0x3F);
                break;
            }
        }
    }

    // ---- STAT line ------------------------------------------------------

    // LY=LYC flag. lyCmp: the line compared with LYC when it is not LY (line starts, line 153, see vbStep):
    // -2 none (LY), -1 no line (flag cleared or kept, see lycClearsEarly), else that line.
    updateLycFlag() {
        const v = this.lyCmp === -2 ? this.ly : this.lyCmp;
        // No line compared: DMG / CGB-C clear the readable flag but the LY=LYC interrupt source keeps
        // its state (SameBoy GB_STAT_update: lyc_interrupt_line only changes on a comparison).
        if (v < 0) { if (this.lycClearsEarly()) this.stat &= ~0x04; return; }
        this.lycLine = v === this.lyc;
        if (this.lycLine) this.stat |= 0x04; else this.stat &= ~0x04;
    }

    // The STAT enable bits (0x08 HBlank, 0x10 VBlank, 0x20 OAM) whose sources feed the interrupt
    // line now (SameBoy mode_for_interrupt). It is not the STAT mode:
    //  - mode 2 is a pulse from L to L + 1 (display states 6-7; line 0: at L + 1 only);
    //  - DMG line 0 keeps the VBlank source until L + 1 (SameBoy sets mode_for_interrupt = 2 at
    //    state 6 only for lines 1-143). The CGB does not: gambatte m1/m1irq_late_enable_2 (VBlank
    //    interrupt enabled at L of line 0) requests on the DMG (out2), not on the CGB (out0);
    //  - the single-speed mode-0 source starts in the dot of the last pixel (state 21), although
    //    the PPU first evaluates it a dot later (state 22, see step); on the CGB a STAT write in that
    //    dot sees it (gambatte m0enable/lycdisable_ff41_*, late_enable_*). DMG: from the request
    //    (state 22) - a STAT write in that dot (Gambatte: before the m0 event, statReg_ replaced
    //    since cc < event) decides the request with the new value and its $FF step requests nothing
    //    (statChangeTriggersStatIrqDmg: HBlank enabled before); m0enable disable_scx3_2/scx7_2,
    //    lycdisable_ff41_scx3_2 (DMG), miscmstatirq m0statwirq_scx3_1;
    //  - the LCD-on line has none (states -1 / 3);
    //  - line 144: the OAM source rises as LY changes (SameBoy state 26 requests it if the line
    //    is low) and holds the line until VBlank, alongside the HBlank source. Gambatte
    //    m1/m1irq_m2enable_lyc_1/_2 (LYC=143, OAM and VBlank sources on): no request at line
    //    144, as the OAM source bridges LY=LYC to VBlank; lcdirq_precedence/m1irq_lcdstat18:
    //    no request either, the HBlank source bridges it. CGB: a write of the OAM enable bit
    //    less than 2 cycles before VBlank (single speed 2 dots, double speed 1) does not count
    //    for it (m2v144): Gambatte mstat_irq.h statRegChange, CGB only; m1irq_m2enable_lyc_2
    //    (enabled at V + 3) requests on the CGB (out3), not on the DMG (out1), _ds_1 (V + 3,
    //    double speed) does not request.
    // Not modelled: SameBoy arms mode 2 two dots before L (state 31) without evaluating the line;
    // a STAT or LYC write there would see it. With it 5 more Gambatte m0enable/m2enable CGB
    // double-speed cases fail and none pass, so it stays out until that is understood.
    irqSources() {
        switch (this.mode) {
            case 0: if (this.lcdOnLine) return 0;
                if (this.m0a && !this.mmu.cgbHardware) return 0; // DMG: from the request (see above)
                if (this.inV && this.vline === 144 && this.vstep >= 1)
                    return this.m2v144 || !this.mmu.cgbHardware ? 0x28 : 0x08;
                return 0x08;
            case 1: return 0x10;
            case 3: return this.lm.g166Seen ? 0x08 : 0;
            case 2:
                if (this.m2a) return this.ly !== 0 ? 0x20 : (this.mmu.cgbHardware ? 0 : 0x10);
                return this.m2edge ? 0x20 : 0;
        }
        return 0;
    }

    // Single STAT interrupt line: OR of all enabled sources; IRQ on rising edge only.
    // cmp: evaluated for an LY=LYC comparison (see LYC_IRQ_LAG). wDelay: dots to delay the request by (FF45).
    updateStatLine(raise = true, cmp = false, wDelay = 0) {
        let line = false;
        if (!(this.lcdc & 0x80)) {
            // LCD off: only the frozen LY=LYC flag can hold the line, and a STAT write that enables the
            // LY=LYC source while that flag is set requests the interrupt (Gambatte Memory::nontrivial_ff_write
            // FF41: LCD off, lycflag set, LYC enable not set before -> flagIrq; on the DMG any STAT write,
            // via its $FF step, see preWrite). Gambatte lycEnable/lcdoff_lycirqen_1 (DMG, CGB), _4 (DMG).
            // A line still high when the LCD is turned back on gives no new rising edge.
            const l = (this.stat & 0x40) !== 0 && this.lycLine;
            if (l && !this.statLine && raise) this.raise(2);
            this.statLine = l;
            return;
        }
        const src = this.irqSources();
        if (this.m2Hold && this.mode === 2 && !this.m2a) this.m2Hold = false;
        if (this.statHold && ((this.mode !== 3 && !(this.m0a && !this.mmu.cgbHardware)) || (src & 0x08))) this.statHold = false;
        let s = this.stat | (this.statKeep & src);
        if (this.k144 >= 0 && this.mode === 0) s = (s & ~0x08) | (this.k144 & 0x08);
        if (this.statKeep & src) this.statKeep = 0;
        line = (s & src) !== 0;
        // CGB, line 0 from L to the mode-2 source (L + 1): the VBlank source still holds the line if
        // the mode-1 enable was set (Gambatte MStatIrqEvent::doM2Event: line 0's mode-2 interrupt is
        // blocked by statReg_ & m1irqen). Single speed: the enable as of L (statReg_ is not updated
        // by a STAT write within 2 cc of the event: a write at L counts neither way); double speed:
        // the current one. Gambatte m2enable late_m1disable_ly0_2/3, late_enable_m1disable_ly0_2,
        // m2_late_m1disable_ly0_ds_1/2, disable_by_m1enable_ly0_1, lcdirq_precedence
        // m2irq_ly00_lcdstat30, m1 m1irq_late_enable_2/ds_1, miscmstatirq lycstatwirq_trigger_ly00_10_50.
        if (this.m2a && this.ly === 0 && this.mode === 2 && this.mmu.cgbHardware &&
            (this.dsNow() ? (this.stat & 0x10) : this.l0m1)) line = true;
        if (!line && (s & 0x40) && this.lycLine) line = true;
        if (this.statHold || this.m2Hold) line = line || this.statLine;
        if (cmp && this.cmpBlock) raise = false;
        if (line && !this.statLine && raise) {
            // Single speed: a rise caused by an LY=LYC comparison alone requests the interrupt a dot
            // after the comparison (LYC_IRQ_LAG).
            // Line 0's mode-2 source (L + 1) and line 144's (V + 2) request one dot later (M2_IRQ_LAG_*).
            const k = this.m2edge && this.ly === 0 ? M2_IRQ_LAG_LY0
                : (this.inV && this.vline === 144 && this.vstep === 1 ? M2_IRQ_LAG_144 : 0);
            if (k !== 0 && !(cmp && !(s & src))) {
                const due = this.clk - this.late + k;
                if (due <= this.clk) { const l = this.late; this.late = this.clk - due; this.raise(2); this.late = l; }
                else this.lycIrqAt = due;
            } else if (cmp && !(s & src) && (!this.dsNow() || LYDD)) {
                const due = this.clk - this.late + LYC_IRQ_LAG;
                if (due <= this.clk) { const l = this.late; this.late = this.clk - due; this.raise(2); this.late = l; }
                else this.lycIrqAt = due;
            } else if (wDelay > 0) this.lycIrqAt = this.clk + wDelay; // see FF45
            else this.raise(2);
        }
        this.statLine = line;
    }

    // Request interrupts (IF bits) `this.late` dots ago (see irqAge).
    raise(bits) {
        this.mmu.io[0x0F] |= bits;
        this.irqT = this.clk - this.late;
    }

    // CPU T-cycles since the PPU last requested an interrupt (single speed; for the DMG HALT
    // wake rule, see CPU.stepSpecial).
    irqAge() {
        return this.clk - this.irqT;
    }

    // Timeline state (see the line timeline at the top).
    initTimeline() {
        this.m2a = false;   // mode 2, before L + M2_LAG (STAT mode bits 0, LYC of the old line)
        this.m0a = false;   // mode 0, before its STAT request (single speed: one dot)
        this.m2v144 = true; // CGB: OAM interrupts enabled as LY became 144 (see irqSources)
        this.line143 = false; // line 144: the STAT line before LY=LYC compared 144
        this.winEnM2 = false; // window switched on in mode 2 (see winEnableCheck)
        this.wyLs = false;    // the window was triggered by this line's start check (see writeByte FF4A)
        this.hold144 = false; // CGB line 144: the line before a late STAT write (see writeByte)
        this.cmpBlock = false; // CGB: the next LY=LYC comparison requests nothing (see writeByte FF41)
        this.k144 = -1;       // CGB line 144: HBlank/OAM enables before a late STAT write, or -1 (see writeByte)
        this.inV = false;   // cycles count from V of VBlank line vline (lines 144-153)
        this.vline = 0;
        this.vstep = 0;     // next step of the VBlank line (see vbDue)
        this.hbAdj = 0;     // HBlank length adjustment of this line (LCD-on line)
        this.hdmaAt = 0;
        this.wyAt = -1;
        this.m2edge = false; // see updateStatLine
        this.statHold = false; // CGB: the line stays as it is until the mode-0 source rises (see FF41/FF45)
        this.statLate = 0;   // CGB: second step of a two-step STAT write in progress (see statPre)
        this.statKeep = 0;   // CGB: STAT enable bits a late write cleared, still seen by the next source rise (see FF41)
        this.wx166 = false;  // DMG: this line starts in window mode (see step, mode 3 end)
        this.m2Hold = false;  // CGB: an LY=LYC line held over the next mode-2 source (see FF45)
        this.l0m1 = false;    // CGB: mode-1 enable at line 0's L (see updateStatLine)
        this.w166S = 0;       // DMG: Gambatte winDrawState (bit 0 win_draw_start, bit 1 win_draw_started), see w166Settle
        this.w166Pend = false; // DMG: this line's window decision (M3Start) is not taken yet (W3_START)
        this.vClr = -1;      // lines 144-152: dot (from V) at which LY=LYC stops comparing the previous line (see vbLine)
        this.lycIrqAt = -1;  // single speed: clk at which a delayed STAT interrupt is requested (see LYC_IRQ_LAG, LYC_W_IRQ_LAG)
        if (this.lycLine === undefined) this.lycLine = false; // LY=LYC interrupt source (see updateLycFlag)
        if (this.clk === undefined) { this.clk = 0; this.irqT = -100; this.late = 0; }
    }

    // Set LY and mode together, then evaluate the STAT line once.
    enter(ly, mode) {
        this.ly = ly;
        this.mode = mode;
        this.stat = (this.stat & 0xFC) | mode;
        this.updateLycFlag();
        this.updateStatLine(true);
    }

    setMode(mode) {
        this.mode = mode;
        this.stat = (this.stat & 0xFC) | mode;
        this.updateStatLine(true);
    }

    checkLYC(cmp = false) {
        if (!(this.lcdc & 0x80)) return;
        this.updateLycFlag();
        this.updateStatLine(true, cmp);
        if (cmp) this.cmpBlock = false;
    }

    // ---- Timing ---------------------------------------------------------

    // Advance by `t` CPU T-cycles (the CPU's clock: 4 per M-cycle in either speed). Single
    // speed: one dot per T-cycle. CGB double speed: one dot per two T-cycles; an odd T-cycle
    // is kept in halfT, so the CPU can bring the PPU to any T-cycle of an M-cycle (CPU.syncPpu).
    tick(t) {
        const io = this.mmu.ioHandler;
        if (io && io.doubleSpeed !== this.dsLast) this.speedChanged(io.doubleSpeed);
        if (io && io.doubleSpeed) {
            t += this.halfT;
            this.halfT = t & 1;
            t >>= 1;
        }
        if (t > 0) this.step(t);
    }

    speedChanged(ds) {
        const first = this.dsLast === undefined;
        this.dsLast = ds;
        if (first || ds) return;
        this.halfT = 0;
        if (SPD_SHIFT && (this.lcdc & 0x80)) this.step(SPD_SHIFT);
    }

    // CGB speed switch: the CPU is stopped for 8200 T-cycles after STOP, and the PPU's VRAM/OAM
    // access stays locked as it was when the stall began (Pan Docs FF4D "KEY1"): begun in mode 0
    // or 1, the PPU can read no video memory and lines drawn meanwhile are black; in mode 2 it
    // cannot read OAM, so no objects are found; in mode 3 nothing changes.
    speedStall(on) {
        if (!on || !(this.lcdc & 0x80)) { this.stallLock = 0; return; }
        const m = this.mode;
        this.stallLock = m === 3 ? 0 : (m === 2 ? 2 : 1);
    }

    // `this.cycles` counts dots since the start of the current mode; lines 144-153 (and the end
    // of line 143 from V(144) on: inV) count from V of the current VBlank line. With the LCD off
    // it counts dots towards the next blank frame.
    // One state machine for both renderers ('fast' takes mode 3's length from computeMode3Len
    // and has no OAM scan by entry). Accurate mode: the OAM scan and the mode-3 model are brought
    // up to the current dot on every call, and every event is taken at its own dot, so any
    // split of `cycles` into calls gives the same result. `late` is set to the dots between an
    // event and now while it is taken (see raise / irqAge).
    step(cycles) {
        this.clk += cycles;
        if (this.lycIrqAt >= 0 && this.clk >= this.lycIrqAt) { // see updateStatLine
            this.late = this.clk - this.lycIrqAt;
            this.lycIrqAt = -1;
            if (this.lcdc & 0x80) this.raise(2);
        }
        if (!(this.lcdc & 0x80)) { // LCD off: present a blank frame every 70224 dots
            this.cycles += cycles;
            while (this.cycles >= FRAME_DOTS) {
                this.cycles -= FRAME_DOTS;
                this.pix32.fill(this.mmu.cgbMode ? pack(255, 255, 255) : this.colors32[0]);
                this.frameComplete = true;
            }
            return;
        }

        this.cycles += cycles;
        const mmu = this.mmu;
        const fast = this.accuracy === 'fast';

        for (;;) {
            switch (this.mode) {
                case 2: // OAM scan (accurate: one entry every 2 dots from SCAN_*)
                    if (this.m2a) { // L + M2_LAG: STAT mode 2, LY=LYC compares the new line
                        if (this.cycles < M2_LAG) { if (!fast) this.scanTo(this.cycles - this.scanStart()); return; }
                        this.late = this.cycles - M2_LAG;
                        this.m2a = false;
                        if (this.ly === 0 && this.wy === 0 && (this.lcdc & 0x20)) this.windowEnableLatch = true; // see lineStart
                        this.lyCmp = -2;
                        this.updateLycFlag();
                        this.m2edge = true;  // the mode-2 source's last dot
                        this.updateStatLine(true, true);
                        this.m2edge = false;
                        this.updateStatLine(true, true);
                        this.cmpBlock = false;
                    }
                    if (this.cycles < MODE2_DOTS) { if (!fast) this.scanTo(this.cycles - this.scanStart()); this.late = 0; return; }
                    if (!fast) this.scanTo(MODE2_DOTS);
                    this.cycles -= MODE2_DOTS;
                    this.late = this.cycles;
                    this.startMode3();
                    break;
                case 3: { // pixel transfer: ends when the fetcher/FIFO model has drawn the line
                    let len;
                    if (fast) { len = this.mode3Len; if (this.cycles < len) { this.late = 0; return; } }
                    else {
                        len = this.m3End();
                        const g = this.lm.g166; // CGB, window started at WX = 166: mode-0 source early
                        if (g >= 0 && !this.lm.g166Seen && g <= (len < 0 ? this.cycles : Math.min(len, this.cycles))) {
                            this.lm.g166Seen = true;
                            this.late = this.cycles - g;
                            this.updateStatLine(true);
                        }
                        if (len < 0) { this.late = 0; return; }
                        this.mode3Len = len;
                    }
                    this.cycles -= len;
                    this.late = this.cycles;
                    this.finishLine();
                    this.m0a = this.m0Lag() !== 0;
                    // single speed: STAT mode 0 now, the line is evaluated at the request (state 22)
                    if (this.m0a) { this.mode = 0; this.stat &= 0xFC; }
                    else this.setMode(0);
                    if (mmu.cgbMode) { this.hdmaDue = true; this.hdmaAt = this.m0Lag() + HDMA_AFTER_IRQ; }
                    break;
                }
                case 0: { // HBlank; the model still outputs its last pixels
                    if (this.m0a) { // mode-0 STAT request one dot after STAT (single speed)
                        if (this.cycles < 1) { if (!fast) this.lmCatchUp(this.cycles); this.late = 0; return; }
                        this.late = this.cycles - 1;
                        this.m0a = false;
                        this.updateStatLine(true);
                    }
                    if (this.hdmaDue) { // CGB: HBlank DMA requested (SameBoy state 33)
                        const at = this.hdmaAt;
                        if (this.cycles < at) { if (!fast) this.lmCatchUp(this.cycles); this.late = 0; return; }
                        if (!fast) this.lmCatchUp(at);
                        this.hdmaDue = false;
                        mmu.stepHDMA();
                    }
                    if (this.linePending) {
                        if (this.cycles < LINE_TAIL) { if (!fast) this.lmCatchUp(this.cycles); this.late = 0; return; }
                        this.flushLine();
                    }
                    if (this.lcdOnLine) { // first line after LCD on: no OAM scan
                        const on = LCD_ON_M3;
                        if (this.cycles < on) { this.late = 0; return; }
                        this.cycles -= on;
                        this.late = this.cycles;
                        this.lcdOnLine = false;
                        this.m3First = true; // mode 3 of the LCD-on line (see m3Open)
                        // No OAM scan, so no objects on this line (SameBoy Core/display.c, first
                        // line 0 after LCD on: n_visible_objs = 0 and no add_object_from_index).
                        this.scanIdx = 40;
                        this.spCount = 0;
                        this.startMode3(true);
                        break;
                    }
                    const len = LINE_DOTS - MODE2_DOTS - this.mode3Len + this.hbAdj;
                    if (this.ly === 143 || this.inV) { // VBlank line 144 starts at V = L - VB_EARLY
                        if (!this.inV) {
                            if (this.cycles < len - VB_EARLY) { this.late = 0; return; }
                            this.cycles -= len - VB_EARLY;
                            this.late = this.cycles;
                            this.hbAdj = 0;
                            this.vbLine(144);
                        }
                        if (!this.vbStep()) { this.late = 0; return; }
                        break;
                    }
                    if (this.cycles < len) { this.late = 0; return; }
                    this.cycles -= len;
                    this.late = this.cycles;
                    this.hbAdj = 0;
                    this.lineStart(this.ly + 1);
                    break;
                }
                case 1: // VBlank
                    if (!this.vbStep()) { this.late = 0; return; }
                    break;
            }
        }
    }

    // First OAM entry read, dots after L (SameBoy add_object_from_index: CGB before, DMG after
    // the 2-dot sleep of each entry).
    scanStart() {
        return this.mmu.cgbHardware ? SCAN_CGB : SCAN_DMG;
    }

    // L of line ly (0-143): LY = ly, mode 2 (STAT shows it from M2_LAG).
    lineStart(ly) {
        if (ly === 0) this.l0m1 = (this.stat & 0x10) !== 0;
        this.szHist.length = 0; this.szHist0 = (this.lcdc & 0x04) ? 1 : 0;
        if (this.wyAt >= 0) { this.wyAt = -1; this.windowEnableLatch = true; }
        this.scanIdx = 0;
        this.spCount = 0;
        this.m3First = false;
        this.m2a = true;
        if (ly !== 0) this.lyCmp = -1; // no line compared for the first dot (line 0: 0 since line 153)
        this.enter(ly, 2);
        // SameBoy wy_check at the start of lines 1-143; line 0's start check is void (the frame
        // starts with wy_triggered = false after it), line 0 is first checked at L + 1 (state 7):
        // Gambatte window/late_wy_1 (WY = $FF written in the M-cycle ending at L) has no window.
        // Only with the window enabled (SameBoy wy_check, Gambatte lcdcWinEn): Gambatte
        // window/late_enable_afterVblank_* (window enabled late in line 0, WY = 0) show no window.
        this.wyLs = false;
        if (ly !== 0 && ly === this.wy && (this.lcdc & 0x20) && !this.windowEnableLatch) { this.windowEnableLatch = true; this.wyLs = true; }
    }

    // V of VBlank line v (144-153): nothing compared with LYC yet (SameBoy: ly_for_comparison
    // = -1 at the start of lines 144-153). Lines 144-152: the previous line still compares until
    // V + VB_CMP_CLR (= L, the mode-2 interrupt dot): Gambatte getLycCmpLy / getStat keep the LYC
    // flag of line n-1 while timeToNextLy > 4, i.e. up to line cycle 452 (G - 4 = V + 3).
    // Gambatte lcd_offset/offset1/2_lyc8fint_m1stat_1 read STAT at V + 2 / V + 1 (flag set),
    // offset3_..._1 at V + 4 (clear). Line 153 keeps the SameBoy clear at V (lycEnable
    // lyc153_late_ff45_enable_2 / _ds_2 break otherwise).
    vbLine(v) {
        this.inV = true;
        this.vline = v;
        this.vstep = 0;
        if (v < 153) { this.vClr = VB_CMP_CLR; return; }
        this.vClr = -1;
        this.lyCmp = -1;
        this.checkLYC();
    }

    // Dot (from V) of the next step of the current VBlank line (SameBoy display.c, lines
    // 144-152 and line 153). Line 153: DMG and CGB-C in single speed show LY = 0 from V + 6,
    // CGB-D/E and CGB-C in double speed from V + 8; it compares 153 from V + 6 (CGB-D/E: V + 4),
    // then (DMG, CGB-C single speed) no line from V + 8, and 0 from V + 12.
    vbDue() {
        const s = this.vstep;
        if (this.vline < 153) {
            if (s === 0) return 2;               // LY
            if (s === 1) return KVB;             // LY=LYC compares the line
            if (s === 2) return this.vbDue2();   // line 144: VBlank
            return LINE_DOTS;
        }
        const cgbSs = this.mmu.cgbHardware && !this.dsNow();
        if (s === 0) return 2;
        // DMG: compares 153 at V + 4 too, its LY=LYC interrupt then at V + 5 (LYC_IRQ_LAG) = Gambatte's LycIrq
        // schedule 153 * 456 - 2 (SameBoy compares at V + 6). ly0/lycint152_lyc153irq_late_retrigger_2@dmg.
        if (s === 1) return this.mmu.cgbHardware && this.cgbRevision !== 'C' ? 4 : (cgbSs ? C153 : (this.mmu.cgbHardware ? C153D : 4));
        if (s === 2) return this.l153Late() ? 8 : (cgbSs ? L153 : 6);
        if (s === 3) return 8;
        // Line 0 compared with LYC from V + 12, both models and speeds: SameBoy display.c (line 153,
        // LY=LYC of line 0 12 dots after state 6's counterpart V). Gambatte lyc_irq.cpp schedule()
        // requests the LYC = 0 interrupt at frame cycle 153 * 456 + 6 = V + 13 (V = 153 * 456 - 7:
        // L = Gambatte's mode-2 interrupt at line cycle 452, V = L - 3), the others at n * 456 - 2 =
        // L + 2. Single speed: the request follows the comparison by LYC_IRQ_LAG = 1 dot (lines 1-143:
        // compare L + 1, request L + 2), so V + 12. Double speed: the request comes with the
        // comparison, 1 dot before Gambatte's on lines 1-143 (L + 1 vs L + 2); the same relation on
        // line 0 gives V + 12 again.
        // (V + 13 in double speed breaks ly0 lycint152_lyc0irq_ds_2, lyc0int_m0irq_ds_1, lycEnable
        // lyc153_late_ff41/ff45_enable_ds_lcdoffset1_2, m2enable lyc0_late_m2enable_lycdisable_ds_1.)
        if (s === 4) return 12;
        return LINE_DOTS + VB_EARLY;             // line 0's L
    }

    // Dot (from V) of the next VBlank-line event: vbDue or the compare clear (vbLine).
    vbNext() {
        const d = this.vbDue();
        return this.vClr >= 0 && this.vClr < d ? this.vClr : d;
    }

    // CGB palette data (BCPD/OCPD) blocked: reads $FF, writes ignored (the index still advances).
    // From PB3/PB3D dots after STAT shows mode 3 to PB0/PB0D dots after it shows mode 0 (see there;
    // Gambatte cgbpal_m3 m3start/m3end, SCX 0-5, single and double speed, lcdoffset1).
    // Gambatte video.cpp cgbpAccessible checks reads and writes at the same CPU cycle; a write
    // reaches the PPU PIPE_WP dots after the point of a read in the same M-cycle (writePhase:
    // that correction is for the pixel pipeline), so a write is tested as of that point (w).
    palBlocked(w = false) {
        if (!(this.lcdc & 0x80) || !this.mmu.cgbHardware || this.lcdOnLine) return false;
        const c = w ? this.cycles - PIPE_WP : this.cycles;
        const ds = this.dsNow();
        if (this.mode === 3) return c >= (ds ? PB3D : PB3);
        if (this.mode === 0 && !this.inV) return c < (ds ? PB0D : PB0);
        return false;
    }

    // The next LY=LYC comparison that changes the compared line: { line, dots until it } or null.
    nextCmp(m0 = false) {
        if (!(this.lcdc & 0x80)) return null;
        if (!this.inV) {
            if (this.mode === 2 && this.m2a) return { line: this.ly, dots: M2_LAG - this.cycles };
            if (m0 && this.mode === 0 && !this.lcdOnLine) {
                const r = LINE_DOTS - MODE2_DOTS - this.mode3Len + this.hbAdj - this.cycles;
                return this.ly === 143 ? { line: 144, dots: r - VB_EARLY + KVB } : { line: this.ly + 1, dots: r + M2_LAG };
            }
            return null;
        }
        const s = this.vstep, v = this.vline;
        if (v < 153) return s <= 1 ? { line: v, dots: KVB - this.cycles } : null;
        if (s <= 1) return { line: 153, dots: this.vbDueAt(1) - this.cycles };
        return { line: 0, dots: this.vbDueAt(4) - this.cycles };
    }

    vbDueAt(st) { const s = this.vstep; this.vstep = st; const d = this.vbDue(); this.vstep = s; return d; }

    // CGB: true if the mode-0 STAT source rises within ds T-cycles (double speed) / ss dots (single speed).
    toM0(ds, ss) {
        if (this.mode !== 3 || !(this.lcdc & 0x80)) return false;
        let len = this.accuracy === 'fast' ? this.mode3Len : this.m3End();
        if (len < 0) len = this.predictMode3Len();
        if (len < 0) return false;
        const d = len - this.cycles;
        return this.dsNow() ? 2 * d - (this.halfT ? 1 : 0) <= ds : d <= ss;
    }

    dsNow() { const io = this.mmu.ioHandler; return !!(io && io.doubleSpeed); }

    // Line 144: dot of VBlank (vbDue step 2).
    vbDue2() { return 5; }

    // CGB-D/E, or CGB-C in double speed: LY reads 153 until V + 8.
    l153Late() {
        if (!this.mmu.cgbHardware) return false;
        const io = this.mmu.ioHandler;
        return this.cgbRevision !== 'C' || !!(io && io.doubleSpeed);
    }

    // Take the VBlank-line steps due by now; false when nothing more happens before now.
    vbStep() {
        for (;;) {
            const due = this.vbDue();
            if (this.vClr >= 0 && this.vClr <= due) { // see vbLine
                if (this.cycles < this.vClr) return false;
                this.late = this.cycles - this.vClr;
                this.vClr = -1;
                this.lyCmp = -1;
                this.checkLYC();
                continue;
            }
            if (this.cycles < due) return false;
            this.late = this.cycles - due;
            const s = this.vstep++;
            const v = this.vline;
            if (v < 153) {
                if (s === 0) {
                    this.ly = v;
                    // Line 144: the mode-2 STAT source fires as LY changes (SameBoy state 26)
                    if (v === 144) { this.m2v144 = true; this.hold144 = false; this.k144 = -1; this.updateStatLine(true); }
                } else if (s === 1) {
                    this.lyCmp = -2;
                    this.line143 = this.statLine;
                    this.checkLYC(true);
                } else if (s === 2) {
                    if (v !== 144) continue;
                    // VBlank (SameBoy state 24): mode 1, VBlank request, and the mode-2 source again,
                    // unless the line was high before line 144 was compared: Gambatte
                    // m1/lyc143_late_m2enable_lycdisable_2 (CGB: LY=LYC on 143, OAM enable written
                    // too late to count, see irqSources) gives no request; Gambatte doM2Event blocks
                    // it the same way when LY=LYC matched the line before.
                    // CGB, after a late STAT write (k144): the OAM request uses the old OAM enable, and an
                    // old HBlank or OAM enable blocks the VBlank request (Gambatte doM1Event with the old
                    // statReg_). m1 ly143_late_m2enable_2, m1irq_m2disable_lycdisable_2.
                    if (!this.statLine && !this.line143 && !this.hold144 && (this.k144 >= 0 ? this.k144 : this.stat) & 0x20) this.raise(2);
                    this.raise(1);
                    if (this.k144 > 0) this.statLine = true;
                    this.setMode(1);
                    this.frameComplete = true;
                    if (this.skipFrame) this.blankFirstFrame();
                    if (this.sgbMask === 1 && ++this.sgbFreezeFrames >= SGB_FREEZE_TIMEOUT_FRAMES) {
                        this.sgbMask = 0;
                        this.sgbFreezeFrames = 0;
                    }
                    if (this.sgbOut) this.sgbOut.frameDone(); // SGB / colour: colour the frame
                    return true;
                } else {
                    this.cycles -= LINE_DOTS;
                    this.vbLine(v + 1);
                }
                continue;
            }
            // line 153
            const late = this.l153Late();
            if (s === 0) { this.ly = 153; continue; }
            if (s === 1) { this.lyCmp = 153; }
            else if (s === 2) { this.ly = 0; continue; }
            else if (s === 3) { if (!late) this.lyCmp = -1; else continue; }
            else if (s === 4) { this.lyCmp = -2; }
            else {
                this.cycles -= LINE_DOTS + VB_EARLY;
                this.late = this.cycles;
                this.inV = false;
                this.windowLine = 0;
                this.windowEnableLatch = false; // line 0: see lineStart
                this.lineStart(0);
                return true;
            }
            this.checkLYC(true);
        }
    }

    // The first frame after the LCD is switched on is not shown: the screen stays blank until the
    // next one (SameBoy display.c: GB_FRAMESKIP_LCD_TURNED_ON; little-things-gb firstwhite).
    // Its lines are blanked as they are completed (flushLine) or cut off by LCD off (writeByte).
    blankFirstFrame() {
        this.skipFrame = false;
        this.pix32.fill(this.mmu.cgbMode ? pack(255, 255, 255) : this.colors32[0]);
    }

    blankLine() {
        if (this.ly < 144) this.pix32.fill(this.mmu.cgbMode ? pack(255, 255, 255) : this.colors32[0], this.ly * 160, this.ly * 160 + 160);
    }

    // Dots from the dot of the last pixel to the mode-0 STAT request; also the dots between it and
    // the STAT mode change (single speed: STAT reads mode 0 in the dot of the last pixel and the
    // request follows a dot later, SameBoy states 21/22; double speed: both a dot after the last
    // pixel). The request is Gambatte's m0 irq event: Gambatte video.cpp getStat reads mode 0 from
    // cc + 2 >= m0TimeOfCurrentLine (NextM0Time: xpos 167), and the m0 irq is scheduled at xpos 166
    // (predictedNextXposTime(lcd_hres + 6)), 1 dot earlier, i.e. 1 cc after STAT mode 0 in single
    // speed and 0 cc in double speed (where a dot is 2 cc). STAT is read at the same point here
    // as Gambatte's cc, so the m0 irq is 1 dot after STAT mode 0 in single speed, 0 in double
    // speed: this lag. The FF41/FF45 rules that compare a write with Gambatte's m0 irq use it.
    m0Lag() {
        const io = this.mmu.ioHandler;
        return io && io.doubleSpeed ? 0 : 1;
    }

    // Accurate mode, mode 3: run the line model up to the current dot and return the mode 3
    // length if mode 3 is over by now (STAT has shown mode 0 since dot len - CGB early), else -1.
    // Mode 3 ends END_LAG dots before the model pushes its last pixel; when
    // that pixel is less than END_WINDOW dots ahead, a dry copy of the model is run that far
    // to see where it lands. Nothing else is predicted: a register write changes the outcome
    // at the next call.
    m3End() {
        const m = this.lmEnsure();
        const c = this.cycles;
        if (m.dot < c) this.runLine(c, false);
        const lim = c;
        let end = m.end, drawn = m.drawn;
        if (m.lx < 160) {
            if (m.pEnd >= 0) { // found by an earlier look-ahead, no write since
                end = m.pEnd; drawn = m.pDrawn;
            } else {
                const until = lim + END_WINDOW;
                if (m.dot + 160 - (m.lx < -8 ? -8 : m.lx) > until) return lim >= MODE3_MAX ? MODE3_MAX : -1; // >= 1 dot per pixel
                this.lm = lmToDry(m);
                this.runLine(until, true);
                this.lm = m;
                end = DRY.end; drawn = DRY.drawn;
                if (end >= 0) { m.pEnd = end; m.pDrawn = drawn; }
            }
        }
        let len = end < 0 ? MODE3_MAX : end - this.m0Lag();
        if (len > MODE3_MAX) len = MODE3_MAX;
        return len <= lim ? len : -1;
    }

    // Accurate mode, mode 3: the mode 3 length if no register changes from now on (a dry run of
    // the model to its last pixel). For cyclesUntilNextEvent and savestates only.
    predictMode3Len() {
        const m = this.lmEnsure();
        let end = m.end, drawn = m.drawn;
        if (m.lx < 160) {
            this.lm = lmToDry(m);
            if (DRY.dot < this.cycles) this.runLine(this.cycles, true);
            this.runLine(BIG, true);
            this.lm = m;
            end = DRY.end; drawn = DRY.drawn;
        }
        let len = end < 0 ? MODE3_MAX : end - this.m0Lag();
        return len > MODE3_MAX ? MODE3_MAX : len;
    }

    // The line model of the current line (started now from dot 0 if this line was begun by the
    // fast renderer, i.e. after a switch of `accuracy` or loading a state without one).
    lmEnsure() {
        const m = this.lm;
        if (!m.slow) this.beginSlow();
        return m;
    }

    // Accurate mode, start of mode 0: the model outputs its last pixels up to mode-0 dot c.
    lmCatchUp(c) {
        if (this.linePending && this.lm.slow) this.runLine(this.mode3Len + c, false);
    }

    // Accurate mode, mode 2: OAM scan up to `dot` dots into mode 2 (entry i is read at dot 2i;
    // first 10 matches in OAM order, with the object height as of that dot).
    scanTo(dot) {
        let i = this.scanIdx;
        const n = dot >= MODE2_DOTS ? 40 : (dot + 1) >> 1;
        if (i >= n) return;
        // OAM DMA in progress: every entry read now is off-screen (Pan Docs "OAM DMA Transfer").
        // The CPU clocks the PPU M-cycle by M-cycle while a DMA runs, so it applies per entry.
        // Likewise while a speed-switch stall keeps OAM locked (speedStall).
        if (this.stallLock !== 0) { this.scanIdx = n; return; }
        const oam = this.mmu.oam, y = this.ly;
        const spO = this.spO, spX = this.spX, spRow = this.spRow;
        let count = this.spCount;
        // OAM DMA running (CPU not halted): the scan does not fetch the entry's Y and X bytes
        // (SameBoy add_object_from_index: mode2_y_bus / mode2_x_bus are only reloaded when no DMA
        // is active), it keeps testing the pair the bus held last - the last entry read before
        // the DMA (or, for the first lines, entry 39 of the previous scan). A halted CPU stops the
        // DMA and the scan adds nothing (CGB before E, see above).
        // The DMA takes the bus from 2 T-cycles into the M-cycle after the one that wrote FF46
        // (its setup M-cycle, dmaStart 1; the CPU clocks the PPU M-cycle by M-cycle then, so
        // that M-cycle ends now), for the OAM read of an entry at SCAN_CGB + 2i on both models
        // (the DMG tests it 2 dots later, SCAN_DMG). Gambatte oamdma/late_sp{00,01,02,39}{x,y}_*
        // (single and double speed, DMG and CGB) pin it: read 1 T after the write's M-cycle: not
        // taken, 3 T after: taken (double speed: 2 T after: taken).
        const mmu = this.mmu;
        const ds = !!(mmu.ioHandler && mmu.ioHandler.doubleSpeed);
        const dmaFrom = (mmu.dmaActive && mmu.dmaOamWord() >= 0) ? -999
            : (mmu.dmaStart === 1 ? this.cycles - (ds ? 1 : 2) : 999);
        // The DMA also owns OAM through its end step, the M-cycle after the one that wrote byte 159
        // (Gambatte updateOamDma pos 160 -> endOamDma; SameBoy GB_is_dma_active: dest != 0xA1), from the
        // same point in the M-cycle as the start rule. A HALT entered with the end step pending completes it
        // before the DMA freezes (CPU.freezeDma), so a halted CPU never holds it pending here.
        const dmaTo = mmu.dmaActive && mmu.dmaIndex === 160
            ? this.cycles - (ds ? 1 : 2) : -999;
        const dma0 = dmaFrom < 999 || dmaTo > -999;
        const cpu = dma0 ? mmu.ioHandler && mmu.ioHandler.cpu : null;
        const halted = !!(cpu && cpu.halted);
        for (; i < n; i++) {
            let by, bx;
            const dma = dma0 && (dmaTo > -999 ? SCAN_CGB + 2 * i < dmaTo : SCAN_CGB + 2 * i >= dmaFrom);
            this.eCnt[i] = -1;
            if (dma && !halted) { by = this.busY; bx = this.busX; } else {
                by = this.busY = oam[i << 2]; bx = this.busX = oam[(i << 2) + 1];
                if (dma) continue;
            }
            this.eCnt[i] = count; this.eY[i] = by; this.eX[i] = bx;
            const big = this.eBig[i] = this.szHist.length ? this.objBig(i) : this.szHist0;
            if (count >= 10) continue; // the entries are still read: they load the bus
            const sy = by - 16;
            if (y < sy || y >= sy + (big ? 16 : 8)) continue;
            spO[count] = i << 2;
            spX[count] = bx - 8;
            spRow[count] = y - sy;
            count++;
        }
        this.scanIdx = i;
        this.spCount = count;
    }

    // OBJ height of OAM entry i during the OAM scan. szHist holds the LCDC.2 writes of this line's
    // scan (dot from L at which the write reached the PPU, value), szHist0 the value at L; a write
    // is seen by a sample at dot s if it reached the PPU before s (dot < s).
    // Gambatte SpriteMapper::OamReader::update reads OAM position p (entry p >> 1) at line cycle p
    // (toPosCycles = lineCycles + 1 > p: processed with the size in force before that cycle); the
    // CGB latches the size at both positions of an entry and ORs them, the DMG takes the odd one
    // only. Line cycle 0 is L + 4 (L = line cycle 452 of the line before). LCD::lcdcChange applies
    // the OBJ size at cc + 2 (DMG: second setLcdc; CGB: setLcdc(data, cc + 2); double speed 2 cc =
    // 1 dot); position p sees it if lineCycles(cc + delay) + 1 <= p, i.e. cc < L + 4 + p - delay. The write reaches the PPU here at cc + w, w its phase as writePhase gives it for an
    // OBJ-size write (DMG WP_DMG -2 + PIPE_WP = -1; CGB WP_CGB 0 + PIPE_WP = 1; double speed
    // WP_CGB_2X -2 T + 2 PIPE_WP T = 0): s = p + 4 - delay + w. DMG p = 2i + 1: 2i + 2; CGB p = 2i,
    // 2i + 1: single speed 2i + 3, 2i + 4, double speed 2i + 3, 2i + 4. Gambatte
    // sprites/late_sizechange* (38 cases; DMG 2i + 3 breaks 5, CGB single speed +-1 breaks 2-3).
    objBig(i) {
        const h = this.szHist;
        if (!this.mmu.cgbHardware) {
            const s = (2 * i + 1) + 4 - 2 + (WP_DMG[0] + PIPE_WP);
            let v = this.szHist0;
            for (let k = 0; k < h.length && h[k] < s; k += 2) v = h[k + 1];
            return v;
        }
        const s1 = 2 * i + (this.dsNow() ? 4 - 1 + (WP_CGB_2X[0] + 2 * PIPE_WP) / 2 : 4 - 2 + WP_CGB[0] + PIPE_WP);
        let v1 = this.szHist0, v2 = this.szHist0;
        for (let k = 0; k < h.length; k += 2) {
            if (h[k] < s1) v1 = h[k + 1];
            if (h[k] < s1 + 1) v2 = h[k + 1];
        }
        return v1 | v2;
    }

    // LCDC.2 written during the OAM scan (or in the first dots of mode 3, still within the last
    // entry's samples): record it and redo the entries already scanned whose height changes.
    objSizeEdge(val) {
        const c = this.mode === 3 ? MODE2_DOTS + this.cycles : this.cycles + (this.halfT ? 0.5 : 0);
        this.szHist.push(c, (val & 4) ? 1 : 0);
        let count = -1;
        const y = this.ly;
        for (let i = 0; i < this.scanIdx; i++) {
            if (this.eCnt[i] < 0) continue;
            const b = this.objBig(i);
            if (count < 0) {
                if (b === this.eBig[i]) continue;
                count = this.eCnt[i];
            }
            this.eCnt[i] = count;
            this.eBig[i] = b;
            if (count >= 10) continue;
            const sy = this.eY[i] - 16;
            if (y < sy || y >= sy + (b ? 16 : 8)) continue;
            this.spO[count] = i << 2; this.spX[count] = this.eX[i] - 8; this.spRow[count] = y - sy; count++;
        }
        if (count >= 0) this.spCount = count;
    }

    // Accurate mode: end of the OAM scan. Priority order and height as the fast renderer keeps
    // them (only used if the line is handed to it; the model needs neither).
    scanFinish() {
        const count = this.spCount, spX = this.spX, order = this.spOrder;
        this.spH16 = (this.lcdc & 0x04) !== 0;
        for (let i = 0; i < count; i++) order[i] = i;
        if (count > 1 && (!this.mmu.cgbMode || (this.mmu.opri & 1))) {
            for (let i = 1; i < count; i++) {
                const v = order[i], vx = spX[v];
                let j = i - 1;
                while (j >= 0 && spX[order[j]] > vx) { order[j + 1] = order[j]; j--; }
                order[j + 1] = v;
            }
        }
    }

    // Dots until the next mode change, LY change, STAT/VBlank request, frameComplete or
    // HDMA step; step(n) with n <= this value triggers nothing before its final cycle, and
    // exactly this value triggers the transition. LCD off: <= 456 (next blank-frame tick).
    cyclesUntilNextEvent() {
        let r;
        if (!(this.lcdc & 0x80)) {
            r = FRAME_DOTS - this.cycles;
            return r >= LINE_DOTS ? LINE_DOTS : (r > 0 ? r : 1);
        }
        switch (this.mode) {
            case 2: r = (this.m2a ? M2_LAG : MODE2_DOTS) - this.cycles; break;
            case 3: r = (this.accuracy === 'fast' ? this.mode3Len : this.predictMode3Len()) - this.cycles; break;
            case 0:
                if (this.m0a) { r = 1 - this.cycles; break; }
                if (this.hdmaDue) { r = this.hdmaAt - this.cycles; break; }
                if (this.inV) { r = this.vbNext() - this.cycles; break; }
                if (this.lcdOnLine) { r = LCD_ON_M3 - this.cycles; break; }
                r = LINE_DOTS - MODE2_DOTS - this.mode3Len + this.hbAdj - (this.ly === 143 ? VB_EARLY : 0) - this.cycles;
                break;
            default: r = this.vbNext() - this.cycles; break;
        }
        if (this.lycIrqAt >= 0 && this.lycIrqAt - this.clk < r) r = this.lycIrqAt - this.clk;
        return r > 0 ? r : 1;
    }

    // Mode 2 -> 3: latch per-line state, select sprites, size mode 3.
    // Accurate mode: the OAM scan is already done (scanTo) and the line model starts at dot 0;
    // mode3Len is only known when mode 3 ends (m3End).
    // noScan: first line after LCD on, which has no OAM scan (no objects).
    startMode3(noScan = false) {
        this.lm.g166 = -1; this.lm.g166Seen = false;
        // DMG: the line starts in window mode when a window start is pending (w166S) and the window
        // is enabled; the decision is final at W3_START (w166Settle).
        this.wx166 = !this.mmu.cgbHardware && (this.w166S & 1) !== 0 && (this.lcdc & 0x20) !== 0;
        this.w166Pend = !this.mmu.cgbHardware;
        if (this.winEnM2) { // see winEnableCheck
            this.winEnM2 = false;
            if (this.wy === this.ly && (this.lcdc & 0x20)) this.windowEnableLatch = true;
        }
        this.setMode(3);
        this.lm.slow = false;
        this.lineScx7 = this.scx & 7;
        this.winTriggered = false;
        this.lineBlack = this.stallLock === 1;
        if (this.accuracy !== 'fast') {
            this.scanFinish();
            this.mode3Len = MODE3_MIN; // placeholder until m3End
            this.beginSlow();
            return;
        }
        if (noScan || this.stallLock !== 0) { this.spCount = 0; this.spH16 = (this.lcdc & 0x04) !== 0; } else this.scanSprites();
        this.mode3Len = VARIABLE_MODE3 ? this.computeMode3Len() : MODE3_MIN;
        if (this.wx166) { this.beginSlow(); this.m3Retime(); } // only the dot model starts in window mode
    }



    // End of mode 3: the line is completed LINE_TAIL dots later (flushLine).
    finishLine() {
        this.linePending = true;
    }

    // Draw the line (fast path) or the rest of it (dot model), advance the window line counter.
    flushLine() {
        this.linePending = false;
        const m = this.lm;
        if (m.slow) {
            this.runLine(0x7FFFFFFF, false);
            m.slow = false;
            if (m.winCount) this.windowLine++;
        } else {
            this.renderRange(0, 160);
            if (this.winTriggered) this.windowLine++;
            this.w166Static();
        }
        // first frame after LCD on: not shown (see blankFirstFrame)
        if (this.skipFrame) this.blankLine();
        // drawn during a speed-switch stall without access to video memory (speedStall)
        if (this.lineBlack) {
            this.lineBlack = false;
            if (this.ly < 144) this.pix32.fill(pack(0, 0, 0), this.ly * 160, this.ly * 160 + 160);
        }
    }

    // ---- Mode 3 dot model -------------------------------------------------

    // Pixel transfer in progress: mode 3, or the start of mode 0 before the line is completed.
    // WY written while the LCD is on (lines 0-143): if it matches LY at the next check point
    // (see WY_GRID_*), the window is triggered from there (SameBoy wy_check; within mode 3 from
    // that dot of the line model, wyAt). In mode 3: from a fixed delay after the write instead
    // (see WY2_*). Not modelled: CGB wy_just_checked (state 21).
    // Window switched on (LCDC bit 5) while the LCD is on, lines 0-143, WY = LY: the window is
    // triggered (Gambatte plotPixel starts it at WX when wy2 = LY and the window is enabled, and
    // sets weMaster at the end of the line, M2_LyNon0::f0; SameBoy schedules a WY check on LCDC
    // writes). In HBlank only before that end-of-line check (WIN_EOL_*); in mode 2 if WY = LY
    // still holds as mode 3 starts.
    winEnableCheck() {
        if (this.windowEnableLatch || this.mode === 1 || this.inV || this.lcdOnLine || this.wy !== this.ly) return;
        if (this.mode === 0) {
            const io = this.mmu.ioHandler;
            const eol = LINE_DOTS - (io && io.doubleSpeed ? WIN_EOL_2X : WIN_EOL);
            if (MODE2_DOTS + this.mode3Len + this.cycles < eol) this.windowEnableLatch = true;
            return;
        }
        if (this.mode === 2) { this.winEnM2 = true; return; } // checked as mode 3 starts
        this.windowEnableLatch = true;
        if (this.inPx()) this.m3Retime();
    }

    wyWrite() {
        if (!(this.lcdc & 0x80) || this.windowEnableLatch || this.mode === 1 || this.lcdOnLine) return;
        const io = this.mmu.ioHandler, ds = io && io.doubleSpeed;
        const off = ds ? WY_GRID_2X : this.mmu.cgbHardware ? WY_GRID_CGB : WY_GRID_DMG;
        const dl = this.mode === 2 ? this.cycles : this.mode === 3 ? MODE2_DOTS + this.cycles : MODE2_DOTS + this.mode3Len + this.cycles;
        const at = dl + ((off - dl - 1) & 7) + 1; // the next check point (1-8 dots on)
        if (this.wy !== this.ly) return;
        if (!(this.lcdc & 0x20)) return; // SameBoy wy_check: only with the window enabled
        if (this.mode === 3) { // see WY2_*
            this.wyAt = this.cycles + (ds ? WY2_2X : this.mmu.cgbHardware ? WY2_CGB : WY2_DMG);
            this.m3Retime();
            return;
        }
        if ((this.mode === 3 || this.mode === 2) && at >= MODE2_DOTS && (this.mode === 2 || at < MODE2_DOTS + this.mode3Len)) {
            this.wyAt = at - MODE2_DOTS;
            if (this.mode === 3) this.m3Retime();
        } else if (at < MODE2_DOTS || this.mode !== 2) {
            if (this.mode === 0 && (ds ? WEOLD : WEOLS) && MODE2_DOTS + this.mode3Len + this.cycles >= LINE_DOTS - (ds ? WIN_EOL_2X : WIN_EOL)) return;
            // CGB single speed: the end-of-line cutoff applies to the check point that sees the write, not
            // to the write (window/arg late_wy_FFto0_ly2_2, FFto1_ly2_2, 10to0_ly1_2; double speed:
            // breaks late_wy_FFto0_ly2_ds_1).
            if (this.mode === 0 && this.mmu.cgbHardware && !ds && at >= LINE_DOTS - WIN_EOL) return;
            this.windowEnableLatch = true;
            if (this.inPx()) this.m3Retime();
        }
    }

    inPx() {
        return this.mode === 3 || this.linePending;
    }

    // DMG window start state, w166S = Gambatte PPUPriv::winDrawState (bit 0 win_draw_start, bit 1
    // win_draw_started), tracked for the WX = 166 window (the only start the DMG carries to the next line).
    //  - plotPixel at xpos 166 (runLine, lx 159) with the window triggered (WY): enabled and nothing
    //    started -> start + started, window line + 1; otherwise win_draw_start is set.
    //  - M3Start::f0 (w166Settle, W3_START): start set and window enabled -> the line begins in window
    //    mode (wx166, started); otherwise the state is cleared.
    //  - PPU::setLcdc (writeByte FF40): WE cleared drops win_draw_started if it is the only bit or the
    //    line's pixel transfer has ended (xpos = 168, also before M3Start); WE set with only
    //    win_draw_start pending sets started again and advances the window line.
    // windowLine here runs a line behind Gambatte's winYPos (it is advanced after a window line),
    // so only the setLcdc increment is applied at once: M3Start's is the one the previous line's
    // end of window already made, plotPixel's is the end-of-line one.
    w166Settle() {
        if (!this.w166Pend) return;
        this.w166Pend = false;
        this.w166S = this.wx166 ? 2 : 0;
    }

    // Fast renderer, a line without dot model (no register changed during it): the same plotPixel step.
    w166Static() {
        if (this.mmu.cgbHardware || this.wx !== 166 || !this.windowEnableLatch) return;
        this.w166Settle();
        if (this.w166S === 0 && (this.lcdc & 0x20)) this.w166S = 3; else this.w166S |= 1;
    }

    // A pixel-affecting register is about to change during pixel transfer: switch the line to
    // the dot model (the registers have not changed since mode 3 started, so it can start
    // from dot 0) and run it up to now: the CPU has brought the PPU to the T-cycle at which
    // this register is written (writePhase), so the new value is used from this dot on.
    m3Sync() {
        if (!(this.lcdc & 0x80)) return;
        if (!this.lm.slow) this.beginSlow();
        this.lm.pEnd = -1; // a register changes: m3End's look-ahead is void
        this.runLine(this.mode === 3 ? this.cycles : this.mode3Len + this.cycles, false);
    }

    // BGP/OBP0/OBP1 write in mode 3. DMG: for the pixel output in the dot of the write the
    // palette reads as old | new (SameBoy GB_CONFLICT_PALETTE_DMG).
    m3PalWrite(which, val) {
        this.m3Sync();
        // No OR before pixel 0 is output: the line's first pixel takes the new value at once.
        // Empirical, measured against AGE m3-bg-bgp (DMG-C rows 9 and 21, write at lx 0).
        if (this.mmu.cgbHardware || !(this.lcdc & 0x80) || this.lm.lx <= 0) return;
        const old = which === 0 ? this.bgp : (which === 1 ? this.obp0 : this.obp1);
        if (which === 0) this.bgp = old | val; else if (which === 1) this.obp0 = old | val; else this.obp1 = old | val;
        this.updateDmgPalette(which);
        this.runLine(this.lm.dot + 1, false);
    }

    // Fast mode, after an LCDC/WX change in mode 3: re-derive the mode 3 length from the model.
    // (Accurate mode needs no prediction: m3End decides at every step.)
    m3Retime() {
        if (this.accuracy !== 'fast' || !this.lm.slow || this.mode !== 3) return;
        const m = this.lm;
        const snap = Object.assign({}, m);
        this.runLine(0x7FFFFFFF, true);
        const end = m.end, drawn = m.drawn;
        Object.assign(m, snap);
        let len = end - this.m0Lag();
        if (len > MODE3_MAX) len = MODE3_MAX;
        this.mode3Len = len;
    }

    beginSlow() {
        const m = this.lm;
        m.slow = true;
        m.dot = 0;
        m.lx = -16;
        m.fifoN = 0;
        m.p = PX0 - 8 - FETCH_DOTS; // dummy tile is pushed at PX0 - 8
        m.stage = 3;
        m.lo = m.hi = m.attr = 0;
        m.fTile = m.fAttr = m.fLo = m.fHi = m.fRow = 0;
        m.fWin = false;
        m.stall = 0;
        m.sprPend = -1;
        m.sprIdx = 0;
        m.tileUsed = m.x0Used = m.drawn = false;
        m.outLcdc = m.prevLcdc = this.lcdc;
        m.win = false;
        m.winX = m.bgX = m.winCount = 0;
        m.wxDot = -1;
        m.win0 = (this.lcdc & 0x20) !== 0;
        m.g166 = -1; m.g166Seen = false;
        m.e166 = false; m.hold = 0;
        if (this.wx166) { // DMG: window carried over from WX = 166 on the line before, from tile 1
            m.win = true; m.winX = 1; m.winCount = 1; m.winLx = -99;
        }
        m.insZero = false;
        m.winPre = false;
        m.end = -1;
        m.pEnd = -1;
        m.pDrawn = false;
        m.scyNow = m.scyPrev = this.scy;
        m.scxNow = m.scxPrev = this.scx;
        m.oCol.fill(0);
        // objects in X order, ties by OAM index (spO is in OAM order)
        const ord = m.ord, spX = this.spX, n = this.spCount;
        for (let i = 0; i < n; i++) {
            let j = i - 1;
            while (j >= 0 && spX[ord[j]] > spX[i]) { ord[j + 1] = ord[j]; j--; }
            ord[j + 1] = i;
        }
    }

    // Run the dot model of the current line for dots [m.dot, until). dry: timing only (no
    // VRAM reads, no output, windowLine untouched); the caller restores the state.
    runLine(until, dry) {
        const m = this.lm;
        const spX = this.spX, ord = m.ord, count = this.spCount;
        const dmg = !this.mmu.cgbHardware;
        const objLoAt = dmg ? OBJ_LO_AT : CGB_OBJ_LO_AT;
        // A WY write made in mode 3 counts for the window start check at dot d if d >= wyAt + wyLag. FITTED: wyLag = 1 on
        // the DMG, 0 on the CGB. Gambatte (see WY2_*) has the new WY seen from cc + 3 (DMG) / cc + 7 (CGB), so relative to
        // Gambatte's plotPixel at xpos = WX this check sees a DMG write at Gambatte's own dot and a CGB write one dot early;
        // Gambatte's xpos timeline is the same on both models (M3Start at line cycle 83 + cgb, its spin ends with
        // nextCall(1 - cgb); xpos 167 at line cycle 251 + SCX % 8 on both), so no Gambatte rule gives a model difference
        // here, and the trigger below (lx = WX - 7, enable bit as of the dot before) is the same on both models too.
        // wyLag 0 breaks window/arg/late_wy_FFto2_ly2_scx3_3@dmg, 2 breaks late_wy_10to1_ly1_2, FFto0_ly0_2,
        // FFto2_ly2_2, FFto2_ly2_wx0f_2 (@dmg). A derivation needs the dot of Gambatte's plotPixel(xpos = WX) on this
        // timeline per model.
        const wyLag = dmg ? 1 : 0;
        const late = dmg ? 0 : CGB_DATA_LATE; // (lmFetch is only called when a step is due)
        // pixel output (registers and palettes cannot change during one call)
        const cgb = !!this.mmu.cgbMode, bg32 = cgb ? this.cgbBg32 : this.dmgBg32;
        const plain = (this.sgbOut ? 0 : this.sgbMask) === 0;
        const pix = this.pix32, pixBase = this.ly * 160, oCol = m.oCol;
        let d = m.dot;
        for (; d < until && m.lx < 160; d++) {
            m.scyPrev = m.scyNow; m.scyNow = this.scy; // SCY in the previous dot (CGB-C, see lmFetch)
            m.scxPrev = m.scxNow; m.scxNow = this.scx; // SCX in the previous dot (DMG fine scroll)
            const lcdc = this.lcdc;
            m.prevLcdc = m.outLcdc; // LCDC in the previous dot
            m.outLcdc = lcdc;
            if (m.stall > 0) { // object fetch: pixel output stalls, the BG fetch goes on
                if (m.stage < 3 && d - m.p >= (m.stage === 0 ? F_MAP : (m.stage === 1 ? F_LO : F_HI) + late)) this.lmFetch(d, dry);
                const st = --m.stall;
                if (!dry) {
                    if (st === objLoAt) m.oLo = this.lmObjByte(m.sprPend, 0);
                    else if (st === OBJ_HI_AT) this.selGlitch = m.oHi = this.lmObjByte(m.sprPend, 1);
                    if (st === 0) this.lmObject(m.sprPend);
                }
                continue;
            }
            // Window: starts when the next pixel is at WX - 7; the fetcher restarts. The enable bit
            // must already have been set a dot earlier (both models: Gambatte plotPixel samples it at
            // xpos = WX, one dot before this check: window/late_reenable_scx3_2, _ds_2,
            // late_enable_ly0_ds_2 on the CGB), and on the DMG a window switched on
            // just after that point still starts one pixel late (m3_lcdc_win_en_change_multiple_wx),
            // except in the dot in which WX changes (m3_wx_6_change).
            if (m.hold > 0) { m.hold--; m.p++; continue; } // cancelled window start: fetcher and output paused
            if (dmg && this.w166Pend && d >= W3_START && !dry) this.w166Settle();
            if (dmg && this.wx === 166 && m.lx === 159 && !m.e166) {
                // DMG, WX = 166: no window is drawn on this line, but the window start is noted for the
                // next one (Gambatte plotPixel at xpos 166: with the window enabled and nothing started it
                // starts and advances the window line, otherwise win_draw_start is set; see w166S).
                m.e166 = true;
                if (this.windowEnableLatch || (this.wyAt >= 0 && d >= this.wyAt + wyLag)) {
                    if (this.w166S === 0 && (lcdc & m.prevLcdc & 0x20)) {
                        if (!dry) this.w166S = 3;
                        if (m.winCount++ > 0 && !dry) this.windowLine++;
                    } else if (!dry) this.w166S |= 1;
                }
            }
            // DMG: the window start is decided from the enable bit as of the dot before (Gambatte plotPixel
            // at xpos = WX); when it is cleared in the very next dot the start sequence (6 dots, no window
            // pixels) still runs: the mode 3 of window/late_disable_* stays long (out3), the pixels stay
            // as they are (mealybug m3_lcdc_win_en_change_multiple_wx).
            if (dmg && !m.win && (m.prevLcdc & ~lcdc & 0x20) && m.lx === this.wx - 7 && this.wx !== 166 &&
                (this.windowEnableLatch || (this.wyAt >= 0 && d >= this.wyAt + wyLag))) {
                m.hold = WIN_START_DOTS - 1; m.p++; continue;
            }
            if (!m.win && (lcdc & m.prevLcdc & 0x20) && (this.windowEnableLatch || (this.wyAt >= 0 && d >= this.wyAt + wyLag)) &&
                (m.lx === this.wx - 7 || (dmg && m.lx === this.wx - 6 && d !== m.wxDot))) {
              if (dmg && this.wx === 166) {
                // (handled above)
              } else {
                // CGB: the BG state, restored if the window is switched off during its first fetch
                if (!dmg) {
                    m.winPre = true; m.svLo = m.lo; m.svHi = m.hi; m.svAttr = m.attr; m.svN = m.fifoN;
                    m.svStage = m.stage; m.svP = m.p; m.svBgX = m.bgX; m.svFLo = m.fLo; m.svFHi = m.fHi;
                    m.svFAttr = m.fAttr; m.svFRow = m.fRow; m.svFTile = m.fTile; m.svUsed = m.tileUsed;
                }
                m.win = true;
                // CGB, WX = 166: the mode-0 interrupt source rises a dot later, still in mode 3
                // (SameBoy display.c wx_166_interrupt_glitch: mode_for_interrupt = 0 after the next dot)
                if (!dmg && !dry && this.wx === 166 && m.g166 < 0) m.g166 = d + 1;
                if (m.winCount++ > 0 && !dry) this.windowLine++; // re-activated: next window row
                m.winLx = m.lx;
                m.winX = 0;
                m.fifoN = 0;
                // WX = 0 with SCX % 8 != 0: the window starts a dot later (m3_window_timing_wx_0)
                m.p = (this.wx === 0 && (this.scx & 7)) ? d + 1 : d;
                m.stage = 0;
              }
            }
            // CGB: window switched off before its first tile is pushed: the window start is abandoned,
            // pixels resume from the BG FIFO and the BG fetch goes on where it was (Gambatte
            // StartWindowDraw::inc and handleWinDrawStartReq, CGB only: it keeps plotting pixels when
            // the window is disabled during the window-start fetch). Gambatte window/late_disable_*:
            // the DMG keeps the longer mode 3 (out3), the CGB does not (out0).
            if (m.winPre && !(lcdc & 0x20)) {
                m.winPre = false; m.win = false; m.fWin = false;
                m.lo = m.svLo; m.hi = m.svHi; m.attr = m.svAttr; m.fifoN = m.svN;
                m.stage = m.svStage; m.p = m.svP; m.bgX = m.svBgX; m.fLo = m.svFLo; m.fHi = m.svFHi;
                m.fAttr = m.svFAttr; m.fRow = m.svFRow; m.fTile = m.svFTile; m.tileUsed = m.svUsed;
            }
            if (m.fifoN === 0 && m.stage === 3 && d >= m.p + FETCH_DOTS) {
                if (m.win) m.winPre = false;
                let ins = false;
                if (d === PX0 - 8 && (!m.win || m.winLx === -99)) { // dummy tile: SCX % 8 pixels more will be dropped
                    m.lx = -16;
                    if (!dry) this.lineScx7 = this.scx & 7;
                } else if (dmg && m.win0 && !m.win && !(lcdc & 0x20) && this.windowEnableLatch &&
                    this.wx === (m.lx < -7 ? 0 : m.lx + 7)) {
                    // DMG: window enabled at the start of the line but switched off before WX
                    // matched; when it would have started at a BG tile, one pixel of colour 0
                    // goes out ahead of that tile (Pan Docs "Window"; m3_lcdc_win_en_change_multiple_wx).
                    ins = true;
                }
                m.lo = m.fLo; m.hi = m.fHi; m.attr = m.fAttr;
                m.fifoN = 8;
                m.p = ins ? d + 1 : d;
                m.stage = 0;
                m.tileUsed = false;
                m.insZero = ins;
            }
            if (m.stage < 3 && d - m.p >= (m.stage === 0 ? F_MAP : (m.stage === 1 ? F_LO : F_HI) + late)) this.lmFetch(d, dry);
            if (m.fifoN === 0) continue; // waiting for the fetcher
            // WX matching again while the window is shown, at the start of a window tile:
            // one pixel of colour 0 is inserted.
            if (m.win && m.fifoN === 8 && m.lx === this.wx - 7 && m.lx !== m.winLx && (lcdc & 0x20)) {
                const x = m.lx++;
                if (!dry) this.lmPixel(x, -1, lcdc);
                if (m.lx === 160) m.end = d + 1;
                continue;
            }
            // Objects starting at this pixel (while the fine scroll is discarded: OAM X = 0 matches
            // at the pixel that ends the discard). CGB: fetched whether or not OBJ_EN is set
            // (SameBoy display.c: OBJ_EN || GB_is_cgb; the mixer hides them, see lmPixel).
            const ox = m.lx < -8 ? m.lx + 8 - (this.scx & 7) : m.lx;
            while (m.sprIdx < count && spX[ord[m.sprIdx]] < ox) m.sprIdx++;
            if (m.sprIdx < count && spX[ord[m.sprIdx]] === ox) {
                const s = ord[m.sprIdx++];
                if ((lcdc & 0x02) || !dmg) {
                    let st;
                    if (ox === -8) { // OAM X = 0
                        st = m.x0Used ? 6 : 11;
                        m.x0Used = true;
                        // The object fetch leaves the BG fetcher past its tile-data step (SameBoy display.c: the
                        // fetch waits until fetcher_state >= GET_TILE_DATA_HIGH_T2), so a later object on this
                        // tile (X = 1..7 after X = 0) pays only the 6 dots, like a second object on any tile.
                        m.tileUsed = true;
                    } else {
                        const j = 8 - m.fifoN;
                        st = (m.tileUsed || j >= 5) ? 6 : 11 - j;
                        m.tileUsed = true;
                    }
                    // Objects at the last pixel (OAM X = 167): the mode-0 interrupt source rises when that
                    // pixel would have been pushed without them (the request a dot later, as at a line's
                    // end), while STAT still reads mode 3 through their fetches (Gambatte: the mode-0
                    // interrupt is scheduled at xpos 166 (predictedNextXposTime(lcd_hres + 6)), before
                    // the object fetches of xpos 167; sprites/10spritesPrLine_10xposA7_m0irq_2 and
                    // _m3stat_1/2, window/m2int_wxA6_spxA7_m0irq_2, DMG and CGB). OAM X = 166 is
                    // fetched before it (10xposA6_m0irq_*).
                    if (ox === 159 && !dry && m.g166 < 0) m.g166 = d + 1;
                    m.stall = st - 1;
                    m.sprPend = s;
                    m.drawn = true;
                    continue;
                }
            }
            if (m.insZero) { // glitch pixel (see the tile push above)
                m.insZero = false;
                const x = m.lx++;
                if (!dry) this.lmPixel(x, -1, lcdc);
                if (m.lx === 160) m.end = d + 1;
                continue;
            }
            // Fine scroll (SameBoy render_pixel_if_possible): from the dummy tile on, pixels are
            // dropped until the position's low 3 bits equal SCX's, compared with SCX live at every
            // pop; no match by position -9: the count restarts (8 pixels more, mode 3 longer).
            // The DMG compares SCX as of the previous dot, the CGB SCX as of this dot: Gambatte
            // ppu.cpp M3Start::f1 tests xpos % 8 == scx % 8 at line cycle m3StartLineCycle(cgb) +
            // xpos = 83 + cgb + xpos, a dot earlier on the DMG than on the CGB, and then realigns
            // both models' tile loops (nextCall(1 - cgb): xpos 167 at the same line cycle). The
            // line model compares at the same dot on both models and SCX writes reach it at the
            // same distance from Gambatte's scxChange on both (SCROLL_LEAD), so the DMG compare
            // sees SCX one dot earlier. Gambatte enable_display/ly0_late_scx7_m3stat_scx3_2 (DMG
            // out84 vs CGB, same write cycle), scx_during_m3/scx_0761c0_2/3, scx_m3_extend_1
            // (DMG; live SCX on the DMG breaks these 4).
            if (m.lx < -8) {
                if ((m.lx & 7) === ((dmg ? m.scxPrev : this.scx) & 7)) {
                    m.lx = -8;
                    if (!dry) this.lineScx7 = this.scx & 7;
                } else if (m.lx === -9) {
                    m.fifoN--;
                    m.lx = -16;
                    continue;
                }
            }
            // Pop one pixel (DMG: BG_EN / OBJ_EN reach the mixer a T-cycle after the other
            // LCDC bits, see preWrite).
            const i = 8 - m.fifoN--;
            const x = m.lx++;
            if (!dry) {
                if (plain && x >= 0 && oCol[x + 8] === 0) { // common case of lmPixel, inlined
                    const bit = 7 - i;
                    const col = ((m.lo >> bit) & 1) | (((m.hi >> bit) & 1) << 1);
                    pix[pixBase + x] = cgb ? bg32[((m.attr & 7) << 2) + col]
                        : ((lcdc & 0x01) ? bg32[col] : this.colors32[0]);
                } else this.lmPixel(x, i, lcdc);
            }
            if (m.lx === 160) m.end = d + 1;
        }
        m.dot = d;
    }

    // BG/window fetcher steps due at dot d.
    lmFetch(d, dry) {
        const m = this.lm;
        const j = d - m.p;
        const lcdc = this.lcdc;
        const mmu = this.mmu;
        const vram = mmu.vram;
        if (m.stage === 0) {
            if (j < F_MAP) return;
            m.stage = 1;
            if (m.win && !(lcdc & 0x20)) m.win = false; // window switched off: back to BG
            m.fWin = m.win;
            if (dry) return;
            let a;
            if (m.win) {
                const wl = this.windowLine;
                a = ((lcdc & 0x40) ? 0x1C00 : 0x1800) + (((wl >> 3) & 0x1F) << 5) + (m.winX++ & 0x1F);
                m.fRow = wl & 7;
            } else {
                const y = (this.ly + this.scy) & 0xFF;
                // Tile column from the whole SCX and the pixel position (SameBoy fetcher, GET_TILE_T1:
                // (SCX + position_in_line + 8 - (CGB && no object fetch)) / 8; position < -8, i.e. the
                // first tile: SCX / 8). Its T1 is a dot after the push here, so one pixel more has been
                // popped, unless an object starts at this pixel. So an SCX write whose low bits differ
                // from the latched fine scroll can move the next tile by one column (Gambatte
                // scx_during_m3, AGE m3-bg-scx); with SCX unchanged this is SCX / 8 + tile number.
                let k = m.sprIdx;
                const spX = this.spX, ord = m.ord, cnt = this.spCount;
                const ox = m.lx < -8 ? m.lx + 8 - (this.scx & 7) : m.lx;
                while (k < cnt && spX[ord[k]] < ox) k++;
                const obj = ((lcdc & 0x02) || mmu.cgbHardware) && k < cnt && spX[ord[k]] === ox && m.fifoN > 0;
                const pos = m.lx + (obj || m.fifoN === 0 ? 0 : 1);
                const tx = pos < -8 ? (this.scx >> 3) : ((this.scx + pos + 8 - (!obj && mmu.cgbHardware ? 1 : 0)) >> 3);
                m.bgX++;
                a = ((lcdc & 0x08) ? 0x1C00 : 0x1800) + ((y >> 3) << 5) + (tx & 0x1F);
                m.fRow = y & 7;
            }
            m.fTile = vram[a];
            m.fAttr = mmu.cgbMode ? vram[a + 0x2000] : 0;
        }
        if (m.stage === 1 || m.stage === 2) {
            const hiStep = m.stage === 2;
            if (j < (hiStep ? F_HI : F_LO) + (mmu.cgbHardware ? CGB_DATA_LATE : 0)) return;
            m.stage++;
            if (dry) return;
            let row = m.fRow;
            // DMG and CGB-C: SCY is read again for each bitplane; CGB-D/E use the row latched at the
            // tile map read (SameBoy: fetcher_y for models > CGB_C). CGB-C takes SCY as of the dot
            // before the data read, i.e. at the DMG read dot (mealybug m3_scy_change2 and
            // m3_scy_change both match their cgb_c images with this rule).
            if (!m.fWin) {
                if (!mmu.cgbHardware) row = (this.ly + this.scy) & 7;
                else if (this.cgbRevision === 'C') row = (this.ly + m.scyPrev) & 7;
            }
            const attr = m.fAttr;
            if (attr & 0x40) row = 7 - row;
            const t = m.fTile;
            // CGB: TILE_SEL reaches the fetcher a dot after the other LCDC bits (m3_lcdc_tile_sel_change)
            const sel = mmu.cgbHardware ? m.prevLcdc : lcdc;
            let a = (sel & 0x10) ? (t << 4) : (0x1000 + (((t ^ 0x80) - 0x80) << 4));
            a += (row << 1) + (hiStep ? 1 : 0) + ((attr & 0x08) ? 0x2000 : 0);
            // CGB, TILE_SEL changed in the dot of the read (Mealybug PPU documentation, "TILE_SEL"):
            // set: the byte last read through $8000 addressing (object or BG tile data) is used;
            // cleared: the tile index is read as data, and the $8000-addressed byte is latched.
            // (Only lines drawn by this model update the latch.)
            let v;
            if (!mmu.cgbHardware) v = vram[a];
            else if (!((sel ^ lcdc) & 0x10)) {
                v = vram[a];
                if (sel & 0x10) this.selGlitch = v;
            } else if (lcdc & 0x10) v = this.selGlitch;
            else {
                v = t;
                this.selGlitch = vram[(t << 4) + (row << 1) + (hiStep ? 1 : 0) + ((attr & 0x08) ? 0x2000 : 0)];
            }
            if (attr & 0x20) v = REV8[v];
            if (hiStep) m.fHi = v; else m.fLo = v;
            if (hiStep) return;
            if (j >= F_HI) this.lmFetch(d, dry);
        }
    }

    // Object tile data read (hi: 0 = low bitplane, 1 = high), with the OBJ size as of now.
    // OAM DMA in progress: tile number and attributes come from the 16-bit word the DMA is
    // writing (Pan Docs "OAM DMA Transfer"; lmObjOam gives the offset to read them from).
    lmObjOam(s) {
        const mmu = this.mmu;
        if (mmu.dmaActive) { const w = mmu.dmaOamWord(); if (w >= 0) return w - 2; }
        return this.spO[s];
    }

    lmObjByte(s, hi) {
        const mmu = this.mmu;
        const o = this.lmObjOam(s);
        const attr = mmu.oam[o + 3];
        const h16 = (this.lcdc & 0x04) !== 0;
        let t = mmu.oam[o + 2];
        if (!hi) this.busY = t; // the tile byte travels over the scan's Y bus (SameBoy display.c, object fetch: mode2_y_bus)
        let py = this.spRow[s] & (h16 ? 15 : 7);
        if (attr & 0x40) py ^= h16 ? 15 : 7;
        if (h16) t &= 0xFE;
        const v = mmu.vram[((mmu.cgbMode && (attr & 0x08)) ? 0x2000 : 0) + (t << 4) + (py << 1) + hi];
        return (attr & 0x20) ? REV8[v] : v;
    }

    // Object fetch done: merge its row into the object pixels ahead of the beam.
    lmObject(s) {
        const m = this.lm;
        const mmu = this.mmu;
        const cgb = !!mmu.cgbMode;
        const o = this.spO[s];
        const attr = mmu.oam[this.lmObjOam(s) + 3];
        const b1 = m.oLo, b2 = m.oHi;
        const a = (cgb ? ((attr & 7) << 2) : ((attr & 0x10) ? 4 : 0)) | (attr & 0x80);
        const cgbPrio = cgb && !(mmu.opri & 1);
        const oCol = m.oCol, oAttr = m.oAttr, oIdx = m.oIdx;
        const min = m.lx + 8;
        let pos = this.spX[s] + 8;
        for (let bit = 7; bit >= 0; bit--, pos++) {
            if (pos < min) continue;
            const col = ((b1 >> bit) & 1) | (((b2 >> bit) & 1) << 1);
            if (col === 0) continue;
            if (oCol[pos] === 0 || (cgbPrio && o < oIdx[pos])) {
                oCol[pos] = col; oAttr[pos] = a; oIdx[pos] = o;
            }
        }
    }

    // Output pixel x (< 0: discarded) from FIFO position i (-1: colour 0), mixing in the
    // object pixel.
    lmPixel(x, i, lcdc) {
        const m = this.lm;
        const oc = x >= -8 ? m.oCol[x + 8] : 0;
        if (x < 0) { if (oc) m.oCol[x + 8] = 0; return; }
        const cgb = !!this.mmu.cgbMode;
        const bit = 7 - i;
        let col = i < 0 ? 0 : ((m.lo >> bit) & 1) | (((m.hi >> bit) & 1) << 1);
        let color;
        if (cgb) color = this.cgbBg32[((m.attr & 7) << 2) + col];
        else if (lcdc & 0x01) color = this.dmgBg32[col];
        else { col = 0; color = this.colors32[0]; }
        if (oc) {
            m.oCol[x + 8] = 0;
            const oa = m.oAttr[x + 8];
            if (!(lcdc & 0x02)) { /* objects switched off: fetched pixels are not shown */ }
            else if ((cgb && !(lcdc & 0x01)) || col === 0 || !((cgb && (m.attr & 0x80)) || (oa & 0x80))) {
                color = (cgb ? this.cgbObj32 : this.dmgObj32)[(oa & 0x7F) + oc];
            }
        }
        const mask = this.sgbOut ? 0 : this.sgbMask; // SGB output: masked when the frame is coloured
        if (mask === 1) return;
        if (mask === 2 || mask === 3) color = mask === 2 ? pack(0, 0, 0) : pack(255, 255, 255);
        this.pix32[this.ly * 160 + x] = color;
    }

    // OAM scan: first 10 objects on this line in OAM order, plus priority order.
    scanSprites() {
        const oam = this.mmu.oam;
        const y = this.ly;
        const h16 = (this.lcdc & 0x04) !== 0;
        const height = h16 ? 16 : 8;
        const spO = this.spO, spX = this.spX, spRow = this.spRow, order = this.spOrder;
        let count = 0;
        for (let i = 0; i < 40 && count < 10; i++) {
            const o = i << 2;
            const sy = oam[o] - 16;
            if (y < sy || y >= sy + height) continue;
            spO[count] = o;
            spX[count] = oam[o + 1] - 8;
            spRow[count] = y - sy;
            order[count] = count;
            count++;
        }
        this.spCount = count;
        this.spH16 = h16;
        if (count === 0) return;
        this.sprDone.fill(0);

        // Priority order, winner first. Entries are already in OAM index order.
        // CGB (OPRI bit0 = 0): OAM index. DMG / OPRI=1: smaller X, then OAM index.
        if (!this.mmu.cgbMode || (this.mmu.opri & 1)) {
            for (let i = 1; i < count; i++) {
                const v = order[i];
                const vx = spX[v];
                let j = i - 1;
                while (j >= 0 && spX[order[j]] > vx) { order[j + 1] = order[j]; j--; }
                order[j + 1] = v;
            }
        }
    }

    // Pan Docs "Mode 3 length" approximation (registers as at the start of mode 3).
    computeMode3Len() {
        let len = MODE3_MIN + this.lineScx7;
        const lcdc = this.lcdc;
        const wx = this.wx;
        let winStart = 999;
        if ((lcdc & 0x20) && this.windowEnableLatch && wx <= 166) {
            len += 6;
            if (wx === 0 && this.lineScx7) len++; // see runLine
            winStart = wx - 7; // < 0 for WX < 7: objects left of the screen see window tiles too
        }
        const count = this.spCount;
        if (count && ((lcdc & 0x02) || this.mmu.cgbHardware)) { // CGB: fetched with OBJ_EN clear too (runLine)
            // objects in X order (insertion sort of <= 10 entries)
            const spX = this.spX, ord = this.penOrder, seen = this.penSeen;
            for (let i = 0; i < count; i++) {
                let j = i - 1;
                while (j >= 0 && spX[ord[j]] > spX[i]) { ord[j + 1] = ord[j]; j--; }
                ord[j + 1] = i;
            }
            let nSeen = 0, drawn = false;
            const scx = this.scx;
            for (let k = 0; k < count; k++) {
                const x = spX[ord[k]];       // screen X of the leftmost pixel (-8..247)
                if (x >= 160) continue;      // OAM X >= 168: not drawn, no penalty
                let key, rem;
                if (x === -8) {
                    // OAM X = 0: 11 dots regardless of SCX for the first such object; further
                    // objects at X = 0 share its fetch like objects on the same tile (6 dots).
                    key = 0x200;
                    rem = 7;
                } else if (x >= winStart) {
                    const c = x - wx + 7;    // window coordinate
                    key = 0x100 | ((c >> 3) & 0xFF);
                    rem = 7 - (c & 7);
                } else {
                    const c = x + scx;       // background coordinate (may be < 0 near x=0)
                    key = (c >> 3) & 0xFF;
                    rem = 7 - (c & 7);
                }
                let dup = false;
                for (let s = 0; s < nSeen; s++) if (seen[s] === key) { dup = true; break; }
                if (!dup) {
                    seen[nSeen++] = key;
                    if (rem > 2) len += rem - 2;
                    // OAM X = 0: its fetch leaves the tile then in the FIFO (BG X SCX - 8 .. SCX - 1)
                    // fetched (see runLine); objects at X 1-7 still on it pay 6 dots
                    if (x === -8) seen[nSeen++] = -8 >= winStart ? 0x100 | (((-1 - wx) >> 3) & 0xFF) : ((scx - 8) >> 3) & 0xFF;
                }
                len += 6;
                drawn = true;
            }
        }
        len += 1 - this.m0Lag(); // double speed: STAT mode 0 a dot after the last pixel
        return len > MODE3_MAX ? MODE3_MAX : len;
    }

    // ---- SGB hooks ------------------------------------------------------

    setSgbMask(mode) {
        this.sgbMask = mode & 3;
        this.sgbFreezeFrames = 0;
    }

    // PAL_TRN: capture 4KB of tile data currently in VRAM as system palette memory.
    sgbPaletteTransfer() {
        const vram = this.mmu.vram;
        const base = (this.lcdc & 0x10) ? 0x0000 : 0x0800;
        for (let i = 0; i < 2048; i++) {
            this.sgbPalettes[i] = vram[base + i * 2] | (vram[base + i * 2 + 1] << 8);
        }
        this.sgbPalettesLoaded = true;
    }

    // Set SGB palette idx (0..3) to four BGR555 colours. Only palette 0 is used for display
    // (no attribute files), applied to the whole DMG screen.
    setSgbPalette(idx, colors) {
        if (!colors || idx < 0 || idx > 3) return;
        for (let i = 0; i < 4; i++) this.sgbPal[idx * 4 + i] = colors[i] & 0x7FFF;
        this.sgbColorEnabled = true;
        this.rebuildDmgPalettes();
    }

    // PAL_SET: pick four palettes out of the system palette memory
    sgbPaletteSet(ids) {
        if (!this.sgbPalettesLoaded) return;
        for (let p = 0; p < 4; p++) {
            const base = (ids[p] & 0x1FF) * 4;
            this.setSgbPalette(p, [this.sgbPalettes[base], this.sgbPalettes[base + 1],
                this.sgbPalettes[base + 2], this.sgbPalettes[base + 3]]);
        }
    }

    // ---- Rendering ------------------------------------------------------

    // Draw pixels [x0, x1) of the current line with the current register values.
    renderRange(x0, x1) {
        // Window state must advance even when the SGB mask hides the picture.
        const winStart = this.windowStartIn(x0, x1);
        const mask = this.sgbOut ? 0 : this.sgbMask; // SGB output: masked when the frame is coloured
        if (mask === 1) return; // Freeze: keep previous frame
        if (mask === 2 || mask === 3) {
            const base = this.ly * 160;
            this.pix32.fill(mask === 2 ? pack(0, 0, 0) : pack(255, 255, 255), base + x0, base + x1);
            return;
        }
        this.renderBackground(x0, x1, winStart);
        this.renderSprites(x0, x1);
    }

    // First pixel in [x0, x1) that shows the window (x1 if none). The window starts when the
    // beam reaches WX-7 while it is enabled; once started on a line it may be switched off
    // and on again (LCDC bit 5) and resumes at the same window coordinates.
    windowStartIn(x0, x1) {
        const wx = this.wx;
        if (!(this.lcdc & 0x20) || wx > 166 || !this.windowEnableLatch) return x1;
        const start = wx < 7 ? 0 : wx - 7;
        if (start >= x1) return x1;
        if (start < x0) {
            if (!this.winTriggered) return x1; // enabled after WX was passed: not this line
            return x0;
        }
        this.winTriggered = true;
        return start;
    }

    renderBackground(x0 = 0, x1 = 160, winStart = this.windowStartIn(x0, x1)) {
        const mmu = this.mmu;
        const vram = mmu.vram;
        const cgb = !!mmu.cgbMode;
        const lcdc = this.lcdc;
        const y = this.ly;
        const out = this.pix32;
        const lineBase = y * 160;
        const bgIdx = this.bgIdx;
        const bgPrio = this.bgPrio;
        const wx = this.wx;
        const winY = this.windowLine;

        // DMG with BG/window disabled: blank of shade 0
        if (!cgb && !(lcdc & 0x01)) {
            out.fill(this.colors32[0], lineBase + x0, lineBase + x1);
            bgIdx.fill(0, x0, x1);
            bgPrio.fill(0, x0, x1);
            return;
        }

        const pal32 = cgb ? this.cgbBg32 : this.dmgBg32;
        const signed = !(lcdc & 0x10);

        // Segment 1: background [x0, winStart); Segment 2: window [winStart, x1)
        for (let seg = 0; seg < 2; seg++) {
            let x, xe, coordX0, mapBase, rowOff, fineY;
            if (seg === 0) {
                x = x0; xe = winStart;
                coordX0 = this.scx;
                mapBase = (lcdc & 0x08) ? 0x1C00 : 0x1800;
                const yy = y + this.scy;
                rowOff = ((yy >> 3) & 0x1F) << 5;
                fineY = yy & 7;
            } else {
                x = winStart; xe = x1;
                coordX0 = 7 - wx;
                mapBase = (lcdc & 0x40) ? 0x1C00 : 0x1800;
                rowOff = ((winY >> 3) & 0x1F) << 5;
                fineY = winY & 7;
            }

            while (x < xe) {
                const cx = coordX0 + x;
                const fx = cx & 7;
                let n = 8 - fx;
                if (n > xe - x) n = xe - x;
                const mapOff = mapBase + rowOff + ((cx >> 3) & 0x1F);
                let tileId = vram[mapOff];
                let ty = fineY, bankOff = 0, palBase = 0, xFlip = false, prio = 0;
                if (cgb) {
                    const attr = vram[mapOff + 0x2000];
                    palBase = (attr & 7) << 2;
                    bankOff = (attr & 0x08) ? 0x2000 : 0;
                    xFlip = (attr & 0x20) !== 0;
                    if (attr & 0x40) ty = 7 - ty;
                    prio = (attr & 0x80) ? 1 : 0;
                }
                if (signed && tileId > 127) tileId -= 256;
                const tOff = (signed ? 0x1000 : 0) + tileId * 16 + ty * 2 + bankOff;
                const b1 = vram[tOff];
                const b2 = vram[tOff + 1];
                for (let i = 0; i < n; i++) {
                    const bit = xFlip ? (fx + i) : (7 - fx - i);
                    const col = ((b1 >> bit) & 1) | (((b2 >> bit) & 1) << 1);
                    bgIdx[x] = col;
                    bgPrio[x] = prio;
                    out[lineBase + x] = pal32[palBase + col];
                    x++;
                }
            }
        }
    }

    // Objects selected by scanSprites(), clipped to pixels [x0, x1). Tile number, attributes
    // and tile data are read now (current OAM/VRAM/palettes); LCDC bit 1 is checked per range.
    renderSprites(x0 = 0, x1 = 160) {
        const lcdc = this.lcdc;
        const count = this.spCount;
        if (!(lcdc & 0x02) || count === 0) return;

        const mmu = this.mmu;
        const oam = mmu.oam;
        const vram = mmu.vram;
        const cgb = !!mmu.cgbMode;
        const h16 = this.spH16;
        const height = h16 ? 16 : 8;
        const spO = this.spO, spX = this.spX, spRow = this.spRow, order = this.spOrder;

        // Resolve per pixel: first sprite in priority order with an opaque pixel wins,
        // then BG priority is applied to that winner only. sprDone is cleared per line.
        const out = this.pix32;
        const lineBase = this.ly * 160;
        const bgIdx = this.bgIdx, bgPrio = this.bgPrio, done = this.sprDone;
        const masterPrio = cgb && !(lcdc & 0x01); // CGB: BG loses all priority
        const obj32 = cgb ? this.cgbObj32 : this.dmgObj32;

        for (let k = 0; k < count; k++) {
            const s = order[k];
            const sx0 = spX[s];
            if (sx0 >= x1 || sx0 + 8 <= x0) continue;
            const o = spO[s];
            const attr = oam[o + 3];
            let py = spRow[s];
            if (attr & 0x40) py = height - 1 - py;
            let t = oam[o + 2];
            if (h16) t &= 0xFE;
            if (py >= 8) { py -= 8; t += 1; }
            const addr = ((cgb && (attr & 0x08)) ? 0x2000 : 0) + t * 16 + py * 2;
            const b1 = vram[addr], b2 = vram[addr + 1];
            const xFlip = (attr & 0x20) !== 0;
            const behind = (attr & 0x80) !== 0;
            const palBase = cgb ? ((attr & 7) << 2) : ((attr & 0x10) ? 4 : 0);
            const pe = x1 - sx0 < 8 ? x1 - sx0 : 8;
            for (let px = x0 > sx0 ? x0 - sx0 : 0; px < pe; px++) {
                const sx = sx0 + px;
                if (done[sx]) continue;
                const bit = xFlip ? px : (7 - px);
                const col = ((b1 >> bit) & 1) | (((b2 >> bit) & 1) << 1);
                if (col === 0) continue;
                done[sx] = 1;
                if (!masterPrio && bgIdx[sx] !== 0 && (bgPrio[sx] || behind)) continue;
                out[lineBase + sx] = obj32[palBase + col];
            }
        }
    }

    renderFrame() {
        if (!this.ctx) return;
        // SGB / colour: with an SGB border the SGB draws the 256x224 picture itself
        if (this.sgbOut && this.sgbOut.borderShown) this.sgbOut.present(this.ctx);
        else this.ctx.putImageData(this.frameBuffer, 0, 0);
    }

    // ---- Save states ----------------------------------------------------

    save() {
        return {
            lcdc: this.lcdc,
            stat: this.stat,
            scy: this.scy,
            scx: this.scx,
            ly: this.ly,
            lyc: this.lyc,
            bgp: this.bgp,
            obp0: this.obp0,
            obp1: this.obp1,
            wy: this.wy,
            wx: this.wx,
            cgbBgPal: Array.from(this.cgbBgPal),
            cgbObjPal: Array.from(this.cgbObjPal),
            bgpi: this.bgpi,
            obpi: this.obpi,
            mode: this.mode,
            cycles: this.cycles,
            frameComplete: this.frameComplete,
            statLine: this.statLine,
            tl: 2, tl2: 3, // timeline version (see the line timeline; absent: the earlier one); tl2 3: line 153 steps
            m2a: this.m2a, m0a: this.m0a, m2v144: this.m2v144, line143: this.line143, hold144: this.hold144, k144: this.k144, cmpBlock: this.cmpBlock, winEnM2: this.winEnM2, inV: this.inV, vline: this.vline, vstep: this.vstep,
            hbAdj: this.hbAdj, hdmaAt: this.hdmaAt, lycLine: this.lycLine, wyAt: this.wyAt,
            irqAge: Math.min(1000, this.irqAge()),
            windowLine: this.windowLine,
            windowEnableLatch: this.windowEnableLatch,
            sgbMask: this.sgbMask,
            sgbFreezeFrames: this.sgbFreezeFrames,
            sgbColorEnabled: this.sgbColorEnabled,
            sgbPal: Array.from(this.sgbPal),
            sgbPalettesLoaded: this.sgbPalettesLoaded,
            sgbPalettes: this.sgbPalettesLoaded ? Array.from(this.sgbPalettes) : null,
            // incremental line state (absent in older states). Accurate mode in mode 3: the
            // length the line will have if nothing changes, so a 'fast' PPU can resume it.
            mode3Len: (this.accuracy !== 'fast' && this.mode === 3 && (this.lcdc & 0x80) && this.lm.slow)
                ? this.predictMode3Len() : this.mode3Len,
            accuracy: this.accuracy,
            scanIdx: this.scanIdx,
            // OAM scan entries read so far and this line's OBJ size writes (objSizeEdge)
            eCnt: Array.from(this.eCnt), eY: Array.from(this.eY), eX: Array.from(this.eX), eBig: Array.from(this.eBig),
            szHist: this.szHist.slice(), szHist0: this.szHist0,
            busY: this.busY, busX: this.busX,
            lineScx7: this.lineScx7,
            selGlitch: this.selGlitch,
            hdmaDue: this.hdmaDue,
            lm: this.lm.slow ? this.saveLineModel() : null,
            linePending: this.linePending,
            winTriggered: this.winTriggered,
            wx166: this.wx166, w166S: this.w166S, w166Pend: this.w166Pend, l0m1: this.l0m1, m2Hold: this.m2Hold, statKeep: this.statKeep, statHold: this.statHold, statLate: this.statLate,
            lycIrqAt: this.lycIrqAt >= 0 ? this.lycIrqAt - this.clk : -1, // dots from now
            vClr: this.vClr,
            wyLs: this.wyLs,
            dsLast: this.dsLast,
            skipFrame: this.skipFrame,
            lyCmp: this.lyCmp,
            lcdOnLine: this.lcdOnLine,
            m3First: this.m3First,
            cgbRevision: this.cgbRevision,
            halfT: this.halfT,
            stallLock: this.stallLock,
            lineBlack: this.lineBlack,
            spH16: this.spH16,
            spO: Array.from(this.spO.subarray(0, this.spCount)),
            spX: Array.from(this.spX.subarray(0, this.spCount)),
            spRow: Array.from(this.spRow.subarray(0, this.spCount)),
            spOrder: Array.from(this.spOrder.subarray(0, this.spCount)),
            // pixels of a partly drawn line (not otherwise part of the state)
            linePixels: (this.lm.slow && this.lm.lx > 0 && this.ly < 144)
                ? Array.from(this.pix32.subarray(this.ly * 160, this.ly * 160 + Math.min(160, this.lm.lx))) : null
        };
    }

    saveLineModel() {
        const out = {};
        for (const [k, v] of Object.entries(this.lm)) out[k] = ArrayBuffer.isView(v) ? Array.from(v) : v;
        return out;
    }

    loadLineModel(data) {
        const m = this.lm;
        m.slow = false;
        m.oCol.fill(0);
        if (!data || typeof data !== 'object' || !this.inPx()) return;
        for (const [k, v] of Object.entries(m)) {
            if (!(k in data)) continue;
            if (ArrayBuffer.isView(v)) { if (Array.isArray(data[k])) v.set(data[k].slice(0, v.length)); }
            else if (typeof data[k] === typeof v) m[k] = data[k];
        }
    }

    load(data) {
        if (!data) return;
        this.lcdc = data.lcdc ?? 0;
        this.stat = data.stat ?? 0;
        this.scy = data.scy ?? 0;
        this.scx = data.scx ?? 0;
        this.ly = data.ly ?? 0;
        this.lyc = data.lyc ?? 0;
        this.bgp = data.bgp ?? 0;
        this.obp0 = data.obp0 ?? 0;
        this.obp1 = data.obp1 ?? 0;
        this.wy = data.wy ?? 0;
        this.wx = data.wx ?? 0;
        if (data.cgbBgPal) this.cgbBgPal.set(data.cgbBgPal.slice(0, 64));
        if (data.cgbObjPal) this.cgbObjPal.set(data.cgbObjPal.slice(0, 64));
        this.bgpi = data.bgpi ?? 0;
        this.obpi = data.obpi ?? 0;
        this.mode = data.mode ?? 2;
        this.cycles = data.cycles ?? 0;
        this.frameComplete = !!data.frameComplete;
        this.windowLine = data.windowLine || 0;
        this.windowEnableLatch = !!data.windowEnableLatch;
        this.sgbMask = data.sgbMask || 0;
        this.sgbFreezeFrames = data.sgbFreezeFrames || 0;
        this.sgbColorEnabled = !!data.sgbColorEnabled;
        this.sgbPal.fill(0);
        if (data.sgbPal) this.sgbPal.set(data.sgbPal.slice(0, 16));
        this.sgbPalettes.fill(0);
        this.sgbPalettesLoaded = !!(data.sgbPalettesLoaded && data.sgbPalettes);
        if (this.sgbPalettesLoaded) this.sgbPalettes.set(data.sgbPalettes.slice(0, 2048));

        this.rebuildAllPalettes();

        this.skipFrame = !!data.skipFrame;
        this.initTimeline();
        this.lycLine = (this.stat & 0x04) !== 0;
        if (data.tl === 2) {
            this.m2a = !!data.m2a && this.mode === 2;
            this.m0a = !!data.m0a && this.mode === 0;
            this.m2v144 = data.m2v144 !== false;
            this.line143 = !!data.line143;
            this.hold144 = !!data.hold144;
            this.cmpBlock = !!data.cmpBlock;
            this.k144 = typeof data.k144 === 'number' ? data.k144 : -1;
            this.winEnM2 = !!data.winEnM2 && this.mode === 2;
        this.wyLs = !!data.wyLs && this.mode === 2;
            this.inV = !!data.inV && (this.mode === 1 || this.mode === 0);
            this.vline = this.inV ? Math.min(153, Math.max(144, data.vline | 0)) : 0;
            this.vstep = Math.min(5, Math.max(0, data.vstep | 0));
            if (this.inV && this.vline === 153 && !(data.tl2 >= 3) && this.vstep >= 2 && !(this.vstep === 2 && this.ly === 153)) this.vstep++;
            this.hbAdj = data.hbAdj === LCD_ON_HB_ADJ ? LCD_ON_HB_ADJ : 0;
            this.hdmaAt = Math.min(8, Math.max(0, data.hdmaAt | 0));
            this.irqT = this.clk - Math.min(1000, Math.max(0, data.irqAge === undefined ? 1000 : data.irqAge | 0));
            this.wyAt = typeof data.wyAt === 'number' ? Math.min(456, Math.max(-1, data.wyAt | 0)) : -1;
            this.lycLine = !!data.lycLine;
        } else if (this.mode === 1) {
            // Older states counted VBlank lines from L (and wrapped LY in line 153 at once):
            // continue from the same point of the line in this timeline (V = L - 3).
            this.inV = true;
            this.vline = data.lyWrapped ? 153 : Math.min(153, Math.max(144, this.ly));
            this.cycles += VB_EARLY;
            this.vstep = this.vline === 144 ? 3 : 0;
        }
        this.lyCmp = Number.isInteger(data.lyCmp) && data.lyCmp >= -2 && data.lyCmp <= 153 ? data.lyCmp : -2;
        this.lcdOnLine = !!data.lcdOnLine;
        this.m3First = !!data.m3First && this.mode === 3; // absent in older states
        this.cgbRevision = data.cgbRevision === 'C' ? 'C' : 'D'; // absent in older states
        this.halfT = data.halfT === 1 ? 1 : 0; // absent in older states
        this.dsLast = typeof data.dsLast === 'boolean' ? data.dsLast : undefined; // speed seen at the last tick (see speedChanged)
        this.stallLock = data.stallLock === 1 || data.stallLock === 2 ? data.stallLock : 0;
        this.lineBlack = !!data.lineBlack;
        // absent in older states: their lines were completed when mode 3 ended
        this.linePending = !!data.linePending && this.mode === 0 && (this.lcdc & 0x80) !== 0;
        this.selGlitch = 0;
        this.hdmaDue = !!data.hdmaDue && this.mode === 0;
        this.wx166 = !!data.wx166; // absent in older states
        this.w166S = typeof data.w166S === 'number' ? data.w166S & 3 : (this.wx166 ? 1 : 0); // older states: the pending start only
        this.w166Pend = !!data.w166Pend && this.mode === 3 && !this.mmu.cgbHardware;
        this.m2Hold = !!data.m2Hold;
        this.l0m1 = typeof data.l0m1 === 'boolean' ? data.l0m1 : (this.stat & 0x10) !== 0;
        this.statKeep = (data.statKeep | 0) & 0x08;
        this.statLate = data.statLate ? 1 : 0;
        this.statHold = !!data.statHold;
        const li = data.lycIrqAt | 0; // absent in older states
        this.lycIrqAt = li > 0 && li <= LYC_W_IRQ_LAG ? this.clk + li : -1;
        this.vClr = this.inV && typeof data.vClr === 'number' && data.vClr >= 0 && data.vClr <= VB_CMP_CLR ? data.vClr : -1; // absent in older states
        if (typeof data.mode3Len === 'number') {
            this.mode3Len = data.mode3Len;
            this.lineScx7 = data.lineScx7 || 0;
            this.selGlitch = (data.selGlitch || 0) & 0xFF;
            this.winTriggered = !!data.winTriggered;
            this.spH16 = !!data.spH16;
            const n = Math.min(10, (data.spO && data.spO.length) || 0);
            this.spCount = n;
            if (n) {
                this.spO.set(data.spO.slice(0, n));
                this.spX.set(data.spX.slice(0, n));
                this.spRow.set(data.spRow.slice(0, n));
                this.spOrder.set(data.spOrder.slice(0, n));
            }
            this.sprDone.fill(0);
            // Line model of a line with mid-mode-3 writes (states without it - including
            // older ones split by the previous renderer - redraw the line when mode 3 ends).
            this.loadLineModel(data.lm);
            const drawn = this.lm.slow ? Math.min(160, Math.max(0, this.lm.lx)) : 0;
            if (drawn > 0 && Array.isArray(data.linePixels) && this.ly < 144) {
                this.pix32.set(data.linePixels.slice(0, drawn), this.ly * 160);
            }
        } else {
            // Old state: it was timed with the fixed 172/204 split; finish this line that way.
            this.mode3Len = MODE3_MIN;
            this.lm.slow = false;
            this.lineScx7 = this.scx & 7;
            this.winTriggered = false;
            this.spCount = 0;
            if (this.mode === 3 && this.ly < 144) this.scanSprites();
        }
        // Accurate mode's OAM scan position (absent in older and in fast-mode states: a scan
        // in progress starts over; spO.. then hold the previous line's objects).
        this.busY = (data.busY | 0) & 0xFF; this.busX = (data.busX | 0) & 0xFF; // absent in older states: 0 (nothing on the bus)
        // absent in older states: no size write seen, entries as read with the current height
        const arr = (a, dst) => { dst.fill(0); if (Array.isArray(a)) dst.set(a.slice(0, 40)); };
        arr(data.eCnt, this.eCnt); arr(data.eY, this.eY); arr(data.eX, this.eX); arr(data.eBig, this.eBig);
        if (!Array.isArray(data.eCnt)) this.eCnt.fill(-1);
        this.szHist = Array.isArray(data.szHist) ? data.szHist.slice(0, 80).map(Number) : [];
        this.szHist0 = typeof data.szHist0 === 'number' ? (data.szHist0 ? 1 : 0) : ((this.lcdc & 0x04) ? 1 : 0);
        if (typeof data.scanIdx === 'number' && (data.accuracy !== 'fast' || this.accuracy === 'fast' || this.mode !== 2)) {
            this.scanIdx = Math.max(0, Math.min(40, data.scanIdx | 0));
        } else if (this.mode === 2) {
            this.scanIdx = 0;
            this.spCount = 0;
        } else {
            this.scanIdx = 40;
        }
        // Accurate mode: a line in pixel transfer without a line model (state made by the fast
        // renderer) is replayed by the model from its first dot.
        if (this.accuracy !== 'fast' && (this.lcdc & 0x80) && this.inPx() && !this.lm.slow && this.ly < 144) {
            this.beginSlow();
            this.runLine(this.mode === 3 ? this.cycles : this.mode3Len + this.cycles, false);
        }

        // Restore STAT line state without raising a spurious interrupt
        if (typeof data.statLine === 'boolean') this.statLine = data.statLine;
        else this.updateStatLine(false);
    }
}

return { DEFAULT_DMG_COLORS, COLOR_CORRECTION_MODES, colorLut, VARIABLE_MODE3, NO_PRE, PPU };
})();

// ---- js/cpu.js ----
__modules["cpu"] = (function () {
// Sharp SM83 (Game Boy / Game Boy Color) CPU core.
//
// Timing is reported in T-cycles (4 per M-cycle) at the CPU clock.
// Flags live in `f` as Z N H C 0 0 0 0 and are computed with plain bit
// arithmetic; opcode decode is a single dense switch so V8 can build a
// jump table.
//
// T-cycle timing. The master clock counts T-cycles (`ticks`, CPU clock: 4.19 MHz,
// 8.39 MHz in CGB double speed; the PPU, APU and HDMA run on the system clock,
// which is half the CPU clock in double speed - see advance()). Every opcode
// performs its bus accesses and internal delays in the documented M-cycle order;
// an M-cycle is MCYCLE = 4 T-cycles, T1..T4. The externally observable events of
// an M-cycle sit on fixed T-cycles inside it:
//   T_READ   the CPU latches read data            (end of T4)
//   T_WRITE  the write strobe commits the data     (end of T4)
//   T_IRQ    IF & IE are sampled for dispatch      (end of T4 of the opcode-fetch M-cycle)
// (GBCTR "SM83 CPU core / timing": the data bus is sampled, and a write completes,
// on the clock edge that ends the M-cycle; SameBoy cycle_read/cycle_write flush the
// elapsed T-cycles before the access in the same way.) "At Tn" means: the peripherals
// have been clocked through Tn, so an event a peripheral schedules for that very
// T-cycle (a TIMA reload, a falling DIV edge, an IF bit) is visible to the access.
// `pend` holds the T-cycles of the current instruction the rest of the machine has
// not seen yet; before an access that can observe or change peripheral state (VRAM
// 8000-9FFF, OAM/unusable FE00-FEFF, I/O FF00-FF7F, IE FFFF - and every address while
// an OAM DMA is in flight, for its bus conflicts) the peripherals are advanced by
// exactly `pend` (sync()). ROM, cartridge RAM, WRAM and HRAM accesses only
// accumulate. step() flushes the remainder, so after it returns every component is
// at the same T-cycle.
//
// The system-side clocks driven from here are T-exact for any count (timer: the
// 16-bit system counter with falling-edge detection, serial clock and APU frame
// sequencer derived from its bits; APU channel timers; OAM DMA at the CPU M-cycle
// rate; HDMA cycle stealing in system T-cycles), so the phase constants above are
// the only place the position of an access inside its M-cycle is decided.
//
// Split sync (below the M-cycle). The PPU is clocked in CPU T-cycles (PPU.tick keeps the
// half dot of CGB double speed itself) and can be brought to a T-cycle other than the
// M-cycle edge: a write to a PPU register reaches the PPU at that register's phase
// (PPU.writePhase: -2..+1 T-cycles around T_WRITE, from SameBoy's cycle_write conflict
// maps; STAT and LCDC writes that SameBoy does in two steps first put an intermediate value at
// PPU.prePhase) and a write to IF one T-cycle after the edge (IF_WRITE_PHASE). Timer, serial, APU
// and OAM DMA stay on the edge; the PPU's offset from them (ppuLag) is closed by the next
// advance - at the latest at the end of the instruction - so IF & IE are always sampled at
// T_IRQ with every component at the same T-cycle, and a PPU request raised at or before
// that T-cycle wins the race. Reads see every register at T_READ (as in SameBoy, whose
// cycle_read has no per-register phase). While an OAM DMA runs, advance() interleaves
// DMA bytes and PPU dots M-cycle by M-cycle (stepDmaPpu).
//
// Stepping contract:
//  - With a bus attached (attachBus({ ppu, apu, io })) the CPU advances the
//    PPU, APU, timers/serial and OAM DMA itself (advance() is the single place
//    that knows the order and the CGB double-speed clock ratio). step() and
//    idle() still return the T-cycles they took, but the caller must NOT step
//    the peripherals again.
//  - Without a bus (unit tests with a mock MMU) nothing is advanced: the
//    caller steps the peripherals by the returned cycles, as before, and all
//    accesses of an instruction are seen at its start.

const { NO_PRE } = __modules["ppu"];

const FZ = 0x80; // Zero
const FN = 0x40; // Subtract
const FH = 0x20; // Half carry
const FC = 0x10; // Carry

// Bits of CPU.special: rare states that force step() onto its slow path.
const S_HALTED = 1;    // in HALT, waiting for an interrupt
const S_EI = 2;        // EI executed: IME turns on after the next instruction
const S_HALT_BUG = 4;  // next opcode fetch does not increment PC
const S_LOCKED = 8;    // executed an illegal opcode: the CPU hangs until reset()
const S_PREFETCH = 16; // the next opcode was fetched before a VRAM DMA (see prefetch)

// T-cycle positions inside an M-cycle (see the header comment).
const MCYCLE = 4;
const T_READ = 4;
const T_WRITE = 4;
const T_IRQ = 4;

// Interrupts are sampled at T_IRQ of the opcode-fetch M-cycle of the next
// instruction (the fetched opcode is then discarded and the dispatch goes on
// for 4 more M-cycles). To sample them with the peripherals up to date, step()
// leaves the peripherals advanced through T_IRQ of that fetch M-cycle: between
// steps they are LOOKAHEAD T-cycles ahead of the instruction boundary and `pend`
// starts at -LOOKAHEAD. The opcode fetch itself (at T_READ >= T_IRQ) then needs
// no further sync when both sit on T4.
const LOOKAHEAD = T_IRQ;
// PPU phase of a CPU write to IF (FF0F), see wr()
const IF_WRITE_PHASE = 1;
// T-cycles from the dispatch's IE & IF sample to the IF clear (see dispatch)
const ACK_DELAY = 2;
const APU_BATCH = 128; // see advance()
// DMG HALT wake (haltExtra): a PPU request raised up to this many T-cycles before the sample
const HALT_LATE_T = 1;

// CGB speed switch: after STOP the CPU waits in HALT mode for 0x20000 CPU T-cycles, counted
// from the start of STOP's operand M-cycle (Gambatte Memory::stop, SameBoy stop(); see
// CPU.speedSwitch). An interrupt request ends the wait like any HALT, which then costs one more
// M-cycle on CGB (Gambatte Memory::event intevent_interrupts: cc += 4 * isCgb()).
const SPEED_SWITCH_T = 0x20000 + 4;
const SPEED_WAKE_T = 0;

// Kinds of OAM access for PPU.oamBug() (DMG OAM corruption bug)
const OAMBUG_WRITE = 0;
const OAMBUG_READ = 1;
const OAMBUG_READ_INC = 2;

class CPU {
    constructor(mmu) {
        this.mmu = mmu;

        // Registers
        this.a = 0;
        this.f = 0; // Flags: Z N H C 0 0 0 0
        this.b = 0; this.c = 0;
        this.d = 0; this.e = 0;
        this.h = 0; this.l = 0;
        this.sp = 0;
        this.pc = 0;

        // Timing: total T-cycles executed (see `clock`)
        this.ticks = 0;
        this.pend = -LOOKAHEAD; // T-cycles of the current instruction not yet given to the peripherals
        this.flushed = 0;  // T-cycles of the current instruction already given to them

        // Attached machine (see attachBus); null = caller steps the peripherals
        this.bus = null;
        this.ppu = null;
        this.apu = null;
        this.io = null;
        this.apuPend = 0;  // system cycles not yet given to the APU (see advance())
        this.ppuLag = 0;   // CPU T-cycles the PPU stands behind the others (< 0: ahead; see syncPpu())

        // State
        this.ime = false;  // Interrupt Master Enable
        this.special = 0;  // S_* bits; exposed as halted / eiPending / haltBug
        this.justHalted = 0;     // HALT's decision M-cycle (2) / first halted M-cycle (1), else 0 (see haltExtra)
        this.hdmaLatch = false;  // HALT has not latched the HBlank DMA line yet (see latchHdma)
        this.prefetchOp = 0;     // the opcode fetched before a VRAM DMA (S_PREFETCH, see prefetch)
        // OAM DMA is paused while the CPU is halted (Gambatte updateOamDma copies nothing while
        // halted): it runs through the M-cycle after HALT's opcode fetch (Memory::halt:
        // updateOamDma(cc + 4)) and stands still through the wake M-cycle (intevent_interrupts:
        // cc += 4 while still halted). Gambatte oamdma_late_halt_stat_1, oamdmasrc80_halt_*irq_read8000.
        this.dmaFrozen = false;

        // Hardware: CGB hardware is a Game Boy Advance (AGB) in its Game Boy mode - the AGB model's switch.
        // Here: the boot ROM's register hand-over (see reset()); IO: DIV one M-cycle on; PPU: the boot phase;
        // APU (model MODEL_AGB): mixer, wave RAM, NRx4; MMU: no infrared port. CGB-E otherwise (SameBoy).
        // A hardware property like ppu.cgbRevision: kept across reset(), saved in states.
        this.gbaMode = false;
    }

    // Let the CPU drive the rest of the machine (see the header comment).
    attachBus(bus) {
        this.flushApu();
        this.bus = bus || null;
        this.ppu = bus ? bus.ppu : null;
        this.apu = bus ? bus.apu : null;
        this.io = bus ? bus.io : null;
    }

    // One integer test on the hot path is measurably faster than three boolean fields.
    get halted() { return (this.special & S_HALTED) !== 0; }
    set halted(v) { this.special = v ? (this.special | S_HALTED) : (this.special & ~S_HALTED); }
    get eiPending() { return (this.special & S_EI) !== 0; }
    set eiPending(v) { this.special = v ? (this.special | S_EI) : (this.special & ~S_EI); }
    get haltBug() { return (this.special & S_HALT_BUG) !== 0; }
    set haltBug(v) { this.special = v ? (this.special | S_HALT_BUG) : (this.special & ~S_HALT_BUG); }
    get locked() { return (this.special & S_LOCKED) !== 0; }
    set locked(v) { this.special = v ? (this.special | S_LOCKED) : (this.special & ~S_LOCKED); }

    // isCGB: CGB hardware. cgbFeatures: the cartridge unlocked CGB mode; otherwise the CGB boot
    // ROM leaves the console in DMG compatibility mode (different DE/HL).
    // gbaMode (CGB hardware only): the AGB boot ROM ends with an extra INC B (Pan Docs "Power Up
    // Sequence", CPU registers): B is one more than on the CGB and the flags are those of that
    // INC: CGB mode A=11 F=00 B=01; DMG mode B=01 (B=00 + 1; the CGB's licensee title checksum
    // case is not modelled, as for the CGB) with Z=0 H=0 N=0 C=0, so F=00.
    //
    // Cold start (mmu.bootRomActive, a user-supplied boot ROM: see MMU.startBoot): the machine is
    // in true power-on state, PC=0 with every register 0, and the hardware model is the boot
    // ROM's (mmu.bootRomKind), whatever the arguments say. A CGB boot ROM starts in CGB mode for
    // a CGB cartridge and in DMG compatibility for a DMG-only one (what its KEY0 write selects;
    // see IO.bootLocked for the latch when FF50 is written).
    reset(isCGB = false, cgbFeatures = isCGB) {
        const mmu = this.mmu;
        // HALT state of the machine before the reset (another game, or the same one): a DMA left frozen would never
        // run again in a game that does not use HALT (Tetris: no sprites).
        this.justHalted = 0;
        this.hdmaLatch = false;
        this.prefetchOp = 0;
        this.dmaFrozen = false;
        // Single speed before the PPU and APU resets run (IO.reset comes last): they read it.
        if (this.io !== null) this.io.doubleSpeed = false;
        // First reset after the memory was powered on (MMU.powerOnState): CGB work RAM comes up with
        // noise, DMG work RAM with its bit-8 pattern (MMU.dmgWram).
        if (mmu.wramPristine) { mmu.wramPristine = false; if (isCGB || mmu.cgbHardware) mmu.randomizeWram(); else mmu.dmgWram(); }
        const headerCgb = () => {
            const r = mmu.rom, c = r && r.length > 0x143 ? r[0x143] : 0;
            return c === 0x80 || c === 0xC0;
        };
        if (mmu.bootRomActive && mmu.bootRomKind) {
            const cgb = mmu.bootRomKind === 'cgb';
            mmu.cgbHardware = cgb;
            mmu.cgbMode = cgb && headerCgb();
            mmu.bootHwForced = true;
            this.a = this.f = this.b = this.c = this.d = this.e = this.h = this.l = 0;
            this.sp = 0;
            this.pc = 0;
            this.ticks = 0;
            this.pend = -LOOKAHEAD;
            this.flushed = 0;
            this.apuPend = 0;
            this.ppuLag = 0;
            this.ime = false;
            this.special = 0;
            console.log(`CPU Reset (cold start, ${mmu.bootRomKind} boot ROM)`);
            return;
        }
        if (mmu.bootHwForced) { // the boot ROM was removed after a cold start: back to the cartridge's own model
            mmu.bootHwForced = false;
            mmu.cgbMode = headerCgb();
            mmu.cgbHardware = mmu.cgbMode;
            isCGB = mmu.cgbHardware; cgbFeatures = mmu.cgbMode;
        }
        const agb = isCGB && this.gbaMode;
        if (isCGB && !cgbFeatures) {
            this.a = 0x11;
            this.f = agb ? 0x00 : 0x80;
            this.b = agb ? 0x01 : 0x00; this.c = 0x00;
            this.d = 0x00; this.e = 0x08;
            this.h = 0x00; this.l = 0x7C;
        } else if (isCGB) {
            this.a = 0x11;
            this.f = agb ? 0x00 : 0x80;
            this.b = agb ? 0x01 : 0x00; this.c = 0x00;
            this.d = 0xFF; this.e = 0x56;
            this.h = 0x00; this.l = 0x0D;
        } else if (mmu.sgbModel) {
            // Super Game Boy (Pan Docs "Power Up Sequence"): A = $01 (SGB) / $FF (SGB2), F = 0, BC = $0014, DE = 0, HL = $C060
            this.a = mmu.sgbModel === 'sgb2' ? 0xFF : 0x01;
            this.f = 0x00;
            this.b = 0x00; this.c = 0x14;
            this.d = 0x00; this.e = 0x00;
            this.h = 0xC0; this.l = 0x60;
        } else {
            this.a = 0x01;
            this.f = 0xB0;
            this.b = 0x00; this.c = 0x13;
            this.d = 0x00; this.e = 0xD8;
            this.h = 0x01; this.l = 0x4D;
        }

        this.sp = 0xFFFE;
        this.pc = 0x100;

        this.ticks = 0;
        this.pend = -LOOKAHEAD;
        this.flushed = 0;
        this.apuPend = 0;
        this.ppuLag = 0;
        this.ime = false;
        this.special = 0;

        console.log(`CPU Reset (CGB: ${isCGB})`);
    }

    // ---- Flag helpers (public API; the core itself works on `f` directly) ----
    getZ() { return (this.f & FZ) !== 0; }
    getN() { return (this.f & FN) !== 0; }
    getH() { return (this.f & FH) !== 0; }
    getC() { return (this.f & FC) !== 0; }

    setZ(val) { if (val) this.f |= FZ; else this.f &= ~FZ; }
    setN(val) { if (val) this.f |= FN; else this.f &= ~FN; }
    setH(val) { if (val) this.f |= FH; else this.f &= ~FH; }
    setC(val) { if (val) this.f |= FC; else this.f &= ~FC; }

    // ---- Register pair helpers ----
    getAF() { return (this.a << 8) | this.f; }
    getBC() { return (this.b << 8) | this.c; }
    getDE() { return (this.d << 8) | this.e; }
    getHL() { return (this.h << 8) | this.l; }

    setAF(val) { this.a = (val >> 8) & 0xFF; this.f = val & 0xF0; }
    setBC(val) { this.b = (val >> 8) & 0xFF; this.c = val & 0xFF; }
    setDE(val) { this.d = (val >> 8) & 0xFF; this.e = val & 0xFF; }
    setHL(val) { this.h = (val >> 8) & 0xFF; this.l = val & 0xFF; }

    // `clock` is derived from a single running T-cycle counter (`ticks`) so the
    // hot path only updates one number.
    get clock() { return { m: Math.floor(this.ticks / 4), t: this.ticks }; }
    set clock(v) { this.ticks = (v && +v.t) || 0; }

    // ---- Machine stepping (the only place that knows the order) ----

    // Advance everything but the CPU by `c` CPU T-cycles (a multiple of 4).
    // PPU and APU run at the system clock (half the CPU clock in CGB double
    // speed); the timer/serial unit and OAM DMA at the CPU clock.
    // The APU raises no interrupts and only matters when its registers are
    // accessed, so it is stepped in batches of >= APU_BATCH system cycles;
    // rd()/wr() flush it before an APU register access (flushApu()).
    // OAM DMA moves one byte per CPU M-cycle (so it is twice as fast in double speed);
    // every caller passes whole M-cycles of the timer/APU/DMA side (T_READ, T_WRITE and
    // T_IRQ are all T4; only the PPU is moved off the edge, by syncPpu()).
    // The PPU is clocked in CPU T-cycles (PPU.tick: it knows the speed and keeps the half
    // dot of double speed itself) and may stand up to a few T-cycles off the other
    // peripherals inside an M-cycle (ppuLag, see syncPpu()); advance() closes that gap.
    advance(c) {
        const io = this.io;
        const mmu = this.mmu;
        if (mmu.dmaState !== 0) this.stepDmaPpu(c);
        else { this.ppu.tick(c + this.ppuLag); this.ppuLag = 0; }
        const sys = io.doubleSpeed ? (c >> 1) : c;
        const a = this.apuPend + sys;
        if (a >= APU_BATCH) { this.apuPend = 0; this.apu.step(a); } else this.apuPend = a;
        io.updateTimers(c);
    }

    // DMA due or running. A VRAM DMA due at the instruction end runs first (MMU.stepDma).
    // OAM DMA bytes and PPU dots then go in true time order: the DMA writes its byte at the
    // end of each CPU M-cycle, so the PPU is clocked through that M-cycle first and its OAM
    // reads (scan, object fetch) see OAM, and the DMA's ownership of it, as of that moment.
    // `c` is whole M-cycles of the other peripherals (the PPU may stand ppuLag off them).
    stepDmaPpu(c) {
        const mmu = this.mmu, ppu = this.ppu;
        // a VRAM DMA started here (at the end of an instruction) stalls the CPU after this advance
        let free = 0;
        if (mmu.hdmaRun) { const s0 = mmu.hdmaStall; mmu.stepDma(0); if (mmu.hdmaStall !== s0) free = c; }
        let lag = this.ppuLag;
        this.ppuLag = 0;
        while (c >= 4 && (mmu.dmaStart > 0 || mmu.dmaActive) && !this.dmaFrozen) {
            if (mmu.hdmaStall > 0 && free <= 0) this.tickHdma(4 + lag); else ppu.tick(4 + lag);
            free -= 4;
            lag = 0;
            c -= 4;
            mmu.stepOamDma(1);
        }
        if (c + lag !== 0) {
            if (mmu.hdmaStall > 0 && free < c) {
                if (free > 0) { ppu.tick(free + lag); c -= free; lag = 0; }
                this.tickHdma(c + lag);
            } else ppu.tick(c + lag);
        }
        if (mmu.dmaStart === 0 && !mmu.dmaActive && !mmu.hdmaRun && mmu.hdmaStall === 0) mmu.dmaState = 0;
    }

    // Clock the PPU by `t` T-cycles of which the first ones fall into a VRAM DMA transfer
    // (mmu.hdmaStall): it requests no HBlank DMA meanwhile (MMU.stepHDMA).
    tickHdma(t) {
        const mmu = this.mmu;
        const k = t < mmu.hdmaStall ? t : mmu.hdmaStall;
        mmu.hdmaBusy = true;
        this.ppu.tick(k);
        mmu.hdmaBusy = false;
        mmu.hdmaStall -= k;
        if (t > k) this.ppu.tick(t - k);
    }

    // `c` CPU T-cycles during which the system counter (DIV) is stopped: no timer,
    // serial clock or APU frame sequencer events; PPU, APU channels and DMA run on.
    advanceDivStopped(c) {
        const mmu = this.mmu;
        if (mmu.dmaState !== 0) this.stepDmaPpu(c);
        else { this.ppu.tick(c + this.ppuLag); this.ppuLag = 0; }
        const sys = this.io.doubleSpeed ? (c >> 1) : c;
        const apu = this.apu;
        this.flushApu();
        apu.divStopped = true;
        apu.step(sys);
        apu.divStopped = false;
    }

    // Give the APU the cycles batched by advance(). Call before reading or
    // saving APU state from outside the CPU.
    flushApu() {
        const a = this.apuPend;
        if (a !== 0 && this.apu !== null) { this.apuPend = 0; this.apu.step(a); }
    }

    // Bring the peripherals up to "now" (end of the current M-cycle).
    sync() {
        const c = this.pend;
        if ((c > 0 || this.ppuLag !== 0) && this.bus !== null) {
            this.pend = 0;
            this.flushed += c;
            this.advance(c);
        }
    }

    // Split sync: bring timer/APU/DMA up to "now" and the PPU up to now + `d` CPU T-cycles
    // (-4 < d <= 1), i.e. to a T-cycle other than the end of the current M-cycle. The PPU
    // then stands -d T-cycles off the others (ppuLag) until the next advance() closes the gap.
    // Used for PPU register writes, whose phase depends on the register (PPU.writePhase).
    syncPpu(d) {
        const c = this.pend;
        this.pend = 0;
        this.flushed += c;
        this.ppuLag += d;
        this.advance(c);
        this.ppuLag = -d;
    }

    // End of an instruction: flush the rest plus the next opcode-fetch M-cycle
    // (see LOOKAHEAD) and return the instruction's total T-cycles.
    endStep() {
        const c = this.pend + LOOKAHEAD;
        const total = this.flushed + c;
        this.pend = -LOOKAHEAD;
        this.flushed = 0;
        this.ticks += total;
        if (this.bus !== null) this.advance(c);
        return total;
    }

    // ---- Bus accesses: one M-cycle each ----
    // The peripherals are brought to T_READ / T_WRITE of this M-cycle, the access
    // happens, and the rest of the M-cycle (MCYCLE - T_x, 0 while both are T4) is
    // left pending. While an OAM DMA copies bytes, an access to the bus it reads
    // from conflicts with it (MMU.dmaConflictRead() / dmaConflictWrite()).
    rd(addr) {
        this.pend += T_READ;
        const mmu = this.mmu;
        let v;
        if ((addr >= 0x8000 && (addr < 0xA000 || (addr >= 0xFE00 && (addr < 0xFF80 || addr === 0xFFFF)))) || mmu.dmaState !== 0) {
            this.sync();
            if ((addr >= 0xFF10 && addr < 0xFF40) || addr === 0xFF76 || addr === 0xFF77) this.flushApu();
            else if (addr >= 0xFE00 && addr < 0xFF00 && this.ppu !== null) this.ppu.oamBug(OAMBUG_READ);
            v = mmu.dmaActive ? mmu.dmaConflictRead(addr) : mmu.readByte(addr);
        } else {
            v = mmu.readByte(addr);
        }
        if (MCYCLE !== T_READ) this.pend += MCYCLE - T_READ;
        return v;
    }

    wr(addr, val) {
        this.pend += T_WRITE;
        const mmu = this.mmu;
        if ((addr >= 0x8000 && (addr < 0xA000 || (addr >= 0xFE00 && (addr < 0xFF80 || addr === 0xFFFF)))) || mmu.dmaState !== 0) {
            // PPU registers: the PPU sees the write at its own phase (PPU.writePhase). IF: the
            // CPU's write lands one T-cycle after the M-cycle edge (SameBoy GB_CONFLICT_WRITE_CPU
            // for IF on every model), so a PPU request raised in that T-cycle is overwritten. Double
            // speed: two T-cycles, i.e. one dot as in single speed (Gambatte memory.cpp FF0F write:
            // updateIrqs(cc + 1 + isDoubleSpeed()); m2int_m0irq_scx3_ifw_ds_2 vs scx4_ifw_ds and the
            // IF reads of m2int_m0irq_ds / scx5_ds).
            const ppuReg = ((addr >= 0xFF40 && addr <= 0xFF4B) || (addr >= 0xFF68 && addr <= 0xFF6B)) && this.ppu !== null;
            const d = ppuReg ? this.ppu.writePhase(addr, val) : (addr === 0xFF0F ? IF_WRITE_PHASE + (this.io !== null && this.io.doubleSpeed ? 1 : 0) : 0);
            // Two-step writes (STAT, LCDC; PPU.prePhase): a first value reaches the PPU at its own
            // T-cycle, then the written value at `d`.
            if (ppuReg && addr <= 0xFF41 && !mmu.dmaActive) {
                const p = this.ppu.prePhase(addr, val);
                if (p !== NO_PRE) {
                    if (this.bus !== null) this.syncPpu(p);
                    this.ppu.preWrite(addr, val);
                }
            }
            if (d !== 0 && this.bus !== null) this.syncPpu(d);
            else this.sync();
            if (addr >= 0xFF10 && addr < 0xFF40) this.flushApu();
            else if (addr >= 0xFE00 && addr < 0xFF00 && this.ppu !== null) this.ppu.oamBug(OAMBUG_WRITE);
            if (mmu.dmaActive) mmu.dmaConflictWrite(addr, val); else mmu.writeByte(addr, val);
        } else {
            mmu.writeByte(addr, val);
        }
        if (MCYCLE !== T_WRITE) this.pend += MCYCLE - T_WRITE;
    }

    // ---- DMG OAM corruption bug (see PPU.oamBug) ----
    // The 16-bit increment/decrement unit drives its input onto the address bus: an
    // INC/DEC of a value in FE00-FEFF acts like an OAM write during the OAM scan.
    // `idu(v)` is one internal M-cycle that increments/decrements `v`.
    idu(v) {
        this.pend += 4;
        if ((v & 0xFF00) === 0xFE00 && this.ppu !== null) {
            this.sync();
            this.ppu.oamBug(OAMBUG_WRITE);
        }
    }

    // Read in the same M-cycle as an IDU increment/decrement of the same address
    // (LD A,(HL+/-), first byte of POP/RET): a read and a glitched write at once.
    rdInc(addr) {
        if ((addr & 0xFF00) === 0xFE00 && this.ppu !== null) {
            this.pend += T_READ;
            this.sync();
            this.ppu.oamBug(OAMBUG_READ_INC);
            const v = this.mmu.readByte(addr);
            if (MCYCLE !== T_READ) this.pend += MCYCLE - T_READ;
            return v;
        }
        return this.rd(addr);
    }

    // ---- Main loop ----
    // Executes one instruction (or one interrupt dispatch / HALT cycle) and
    // returns the T-cycles it took.
    step() {
        if (this.special !== 0) return this.stepSpecial();

        const mmu = this.mmu;
        if (this.ime) {
            const pending = mmu.ie & mmu.io[0x0F] & 0x1F;
            if (pending !== 0) {
                this.dispatch();
                return this.endStep();
            }
        }

        const pc = this.pc;
        const opcode = this.rd(pc);
        this.pc = (pc + 1) & 0xFFFF;
        this.execute(opcode);
        return this.endStep();
    }

    // Slow path of step(): HALT, delayed EI and the HALT bug.
    stepSpecial() {
        if (this.special & S_LOCKED) { // hung on an illegal opcode: nothing but time passes
            this.pend += 4;
            return this.endStep();
        }
        const mmu = this.mmu;
        const pending = mmu.ie & mmu.io[0x0F] & 0x1F;
        let hdmaFirst = false; // a withdrawn HBlank DMA block was copied at the wake: the latched opcode runs before any dispatch (see wakeHdma)

        if (this.special & S_HALTED) {
            if (this.justHalted === 2 && pending !== 0) {
                // HALT decides one M-cycle after its opcode fetch (Gambatte HALT: pendingIrqs(cc) after
                // prefetching the next opcode; SameBoy halt(): GB_advance_cycles(gb, 4) before checking):
                // a request raised in that M-cycle still gives the HALT bug (IME=0) or a dispatch without
                // the wake M-cycle (IME=1). Gambatte halt/late_m0irq_halt_dec_scx2_2/_scx3_2, AGE
                // halt-m0-interrupt. With IME=1 the dispatch pushes the address of the HALT itself, which
                // runs again after the handler (SameBoy halt(): gb->pc-- when IME is set; Gambatte
                // halt/late_m0int_halt_m0stat_scx2_3a, _scx3_3a, _scx3_3b).
                this.special &= ~S_HALTED;
                this.justHalted = 0;
                this.hdmaLatch = false;
                if (!this.ime) this.special |= S_HALT_BUG;
                else this.pc = (this.pc - 1) & 0xFFFF;
            }
        }
        if (this.special & S_HALTED) {
            if (this.hdmaLatch) this.latchHdma();
            if (pending === 0) {
                this.freezeDma(); // OAM DMA pauses (see dmaFrozen)
                this.justHalted = this.justHalted === 2 ? 1 : 0;
                this.pend += 4;
                return this.endStep();
            }
            // Any pending interrupt ends HALT (even with IME=0); the wake M-cycle is followed by
            // the dispatch (IME=1) or the opcode fetch (IME=0), one M-cycle later than outside
            // HALT in the cases haltExtra() gives.
            // OAM DMA stays paused up to the dispatch or fetch that follows the wake (Gambatte
            // Memory::event intevent_interrupts: updateOamDma(cc) while still halted, cc after the
            // extra M-cycle). The halted step before this one advanced this step's first M-cycle
            // paused (LOOKAHEAD): with the extra M-cycle that is the extra M-cycle itself; without it
            // that M-cycle is the dispatch's or the fetch's, so its DMA byte is copied now. Gambatte
            // oamdma/oamdmasrc80_halt_lycirq_read8000 on DMG.
            this.special &= ~S_HALTED;
            if (this.haltExtra(pending)) this.pend += 4;
            else if (this.dmaFrozen && this.bus !== null && (mmu.dmaStart > 0 || mmu.dmaActive)) mmu.stepOamDma(1);
            this.justHalted = 0;
            if (this.dmaFrozen) { this.sync(); this.dmaFrozen = false; }
            if (mmu.hdmaActive || mmu.hdmaHalt !== 0) hdmaFirst = this.wakeHdma();
        }

        if (this.ime && pending !== 0 && !hdmaFirst) {
            this.special &= ~S_PREFETCH; // the fetched opcode is discarded
            // EI; HALT with an interrupt pending: the HALT bug meets the dispatch, which
            // pushes the address of the HALT itself (it runs again after RETI).
            if (this.special & S_HALT_BUG) {
                this.special &= ~S_HALT_BUG;
                this.pc = (this.pc - 1) & 0xFFFF;
            }
            this.dispatch();
            return this.endStep();
        }

        // EI enables interrupts only after the instruction following it (that
        // instruction still runs with IME=0, which matters for HALT; a DI wins).
        const ei = (this.special & S_EI) !== 0;
        if (ei) this.special &= ~S_EI;

        const pc = this.pc;
        let opcode;
        if (this.special & S_PREFETCH) { // fetched before a VRAM DMA: its M-cycle is still counted here
            this.special &= ~S_PREFETCH;
            opcode = this.prefetchOp;
            if (opcode > 0xFF) { // VRAM lock as of the fetch (see prefetch)
                const mmu = this.mmu;
                opcode = mmu.ppuBlocks && this.ppu !== null && this.ppu.vramBlocked() ? 0xFF : opcode & 0xFF;
            }
            this.pend += 4;
        } else opcode = this.rd(pc);
        if (this.special & S_HALT_BUG) {
            this.special &= ~S_HALT_BUG; // HALT bug: PC is not incremented for this fetch
        } else {
            this.pc = (pc + 1) & 0xFFFF;
        }
        this.execute(opcode);
        if (ei && opcode !== 0xF3) this.ime = true;
        return this.endStep();
    }

    // OAM DMA pauses for HALT (see dmaFrozen). At the first halted step a DMA whose end step is pending
    // (byte 159 copied, dmaIndex 160: the release M-cycle still to come) completes it first: Gambatte
    // Memory::halt runs updateOamDma(cc + 4) - which reaches pos 160 -> endOamDma there - before
    // intreq_.halt() freezes the DMA. Only that step: a DMA with bytes left stays frozen where it is
    // (stepping every DMA one more M-cycle here breaks oamdmasrc80_halt_*_read8000 and
    // hdma_transition_oamdma_2). Gambatte oamdma_late_halt_stat_2 (DMG and CGB).
    freezeDma() {
        const mmu = this.mmu;
        if (!this.dmaFrozen && this.bus !== null && mmu.dmaActive && mmu.dmaIndex === 160) mmu.stepOamDma(1);
        this.dmaFrozen = true;
    }

    // Fast-forward `cycles` T-cycles (a positive multiple of 4) while halted.
    // Equivalent to cycles/4 halted step() calls in which no interrupt became
    // pending; the caller guarantees that (see IO.cyclesUntilNextIrq()).
    idle(cycles) {
        if (this.hdmaLatch) this.latchHdma();
        this.freezeDma();
        this.justHalted = this.justHalted === 2 && cycles === 4 ? 1 : 0; // as the halted steps would leave it
        this.ticks += cycles;
        if (this.bus !== null) this.advance(cycles);
        return cycles;
    }

    // Waking from HALT costs one M-cycle more than noticing the request outside HALT (SameBoy
    // GB_cpu_run: a halted CGB samples IE & IF before its 4-T-cycle step, a halted DMG after 2 of
    // them, but in its first halted M-cycle (just_halted) like the CGB; Gambatte Memory::event
    // intevent_interrupts: cc += 4 * (isCgb() || cc - irqTime < 2)): always on CGB; on the DMG in
    // the first halted M-cycle after HALT's decision M-cycle (justHalted 1; Gambatte HALT: cc += 4 +
    // 4 * !isCgb(), so a DMG request there is first served one M-cycle later, as on the CGB; a
    // request in the decision M-cycle ends HALT before this, see stepSpecial; Gambatte
    // halt/late_m0int_halt_m0stat_scx3_2b, late_m0irq_halt_m0stat_scx3_2b on DMG), and otherwise
    // when the request was raised in the last HALT_LATE_T + 1 T-cycles up to the sample (this core
    // samples at the end of the M-cycle, SameBoy 2 T-cycles into it). The timer, serial and joypad
    // raise IF on the M-cycle edge.
    haltExtra(pending) {
        if (this.mmu.cgbHardware || (pending & ~0x03) !== 0 || this.justHalted === 1) return true;
        const ppu = this.ppu; // no PPU timing (unit-test buses): an LCD request raised long ago
        return ppu !== null && typeof ppu.irqAge === 'function' && ppu.irqAge() <= HALT_LATE_T;
    }

    // HALT latches the HBlank DMA line one M-cycle after its opcode fetch (Gambatte Memory::halt at
    // the prefetch of the next opcode), i.e. at the end of HALT's LOOKAHEAD: an HBlank DMA requested
    // up to then still counts as requested before HALT (MMU.stepHDMA, MMU.haltHdma).
    latchHdma() {
        this.hdmaLatch = false;
        if (typeof this.mmu.haltHdma === 'function') this.mmu.haltHdma();
    }

    // Leaving HALT with an HBlank DMA armed: the block that HALT held back runs now (MMU.unhaltHdma).
    // A withdrawn request (MMU.haltHdma) is copied without the setup M-cycle and the opcode after
    // HALT then runs twice, as with the HALT bug (Gambatte: HALT's prefetched opcode is kept with PC
    // not incremented; Memory::event intevent_dma: cc -= 4). With an interrupt to dispatch too: the
    // copy sets the earliest dispatch time to its end (setMinIntTime(cc)) and the CPU, 4 cycles before
    // that, runs the latched opcode first; the dispatch then pushes the address after HALT (Gambatte
    // hdma_late_ei_m3halt_m2unhalt_pc/_ly; hdma_transition_ei_halt_late_unhalt_ldaaimm_hdma_scx1_1/2:
    // LD (a16),A runs as LD ($80EA),A before the handler). Returns true then (no dispatch this step).
    wakeHdma() {
        if (this.bus === null || typeof this.mmu.unhaltHdma !== 'function') return false;
        this.sync();
        if (!this.mmu.unhaltHdma()) return false;
        this.special |= S_HALT_BUG;
        return true;
    }

    // A VRAM DMA (MMU.runHdma) runs between the opcode fetch of the next instruction and its
    // execution (SameBoy GB_cpu_run: GB_hdma_run after cycle_read of the opcode; Gambatte
    // intevent_dma: interrupter_.prefetch before Memory::dma): the opcode is read before the copy,
    // its operands after it. Only visible when the CPU executes from VRAM (Gambatte
    // dma/hdma_pc_7ffe, late_gdma_pc_7ffe). Called by the MMU before it copies. An opcode already
    // fetched is kept (Gambatte Interrupter::prefetch: if (!prefetched_)): HALT that withdraws an HBlank
    // DMA request latches the opcode after it at its decision (halt = true, from MMU.haltHdma; Gambatte HALT reads
    // opcode_ and Memory::halt returns prefetched; hdma_transition_7fffhalt_inc_m3unhalt).
    prefetch(halt = false) {
        if ((this.special & S_PREFETCH) !== 0 || (this.pc & 0xE000) !== 0x8000) return;
        if ((this.special & S_LOCKED) !== 0 || (!halt && (this.special & S_HALTED) !== 0)) return;
        const mmu = this.mmu;
        // Before a copy (the M-cycle edge of the fetch is still ahead: the copy runs at the start of the
        // advance that covers the fetch M-cycle) the byte is taken now and the VRAM lock applied at the
        // fetch (prefetchLock); HALT's latch is at its own time.
        if (halt || !mmu.vram) this.prefetchOp = mmu.readByte(this.pc);
        else this.prefetchOp = mmu.vram[(mmu.vramBank | 0) * 8192 + (this.pc & 0x1FFF)] | 0x100;
        this.special |= S_PREFETCH;
    }

    // Interrupt dispatch, 5 M-cycles: two idle cycles, push PC high, push PC
    // low, jump. The interrupt to service is chosen between the two pushes:
    // an interrupt that became pending meanwhile can win, and if the high-byte
    // push overwrote IE (SP=0000) so that nothing is pending any more, the
    // dispatch is cancelled and PC becomes 0000.
    dispatch() {
        const mmu = this.mmu;
        // Five M-cycles (SameBoy GB_cpu_run "Call interrupt", Gambatte Interrupter::interrupt
        // cc += 12): the discarded opcode fetch (already run as the lookahead), PC decrement, SP
        // decrement, PC high push, PC low push.
        this.ime = false;
        this.pend += 4;
        this.idu(this.sp);
        this.pend += 4;
        const pc = this.pc;
        let sp = (this.sp - 1) & 0xFFFF;
        this.wr(sp, pc >> 8);
        // IE & IF are sampled with the low-byte push (Gambatte: pendingIrqs at the PCL write;
        // SameBoy: IF read after it): bring the machine to that M-cycle's end first
        sp = (sp - 1) & 0xFFFF;
        this.pend += 4;
        this.sync();
        const pending = mmu.ie & mmu.io[0x0F] & 0x1F;
        this.pend -= 4; // the write below counts its M-cycle again
        this.wr(sp, pc & 0xFF);
        this.sp = sp;
        if (pending !== 0) {
            const bit = pending & -pending; // lowest set bit = highest priority
            // The IF bit is cleared ACK_DELAY T-cycles past the sample point: a PPU request raised
            // in between merges with the acknowledged one (SameBoy: pending_cycles -= 2 before the
            // clear; Gambatte Memory::ackIrq: lcd_.update(cc + 2)). Timer and serial: IO.ackIrq.
            if (this.ppu !== null && this.bus !== null) { this.sync(); this.syncPpu(ACK_DELAY); }
            if (this.io !== null) this.io.ackIrq(bit);
            mmu.io[0x0F] &= ~bit;
            // bit 1,2,4,8,16 -> vector 0x40,0x48,0x50,0x58,0x60
            this.pc = 0x40 + 8 * (31 - Math.clz32(bit));
        } else {
            this.pc = 0;
        }
    }

    // ---- Memory helpers ----
    fetch8() {
        const pc = this.pc;
        const v = this.rd(pc);
        this.pc = (pc + 1) & 0xFFFF;
        return v;
    }

    fetch16() {
        const pc = this.pc;
        const lo = this.rd(pc);
        const hi = this.rd((pc + 1) & 0xFFFF);
        this.pc = (pc + 2) & 0xFFFF;
        return (hi << 8) | lo;
    }

    // Internal M-cycle (SP decrement), then high byte, then low byte.
    push16(val) {
        this.idu(this.sp);
        let sp = (this.sp - 1) & 0xFFFF;
        this.wr(sp, (val >> 8) & 0xFF);
        sp = (sp - 1) & 0xFFFF;
        this.wr(sp, val & 0xFF);
        this.sp = sp;
    }

    pop16() {
        const sp = this.sp;
        const lo = this.rdInc(sp); // the second SP increment does not glitch
        const hi = this.rd((sp + 1) & 0xFFFF);
        this.sp = (sp + 2) & 0xFFFF;
        return (hi << 8) | lo;
    }

    // Kept for compatibility with older callers.
    pushStack(val) { this.push16(val); }
    popStack() { return this.pop16(); }

    // ---- ALU ----
    add8(v) {
        const a = this.a;
        const r = a + v;
        this.f = ((r & 0xFF) === 0 ? FZ : 0) | (((a ^ v ^ r) & 0x10) << 1) | ((r >> 4) & FC);
        this.a = r & 0xFF;
    }

    adc8(v) {
        const a = this.a;
        const r = a + v + ((this.f >> 4) & 1);
        this.f = ((r & 0xFF) === 0 ? FZ : 0) | (((a ^ v ^ r) & 0x10) << 1) | ((r >> 4) & FC);
        this.a = r & 0xFF;
    }

    sub8(v) {
        const a = this.a;
        const r = a - v; // negative => borrow; bit 8 of the two's complement is set
        this.f = ((r & 0xFF) === 0 ? FZ : 0) | FN | (((a ^ v ^ r) & 0x10) << 1) | ((r >> 4) & FC);
        this.a = r & 0xFF;
    }

    sbc8(v) {
        const a = this.a;
        const r = a - v - ((this.f >> 4) & 1);
        this.f = ((r & 0xFF) === 0 ? FZ : 0) | FN | (((a ^ v ^ r) & 0x10) << 1) | ((r >> 4) & FC);
        this.a = r & 0xFF;
    }

    and8(v) { const r = this.a & v; this.a = r; this.f = (r === 0 ? FZ : 0) | FH; }
    xor8(v) { const r = (this.a ^ v) & 0xFF; this.a = r; this.f = r === 0 ? FZ : 0; }
    or8(v) { const r = (this.a | v) & 0xFF; this.a = r; this.f = r === 0 ? FZ : 0; }

    cp8(v) {
        const a = this.a;
        const r = a - v;
        this.f = ((r & 0xFF) === 0 ? FZ : 0) | FN | (((a ^ v ^ r) & 0x10) << 1) | ((r >> 4) & FC);
    }

    inc8(v) {
        const r = (v + 1) & 0xFF;
        this.f = (this.f & FC) | (r === 0 ? FZ : 0) | ((r & 0x0F) === 0 ? FH : 0);
        return r;
    }

    dec8(v) {
        const r = (v - 1) & 0xFF;
        this.f = (this.f & FC) | FN | (r === 0 ? FZ : 0) | ((r & 0x0F) === 0x0F ? FH : 0);
        return r;
    }

    addHL(v) {
        const hl = (this.h << 8) | this.l;
        const r = hl + v;
        this.f = (this.f & FZ) | (((hl & 0xFFF) + (v & 0xFFF)) > 0xFFF ? FH : 0) | (r > 0xFFFF ? FC : 0);
        this.h = (r >> 8) & 0xFF;
        this.l = r & 0xFF;
    }

    // SP + signed 8-bit immediate; H and C come from the unsigned low-byte add.
    addSPe8() {
        const e = (this.fetch8() << 24) >> 24;
        const sp = this.sp;
        const r = sp + e;
        const x = sp ^ e ^ r;
        this.f = ((x & 0x10) ? FH : 0) | ((x & 0x100) ? FC : 0);
        return r & 0xFFFF;
    }

    daa() {
        const f = this.f;
        let a = this.a;
        let carry = f & FC;
        if (f & FN) {
            if (f & FH) a -= 0x06;
            if (carry) a -= 0x60;
        } else {
            if ((f & FH) || (a & 0x0F) > 0x09) a += 0x06;
            if (carry || this.a > 0x99) { a += 0x60; carry = FC; }
        }
        a &= 0xFF;
        this.a = a;
        this.f = (a === 0 ? FZ : 0) | (f & FN) | carry;
    }


    // ---- Conditional control flow ----
    // JR e: fetch, read e, [internal]
    jr(taken) {
        const e = (this.fetch8() << 24) >> 24;
        if (!taken) return;
        this.pc = (this.pc + e) & 0xFFFF;
        this.pend += 4;
    }

    // JP nn: fetch, lo, hi, [internal]
    jp(taken) {
        const dest = this.fetch16();
        if (!taken) return;
        this.pc = dest;
        this.pend += 4;
    }

    // CALL nn: fetch, lo, hi, [internal, push hi, push lo]
    call(taken) {
        const dest = this.fetch16();
        if (!taken) return;
        this.push16(this.pc);
        this.pc = dest;
    }

    // RET cc: fetch, internal (condition), [pop lo, pop hi, internal]
    retCond(taken) {
        this.pend += 4;
        if (!taken) return;
        this.pc = this.pop16();
        this.pend += 4;
    }

    // RST: fetch, internal, push hi, push lo
    rst(vector) {
        this.push16(this.pc);
        this.pc = vector;
    }

    halt() {
        this.sync(); // the decision is made with IF/IE as of this M-cycle
        const pending = this.mmu.ie & this.mmu.io[0x0F] & 0x1F;
        if (pending === 0) {
            this.special |= S_HALTED;
            this.justHalted = 2;
            if (this.mmu.cgbHardware && typeof this.mmu.haltMark === 'function') { this.hdmaLatch = true; this.mmu.haltMark(); }
        } else if (!this.ime) {
            // HALT bug: HALT is skipped and the following byte is read twice.
            this.special |= S_HALT_BUG;
        }
        // IME=1 with an interrupt already pending: HALT completes immediately and
        // the interrupt is serviced on the next step (return address = after HALT).
    }

    stop() {
        const mmu = this.mmu;
        const io = mmu.ioHandler;
        if (io && mmu.cgbMode && io.prepareSpeedSwitch && this.bus !== null) { this.speedSwitch(io); return; }
        this.pc = (this.pc + 1) & 0xFFFF; // STOP is 2 bytes (10 00)
        this.sync();
        if (io && mmu.cgbMode && io.prepareSpeedSwitch) { // no bus (unit tests): the switch alone
            io.doubleSpeed = !io.doubleSpeed;
            io.prepareSpeedSwitch = false;
        }
        // STOP resets the DIV counter.
        if (io && typeof io.resetDiv === 'function') io.resetDiv();
        // Low-power STOP mode (wait for joypad) is not emulated: continue execution.
    }

    // CGB speed switch (STOP with KEY1 bit 0 set, CGB mode), called after the opcode fetch.
    // Times below are from the operand read: Gambatte's Memory::stop(cc - 4) runs at the
    // operand's access time (Gambatte accesses at the start of an M-cycle, this core at T_READ
    // / T_WRITE, the end: the same instant).
    //  - The operand byte is read and skipped (STOP is 2 bytes; AGE spsw-stop-prefetch).
    //  - DIV is reset at the operand read (Gambatte nontrivial_ff_write(0x04, 0, cc); SameBoy
    //    enter_stop_mode writes DIV).
    //  - The speed changes at once when going back to normal speed, two M-cycles later when
    //    going to double speed (Gambatte: lcd_/psg_ speedChange(cc + 8 * !isDoubleSpeed())).
    //  - The CPU then sits in HALT mode until the next opcode fetch, SPEED_SWITCH_T CPU T-cycles
    //    after the operand read (Gambatte intevent_unhalt at cc + 0x20000 + 4, i.e. the next
    //    access; SameBoy speed_switch_halt_countdown 0x20008). Everything but the CPU runs
    //    meanwhile, DIV and the timer included (AGE spsw-tima: "the timer keeps running"; 0x20000
    //    is a multiple of the 16-bit counter's period, so DIV reads 0 again at the end, AGE
    //    spsw-div). An interrupt request (IE & IF) ends that HALT early, as any HALT (Gambatte
    //    intevent_interrupts unhalts; SameBoy clears speed_switch_halt_countdown; AGE
    //    caution/WARNING.md: "prematurely terminate the HALT mode period that follows STOP").
    //  - With an interrupt already requested when STOP executes there is no HALT and no operand
    //    fetch: the operand byte is the next opcode (SameBoy stop(): "When entering with IF&IE, the
    //    2nd byte of STOP is actually executed"), so an IME=1 dispatch starts right after the opcode
    //    fetch. DIV then restarts later than in the plain switch: at the end of the dispatch's first
    //    M-cycle on CGB E, of its second on CGB B/C (SameBoy: "the CPU-side DIV-reset signal being
    //    held", div_cycles = -4; the one M-cycle more on B/C is the OFS_B of AGE
    //    caution/spsw-interrupts, hardware-verified on CGB B and E, which measures both the DIV and
    //    the TIMA phase against the dispatch). CGB D is assumed to behave like E. The speed changes
    //    when STOP ends (unverified; SameBoy changes it within 6 T-cycles).
    speedSwitch(io) {
        const mmu = this.mmu;
        io.prepareSpeedSwitch = false;
        const divReset = typeof io.speedSwitchDivReset === 'function';
        if ((mmu.ie & mmu.io[0x0F] & 0x1F) !== 0 && divReset) {
            this.sync();
            io.divResetIn = this.ppu && this.ppu.cgbRevision === 'C' ? 2 * MCYCLE : MCYCLE;
            io.setDoubleSpeed(!io.doubleSpeed);
            return;
        }
        // HBlank DMA: the pause is a HALT (see latchHdma), latched at the operand read
        const hd = mmu.cgbHardware && typeof mmu.stopHdma === 'function';
        if (hd) {
            this.sync();
            mmu.haltMark();
            this.special |= S_HALTED;
            this.hdmaLatch = true;
        }
        const pc = this.pc;
        const op = this.rd(pc); // the operand
        this.pc = (pc + 1) & 0xFFFF;
        this.sync();
        const up = !io.doubleSpeed;
        let left = SPEED_SWITCH_T - 4; // to the start of the next opcode fetch M-cycle
        let prefetched = false;
        if (hd) {
            if (mmu.hdmaRun) mmu.runHdma(); // requested before STOP: copied first
            this.latchHdma();
            this.special &= ~S_PREFETCH; // STOP keeps its own opcode latch (the operand, see below)
            const p0 = this.pend;
            prefetched = mmu.stopHdma(up);
            // a block copied during the pause does not stall the CPU beyond it
            this.pend = p0;
        }
        if (divReset) io.speedSwitchDivReset(); else io.resetDiv();
        // OAM DMA stands still from the operand read to the end of the pause, as in HALT (Gambatte
        // Memory::stop(cc) with cc the start of the operand M-cycle: updateOamDma(cc + 4), i.e. through
        // this core's operand access at the M-cycle's end, then intreq_.halt(); see dmaFrozen). Gambatte
        // oamdmasrcC0_speedchange_readC000, hdma_transition_speedchange_oamdma.
        this.dmaFrozen = true;
        if (up) { this.pend += 8; left -= 8; this.sync(); }
        if (divReset) io.setDoubleSpeed(up); else io.doubleSpeed = up;
        while (left > 0) {
            if ((mmu.ie & mmu.io[0x0F] & 0x1F) !== 0) { this.pend += SPEED_WAKE_T; break; }
            this.pend += 4;
            left -= 4;
            this.sync();
        }
        this.sync();
        this.dmaFrozen = false;
        if (hd) {
            this.special &= ~S_HALTED;
            this.sync();
            mmu.unhaltHdma();
            // a block requested in STOP's last M-cycle: the operand byte was taken as the next
            // opcode (Gambatte Memory::stop 'prefetched': the opcode latch holds the operand)
            if (prefetched && !(this.ime && (mmu.ie & mmu.io[0x0F] & 0x1F) !== 0)) {
                this.pend += 4;
                this.execute(op);
            }
        }
    }

    // Executes `opcode` (already fetched: 1 M-cycle counted). Every further
    // M-cycle is counted by rd()/wr() or an explicit `this.pend += 4`.
    execute(opcode) {
        switch (opcode) {
            // ---- 0x00 - 0x3F ----
            case 0x00: return; // NOP
            case 0x01: { const v = this.fetch16(); this.b = v >> 8; this.c = v & 0xFF; return; }
            case 0x02: this.wr((this.b << 8) | this.c, this.a); return;
            case 0x03: { const o = (this.b << 8) | this.c; const v = (o + 1) & 0xFFFF; this.b = v >> 8; this.c = v & 0xFF; this.idu(o); return; }
            case 0x04: this.b = this.inc8(this.b); return;
            case 0x05: this.b = this.dec8(this.b); return;
            case 0x06: this.b = this.fetch8(); return;
            case 0x07: { // RLCA
                const a = this.a, c = a >> 7;
                this.a = ((a << 1) | c) & 0xFF;
                this.f = c << 4;
                return;
            }
            case 0x08: { // LD (nn), SP
                const addr = this.fetch16();
                this.wr(addr, this.sp & 0xFF);
                this.wr((addr + 1) & 0xFFFF, this.sp >> 8);
                return;
            }
            case 0x09: this.addHL((this.b << 8) | this.c); this.pend += 4; return;
            case 0x0A: this.a = this.rd((this.b << 8) | this.c); return;
            case 0x0B: { const o = (this.b << 8) | this.c; const v = (o - 1) & 0xFFFF; this.b = v >> 8; this.c = v & 0xFF; this.idu(o); return; }
            case 0x0C: this.c = this.inc8(this.c); return;
            case 0x0D: this.c = this.dec8(this.c); return;
            case 0x0E: this.c = this.fetch8(); return;
            case 0x0F: { // RRCA
                const a = this.a, c = a & 1;
                this.a = (a >> 1) | (c << 7);
                this.f = c << 4;
                return;
            }

            case 0x10: this.stop(); return;
            case 0x11: { const v = this.fetch16(); this.d = v >> 8; this.e = v & 0xFF; return; }
            case 0x12: this.wr((this.d << 8) | this.e, this.a); return;
            case 0x13: { const o = (this.d << 8) | this.e; const v = (o + 1) & 0xFFFF; this.d = v >> 8; this.e = v & 0xFF; this.idu(o); return; }
            case 0x14: this.d = this.inc8(this.d); return;
            case 0x15: this.d = this.dec8(this.d); return;
            case 0x16: this.d = this.fetch8(); return;
            case 0x17: { // RLA
                const a = this.a;
                this.a = ((a << 1) | ((this.f >> 4) & 1)) & 0xFF;
                this.f = (a >> 7) << 4;
                return;
            }
            case 0x18: this.jr(true); return;
            case 0x19: this.addHL((this.d << 8) | this.e); this.pend += 4; return;
            case 0x1A: this.a = this.rd((this.d << 8) | this.e); return;
            case 0x1B: { const o = (this.d << 8) | this.e; const v = (o - 1) & 0xFFFF; this.d = v >> 8; this.e = v & 0xFF; this.idu(o); return; }
            case 0x1C: this.e = this.inc8(this.e); return;
            case 0x1D: this.e = this.dec8(this.e); return;
            case 0x1E: this.e = this.fetch8(); return;
            case 0x1F: { // RRA
                const a = this.a;
                this.a = (a >> 1) | ((this.f & FC) << 3);
                this.f = (a & 1) << 4;
                return;
            }

            case 0x20: this.jr((this.f & FZ) === 0); return;
            case 0x21: { const v = this.fetch16(); this.h = v >> 8; this.l = v & 0xFF; return; }
            case 0x22: { // LD (HL+), A
                const hl = (this.h << 8) | this.l;
                this.wr(hl, this.a);
                const n = (hl + 1) & 0xFFFF; this.h = n >> 8; this.l = n & 0xFF;
                return;
            }
            case 0x23: { const o = (this.h << 8) | this.l; const v = (o + 1) & 0xFFFF; this.h = v >> 8; this.l = v & 0xFF; this.idu(o); return; }
            case 0x24: this.h = this.inc8(this.h); return;
            case 0x25: this.h = this.dec8(this.h); return;
            case 0x26: this.h = this.fetch8(); return;
            case 0x27: this.daa(); return;
            case 0x28: this.jr((this.f & FZ) !== 0); return;
            case 0x29: this.addHL((this.h << 8) | this.l); this.pend += 4; return;
            case 0x2A: { // LD A, (HL+)
                const hl = (this.h << 8) | this.l;
                this.a = this.rdInc(hl);
                const n = (hl + 1) & 0xFFFF; this.h = n >> 8; this.l = n & 0xFF;
                return;
            }
            case 0x2B: { const o = (this.h << 8) | this.l; const v = (o - 1) & 0xFFFF; this.h = v >> 8; this.l = v & 0xFF; this.idu(o); return; }
            case 0x2C: this.l = this.inc8(this.l); return;
            case 0x2D: this.l = this.dec8(this.l); return;
            case 0x2E: this.l = this.fetch8(); return;
            case 0x2F: this.a ^= 0xFF; this.f |= FN | FH; return; // CPL

            case 0x30: this.jr((this.f & FC) === 0); return;
            case 0x31: this.sp = this.fetch16(); return;
            case 0x32: { // LD (HL-), A
                const hl = (this.h << 8) | this.l;
                this.wr(hl, this.a);
                const n = (hl - 1) & 0xFFFF; this.h = n >> 8; this.l = n & 0xFF;
                return;
            }
            case 0x33: { const o = this.sp; this.sp = (o + 1) & 0xFFFF; this.idu(o); return; }
            case 0x34: { const hl = (this.h << 8) | this.l; const v = this.rd(hl); this.wr(hl, this.inc8(v)); return; }
            case 0x35: { const hl = (this.h << 8) | this.l; const v = this.rd(hl); this.wr(hl, this.dec8(v)); return; }
            case 0x36: { const v = this.fetch8(); this.wr((this.h << 8) | this.l, v); return; }
            case 0x37: this.f = (this.f & FZ) | FC; return; // SCF
            case 0x38: this.jr((this.f & FC) !== 0); return;
            case 0x39: this.addHL(this.sp); this.pend += 4; return;
            case 0x3A: { // LD A, (HL-)
                const hl = (this.h << 8) | this.l;
                this.a = this.rdInc(hl);
                const n = (hl - 1) & 0xFFFF; this.h = n >> 8; this.l = n & 0xFF;
                return;
            }
            case 0x3B: { const o = this.sp; this.sp = (o - 1) & 0xFFFF; this.idu(o); return; }
            case 0x3C: this.a = this.inc8(this.a); return;
            case 0x3D: this.a = this.dec8(this.a); return;
            case 0x3E: this.a = this.fetch8(); return;
            case 0x3F: this.f = (this.f & FZ) | ((this.f & FC) ^ FC); return; // CCF

            case 0x76: this.halt(); return;

            // ---- LD r, r' (0x40-0x7F, 0x76 = HALT) ----
            case 0x40: return;
            case 0x41: this.b = this.c; return;
            case 0x42: this.b = this.d; return;
            case 0x43: this.b = this.e; return;
            case 0x44: this.b = this.h; return;
            case 0x45: this.b = this.l; return;
            case 0x46: this.b = this.rd((this.h << 8) | this.l); return;
            case 0x47: this.b = this.a; return;
            case 0x48: this.c = this.b; return;
            case 0x49: return;
            case 0x4A: this.c = this.d; return;
            case 0x4B: this.c = this.e; return;
            case 0x4C: this.c = this.h; return;
            case 0x4D: this.c = this.l; return;
            case 0x4E: this.c = this.rd((this.h << 8) | this.l); return;
            case 0x4F: this.c = this.a; return;
            case 0x50: this.d = this.b; return;
            case 0x51: this.d = this.c; return;
            case 0x52: return;
            case 0x53: this.d = this.e; return;
            case 0x54: this.d = this.h; return;
            case 0x55: this.d = this.l; return;
            case 0x56: this.d = this.rd((this.h << 8) | this.l); return;
            case 0x57: this.d = this.a; return;
            case 0x58: this.e = this.b; return;
            case 0x59: this.e = this.c; return;
            case 0x5A: this.e = this.d; return;
            case 0x5B: return;
            case 0x5C: this.e = this.h; return;
            case 0x5D: this.e = this.l; return;
            case 0x5E: this.e = this.rd((this.h << 8) | this.l); return;
            case 0x5F: this.e = this.a; return;
            case 0x60: this.h = this.b; return;
            case 0x61: this.h = this.c; return;
            case 0x62: this.h = this.d; return;
            case 0x63: this.h = this.e; return;
            case 0x64: return;
            case 0x65: this.h = this.l; return;
            case 0x66: this.h = this.rd((this.h << 8) | this.l); return;
            case 0x67: this.h = this.a; return;
            case 0x68: this.l = this.b; return;
            case 0x69: this.l = this.c; return;
            case 0x6A: this.l = this.d; return;
            case 0x6B: this.l = this.e; return;
            case 0x6C: this.l = this.h; return;
            case 0x6D: return;
            case 0x6E: this.l = this.rd((this.h << 8) | this.l); return;
            case 0x6F: this.l = this.a; return;
            case 0x70: this.wr((this.h << 8) | this.l, this.b); return;
            case 0x71: this.wr((this.h << 8) | this.l, this.c); return;
            case 0x72: this.wr((this.h << 8) | this.l, this.d); return;
            case 0x73: this.wr((this.h << 8) | this.l, this.e); return;
            case 0x74: this.wr((this.h << 8) | this.l, this.h); return;
            case 0x75: this.wr((this.h << 8) | this.l, this.l); return;
            case 0x77: this.wr((this.h << 8) | this.l, this.a); return;
            case 0x78: this.a = this.b; return;
            case 0x79: this.a = this.c; return;
            case 0x7A: this.a = this.d; return;
            case 0x7B: this.a = this.e; return;
            case 0x7C: this.a = this.h; return;
            case 0x7D: this.a = this.l; return;
            case 0x7E: this.a = this.rd((this.h << 8) | this.l); return;
            case 0x7F: return;
            // ADD A, r
            case 0x80: this.add8(this.b); return;
            case 0x81: this.add8(this.c); return;
            case 0x82: this.add8(this.d); return;
            case 0x83: this.add8(this.e); return;
            case 0x84: this.add8(this.h); return;
            case 0x85: this.add8(this.l); return;
            case 0x86: this.add8(this.rd((this.h << 8) | this.l)); return;
            case 0x87: this.add8(this.a); return;
            // ADC A, r
            case 0x88: this.adc8(this.b); return;
            case 0x89: this.adc8(this.c); return;
            case 0x8A: this.adc8(this.d); return;
            case 0x8B: this.adc8(this.e); return;
            case 0x8C: this.adc8(this.h); return;
            case 0x8D: this.adc8(this.l); return;
            case 0x8E: this.adc8(this.rd((this.h << 8) | this.l)); return;
            case 0x8F: this.adc8(this.a); return;
            // SUB, r
            case 0x90: this.sub8(this.b); return;
            case 0x91: this.sub8(this.c); return;
            case 0x92: this.sub8(this.d); return;
            case 0x93: this.sub8(this.e); return;
            case 0x94: this.sub8(this.h); return;
            case 0x95: this.sub8(this.l); return;
            case 0x96: this.sub8(this.rd((this.h << 8) | this.l)); return;
            case 0x97: this.sub8(this.a); return;
            // SBC A, r
            case 0x98: this.sbc8(this.b); return;
            case 0x99: this.sbc8(this.c); return;
            case 0x9A: this.sbc8(this.d); return;
            case 0x9B: this.sbc8(this.e); return;
            case 0x9C: this.sbc8(this.h); return;
            case 0x9D: this.sbc8(this.l); return;
            case 0x9E: this.sbc8(this.rd((this.h << 8) | this.l)); return;
            case 0x9F: this.sbc8(this.a); return;
            // AND, r
            case 0xA0: this.and8(this.b); return;
            case 0xA1: this.and8(this.c); return;
            case 0xA2: this.and8(this.d); return;
            case 0xA3: this.and8(this.e); return;
            case 0xA4: this.and8(this.h); return;
            case 0xA5: this.and8(this.l); return;
            case 0xA6: this.and8(this.rd((this.h << 8) | this.l)); return;
            case 0xA7: this.and8(this.a); return;
            // XOR, r
            case 0xA8: this.xor8(this.b); return;
            case 0xA9: this.xor8(this.c); return;
            case 0xAA: this.xor8(this.d); return;
            case 0xAB: this.xor8(this.e); return;
            case 0xAC: this.xor8(this.h); return;
            case 0xAD: this.xor8(this.l); return;
            case 0xAE: this.xor8(this.rd((this.h << 8) | this.l)); return;
            case 0xAF: this.xor8(this.a); return;
            // OR, r
            case 0xB0: this.or8(this.b); return;
            case 0xB1: this.or8(this.c); return;
            case 0xB2: this.or8(this.d); return;
            case 0xB3: this.or8(this.e); return;
            case 0xB4: this.or8(this.h); return;
            case 0xB5: this.or8(this.l); return;
            case 0xB6: this.or8(this.rd((this.h << 8) | this.l)); return;
            case 0xB7: this.or8(this.a); return;
            // CP, r
            case 0xB8: this.cp8(this.b); return;
            case 0xB9: this.cp8(this.c); return;
            case 0xBA: this.cp8(this.d); return;
            case 0xBB: this.cp8(this.e); return;
            case 0xBC: this.cp8(this.h); return;
            case 0xBD: this.cp8(this.l); return;
            case 0xBE: this.cp8(this.rd((this.h << 8) | this.l)); return;
            case 0xBF: this.cp8(this.a); return;

            // ---- 0xC0 - 0xFF ----
            case 0xC0: this.retCond((this.f & FZ) === 0); return;
            case 0xC1: { const v = this.pop16(); this.b = v >> 8; this.c = v & 0xFF; return; }
            case 0xC2: this.jp((this.f & FZ) === 0); return;
            case 0xC3: this.jp(true); return;
            case 0xC4: this.call((this.f & FZ) === 0); return;
            case 0xC5: this.push16((this.b << 8) | this.c); return;
            case 0xC6: this.add8(this.fetch8()); return;
            case 0xC7: this.rst(0x00); return;
            case 0xC8: this.retCond((this.f & FZ) !== 0); return;
            case 0xC9: this.pc = this.pop16(); this.pend += 4; return; // RET
            case 0xCA: this.jp((this.f & FZ) !== 0); return;
            case 0xCB: this.executeCB(); return;
            case 0xCC: this.call((this.f & FZ) !== 0); return;
            case 0xCD: this.call(true); return;
            case 0xCE: this.adc8(this.fetch8()); return;
            case 0xCF: this.rst(0x08); return;

            case 0xD0: this.retCond((this.f & FC) === 0); return;
            case 0xD1: { const v = this.pop16(); this.d = v >> 8; this.e = v & 0xFF; return; }
            case 0xD2: this.jp((this.f & FC) === 0); return;
            case 0xD4: this.call((this.f & FC) === 0); return;
            case 0xD5: this.push16((this.d << 8) | this.e); return;
            case 0xD6: this.sub8(this.fetch8()); return;
            case 0xD7: this.rst(0x10); return;
            case 0xD8: this.retCond((this.f & FC) !== 0); return;
            case 0xD9: this.pc = this.pop16(); this.pend += 4; this.ime = true; return; // RETI (no EI delay)
            case 0xDA: this.jp((this.f & FC) !== 0); return;
            case 0xDC: this.call((this.f & FC) !== 0); return;
            case 0xDE: this.sbc8(this.fetch8()); return;
            case 0xDF: this.rst(0x18); return;

            case 0xE0: { const n = this.fetch8(); this.wr(0xFF00 | n, this.a); return; }
            case 0xE1: { const v = this.pop16(); this.h = v >> 8; this.l = v & 0xFF; return; }
            case 0xE2: this.wr(0xFF00 | this.c, this.a); return;
            case 0xE5: this.push16((this.h << 8) | this.l); return;
            case 0xE6: this.and8(this.fetch8()); return;
            case 0xE7: this.rst(0x20); return;
            case 0xE8: this.sp = this.addSPe8(); this.pend += 8; return; // fetch, e, 2 internal
            case 0xE9: this.pc = (this.h << 8) | this.l; return;
            case 0xEA: { const addr = this.fetch16(); this.wr(addr, this.a); return; }
            case 0xEE: this.xor8(this.fetch8()); return;
            case 0xEF: this.rst(0x28); return;

            case 0xF0: { const n = this.fetch8(); this.a = this.rd(0xFF00 | n); return; }
            case 0xF1: { const v = this.pop16(); this.a = v >> 8; this.f = v & 0xF0; return; }
            case 0xF2: this.a = this.rd(0xFF00 | this.c); return;
            case 0xF3: this.ime = false; this.special &= ~S_EI; return; // DI
            case 0xF5: this.push16((this.a << 8) | this.f); return;
            case 0xF6: this.or8(this.fetch8()); return;
            case 0xF7: this.rst(0x30); return;
            case 0xF8: { const v = this.addSPe8(); this.h = v >> 8; this.l = v & 0xFF; this.pend += 4; return; }
            case 0xF9: this.sp = (this.h << 8) | this.l; this.pend += 4; return;
            case 0xFA: { const addr = this.fetch16(); this.a = this.rd(addr); return; }
            case 0xFB: if (!this.ime) this.special |= S_EI; return; // EI (delayed)
            case 0xFE: this.cp8(this.fetch8()); return;
            case 0xFF: this.rst(0x38); return;

            default:
                // Illegal opcodes (D3 DB DD E3 E4 EB EC ED F4 FC FD) hang real
                // hardware: lock the CPU (step() just burns 4 cycles) until reset().
                this.special |= S_LOCKED;
                return;
        }
    }

    // ---- CB prefix ----
    // fetch CB, fetch op, [read (HL)], [write (HL)]
    executeCB() {
        const op = this.fetch8();
        const r = op & 7;
        const hl = (this.h << 8) | this.l;

        let v;
        switch (r) {
            case 0: v = this.b; break;
            case 1: v = this.c; break;
            case 2: v = this.d; break;
            case 3: v = this.e; break;
            case 4: v = this.h; break;
            case 5: v = this.l; break;
            case 6: v = this.rd(hl); break;
            default: v = this.a; break;
        }

        const y = (op >> 3) & 7;
        let res;
        switch (op >> 6) {
            case 0: { // rotates / shifts / swap
                let c;
                switch (y) {
                    case 0: c = v >> 7; res = ((v << 1) | c) & 0xFF; break;                       // RLC
                    case 1: c = v & 1; res = (v >> 1) | (c << 7); break;                            // RRC
                    case 2: c = v >> 7; res = ((v << 1) | ((this.f >> 4) & 1)) & 0xFF; break;       // RL
                    case 3: c = v & 1; res = (v >> 1) | ((this.f & FC) << 3); break;                // RR
                    case 4: c = v >> 7; res = (v << 1) & 0xFF; break;                               // SLA
                    case 5: c = v & 1; res = (v >> 1) | (v & 0x80); break;                          // SRA
                    case 6: c = 0; res = ((v & 0x0F) << 4) | (v >> 4); break;                       // SWAP
                    default: c = v & 1; res = v >> 1; break;                                         // SRL
                }
                this.f = (res === 0 ? FZ : 0) | (c << 4);
                break;
            }
            case 1: // BIT y, r
                this.f = (this.f & FC) | FH | ((v & (1 << y)) === 0 ? FZ : 0);
                return;
            case 2: res = v & ~(1 << y); break; // RES
            default: res = v | (1 << y); break; // SET
        }

        switch (r) {
            case 0: this.b = res; break;
            case 1: this.c = res; break;
            case 2: this.d = res; break;
            case 3: this.e = res; break;
            case 4: this.h = res; break;
            case 5: this.l = res; break;
            case 6: this.wr(hl, res); break;
            default: this.a = res; break;
        }
    }

    // ---- Generic register access (not used on the hot path) ----
    getReg8(index) {
        switch (index) {
            case 0: return this.b;
            case 1: return this.c;
            case 2: return this.d;
            case 3: return this.e;
            case 4: return this.h;
            case 5: return this.l;
            case 6: return this.mmu.readByte(this.getHL());
            case 7: return this.a;
        }
        return 0;
    }

    setReg8(index, val) {
        val &= 0xFF;
        switch (index) {
            case 0: this.b = val; break;
            case 1: this.c = val; break;
            case 2: this.d = val; break;
            case 3: this.e = val; break;
            case 4: this.h = val; break;
            case 5: this.l = val; break;
            case 6: this.mmu.writeByte(this.getHL(), val); break;
            case 7: this.a = val; break;
        }
    }

    getReg16(index) {
        switch (index) {
            case 0: return this.getBC();
            case 1: return this.getDE();
            case 2: return this.getHL();
            case 3: return this.sp;
        }
        return 0;
    }

    setReg16(index, val) {
        val &= 0xFFFF;
        switch (index) {
            case 0: this.setBC(val); break;
            case 1: this.setDE(val); break;
            case 2: this.setHL(val); break;
            case 3: this.sp = val; break;
        }
    }

    save() {
        this.flushApu(); // so an APU saved after the CPU is up to date
        return {
            a: this.a,
            f: this.f,
            b: this.b, c: this.c,
            d: this.d, e: this.e,
            h: this.h, l: this.l,
            sp: this.sp,
            pc: this.pc,
            clock: this.clock,
            ime: this.ime,
            halted: this.halted,
            eiPending: this.eiPending,
            haltBug: this.haltBug,
            locked: this.locked,
            justHalted: this.justHalted,
            dmaFrozen: this.dmaFrozen,
            hdmaLatch: this.hdmaLatch, // HALT's HBlank DMA latch still to come (see latchHdma)
            prefetchOp: (this.special & S_PREFETCH) !== 0 ? this.prefetchOp : -1,
            gbaMode: this.gbaMode
        };
    }

    load(data) {
        if (!data) return;
        this.a = data.a & 0xFF;
        this.f = data.f & 0xF0;
        this.b = data.b & 0xFF; this.c = data.c & 0xFF;
        this.d = data.d & 0xFF; this.e = data.e & 0xFF;
        this.h = data.h & 0xFF; this.l = data.l & 0xFF;
        this.sp = data.sp & 0xFFFF;
        this.pc = data.pc & 0xFFFF;
        this.clock = data.clock;
        this.pend = -LOOKAHEAD;
        this.flushed = 0;
        this.apuPend = 0;
        this.ime = !!data.ime;
        this.halted = !!data.halted;
        this.eiPending = !!data.eiPending;
        this.haltBug = !!data.haltBug;
        this.locked = !!data.locked;
        const jh = data.justHalted; // absent in older states: 0; a boolean in older states (true = 2)
        this.justHalted = typeof jh === 'number' ? Math.min(2, Math.max(0, jh | 0)) : (jh ? 2 : 0);
        this.dmaFrozen = !!data.dmaFrozen && this.halted;
        // HALT's HBlank DMA latch still to come; absent in older states: none (as before)
        this.hdmaLatch = !!data.hdmaLatch && this.halted;
        const pf = data.prefetchOp; // absent in older states: none
        if (typeof pf === 'number' && pf >= 0) { this.prefetchOp = pf & 0x1FF; this.special |= S_PREFETCH; }
        this.gbaMode = !!data.gbaMode; // absent in older states: CGB
    }
}

return { SPEED_SWITCH_T, CPU };
})();

// ---- js/mmu.js ----
__modules["mmu"] = (function () {
// Memory management unit: cartridge mappers (none/MBC1/MBC2/MBC3(+MBC30)/MBC5(+rumble) in the
// MMU; MBC6, MBC7, TAMA5, HuC1, HuC-3, Pocket Camera and MMM01 as mapper objects at the end of
// this file), VRAM/WRAM banking, IO dispatch, OAM DMA, CGB HDMA, boot ROM overlay, infrared
// port (FF56 + cartridge IR), battery saves (own and common .sav layouts), savestates.
//
// Host-facing API (all DOM-free; hooks are non-enumerable so they are not savestate fields):
//   loadBootRom(bytes) / startBoot() / bootRomActive / hasBootRom / bootRomKind   boot ROM
//   irOut(cb) / irIn(lightOn)                                                     infrared
//   onRumble(cb)                                                                  MBC5 rumble
//   exportSave() / importSave(bytes) -> {ok, reason}                              common .sav
//   exportBatteryRam() / importBatteryRam(bytes)                                  own persistence
//   cheatWrite(addr, value, bank)                                                 GameShark
//   setTilt(x, y), cameraSource                                                   MBC7 / camera

// ---- OAM DMA buses (see MMU.dmaBusAddr) ----
const BUS_MAIN = 0; // DMG: cartridge and WRAM; CGB: cartridge only
const BUS_RAM = 1;  // CGB: WRAM
const BUS_VRAM = 2;
function dmaBus(addr, cgb) {
    if (addr < 0x8000) return BUS_MAIN;
    if (addr < 0xA000) return BUS_VRAM;
    if (addr < 0xC000) return BUS_MAIN;
    return cgb ? BUS_RAM : BUS_MAIN;
}

// ---- CGB VRAM DMA (HDMA/GDMA) cycle stealing (see MMU.runHdma) ----
const HDMA_SETUP_CPU_T = 4;  // one CPU M-cycle before the first byte
const HDMA_BLOCK_SYS_T = 32; // 16 bytes at 2 bytes per 4 system T-cycles
// An HBlank DMA request is lost while a block is copied (Gambatte Memory::dma acknowledges the
// request after its last byte): up to this many CPU T-cycles after the copy time, counted from the
// stall start, i.e. for the whole stall including its setup M-cycle (HDMA_SETUP_CPU_T). Gambatte
// hdma_transition_halt_late_unhalt_scx1_1, hdma_transition_ei_halt_late_unhalt_scx1_2.
const HDMA_ACK_T = HDMA_SETUP_CPU_T;
// HBlank DMA line level latched by HALT (see MMU.haltHdma)
const HDMA_HALT_LOW = 0;
const HDMA_HALT_HIGH = 1;
const HDMA_HALT_REQ = 2;  // a block was requested but not copied yet
// Requests up to hdmaEarlyT() after HALT are still copied before it; later ones up to 4 T-cycles
// more are withdrawn (HDMA_HALT_REQ). Gambatte: requests up to HALT's opcode fetch / up to
// its prefetch of the next opcode one M-cycle later (the PPU's request is at SameBoy state 33, as Gambatte's).
// In CPU T-cycles: HDMA_HALT_EARLY_DOTS dot(s), i.e. 2 T-cycles in double speed, + 4 for the late end.
const HDMA_HALT_EARLY_DOTS = 0;
// The OAM DMA's tick, CPU T-cycles before the end of the CPU M-cycle in which this core steps it:
// SameBoy GB_write_memory GB_IO_DMA sets dma_cycles_modulo = 2 (see hdmaOamStep).
const OAM_DMA_PHASE = 2;
// Mirrors of ppu.js constants (not exported there) for predicting the PPU's timing (see
// MMU.hdmaPeriodAt, MMU.hdmaReqDueT); keep them equal:
const PPU_HDMA_AFTER_IRQ = 1; // HDMA_AFTER_IRQ: the HBlank DMA request, dots after the mode-0 request
const PPU_LINE_DOTS = 456;    // LINE_DOTS: dots per line
const PPU_MODE2_DOTS = 81;    // MODE2_DOTS: from L to mode 3 in this PPU model
// Leaving HALT: Gambatte's unhalt time (the cc of the next opcode fetch, accessed at the start of
// its M-cycle there, at the end here) is one M-cycle after MMU.unhaltHdma runs (see there).
const WAKE_SAMPLE_T = 4;

// ---- base64 helpers (work in browsers and Node, no Buffer) ----
function u8ToB64(u8) {
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) {
        s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    }
    return btoa(s);
}

function b64ToU8(str) {
    const s = atob(str);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
}

// Accepts base64 string (new format) or plain array / typed array (old format).
function decodeBytes(v) {
    if (v == null) return null;
    if (typeof v === 'string') return b64ToU8(v);
    return Uint8Array.from(v);
}

function copyInto(dst, src) {
    if (!src) return;
    dst.fill(0);
    dst.set(src.length > dst.length ? src.subarray(0, dst.length) : src);
}

// 0x20 (MBC6: SRAM + flash) and 0xFD (TAMA5: RAM + clock) have no battery flag in the header
// but always keep their data.
const BATTERY_TYPES = new Set([0x03, 0x06, 0x09, 0x0D, 0x0F, 0x10, 0x13, 0x1B, 0x1E, 0x20, 0x22, 0xFC, 0xFD, 0xFE, 0xFF]);
const RAM_SIZES = [0, 2048, 8192, 32768, 131072, 65536];
const RTC_TRAILER = 13; // 5 RTC registers + 8 byte ms timestamp (own persistence format)
const RTC_STD_44 = 44;   // common .sav trailer: 10 x u32 (live S M H DL DH, latched S M H DL DH) + u32 unix time
const RTC_STD_48 = 48;   // same with a u64 unix time (BGB / SameBoy / mGBA / VBA-M)

/** Define a non-enumerable field: host-side hooks and derived values are not savestate state. */
function hidden(o, key, value) {
    Object.defineProperty(o, key, { value, writable: true, enumerable: false, configurable: true });
}

// MBC1M multicart detection: 1 MiB ROM whose bank 0x10 carries its own header logo.
function isMbc1Multicart(rom) {
    if (rom.length !== 0x100000) return false;
    // the logo starts CE ED 66 66; blank headers do not count
    if (rom[0x104] !== 0xCE || rom[0x105] !== 0xED || rom[0x106] !== 0x66 || rom[0x107] !== 0x66) return false;
    for (let i = 0x104; i < 0x134; i++) if (rom[0x40000 + i] !== rom[i]) return false;
    return true;
}

class MMU {
    constructor() {
        this.verbose = true;

        this.rom = new Uint8Array(0);
        // Cheats (js/cheats.js CheatSet) or null. Only the CPU-visible ROM reads are patched:
        // the ROM image, header parsing and savestates never see it. Non-enumerable so the
        // "every field is saved" guard in tests/savestate.test.mjs does not count it as state.
        Object.defineProperty(this, 'cheats', { value: null, writable: true, enumerable: false, configurable: true });
        // Boot ROM (see loadBootRom): bytes or null, 'dmg' | 'cgb' | null. The overlay is on while
        // bootRomActive (saved) is true; a write of a non-zero value to FF50 turns it off.
        hidden(this, 'bootRom', null);
        hidden(this, 'bootRomKind', null);
        this.bootRomActive = false;
        // Infrared (see irOut/irIn): host callback, light seen by the sensor, last emitted LED state.
        hidden(this, 'irCb', null);
        hidden(this, 'irLight', false);
        hidden(this, 'irLedOut', false);
        // MBC5 rumble (see onRumble) and MBC30 (MBC3 with 8 RAM banks / 256 ROM banks): from the header.
        hidden(this, 'rumbleCb', null);
        hidden(this, 'rumbleOn', false);
        hidden(this, 'hasRumble', false);
        hidden(this, 'mbc30', false);
        this.romBankCount = 1;
        this.romBankMask = 0;      // bankCount-1 when power of two, else -1
        this.romBank = 1;          // effective switchable ROM bank number (unwrapped)
        this.romBank0Offset = 0;   // byte offset into rom for 0x0000-0x3FFF
        this.romBankOffset = -0x4000; // byte offset for 0x4000-0x7FFF, minus 0x4000

        // MBC state
        this.mbcType = 0; // 0=None, 1=MBC1, 2=MBC2, 3=MBC3, 5=MBC5, others: see MAPPER_MBC_TYPE
        this.mapper = null; // mapper object for MBC7 / HuC1 / HuC-3 / Pocket Camera / MMM01 (below)
        // Host input for the Pocket Camera: a function returning a 128x112 greyscale
        // Uint8Array (0 = black .. 255 = white, row-major), or such an array; null = test pattern.
        this.cameraSource = null;
        this.mbc1Shift = 5; // 4 on MBC1M multicart boards
        this.hasBattery = false;
        this.hasRtc = false;
        this.ramDirty = false;
        this.ramEnabled = false;
        this.ramBank = 0;     // effective RAM bank (MBC3: raw 0-3 / 8-C select)
        this.bankingMode = 0; // MBC1 mode
        this.mbc1Low = 1;     // MBC1 5-bit register
        this.mbc1High = 0;    // MBC1 2-bit register

        // External RAM
        this.eram = new Uint8Array(0);
        this.ramOffset = 0;
        this.ramAddrMask = 0x1FFF;
        this.ramOr = 0;
        this.ramWriteMask = 0xFF;
        this.rtcReg = -1;     // selected RTC register (0-4) or -1 for RAM

        // MBC3 RTC
        this.rtc = new Uint8Array(5);        // S, M, H, DL, DH (live, as of rtcLast)
        this.rtcLatched = new Uint8Array(5);
        this.rtcLatchState = 0xFF;
        this.rtcLast = 0;                    // ms timestamp the live registers correspond to
        this.rtcSub = 0;                     // ms elapsed in the current RTC second (prescaler)
        this.now = () => Date.now();         // injectable clock (ms; fractions are honoured)

        // VRAM / WRAM
        this.vram = new Uint8Array(16384);
        this.vramBank = 0;
        this.vramOffset = -0x8000;
        this.wram = new Uint8Array(32768);
        this.wramBank = 1;
        this.wramOffset = 4096 - 0xD000;

        this.hram = new Uint8Array(127);
        this.io = new Uint8Array(128);
        this.oam = new Uint8Array(160);
        this.extraOam = new Uint8Array(0x48); // CGB-C RAM in the unusable area FEA0-FEFF (extraOamIndex)

        this.opri = 0; // FF6C Object Priority Mode
        this.ie = 0;

        this.ppu = null;
        this.ppuBlocks = false;
        this.ioHandler = null;
        this.apu = null;

        this.cgbMode = false;     // cartridge uses CGB features (header flag 0x80/0xC0)
        this.cgbHardware = false; // running on CGB hardware (superset of cgbMode; DMG carts run in compatibility mode)
        this.sgbModel = '';       // 'sgb' | 'sgb2': the SNES cartridge's Super Game Boy CPU (a DMG-class machine, never in CGB mode)
        this.vbk = 0;
        this.svbk = 0;

        this.hdma1 = 0; this.hdma2 = 0;
        this.hdma3 = 0; this.hdma4 = 0;
        this.hdma5 = 0xFF;
        this.hdmaActive = false;
        this.hdmaRun = false;   // a VRAM DMA transfer is due at the end of the current instruction
        this.hdmaSource = 0;
        this.hdmaDest = 0x8000;
        this.hdmaLength = 0;
        this.hdmaHalt = 0;      // HDMA line level when the CPU halted (HDMA_HALT_*, see haltHdma)
        this.hdmaHaltT = 0;     // ppuT() when HALT executed
        this.hdmaDropLy = -1;   // line whose coming HBlank DMA request is ignored (see hdmaDropBefore)
        this.hdmaStall = 0;     // CPU T-cycles of the running VRAM DMA still to come (see CPU.stepDmaPpu)
        this.hdmaOam = null;    // the running copy's bytes while an OAM DMA runs too (see hdmaOamStep)
        this.hdmaBusy = false;  // the PPU is being clocked through a VRAM DMA transfer

        // OAM DMA (FF46), stepped per M-cycle by stepDma()
        this.dmaState = 0;      // 0 = idle (fast check for the CPU), 1 = starting and/or transferring
        this.dmaStart = 0;      // M-cycles until a requested transfer starts (0 = none requested)
        this.dmaPendingSrc = 0; // source of the requested transfer
        this.dmaActive = false; // a transfer owns OAM: CPU reads FF, writes are ignored
        this.dmaSrc = 0;        // source base of the running transfer
        this.dmaIndex = 0;      // bytes copied by the running transfer (0..160)
    }

    attachPPU(ppu) {
        this.ppu = ppu;
        // PPU-mode VRAM/OAM access blocking (absent on simple test doubles)
        this.ppuBlocks = !!ppu && typeof ppu.vramBlocked === 'function';
    }
    attachIO(io) { this.ioHandler = io; }

    // The console: '' (a Game Boy / Color, as the cartridge header says) or 'sgb' / 'sgb2' (never in CGB mode).
    setSgbModel(model) {
        this.sgbModel = model === 'sgb' || model === 'sgb2' ? model : '';
        if (!this.rom) return;
        const flag = this.rom[mmm01HeaderBase(this.rom) + 0x143];
        this.cgbMode = !this.sgbModel && (flag === 0x80 || flag === 0xC0);
        this.cgbHardware = this.cgbMode;
    }
    attachAPU(apu) { this.apu = apu; apu.mmu = this; }

    // ------------------------------------------------------------------
    // ROM loading
    // ------------------------------------------------------------------
    loadRom(romData) {
        this.rom = romData;
        // MMM01 multicarts boot the menu in the last 32 KiB, which carries the real header
        const hdr = mmm01HeaderBase(romData);
        this.cgbMode = !this.sgbModel && (this.rom[hdr + 0x143] === 0x80 || this.rom[hdr + 0x143] === 0xC0);
        this.cgbHardware = this.cgbMode;

        const type = this.rom[hdr + 0x147] | 0;
        this.mapper = createMapper(type, this);
        if (type >= 0x01 && type <= 0x03) this.mbcType = 1;
        else if (type === 0x05 || type === 0x06) this.mbcType = 2;
        else if (type >= 0x0F && type <= 0x13) this.mbcType = 3;
        else if (type >= 0x19 && type <= 0x1E) this.mbcType = 5;
        else if (this.mapper) this.mbcType = MAPPER_MBC_TYPE[type];
        else this.mbcType = 0;

        this.hasBattery = BATTERY_TYPES.has(type);
        this.hasRtc = type === 0x0F || type === 0x10;
        this.hasRumble = type >= 0x1C && type <= 0x1E; // MBC5+RUMBLE: bit 3 of the RAM bank register
        // MBC1M multicart (1 MiB, a second Nintendo logo at the start of bank 0x10): the
        // board wires only 4 bits of the low bank register, and the 2-bit register is bits 4-5.
        this.mbc1Shift = (this.mbcType === 1 && isMbc1Multicart(this.rom)) ? 4 : 5;

        // ROM geometry
        this.romBankCount = Math.max(1, Math.ceil(romData.length / 16384));
        const n = this.romBankCount;
        this.romBankMask = (n & (n - 1)) === 0 ? n - 1 : -1;

        // External RAM size from header
        let ramSize;
        if (this.mbcType === 2) ramSize = 512;
        else {
            const code = this.rom[hdr + 0x149] | 0;
            ramSize = code < RAM_SIZES.length ? RAM_SIZES[code] : 32768;
        }
        if (this.mapper) ramSize = this.mapper.ramSize(ramSize);
        this.ramSizeExpected = ramSize;
        this.eram = new Uint8Array(ramSize);
        // MBC30 (Pocket Monsters Crystal): MBC3 wired for 256 ROM banks and 8 RAM banks
        this.mbc30 = this.mbcType === 3 && (this.romBankCount > 128 || ramSize > 32768);
        if (this.mapper) this.mapper.reset();

        this.rtc.fill(0);
        this.rtcLatched.fill(0);
        this.rtcLast = this.now();
        this.rtcSub = 0;
        this.ramDirty = false;
        this.powerOnState();
        // Without a boot ROM the machine starts at 0100 in the state the boot ROM leaves behind:
        // IF reads E1 (VBlank request pending). With one, everything is power-on (startBoot()).
        this.bootRomActive = this.bootRom !== null;
        this.io[0x0F] = this.bootRomActive ? 0x00 : 0x01;

        if (this.verbose) {
            console.log(`Loading ROM size: ${romData.length} bytes, CGB: ${this.cgbMode}, MBC: ${this.mbcType} (Type 0x${type.toString(16)}), RAM: ${ramSize}, battery: ${this.hasBattery}`);
        }
    }

    /**
     * CGB work RAM has no defined power-on contents: the chips come up with noise (BullyGB's InitRAMTest
     * fails an emulator whose WRAM holds nothing but $00 / $FF; SameBoy reset_ram fills it with random
     * bytes). A fixed-seed xorshift32 keeps runs repeatable. DMG work RAM: see dmgWram.
     */
    randomizeWram() {
        let x = 0x2545F491;
        const w = this.wram;
        for (let i = 0; i < w.length; i++) {
            x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
            w[i] = (x >>> 11) & 0xFF;
        }
    }

    /**
     * DMG work RAM powers up biased by address bit 8: mostly set bits where it is 0, mostly clear
     * bits where it is 1 (SameBoy reset_ram, DMG-B: random | random / random & random). Taken at its
     * limit, $FF / $00: Gambatte oamdma_srcFE00_busyread* and _readFE00 (OAM DMA from $FE00/$FF00 reads
     * $DE00/$DF00 through the echo; Gambatte's DMG WRAM dump, setInitialDmgWram, has $FF / $00 there).
     */
    dmgWram() {
        const w = this.wram;
        for (let i = 0; i < w.length; i++) w[i] = i & 0x100 ? 0x00 : 0xFF;
    }

    /** Power-on values of the mapper registers and all memory except ROM, cartridge RAM and the RTC. */
    powerOnState() {
        this.ramEnabled = false;
        this.ramBank = 0;
        this.bankingMode = 0;
        this.mbc1Low = 1;
        this.mbc1High = 0;
        this.mbc2Bank = 1;
        this.romBank = 1;
        this.rtcReg = -1;
        this.rtcLatchState = 0xFF;
        if (this.mapper) this.mapper.load(undefined);
        this.setRumble(false);

        // Clear memory to prevent artifacts from previous games
        this.vram.fill(0);
        this.oam.fill(0);
        this.extraOam.fill(0);
        this.wram.fill(0);
        this.wramPristine = true; // CPU.reset() fills it with noise on CGB hardware (randomizeWram)
        this.hram.fill(0);
        this.io.fill(0);

        this.vramBank = 0;
        this.vbk = 0;
        this.wramBank = 1;
        this.svbk = 0;
        this.ie = 0;
        this.opri = 0;

        // HDMA
        this.hdma1 = 0; this.hdma2 = 0;
        this.hdma3 = 0; this.hdma4 = 0;
        this.hdma5 = 0xFF;
        this.hdmaActive = false;
        this.hdmaRun = false;
        this.hdmaSource = 0;
        this.hdmaDest = 0x8000;
        this.hdmaLength = 0;
        this.hdmaHalt = 0;      // HDMA line level when the CPU halted (HDMA_HALT_*, see haltHdma)
        this.hdmaHaltT = 0;     // ppuT() when HALT executed
        this.hdmaDropLy = -1;   // line whose coming HBlank DMA request is ignored (see hdmaDropBefore)
        this.hdmaStall = 0;     // CPU T-cycles of the running VRAM DMA still to come (see CPU.stepDmaPpu)
        this.hdmaOam = null;    // the running copy's bytes while an OAM DMA runs too (see hdmaOamStep)
        this.hdmaBusy = false;  // the PPU is being clocked through a VRAM DMA transfer
        this.resetDma();

        this.updateBanks();
        this.irLedRecompute();
    }

    // ------------------------------------------------------------------
    // Boot ROM
    // ------------------------------------------------------------------
    // The boot ROM is mapped over the cartridge until a non-zero write to FF50: a 256 byte DMG
    // image covers 0000-00FF; a 2304 byte CGB image covers 0000-00FF and 0200-08FF (the
    // cartridge header at 0100-01FF stays visible, the boot ROM reads it). No boot ROM is
    // shipped; the host loads one the user supplies.

    get hasBootRom() { return this.bootRom !== null; }

    /**
     * Install a boot ROM image (Uint8Array / ArrayBuffer / array), or null to remove it.
     * 256 bytes = DMG/MGB/SGB, 2304 bytes = CGB/AGB. Returns { ok, kind?, reason? }.
     * Takes effect at the next loadRom() or startBoot() (it does not touch a running game).
     */
    loadBootRom(bytes) {
        if (bytes === null || bytes === undefined) {
            this.bootRom = null; this.bootRomKind = null; this.bootRomActive = false;
            return { ok: true, kind: null };
        }
        const u8 = bytes instanceof Uint8Array ? bytes : (bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : Uint8Array.from(bytes));
        if (u8.length !== 256 && u8.length !== 2304) {
            return { ok: false, reason: 'Boot ROM must be 256 bytes (DMG) or 2304 bytes (CGB), got ' + u8.length };
        }
        this.bootRom = u8.slice();
        this.bootRomKind = u8.length === 256 ? 'dmg' : 'cgb';
        return { ok: true, kind: this.bootRomKind };
    }

    /**
     * Cold start for the reset path: when a boot ROM is installed, map it over the cartridge and
     * put the MMU in power-on state (mapper registers, WRAM/VRAM/OAM/HRAM, all IO and IF = 0,
     * HDMA/DMA idle; cartridge RAM and the RTC are kept). Returns true when the machine must
     * now start at PC=0 in power-on state (see bootRomActive); false = classic post-boot start.
     */
    startBoot() {
        if (this.bootRom === null) { this.bootRomActive = false; return false; }
        this.powerOnState();
        this.bootRomActive = true;
        return true;
    }

    /** Byte of the boot ROM visible at addr (< 0x4000), or -1 when the cartridge shows through. */
    bootByte(addr) {
        const b = this.bootRom;
        return (addr < 0x100 || (addr >= 0x200 && addr < b.length)) ? b[addr] : -1;
    }

    // ------------------------------------------------------------------
    // Bank offset caches
    // ------------------------------------------------------------------
    wrapRomBank(bank) {
        return this.romBankMask >= 0 ? (bank & this.romBankMask) : (bank % this.romBankCount);
    }

    /** Recompute every cached offset from the banking registers. */
    updateBanks() {
        let bank0 = 0;
        switch (this.mbcType) {
            case 1: {
                if (this.mbc1Low === 0) this.mbc1Low = 1;
                const sh = this.mbc1Shift;
                this.romBank = (this.mbc1High << sh) | (this.mbc1Low & ((1 << sh) - 1));
                if (this.bankingMode) {
                    bank0 = this.mbc1High << sh;
                    this.ramBank = this.mbc1High;
                } else {
                    this.ramBank = 0;
                }
                break;
            }
            case 2: this.romBank = this.mbc2Bank || 1; break;
            case 0: this.romBank = 1; break;
            case 3: case 5: break; // MBC3/MBC5: romBank set directly by register writes
            default:
                if (this.mapper !== null) { bank0 = this.mapper.bank0(); this.romBank = this.mapper.romBank(); }
                break;
        }
        this.romBank0Offset = this.wrapRomBank(bank0) * 16384;
        this.romBankOffset = this.wrapRomBank(this.romBank) * 16384 - 0x4000;
        // mappers whose 4000-7FFF windows are not one 16 KiB bank (MBC6) supply the offset of
        // the contiguous case, or one that points outside the ROM so reads take readRom()
        if (this.mapper !== null && this.mapper.romOffset !== undefined) this.romBankOffset = this.mapper.romOffset();

        // External RAM geometry
        const size = this.eram.length;
        if (this.mbcType === 2) {
            this.ramAddrMask = 0x1FF; this.ramOr = 0xF0; this.ramWriteMask = 0x0F;
        } else {
            this.ramAddrMask = size > 0 && size < 8192 ? size - 1 : 0x1FFF;
            this.ramOr = 0; this.ramWriteMask = 0xFF;
        }
        const ramBanks = Math.ceil(size / 8192);
        if (this.mbcType === 3 && this.ramBank >= 8) {
            this.rtcReg = this.ramBank <= 0x0C ? this.ramBank - 8 : -1;
            this.ramOffset = 0;
        } else {
            this.rtcReg = -1;
            const rb = this.hasRumble ? this.ramBank & 7 : this.ramBank; // bit 3 drives the motor
            this.ramOffset = ramBanks > 0 ? (rb % ramBanks) * 8192 : 0;
        }

        this.vramOffset = this.vramBank * 8192 - 0x8000;
        this.wramOffset = (this.wramBank === 0 ? 1 : this.wramBank) * 4096 - 0xD000;
    }

    // ------------------------------------------------------------------
    // Reads
    // ------------------------------------------------------------------
    readByte(addr) {
        if (addr < 0x4000) {
            if (this.bootRomActive) { const b = this.bootByte(addr); if (b >= 0) return b; }
            const v = this.rom[this.romBank0Offset + addr];
            if (this.cheats !== null && this.cheats.hasRomPatches) return this.cheats.romPatch(addr, v === undefined ? 0xFF : v);
            return v === undefined ? 0xFF : v;
        }
        if (addr < 0x8000) {
            const v = this.rom[this.romBankOffset + addr];
            if (v === undefined) return this.romMiss(addr);
            if (this.cheats !== null && this.cheats.hasRomPatches) return this.cheats.romPatch(addr, v);
            return v;
        }
        if (addr < 0xA000) {
            if (this.ppuBlocks && this.ppu.vramBlocked()) return 0xFF;
            return this.vram[this.vramOffset + addr];
        }
        if (addr < 0xC000) return this.readExtRam(addr);
        if (addr < 0xD000) return this.wram[addr - 0xC000];
        if (addr < 0xE000) return this.wram[this.wramOffset + addr];
        if (addr < 0xFE00) { // Echo RAM
            if (addr < 0xF000) return this.wram[addr - 0xE000];
            return this.wram[this.wramOffset + addr - 0x2000];
        }
        if (addr < 0xFF00) {
            // OAM and the unusable area FEA0-FEFF answer like OAM: FF while an OAM DMA owns it
            // or the PPU blocks it (Gambatte Memory::nontrivial_read; SameBoy read_high_memory;
            // Gambatte oamdma_src*_busypopFE9F / busypopFEFF on DMG-08 and CGB-04C).
            if (this.dmaActive || (this.ppuBlocks && this.ppu.oamBlocked())) return 0xFF;
            if (addr < 0xFEA0) return this.oam[addr - 0xFE00];
            return this.readUnusable(addr);
        }
        if (addr < 0xFF80) return this.readIO(addr);
        if (addr < 0xFFFF) return this.hram[addr - 0xFF80];
        if (addr === 0xFFFF) return this.ie;
        return 0;
    }

    // Unusable area FEA0-FEFF (when OAM is accessible). DMG: reads 00, writes do nothing. CGB
    // revision C (and older): 24 bytes of RAM, address bits 3-4 ignored (Gambatte ioamhram_[p & 0xE7]
    // on its CGB-04C; SameBoy GB_read_oam / write_oam for CGB 0-C). Later revisions (D/E, modelled
    // as E here): no storage, reads give the high nibble twice (SameBoy CGB_E / AGB).
    extraOamIndex(addr) {
        return this.cgbHardware && this.ppu !== null && this.ppu.cgbRevision === 'C' ? (addr & 0xE7) - 0xA0 : -1;
    }

    readUnusable(addr) {
        if (!this.cgbHardware) return 0;
        const i = this.extraOamIndex(addr);
        return i >= 0 ? this.extraOam[i] : (addr & 0xF0) | ((addr >> 4) & 0x0F);
    }

    /** 4000-7FFF read that fell outside the ROM image: open bus, or a mapper window (MBC6 flash). */
    romMiss(addr) {
        const m = this.mapper;
        const v = m !== null && m.readRom !== undefined ? m.readRom(addr) : 0xFF;
        return this.cheats !== null && this.cheats.hasRomPatches ? this.cheats.romPatch(addr, v) : v;
    }

    readExtRam(addr) {
        if (this.mapper !== null) return this.mapper.readRam(addr);
        if (!this.ramEnabled) return 0xFF;
        if (this.rtcReg >= 0) return this.rtcLatched[this.rtcReg];
        const v = this.eram[this.ramOffset + (addr & this.ramAddrMask)];
        return v === undefined ? 0xFF : (v | this.ramOr);
    }

    readIO(addr) {
        if (addr === 0xFF0F) return this.io[0x0F] | 0xE0;
        if (addr === 0xFF46) return this.io[0x46]; // last value written to OAM DMA
        if ((addr >= 0xFF40 && addr <= 0xFF4B) || (addr >= 0xFF68 && addr <= 0xFF6B)) {
            if (addr >= 0xFF68 && !this.cgbHardware) return 0xFF; // CGB palettes
            // Palette data is not readable while the console is in DMG compatibility mode.
            if ((addr === 0xFF69 || addr === 0xFF6B) && !this.cgbMode) return 0xFF;
            // BCPS/OCPS: bit 6 is unused and reads 1.
            if ((addr === 0xFF68 || addr === 0xFF6A) && this.ppu) return this.ppu.readByte(addr) | 0x40;
            if (this.ppu) return this.ppu.readByte(addr);
            return this.io[addr & 0x7F];
        }
        if (addr >= 0xFF10 && addr <= 0xFF3F) {
            if (this.apu) return this.apu.readByte(addr);
            return this.io[addr & 0x7F];
        }
        if (addr === 0xFF4D) { // KEY1 exists on CGB only
            if (!this.cgbMode) return 0xFF; // KEY1 is locked out in DMG compatibility mode
            if (this.ioHandler) return this.ioHandler.readByte(addr);
            return this.io[0x4D];
        }
        if (addr <= 0xFF07) { // joypad, serial (FF01/FF02), DIV/TIMA/TMA/TAC
            if (this.ioHandler) return this.ioHandler.readByte(addr);
            return this.io[addr & 0x7F];
        }
        switch (addr) {
            case 0xFF4F: return this.cgbHardware ? (this.vbk | 0xFE) : 0xFF;
            case 0xFF70: return this.cgbMode ? (this.svbk | 0xF8) : 0xFF;
            case 0xFF55: return this.cgbHardware ? this.hdma5 : 0xFF;
            case 0xFF6C: return this.cgbHardware ? (this.opri | 0xFE) : 0xFF;
            case 0xFF51: case 0xFF52: case 0xFF53: case 0xFF54: return 0xFF; // write-only
            case 0xFF4C: case 0xFF4E: case 0xFF50: case 0xFF71:
                return 0xFF;
            // CGB-only registers (all read FF on DMG)
            case 0xFF56: { // RP: bit 1 = 0 while the sensor sees light (needs read enable 3 in bits 6-7)
                if (!this.cgbMode) return 0xFF;
                const v = this.io[0x56];
                // AGB: no IR port, bit 1 never reports light (SameBoy GB_IO_RP read `model <= GB_MODEL_CGB_E`, ir_run;
                // Gambatte memory.cpp FF56 !agbFlag_; Pan Docs "FF56 - RP": "the GBA does not include an infra-red port")
                const seen = (v & 0xC0) === 0xC0 && (this.irLight || (v & 1) !== 0) && !this.agbHardware(); // own LED is seen too
                return (v & 0xC1) | (seen ? 0x3C : 0x3E);
            }
            case 0xFF72: case 0xFF73: return this.cgbHardware ? this.io[addr & 0x7F] : 0xFF;
            case 0xFF74: return this.cgbMode ? this.io[0x74] : 0xFF; // only accessible in CGB mode
            case 0xFF75: return this.cgbHardware ? (this.io[0x75] | 0x8F) : 0xFF;
            case 0xFF76: case 0xFF77: // PCM12/PCM34: channel digital outputs (read-only, CGB hardware)
                if (!this.cgbHardware) return 0xFF;
                return this.apu ? this.apu.readPcm(addr) : 0x00;
        }
        if ((addr >= 0xFF08 && addr <= 0xFF0E) ||
            (addr >= 0xFF57 && addr <= 0xFF67) ||
            (addr >= 0xFF6D && addr <= 0xFF6F) ||
            addr >= 0xFF78) return 0xFF;
        return this.io[addr & 0x7F];
    }

    // ------------------------------------------------------------------
    // Writes
    // ------------------------------------------------------------------
    writeByte(addr, val) {
        if (addr < 0x8000) { this.handleMBC(addr, val); return; }
        if (addr < 0xA000) {
            if (this.ppuBlocks && this.ppu.vramWriteBlocked()) return;
            this.vram[this.vramOffset + addr] = val;
            return;
        }
        if (addr < 0xC000) { this.writeExtRam(addr, val); return; }
        if (addr < 0xD000) { this.wram[addr - 0xC000] = val; return; }
        if (addr < 0xE000) { this.wram[this.wramOffset + addr] = val; return; }
        if (addr < 0xFE00) { // Echo RAM
            if (addr < 0xF000) this.wram[addr - 0xE000] = val;
            else this.wram[this.wramOffset + addr - 0x2000] = val;
            return;
        }
        if (addr < 0xFF00) {
            if (this.dmaActive || (this.ppuBlocks && this.ppu.oamWriteBlocked())) return;
            if (addr < 0xFEA0) this.oam[addr - 0xFE00] = val;
            else if (this.extraOamIndex(addr) >= 0) this.extraOam[this.extraOamIndex(addr)] = val;
            return;
        }
        if (addr < 0xFF80) { this.writeIO(addr, val); return; }
        if (addr < 0xFFFF) { this.hram[addr - 0xFF80] = val; return; }
        if (addr === 0xFFFF) this.ie = val;
    }

    writeExtRam(addr, val) {
        if (this.mapper !== null) { this.mapper.writeRam(addr, val); return; }
        if (!this.ramEnabled) return;
        if (this.rtcReg >= 0) {
            this.writeRtc(this.rtcReg, val);
            this.ramDirty = true;
            return;
        }
        const idx = this.ramOffset + (addr & this.ramAddrMask);
        if (idx < this.eram.length) {
            this.eram[idx] = val & this.ramWriteMask;
            this.ramDirty = true;
        }
    }

    writeIO(addr, val) {
        if (addr === 0xFF46) { this.startOamDma(val); return; }
        if (addr === 0xFF50) { if (val !== 0 && this.bootRomActive) { this.bootRomActive = false; if (this.ioHandler) this.ioHandler.bootLocked(this.io[0x4C]); } this.io[0x50] = val; return; }
        if (addr === 0xFF56) { // RP infrared port (CGB mode only)
            if (this.cgbMode) { this.io[0x56] = val & 0xC1; this.irLedRecompute(); }
            return;
        }

        if (this.cgbHardware) {
            switch (addr) {
                case 0xFF4F: this.vbk = val & 1; this.vramBank = this.vbk; this.vramOffset = this.vramBank * 8192 - 0x8000; return;
                case 0xFF70: {
                    if (!this.cgbMode) return; // WRAM banking is locked in DMG compatibility mode
                    this.svbk = val & 7;
                    this.wramBank = this.svbk === 0 ? 1 : this.svbk;
                    this.wramOffset = this.wramBank * 4096 - 0xD000;
                    return;
                }
                case 0xFF51: case 0xFF52: case 0xFF53: case 0xFF54: case 0xFF55:
                    if (!this.cgbMode) return; // VRAM DMA is locked in DMG compatibility mode
                    break;
                case 0xFF6C: if (!this.cgbMode) return; break; // OPRI is locked in compatibility mode
            }
            switch (addr) {
                case 0xFF51: case 0xFF52: case 0xFF53: case 0xFF54: this.writeHdmaReg(addr, val); return;
                case 0xFF55: this.startHDMA(val); return;
                case 0xFF6C: this.opri = val & 1; return;
            }
        }

        if (addr === 0xFF0F) { this.io[0x0F] = val; return; }

        if ((addr >= 0xFF40 && addr <= 0xFF4B) || (addr >= 0xFF68 && addr <= 0xFF6B)) {
            if (addr === 0xFF40 && !(val & 0x80) && this.hdmaActive) this.hdmaLcdOff();
            if (this.ppu) { this.ppu.writeByte(addr, val); return; }
        } else if (addr >= 0xFF10 && addr <= 0xFF3F) {
            if (this.apu) { this.apu.writeByte(addr, val); return; }
        } else if (addr <= 0xFF07 || addr === 0xFF4D) {
            if (addr === 0xFF4D && !this.cgbMode) return; // KEY1 exists on CGB only
            if (this.ioHandler) { this.ioHandler.writeByte(addr, val); return; }
        }

        this.io[addr & 0x7F] = val;
    }

    // ------------------------------------------------------------------
    // Mappers
    // ------------------------------------------------------------------
    handleMBC(addr, val) {
        switch (this.mbcType) {
            case 1: // MBC1
                if (addr < 0x2000) {
                    this.ramEnabled = (val & 0x0F) === 0x0A;
                } else if (addr < 0x4000) {
                    this.mbc1Low = (val & 0x1F) || 1;
                    this.updateBanks();
                } else if (addr < 0x6000) {
                    this.mbc1High = val & 0x03;
                    this.updateBanks();
                } else {
                    this.bankingMode = val & 1;
                    this.updateBanks();
                }
                break;

            case 2: // MBC2: bit 8 of the address selects the register
                if (addr >= 0x4000) break;
                if (addr & 0x100) {
                    this.mbc2Bank = (val & 0x0F) || 1;
                    this.updateBanks();
                } else {
                    this.ramEnabled = (val & 0x0F) === 0x0A;
                }
                break;

            case 3: // MBC3
                if (addr < 0x2000) {
                    this.ramEnabled = (val & 0x0F) === 0x0A;
                } else if (addr < 0x4000) {
                    this.romBank = (val & (this.mbc30 ? 0xFF : 0x7F)) || 1;
                    this.updateBanks();
                } else if (addr < 0x6000) {
                    if (val <= (this.mbc30 ? 0x07 : 0x03) || (val >= 0x08 && val <= 0x0C)) {
                        this.ramBank = val;
                        this.updateBanks();
                    }
                } else {
                    // Latch: write 0 then 1
                    if (this.rtcLatchState === 0 && val === 1) this.latchRtc();
                    this.rtcLatchState = val;
                }
                break;

            case 5: // MBC5
                if (addr < 0x2000) {
                    this.ramEnabled = (val & 0x0F) === 0x0A;
                } else if (addr < 0x3000) {
                    this.romBank = (this.romBank & 0x100) | (val & 0xFF);
                    this.updateBanks();
                } else if (addr < 0x4000) {
                    this.romBank = (this.romBank & 0xFF) | ((val & 1) << 8);
                    this.updateBanks();
                } else if (addr < 0x6000) {
                    this.ramBank = val & 0x0F;
                    this.updateBanks();
                    if (this.hasRumble) this.setRumble((val & 8) !== 0);
                }
                break;

            default: // ROM only: ignore; mapper objects handle their own registers
                if (this.mapper !== null) this.mapper.writeRom(addr, val);
                break;
        }
    }

    // ------------------------------------------------------------------
    // Rumble (MBC5+RUMBLE carts, header types 1C-1E): bit 3 of the 4000-5FFF register drives the
    // motor (the RAM bank then only has 3 bits). Host API: onRumble(cb), cb(motorOn: boolean)
    // is called whenever the motor state changes (and with false at power-on/loadRom if it was on).
    // ------------------------------------------------------------------
    onRumble(cb) { this.rumbleCb = typeof cb === 'function' ? cb : null; }

    setRumble(on) {
        if (on === this.rumbleOn) return;
        this.rumbleOn = on;
        if (this.rumbleCb !== null) this.rumbleCb(on);
    }

    // ------------------------------------------------------------------
    // Infrared. Two sources: the CGB port RP (FF56: bit 0 LED, bits 6-7 read enable, bit 1 = 0
    // while light is seen) and the IR LED of HuC1 / HuC-3 carts (mapper.irLed). Host API:
    //   irOut(cb)      cb(ledOn: boolean) is called whenever the emitted light changes
    //                  (LED of the port or of the cartridge, whichever is on).
    //   irIn(lightOn)  set whether the sensor sees light from outside (another emulator's
    //                  LED, a remote); read by FF56 bit 1 and by the HuC1 / HuC-3 IR registers.
    // Two linked emulators: a.irOut(on => b.irIn(on)); b.irOut(on => a.irIn(on)).
    // Not modelled: the sensor's signal fade and its "dark/ambient/bright" read-enable quirk.
    // ------------------------------------------------------------------
    irOut(cb) { this.irCb = typeof cb === 'function' ? cb : null; }

    irIn(lightOn) { this.irLight = !!lightOn; }

    /** CGB hardware that is a Game Boy Advance (the AGB switch cpu.gbaMode). */
    agbHardware() {
        const io = this.ioHandler;
        return this.cgbHardware && !!(io && io.cpu && io.cpu.gbaMode);
    }

    /** Re-evaluate the emitted light after FF56 / mapper / state changes and notify the host. */
    irLedRecompute() {
        // AGB: FF56 drives no LED (Gambatte memory.cpp FF56 write: setIrSignal only if !agbFlag_)
        const on = (this.cgbMode && (this.io[0x56] & 1) !== 0 && !this.agbHardware()) || (this.mapper !== null && this.mapper.irLed === 1);
        if (on === this.irLedOut) return;
        this.irLedOut = on;
        if (this.irCb !== null) this.irCb(on);
    }

    /**
     * MBC7 accelerometer input (host side, not saved): x -1 (tilted left) .. +1 (right),
     * y -1 (tilted up / away) .. +1 (down / towards the player), in units of 1 g.
     * Ignored for other cartridges. The game sees the value at its next latch.
     */
    setTilt(x, y) {
        if (this.mapper !== null && typeof this.mapper.setTilt === 'function') this.mapper.setTilt(x, y);
    }

    // ------------------------------------------------------------------
    // MBC3 real time clock
    // ------------------------------------------------------------------
    // The registers are plain counters of their bit width (S/M 6 bits, H 5 bits, day 9 bits):
    // values written out of the normal range are kept and count on; a register carries into
    // the next one only when it reaches 60/60/24, and wraps to 0 without a carry when it
    // overflows its bit width. `rtcSub` is the sub-second prescaler (ms into the current
    // second): it is cleared by writes to the seconds register and frozen while halted.

    /** Advance the live RTC registers to the current time. */
    rtcSync() {
        const now = this.now();
        const dt = now - this.rtcLast;
        this.rtcLast = now;
        if (!(dt > 0) || (this.rtc[4] & 0x40)) return; // clock went back / halted: nothing counts
        const sub = this.rtcSub + dt;
        if (sub < 1000) { this.rtcSub = sub; return; }
        const ticks = Math.floor(sub / 1000);
        this.rtcSub = sub - ticks * 1000;
        this.rtcAdvance(ticks);
    }

    /** One RTC tick (one second). */
    rtcTick() {
        const r = this.rtc;
        r[0] = (r[0] + 1) & 63; if (r[0] !== 60) return; r[0] = 0;
        r[1] = (r[1] + 1) & 63; if (r[1] !== 60) return; r[1] = 0;
        r[2] = (r[2] + 1) & 31; if (r[2] !== 24) return; r[2] = 0;
        let day = (r[3] | ((r[4] & 1) << 8)) + 1;
        if (day > 511) { day = 0; r[4] |= 0x80; }
        r[3] = day & 0xFF;
        r[4] = (r[4] & 0xFE) | (day >> 8);
    }

    /** Advance by `n` seconds (tick by tick while a register is out of range, then arithmetic). */
    rtcAdvance(n) {
        const r = this.rtc;
        while (n > 0 && (r[0] >= 60 || r[1] >= 60 || r[2] >= 24)) { this.rtcTick(); n--; }
        if (n <= 0) return;
        const day = r[3] | ((r[4] & 1) << 8);
        let total = r[0] + r[1] * 60 + r[2] * 3600 + day * 86400 + n;
        const s = total % 60; total = (total - s) / 60;
        const m = total % 60; total = (total - m) / 60;
        const h = total % 24; total = (total - h) / 24;
        let carry = r[4] & 0x80;
        let d = total;
        if (d > 511) { carry = 0x80; d %= 512; }
        r[0] = s; r[1] = m; r[2] = h; r[3] = d & 0xFF;
        r[4] = (r[4] & 0x40) | carry | ((d >> 8) & 1);
    }

    latchRtc() {
        this.rtcSync();
        this.rtcLatched.set(this.rtc);
    }

    // Writes go to the live counters only; the game sees them after the next latch.
    writeRtc(reg, val) {
        this.rtcSync();
        switch (reg) {
            case 0: this.rtc[0] = val & 63; this.rtcSub = 0; break;
            case 1: this.rtc[1] = val & 63; break;
            case 2: this.rtc[2] = val & 31; break;
            case 3: this.rtc[3] = val & 0xFF; break;
            case 4: this.rtc[4] = val & 0xC1; break;
        }
    }

    // ------------------------------------------------------------------
    // Battery save API
    // ------------------------------------------------------------------
    exportBatteryRam() {
        if (!this.hasBattery) return null;
        const size = this.eram.length;
        // mapper data kept after the RAM (HuC-3 clock), like the MBC3 RTC trailer
        const extra = this.mapper !== null && this.mapper.exportExtra ? this.mapper.exportExtra() : null;
        if (size === 0 && !this.hasRtc && !extra) return null;
        const out = new Uint8Array(size + (this.hasRtc ? RTC_TRAILER : 0) + (extra ? extra.length : 0));
        out.set(this.eram);
        if (extra) out.set(extra, size);
        if (this.hasRtc) {
            this.rtcSync();
            out.set(this.rtc, size);
            const dv = new DataView(out.buffer);
            // the time the current second began, so the prescaler survives (same 13-byte format)
            dv.setFloat64(size + 5, this.rtcLast - this.rtcSub, true);
        }
        return out;
    }

    importBatteryRam(data) {
        if (!data || !data.length) return;
        const u8 = data instanceof Uint8Array ? data : Uint8Array.from(data);
        const size = this.eram.length;
        const n = Math.min(size, u8.length);
        this.eram.fill(0);
        this.eram.set(u8.subarray(0, n));
        if (this.mapper !== null && this.mapper.importExtra && u8.length > size) this.mapper.importExtra(u8.subarray(size));
        const extra = u8.length - size;
        if (this.hasRtc && (extra === RTC_STD_44 || extra === RTC_STD_48)) {
            this.importRtcStd(u8, size, extra);
        } else if (this.hasRtc && u8.length >= size + RTC_TRAILER) {
            this.rtc.set(u8.subarray(size, size + 5));
            this.rtc[0] &= 63; this.rtc[1] &= 63; this.rtc[2] &= 31; this.rtc[4] &= 0xC1;
            const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
            const ts = dv.getFloat64(size + 5, true);
            this.rtcLast = Number.isFinite(ts) && ts > 0 && ts <= this.now() ? ts : this.now();
            this.rtcSub = 0;
            this.rtcSync();
            this.rtcLatched.set(this.rtc);
        }
        this.updateBanks();
    }

    /**
     * Battery RAM in the layout other emulators share (BGB, SameBoy, mGBA, VBA-M): the RAM, then
     * for MBC3+TIMER carts a 48 byte clock trailer = 10 little-endian u32 (live S, M, H, DL, DH,
     * latched S, M, H, DL, DH) and a u64 unix time of the save. Mapper data (HuC-3 clock, TAMA5
     * RTC in the mGBA layout, MBC6 flash after the SRAM) follows the RAM. null when the game keeps
     * nothing. (exportBatteryRam() is the compact own format used for browser persistence.)
     */
    exportSave() {
        if (!this.hasBattery) return null;
        const size = this.eram.length;
        const extra = this.mapper !== null && this.mapper.exportExtra ? this.mapper.exportExtra(true) : null;
        if (size === 0 && !this.hasRtc && !extra) return null;
        const xl = extra ? extra.length : 0;
        const out = new Uint8Array(size + xl + (this.hasRtc ? RTC_STD_48 : 0));
        out.set(this.eram);
        if (extra) out.set(extra, size);
        if (this.hasRtc) {
            this.rtcSync();
            const dv = new DataView(out.buffer);
            const o = size + xl;
            for (let i = 0; i < 5; i++) {
                dv.setUint32(o + i * 4, this.rtc[i], true);
                dv.setUint32(o + 20 + i * 4, this.rtcLatched[i], true);
            }
            const ts = Math.max(0, Math.floor((this.rtcLast - this.rtcSub) / 1000)); // when the current second began
            dv.setUint32(o + 40, ts % 0x100000000, true);
            dv.setUint32(o + 44, Math.floor(ts / 0x100000000), true);
        }
        return out;
    }

    /**
     * Load a .sav: exactly the RAM, or RAM + clock trailer of 44 / 48 bytes (MBC3+TIMER; our own
     * 13 byte trailer is accepted too), or RAM + the mapper data exportSave() writes.
     * Returns { ok: true, rtc: boolean } or { ok: false, reason }. A rejected file changes nothing.
     * On success the battery RAM is marked dirty; the host should persist it and reset the game.
     */
    importSave(bytes) {
        if (!this.hasBattery) return { ok: false, reason: 'This game has no battery save' };
        if (!bytes || bytes.length === undefined) return { ok: false, reason: 'No data' };
        const u8 = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
        const size = this.eram.length;
        const extra = u8.length - size;
        const mapperLens = this.mapper !== null && this.mapper.extraSizes ? this.mapper.extraSizes : [];
        const rtcLens = this.hasRtc ? [RTC_TRAILER, RTC_STD_44, RTC_STD_48] : [];
        if (!(extra === 0 || mapperLens.includes(extra) || rtcLens.includes(extra))) {
            const want = [size, ...mapperLens.map((n) => size + n), ...rtcLens.map((n) => size + n)];
            return { ok: false, reason: 'Wrong save size: ' + u8.length + ' bytes, expected ' + want.join(' / ') };
        }
        if (u8.length === 0) return { ok: true, rtc: false };
        this.importBatteryRam(u8);
        this.ramDirty = true;
        return { ok: true, rtc: rtcLens.includes(extra) };
    }

    /** Clock of a common-layout save (see exportSave): live and latched registers, unix time. */
    importRtcStd(u8, size, extra) {
        const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
        const mask = [63, 63, 31, 0xFF, 0xC1];
        for (let i = 0; i < 5; i++) {
            this.rtc[i] = dv.getUint32(size + i * 4, true) & mask[i];
            this.rtcLatched[i] = dv.getUint32(size + 20 + i * 4, true) & mask[i];
        }
        let ts = dv.getUint32(size + 40, true);
        if (extra === RTC_STD_48) ts += dv.getUint32(size + 44, true) * 0x100000000;
        const now = this.now();
        this.rtcLast = Number.isFinite(ts) && ts > 0 && ts * 1000 <= now ? ts * 1000 : now;
        this.rtcSub = 0;
        this.rtcSync();
    }

    // ------------------------------------------------------------------
    // GameShark RAM writes
    // ------------------------------------------------------------------
    /**
     * Write for a GameShark code (01 BB LL HH style: value, address, bank byte): the bank byte
     * selects the target without touching the game's own banking state.
     *  - A000-BFFF: external RAM bank `bank` (cartridge RAM is written even while disabled)
     *  - D000-DFFF: CGB WRAM bank `bank & 7` (0 = 1); DMG: always bank 1
     *  - everything else, or `bank` undefined: a normal bus write (current banks)
     * Mapper cartridges without a plain RAM window (MBC7, TAMA5, MBC6) fall back to a bus write.
     */
    cheatWrite(addr, value, bank) {
        addr &= 0xFFFF; value &= 0xFF;
        if (bank === undefined || bank === null) { this.writeByte(addr, value); return; }
        if (addr >= 0xA000 && addr < 0xC000) {
            const m = this.mapper;
            if (m !== null) {
                if (m.cheatRam !== undefined) m.cheatRam(addr, value, bank);
                else this.writeByte(addr, value);
                return;
            }
            const size = this.eram.length;
            if (size === 0) return;
            let idx;
            if (size < 8192) idx = addr & this.ramAddrMask;
            else idx = ((bank & 0xFF) % (size >> 13)) * 8192 + (addr & 0x1FFF);
            if (idx < size) { this.eram[idx] = value & this.ramWriteMask; this.ramDirty = true; }
            return;
        }
        if (addr >= 0xD000 && addr < 0xE000) {
            const b = this.cgbMode ? ((bank & 7) || 1) : 1;
            this.wram[b * 4096 + addr - 0xD000] = value;
            return;
        }
        this.writeByte(addr, value);
    }

    // ------------------------------------------------------------------
    readWord(addr) { return this.readByte(addr & 0xFFFF) | (this.readByte((addr + 1) & 0xFFFF) << 8); }
    writeWord(addr, val) { this.writeByte(addr & 0xFFFF, val & 0xFF); this.writeByte((addr + 1) & 0xFFFF, (val >> 8) & 0xFF); }

    // OAM DMA. The write requests a transfer; after one M-cycle of setup it
    // copies one byte per M-cycle for 160 M-cycles, during which OAM belongs
    // to the DMA (CPU reads FF, writes are ignored). OAM is released one
    // M-cycle after the last byte. A new request while a transfer runs lets
    // the old one continue through the setup cycle of the new one. Sources
    // E0-FF read the echo of WRAM (C0-DF).
    startOamDma(value) {
        this.io[0x46] = value & 0xFF;
        this.dmaPendingSrc = (value & 0xFF) << 8;
        this.dmaStart = 2;
        this.dmaState = 1;
    }

    // OAM DMA bus conflicts (SameBoy memory.c is_addr_in_dma_use / GB_read_memory /
    // GB_write_memory; Pan Docs "OAM DMA Transfer": only HRAM is safe during a transfer).
    // Once the transfer copies bytes (not during its setup M-cycle), the DMA drives the
    // address bus it reads from: a CPU access below FE00 that goes over the same bus reaches
    // the address of the byte the DMA read in this M-cycle instead. Buses: DMG - VRAM
    // (8000-9FFF) and everything else; CGB - VRAM, cartridge (0000-7FFF, A000-BFFF) and
    // WRAM (C000-FDFF). Returns the address the CPU access really reaches, or -1 (CGB,
    // cartridge-bus access while the DMA reads E000+: reads give FF, writes are lost).
    // Called by the CPU, after it has synced the DMA to the access's T-cycle.
    dmaBusAddr(addr) {
        if (!this.dmaActive || addr >= 0xFE00) return addr;
        // A new request while a transfer runs (its setup M-cycles): the old transfer goes on, but the
        // bus it occupies is already the new source's (Gambatte FF46 write: oamDmaInitSetup sets the
        // conflict area at once; reads give the byte of the running transfer).
        const src = this.dmaStart !== 0 ? this.dmaPendingSrc : (this.dmaSrc + this.dmaIndex) & 0xFFFF;
        if (src === addr || (src >= 0xE000 && (src & ~0x2000) === addr)) return addr;
        const cgb = this.cgbHardware;
        const busA = dmaBus(addr, cgb), busS = dmaBus(src, cgb);
        let conflict;
        if (cgb && addr >= 0xC000) conflict = busS !== BUS_VRAM;
        else if (cgb && src >= 0xE000) conflict = busA !== BUS_VRAM;
        else conflict = busA === busS;
        if (!conflict) return addr;
        if (cgb && busA === BUS_MAIN && src >= 0xE000) return -1;
        const last = (this.dmaSrc + this.dmaIndex - 1) & 0xFFFF;
        if (cgb && addr >= 0xC000 && (busS !== BUS_RAM || src >= 0xE000)) return (last & 0x1000) | (addr & 0x0FFF) | 0xC000;
        return last >= 0xE000 ? last - 0x2000 : last;
    }

    // CPU write during an OAM DMA. A write that conflicts with the DMA (dmaBusAddr) never
    // reaches its address: the CPU drives its data onto the bus the DMA is copying from, so the
    // byte the DMA writes to OAM in this M-cycle becomes the CPU's (Gambatte memory.cpp
    // nontrivial_write, verified by its oamdma_src*_busypush* hardware tests on DMG-08 / CGB-04C):
    //  - DMG: OAM gets the CPU's byte; with a WRAM source (C0-FF) the two drivers AND.
    //  - CGB, write below C000: OAM gets the CPU's byte, 00 with a VRAM source.
    //  - CGB, write to C000-FDFF while the DMA reads the cartridge, VRAM or E0-FF: the WRAM bus is
    //    free, but the address bits come from the DMA: the byte lands in WRAM at the DMA source's
    //    bit 12 (bank 0 or the switchable bank) | the CPU address's low 12 bits. With a WRAM
    //    source the write is lost.
    //  - CGB, cartridge-bus write while the DMA reads E000+ (dmaBusAddr -1): OAM gets the byte.
    dmaConflictWrite(addr, val) {
        const a = this.dmaBusAddr(addr);
        if (a === addr) { this.writeByte(addr, val); return; }
        if (a < 0) { this.oam[this.dmaIndex - 1] = val; return; } // CGB, cartridge bus while the DMA reads E000+
        const pos = this.dmaIndex - 1;
        const srcHi = this.dmaSrc >> 8;
        if (this.cgbHardware) {
            if (addr < 0xC000) this.oam[pos] = (srcHi >= 0x80 && srcHi < 0xA0) ? 0 : val;
            else if (!(srcHi >= 0xC0 && srcHi < 0xE0)) this.writeByte(a, val);
        } else {
            this.oam[pos] = srcHi >= 0xC0 ? this.oam[pos] & val : val;
        }
    }

    // CPU read during an OAM DMA: dmaBusAddr's address. On CGB a conflicting read of the VRAM bus
    // also clears the byte the DMA writes to OAM in this M-cycle (Gambatte memory.cpp
    // nontrivial_read; oamdma_src8000_busypop9FFF / busyread8000 on CGB-04C).
    dmaConflictRead(addr) {
        const a = this.dmaBusAddr(addr);
        if (a === addr) return this.readByte(addr);
        if (a < 0) return this.oam[this.dmaIndex - 1]; // CGB, cartridge bus while the DMA reads E000+: its FF
        const v = this.readByte(a);
        if (this.cgbHardware && addr >= 0x8000 && addr < 0xA000) this.oam[this.dmaIndex - 1] = 0;
        return v;
    }

    resetDma() {
        this.dmaState = 0;
        this.dmaStart = 0;
        this.dmaPendingSrc = 0;
        this.dmaActive = false;
        this.dmaSrc = 0;
        this.dmaIndex = 0;
    }

    /** Advance OAM DMA by `mcycles` M-cycles (CPU clock). Also runs a pending VRAM DMA. */
    stepDma(mcycles) {
        if (this.hdmaRun) {
            // A VRAM DMA waits for the end of the current instruction (see hdmaRequest()).
            const cpu = this.ioHandler && this.ioHandler.cpu;
            if (!cpu || cpu.pend < 0) this.runHdma();
            if (this.dmaStart === 0 && !this.dmaActive) { this.dmaState = this.hdmaRun || this.hdmaStall > 0 ? 1 : 0; return; }
        }
        this.stepOamDma(mcycles);
    }

    /** OAM DMA only: advance it by `mcycles` M-cycles (one byte at the end of each). */
    stepOamDma(mcycles) {
        while (mcycles-- > 0 && (this.dmaStart > 0 || this.dmaActive)) {
            if (this.dmaStart > 0 && --this.dmaStart === 0) {
                this.dmaSrc = this.dmaPendingSrc;
                this.dmaIndex = 0;
                this.dmaActive = true;
            }
            if (!this.dmaActive) continue;
            const i = this.dmaIndex;
            if (i < 160 && this.hdmaOam !== null && this.hdmaOamStep()) continue;
            if (i < 160) {
                let src = this.dmaSrc + i;
                if (src >= 0xE000) src -= 0x2000;
                // E000-FFFF: the echo of WRAM on DMG; on CGB nothing answers and the DMA copies FF
                // (Gambatte oam_dma_src_invalid, oamdma_srcE000..FF00_* on CGB-04C).
                this.oam[i] = this.cgbHardware && this.dmaSrc >= 0xE000 ? 0xFF : this.readByte(src);
                this.dmaIndex = i + 1;
            } else {
                this.dmaActive = false; // released one M-cycle after the last byte
            }
        }
        if (this.dmaStart === 0 && !this.dmaActive && !this.hdmaRun && this.hdmaStall === 0) this.dmaState = 0;
    }

    // An OAM DMA M-cycle during a VRAM DMA copy (MMU.runHdma): the OAM DMA advances, but the byte
    // OAM receives is the VRAM DMA's, at the VRAM DMA source's low address byte (Gambatte
    // Memory::dma: ioamhram_[src & 0xFF] = data, 'p & 0xE7' for FEA0+ except on the AGB; SameBoy
    // GB_hdma_run: write_oam(hdma_current_src, byte)). Gambatte dma/hdma_transition_oamdma_1,
    // oamdma/oamdmasrcC000_hdmasrc0000. Returns false outside the copy.
    // Which byte (SameBoy): GB_hdma_run advances one byte time (`cycles` = 2 CPU T-cycles, 4 in double
    // speed) before the first byte, so byte i is read (i + 1) byte times after the stall start; in single
    // speed it goes to OAM only with dma_cycles_modulo == 2, i.e. when read 2 T-cycles after an OAM DMA
    // tick, in double speed every byte. The OAM DMA ticks OAM_DMA_PHASE T-cycles off the CPU's M-cycle
    // grid (GB_IO_DMA write: dma_cycles_modulo = 2, kept by the whole M-cycles that follow), so in the
    // M-cycle ending `e` T-cycles into the stall its tick is at t = e - OAM_DMA_PHASE, and the byte that
    // reaches OAM is the first one read after t: j = floor(t / bt) (single speed: the read at t itself
    // comes at modulo 0, the one at t + 2 is written - the second of the M-cycle's two bytes). The
    // index is stall-relative with and without the setup M-cycle (GB_hdma_run is the same after a HALT
    // wake): Gambatte hdma_transition_oamdma_1 (copy at wake), oamdmasrcC000_hdmasrc0000 (with setup).
    hdmaOamStep() {
        const h = this.hdmaOam;
        const e = h.total - this.hdmaStall; // CPU T-cycles of the stall through this M-cycle
        const j = Math.floor((e - OAM_DMA_PHASE) / h.bt);
        if (this.hdmaStall === 0 || j >= h.log.length >> 1) { this.hdmaOam = null; return false; }
        if (e <= 0 || j < 0) return false; // not in the stall yet
        const p = h.log[2 * j], v = h.log[2 * j + 1];
        if (p < 0xA0) this.oam[p] = v;
        else if (!(this.ioHandler && this.ioHandler.cpu && this.ioHandler.cpu.gbaMode)) this.oam[p & 0xE7] = v;
        this.dmaIndex++;
        return true;
    }

    /** The PPU's view of OAM while an OAM DMA writes it (Pan Docs "OAM DMA Transfer"):
     *  -1 = no DMA, else the OAM offset of the 16-bit word the DMA is writing. */
    dmaOamWord() {
        return (this.dmaActive && this.dmaIndex < 160) ? (this.dmaIndex & 0xFE) : -1;
    }

    // ------------------------------------------------------------------
    // CGB HDMA
    // ------------------------------------------------------------------
    // Model (after SameBoy / SameSuite): HDMA1-4 write straight into the running source and
    // destination counters, which keep counting across transfers (a new transfer continues
    // where the last one stopped unless they are rewritten). The low 4 bits are ignored.
    // `hdmaLength` = blocks left; FF55 reads bit 7 = idle, bits 0-6 = blocks left - 1.
    // `hdmaActive` = HBlank mode armed; `hdmaRun` = a transfer is due at the end of the
    // current CPU instruction (GDMA: all blocks; HBlank: one block). Writing FF55 always
    // loads the length; with bit 7 clear during an HBlank transfer it only stops it.
    // An HBlank transfer started in mode 0 (or with the LCD off) copies one block at once,
    // turning the LCD off during one copies a block too, and no block is copied for an
    // HBlank that starts while the CPU is halted. The CPU is stalled while bytes move.

    writeHdmaReg(addr, val) {
        switch (addr) {
            case 0xFF51:
                this.hdma1 = val;
                this.hdmaSource = (this.hdmaSource & 0xF0) | (val << 8);
                if (this.hdmaSource >= 0xE000) this.hdmaSource |= 0xF000;
                break;
            case 0xFF52: this.hdma2 = val; this.hdmaSource = (this.hdmaSource & 0xFF00) | (val & 0xF0); break;
            case 0xFF53: this.hdma3 = val; this.hdmaDest = (this.hdmaDest & 0xF0) | (val << 8); break;
            case 0xFF54: this.hdma4 = val; this.hdmaDest = (this.hdmaDest & 0xFF00) | (val & 0xF0); break;
        }
    }

    updateHdma5() {
        this.hdma5 = (this.hdmaActive || this.hdmaRun ? 0 : 0x80) | ((this.hdmaLength - 1) & 0x7F);
    }

    startHDMA(val) {
        this.hdmaLength = (val & 0x7F) + 1;
        if (!(val & 0x80) && this.hdmaActive) { // stop the HBlank transfer
            // A block already requested for this HBlank is still copied (SameBoy GB_IO_HDMA5:
            // only hdma_on_hblank is cleared; Gambatte dma/hdma_late_disable_2: the disable
            // written in the M-cycle of the request does not stop that block).
            this.hdmaActive = false;
            this.updateHdma5();
            return;
        }
        this.hdmaActive = (val & 0x80) !== 0;
        // Enabled in the HBlank DMA period one block is requested at once: Gambatte LCD::enableHdma,
        // isHdmaPeriod(cc + 4) with cc the write (= this core's write instant), i.e. one M-cycle on
        // (hdmaPeriodAt); with the LCD off always. Gambatte dma/hdma_late_enable_*_lcdoffset*_2.
        if (!this.hdmaActive || this.lcdOff() || this.hdmaPeriodAt(4)) this.hdmaRequest();
        else this.hdmaRun = false;
        this.updateHdma5();
    }

    /** The LCD is off (an HBlank transfer then copies a block at once). */
    lcdOff() {
        const p = this.ppu;
        return p !== null && typeof p.mode === 'number' && !(p.lcdc & 0x80);
    }

    /** The PPU calls this when an HBlank (mode 0) begins on lines 0-143. */
    stepHDMA() {
        // a request made while the CPU was still halted, before its wake (hdmaDropBefore), is ignored;
        // the marker is for this request only
        const drop = this.hdmaDropLy >= 0 && this.ppu !== null && this.hdmaDropLy === this.ppu.ly;
        this.hdmaDropLy = -1;
        // a request raised while a block is being copied is lost (Gambatte Memory::dma acknowledges
        // the request after the copy, SameBoy GB_hdma_run clears hdma_on)
        if (!this.hdmaActive || this.hdmaBusy || drop) return;
        const cpu = this.ioHandler && this.ioHandler.cpu;
        if (cpu && cpu.halted) {
            // no transfer for an HBlank that starts during HALT; up to the latch (see haltHdma) a
            // request just after HALT is withdrawn, one with HALT is still copied before it
            if (!cpu.hdmaLatch) return;
            if (this.hdmaReqT() - this.hdmaHaltT > this.hdmaEarlyT()) { this.hdmaHalt = HDMA_HALT_REQ; return; }
        }
        this.hdmaRequest();
    }

    // HBlank DMA across HALT (Gambatte Memory::halt, Memory::event intevent_interrupts /
    // intevent_unhalt / intevent_dma, haltHdmaState): HALT latches the line 'HBlank DMA enabled and
    // in the HBlank DMA period of lines 0-143' (Gambatte isHdmaPeriod, see hdmaPeriodAt); a halted
    // CPU ignores HBlank starts; when it wakes, a block is copied if the line is high then and was
    // low at HALT. A block requested but not copied yet when HALT latches is withdrawn and copied
    // when the CPU wakes, without the setup M-cycle (intevent_dma: cc -= 4).
    /** HBlank DMA enabled and the PPU in STAT mode 0 of lines 0-143. */
    hdmaLine() {
        const p = this.ppu;
        return this.hdmaActive && p !== null && typeof p.mode === 'number' && (p.lcdc & 0x80) !== 0 && p.mode === 0 && p.ly < 144;
    }

    // PPU time in CPU T-cycles (CGB double speed: 2 per dot)
    ppuT() {
        const p = this.ppu;
        return this.ioHandler && this.ioHandler.doubleSpeed ? p.clk * 2 + (p.halfT | 0) : p.clk;
    }

    // ppuT() time of this mode 0's HBlank DMA request (PPU hdmaAt): the current one (from stepHDMA) or
    // the one still due (hdmaDue)
    hdmaReqT() {
        const p = this.ppu;
        const ds = this.ioHandler && this.ioHandler.doubleSpeed ? 1 : 0;
        return (p.clk + p.hdmaAt - p.cycles) << ds;
    }

    hdmaEarlyT() {
        return this.ioHandler && this.ioHandler.doubleSpeed ? HDMA_HALT_EARLY_DOTS * 2 : HDMA_HALT_EARLY_DOTS;
    }

    /** HALT executes (CPU.halt): its time for haltHdma. */
    haltMark() {
        if (this.ppu && typeof this.ppu.clk === 'number') this.hdmaHaltT = this.ppuT();
    }

    // For a savestate: [CPU T-cycles since HALT, double speed, PPU half dot] while HALT's latch is still
    // to come, else -1. The speed and half dot are those of the save, so load() can place HALT on the
    // PPU clock without the PPU or IO being loaded yet (ppu.clk itself is kept across a load).
    hdmaHaltAgoNow() {
        const cpu = this.ioHandler && this.ioHandler.cpu;
        const p = this.ppu;
        if (!cpu || !cpu.hdmaLatch || !p || typeof p.clk !== 'number') return -1;
        const ds = this.ioHandler.doubleSpeed ? 1 : 0;
        return [this.ppuT() - this.hdmaHaltT, ds, ds ? (p.halfT | 0) : 0];
    }

    /** The CPU enters HALT (CPU.latchHdma): latch the HBlank DMA line. */
    haltHdma() {
        if (!this.cgbHardware) return;
        if (this.hdmaRun) { // requested, not copied yet
            this.hdmaRun = false;
            if (this.dmaStart === 0 && !this.dmaActive && this.hdmaStall === 0) this.dmaState = 0;
            this.hdmaHalt = HDMA_HALT_REQ;
        } else if (this.hdmaHalt !== HDMA_HALT_REQ) {
            // the PPU's request for this HBlank comes in the next M-cycle: requested, withdrawn
            const p = this.ppu;
            if (this.hdmaLine() && p.hdmaDue && this.hdmaReqT() - this.hdmaHaltT <= this.hdmaEarlyT() + 4) this.hdmaHalt = HDMA_HALT_REQ;
            // else the line at the latch (Gambatte Memory::halt(cc): isHdmaPeriod(cc), through L, see
            // hdmaPeriodAt; Gambatte dma/hdma_late_m0halt_*_lcdoffset*_2, hdma_late_m0halt_1)
            else this.hdmaHalt = this.hdmaPeriodAt(0) ? HDMA_HALT_HIGH : HDMA_HALT_LOW;
        }
        // a withdrawn request: the opcode after HALT is latched now (CPU.prefetch)
        const cpu = this.ioHandler && this.ioHandler.cpu;
        if (this.hdmaHalt === HDMA_HALT_REQ && cpu && cpu.bus && typeof cpu.prefetch === 'function') cpu.prefetch(true);
    }

    // CGB speed switch (CPU.speedSwitch), after haltHdma at the operand read: a block requested in
    // STOP's last M-cycle (HDMA_HALT_REQ) is, when switching to double speed, copied during the pause
    // and ends the transfer with HDMA5 bit 7 set and its length unchanged (Gambatte Memory::stop
    // leaves the request pending into HALT, Memory::dma sets bit 7 when halted); to normal speed it
    // is withdrawn like HALT's. Returns whether there was one (the operand becomes the next opcode).
    stopHdma(up) {
        if (this.hdmaHalt !== HDMA_HALT_REQ) return false;
        if (up) {
            this.hdmaHalt = HDMA_HALT_LOW;
            const len = this.hdmaLength;
            this.hdmaRun = true;
            this.runHdma(true);
            this.hdmaActive = false;
            this.hdmaLength = len;
            this.updateHdma5();
        }
        return true;
    }

    // The CPU leaves HALT (or the pause of a speed switch): copy a block now if the HBlank DMA line
    // rose meanwhile (see haltHdma). Returns whether a withdrawn request was copied (no setup
    // M-cycle; the CPU then runs the opcode HALT latched with PC not advanced, also before an
    // interrupt dispatch, see CPU.wakeHdma). Called at the start of the M-cycle of the next opcode
    // fetch (or dispatch). Gambatte samples the line at its unhalt time, the cc of that fetch
    // (Memory::event intevent_interrupts: cc += 4 then isHdmaPeriod(cc); intevent_unhalt at
    // stop's cc + 0x20000 + 4), i.e. at the end of that M-cycle here, WAKE_SAMPLE_T from now:
    //  - LOW at HALT and the line high then (hdmaPeriodAt: from the PPU's request, hdmaAt, to L):
    //    the block is requested now, also when the PPU has yet to make its request;
    //  - a request the PPU makes up to then is made while still halted and ignored (Gambatte LCD
    //    flagHdmaReq: if (!intreq_.halted())), so HIGH copies nothing for this HBlank.
    // With an interrupt to dispatch the copy comes first (there: if (cc >= eventTime(intevent_dma))
    // break; before interrupt()). Gambatte irq_precedence/hdma_vs_m0_scx2_halt,
    // late_hdma_vs_tima_scx1/scx2_halt_1, dma/hdma_m0halt_late_m3unhalt_scx1_2,
    // hdma_late_m3speedchange_*_ds_1/2, hdma_m0speedchange_late_m3wakeup_scx2_2.
    unhaltHdma() {
        const h = this.hdmaHalt;
        this.hdmaHalt = HDMA_HALT_LOW;
        const p = this.ppu;
        if (p === null || typeof p.mode !== 'number') return false;
        const copy = h === HDMA_HALT_REQ || (h === HDMA_HALT_LOW && this.hdmaPeriodAt(WAKE_SAMPLE_T));
        if (this.hdmaActive) this.hdmaDropBefore(this.ppuT() + WAKE_SAMPLE_T);
        if (copy) {
            p.hdmaDue = false; // this HBlank's request is served by this copy
            this.hdmaRun = true;
            this.runHdma(h === HDMA_HALT_REQ);
        }
        return h === HDMA_HALT_REQ;
    }

    // Gambatte's HBlank DMA period (video.cpp isHdmaPeriod: ly < 144, cc >= m0 time of the line,
    // cc + 3 (double speed: + 6) < the next LY time) at the instant `dt` CPU T-cycles from now.
    // Mapped onto this timeline: the m0 time is the PPU's HBlank DMA request (hdmaAt; Gambatte raises
    // its request at the m0 time too); the next LY time is L + 4 dots (Gambatte's mode-2 interrupt at
    // line cycle 452 = L here), so cc + 3 < L + 4 ends the period at L inclusive (double speed, CPU
    // T-cycles: cc + 6 < 2L + 8, i.e. through 2L + 1). The alignment of the two timelines is the
    // PPU's; Gambatte dma/hdma_late_m0halt_*_lcdoffset*_2 confirm it to the T-cycle (L: high, L + 1: low).
    hdmaPeriodAt(dt) {
        const p = this.ppu;
        if (!this.hdmaActive || p === null || typeof p.mode !== 'number') return false;
        if (typeof p.predictMode3Len !== 'function') return (p.lcdc & 0x80) !== 0 && p.mode === 0 && !(p.ly >= 144); // no PPU timing (unit-test buses)
        const req = this.hdmaReqDueT();
        const t = this.ppuT() + dt;
        if (req >= 0) return t >= req;
        const ds = this.ioHandler && this.ioHandler.doubleSpeed ? 1 : 0;
        // at L itself (double speed: and its first T-cycle) the previous line's period still holds
        if (p.mode === 2 && p.m2a && p.ly >= 1 && p.ly < 144 && (p.lcdc & 0x80)) return t <= ((p.clk - p.cycles) << ds) + ds;
        if (p.mode !== 0 || !(p.lcdc & 0x80) || p.ly >= 144 || p.inV || p.lcdOnLine) return false;
        return t <= ((p.clk + this.ppuDotsToL(p)) << ds) + ds;
    }

    // Line timing from the PPU's own line state, not PPU.cyclesUntilNextEvent(): that one is also cut
    // short by the PPU's intermediate events (a delayed STAT request after an LYC write, lycIrqAt; the
    // first mode-0 dot, m0a; the HBlank DMA request), which are not ends of the mode.
    // Mode 0 (not the LCD-on line, not VBlank): dots to L. `cycles` counts from the end of mode 3 and
    // mode 0 lasts LINE_DOTS - MODE2_DOTS - mode3Len + hbAdj dots (ppu.js mode-0 case; line 143's mode
    // 0 ends VB_EARLY dots before L, but the period still lasts through L).
    ppuDotsToL(p) {
        const r = PPU_LINE_DOTS - PPU_MODE2_DOTS - p.mode3Len + p.hbAdj - p.cycles;
        return r > 0 ? r : 1;
    }

    // Mode 3: dots to its end, the length the PPU predicts (ppu.js cyclesUntilNextEvent, mode 3).
    ppuDotsToM3End(p) {
        const r = (p.accuracy === 'fast' ? p.mode3Len : p.predictMode3Len()) - p.cycles;
        return r > 0 ? r : 1;
    }

    // ppuT() time of this line's HBlank DMA request (MMU.stepHDMA) while the PPU has yet to make it
    // (mode 3, or mode 0 before hdmaAt), else -1. The request comes m0Lag() + HDMA_AFTER_IRQ dots
    // after STAT mode 0 (PPU mode 3 -> 0: hdmaAt, ppu.js).
    hdmaReqDueT() {
        const p = this.ppu;
        if (!(p.lcdc & 0x80) || p.ly >= 144 || p.inV || p.lcdOnLine) return -1;
        if (p.mode === 0) return p.hdmaDue ? this.hdmaReqT() : -1;
        if (p.mode !== 3 || typeof p.predictMode3Len !== 'function') return -1; // (unit-test buses: no PPU timing)
        const ds = this.ioHandler && this.ioHandler.doubleSpeed ? 1 : 0;
        return (p.clk + this.ppuDotsToM3End(p) + p.m0Lag() + PPU_HDMA_AFTER_IRQ) << ds;
    }

    // A request the PPU makes before the instant `t` (ppuT) is made while the CPU is still halted
    // and is ignored (Gambatte video.h flagHdmaReq: if (!intreq_.halted())).
    hdmaDropBefore(t) {
        const req = this.hdmaReqDueT();
        if (req < 0 || req > t) return;
        if (this.ppu.mode === 0) this.ppu.hdmaDue = false;
        else this.hdmaDropLy = this.ppu.ly;
    }

    /** LCDC write hook: turning the LCD off outside mode 0 copies one pending HBlank block. */
    hdmaLcdOff() {
        if (this.hdmaActive && !this.hdmaRun && this.ppu && (this.ppu.lcdc & 0x80) && this.ppu.mode !== 0) this.hdmaRequest();
    }

    // Schedule the transfer: it runs at the end of the current CPU instruction, when the
    // CPU (between instructions: pend < 0) steps OAM DMA - or right now without a CPU.
    // This is SameBoy's model too (sm83_cpu.c: GB_hdma_run() right after the opcode fetch of
    // the next instruction). Stealing from the M-cycle in which HBlank starts instead (mid-
    // instruction) fails Mealybug hdma_timing-C, so the CPU yields only at instruction edges.
    hdmaRequest() {
        this.hdmaRun = true;
        const cpu = this.ioHandler && this.ioHandler.cpu;
        if (!cpu || typeof cpu.pend !== 'number' || !cpu.bus) { this.runHdma(); return; }
        if (cpu.pend < 0) { this.runHdma(); return; }
        this.dmaState = 1; // makes the CPU call stepDma() on its next advance
    }

    /** Perform the due transfer and stall the CPU for its duration. */
    runHdma(noSetup = false) {
        if (!this.hdmaRun) return;
        this.hdmaRun = false;
        const cpu0 = this.ioHandler && this.ioHandler.cpu;
        if (cpu0 && cpu0.bus && typeof cpu0.prefetch === 'function') cpu0.prefetch(); // opcode first (CPU.prefetch)
        const base = this.vramBank * 8192;
        let blocks = 0;
        const log = this.dmaStart > 0 || this.dmaActive ? [] : null; // OAM DMA running: see hdmaOamStep
        do {
            for (let i = 0; i < 16; i++) {
                const s = this.hdmaSource;
                // only ROM, cartridge RAM and WRAM are readable by the DMA
                const v = (s < 0x8000 || (s >= 0xA000 && s < 0xE000)) ? this.readByte(s) : 0xFF;
                if (log !== null) log.push(s & 0xFF, v);
                this.vram[base + (this.hdmaDest & 0x1FFF)] = v;
                this.hdmaSource = (s + 1) & 0xFFFF;
                this.hdmaDest = (this.hdmaDest + 1) & 0xFFFF;
            }
            blocks++;
            if (--this.hdmaLength === 0 || this.hdmaDest === 0) {
                this.hdmaActive = false;
                break;
            }
        } while (!this.hdmaActive);
        this.updateHdma5();
        const cpu = this.ioHandler && this.ioHandler.cpu;
        if (cpu && typeof cpu.pend === 'number' && cpu.bus) {
            // Cycle stealing: the CPU is stalled for one CPU M-cycle of setup plus
            // HDMA_BLOCK_SYS_T system T-cycles per 16-byte block (the VRAM DMA runs on the
            // system clock: 2 bytes per single-speed M-cycle in either speed, so a block
            // costs twice as many CPU T-cycles in double speed). Pan Docs "LCD VRAM DMA".
            const ds = this.ioHandler.doubleSpeed ? 1 : 0;
            const copy = (HDMA_BLOCK_SYS_T * blocks) << ds;
            cpu.pend += (noSetup ? 0 : HDMA_SETUP_CPU_T) + copy;
            // the PPU's HBlank DMA requests are lost until the copy has been acknowledged (stepHDMA)
            this.hdmaStall += copy + HDMA_ACK_T;
            this.dmaState = 1;
            this.hdmaOam = log !== null && this.hdmaStall === copy + HDMA_ACK_T
                ? { log, total: this.hdmaStall, bt: 2 << ds } : null;
        }
    }

    // ------------------------------------------------------------------
    // Savestates
    // ------------------------------------------------------------------
    save() {
        this.rtcSync();
        return {
            version: 2,
            romBank: this.romBank,
            mbcType: this.mbcType,
            mapper: this.mapper !== null ? this.mapper.save() : null,
            ramEnabled: this.ramEnabled,
            ramBank: this.ramBank,
            bankingMode: this.bankingMode,
            mbc1Low: this.mbc1Low,
            mbc1High: this.mbc1High,
            mbc2Bank: this.mbc2Bank,
            rtcLatchState: this.rtcLatchState,
            rtc: Array.from(this.rtc),
            rtcLatched: Array.from(this.rtcLatched),
            rtcLast: this.rtcLast,
            rtcSub: this.rtcSub,
            eram: u8ToB64(this.eram),
            vram: u8ToB64(this.vram),
            vramBank: this.vramBank,
            wram: u8ToB64(this.wram),
            wramBank: this.wramBank,
            hram: u8ToB64(this.hram),
            io: u8ToB64(this.io),
            oam: u8ToB64(this.oam),
            extraOam: u8ToB64(this.extraOam),
            ie: this.ie,
            bootRomActive: this.bootRomActive,
            opri: this.opri,
            cgbMode: this.cgbMode,
            cgbHardware: this.cgbHardware,
            sgbModel: this.sgbModel,
            vbk: this.vbk,
            svbk: this.svbk,
            hdma1: this.hdma1,
            hdma2: this.hdma2,
            hdma3: this.hdma3,
            hdma4: this.hdma4,
            hdma5: this.hdma5,
            hdmaActive: this.hdmaActive,
            hdmaRun: this.hdmaRun,
            hdmaSource: this.hdmaSource,
            hdmaDest: this.hdmaDest,
            hdmaLength: this.hdmaLength,
            hdmaHalt: this.hdmaHalt,
            // HALT's time while its HBlank DMA latch is still to come (CPU.hdmaLatch), relative to now:
            // ppuT() runs on the PPU's clock, which is not saved (see load)
            hdmaHaltAgo: this.hdmaHaltAgoNow(),
            hdmaDropLy: this.hdmaDropLy,
            hdmaStall: this.hdmaStall,
            hdmaOam: this.hdmaOam,
            dmaStart: this.dmaStart,
            dmaPendingSrc: this.dmaPendingSrc,
            dmaActive: this.dmaActive,
            wramPristine: this.wramPristine,
            dmaSrc: this.dmaSrc,
            dmaIndex: this.dmaIndex
        };
    }

    load(data) {
        if (!data) return;
        const d = (v, def) => (v === undefined || v === null ? def : v);

        this.romBank = d(data.romBank, 1);
        this.ramEnabled = !!data.ramEnabled;
        this.ramBank = d(data.ramBank, 0);
        this.bankingMode = d(data.bankingMode, 0);

        // MBC1 registers (derive from old-format romBank/ramBank when absent)
        if (data.mbc1Low !== undefined) {
            this.mbc1Low = data.mbc1Low || 1;
            this.mbc1High = d(data.mbc1High, 0) & 3;
        } else {
            this.mbc1Low = (this.romBank & 0x1F) || 1;
            this.mbc1High = this.bankingMode ? (this.ramBank & 3) : ((this.romBank >> 5) & 3);
        }
        this.mbc2Bank = d(data.mbc2Bank, this.romBank & 0x0F) || 1;
        // mapper object registers (absent in older states: power-on values)
        if (this.mapper !== null) this.mapper.load(data.mapper || undefined);

        // RTC
        this.rtcLatchState = d(data.rtcLatchState, 0xFF);
        if (data.rtc) this.rtc.set(data.rtc.slice(0, 5));
        if (data.rtcLatched) this.rtcLatched.set(data.rtcLatched.slice(0, 5));
        this.rtcLast = d(data.rtcLast, this.now());
        // older states kept the prescaler implicitly in now - rtcLast: 0 resumes them exactly
        this.rtcSub = Math.min(999.999, Math.max(0, +d(data.rtcSub, 0) || 0));

        // External RAM (new name `eram`, old name `erom`)
        let eram = decodeBytes(data.eram !== undefined ? data.eram : data.erom);
        if (eram) {
            if (this.rom.length > 0 && this.ramSizeExpected !== undefined && eram.length > this.ramSizeExpected) {
                eram = eram.subarray(0, this.ramSizeExpected);
            }
            this.eram = eram;
        }

        this.vramBank = d(data.vramBank, 0);
        this.wramBank = d(data.wramBank, 1);
        copyInto(this.vram, decodeBytes(data.vram));
        copyInto(this.wram, decodeBytes(data.wram));
        copyInto(this.hram, decodeBytes(data.hram));
        copyInto(this.io, decodeBytes(data.io));
        copyInto(this.oam, decodeBytes(data.oam));
        copyInto(this.extraOam, decodeBytes(data.extraOam));

        this.ie = d(data.ie, 0);
        this.bootRomActive = !!data.bootRomActive && this.bootRom !== null;
        this.opri = d(data.opri, 0);
        this.cgbMode = !!data.cgbMode;
        this.cgbHardware = data.cgbHardware !== undefined ? !!data.cgbHardware : this.cgbMode;
        this.sgbModel = data.sgbModel === 'sgb' || data.sgbModel === 'sgb2' ? data.sgbModel : ''; // absent in older states: none
        this.vbk = d(data.vbk, 0);
        this.svbk = d(data.svbk, 0);

        this.hdma1 = d(data.hdma1, 0);
        this.hdma2 = d(data.hdma2, 0);
        this.hdma3 = d(data.hdma3, 0);
        this.hdma4 = d(data.hdma4, 0);
        this.hdma5 = d(data.hdma5, 0xFF);
        this.hdmaActive = !!data.hdmaActive;
        this.hdmaRun = !!data.hdmaRun;
        this.hdmaSource = d(data.hdmaSource, 0) & 0xFFFF;
        this.hdmaDest = d(data.hdmaDest, 0x8000) & 0xFFFF;
        this.hdmaLength = d(data.hdmaLength, 0);
        this.hdmaHalt = Math.min(2, Math.max(0, d(data.hdmaHalt, 0) | 0));
        // HALT's time on the PPU clock (see hdmaHaltAgoNow): ppuT() as it will be once the PPU (half dot)
        // and IO (speed) are loaded. Absent in older states: no latch pending (CPU.load drops it too).
        const ha = data.hdmaHaltAgo;
        if (Array.isArray(ha) && this.ppu && typeof this.ppu.clk === 'number') {
            const ago = Math.min(64, Math.max(0, ha[0] | 0));
            this.hdmaHaltT = (ha[1] ? this.ppu.clk * 2 + ((ha[2] | 0) & 1) : this.ppu.clk) - ago;
        }
        this.hdmaDropLy = typeof data.hdmaDropLy === 'number' ? data.hdmaDropLy | 0 : -1;
        if (data.hdmaRun === undefined && !this.hdmaActive) {
            // older states latched HDMA1-4 only when a transfer started: rebuild the counters
            this.hdmaSource = ((this.hdma1 << 8) | (this.hdma2 & 0xF0)) & 0xFFFF;
            if (this.hdmaSource >= 0xE000) this.hdmaSource |= 0xF000;
            this.hdmaDest = 0x8000 | ((this.hdma3 & 0x1F) << 8) | (this.hdma4 & 0xF0);
        }

        // OAM DMA in flight (absent in older states: none)
        this.dmaStart = d(data.dmaStart, 0) & 3;
        this.dmaPendingSrc = d(data.dmaPendingSrc, 0) & 0xFF00;
        this.dmaActive = !!data.dmaActive;
        this.wramPristine = !!data.wramPristine; // absent in older states: the memory was in use
        this.dmaSrc = d(data.dmaSrc, 0) & 0xFF00;
        this.dmaIndex = Math.min(160, Math.max(0, d(data.dmaIndex, 0) | 0));
        this.hdmaStall = Math.min(4096, Math.max(0, d(data.hdmaStall, 0) | 0));
        const ho = data.hdmaOam; // absent in older states: none
        this.hdmaOam = ho && Array.isArray(ho.log) && this.hdmaStall > 0
            ? { log: ho.log.slice(0, 4096).map((x) => x & 0xFF), total: Math.min(4096, ho.total | 0), bt: ho.bt === 4 ? 4 : 2 } : null;
        this.dmaState = (this.dmaStart > 0 || this.dmaActive || this.hdmaRun || this.hdmaStall > 0) ? 1 : 0;

        this.updateBanks();
        this.setRumble(this.hasRumble && (this.ramBank & 8) !== 0);
        this.irLedRecompute();
    }
}

// ============================================================================
// Additional cartridge mappers: MBC7 (accelerometer + 93LC56 EEPROM), HuC1 (IR), HuC-3
// (RTC MCU, IR), Pocket Camera (M64282FP sensor) and MMM01 (multicart).
//
// A mapper object is owned by the MMU (mmu.mapper) and implements:
//   ramSize(headerSize)  bytes of mmu.eram to allocate (persisted as battery RAM)
//   reset()              power-on state (mmu.eram is already allocated)
//   bank0() / romBank()  ROM banks mapped at 0000-3FFF / 4000-7FFF (the MMU wraps them)
//   writeRom(addr, val)  register writes to 0000-7FFF
//   readRam(addr) / writeRam(addr, val)   accesses to A000-BFFF
//   save() / load(obj)   savestate (plain JSON); load(undefined) = power-on defaults
//   exportExtra() / importExtra(u8)   optional battery data stored after eram (HuC-3 clock)
// Battery data and dirtiness go through the MMU (mmu.eram, mmu.ramDirty).
// ============================================================================

const clamp = (lo, v, hi) => (v < lo ? lo : v > hi ? hi : v);
const num = (v, def) => (typeof v === 'number' && Number.isFinite(v) ? v : def);

/** Banked access helper: offset of `addr` (A000-BFFF) in eram for `bank`, or -1. */
function ramIndex(eram, bank, addr) {
    const size = eram.length;
    if (size === 0) return -1;
    if (size < 8192) return addr & (size - 1);
    const banks = size >> 13;
    return (bank % banks) * 8192 + (addr & 0x1FFF);
}

/** GameShark write into RAM bank `bank` of a mapper's eram, whatever the game has selected. */
function cheatRamAt(mmu, bank, addr, val) {
    const i = ramIndex(mmu.eram, bank, addr);
    if (i >= 0) { mmu.eram[i] = val; mmu.ramDirty = true; }
}

// ----------------------------------------------------------------------------
// MBC7: ROM banking like MBC5 (8 bit), two RAM enables, registers at A000-AFFF
// addressed by address bits 4-7: accelerometer latch (A00x/A01x), X (A02x/A03x),
// Y (A04x/A05x), A06x = 00, A07x = FF, EEPROM pins (A08x: DO bit 0, DI bit 1, CLK bit 6,
// CS bit 7). The 256-byte EEPROM lives in mmu.eram as 128 little-endian 16-bit words.
// ----------------------------------------------------------------------------
class MBC7 {
    constructor(mmu) {
        this.mmu = mmu;
        this.tiltX = 0; // host input (not saved): -1..1 = -1g..+1g
        this.tiltY = 0;
        this.load(undefined);
    }

    ramSize() { return 256; }
    reset() { this.mmu.eram.fill(0xFF); this.load(undefined); } // blank EEPROM reads FFFF

    bank0() { return 0; }
    romBank() { return this.bank; }

    /** x: -1 (left) .. +1 (right), y: -1 (up) .. +1 (down), in units of 1 g. */
    setTilt(x, y) {
        this.tiltX = clamp(-1, num(x, 0), 1);
        this.tiltY = clamp(-1, num(y, 0), 1);
    }

    writeRom(addr, val) {
        if (addr < 0x2000) this.ramEn1 = val === 0x0A;
        else if (addr < 0x4000) { this.bank = val; this.mmu.updateBanks(); }
        else if (addr < 0x6000) this.ramEn2 = val === 0x40;
    }

    readRam(addr) {
        if (!this.ramEn1 || !this.ramEn2 || addr >= 0xB000) return 0xFF;
        switch ((addr >> 4) & 0xF) {
            case 2: return this.xLatch & 0xFF;
            case 3: return this.xLatch >> 8;
            case 4: return this.yLatch & 0xFF;
            case 5: return this.yLatch >> 8;
            case 6: return 0x00;
            case 8: return this.eDo | (this.eDi << 1) | (this.eClk << 6) | (this.eCs << 7);
            default: return 0xFF;
        }
    }

    writeRam(addr, val) {
        if (!this.ramEn1 || !this.ramEn2 || addr >= 0xB000) return;
        switch ((addr >> 4) & 0xF) {
            case 0: // erase the latch
                if (val === 0x55) { this.latchReady = true; this.xLatch = this.yLatch = 0x8000; }
                break;
            case 1: // latch the accelerometer (only after an erase)
                if (val === 0xAA && this.latchReady) {
                    this.latchReady = false;
                    // Pan Docs: lower X towards the right, lower Y towards the bottom; 1 g ~ 0x70
                    this.xLatch = (0x81D0 - Math.round(0x70 * this.tiltX)) & 0xFFFF;
                    this.yLatch = (0x81D0 - Math.round(0x70 * this.tiltY)) & 0xFFFF;
                }
                break;
            case 8: this.eepromPins(val); break;
        }
    }

    word(i) { const e = this.mmu.eram; return e[2 * i] | (e[2 * i + 1] << 8); }
    setWord(i, v) { const e = this.mmu.eram; e[2 * i] = v & 0xFF; e[2 * i + 1] = (v >> 8) & 0xFF; this.mmu.ramDirty = true; }

    // 93LC56 in x16 organisation. Commands (after a start bit 1, MSB first, 10 bits):
    // READ 10xAAAAAAA, WRITE 01xAAAAAAA + 16 bits, ERASE 11xAAAAAAA, EWEN 0011xxxxxx,
    // EWDS 0000xxxxxx, ERAL 0010xxxxxx, WRAL 0001xxxxxx + 16 bits. DI is sampled and DO
    // updated on each rising CLK edge while CS is high. After a programming command DO
    // reads 0 (busy) for two clocks, then 1 (ready).
    eepromPins(val) {
        const cs = (val >> 7) & 1, clk = (val >> 6) & 1;
        this.eDi = (val >> 1) & 1;
        if (!cs && this.eCs) { this.eCmd = 0; this.eArgBits = 0; } // deselect aborts a command
        this.eCs = cs;
        if (cs && clk && !this.eClk) this.eepromClock();
        this.eClk = clk;
    }

    eepromClock() {
        this.eDo = (this.eRead >> 15) & 1;
        this.eRead = ((this.eRead << 1) | 1) & 0xFFFF;
        if (this.eArgBits === 0) {
            this.eCmd = ((this.eCmd << 1) | this.eDi) & 0x7FF;
            if (!(this.eCmd & 0x400)) return; // start bit not yet at the top: still shifting in
            const a = this.eCmd & 0x7F;
            switch ((this.eCmd >> 6) & 0xF) {
                case 0x8: case 0x9: case 0xA: case 0xB: // READ
                    this.eRead = this.word(a);
                    this.eCmd = 0;
                    break;
                case 0x3: this.eWrite = true; this.eCmd = 0; break;  // EWEN
                case 0x0: this.eWrite = false; this.eCmd = 0; break; // EWDS
                case 0x4: case 0x5: case 0x6: case 0x7: // WRITE: 16 data bits follow
                    this.eArg = 0;
                    this.eArgBits = 16;
                    break;
                case 0xC: case 0xD: case 0xE: case 0xF: // ERASE
                    if (this.eWrite) { this.setWord(a, 0xFFFF); this.eRead = 0x3FFF; }
                    this.eCmd = 0;
                    break;
                case 0x2: // ERAL
                    if (this.eWrite) { for (let i = 0; i < 128; i++) this.setWord(i, 0xFFFF); this.eRead = 0x3FFF; }
                    this.eCmd = 0;
                    break;
                case 0x1: // WRAL: 16 data bits follow
                    this.eArg = 0;
                    this.eArgBits = 16;
                    break;
            }
            return;
        }
        // shifting in the data of WRITE / WRAL
        this.eDo = 1;
        this.eArg = ((this.eArg << 1) | this.eDi) & 0xFFFF;
        if (--this.eArgBits > 0) return;
        if (this.eWrite) {
            if (this.eCmd & 0x100) this.setWord(this.eCmd & 0x7F, this.eArg); // WRITE
            else for (let i = 0; i < 128; i++) this.setWord(i, this.eArg);      // WRAL
            this.eRead = 0x3FFF;
        }
        this.eCmd = 0;
    }

    save() {
        return {
            ramEn1: this.ramEn1, ramEn2: this.ramEn2, bank: this.bank,
            latchReady: this.latchReady, xLatch: this.xLatch, yLatch: this.yLatch,
            eCs: this.eCs, eClk: this.eClk, eDi: this.eDi, eDo: this.eDo,
            eCmd: this.eCmd, eArg: this.eArg, eArgBits: this.eArgBits, eRead: this.eRead, eWrite: this.eWrite,
        };
    }

    load(d) {
        d = d || {};
        this.ramEn1 = !!d.ramEn1;
        this.ramEn2 = !!d.ramEn2;
        this.bank = num(d.bank, 1) & 0xFF;
        this.latchReady = d.latchReady === undefined ? true : !!d.latchReady;
        this.xLatch = num(d.xLatch, 0x8000) & 0xFFFF;
        this.yLatch = num(d.yLatch, 0x8000) & 0xFFFF;
        this.eCs = num(d.eCs, 0) & 1;
        this.eClk = num(d.eClk, 0) & 1;
        this.eDi = num(d.eDi, 0) & 1;
        this.eDo = num(d.eDo, 1) & 1;
        this.eCmd = num(d.eCmd, 0) & 0x7FF;
        this.eArg = num(d.eArg, 0) & 0xFFFF;
        this.eArgBits = clamp(0, num(d.eArgBits, 0) | 0, 16);
        this.eRead = num(d.eRead, 0xFFFF) & 0xFFFF;
        this.eWrite = !!d.eWrite;
    }
}

// ----------------------------------------------------------------------------
// HuC1: 0000-1FFF selects IR mode ($0E) or RAM mode (anything else; RAM is always
// accessible, there is no enable). 2000: ROM bank (6 bits, bank 0 allowed),
// 4000: RAM bank. In IR mode A000-BFFF reads C0 (no light seen); writes drive the LED.
// ----------------------------------------------------------------------------
class HuC1 {
    constructor(mmu) { this.mmu = mmu; this.load(undefined); }
    ramSize(header) { return header; }
    reset() { this.load(undefined); }
    bank0() { return 0; }
    romBank() { return this.bank; }

    writeRom(addr, val) {
        if (addr < 0x2000) this.irMode = (val & 0x0F) === 0x0E;
        else if (addr < 0x4000) { this.bank = val & 0x3F; this.mmu.updateBanks(); }
        else if (addr < 0x6000) this.ramBank = val & 0x07;
    }

    readRam(addr) {
        if (this.irMode) return 0xC0 | (this.mmu.irLight ? 1 : 0); // C1: saw light, C0: dark
        const i = ramIndex(this.mmu.eram, this.ramBank, addr);
        return i < 0 ? 0xFF : this.mmu.eram[i];
    }

    writeRam(addr, val) {
        if (this.irMode) { this.irLed = val & 1; this.mmu.irLedRecompute(); return; }
        const i = ramIndex(this.mmu.eram, this.ramBank, addr);
        if (i >= 0) { this.mmu.eram[i] = val; this.mmu.ramDirty = true; }
    }

    cheatRam(addr, val, bank) { cheatRamAt(this.mmu, bank & 7, addr, val); }

    save() { return { irMode: this.irMode, irLed: this.irLed, bank: this.bank, ramBank: this.ramBank }; }
    load(d) {
        d = d || {};
        this.irMode = !!d.irMode;
        this.irLed = num(d.irLed, 0) & 1;
        this.bank = num(d.bank, 1) & 0x3F;
        this.ramBank = num(d.ramBank, 0) & 0x07;
    }
}

// ----------------------------------------------------------------------------
// HuC-3: 0000-1FFF selects what A000-BFFF accesses: $0 RAM (read only), $A RAM,
// $B RTC command/argument (write), $C command/result (read), $D semaphore, $E IR.
// The RTC MCU exposes 256 nybbles; commands: 1 read+inc, 3 write+inc, 4/5 set address
// low/high nybble, 6 extended (0: copy time to 00-06, 1: set time from 00-06 and move the
// event time along, 2: status = 1, E: tone). Commands run when the semaphore is written
// with bit 0 clear; the MCU is always ready again by the next read.
// Time: locations 10-12 minute of day (0-1439), 13-15 day counter (12 bit), follow
// mmu.now() (wall time in the browser) and persist with the battery RAM.
// ----------------------------------------------------------------------------
const HUC3_EXTRA = 140; // 128 bytes of nybbles + minutes (2) + days (2) + timestamp (8)

class HuC3 {
    constructor(mmu) { this.mmu = mmu; this.mem = new Uint8Array(256); this.load(undefined); }
    ramSize(header) { return header; }
    get extraSizes() { return [HUC3_EXTRA]; }
    reset() { this.load(undefined); }
    bank0() { return 0; }
    romBank() { return this.bank; }
    cheatRam(addr, val, bank) { cheatRamAt(this.mmu, bank & 0x0F, addr, val); }

    writeRom(addr, val) {
        if (addr < 0x2000) this.mode = val & 0x0F;
        else if (addr < 0x4000) { this.bank = val & 0x7F; this.mmu.updateBanks(); }
        else if (addr < 0x6000) this.ramBank = val & 0x0F;
    }

    readRam(addr) {
        switch (this.mode) {
            case 0x0: case 0xA: {
                const i = ramIndex(this.mmu.eram, this.ramBank, addr);
                return i < 0 ? 0xFF : this.mmu.eram[i];
            }
            case 0xC: return 0x80 | (this.cmd << 4) | this.result; // D7 is not connected (reads high)
            case 0xD: return 0xFF;                                  // bit 0: ready
            case 0xE: return 0xC0 | (this.mmu.irLight ? 1 : 0);     // IR: bit 0 = light seen
            default: return 0xFF;
        }
    }

    writeRam(addr, val) {
        switch (this.mode) {
            case 0xA: {
                const i = ramIndex(this.mmu.eram, this.ramBank, addr);
                if (i >= 0) { this.mmu.eram[i] = val; this.mmu.ramDirty = true; }
                break;
            }
            case 0xB: this.cmd = (val >> 4) & 7; this.arg = val & 0x0F; break;
            case 0xD: if (!(val & 1)) this.execute(); break;
            case 0xE: this.irLed = val & 1; this.mmu.irLedRecompute(); break;
        }
    }

    sync() {
        const now = this.mmu.now();
        const dt = now - this.last;
        this.last = now;
        if (!(dt > 0)) return;
        const sub = this.sub + dt;
        const mins = Math.floor(sub / 60000);
        this.sub = sub - mins * 60000;
        if (mins > 0) {
            const total = this.minutes + mins;
            this.days = (this.days + Math.floor(total / 1440)) & 0xFFF;
            this.minutes = total % 1440;
        }
    }

    readNybble(a) {
        if (a >= 0x10 && a <= 0x15) {
            this.sync();
            return a < 0x13 ? (this.minutes >> ((a - 0x10) * 4)) & 0xF : (this.days >> ((a - 0x13) * 4)) & 0xF;
        }
        return this.mem[a];
    }

    writeNybble(a, v) {
        v &= 0xF;
        if (a >= 0x10 && a <= 0x15) {
            this.sync();
            if (a < 0x13) {
                const sh = (a - 0x10) * 4;
                this.minutes = ((this.minutes & ~(0xF << sh)) | (v << sh)) & 0xFFF;
            } else {
                const sh = (a - 0x13) * 4;
                this.days = ((this.days & ~(0xF << sh)) | (v << sh)) & 0xFFF;
            }
        } else {
            this.mem[a] = v;
        }
        if (a >= 0x07) this.mmu.ramDirty = true;
    }

    nybbles(base, n) { let v = 0; for (let i = n - 1; i >= 0; i--) v = (v << 4) | this.mem[(base + i) & 0xFF]; return v; }
    setNybbles(base, n, v) { for (let i = 0; i < n; i++) this.mem[(base + i) & 0xFF] = (v >> (4 * i)) & 0xF; }

    execute() {
        switch (this.cmd) {
            case 1: this.result = this.readNybble(this.addr); this.addr = (this.addr + 1) & 0xFF; break;
            case 3: this.writeNybble(this.addr, this.arg); this.addr = (this.addr + 1) & 0xFF; break;
            case 4: this.addr = (this.addr & 0xF0) | this.arg; break;
            case 5: this.addr = (this.addr & 0x0F) | (this.arg << 4); break;
            case 6:
                switch (this.arg) {
                    case 0x0: // current time -> 00-06
                        this.sync();
                        this.setNybbles(0x00, 3, this.minutes);
                        this.setNybbles(0x03, 3, this.days);
                        this.mem[0x06] = 0;
                        break;
                    case 0x1: { // 00-06 -> current time; the event keeps its remaining duration
                        this.sync();
                        const old = this.days * 1440 + this.minutes;
                        this.minutes = this.nybbles(0x00, 3) % 1440;
                        this.days = this.nybbles(0x03, 3) & 0xFFF;
                        this.sub = 0;
                        const delta = this.days * 1440 + this.minutes - old;
                        let ev = this.nybbles(0x5B, 3) * 1440 + this.nybbles(0x58, 3) + delta;
                        ev = ((ev % (4096 * 1440)) + 4096 * 1440) % (4096 * 1440);
                        this.setNybbles(0x58, 3, ev % 1440);
                        this.setNybbles(0x5B, 3, Math.floor(ev / 1440));
                        this.mmu.ramDirty = true;
                        break;
                    }
                    case 0x2: this.result = 1; break; // status: ready
                    default: break;                   // tone generator etc.: not emulated
                }
                break;
            default: break;
        }
    }

    exportExtra() {
        this.sync();
        const out = new Uint8Array(HUC3_EXTRA);
        for (let i = 0; i < 128; i++) out[i] = (this.mem[2 * i] & 0xF) | ((this.mem[2 * i + 1] & 0xF) << 4);
        const dv = new DataView(out.buffer);
        dv.setUint16(128, this.minutes, true);
        dv.setUint16(130, this.days, true);
        dv.setFloat64(132, this.last - this.sub, true); // when the current minute began
        return out;
    }

    importExtra(u8) {
        if (!u8 || u8.length < HUC3_EXTRA) return;
        for (let i = 0; i < 128; i++) { this.mem[2 * i] = u8[i] & 0xF; this.mem[2 * i + 1] = u8[i] >> 4; }
        const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
        this.minutes = dv.getUint16(128, true) % 1440;
        this.days = dv.getUint16(130, true) & 0xFFF;
        const ts = dv.getFloat64(132, true);
        const now = this.mmu.now();
        this.last = Number.isFinite(ts) && ts > 0 && ts <= now ? ts : now;
        this.sub = 0;
        this.sync();
    }

    save() {
        this.sync();
        return {
            mode: this.mode, bank: this.bank, ramBank: this.ramBank, cmd: this.cmd, arg: this.arg,
            result: this.result, addr: this.addr, irLed: this.irLed, mem: Array.from(this.mem),
            minutes: this.minutes, days: this.days, last: this.last, sub: this.sub,
        };
    }

    load(d) {
        d = d || {};
        this.mode = num(d.mode, 0) & 0x0F;
        this.bank = num(d.bank, 1) & 0x7F;
        this.ramBank = num(d.ramBank, 0) & 0x0F;
        this.cmd = num(d.cmd, 0) & 7;
        this.arg = num(d.arg, 0) & 0x0F;
        this.result = num(d.result, 0) & 0x0F;
        this.addr = num(d.addr, 0) & 0xFF;
        this.irLed = num(d.irLed, 0) & 1;
        this.mem.fill(0);
        if (Array.isArray(d.mem)) for (let i = 0; i < 256 && i < d.mem.length; i++) this.mem[i] = d.mem[i] & 0xF;
        this.minutes = clamp(0, num(d.minutes, 0) | 0, 1439);
        this.days = num(d.days, 0) & 0xFFF;
        this.last = num(d.last, this.mmu.now());
        this.sub = clamp(0, num(d.sub, 0), 59999);
    }
}

// ----------------------------------------------------------------------------
// Pocket Camera: MBC3-like banking (ROM 6 bit incl. bank 0, RAM 16 x 8 KiB; RAM bank
// values with bit 4 set map the camera registers instead, mirrored every $80 bytes).
// RAM is always readable (00 while a capture runs) and writable when enabled ($0A).
// Registers: A000 trigger/status (bits 0-2; bit 0 = busy), A001-A005 sensor settings,
// A006-A035 4x4 dither/contrast matrix (3 thresholds per cell); the others read 00.
// A capture takes 32446 + (N ? 0 : 512) + 16 * exposure M-cycles (half the time in
// double speed); then the 128x112 2-bit image is written as 14x16 tiles to RAM bank 0
// at A100-AEFF. Image source: mmu.cameraSource (see captureSource()).
// ----------------------------------------------------------------------------
const CAMERA_W = 128;
const CAMERA_H = 112;

/** Deterministic stand-in for the sensor when no image source is set. */
function cameraTestPattern() {
    const img = new Uint8Array(CAMERA_W * CAMERA_H);
    for (let y = 0; y < CAMERA_H; y++) {
        for (let x = 0; x < CAMERA_W; x++) {
            let v = Math.floor((x + y) * 255 / (CAMERA_W + CAMERA_H - 2)); // diagonal ramp
            if (((x >> 4) + (y >> 4)) % 4 === 0) v = 255 - v;                // checker accents
            img[y * CAMERA_W + x] = v;
        }
    }
    return img;
}

const EDGE_RATIO = [0.5, 0.75, 1, 1.25, 2, 3, 4, 5];

/**
 * Process a greyscale image (128x112, 0 = black .. 255 = white) the way the M64282FP
 * and the cartridge controller do (after the Pan Docs reference implementation) and
 * return the 0xE00 bytes of tile data the camera writes at A100.
 */
function cameraProcess(src, regs) {
    const W = CAMERA_W, H = CAMERA_H + 8; // the sensor has 4 extra lines above and below
    let buf = new Int32Array(W * H);
    const exposure = (regs[2] << 8) | regs[3];
    const pm = (regs[0] >> 1) & 3;
    const P = pm === 0 ? 0 : 1;
    const M = pm === 0 ? 1 : pm === 1 ? 0 : 2;
    const N = (regs[1] >> 7) & 1, VH = (regs[1] >> 5) & 3;
    const alpha = EDGE_RATIO[(regs[4] >> 4) & 7];
    const E3 = (regs[4] >> 7) & 1, I = (regs[4] >> 3) & 1;

    for (let j = 0; j < H; j++) {
        const sy = clamp(0, j - 4, CAMERA_H - 1);
        for (let i = 0; i < W; i++) {
            let v = src[sy * W + i] | 0;
            v = Math.trunc((v * exposure) / 0x300);
            v = 128 + Math.trunc((v - 128) / 8);
            v = clamp(0, v, 255);
            if (I) v = 255 - v;
            buf[j * W + i] = v - 128;
        }
    }
    const at = (b, i, j) => b[clamp(0, j, H - 1) * W + clamp(0, i, W - 1)];
    const combine = (t) => {
        const out = new Int32Array(W * H);
        for (let j = 0; j < H; j++) {
            for (let i = 0; i < W; i++) {
                const px = at(t, i, j), ms = at(t, i, j + 1);
                let v = 0;
                if (P & 1) v += px;
                if (P & 2) v += ms;
                if (M & 1) v -= px;
                if (M & 2) v -= ms;
                out[j * W + i] = clamp(-128, v, 127);
            }
        }
        return out;
    };
    switch ((N << 3) | (VH << 1) | E3) {
        case 0x0: buf = combine(buf); break; // 1-D filtering
        case 0x2: { // 1-D filtering + horizontal enhancement
            const t = new Int32Array(W * H);
            for (let j = 0; j < H; j++) {
                for (let i = 0; i < W; i++) {
                    const px = at(buf, i, j);
                    t[j * W + i] = clamp(0, Math.trunc(px + (2 * px - at(buf, i - 1, j) - at(buf, i + 1, j)) * alpha), 255);
                }
            }
            buf = combine(t);
            break;
        }
        case 0xE: { // 2-D enhancement
            const t = new Int32Array(W * H);
            for (let j = 0; j < H; j++) {
                for (let i = 0; i < W; i++) {
                    const px = at(buf, i, j);
                    const e = 4 * px - at(buf, i - 1, j) - at(buf, i + 1, j) - at(buf, i, j - 1) - at(buf, i, j + 1);
                    t[j * W + i] = clamp(-128, Math.trunc(px + e * alpha), 127);
                }
            }
            buf = t;
            break;
        }
        case 0x1: buf.fill(0); break;
        default: break; // other modes: no filtering
    }

    const out = new Uint8Array(0xE00);
    for (let y = 0; y < CAMERA_H; y++) {
        for (let x = 0; x < W; x++) {
            const v = buf[(y + 4) * W + x] + 128;
            const base = 6 + ((y & 3) * 4 + (x & 3)) * 3;
            const c = v < regs[base] ? 0 : v < regs[base + 1] ? 1 : v < regs[base + 2] ? 2 : 3;
            const color = 3 - c; // brighter = lower colour number
            const o = ((y >> 3) * 16 + (x >> 3)) * 16 + (y & 7) * 2;
            const bit = 0x80 >> (x & 7);
            if (color & 1) out[o] |= bit;
            if (color & 2) out[o + 1] |= bit;
        }
    }
    return out;
}

class PocketCamera {
    constructor(mmu) { this.mmu = mmu; this.regs = new Uint8Array(0x36); this.capRegs = new Uint8Array(0x36); this.load(undefined); }
    ramSize(header) { return header || 131072; }
    cheatRam(addr, val, bank) { cheatRamAt(this.mmu, bank & 0x0F, addr, val); }
    reset() { this.load(undefined); }
    bank0() { return 0; }
    romBank() { return this.bank; }

    writeRom(addr, val) {
        if (addr < 0x2000) this.ramEnabled = (val & 0x0F) === 0x0A;
        else if (addr < 0x4000) { this.bank = val & 0x3F; this.mmu.updateBanks(); }
        else if (addr < 0x6000) {
            this.regsMapped = (val & 0x10) !== 0;
            if (!this.regsMapped) this.ramBank = val & 0x0F;
        }
    }

    busy() { this.poll(); return (this.regs[0] & 1) !== 0; }

    readRam(addr) {
        if (this.regsMapped) {
            if ((addr & 0x7F) !== 0) return 0x00; // write-only registers
            this.poll();
            return this.regs[0];
        }
        if (this.busy()) return 0x00;
        const i = ramIndex(this.mmu.eram, this.ramBank, addr);
        return i < 0 ? 0xFF : this.mmu.eram[i];
    }

    writeRam(addr, val) {
        if (this.regsMapped) {
            const r = addr & 0x7F;
            if (r === 0) this.writeTrigger(val & 7);
            else if (r < 0x36) this.regs[r] = val;
            return;
        }
        if (!this.ramEnabled || this.busy()) return;
        const i = ramIndex(this.mmu.eram, this.ramBank, addr);
        if (i >= 0) { this.mmu.eram[i] = val; this.mmu.ramDirty = true; }
    }

    writeTrigger(v) {
        const wasBusy = this.busy();
        if ((v & 1) && !wasBusy) {
            this.capRegs.set(this.regs);
            this.capRegs[0] = v;
            const exposure = (this.regs[2] << 8) | this.regs[3];
            const mcycles = 32446 + ((this.regs[1] & 0x80) ? 0 : 512) + 16 * exposure;
            const ds = this.mmu.ioHandler && this.mmu.ioHandler.doubleSpeed;
            this.busyUntil = this.mmu.now() + mcycles * 1000 / 1048576 / (ds ? 2 : 1);
        }
        // writing 0 to bit 0 stops a running capture (the image is not written)
        this.regs[0] = v;
    }

    /** Finish a capture whose time is up: write the picture to RAM bank 0. */
    poll() {
        if (!(this.regs[0] & 1) || this.mmu.now() < this.busyUntil) return;
        const img = cameraProcess(this.captureSource(), this.capRegs);
        const e = this.mmu.eram;
        if (e.length >= 0x100 + img.length) { e.set(img, 0x100); this.mmu.ramDirty = true; }
        this.regs[0] &= ~1;
    }

    /**
     * mmu.cameraSource: a function returning a 128x112 greyscale Uint8Array (row-major,
     * 0 = black .. 255 = white), or such an array itself. Missing/invalid: test pattern.
     */
    captureSource() {
        let s = this.mmu.cameraSource;
        try { if (typeof s === 'function') s = s(); } catch (e) { s = null; }
        if (s && s.length >= CAMERA_W * CAMERA_H) return s;
        return cameraTestPattern();
    }

    save() {
        const left = (this.regs[0] & 1) ? Math.max(0, this.busyUntil - this.mmu.now()) : 0;
        return {
            ramEnabled: this.ramEnabled, bank: this.bank, ramBank: this.ramBank, regsMapped: this.regsMapped,
            regs: Array.from(this.regs), capRegs: Array.from(this.capRegs), busyLeft: left,
        };
    }

    load(d) {
        d = d || {};
        this.ramEnabled = !!d.ramEnabled;
        this.bank = num(d.bank, 1) & 0x3F;
        this.ramBank = num(d.ramBank, 0) & 0x0F;
        this.regsMapped = !!d.regsMapped;
        this.regs.fill(0); this.capRegs.fill(0);
        if (Array.isArray(d.regs)) for (let i = 0; i < 0x36 && i < d.regs.length; i++) this.regs[i] = d.regs[i];
        if (Array.isArray(d.capRegs)) for (let i = 0; i < 0x36 && i < d.capRegs.length; i++) this.capRegs[i] = d.capRegs[i];
        this.regs[0] &= 7;
        this.busyUntil = this.mmu.now() + Math.max(0, num(d.busyLeft, 0));
    }
}

// ----------------------------------------------------------------------------
// MMM01 (Pan Docs): starts "unmapped" with the last 32 KiB of the ROM (the menu) at
// 0000-7FFF. Registers extend the MBC1 ones; the extra bits can only be written until
// bit 6 of 0000 ("mapping enable") is set, after which the selected game sees an MBC1.
//  0000: RAM enable (0-3), RAM bank mask (4-5), map (6)
//  2000: ROM bank low (0-4, bits set in the ROM bank mask are write-protected; bit 0 never),
//        ROM bank mid (5-6)
//  4000: RAM bank low (0-1, protected by the RAM bank mask), RAM bank high (2-3),
//        ROM bank high (4-5), MBC1 mode write disable (6)
//  6000: MBC1 mode (0), ROM bank mask (2-5 = mask of bank bits 1-4), multiplex (6)
// ----------------------------------------------------------------------------
class MMM01 {
    constructor(mmu) { this.mmu = mmu; this.load(undefined); }
    ramSize(header) { return header; }
    cheatRam(addr, val, bank) { cheatRamAt(this.mmu, bank & 0x0F, addr, val); }
    reset() { this.load(undefined); }

    lowEff() { // bank 0 of the game (unmasked bits all 0) maps bank 1, like MBC1
        return (this.romLow & ~this.romMask & 0x1F) === 0 ? this.romLow | 1 : this.romLow;
    }

    bank0() {
        if (!this.mapped) return Math.max(0, this.mmu.romBankCount - 2);
        const mid = this.multiplex ? (this.mode ? this.ramLow : this.ramLow & this.ramMask) : this.romMid;
        return (this.romLow & this.romMask) | (mid << 5) | (this.romHigh << 7);
    }

    romBank() {
        if (!this.mapped) return this.mmu.romBankCount - 1;
        const mid = this.multiplex ? this.ramLow : this.romMid;
        return this.lowEff() | (mid << 5) | (this.romHigh << 7);
    }

    ramBankNum() {
        if (this.multiplex) return this.romMid | (this.ramHigh << 2);
        const low = this.mode ? this.ramLow : this.ramLow & this.ramMask;
        return low | (this.ramHigh << 2);
    }

    writeRom(addr, val) {
        if (addr < 0x2000) {
            this.ramEnabled = (val & 0x0F) === 0x0A;
            if (!this.mapped) {
                this.ramMask = (val >> 4) & 3;
                this.mapped = (val & 0x40) !== 0;
            }
        } else if (addr < 0x4000) {
            this.romLow = (this.romLow & this.romMask) | (val & 0x1F & ~this.romMask);
            if (!this.mapped) this.romMid = (val >> 5) & 3;
        } else if (addr < 0x6000) {
            this.ramLow = (this.ramLow & this.ramMask) | (val & 3 & ~this.ramMask);
            if (!this.mapped) {
                this.ramHigh = (val >> 2) & 3;
                this.romHigh = (val >> 4) & 3;
                this.modeLock = (val & 0x40) !== 0;
            }
        } else {
            if (!this.modeLock) this.mode = val & 1;
            if (!this.mapped) {
                this.romMask = ((val >> 2) & 0x0F) << 1;
                this.multiplex = (val & 0x40) !== 0;
            }
        }
        this.mmu.updateBanks();
    }

    readRam(addr) {
        if (!this.ramEnabled) return 0xFF;
        const i = ramIndex(this.mmu.eram, this.ramBankNum(), addr);
        return i < 0 ? 0xFF : this.mmu.eram[i];
    }

    writeRam(addr, val) {
        if (!this.ramEnabled) return;
        const i = ramIndex(this.mmu.eram, this.ramBankNum(), addr);
        if (i >= 0) { this.mmu.eram[i] = val; this.mmu.ramDirty = true; }
    }

    save() {
        return {
            mapped: this.mapped, ramEnabled: this.ramEnabled, romLow: this.romLow, romMid: this.romMid,
            romHigh: this.romHigh, romMask: this.romMask, ramLow: this.ramLow, ramHigh: this.ramHigh,
            ramMask: this.ramMask, mode: this.mode, modeLock: this.modeLock, multiplex: this.multiplex,
        };
    }

    load(d) {
        d = d || {};
        this.mapped = !!d.mapped;
        this.ramEnabled = !!d.ramEnabled;
        this.romLow = num(d.romLow, 0) & 0x1F;
        this.romMid = num(d.romMid, 0) & 3;
        this.romHigh = num(d.romHigh, 0) & 3;
        this.romMask = num(d.romMask, 0) & 0x1E;
        this.ramLow = num(d.ramLow, 0) & 3;
        this.ramHigh = num(d.ramHigh, 0) & 3;
        this.ramMask = num(d.ramMask, 0) & 3;
        this.mode = num(d.mode, 0) & 1;
        this.modeLock = !!d.modeLock;
        this.multiplex = !!d.multiplex;
    }
}

/** MMM01 ROMs carry the real header in the last 32 KiB: its offset, or 0. */
function mmm01HeaderBase(rom) {
    const n = rom.length;
    if (n <= 0x8000) return 0;
    const base = n - 0x8000;
    const t = rom[base + 0x147];
    if (t < 0x0B || t > 0x0D) return 0;
    for (let i = 0x104; i < 0x134; i++) if (rom[base + i] !== rom[i]) return 0; // same logo
    return base;
}

// ----------------------------------------------------------------------------
// MBC6 (Net de Get: Minigame @ 100). Sources: Pan Docs "MBC6" (registers, flash commands and
// status bytes, from endrift's GBDev forum thread) and mGBA src/gb/mbc/mbc.c (_GBMBC6: register
// decoding, ROM/flash window selection, SRAM halves). mGBA does not emulate the flash commands;
// those follow Pan Docs and the MX29F008 data sheet behaviour it describes.
//  0000-03FF RAM enable (0A)    0400 RAM bank A (A000-AFFF, 4 KiB banks)   0800 RAM bank B (B000-BFFF)
//  0C00 flash enable (bit 0)    1000 flash write enable (bit 0)
//  2000 bank A (4000-5FFF, 8 KiB)  2800 A: 00 = ROM, 08 = flash     3000 bank B (6000-7FFF)  3800 B select
// The flash (1 MiB, 8 sectors of 128 KiB, plus a hidden 256 byte region) is a command chip at
// 4000-7FFF: AA@5555, 55@2AAA (chip addresses = bank*8K + offset), then 90 ID, A0 program, 80+AA 55+30/10
// erase sector / chip, 60+AA 55+04/E0/40/20 hidden erase / hidden program / unprotect / protect sector 0,
// 77+AA 55+77 read hidden region, F0 exit. Erase and program complete instantly (status reads 80;
// bit 1 = sector 0 protected). Programming ANDs a 128 byte page that is committed when all 128 bytes
// were written or when an address is written twice (the "write the last byte again" of Pan Docs).
// Sector 0 and the hidden region are only writable with flash write enable set (and, for sector 0,
// not protected by command). Battery data: RAM (default 32 KiB) + the flash (mGBA layout), our own
// save also keeps the hidden region and the protect flag.
// ----------------------------------------------------------------------------
const MBC6_FLASH = 0x100000;
const MBC6_MISS = -0x40000000; // romBankOffset that is never inside the ROM: reads go to readRom()
const F_ARRAY = 0, F_ID = 1, F_PROGRAM = 2, F_STATUS = 3, F_HIDDEN = 4, F_PROGRAM_HIDDEN = 5;

class MBC6 {
    constructor(mmu) {
        this.mmu = mmu;
        this.flash = new Uint8Array(MBC6_FLASH).fill(0xFF);
        this.hiddenRegion = new Uint8Array(256).fill(0xFF);
        this.page = new Uint8Array(128);
        this.pageWritten = new Uint8Array(128);
        this.flashVersion = 0;      // bumped by every flash change (savestate string cache)
        this.flashCache = null;     // { version, text }
        this.load(undefined);
    }

    get extraSizes() { return [MBC6_FLASH, MBC6_FLASH + 257]; }
    ramSize(header) { return header > 0 ? header : 32768; }
    reset() { this.load(undefined); }
    bank0() { return 0; }
    romBank() { return this.bankA >> 1; } // 16 KiB view for display

    n8() { return Math.max(1, Math.ceil(this.mmu.rom.length / 8192)); }

    /** Offset for the MMU's fast path when both windows show consecutive ROM banks, else a miss. */
    romOffset() {
        if (this.flashA || this.flashB) return MBC6_MISS;
        const n = this.n8();
        const a = this.bankA % n, b = this.bankB % n;
        return b === a + 1 ? a * 8192 - 0x4000 : MBC6_MISS;
    }

    readRom(addr) {
        if (addr < 0x4000 || addr >= 0x8000) return 0xFF;
        const a = addr < 0x6000;
        const off = addr & 0x1FFF;
        if (a ? this.flashA : this.flashB) {
            if (!this.flashEn) return 0xFF;
            return this.flashRead((a ? this.bankA : this.bankB) * 8192 + off);
        }
        const v = this.mmu.rom[(a ? this.bankA : this.bankB) % this.n8() * 8192 + off];
        return v === undefined ? 0xFF : v;
    }

    writeRom(addr, val) {
        if (addr < 0x4000) {
            switch (addr >> 10) {
                case 0: this.ramEn = (val & 0x0F) === 0x0A; return;
                case 1: this.ramBankA = val & 7; return;
                case 2: this.ramBankB = val & 7; return;
                case 3: this.flashEn = (val & 1) !== 0; return;
                case 4: this.flashWe = (val & 1) !== 0; return;
                case 8: case 9: this.bankA = val & 0x7F; break;
                case 10: case 11: this.flashA = (val & 0x08) !== 0; break;
                case 12: case 13: this.bankB = val & 0x7F; break;
                case 14: case 15: this.flashB = (val & 0x08) !== 0; break;
                default: return;
            }
            this.mmu.updateBanks();
            return;
        }
        if (addr >= 0x8000 || !this.flashEn) return;
        const a = addr < 0x6000;
        if (!(a ? this.flashA : this.flashB)) return; // ROM window: writes ignored
        this.flashWrite((a ? this.bankA : this.bankB) * 8192 + (addr & 0x1FFF), val);
    }

    ramIdx(half, addr) {
        const e = this.mmu.eram, size = e.length;
        if (size === 0) return -1;
        if (size < 4096) return addr & (size - 1);
        return ((half ? this.ramBankB : this.ramBankA) % (size >> 12)) * 4096 + (addr & 0xFFF);
    }

    readRam(addr) {
        if (!this.ramEn) return 0xFF;
        const i = this.ramIdx(addr >= 0xB000, addr);
        return i < 0 ? 0xFF : this.mmu.eram[i];
    }

    writeRam(addr, val) {
        if (!this.ramEn) return;
        const i = this.ramIdx(addr >= 0xB000, addr);
        if (i >= 0) { this.mmu.eram[i] = val; this.mmu.ramDirty = true; }
    }

    cheatRam(addr, val, bank) {
        const e = this.mmu.eram;
        if (e.length < 4096) return;
        e[(bank % (e.length >> 12)) * 4096 + (addr & 0xFFF)] = val;
        this.mmu.ramDirty = true;
    }

    // ---- flash chip ----
    sector0Open() { return this.flashWe && !this.prot0; }

    flashRead(chip) {
        chip &= 0xFFFFF;
        switch (this.fmode) {
            case F_ID: return (chip & 1) ? 0x81 : 0xC2;
            case F_STATUS: case F_PROGRAM: case F_PROGRAM_HIDDEN: return 0x80 | (this.prot0 ? 0x02 : 0);
            case F_HIDDEN: return this.hiddenRegion[chip & 0xFF];
            default: return this.flash[chip];
        }
    }

    touch() { this.flashVersion++; this.mmu.ramDirty = true; }

    flashWrite(chip, val) {
        chip &= 0xFFFFF;
        // in program mode every byte is data (F0 included); the page is committed by a repeated address
        if (this.fmode === F_PROGRAM || this.fmode === F_PROGRAM_HIDDEN) { this.programByte(chip, val); return; }
        if (val === 0xF0) { this.fmode = F_ARRAY; this.fstate = 0; this.fprefix = 0; this.pageCount = 0; return; }
        const lo = chip & 0x7FFF;
        switch (this.fstate) {
            case 0:
                this.fstate = (lo === 0x5555 && val === 0xAA) ? 1 : 0;
                return;
            case 1:
                this.fstate = (lo === 0x2AAA && val === 0x55) ? 2 : 0;
                return;
        }
        // third cycle: the command
        this.fstate = 0;
        const prefix = this.fprefix;
        if (prefix === 0) {
            if (lo !== 0x5555) return;
            switch (val) {
                case 0x90: this.fmode = F_ID; break;
                case 0xA0: this.fmode = F_PROGRAM; this.pageCount = 0; break;
                case 0x80: case 0x60: case 0x77: this.fprefix = val; break;
            }
            return;
        }
        this.fprefix = 0;
        if (prefix === 0x77) { if (val === 0x77 && lo === 0x5555) this.fmode = F_HIDDEN; return; }
        if (prefix === 0x80) {
            if (val === 0x30) this.eraseSector(chip >> 17);
            else if (val === 0x10 && lo === 0x5555) for (let s = 0; s < 8; s++) this.eraseSector(s);
            else return;
            this.fmode = F_STATUS;
            return;
        }
        // prefix 0x60: hidden region and sector 0 protection (need flash write enable)
        if (lo !== 0x5555 || !this.flashWe) return;
        switch (val) {
            case 0x04: this.hiddenRegion.fill(0xFF); this.touch(); this.fmode = F_STATUS; break;
            case 0xE0: this.fmode = F_PROGRAM_HIDDEN; this.pageCount = 0; break;
            case 0x40: this.prot0 = false; this.touch(); this.fmode = F_STATUS; break;
            case 0x20: this.prot0 = true; this.touch(); this.fmode = F_STATUS; break;
        }
    }

    eraseSector(s) {
        if (s === 0 && !this.sector0Open()) return;
        this.flash.fill(0xFF, s * 0x20000, (s + 1) * 0x20000);
        this.touch();
    }

    programByte(chip, val) {
        const base = chip & ~0x7F, idx = chip & 0x7F;
        if (this.pageCount === 0) this.pageBase = base;
        else if (base !== this.pageBase) { this.commitPage(); this.pageBase = base; }
        if (this.pageWritten[idx]) { this.commitPage(); this.fmode = F_STATUS; return; } // the "write again" commit
        this.page[idx] = val;
        this.pageWritten[idx] = 1;
        if (++this.pageCount === 128) { this.commitPage(); this.fmode = F_STATUS; }
    }

    commitPage() {
        const hiddenMode = this.fmode === F_PROGRAM_HIDDEN;
        const base = this.pageBase;
        const writable = hiddenMode ? this.flashWe : (base >= 0x20000 || this.sector0Open());
        if (writable) {
            const dst = hiddenMode ? this.hiddenRegion : this.flash;
            const o = hiddenMode ? base & 0x80 : base;
            for (let i = 0; i < 128; i++) if (this.pageWritten[i]) dst[o + i] &= this.page[i];
            this.touch();
        }
        this.pageWritten.fill(0);
        this.pageCount = 0;
    }

    exportExtra(std) {
        const out = new Uint8Array(std ? MBC6_FLASH : MBC6_FLASH + 257);
        out.set(this.flash);
        if (!std) { out.set(this.hiddenRegion, MBC6_FLASH); out[MBC6_FLASH + 256] = this.prot0 ? 1 : 0; }
        return out;
    }

    importExtra(u8) {
        if (!u8 || u8.length < MBC6_FLASH) return;
        this.flash.set(u8.subarray(0, MBC6_FLASH));
        if (u8.length >= MBC6_FLASH + 257) {
            this.hiddenRegion.set(u8.subarray(MBC6_FLASH, MBC6_FLASH + 256));
            this.prot0 = u8[MBC6_FLASH + 256] === 1;
        }
        this.flashVersion++;
    }

    save() {
        if (this.flashCache === null || this.flashCache.version !== this.flashVersion) {
            this.flashCache = { version: this.flashVersion, text: u8ToB64(this.flash) };
        }
        return {
            ramEn: this.ramEn, ramBankA: this.ramBankA, ramBankB: this.ramBankB,
            flashEn: this.flashEn, flashWe: this.flashWe, bankA: this.bankA, bankB: this.bankB,
            flashA: this.flashA, flashB: this.flashB, prot0: this.prot0,
            fmode: this.fmode, fstate: this.fstate, fprefix: this.fprefix, pageBase: this.pageBase,
            page: Array.from(this.page), pageWritten: Array.from(this.pageWritten), pageCount: this.pageCount,
            hiddenRegion: Array.from(this.hiddenRegion), flash: this.flashCache.text,
        };
    }

    load(d) {
        const fresh = d === undefined;
        d = d || {};
        this.ramEn = !!d.ramEn;
        this.ramBankA = num(d.ramBankA, 0) & 7;
        this.ramBankB = num(d.ramBankB, 0) & 7;
        this.flashEn = !!d.flashEn;
        this.flashWe = !!d.flashWe;
        this.bankA = num(d.bankA, 2) & 0x7F;
        this.bankB = num(d.bankB, 3) & 0x7F;
        this.flashA = !!d.flashA;
        this.flashB = !!d.flashB;
        this.fmode = clamp(0, num(d.fmode, F_ARRAY) | 0, F_PROGRAM_HIDDEN);
        this.fstate = clamp(0, num(d.fstate, 0) | 0, 2);
        this.fprefix = num(d.fprefix, 0) & 0xFF;
        this.pageBase = num(d.pageBase, 0) & 0xFFF80;
        this.pageCount = clamp(0, num(d.pageCount, 0) | 0, 128);
        this.page.fill(0); this.pageWritten.fill(0);
        if (Array.isArray(d.page)) for (let i = 0; i < 128 && i < d.page.length; i++) this.page[i] = d.page[i];
        if (Array.isArray(d.pageWritten)) for (let i = 0; i < 128 && i < d.pageWritten.length; i++) this.pageWritten[i] = d.pageWritten[i] ? 1 : 0;
        if (!fresh) {
            // the flash is persistent: power-on keeps it, a savestate replaces it
            if (typeof d.flash === 'string') { this.flash.set(b64ToU8(d.flash).subarray(0, MBC6_FLASH)); this.flashVersion++; }
            if (Array.isArray(d.hiddenRegion)) for (let i = 0; i < 256 && i < d.hiddenRegion.length; i++) this.hiddenRegion[i] = d.hiddenRegion[i];
            this.prot0 = !!d.prot0;
        } else if (this.prot0 === undefined) this.prot0 = false;
    }
}

// ----------------------------------------------------------------------------
// TAMA5 (Bandai, Tamagotchi 3). Source: mGBA src/gb/mbc/tama5.c (register protocol, RTC pages,
// save layout) and its headers; Pan Docs only lists the cartridge type. The cartridge exposes
// two bytes at A000-BFFF: A001 selects a register number (written byte), A000 writes the low
// nybble of its value to the selected register (0-7) or, read back, returns data depending on
// the register selected (A = 0xF1 "ready", C/D = low/high nybble of the result, others F1).
//   regs 0,1  ROM bank low/high nybble (16 KiB bank = lo | hi << 4 at 4000-7FFF)
//   regs 4,5  write data low/high nybble       regs 6,7  address high/low (a 5-bit address with reg6 bit 0)
// Writing reg 7 runs the command selected by reg6 >> 1: 0 write the data byte to the 32 byte RAM,
// 1 (read RAM, done on the C/D read), 2 clock/alarm commands by address (0 timer off, 1 timer on,
// 4 minutes, 5 hours written from data; 6 / 7 read minutes / hours; 10 / 11 alarm off / on), 4 RTC
// page access (reg4 = location, reg5 = data nybble, reg7 = 0/2/4/6 write timer/alarm/free0/free1,
// 1/3/5/7 read them). Each RTC page is 16 nybbles (secs, mins, hours, week, day, month, year,
// 12/24h and leap-year counter in the alarm page, flags in location D). The clock follows
// mmu.now(); its state is saved after the RAM in mGBA's 40 byte layout (4 pages of 8 packed bytes
// and a u64 unix time).
// ----------------------------------------------------------------------------
const TAMA_MASK_TIMER = [0xF, 0x7, 0xF, 0x7, 0xF, 0x3, 0x7, 0xF, 0x3, 0xF, 0x1, 0xF, 0xF, 0, 0, 0];
const TAMA_MASK_ALARM = [0, 0, 0xF, 0x7, 0xF, 0x3, 0x7, 0xF, 0x3, 0, 0x1, 0x3, 0, 0, 0, 0];
const TAMA_EXTRA = 40;
const DAYS_IN_MONTH = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

class TAMA5 {
    constructor(mmu) {
        this.mmu = mmu;
        this.regs = new Uint8Array(8);
        this.timer = new Uint8Array(16);
        this.alarm = new Uint8Array(16);
        this.free0 = new Uint8Array(16);
        this.free1 = new Uint8Array(16);
        this.load(undefined);
    }

    get extraSizes() { return [TAMA_EXTRA]; }
    ramSize() { return 32; }
    reset() { this.load(undefined); }
    bank0() { return 0; }
    romBank() { return this.regs[0] | (this.regs[1] << 4); }
    writeRom() {}

    addr5() { return ((this.regs[6] << 4) & 0x10) | this.regs[7]; }
    page(i) { return i === 0 ? this.timer : i === 1 ? this.alarm : i === 2 ? this.free0 : this.free1; }

    writeRam(addr, val) {
        if (addr & 1) { this.reg = val & 0xFF; return; }
        if (this.reg >= 8) return;
        val &= 0xF;
        const r = this.regs;
        r[this.reg] = val;
        if (this.reg < 2) { this.mmu.updateBanks(); return; }
        if (this.reg !== 7) return;
        const address = this.addr5();
        const out = r[4] | (r[5] << 4);
        switch (r[6] >> 1) {
            case 0: // RAM write
                if (address < this.mmu.eram.length) { this.mmu.eram[address] = out; this.mmu.ramDirty = true; }
                break;
            case 2: this.command(address, out); break;
            case 4: { // RTC page access
                const loc = r[4];
                if (loc >= 0xD) break;
                const data = r[5];
                switch (r[7]) {
                    case 0: this.timer[loc] = data & TAMA_MASK_TIMER[loc]; break;
                    case 2: this.alarm[loc] = data & TAMA_MASK_ALARM[loc]; break;
                    case 4: this.free0[loc] = data; break;
                    case 6: this.free1[loc] = data; break;
                }
                this.mmu.ramDirty = true;
                break;
            }
        }
    }

    command(address, out) {
        const pages = [this.timer, this.alarm, this.free0, this.free1];
        const flagAnd = (m) => { for (const p of pages) p[0xD] &= m; };
        const flagOr = (m) => { for (const p of pages) p[0xD] |= m; };
        switch (address) {
            case 0x00: this.latch(); this.disabled = true; flagAnd(0x7); break;       // timer off
            case 0x01: this.latch(); this.disabled = false; this.timer[0] = 0; this.timer[1] = 0; flagOr(0x8); break; // timer on, seconds reset
            case 0x04: this.timer[2] = out & 0xF; this.timer[3] = out >> 4; break;     // set minutes
            case 0x05: this.timer[4] = out & 0xF; this.timer[5] = out >> 4; break;     // set hours
            case 0x10: flagAnd(0xB); break;                                            // alarm off
            case 0x11: flagOr(0x4); break;                                             // alarm on
            default: return;
        }
        this.mmu.ramDirty = true;
    }

    readRam(addr) {
        if (addr & 1) return 0xFF;
        const r = this.regs;
        if (this.reg === 0x0A) return 0xF1;
        if (this.reg !== 0x0C && this.reg !== 0x0D) return 0xF1;
        let value = 0xF0;
        const address = this.addr5();
        switch (r[6] >> 1) {
            case 1: value = address < this.mmu.eram.length ? this.mmu.eram[address] : 0xFF; break;
            case 2:
                this.latch();
                if (address === 6) value = (this.timer[3] << 4) | this.timer[2];
                else if (address === 7) value = (this.timer[5] << 4) | this.timer[4];
                else value = address;
                break;
            case 4:
                if (this.reg === 0x0D) break; // the high nybble of an RTC read is not defined
                this.latch();
                if (r[4] > 0xD) { value = 0; break; }
                if (r[7] & 1) value = this.page(r[7] >> 1)[r[4]];
                break;
        }
        if (this.reg === 0x0D) value >>= 4;
        return value | 0xF0;
    }

    cheatRam(addr, val) { // 32 byte RAM, no banks
        const e = this.mmu.eram;
        if (e.length) { e[addr & 0x1F] = val; this.mmu.ramDirty = true; }
    }

    /** Advance the clock to mmu.now() (whole seconds; nothing counts while the timer is off). */
    latch() {
        const nowS = Math.floor(this.mmu.now() / 1000);
        const t = nowS - this.last;
        this.last = nowS;
        if (!(t > 0) || this.disabled) return;
        const T = this.timer;
        const is24 = this.alarm[0xA] !== 0;
        let h;
        if (is24) h = T[4] + T[5] * 10;
        else h = T[4] + (T[5] & 1) * 10 + ((T[5] & 2) ? 12 : 0);
        const total = T[0] + T[1] * 10 + 60 * (T[2] + T[3] * 10 + 60 * h) + t;
        const days = Math.floor(total / 86400);
        const rem = total - days * 86400;
        const sec = rem % 60, min = Math.floor(rem / 60) % 60, hour = Math.floor(rem / 3600);
        T[0] = sec % 10; T[1] = Math.floor(sec / 10);
        T[2] = min % 10; T[3] = Math.floor(min / 10);
        if (is24) { T[4] = hour % 10; T[5] = Math.floor(hour / 10); }
        else { const h12 = hour % 12; T[4] = h12 % 10; T[5] = Math.floor(h12 / 10) | (hour >= 12 ? 2 : 0); }
        if (days > 0) this.advanceDays(days);
        this.mmu.ramDirty = true;
    }

    advanceDays(days) {
        const T = this.timer;
        T[6] = (T[6] + days) % 7;
        let day = T[7] + T[8] * 10, month = T[9] + T[10] * 10, year = T[11] + T[12] * 10;
        let leap = this.alarm[0xB] & 3;
        if (month >= 1 && month <= 12 && day >= 1) {
            for (let n = days % 36525; n > 0; n--) { // 100 years: the 2 digit year and the leap counter both repeat
                const dim = DAYS_IN_MONTH[month] + (month === 2 && leap === 0 ? 1 : 0);
                if (++day > dim) {
                    day = 1;
                    if (++month > 12) { month = 1; year = (year + 1) % 100; leap = (leap + 1) & 3; }
                }
            }
        }
        T[7] = day % 10; T[8] = Math.floor(day / 10);
        T[9] = month % 10; T[10] = Math.floor(month / 10);
        T[11] = year % 10; T[12] = Math.floor(year / 10);
        this.alarm[0xB] = leap;
    }

    exportExtra() {
        this.latch();
        const out = new Uint8Array(TAMA_EXTRA);
        const pages = [this.timer, this.alarm, this.free0, this.free1];
        for (let p = 0; p < 4; p++) for (let i = 0; i < 8; i++) out[p * 8 + i] = pages[p][i * 2] | (pages[p][i * 2 + 1] << 4);
        const dv = new DataView(out.buffer);
        dv.setUint32(32, this.last % 0x100000000, true);
        dv.setUint32(36, Math.floor(this.last / 0x100000000), true);
        return out;
    }

    importExtra(u8) {
        if (!u8 || u8.length < TAMA_EXTRA) return;
        const pages = [this.timer, this.alarm, this.free0, this.free1];
        for (let p = 0; p < 4; p++) for (let i = 0; i < 8; i++) { pages[p][i * 2] = u8[p * 8 + i] & 0xF; pages[p][i * 2 + 1] = u8[p * 8 + i] >> 4; }
        const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
        const ts = dv.getUint32(32, true) + dv.getUint32(36, true) * 0x100000000;
        const nowS = Math.floor(this.mmu.now() / 1000);
        this.last = Number.isFinite(ts) && ts > 0 && ts <= nowS ? ts : nowS;
        this.disabled = !(this.timer[0xD] & 8);
        this.timer[0xD] &= 0xC;
        this.alarm[0xD] = (this.alarm[0xD] & 0xC) | 1;
        this.free0[0xD] = (this.free0[0xD] & 0xC) | 2;
        this.free1[0xD] = (this.free1[0xD] & 0xC) | 3;
    }

    save() {
        this.latch();
        return {
            reg: this.reg, regs: Array.from(this.regs), disabled: this.disabled, last: this.last,
            timer: Array.from(this.timer), alarm: Array.from(this.alarm),
            free0: Array.from(this.free0), free1: Array.from(this.free1),
        };
    }

    load(d) {
        d = d || {};
        this.reg = num(d.reg, 0) & 0xFF;
        this.regs.fill(0);
        if (Array.isArray(d.regs)) for (let i = 0; i < 8 && i < d.regs.length; i++) this.regs[i] = d.regs[i] & 0xF;
        else this.regs.fill(0);
        this.disabled = !!d.disabled;
        this.last = num(d.last, Math.floor(this.mmu.now() / 1000)); // unix seconds of the last latch
        const fill = (a, src, id) => {
            a.fill(0);
            if (Array.isArray(src)) for (let i = 0; i < 16 && i < src.length; i++) a[i] = src[i] & 0xF;
            else a[0xD] = id;
        };
        fill(this.timer, d.timer, 0); fill(this.alarm, d.alarm, 1);
        fill(this.free0, d.free0, 2); fill(this.free1, d.free1, 3);
    }
}

/** Mapper object for cartridge type byte `type`, or null (handled by the MMU itself). */
function createMapper(type, mmu) {
    switch (type) {
        case 0x20: return new MBC6(mmu);
        case 0x22: return new MBC7(mmu);
        case 0xFD: return new TAMA5(mmu);
        case 0xFF: return new HuC1(mmu);
        case 0xFE: return new HuC3(mmu);
        case 0xFC: return new PocketCamera(mmu);
        case 0x0B: case 0x0C: case 0x0D: return new MMM01(mmu);
        default: return null;
    }
}

/** mmu.mbcType values for the mappers above (for logs and savestates). */
const MAPPER_MBC_TYPE = { 0x20: 6, 0xFD: 0xC5, 0x22: 7, 0xFF: 0xC1, 0xFE: 0xC3, 0xFC: 0xCA, 0x0B: 0x0B, 0x0C: 0x0B, 0x0D: 0x0B };

return { MMU, MBC7, HuC1, HuC3, CAMERA_W, CAMERA_H, cameraTestPattern, cameraProcess, PocketCamera, MMM01, mmm01HeaderBase, MBC6, TAMA5, createMapper, MAPPER_MBC_TYPE };
})();

// ---- js/apu.js ----
__modules["apu"] = (function () {
// Pulse duty waveforms: 12.5%, 25%, 50%, 75%
const DUTY_TABLE = [
    [0, 0, 0, 0, 0, 0, 0, 1],
    [1, 0, 0, 0, 0, 0, 0, 1],
    [1, 0, 0, 0, 0, 1, 1, 1],
    [0, 1, 1, 1, 1, 1, 1, 0]
];

// ---------------------------------------------------------------------------
// Timing model (after SameBoy Core/apu.c, read-only reference).
//
// The APU runs on a 2 MHz clock: one APU tick = APU_TICK system cycles. `clk` counts system
// cycles since the APU was powered on, so the tick count is clk >> 1. The pulse and noise
// units and the channel-1 sweep run at 1 MHz, derived from the 2 MHz clock by a divider
// whose phase SameBoy calls lf_div: 1 at power-on (GB_apu_init), toggled by every 2 MHz tick
// (GB_apu_run: `lf_div ^= cycles & 1`), so lfDiv = 1 ^ ((clk >> 1) & 1). A 1 MHz edge (the
// unit SameBoy counts as sweep_cycles) is a tick on which lf_div becomes 0: clk = 2 mod 4.
// A CPU access sees the APU at the end of its M-cycle (cpu.js T_WRITE / T_READ), which is
// what SameBoy's GB_apu_write / GB_apu_read see after GB_apu_run(force); in single speed an
// M-cycle is 2 ticks (lfDiv is 1 at every access), in CGB double speed 1 tick (it alternates).
//
// Hardware revisions where SameBoy distinguishes them: DMG, CGB-C (also stands for CGB-0..B),
// CGB-D and CGB-E. SameBoy's model enum orders them DMG < CGB-C < CGB-D < CGB-E, and its
// `model <= GB_MODEL_CGB_C` tests include the DMG; the numbers below keep that order.
// ---------------------------------------------------------------------------
const APU_TICK = 2;               // system cycles per 2 MHz APU tick
const CLK_MASK = 0x3FFFFFFF;      // clk wraps here (a multiple of every phase it is used for)
const MODEL_DMG = 0;
const MODEL_CGB_C = 3;
const MODEL_CGB_D = 4;
const MODEL_CGB_E = 5;
// Game Boy Advance (AGB/AGS) in its GBC mode: SameBoy GB_MODEL_AGB_A = 0x207, above CGB_E (0x205), so every
// `<= CGB_C` / `< CGB_D` test treats it like a late CGB and SameBoy's AGB conditionals read `model > CGB_E`.
const MODEL_AGB = 7;
const CGB_REVISIONS = { C: MODEL_CGB_C, D: MODEL_CGB_D, E: MODEL_CGB_E, AGB: MODEL_AGB };
// NR10 write while a sweep calculation's reload timer has just expired, CGB-C double speed
// (SameBoy nr10_write_glitch: "Two of my CGB-Cs, CGB-A" instance table).
const NR10_CORRUPTION = [7, 7, 5, 7, 3, 3, 5, 7];
// NR43 write on the tick the noise counter reloaded: extra 2 MHz ticks before the next
// increment, by alignment (SameBoy GB_apu_write NR43: {2,1,0,3} above CGB-C, {2,1,4,3} up to it).
const NOISE_RELOAD_ALIGN = [2, 1, 0, 3];
const NOISE_RELOAD_ALIGN_OLD = [2, 1, 4, 3];
// NRx2 write while the channel is running (CGB-E behaviour, SameSuite channel_*_volume/nrx2_glitch):
// the volume changes depending on the old and new register values (zombie mode).
function envelopeWriteGlitch(ch, val) {
    const oldInc = ch.envDir === 1, newInc = (val & 8) !== 0;
    const oldPeriod = ch.envPeriod, newPeriod = val & 7;
    let v = ch.vol;
    if (newInc) {
        if (oldPeriod === 0) v += 1; else if (!oldInc) v += 2;
        if (!oldInc) v = 16 - v;
    } else {
        if (oldInc) v = 16 - v;
        if (oldPeriod === 0 && newPeriod !== 0) v -= 1;
    }
    ch.vol = v & 15;
    if (oldPeriod === 0 && newPeriod !== 0) {
        // Enabling the envelope reloads its counter and makes the next even DIV-APU event tick it
        ch.envTimer = newPeriod;
        ch.envExtra = true;
    }
}

const MAX_RATE_ADJ = 0.005;     // dynamic rate control limit (+-0.5 %)
const WORKLET_RING_FRAMES = 8192; // must match audio-worklet.js

// The PSG at the boot ROM's hand-over (PC=0100) as Gambatte sets it, setPostBiosState (initstate.cpp):
//   spu.cycleCounter = (cgb ? 0x1E00 : 0x2400) | (cc >> 1 & 0x1FF)      -> frame sequencer position (>> 12) & 7
//   ch1.duty.pos = cgb ? 6 : 3
//   ch1.duty.nextPosUpdate = (spu.cycleCounter & ~1) + (cgb ? (37 - agb) * 2 : 69 * 2)
// with cc = 0x102A0 (+4 on the AGB) / 0x102A0 + 0x8D2C, so cc >> 1 is even and the next duty step is
// exactly that many 2 MHz ticks ahead. Gambatte's values for the CGB hold for a CGB-flagged cartridge
// (the compat-mode boot path of a DMG cartridge takes longer and is not covered by them).
// DMG cross-check against the boot ROM itself: its listing's instruction sequence (VRAM clear, NR52=80
// NR11=80 NR12=F3, logo, the scroll loop polling LY=90 with the two NR13/NR14 notes at H=62/64, logo and
// header check, FF50 write) run through this core from power-on to PC=0100 takes 23440324 cycles: with
// Gambatte's power-on DIV phase (setInitState: cc = 8, divLastUpdate = 0) DIV ends at 0xABCC (mooneye
// boot_div), the NR52 and last NR14 writing instructions start 23210896 and 5621852 cycles before, and the APU this core
// computes from those writes is at frame-sequencer step 1 with ch1 at duty position 2, 24 cycles before
// its step to 3 - the same steps as Gambatte's position 3 with the next step 276 cycles ahead.
// (No CGB boot ROM listing is at hand; the CGB values rest on Gambatte alone.)
function postBootPsg(cgb, agb) {
    const count = cgb ? 0x1E00 : 0x2400;
    return { fsPos: (count >> 12) & 7, pos: cgb ? 6 : 3, next: cgb ? (37 - (agb ? 1 : 0)) * 2 : 69 * 2 };
}

const DMG_POWER_ON_WAVE = [0x84, 0x40, 0x43, 0xAA, 0x2D, 0x78, 0x92, 0x3C, 0x60, 0x59, 0x59, 0xB0, 0x34, 0xB8, 0x2E, 0xDA];

class APU {
    constructor() {
        this.ctx = null;
        this.enabled = false;

        // Hardware model for model-specific APU quirks (power-off length counters,
        // wave RAM access while playing, DMG wave retrigger corruption).
        // Set apu.cgbMode explicitly, or set apu.mmu (anything with a boolean
        // cgbMode) and reset()/load() pick it up. Unknown -> CGB behaviour (no
        // DMG-only quirks).
        this.cgbMode = true;
        this.mmu = null;
        // CGB revision for the quirks SameBoy models per revision ('C' stands for CGB-0..C,
        // 'D', 'E'; 'AGB' = Game Boy Advance, also selected by cpu.gbaMode). Configuration, not machine state.
        // SameSuite targets CGB-E.
        this.cgbRevision = 'E';

        // Audio Registers
        this.nr10 = 0; this.nr11 = 0; this.nr12 = 0; this.nr13 = 0; this.nr14 = 0;
        this.nr21 = 0; this.nr22 = 0; this.nr23 = 0; this.nr24 = 0;
        this.nr30 = 0; this.nr31 = 0; this.nr32 = 0; this.nr33 = 0; this.nr34 = 0;
        this.nr41 = 0; this.nr42 = 0; this.nr43 = 0; this.nr44 = 0;
        this.nr50 = 0; this.nr51 = 0; this.nr52 = 0;

        // Internal State
        this.leftEn = [false, false, false, false];
        this.rightEn = [false, false, false, false];
        this.leftMask = 0;  // bit i set = channel i+1 routed left (mirrors leftEn)
        this.rightMask = 0;

        // Frame Sequencer (DIV-APU). It is clocked by the falling edge of system counter
        // bit 12 (DIV bit 4; bit 13 = DIV bit 5 in CGB double speed, where the counter runs
        // at twice the system clock). `fsTimer` is that counter's low bits in system
        // T-cycles: fsTimer === (divCounter >> doubleSpeed) & 0x1FFF at all times. IO keeps
        // it so (reset, DIV write / STOP -> divReset(); the counter stopped during a speed
        // switch -> divStopped), so a DIV-APU event fires exactly when the DIV bit falls.
        this.fsTimer = 0;
        this.divStopped = false; // system counter halted (CGB speed switch): no DIV-APU events
        this.fsStep = 0;
        this.fsSkip = false;
        this.fsPending = false; // DIV-APU event due before the next APU tick (see stepChunk)
        // The 2 MHz tick grid is odd relative to the CPU's M-cycles (CGB double speed): the DIV-APU event
        // then reaches the APU one M-cycle later (AGE spsw-ch2-lc-delay: "length counter ticks are delayed
        // by 1 m-cycle" after the first, third, ... switch to double speed, not after the second).
        // Gambatte keeps this as the parity of PSG::lastUpdate_: odd after a power-on in normal speed,
        // even after one in double speed, and flipped by every switch back to normal speed.
        this.gridOdd = true;
        this.mLen = 4;          // system cycles per CPU M-cycle (2 in CGB double speed), set by step()
        // Gambatte's PSG clock bookkeeping (sound.cpp), kept to time a pulse retrigger against a duty
        // step that is just due (see pulseNearStep): gcc = CPU T-cycles (Gambatte's cpu cycle counter, 4
        // per M-cycle in either speed), gLast = PSG::lastUpdate_, gCount = PSG::cycleCounter_ (2 MHz ticks).
        this.gcc = 0;
        this.gLast = 0;
        this.gCount = 0;
        this.clk = 0; // system cycles since power-on, mod CLK_MASK + 1 (lfDiv, noise alignment)
        this.duringDivWrite = false; // a DIV write is clocking the frame sequencer (SameBoy during_div_write)

        // Channel-1 sweep pipeline (SameBoy GB_apu_t fields in brackets). The new frequency is
        // computed at a sweep tick from the addend of the previous calculation; the addend for the
        // next one and its overflow check only complete sweepReload + sweepCalc 1 MHz edges later.
        this.sweepCountdown = 0;     // [square_sweep_countdown] 3-bit, +1 per sweep tick, calculates at 7
        this.sweepCalc = 0;          // [square_sweep_calculate_countdown] 1 MHz edges, starts at the shift
        this.sweepReload = 0;        // [square_sweep_calculate_countdown_reload_timer] 1 MHz edges first
        this.sweepAddend = 0;        // [sweep_length_addend]
        this.sweepShadow = 0;        // [shadow_sweep_sample_length]
        this.sweepUnshifted = false; // [unshifted_sweep] calculation started with shift 0
        this.sweepInstant = false;   // [square_sweep_instant_calculation_done]
        this.ch1RestartHold = 0;     // [channel_1_restart_hold] 2 MHz ticks after a trigger
        this.ch1Completed = 0;       // [channel1_completed_addend]

        // Channels
        this.ch1 = new PulseChannel(1);
        this.ch2 = new PulseChannel(2);
        this.ch3 = new WaveChannel();
        this.ch4 = new NoiseChannel();

        // Sample Generation
        this.sampleRate = 44100;
        this.baseCyclesPerSample = 4194304 / this.sampleRate;
        this.cyclesPerSample = this.baseCyclesPerSample; // after rate control (+-0.5 %)
        this.speed = 1;                                   // emulation speed multiplier
        this.sampleInterval = this.cyclesPerSample;       // cycles per output sample = cyclesPerSample * speed
        this.sampleTimer = 0;

        // Dynamic rate control
        this.rateAdj = 0;                 // current relative adjustment, |rateAdj| <= MAX_RATE_ADJ
        this.targetFrames = Math.round(this.sampleRate * 0.05);
        this.fillFrames = 0;              // last reported worklet fill (frames)
        this.fillKnown = false;
        this.underruns = 0;

        // Accumulators for Oversampling (Boxcar Filter)
        this.accum1 = 0;
        this.accum2 = 0;
        this.accum3 = 0;
        this.accum4 = 0;
        this.accumCount = 0;

        // DC blocker state
        this.leftHP = 0;
        this.rightHP = 0;
        this.prevLeft = 0;
        this.prevRight = 0;
        this.lastOutL = 0;
        this.lastOutR = 0;

        // Ring Buffer (Fixed Size, Float32)
        // Used when no worklet is attached (Node tests, ScriptProcessor fallback).
        // Size must be a power of two (index masking).
        this.ringSize = 32768;
        this.ringMask = this.ringSize - 1;
        this.ringBuffer = new Float32Array(this.ringSize);
        this.head = 0; // Write index
        this.tail = 0; // Read index
        this.count = 0; // Available samples (pairs)

        // Output routing: 'ring' (internal ring: tests / ScriptProcessor),
        // 'pending' (AudioContext exists, worklet loading: samples discarded),
        // 'worklet' (samples batched and posted to this.port)
        this.mode = 'ring';
        this.port = null;
        this.batchFrames = 512;
        this.batch = null;
        this.batchLen = 0; // floats used in batch

        // Web Audio
        this.node = null;
        this.masterGain = null;
    }

    init() {
        if (this.ctx) return;
        if (typeof window === 'undefined') return;
        const AudioContext = window.AudioContext || window.webkitAudioContext;
        if (!AudioContext) return;

        let ctx;
        try {
            ctx = new AudioContext({ latencyHint: 'interactive' });
        } catch (e) {
            ctx = new AudioContext();
        }
        this.ctx = ctx;
        this.sampleRate = ctx.sampleRate;
        this.baseCyclesPerSample = 4194304 / this.sampleRate;
        this.targetFrames = Math.round(this.sampleRate * 0.05);
        this.applyRate();

        this.masterGain = ctx.createGain();
        this.masterGain.gain.value = 0.5;
        this.masterGain.connect(ctx.destination);

        // Drop stale audio whenever the context starts/stops running
        ctx.onstatechange = () => this.flush();

        if (ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
            this.mode = 'pending'; // discard samples until the worklet is ready
            let url;
            try {
                url = __workletUrl();
            } catch (e) {
                url = null;
            }
            if (url) {
                ctx.audioWorklet.addModule(url).then(() => {
                    if (this.ctx === ctx && this.mode === 'pending') this.startWorklet();
                }).catch(() => {
                    if (this.ctx === ctx && this.mode === 'pending') this.startScriptProcessor();
                });
            } else {
                this.startScriptProcessor();
            }
        } else {
            this.startScriptProcessor();
        }
    }

    startWorklet() {
        try {
            const node = new AudioWorkletNode(this.ctx, 'gb-audio', {
                numberOfInputs: 0,
                numberOfOutputs: 1,
                outputChannelCount: [2]
            });
            node.onprocessorerror = () => {
                if (this.node !== node) return;
                try { node.disconnect(); } catch (e) { /* ignore */ }
                this.detachPort();
                this.startScriptProcessor();
            };
            node.connect(this.masterGain);
            this.node = node;
            this.attachPort(node.port);
        } catch (e) {
            this.startScriptProcessor();
        }
    }

    startScriptProcessor() {
        this.detachPort();
        this.node = this.ctx.createScriptProcessor(4096, 0, 2);
        this.node.onaudioprocess = (e) => this.fillBuffer(e);
        this.node.connect(this.masterGain);
        // Ring-based path: fill is sampled after each 4096-frame callback, so aim lower
        this.targetFrames = 2048;
        this.mode = 'ring';
        this.flush();
    }

    // Attach a message sink (the AudioWorkletNode's port, or a mock in tests).
    // APU -> worklet: {type:'samples', data:Float32Array (interleaved L,R)} (buffer transferred)
    //                 {type:'flush'}
    // worklet -> APU: {type:'fill', frames, underruns}
    attachPort(port) {
        this.port = port;
        this.mode = 'worklet';
        port.onmessage = (e) => this.onPortMessage(e.data);
        this.targetFrames = Math.round(this.sampleRate * 0.05);
        this.flush();
    }

    detachPort() {
        if (this.port) this.port.onmessage = null;
        this.port = null;
        if (this.mode === 'worklet') this.mode = 'ring';
        this.batch = null;
        this.batchLen = 0;
    }

    onPortMessage(msg) {
        if (msg && msg.type === 'fill') {
            this.underruns = msg.underruns | 0;
            this.fillFrames = msg.frames;
            this.fillKnown = true;
            this.updateRate(msg.frames + (this.batchLen >> 1));
        }
    }

    // Proportional rate controller. Fill above target -> produce samples more
    // slowly (larger cycles/sample), below target -> faster. Max +-0.5 %.
    updateRate(fillFrames) {
        const err = (fillFrames - this.targetFrames) / this.targetFrames;
        let desired = err * 0.01;
        if (desired > MAX_RATE_ADJ) desired = MAX_RATE_ADJ;
        else if (desired < -MAX_RATE_ADJ) desired = -MAX_RATE_ADJ;
        let adj = this.rateAdj + (desired - this.rateAdj) * 0.2;
        if (adj > MAX_RATE_ADJ) adj = MAX_RATE_ADJ;
        else if (adj < -MAX_RATE_ADJ) adj = -MAX_RATE_ADJ;
        this.rateAdj = adj;
        this.applyRate();
    }

    applyRate() {
        this.cyclesPerSample = this.baseCyclesPerSample * (1 + this.rateAdj);
        this.sampleInterval = this.cyclesPerSample * this.speed;
    }

    // Emulation speed multiplier (turbo). Output stays at the real sample rate,
    // so one sample is produced per cyclesPerSample * mult emulated cycles.
    setSpeed(mult) {
        mult = Number(mult);
        if (!(mult > 0) || !isFinite(mult)) mult = 1;
        if (mult === this.speed) return;
        this.speed = mult;
        this.applyRate();
        this.flush();
    }

    // Drop all buffered audio and reset the rate controller.
    flush() {
        this.head = 0;
        this.tail = 0;
        this.count = 0;
        this.batchLen = 0;
        this.rateAdj = 0;
        this.fillKnown = false;
        this.fillFrames = 0;
        this.sampleTimer = 0;
        this.accum1 = 0; this.accum2 = 0; this.accum3 = 0; this.accum4 = 0;
        this.accumCount = 0;
        this.applyRate();
        if (this.port) this.port.postMessage({ type: 'flush' });
    }

    updateMasks() {
        let l = 0, r = 0;
        for (let i = 0; i < 4; i++) {
            if (this.leftEn[i]) l |= 1 << i;
            if (this.rightEn[i]) r |= 1 << i;
        }
        this.leftMask = l;
        this.rightMask = r;
    }

    setMasterVolume(val) {
        if (this.masterGain) this.masterGain.gain.value = val;
    }

    syncModel() {
        const m = this.mmu;
        if (m && typeof m.cgbHardware === 'boolean') this.cgbMode = m.cgbHardware;
        else if (m && typeof m.cgbMode === 'boolean') this.cgbMode = m.cgbMode;
    }

    // Hardware model number (MODEL_*), from cgbMode and cgbRevision.
    get model() {
        if (!this.cgbMode) return MODEL_DMG;
        // AGB: cgbRevision 'AGB', or the machine's AGB switch (cpu.gbaMode, reached through mmu.ioHandler)
        const io = this.mmu && this.mmu.ioHandler;
        return io && io.cpu && io.cpu.gbaMode ? MODEL_AGB : (CGB_REVISIONS[this.cgbRevision] ?? MODEL_CGB_E);
    }

    // CGB double speed: the APU then gets one 2 MHz tick per CPU M-cycle instead of two.
    get doubleSpeed() {
        const io = this.mmu && this.mmu.ioHandler;
        return !!(io && io.doubleSpeed);
    }

    // SameBoy apu.lf_div: the 1 MHz phase, 1 at power-on, toggled every 2 MHz tick. With an odd tick
    // grid in double speed (gridOdd) the CPU's accesses fall on the other 1 MHz phase: a channel
    // triggered from off after a switch to double speed starts one tick later (Gambatte
    // speedchange_ch1_nr4init_duty0_pos6_to_pos7_timing_1/2, hardware). Normal speed is unaffected here:
    // its accesses are at lf_div = 1 as SameBoy has them.
    lfDiv() {
        return (((this.clk >> 1) & 1) ^ 1) ^ (this.doubleSpeed && this.gridOdd ? 1 : 0);
    }

    // SameBoy apu.noise_channel.alignment & 3: 2 MHz ticks since power-on, mod 4.
    alignment() {
        return (this.clk >> 1) & 3;
    }

    // CPU write phase of an APU register: T-cycles relative to the CPU's T_WRITE at which the
    // write reaches the APU (0 = at T_WRITE, the end of the M-cycle). SameBoy's cycle_write
    // conflict maps (sm83_cpu.c) give no APU register a phase of its own: the one entry,
    // NR10 in CGB double speed (GB_CONFLICT_NR10_CGB_DOUBLE), still commits the write after
    // all pending cycles (pending - 1, then 1 more); in between it raises
    // apu_output.square_sweep_disable_stepping for CGB-C and older, a flag apu.c never reads.
    // So every APU register (FF10-FF3F, wave RAM included) is written at T_WRITE.
    writePhase(addr) {
        return 0;
    }

    // Zeroes all NRxx registers, channel state and output routing.
    // Wave RAM is deliberately left untouched. Length counters are left alone
    // (power-off on DMG keeps them; callers reset them where needed).
    clearRegisters() {
        this.nr10 = 0; this.nr11 = 0; this.nr12 = 0; this.nr13 = 0; this.nr14 = 0;
        this.nr21 = 0; this.nr22 = 0; this.nr23 = 0; this.nr24 = 0;
        this.nr30 = 0; this.nr31 = 0; this.nr32 = 0; this.nr33 = 0; this.nr34 = 0;
        this.nr41 = 0; this.nr42 = 0; this.nr43 = 0; this.nr44 = 0;
        this.nr50 = 0; this.nr51 = 0; this.nr52 = 0;

        this.leftEn = [false, false, false, false];
        this.rightEn = [false, false, false, false];
        this.leftMask = 0;
        this.rightMask = 0;

        this.ch1.reset();
        this.ch2.reset();
        this.ch3.reset();
        this.ch4.reset();

        // Power on/off clears the whole sweep pipeline (SameBoy GB_apu_init / NR52 memset)
        this.sweepCountdown = 0; this.sweepCalc = 0; this.sweepReload = 0;
        this.sweepAddend = 0; this.sweepShadow = 0; this.sweepUnshifted = false; this.sweepInstant = false;
        this.ch1RestartHold = 0; this.ch1Completed = 0;
    }

    resetLengths(pulse, wave) {
        this.ch1.len = pulse; this.ch2.len = pulse; this.ch3.len = wave; this.ch4.len = pulse;
    }

    reset() {
        this.syncModel();
        this.clearRegisters();
        this.resetLengths(0, 0);

        // The frame sequencer is clocked by DIV: stay in phase with its counter
        // (io.reset() sets the same phase when it runs after this).
        const io = this.mmu && this.mmu.ioHandler;
        this.fsTimer = io && typeof io.divCounter === 'number' ? io.divCounter & 0x1FFF : 0;
        this.fsStep = 0;
        this.fsSkip = false;
        this.fsPending = false;
        this.gridOdd = true;
        this.mLen = 4; // single speed: no speed change at the first step
        this.ch3.waveRam.fill(0); // not the previous game's wave
        // Gambatte initstate: lastUpdate_ one CPU cycle before the counter's start, no duty step pending
        this.gcc = 0; this.gLast = -1; this.gCount = 0;
        for (const ch of [this.ch1, this.ch2]) { ch.gNext = -1; ch.gPos = 0; ch.gPeriod = 4096; }
        this.clk = 0;
        this.enabled = true;

        // Clear buffers, accumulators and rate controller
        this.flush();

        this.leftHP = 0;
        this.rightHP = 0;
        this.prevLeft = 0;
        this.prevRight = 0;

        if (this.mmu !== null && this.mmu.bootRomActive) {
            // Power-on for a user-supplied boot ROM: APU off (NR52=0, all registers 0, set by
            // clearRegisters), frame sequencer in step with DIV = 0, wave RAM as on power-up
            // (Pan Docs "Audio details": DMG a fixed pattern, CGB alternating 00/FF).
            this.enabled = false;
            this.fsTimer = 0;
            const w = this.ch3.waveRam;
            if (this.cgbMode) for (let i = 0; i < 16; i++) w[i] = (i & 1) ? 0xFF : 0x00;
            else w.set(DMG_POWER_ON_WAVE);
            return;
        }
        this.setPostBootState();
        if (this.mmu !== null && this.mmu.sgbModel) this.sgbPostBootState();
    }

    // Super Game Boy: its boot ROM plays no chime (Pan Docs "Power Up Sequence": NR52 = $F0, channel 1 not
    // running). The registers keep what it wrote (NR11 $80, NR12 $F3, NR50 $77, NR51 $F3) and the final NR13 $C1 / NR14 $07 (no trigger).
    // Runs after setPostBootState, whose channel-1 duty state is the chime's (postBootPsg): a channel never triggered
    // since the APU's power-on has its duty unit where power-on left it (position 0, no step pending - PulseChannel.reset;
    // Gambatte DutyUnit: nextPosUpdate disabled until the first trigger). The frame sequencer keeps the DMG hand-over's step.
    sgbPostBootState() {
        const ch1 = this.ch1;
        ch1.enabled = false;
        ch1.vol = 0;
        this.nr14 = 0x07;
        ch1.dutyPos = 0; ch1.timer = 0;
        ch1.gPos = 0; ch1.gNext = -1;
    }

    // Register state the boot ROM leaves behind (its chime ran on channel 1, which is
    // still enabled with the envelope decayed to 0): NR11=80 NR12=F3 NR50=77 NR51=F3 NR52=F1.
    setPostBootState() {
        this.writeByte(0xFF26, 0x80);
        this.writeByte(0xFF11, 0x80);
        this.writeByte(0xFF12, 0xF3);
        this.writeByte(0xFF24, 0x77);
        this.writeByte(0xFF25, 0xF3);
        const ch1 = this.ch1;
        ch1.enabled = true;
        ch1.vol = 0;
        ch1.envRunning = false;
        // The chime's last note: NR13=C1 NR14=87 (frequency 7C1, a duty step every 252 cycles).
        this.nr13 = 0xC1; this.nr14 = 0x87;
        ch1.freq = 0x7C1;
        ch1.dutyLatch = ch1.duty;
        const io = this.mmu && this.mmu.ioHandler;
        const p = postBootPsg(this.cgbMode, !!(io && io.cpu && io.cpu.gbaMode));
        // Frame sequencer. Gambatte clocks the length counters when its tick counter crosses a
        // multiple of 0x2000 (length_counter.cpp: ((cc >> 13) + n) << 13), the sweep at multiples of
        // 0x4000 (channel1.cpp SweepUnit: ((cc + 2 + cgb * 2) >> 14) + period) << 14) and the envelopes
        // at 0x1000 mod 0x8000 (envelope_unit.cpp: cc - ((cc - 0x1000) & 0x7FFF) + period * 0x8000).
        // This core's step s (length on even steps, sweep on 2 and 6, envelope on 7) is therefore the
        // crossing into Gambatte position (s + 2) & 7, and fsStep, the step about to run, is the
        // current position - 1: CGB 1 -> 0, DMG 2 -> 1. (The phase within the step, the counter's low
        // 12 bits, is DIV's: (cc >> 1) & 0x1FF over 0xE00 / 0x400 is (DIV counter >> 1) & 0xFFF for
        // DIV 0x1EA0 / 0xABCC, which io.reset() gives fsTimer.)
        this.fsStep = (p.fsPos - 1) & 7;
        // Duty unit: the step at Gambatte's nextPosUpdate, `p.next` 2 MHz ticks = 2 * p.next CPU
        // cycles away (normal speed); this core's countdown counts the same cycles to the same step.
        // (DMG: 276 cycles, more than one period of 252 - Gambatte's position 3 holds that long.)
        ch1.dutyPos = p.pos;
        ch1.timer = p.next * APU_TICK;
        // The shadow of Gambatte's PSG (see pulseNearStep) starts from the same state: ticks counted
        // from the hand-over (lastUpdate_ = cc - 1: PSG::loadState with spu.lastUpdate = 0). Its bits
        // below the step are left 0 (Gambatte: DIV's phase, even like 0): the shadow only uses tick
        // differences and parity, and gDivReset / gPowerOn move the pending steps with the count.
        this.gCount = p.fsPos << 12;
        ch1.gPeriod = (2048 - ch1.freq) * 2;
        ch1.gPos = p.pos;
        ch1.gNext = this.gCount + p.next;
    }

    step(cycles) {
        // Large steps (HALT fast-forward passes hundreds of cycles at once) must be
        // split: the sampler below averages everything accumulated in one call into
        // a single sample, so a step spanning several output samples would emit one
        // real sample followed by zeros (audible as rattling). 16 cycles is shorter
        // than one output sample at any realistic sample rate.
        // Chunks also end exactly at frame sequencer events, so every event happens
        // at its exact cycle relative to channel state (PCM12/PCM34 reads see it).
        // While the sweep pipeline runs, chunks follow the CPU's M-cycles (mLen), which is
        // how SameBoy batches GB_apu_run then (its force condition): within one batch the
        // calculation is processed before the restart hold counts down.
        const io = this.mmu !== null ? this.mmu.ioHandler : null;
        const m = io && io.doubleSpeed ? 2 : 4;
        if (m !== this.mLen) { // speed switch
            this.gSpeedChange(this.mLen === 2);
            if (m === 4) this.gridOdd = !this.gridOdd;
        }
        this.mLen = m;
        this.gcc += m === 2 ? cycles * 2 : cycles;
        const fsAt = this.fsAt(); // see stepChunk
        while (cycles > 0) {
            let n = cycles > 16 ? 16 : cycles;
            const ft = this.fsTimer;
            const toFs = ft < fsAt ? fsAt - ft : 8192 - ft + fsAt;
            if (n > toFs) n = toFs;
            if (this.ch1RestartHold !== 0 || this.sweepReload !== 0 || (this.sweepCalc !== 0 && ((this.nr10 & 7) !== 0 || this.sweepUnshifted))) {
                const toB = m - (this.clk & (m - 1));
                if (n > toB) n = toB;
            }
            const ds4 = this.ch4.delayedStart;
            if (ds4 > 0 && n > ds4) n = ds4;
            cycles -= n;
            this.stepChunk(n);
        }
    }

    // fsTimer at which the DIV-APU event becomes due (see stepChunk): the end of the M-cycle that
    // contains the falling edge, one M-cycle later while the tick grid is odd in double speed.
    fsAt() {
        return (this.mLen === 2 && this.gridOdd ? 8192 : 8192 - this.mLen) & 0x1FFF;
    }

    stepChunk(cycles) {
        // Frame Sequencer (512 Hz, DIV-APU): GB Clock = 4194304 Hz, 512 Hz = every
        // 8192 cycles. Free-running (like DIV) even while powered off, so its
        // phase is preserved across power cycles.
        // The DIV bit falls inside the CPU M-cycle that ends at fsTimer = 8192, before that
        // M-cycle's APU ticks (SameBoy timers_run: GB_apu_div_event runs from the DIV
        // increment, then the step adds its 2 MHz ticks - 2, 1 in double speed). So the event
        // is due when fsTimer reaches 8192 - mLen and runs first thing in the next chunk: an
        // access at that point (the end of the previous M-cycle) does not see it yet.
        if (this.fsPending) {
            this.fsPending = false;
            if (this.enabled) this.stepFrameSequencer();
        }
        if (!this.divStopped) {
            const fsAt = this.fsAt();
            const before = this.fsTimer;
            let t = before + cycles;
            if (before < fsAt ? t >= fsAt : t >= 8192 + fsAt) this.fsPending = true;
            if (t >= 8192) t -= 8192;
            this.fsTimer = t;
        }
        if (this.enabled) {
            const c0 = this.clk, c1 = c0 + cycles;
            this.clk = c1 & CLK_MASK;
            // SameBoy GB_apu_run order: sweep pipeline, restart hold, then the channels
            if (this.ch1RestartHold !== 0 || this.sweepReload !== 0 || this.sweepCalc !== 0) this.runSweep(c0, c1);
            // Accumulate integrated samples (Band-limited Synthesis)
            this.accum1 += this.ch1.step(cycles);
            this.accum2 += this.ch2.step(cycles);
            this.accum3 += this.ch3.step(cycles);
            this.accum4 += this.ch4.step(cycles);
            if (this.ch4.delayedStart > 0 && (this.ch4.delayedStart -= cycles) <= 0) {
                this.ch4.delayedStart = 0;
                this.startNoise(this.nr44 | 0x80);
            }
        } else {
            // Powered off: no sequencer clocks or channel stepping, output silence
            this.accum1 = 0; this.accum2 = 0; this.accum3 = 0; this.accum4 = 0;
        }
        this.accumCount += cycles;

        // Sample Generation: one sample every cyclesPerSample CPU cycles.
        // Keeps running while powered off so the ring buffer keeps flowing.
        this.sampleTimer += cycles;
        if (this.sampleTimer >= this.sampleInterval) {
            do {
                this.sampleTimer -= this.sampleInterval;
                this.queueSample();
            } while (this.sampleTimer >= this.sampleInterval);
        }
    }

    // DIV was written (or STOP executed): the divider counter restarts at 0, which is a
    // falling edge of the DIV-APU bit if it was set (second half of the 8192-cycle period).
    divReset() {
        this.gDivReset();
        if (this.enabled && this.fsTimer >= 4096) {
            this.duringDivWrite = true; // SameBoy during_div_write (see sweepTick)
            this.stepFrameSequencer();
            this.duringDivWrite = false;
        }
        this.fsTimer = 0;
        this.fsPending = false; // the counter restarted: the edge that was due will not come
    }

    // ---- Channel-1 sweep pipeline (SameBoy apu.c) ----

    // Advance the pipeline over the system cycles (c0, c1] (clk values, c1 unwrapped).
    // SameBoy GB_apu_run: `cycles` 2 MHz ticks, `sweep_cycles` 1 MHz edges.
    runSweep(c0, c1) {
        const ticks = (c1 >> 1) - (c0 >> 1);
        let sc = ((c1 + 2) >> 2) - ((c0 + 2) >> 2);
        if (this.sweepReload > sc) {
            this.sweepReload -= sc;
            sc = 0;
        } else {
            if (this.sweepReload !== 0 && this.sweepCalc === 0 && this.sweepInstant) this.sweepDone();
            this.sweepInstant = false;
            sc -= this.sweepReload;
            this.sweepReload = 0;
        }
        // The calculation is paused while the shift is 0 (unless it started with shift 0)
        if (this.sweepCalc !== 0 && ((this.nr10 & 7) !== 0 || this.sweepUnshifted)) {
            if (this.sweepCalc > sc) this.sweepCalc -= sc;
            else { this.sweepCalc = 0; this.sweepDone(); }
        }
        if (this.ch1RestartHold !== 0) this.ch1RestartHold = this.ch1RestartHold > ticks ? this.ch1RestartHold - ticks : 0;
    }

    // SameBoy sweep_calculation_done: the addend for the next update is ready; overflow check
    // ("APU bug: sweep frequency is checked after adding the sweep delta twice").
    sweepDone() {
        const ch1 = this.ch1;
        if (this.ch1RestartHold === 0) this.sweepShadow = ch1.freq;
        if (this.nr10 & 8) this.sweepAddend ^= 0x7FF;
        if (this.sweepShadow + this.sweepAddend > 0x7FF && !(this.nr10 & 8)) ch1.enabled = false;
        this.ch1Completed = this.sweepAddend;
    }

    // SameBoy trigger_sweep_calculation: at a sweep tick (and on NR10 writes) with the
    // countdown at 7 and a non-zero period, the frequency takes the precomputed value and the
    // next calculation starts. Its overflow check comes `1 + lf_div + shift` 1 MHz edges later.
    sweepTick() {
        const nr10 = this.nr10;
        if ((nr10 & 0x70) === 0 || this.sweepCountdown !== 7) return;
        const shift = nr10 & 7;
        const ch1 = this.ch1;
        if (shift !== 0) ch1.freq = (this.sweepAddend + this.sweepShadow + ((nr10 >> 3) & 1)) & 0x7FF;
        if (this.ch1RestartHold === 0) this.sweepAddend = ch1.freq >> shift;
        this.sweepCalc = shift;
        const ds = this.doubleSpeed;
        // (SameBoy: "a hack because DIV write timing is inaccurate")
        this.sweepReload = !ds && this.duringDivWrite ? 1 : 1 + this.lfDiv();
        this.sweepUnshifted = shift === 0;
        this.sweepCountdown = ((nr10 >> 4) & 7) ^ 7;
        if (shift === 0) this.sweepInstant = true;
    }

    // Channel-1 trigger (SameBoy GB_apu_write NR14): reloads the sweep unit. With a non-zero
    // shift the overflow check of the current frequency runs after 2 (3 on CGB-C and older in
    // one 1 MHz phase) + 1 if the channel was off + shift 1 MHz edges; for restart_hold 2 MHz
    // ticks the sweep neither updates the shadow register nor the addend from the frequency.
    sweepTrigger(wasActive) {
        const nr10 = this.nr10;
        const shift = nr10 & 7;
        const lf = this.lfDiv(), ds = this.doubleSpeed, model = this.model;
        this.sweepInstant = false;
        this.sweepShadow = 0;
        this.ch1Completed = 0;
        if (shift !== 0) {
            this.sweepCalc = shift;
            this.sweepReload = ((lf ^ (ds ? 0 : 1)) !== 0 && model <= MODEL_CGB_C) ? 3 : 2;
            this.sweepUnshifted = false;
            if (!wasActive) this.sweepReload++;
            this.sweepAddend = this.ch1.freq >> shift;
        } else {
            this.sweepAddend = 0;
        }
        this.ch1RestartHold = 2 - lf + (this.cgbMode && model !== MODEL_CGB_D ? 2 : 0);
        this.sweepCountdown = ((nr10 >> 4) & 7) ^ 7;
        // A trigger right before a sweep clock edge does not count that edge (Gambatte
        // channel1.cpp SweepUnit::nr4Init: the first event is `period` edges after
        // `(cc + 2 + cgb * 2) >> 14`, i.e. an edge less than 2 (4 on the CGB) 2 MHz ticks ahead
        // is already behind the trigger). Window measured against the CPU access as this core
        // sees it (end of the M-cycle): the edge is due within 4 (DMG) / 8 (CGB) cycles;
        // hardware: gambatte/sound/ch1_init_reset_sweep_counter_timing_1..12.
        if ((this.fsStep & 3) === 2 && !this.divStopped && 8192 - this.fsTimer <= (this.cgbMode ? 8 : 4)) {
            this.sweepCountdown = (this.sweepCountdown - 1) & 7;
        }
    }

    // NR10 write (SameBoy GB_apu_write NR10 + nr10_write_glitch).
    writeNr10(value) {
        if (this.sweepCalc !== 0 || this.sweepReload !== 0) this.nr10WriteGlitch(value);
        let oldNegate = (this.nr10 & 8) !== 0;
        this.nr10 = value;
        if (this.model <= MODEL_CGB_C) oldNegate = true;
        // Leaving negate mode after a negate calculation disables the channel (the completed
        // addend is the negated delta, so the sum overflows)
        if (this.sweepShadow + this.ch1Completed + (oldNegate ? 1 : 0) > 0x7FF && !(value & 8)) this.ch1.enabled = false;
        this.sweepTick();
    }

    // SameBoy nr10_write_glitch: an NR10 write while a calculation is pending. Called before
    // this.nr10 takes the new value.
    nr10WriteGlitch(value) {
        const lf = this.lfDiv(), ds = this.doubleSpeed;
        if (this.model <= MODEL_CGB_C) {
            if (this.sweepReload === 1 && !lf) {
                if (ds) this.sweepCalc = NR10_CORRUPTION[this.sweepCalc & 7];
            } else if (this.sweepReload > 1) {
                if (ds) this.sweepCalc = value & 7;
            } else if (this.sweepCalc !== 0) {
                let zombieStep = false;
                if (!(this.nr10 & 7)) zombieStep = (lf ^ (ds ? 1 : 0)) !== 0;
                else if (ds && this.sweepCalc === 1) zombieStep = true;
                if (zombieStep) {
                    this.sweepCalc--;
                    if (this.sweepCalc <= 1) { this.sweepCalc = 0; this.sweepDone(); }
                }
            }
        } else {
            if (this.sweepReload === 2) {
                // Countdown just reloaded: it reloads again from the new shift
                this.sweepCalc = value & 7;
                if (this.sweepCalc === 0) this.sweepReload = 0;
            }
            if ((value & 7) && !(this.nr10 & 7) && !lf && this.sweepCalc > 1) {
                this.sweepCalc--;
                if (this.sweepCalc === 0) this.sweepDone();
            }
        }
    }

    // First duty step of a pulse trigger, in 2 MHz ticks (SameBoy GB_apu_write NRx4:
    // sample_countdown = (length ^ 0x7FF) * 2 + delay, the step comes after countdown + 1 ticks;
    // delay = 6 - lf_div from off (6 + lf_div on CGB-C and older in double speed), and
    // 4 - lf_div for a running channel: "if already active, sound starts 2 (2MHz) ticks earlier").
    pulseStartTicks(ch, wasActive) {
        const lf = this.lfDiv();
        const delay = wasActive ? 4 - lf
            : 6 + (this.model < MODEL_CGB_D && this.doubleSpeed ? lf : -lf);
        return (ch.freq ^ 0x7FF) * 2 + delay + 1;
    }

    // ---- Gambatte PSG clock (sound.cpp, duty_unit.cpp) ----
    // The PSG counts 2 MHz ticks (cycleCounter_) up to the CPU time of the last update (lastUpdate_,
    // CPU cycles, 2 per tick in normal speed, 4 in double speed). Each pulse channel keeps the tick of
    // its next duty step (DutyUnit::nextPosUpdate_, gNext, -1 = none), its position and period.
    gSync() {
        const sh = this.mLen === 2 ? 2 : 1;
        const n = Math.floor((this.gcc - this.gLast) / (1 << sh));
        if (n > 0) { this.gLast += n << sh; this.gCount += n; }
    }

    // DutyUnit::updatePos: the steps due by the PSG's tick count have happened.
    gUpdatePos(ch) {
        if (ch.gNext >= 0 && this.gCount >= ch.gNext) {
            const inc = Math.floor((this.gCount - ch.gNext) / ch.gPeriod) + 1;
            ch.gNext += ch.gPeriod * inc;
            ch.gPos = (ch.gPos + inc) & 7;
        }
    }

    // DutyUnit::resetCc: the tick count moves from `old` to gCount; pending steps keep their distance.
    gResetCc(old) {
        const now = this.gCount;
        for (const ch of [this.ch1, this.ch2]) {
            if (ch.gNext < 0) continue;
            this.gCount = old;
            this.gUpdatePos(ch);
            this.gCount = now;
            ch.gNext -= old - now;
        }
    }

    // PSG::divReset: the tick counter's bits below the frame sequencer restart with DIV.
    gDivReset() {
        this.gSync();
        const off = this.mLen === 2 ? this.gLast & 1 : 0;
        const c = this.gCount + off;
        const old = this.gCount;
        this.gCount = (c - (c & 0xFFF)) + 2 * (c & 0x800) - off;
        this.gResetCc(old);
    }

    // PSG::speedChange, `ds` = the speed being left (Gambatte calls it before KEY1 flips): an
    // up-switch takes back half the ticks counted since the DIV reset of the switch and the odd tick.
    gSpeedChange(ds) {
        this.gSync();
        if (ds) { this.gLast -= 1; return; }
        const c = this.gCount;
        this.gCount = c - ((c & 0xFFF) >> 1) - (this.gLast & 1);
        this.gResetCc(c);
    }

    // PSG::reset (NR52 power-on): the counter keeps its frame-sequencer phase, lastUpdate_ is
    // re-aligned to the M-cycle grid; channels start with no duty step pending at position 0.
    gPowerOn() {
        this.gSync();
        const ds = this.mLen === 2 ? 1 : 0;
        const c = this.gCount + (this.gLast & ds);
        this.gCount = (c & 0xFFF) + 2 * (~(c + 1 + (ds ^ 1)) & 0x800);
        this.gLast = ((this.gLast + 3) & -4) - (ds ^ 1);
        for (const ch of [this.ch1, this.ch2]) { ch.gNext = -1; ch.gPos = 0; ch.gPeriod = 4096; }
    }

    // A frequency write (DutyUnit::setFreq): steps up to now at the old period.
    gFreq(ch, f) {
        this.gSync();
        this.gUpdatePos(ch);
        ch.gPeriod = (2048 - f) * 2;
    }

    // CGB-C and older (Gambatte's CGB model; DMG behaves alike: no speed switch), retrigger of a
    // running channel: a duty step the PSG has already counted still happens first (the position is
    // not held), although this core's own countdown has not reached it yet. Gambatte DutyUnit::
    // nr4Change: updatePos(cc) at the access, then the next step at cc - (cc - ref) % 2 + period + 4
    // - 2 * master, ref = !(lastUpdate_ & doubleSpeed) - so a step lands up to two ticks before this
    // core's (SameBoy) countdown, depending on the tick count's parity and lastUpdate_'s phase, which
    // DIV resets, NR52 power-ons and speed switches move (PSG::divReset/reset/speedChange).
    // Hardware: gambatte/sound/ch1_duty0_pos6_to_pos7_timing_*, gambatte/speedchange*_ch1_duty0_*.
    // `ch.gPos` is resynchronised at every trigger, so only that one step can differ.
    pulseNearStep(ch, wasActive) {
        if (wasActive && this.model < MODEL_CGB_D && ch.gNext >= 0 && ch.timer > 0 && ch.gPos === ((ch.dutyPos + 1) & 7)) ch.forceStep();
        const ref = this.mLen === 2 ? (this.gLast & 1) ^ 1 : 1;
        const p = this.gCount;
        ch.gNext = p - ((p - ref) & 1) + ch.gPeriod + 4 - (wasActive ? 2 : 0);
        ch.gPos = ch.dutyPos;
    }

    // A channel trigger in the step before an envelope event, up to 2 ticks (4 cycles) short of
    // it, loads the period counter one longer: the next envelope event does not count (Gambatte
    // envelope_unit.cpp nr4Init: if (((cc + 2) & 0x7000) == 0) ++period, cc being the access
    // as this core sees it, the end of the M-cycle). Hardware: gambatte/sound/
    // ch2_init_reset_env_counter_timing_1..16. Time to the event (the DIV-APU event of step 7):
    envFirstSkipped() {
        const toEv = ((7 - this.fsStep) & 7) * 8192 + 8192 - this.fsTimer;
        return toEv > 4 && toEv <= 8196;
    }

    // Noise trigger (SameBoy GB_apu_write NR44). On the DMG a trigger off the 1 MHz grid
    // (alignment & 3 != 0) only takes effect 6 ticks later (dmg_delayed_start), as a rewrite
    // of NR44 with the trigger bit.
    triggerNoise(val) {
        if (!this.cgbMode && this.alignment() !== 0) {
            this.writeLenTrigger(this.ch4, val, 64, false);
            this.ch4.delayedStart = 6 * APU_TICK;
            return;
        }
        if (this.writeLenTrigger(this.ch4, val, 64)) this.ch4.trigger(this.envFirstSkipped(), this.alignment(), this.model, this.doubleSpeed);
    }

    startNoise(val) {
        if (this.writeLenTrigger(this.ch4, val, 64)) this.ch4.trigger(this.envFirstSkipped(), this.alignment(), this.model, this.doubleSpeed);
    }

    stepFrameSequencer() {
        // Step 0: Length
        // Step 1: -
        // Step 2: Length, Sweep
        // Step 3: -
        // Step 4: Length
        // Step 5: -
        // Step 6: Length, Sweep
        // Step 7: Vol Env

        // Powered on while the DIV bit was set: the first event is skipped.
        if (this.fsSkip) { this.fsSkip = false; return; }

        // fsStep is the step about to run (used by the NRx4 extra-clocking rules).
        const step = this.fsStep;

        // AGB: channel 3 stopped by its length counter keeps another wave byte as its sample (SameBoy GB_apu_div_event,
        // `is_active[GB_WAVE] && model > GB_MODEL_CGB_E`): sample_countdown 0 (read due on the next tick) - the byte
        // ((index + 1) & 0xF) >> 1, countdown 9 - byte 0. Countdown n = a read n + 1 ticks ahead (WaveChannel.trigger).
        const ch3 = this.ch3;
        if ((step & 1) === 0 && ch3.enabled && ch3.lenEnabled && ch3.len === 1 && this.model > MODEL_CGB_E) {
            const n = Math.ceil(ch3.timer / APU_TICK) - 1;
            if (n === 0) ch3.sampleBuf = ch3.waveRam[((ch3.pos + 1) & 0xF) >> 1];
            else if (n === 9) ch3.sampleBuf = ch3.waveRam[0];
        }
        if ((step & 1) === 0) { // 0, 2, 4, 6 -> Length
            this.ch1.tickLength();
            this.ch2.tickLength();
            this.ch3.tickLength();
            this.ch4.tickLength();
        }

        if (step === 2 || step === 6) { // 2, 6 -> Sweep (SameBoy GB_apu_div_event: div_divider & 3 == 3)
            this.sweepCountdown = (this.sweepCountdown + 1) & 7;
            this.sweepTick();
        }

        if (step === 7) { // 7 -> Envelope
            this.ch1.tickEnvelope();
            this.ch2.tickEnvelope();
            this.ch4.tickEnvelope();
        }

        this.fsStep = (this.fsStep + 1) % 8;

        // Enabling an envelope on a running channel (NRx2 write) arms one extra tick on the next even event
        if ((this.fsStep & 1) === 0) {
            this.ch1.extraTickEnvelope();
            this.ch2.extraTickEnvelope();
            this.ch4.extraTickEnvelope();
        }
    }

    queueSample() {
        const mode = this.mode;
        if (mode === 'pending' || (mode === 'ring' && this.count >= (this.ringSize >> 1))) {
            // Nowhere to put the sample (worklet still loading, or ring full):
            // still reset accumulators to avoid overflow/bias
            this.accum1 = 0; this.accum2 = 0; this.accum3 = 0; this.accum4 = 0;
            this.accumCount = 0;
            return;
        }

        let left = 0;
        let right = 0;

        // Average the accumulated samples
        // Avoid div by zero (shouldn't happen if cycles > 0)
        const div = this.accumCount > 0 ? this.accumCount : 1;
        const s1 = this.accum1 / div;
        const s2 = this.accum2 / div;
        const s3 = this.accum3 / div;
        const s4 = this.accum4 / div;

        // Reset accumulators
        this.accum1 = 0; this.accum2 = 0; this.accum3 = 0; this.accum4 = 0;
        this.accumCount = 0;

        const lm = this.leftMask;
        const rm = this.rightMask;
        if (lm & 1) left += s1;
        if (lm & 2) left += s2;
        if (lm & 4) left += s3;
        if (lm & 8) left += s4;

        if (rm & 1) right += s1;
        if (rm & 2) right += s2;
        if (rm & 4) right += s3;
        if (rm & 8) right += s4;
        if (this.model > MODEL_CGB_E) { left = this.agbMix(s1, s2, s3, s4, lm); right = this.agbMix(s1, s2, s3, s4, rm); }

        // Master Volume (NR50)
        // Vol is 0-7, mapped to 1-8.
        const leftVol = (this.nr50 & 0x70) >> 4;
        const rightVol = (this.nr50 & 0x07);

        left *= (leftVol + 1) / 8;
        right *= (rightVol + 1) / 8;

        // Scale the mixed sum down, then apply a DC-blocking high-pass filter.
        left = left / 100;
        right = right / 100;

        // DC Blocker (High-Pass Filter)
        const R = 0.996;

        const nextLeftHP = left - this.prevLeft + R * this.leftHP;
        const nextRightHP = right - this.prevRight + R * this.rightHP;

        this.prevLeft = left;
        this.prevRight = right;
        this.leftHP = nextLeftHP;
        this.rightHP = nextRightHP;

        left = nextLeftHP;
        right = nextRightHP;

        if (mode === 'worklet') {
            // Batch interleaved frames and post full chunks to the worklet
            let batch = this.batch;
            if (batch === null) {
                batch = this.batch = new Float32Array(this.batchFrames * 2);
                this.batchLen = 0;
            }
            let n = this.batchLen;
            batch[n++] = left;
            batch[n++] = right;
            this.batchLen = n;
            if (n >= batch.length) this.postBatch();
            return;
        }

        // Write to Ring Buffer
        const mask = this.ringMask;
        this.ringBuffer[this.head] = left;
        this.head = (this.head + 1) & mask;
        this.ringBuffer[this.head] = right;
        this.head = (this.head + 1) & mask;

        this.count++;
    }

    // AGB mixer (SameBoy apu.c update_sample_internal / GB_apu_is_DAC_enabled for `model > GB_MODEL_CGB_E`; Pan Docs
    // "Game Boy Advance audio"): mixing is digital, there are no channel DACs. Per channel SameBoy outputs
    // 0xF - x with x = 2 * sample + bias when routed (NR51), else a silence value; bias = the current volume of an
    // active pulse / noise channel; channel 3 is inverted (sample ^ 0xF, bias 0) and its silence is 14 (pulse /
    // noise: 0). This mixer adds samples with the opposite sign and half the scale (CGB: x = 2 * sample, here
    // sample), so the same channel term is x / 2. s1..s4: the channels' mean samples over this output sample.
    agbMix(s1, s2, s3, s4, mask) {
        const c1 = this.ch1, c2 = this.ch2, c4 = this.ch4;
        let v = 0;
        if ((mask & 1) && !c1.muted) v += s1 + (c1.enabled ? c1.vol / 2 : 0);
        if ((mask & 2) && !c2.muted) v += s2 + (c2.enabled ? c2.vol / 2 : 0);
        v += (mask & 4) && !this.ch3.muted ? 15 - s3 : 7;
        if ((mask & 8) && !c4.muted) v += s4 + (c4.enabled ? c4.vol / 2 : 0);
        return v;
    }

    postBatch() {
        const batch = this.batch;
        this.batch = null;
        this.batchLen = 0;
        const port = this.port;
        if (!port || !batch) return;
        // Safety net: don't queue into a context that isn't running (messages would
        // pile up in the port) or into a worklet that is nearly full.
        if (this.ctx && this.ctx.state !== 'running') return;
        if (this.fillKnown && this.fillFrames > WORKLET_RING_FRAMES * 0.75) return;
        port.postMessage({ type: 'samples', data: batch }, [batch.buffer]);
    }

    // ScriptProcessor fallback consumer
    fillBuffer(e) {
        const leftOut = e.outputBuffer.getChannelData(0);
        const rightOut = e.outputBuffer.getChannelData(1);
        const ring = this.ringBuffer;
        const mask = this.ringMask;
        const n = leftOut.length;

        let tail = this.tail;
        let count = this.count;
        let i = 0;
        for (; i < n && count > 0; i++, count--) {
            leftOut[i] = ring[tail];
            rightOut[i] = ring[(tail + 1) & mask];
            tail = (tail + 2) & mask;
        }
        this.tail = tail;
        this.count = count;

        if (i < n) {
            // Underrun: fade the last sample out instead of a hard step to silence
            this.underruns++;
            let l = i > 0 ? leftOut[i - 1] : this.lastOutL;
            let r = i > 0 ? rightOut[i - 1] : this.lastOutR;
            const fadeEnd = Math.min(n, i + 64);
            for (let k = 0; i < n; i++, k++) {
                const g = 1 - (k + 1) / 64;
                if (i < fadeEnd && g > 0) {
                    leftOut[i] = l * g;
                    rightOut[i] = r * g;
                } else {
                    leftOut[i] = 0;
                    rightOut[i] = 0;
                }
            }
            this.lastOutL = 0;
            this.lastOutR = 0;
        } else {
            this.lastOutL = leftOut[n - 1];
            this.lastOutR = rightOut[n - 1];
        }

        this.updateRate(count);
    }

    // Wave RAM index a CPU access at addr really reaches, or -1 (inaccessible).
    waveIndex(addr) {
        const ch3 = this.ch3;
        if (!ch3.enabled) return addr - 0xFF30;
        // AGB: no access while channel 3 plays - reads FF, writes ignored (SameBoy GB_apu_read / GB_apu_write,
        // `model > GB_MODEL_CGB_E`; Gambatte Channel3::waveRamRead/Write agb_; Pan Docs "Wave pattern RAM")
        if (this.model > MODEL_CGB_E) return -1;
        return ch3.accessIndex(this.cgbMode);
    }

    readByte(addr) {
        if (addr >= 0xFF30 && addr <= 0xFF3F) {
            const i = this.waveIndex(addr);
            return i < 0 ? 0xFF : this.ch3.waveRam[i];
        }

        // Write-only bits read as 1
        switch (addr) {
            case 0xFF10: return this.nr10 | 0x80;
            case 0xFF11: return this.nr11 | 0x3F;
            case 0xFF12: return this.nr12;
            case 0xFF14: return this.nr14 | 0xBF;

            case 0xFF16: return this.nr21 | 0x3F;
            case 0xFF17: return this.nr22;
            case 0xFF19: return this.nr24 | 0xBF;

            case 0xFF1A: return this.nr30 | 0x7F;
            case 0xFF1C: return this.nr32 | 0x9F;
            case 0xFF1E: return this.nr34 | 0xBF;

            case 0xFF21: return this.nr42;
            case 0xFF22: return this.nr43;
            case 0xFF23: return this.nr44 | 0xBF;

            case 0xFF24: return this.nr50;
            case 0xFF25: return this.nr51;
            case 0xFF26: {
                let val = (this.enabled ? 0x80 : 0);
                if (this.ch1.enabled) val |= 1;
                if (this.ch2.enabled) val |= 2;
                if (this.ch3.enabled) val |= 4;
                if (this.ch4.enabled) val |= 8;
                return val | 0x70;
            }
        }
        // NR13, NR23, NR31, NR33, NR41 (write-only), FF15, FF1F, FF27-FF2F (unused)
        return 0xFF;
    }

    // PCM12 (FF76) / PCM34 (FF77): current digital output (0-15) of the channels.
    // CGB-C and older: a pulse channel whose duty step lands exactly on the cycle of the read, from
    // a zero sample, still reads 0 (SameBoy pcm_mask, SameSuite channel_1_freq_change_timing-cgb0BC).
    readPcm(addr) {
        if (addr === 0xFF76) {
            const old = this.cgbMode && this.model <= MODEL_CGB_C;
            return (old && this.ch1.pcmGlitch ? 0 : this.ch1.getOutput()) | ((old && this.ch2.pcmGlitch ? 0 : this.ch2.getOutput()) << 4);
        }
        return this.ch3.getOutput() | (this.ch4.getOutput() << 4);
    }

    // PulseChannel.setFreq `old`: SameBoy GB_apu_write NR14/NR24 runs its >= $700 -> < $700 frequency-change step on
    // CGB-D/E always, on every other model only when sample_countdown is odd ("On an AGB, as well as on CGB C and
    // earlier ... it behaves slightly different"): SameSuite channel_1_freq_change_timing-A / -cgb0BC vs -cgbDE.
    oldFreqChange() {
        const m = this.model;
        return m <= MODEL_CGB_C || m > MODEL_CGB_E;
    }

    // NRx4 length-enable / trigger bookkeeping shared by all channels.
    // Returns true when the channel should be triggered.
    // Extra length clocking: if the next frame sequencer step doesn't clock
    // length, enabling length (0 -> 1) clocks it once now, and a trigger that
    // reloads an expired counter with length enabled loads max - 1.
    // reload = false: a trigger whose start is deferred (DMG noise, see triggerNoise) only
    // gets the length-enable clocking now.
    writeLenTrigger(ch, val, maxLen, reload = true) {
        const extra = (this.fsStep & 1) !== 0 || this.fsSkip;
        const wasEnabled = ch.lenEnabled;
        ch.lenEnabled = (val & 0x40) !== 0;
        if (extra && !wasEnabled && ch.lenEnabled && ch.len > 0) {
            ch.len--;
            if (ch.len === 0 && !(val & 0x80)) ch.enabled = false;
        }
        if (!(val & 0x80) || !reload) return false;
        if (ch.len === 0) {
            ch.len = maxLen;
            if (extra && ch.lenEnabled) ch.len--;
        }
        return true;
    }

    writeByte(addr, val) {
        // Wave RAM stays accessible while the APU is powered off
        if (addr >= 0xFF30 && addr <= 0xFF3F) {
            const i = this.waveIndex(addr);
            if (i >= 0) this.ch3.waveRam[i] = val;
            return;
        }
        if (!this.enabled && addr !== 0xFF26) {
            // Powered off: writes ignored, except the length counters on DMG
            if (this.cgbMode) return;
            if (addr === 0xFF11 || addr === 0xFF16) val &= 0x3F; // duty stays 0
            else if (addr !== 0xFF1B && addr !== 0xFF20) return;
        }

        switch (addr) {
            case 0xFF10: this.writeNr10(val); break;
            case 0xFF11: this.nr11 = val; this.ch1.len = 64 - (val & 0x3F); this.ch1.duty = (val >> 6) & 3; break;
            case 0xFF12: this.nr12 = val; this.ch1.updateEnvelope(val); break;
            case 0xFF13: this.nr13 = val; this.gFreq(this.ch1, (this.ch1.freq & 0x700) | val); this.ch1.setFreq((this.ch1.freq & 0x700) | val); break;
            case 0xFF14: {
                this.nr14 = val;
                const ch1 = this.ch1;
                this.gFreq(ch1, (ch1.freq & 0x0FF) | ((val & 7) << 8));
                ch1.setFreq((ch1.freq & 0x0FF) | ((val & 7) << 8), this.oldFreqChange());
                const wasActive = ch1.enabled;
                if (this.writeLenTrigger(ch1, val, 64)) {
                    this.pulseNearStep(ch1, wasActive);
                    ch1.trigger(this.envFirstSkipped(), this.pulseStartTicks(ch1, wasActive));
                    this.sweepTrigger(wasActive);
                }
                break;
            }

            case 0xFF16: this.nr21 = val; this.ch2.len = 64 - (val & 0x3F); this.ch2.duty = (val >> 6) & 3; break;
            case 0xFF17: this.nr22 = val; this.ch2.updateEnvelope(val); break;
            case 0xFF18: this.nr23 = val; this.gFreq(this.ch2, (this.ch2.freq & 0x700) | val); this.ch2.setFreq((this.ch2.freq & 0x700) | val); break;
            case 0xFF19: {
                this.nr24 = val;
                const ch2 = this.ch2;
                this.gFreq(ch2, (ch2.freq & 0x0FF) | ((val & 7) << 8));
                ch2.setFreq((ch2.freq & 0x0FF) | ((val & 7) << 8), this.oldFreqChange());
                const wasActive = ch2.enabled;
                if (this.writeLenTrigger(ch2, val, 64)) {
                    this.pulseNearStep(ch2, wasActive);
                    ch2.trigger(this.envFirstSkipped(), this.pulseStartTicks(ch2, wasActive));
                }
                break;
            }

            case 0xFF1A: this.nr30 = val; this.ch3.dacEnabled = (val & 0x80) !== 0; if (!this.ch3.dacEnabled) this.ch3.enabled = false; break;
            case 0xFF1B: this.nr31 = val; this.ch3.len = 256 - val; break;
            case 0xFF1C: this.nr32 = val; this.ch3.volCode = (val >> 5) & 3; break;
            case 0xFF1D: this.nr33 = val; this.ch3.freq = (this.ch3.freq & 0x700) | val; break;
            case 0xFF1E: {
                this.nr34 = val;
                this.ch3.freq = (this.ch3.freq & 0x0FF) | ((val & 7) << 8);
                const wasPlaying = this.ch3.enabled;
                if (this.writeLenTrigger(this.ch3, val, 256)) this.ch3.trigger(wasPlaying, this.cgbMode);
                break;
            }

            case 0xFF20: this.nr41 = val; this.ch4.len = 64 - (val & 0x3F); break;
            case 0xFF21:
                this.nr42 = val;
                if (!(val & 0xF8)) this.ch4.dacOff(this.cgbMode);
                this.ch4.updateEnvelope(val);
                break;
            case 0xFF22: this.nr43 = val; this.ch4.updateFreq(val, this.alignment(), this.model); break;
            case 0xFF23:
                this.nr44 = val;
                if (val & 0x80) this.triggerNoise(val);
                else this.writeLenTrigger(this.ch4, val, 64);
                break;

            case 0xFF24: this.nr50 = val; break;
            case 0xFF25:
                this.nr51 = val;
                for (let i = 0; i < 4; i++) {
                    this.rightEn[i] = (val & (1 << i)) !== 0;
                    this.leftEn[i] = (val & (1 << (i + 4))) !== 0;
                }
                this.updateMasks();
                break;
            case 0xFF26:
                if (!(val & 0x80)) {
                    if (this.enabled) { // Power off
                        this.enabled = false;
                        this.clearRegisters();
                        // DMG keeps the length counters; CGB resets them
                        if (this.cgbMode) this.resetLengths(64, 256);
                    }
                } else if (!this.enabled) { // Power on
                    this.enabled = true;
                    this.gPowerOn();
                    this.gridOdd = !this.doubleSpeed;
                    this.clk = 0;
                    this.clearRegisters(); // duty positions and wave sample buffer start at 0
                    this.fsStep = 0;       // next DIV-APU event is step 0 (but see fsSkip)
                    this.fsSkip = this.fsTimer + this.mLen >= 4096; // DIV bit already set (as of the end of this M-cycle): the first event is skipped
                }
                this.nr52 = val & 0x80;
                break;
        }
    }

    // Stub mute for UI
    setMute(ch, mute) {
        if (ch === 1) this.ch1.muted = mute;
        if (ch === 2) this.ch2.muted = mute;
        if (ch === 3) this.ch3.muted = mute;
        if (ch === 4) this.ch4.muted = mute;
    }

    save() {
        return {
            enabled: this.enabled,
            nr10: this.nr10, nr11: this.nr11, nr12: this.nr12, nr13: this.nr13, nr14: this.nr14,
            nr21: this.nr21, nr22: this.nr22, nr23: this.nr23, nr24: this.nr24,
            nr30: this.nr30, nr31: this.nr31, nr32: this.nr32, nr33: this.nr33, nr34: this.nr34,
            nr41: this.nr41, nr42: this.nr42, nr43: this.nr43, nr44: this.nr44,
            nr50: this.nr50, nr51: this.nr51, nr52: this.nr52,
            leftEn: [...this.leftEn],
            rightEn: [...this.rightEn],
            fsTimer: this.fsTimer,
            fsStep: this.fsStep,
            fsSkip: this.fsSkip,
            fsPending: this.fsPending,
            gridOdd: this.gridOdd,
            gcc: this.gcc, gLast: this.gLast, gCount: this.gCount,
            clk: this.clk,
            sweep: {
                countdown: this.sweepCountdown, calc: this.sweepCalc, reload: this.sweepReload,
                addend: this.sweepAddend, shadow: this.sweepShadow, unshifted: this.sweepUnshifted,
                instant: this.sweepInstant, hold: this.ch1RestartHold,
                completed: this.ch1Completed,
            },
            ch1: this.ch1.save(),
            ch2: this.ch2.save(),
            ch3: this.ch3.save(),
            ch4: this.ch4.save()
        };
    }

    load(data) {
        if (!data) return;
        this.syncModel();
        this.enabled = data.enabled;
        this.nr10 = data.nr10; this.nr11 = data.nr11; this.nr12 = data.nr12; this.nr13 = data.nr13; this.nr14 = data.nr14;
        this.nr21 = data.nr21; this.nr22 = data.nr22; this.nr23 = data.nr23; this.nr24 = data.nr24;
        this.nr30 = data.nr30; this.nr31 = data.nr31; this.nr32 = data.nr32; this.nr33 = data.nr33; this.nr34 = data.nr34;
        this.nr41 = data.nr41; this.nr42 = data.nr42; this.nr43 = data.nr43; this.nr44 = data.nr44;
        this.nr50 = data.nr50; this.nr51 = data.nr51; this.nr52 = data.nr52;
        if (Array.isArray(data.leftEn) && Array.isArray(data.rightEn)) {
            this.leftEn = data.leftEn.map(Boolean);
            this.rightEn = data.rightEn.map(Boolean);
        } else {
            // Older savestates: derive output routing from NR51
            for (let i = 0; i < 4; i++) {
                this.rightEn[i] = (this.nr51 & (1 << i)) !== 0;
                this.leftEn[i] = (this.nr51 & (1 << (i + 4))) !== 0;
            }
        }
        this.updateMasks();
        this.fsTimer = data.fsTimer;
        this.fsStep = data.fsStep;
        this.fsSkip = !!data.fsSkip;
        // (Older savestates clocked the event at fsTimer = 8192: one within the last M-cycle is due.)
        this.fsPending = 'fsPending' in data ? !!data.fsPending : this.fsTimer >= 8192 - 4;
        this.gridOdd = 'gridOdd' in data ? !!data.gridOdd : false;
        this.clk = (data.clk | 0) & CLK_MASK;
        this.gcc = +data.gcc || 0; this.gLast = +data.gLast || 0; this.gCount = +data.gCount || 0;
        this.flush();
        if (data.ch1) this.ch1.load(data.ch1);
        if (data.ch2) this.ch2.load(data.ch2);
        if (data.ch3) this.ch3.load(data.ch3);
        if (data.ch4) this.ch4.load(data.ch4);
        const s = data.sweep;
        if (s) {
            this.sweepCountdown = s.countdown & 7; this.sweepCalc = s.calc | 0; this.sweepReload = s.reload | 0;
            this.sweepAddend = s.addend & 0x7FF; this.sweepShadow = s.shadow & 0x7FF;
            this.sweepUnshifted = !!s.unshifted; this.sweepInstant = !!s.instant;
            this.ch1RestartHold = s.hold | 0; this.ch1Completed = s.completed & 0x7FF;
        } else {
            // Older savestates (shadowFreq / sweepTimer model): the pipeline is idle, the next
            // update adds the delta of the shadow frequency, the countdown reaches 7 when the
            // old timer would have reached 0.
            const c = data.ch1 || {};
            const shift = this.nr10 & 7;
            this.sweepShadow = (c.shadowFreq | 0) & 0x7FF;
            this.sweepAddend = this.sweepShadow >> shift;
            if ((this.nr10 & 8) && shift) this.sweepAddend ^= 0x7FF;
            this.sweepCountdown = (7 - ((c.sweepTimer | 0) || 8)) & 7;
            this.sweepCalc = 0; this.sweepReload = 0; this.sweepUnshifted = false; this.sweepInstant = false;
            this.ch1RestartHold = 0; this.ch1Completed = c.sweepNegUsed ? this.sweepAddend : 0;
        }
    }
}

// ---------------------------------------------------------------------------
// Channels. Length counters count DOWN (len = max - NRx1 length field); 0 means
// expired. The APU handles NRx4 length/trigger bookkeeping (it needs the frame
// sequencer phase) and then calls trigger().
// ---------------------------------------------------------------------------

class PulseChannel {
    constructor(id) {
        this.id = id;
        this.enabled = false;
        this.freq = 0;
        this.duty = 0; // 0-3
        this.len = 0;
        this.lenEnabled = false;

        // Gambatte DutyUnit (APU.pulseNearStep): tick of the next duty step (-1 none), position, period
        this.gNext = -1; this.gPos = 0; this.gPeriod = 4096;
        this.pcmGlitch = false; // the last duty step landed on the last cycle stepped, from a zero output (not saved)
        this.timer = 0;
        this.dutyPos = 0;
        this.since = 1000;  // cycles since the last frequency timer reload (capped)
        this.dutyLatch = 0; // duty in effect for the current sample: NRx1 changes apply at the next duty step
        this.suppressed = false; // first sample after a trigger from off is silent until the first duty step

        this.vol = 0;
        this.envVol = 0;
        this.envDir = 0;
        this.envPeriod = 0;
        this.envTimer = 0;
        this.envRunning = false; // stops once the volume hits 0 or 15
        this.envExtra = false;   // extra envelope tick pending (see envelopeWriteGlitch)

        // (Channel 1's frequency sweep lives in the APU: SameBoy keeps it in gb->apu too.)

        this.muted = false;
        this.dacEnabled = false;
    }

    // Power-off / power-on state. The length counter is handled by the caller
    // (kept on DMG, reset to max on CGB).
    reset() {
        this.enabled = false;
        this.freq = 0; this.duty = 0; this.lenEnabled = false;
        this.timer = 0; this.dutyPos = 0; this.suppressed = false; this.dutyLatch = 0;
        this.vol = 0; this.envTimer = 0; this.envRunning = false;
        this.updateEnvelope(0);
    }

    updateEnvelope(val) {
        if (this.enabled) envelopeWriteGlitch(this, val);
        this.envVol = (val >> 4) & 0xF;
        this.envDir = (val & 8) ? 1 : -1;
        this.envPeriod = (val & 7);
        this.dacEnabled = (val & 0xF8) !== 0;
        if (!this.dacEnabled) this.enabled = false;
    }

    // Frequency write. The reload at a timer expiry samples the frequency a few
    // cycles late: a write within 3 cycles after the expiry still applies to it.
    // CGB-C and older (old): a frequency change from >= 0x700 to < 0x700 only counts on the very
    // cycle of the expiry (SameBoy GB_apu_write NR14: sample_countdown & 1 for those models
    // outside CGB-D/E; SameSuite channel_1_freq_change_timing-cgb0BC).
    setFreq(f, old = false) {
        const win = old && (this.freq & 0x700) === 0x700 && (f & 0x700) !== 0x700 ? 2 : 4;
        if (this.enabled && this.since < win) this.timer += (this.freq - f) * 4;
        this.freq = f;
    }

    // envSkip: APU.envFirstSkipped(). startTicks: 2 MHz ticks to the
    // first duty step (APU.pulseStartTicks: it depends on the 1 MHz phase and on whether the
    // channel was running, which is what keeps every duty step on the 1 MHz grid).
    trigger(envSkip, startTicks) {
        const wasEnabled = this.enabled;
        this.enabled = true;
        this.vol = this.envVol;
        this.envTimer = this.envPeriod || 8;
        if (envSkip) this.envTimer++; // the next envelope event does not count
        this.envRunning = true;
        this.envExtra = false;
        this.since = 1000;
        if (!wasEnabled) this.suppressed = true;
        this.timer = startTicks * APU_TICK;
        if (!this.dacEnabled) this.enabled = false;
    }

    step(cycles) {
        this.pcmGlitch = false;
        if (!this.enabled) return 0; // duty position and countdown stay frozen (CGB; SameBoy GB_apu_run)

        // Quick exit if output is silence (optimization)
        if (this.muted || this.vol === 0) {
            // Fast forward timer
            this.timer -= cycles;
            this.since += cycles;
            while (this.timer <= 0) {
                this.since = -this.timer;
                this.timer += (2048 - this.freq) * 4;
                this.dutyPos = (this.dutyPos + 1) & 7;
                this.dutyLatch = this.duty;
                this.suppressed = false;
            }
            return 0; // Integrated silence is 0
        }

        let total = 0;
        let remaining = cycles;

        while (remaining > 0) {
            // Current Output
            const currentOut = this.suppressed ? 0 : DUTY_TABLE[this.dutyLatch][this.dutyPos] * this.vol;

            if (remaining < this.timer) {
                total += currentOut * remaining;
                this.timer -= remaining;
                this.since += remaining;
                remaining = 0;
            } else {
                const run = this.timer;
                total += currentOut * run;
                remaining -= run;

                // Update State
                this.timer = (2048 - this.freq) * 4;
                this.since = 0;
                this.dutyPos = (this.dutyPos + 1) & 7;
                this.dutyLatch = this.duty;
                this.suppressed = false;
                if (remaining === 0 && currentOut === 0) this.pcmGlitch = true; // see APU.readPcm
            }
        }
        return total;
    }

    // The next duty step happens now (APU.pulseNearStep).
    forceStep() {
        this.dutyPos = (this.dutyPos + 1) & 7;
        this.dutyLatch = this.duty;
        this.suppressed = false;
    }

    tickLength() {
        if (this.lenEnabled && this.len > 0) {
            this.len--;
            if (this.len === 0) this.enabled = false;
        }
    }

    // Armed by enabling the envelope (NRx2 period 0 -> nonzero) on a running channel.
    extraTickEnvelope() {
        if (!this.envExtra) return;
        this.envExtra = false;
        if (!this.enabled) return;
        const newVol = this.vol + this.envDir;
        if (newVol >= 0 && newVol <= 15) this.vol = newVol;
    }

    // Period 0 counts as 8 for the timer but never changes the volume.
    tickEnvelope() {
        if (--this.envTimer > 0) return;
        this.envTimer = this.envPeriod || 8;
        if (!this.envRunning || this.envPeriod === 0) return;
        const newVol = this.vol + this.envDir;
        if (newVol >= 0 && newVol <= 15) this.vol = newVol;
        else this.envRunning = false;
    }

    getOutput() {
        if (!this.enabled || this.muted || !this.dacEnabled) return 0;

        if (this.suppressed) return 0;
        return DUTY_TABLE[this.dutyLatch][this.dutyPos] * this.vol; // 0-15
    }

    save() {
        return {
            enabled: this.enabled,
            freq: this.freq,
            duty: this.duty,
            len: this.len,
            lenEnabled: this.lenEnabled,
            timer: this.timer,
            since: this.since,
            dutyPos: this.dutyPos,
            suppressed: this.suppressed,
            dutyLatch: this.dutyLatch,
            gNext: this.gNext, gPos: this.gPos, gPeriod: this.gPeriod,
            vol: this.vol,
            envVol: this.envVol,
            envDir: this.envDir,
            envPeriod: this.envPeriod,
            envTimer: this.envTimer,
            envRunning: this.envRunning,
            envExtra: this.envExtra,
            dacEnabled: this.dacEnabled
        };
    }

    load(data) {
        this.enabled = data.enabled;
        this.freq = data.freq;
        this.duty = data.duty;
        this.len = data.len;
        this.lenEnabled = data.lenEnabled;
        this.timer = data.timer;
        this.since = data.since ?? 1000;
        this.dutyPos = data.dutyPos;
        this.suppressed = !!data.suppressed;
        this.dutyLatch = data.dutyLatch ?? data.duty;
        // (older savestates: no Gambatte duty step pending, see APU.pulseNearStep)
        this.gNext = typeof data.gNext === 'number' ? data.gNext : -1;
        this.gPos = (data.gPos | 0) & 7;
        this.gPeriod = data.gPeriod > 0 ? data.gPeriod : 4096;
        this.vol = data.vol;
        this.envVol = data.envVol;
        this.envDir = data.envDir;
        this.envPeriod = data.envPeriod;
        this.envTimer = data.envTimer;
        this.envRunning = data.envRunning ?? true;
        this.envExtra = !!data.envExtra;
        this.dacEnabled = data.dacEnabled;
    }
}

class WaveChannel {
    constructor() {
        this.enabled = false;
        this.dacEnabled = false;
        this.len = 0;
        this.lenEnabled = false;
        this.freq = 0;
        this.volCode = 0;
        this.waveRam = new Uint8Array(16);
        this.timer = 0;     // cycles until the next sample read
        this.pos = 0;       // index (0-31) of the last sample read
        this.sampleBuf = 0; // wave RAM byte holding the last sample read
        this.readAge = -1;  // cycles since the last sample read, -1 = none since trigger (DMG wave access)
        this.muted = false;
    }

    reset() {
        this.enabled = false;
        this.lenEnabled = false;
        this.dacEnabled = false;
        this.freq = 0; this.volCode = 0;
        this.timer = 0; this.pos = 0; this.sampleBuf = 0; this.readAge = -1;
    }

    // NR34 trigger (SameBoy GB_apu_write NR34). wasActive: the channel was playing.
    // A retrigger on the tick right before a sample read (SameBoy sample_countdown == 0: the
    // read is the next 2 MHz tick) refills the sample buffer from byte 0, and on the DMG first
    // corrupts wave RAM: the byte about to be read is copied to byte 0 if it is one of bytes
    // 0-3; otherwise the first byte of its 4-byte block becomes the bitwise majority of
    // bytes 0, block start and the byte itself, and that block is copied to bytes 0-3.
    trigger(wasActive, cgb) {
        if (wasActive && this.timer > 0 && this.timer <= APU_TICK) {
            const ram = this.waveRam;
            if (!cgb) {
                const offset = ((this.pos + 1) >> 1) & 0xF; // byte about to be read
                if (offset < 4) {
                    ram[0] = ram[offset];
                } else {
                    const base = offset & ~3;
                    const a = ram[0], b = ram[base], c = ram[offset];
                    ram[base] = (a & b) | (a & c) | (b & c);
                    ram.copyWithin(0, base, base + 4);
                }
            }
            this.sampleBuf = ram[0];
        }
        this.enabled = this.dacEnabled;
        // Position resets; otherwise the buffered sample plays first and the next read is
        // index 1. SameBoy: sample_countdown = (length ^ 0x7FF) + 3, read after countdown + 1 ticks.
        this.pos = 0;
        this.timer = ((this.freq ^ 0x7FF) + 4) * APU_TICK;
        this.readAge = -1;
    }

    // Wave RAM index the CPU reaches while the channel plays, or -1. CGB: always the byte being
    // played. DMG: only if the 2 MHz tick that ended at the access read wave RAM (SameBoy
    // wave_form_just_read: a read on the last tick of the run before the access).
    accessIndex(cgb) {
        if (cgb) return this.pos >> 1;
        return (this.readAge >= 0 && this.readAge < APU_TICK) ? (this.pos >> 1) : -1;
    }

    step(cycles) {
        if (!this.enabled) return 0;

        if (this.muted || this.volCode === 0) {
            let timer = this.timer - cycles;
            if (timer <= 0) {
                const per = (2048 - this.freq) * 2;
                const n = Math.floor(-timer / per) + 1; // samples read during this step
                timer += n * per;
                this.pos = (this.pos + n) & 31;
                this.sampleBuf = this.waveRam[this.pos >> 1];
                this.readAge = per - timer;
            } else if (this.readAge >= 0) {
                this.readAge += cycles;
            }
            this.timer = timer;
            return 0;
        }

        let total = 0;
        let remaining = cycles;
        const shift = this.volCode - 1;

        while (remaining > 0) {
            // Upper nibble first (even index), then lower nibble
            const b = this.sampleBuf;
            const currentOut = (((this.pos & 1) === 0) ? (b >> 4) : (b & 0xF)) >> shift;

            if (remaining < this.timer) {
                total += currentOut * remaining;
                this.timer -= remaining;
                if (this.readAge >= 0) this.readAge += remaining;
                remaining = 0;
            } else {
                const run = this.timer;
                total += currentOut * run;
                remaining -= run;

                // Read the next sample
                this.timer = (2048 - this.freq) * 2;
                this.pos = (this.pos + 1) & 31;
                this.sampleBuf = this.waveRam[this.pos >> 1];
                this.readAge = 0;
            }
        }
        return total;
    }

    tickLength() {
        if (this.lenEnabled && this.len > 0) {
            this.len--;
            if (this.len === 0) this.enabled = false;
        }
    }

    getOutput() {
        if (!this.enabled || !this.dacEnabled || this.muted) return 0;
        if (this.volCode === 0) return 0;
        const b = this.sampleBuf;
        // Vol shift: 0=Mute, 1=100%, 2=50% (>>1), 3=25% (>>2)
        return (((this.pos & 1) === 0) ? (b >> 4) : (b & 0xF)) >> (this.volCode - 1);
    }

    save() {
        return {
            enabled: this.enabled,
            dacEnabled: this.dacEnabled,
            len: this.len,
            lenEnabled: this.lenEnabled,
            freq: this.freq,
            volCode: this.volCode,
            waveRam: Array.from(this.waveRam),
            timer: this.timer,
            pos: this.pos,
            sampleBuf: this.sampleBuf,
            readAge: this.readAge
        };
    }

    load(data) {
        this.enabled = data.enabled;
        this.dacEnabled = data.dacEnabled;
        this.len = data.len;
        this.lenEnabled = data.lenEnabled;
        this.freq = data.freq;
        this.volCode = data.volCode;
        if (data.waveRam) this.waveRam = new Uint8Array(data.waveRam);
        this.timer = data.timer;
        this.pos = data.pos;
        this.sampleBuf = data.sampleBuf ?? this.waveRam[(this.pos & 31) >> 1];
        this.readAge = data.readAge ?? -1;
    }
}

class NoiseChannel {
    constructor() {
        this.enabled = false;
        this.len = 0;
        this.lenEnabled = false;
        this.vol = 0;
        this.envVol = 0;
        this.envDir = 0;
        this.envPeriod = 0;
        this.envTimer = 0;
        this.envRunning = false;
        this.envExtra = false;
        this.muted = false;
        this.dacEnabled = false;

        this.clockShift = 0;
        this.lfsrWidth = 0;
        this.divisorCode = 0;

        // The LFSR is clocked by a 14-bit counter that increments every `period()` system
        // cycles (SameBoy: every (NR43 & 7) * 4 2 MHz ticks, 2 for code 0); the LFSR steps on a
        // rising edge of counter bit clockShift. As in SameBoy (apu.c GB_apu_run /
        // prepare_noise_start) the counter is never cleared by a trigger: it keeps counting in
        // the background after the channel stops (until its DAC is turned off or the APU powered
        // off), and a trigger only reloads the countdown to the next increment.
        this.timer = 0;            // [counter_countdown * 2] system cycles to the next increment, 0 = unset
        this.counter = 0;          // [counter]
        this.lfsr = 0x7FFF;        // complement of SameBoy's lfsr (output = bit 0 inverted)
        this.counterActive = false; // [noise_counter_active] DAC was on at the trigger
        this.bgActive = false;      // [noise_background_counter_active] counting after the channel stopped
        this.startedDacOff = false; // [noise_started_with_dac_disabled]
        this.didStep = false;       // [did_step_counter]
        this.reloaded = false;      // [countdown_reloaded] the counter incremented at the end of the last step
        this.delayedStart = 0;      // DMG: system cycles until a deferred trigger takes effect (APU.triggerNoise)
    }

    reset() {
        this.enabled = false;
        this.lenEnabled = false;
        this.vol = 0; this.envTimer = 0; this.envRunning = false;
        this.updateEnvelope(0);
        this.clockShift = 0; this.lfsrWidth = 0; this.divisorCode = 0;
        this.timer = 0; this.counter = 0; this.lfsr = 0x7FFF;
        this.counterActive = false; this.bgActive = false; this.startedDacOff = false;
        this.didStep = false; this.reloaded = false; this.delayedStart = 0;
    }

    updateEnvelope(val) {
        if (this.enabled) envelopeWriteGlitch(this, val);
        this.envVol = (val >> 4) & 0xF;
        this.envDir = (val & 8) ? 1 : -1;
        this.envPeriod = (val & 7);
        this.dacEnabled = (val & 0xF8) !== 0;
        if (!this.dacEnabled) this.enabled = false;
    }

    // NR42 write that turns the DAC off (SameBoy GB_apu_write NR42), before updateEnvelope.
    dacOff(cgb) {
        if (this.enabled && this.divisorCode !== 0) {
            if (this.timer <= 2 * APU_TICK) this.counter = (this.counter + 1) & 0x3FFF;
            this.bgActive = false;
        }
        if (!cgb) this.bgActive = false; // DMG: stops counting, even after length expiry
        this.counterActive = false;
    }

    // NR43 write. a: alignment (2 MHz ticks since power-on, mod 4).
    updateFreq(val, a = 0, model = MODEL_CGB_E) {
        this.clockShift = (val >> 4) & 0xF;
        this.lfsrWidth = (val & 8) ? 1 : 0; // 0=15, 1=7
        this.divisorCode = val & 7;
        // A write on the very tick the counter reloaded restarts the countdown with the new period
        // plus an alignment-dependent offset (SameBoy GB_apu_write NR43, countdown_reloaded);
        // otherwise the running countdown finishes first and the new period applies after it.
        if (this.reloaded) {
            const div = this.divisorCode ? this.divisorCode * 4 : 2; // 2 MHz ticks
            const extra = div === 2 ? 0 : (model > MODEL_CGB_C ? NOISE_RELOAD_ALIGN : NOISE_RELOAD_ALIGN_OLD)[a & 3];
            this.timer = (div + extra) * APU_TICK;
        }
        // Selecting a different counter bit never steps the LFSR at once here: the edge is
        // detected between consecutive counter values (SameBoy's NR43 glitch steps are not modelled).
    }

    // System cycles between counter increments
    period() {
        return this.divisorCode === 0 ? 2 * APU_TICK : this.divisorCode * 4 * APU_TICK;
    }

    clockLfsr() {
        const xor = (this.lfsr & 1) ^ ((this.lfsr >> 1) & 1);
        this.lfsr >>= 1;
        this.lfsr |= (xor << 14);
        if (this.lfsrWidth) {
            this.lfsr &= ~(1 << 6);
            this.lfsr |= (xor << 6);
        }
    }

    // NR44 trigger. a: alignment (2 MHz ticks since power-on, mod 4).
    trigger(envSkip, a, model, ds) {
        this.vol = this.envVol;
        this.envTimer = this.envPeriod || 8;
        if (envSkip) this.envTimer++; // the next envelope event does not count
        this.envRunning = true;
        this.envExtra = false;
        this.prepareStart(a, model, ds);
        this.didStep = (a & 3) === 2;
        this.enabled = this.dacEnabled;
    }

    // SameBoy prepare_noise_start: the countdown to the first counter increment after a
    // trigger, in 2 MHz ticks, from the divisor, the alignment, the model and whether the
    // channel / the background counter were running. Called before `enabled` is updated.
    prepareStart(a, model, ds) {
        const active = this.enabled;
        this.counterActive = this.dacEnabled;
        const wasStartedDacOff = this.startedDacOff;
        this.startedDacOff = !this.counterActive;
        let divisor = this.divisorCode;
        const wasBg = this.bgActive;
        this.bgActive = true;
        let instantStep = false, div1Glitch = false;
        const cd = this.timer / APU_TICK; // previous countdown in ticks

        if (divisor > 1 && cd === 1) {
            this.counter = (this.counter + 1) & 0x3FFF;
        } else if (divisor > 1 && cd === 2 && active && model <= MODEL_CGB_C && ds) {
            this.counter = (this.counter + 1) & 0x3FFF;
        } else if (cd === 2 && (a & 3) === 0 && active) {
            if (divisor === 0) {
                divisor = 8;
            } else if (divisor === 1) {
                if (!this.didStep) div1Glitch = true;
                const oldBit = (this.counter >> this.clockShift) & 1;
                this.counter = (this.counter + 1) & 0x3FFF;
                const newBit = (this.counter >> this.clockShift) & 1;
                if (newBit && !oldBit) instantStep = true;
            }
        }
        let t = divisor === 0 ? 6 : divisor * 4 + 6;
        if (a & 1) {
            if (!divisor) {
                if (model <= MODEL_CGB_C) t++;
                else if (wasBg) t--;
                else t++;
            } else if (a & 2) {
                if (divisor === 1 && !active) t++;
                else t -= 3;
            } else {
                t--;
                if (divisor === 1 && active) t -= 4;
            }
        } else if (divisor) {
            if (a & 2) {
                if (ds && model <= MODEL_CGB_C && divisor === 1) t += 2;
                else t -= 2;
            } else if (divisor > 1 && (!ds || model > MODEL_CGB_C)) {
                t -= 4;
            } else if (divisor === 1 && active && this.clockShift === 0) {
                t -= 4;
            }
        } else if (ds && model <= MODEL_CGB_C) {
            t += 2;
        }
        // Background counting glitches
        if (divisor > 1) {
            if (!this.counterActive && !(a & 3)) t += 4;
        } else if (wasBg && !active && !(a & 3)) {
            if (divisor === 0) { if (wasStartedDacOff) t += 28; }
            else t -= 4;
        }
        if (!divisor && model <= MODEL_CGB_C && wasBg && !active && ds) t--;
        if (div1Glitch) t -= 4;
        this.timer = t * APU_TICK;

        // SameBoy: lfsr = 0x0055 in this edge case ("confirmed ... despite being seemingly
        // arbitrary"), else 0; complemented here.
        this.lfsr = (!divisor && active && (a & 3) === 3) ? (0x7FFF & ~0x0055) : 0x7FFF;
        if (instantStep) this.clockLfsr();
    }

    step(cycles) {
        if (!this.enabled) {
            // Background counting: the counter keeps running, the LFSR does not step
            if (this.bgActive || this.counterActive) this.countSilently(cycles);
            return 0;
        }

        let total = 0;
        let remaining = cycles;
        const audible = !this.muted && this.vol !== 0;
        const p = this.period();
        if (this.timer === 0) this.timer = p;
        let out = audible ? ((this.lfsr & 1) ^ 1) * this.vol : 0; // Bit 0 inverted

        while (remaining >= this.timer) {
            const run = this.timer;
            total += out * run;
            remaining -= run;
            this.timer = p;
            const old = this.counter;
            const c = (old + 1) & 0x3FFF;
            this.counter = c;
            this.didStep = true;
            // Clock the LFSR on a rising edge of the selected counter bit
            if (((c & ~old) >> this.clockShift) & 1) {
                this.clockLfsr();
                if (audible) out = ((this.lfsr & 1) ^ 1) * this.vol;
            }
        }
        if (remaining > 0) {
            total += out * remaining;
            this.timer -= remaining;
            this.reloaded = false;
        } else {
            this.reloaded = true;
        }
        return total;
    }

    // Counter increments without LFSR steps (channel stopped, background counter running).
    countSilently(cycles) {
        const p = this.period();
        if (this.timer === 0) this.timer = p;
        if (cycles < this.timer) {
            this.timer -= cycles;
            this.reloaded = false;
            return;
        }
        const rest = cycles - this.timer;
        const n = 1 + Math.floor(rest / p);
        const r = rest - (n - 1) * p;
        this.counter = (this.counter + n) & 0x3FFF;
        this.didStep = true;
        this.timer = r === 0 ? p : p - r;
        this.reloaded = r === 0;
    }

    tickLength() {
        if (this.lenEnabled && this.len > 0) {
            this.len--;
            if (this.len === 0) this.enabled = false;
        }
    }

    // Armed by enabling the envelope (NRx2 period 0 -> nonzero) on a running channel.
    extraTickEnvelope() {
        if (!this.envExtra) return;
        this.envExtra = false;
        if (!this.enabled) return;
        const newVol = this.vol + this.envDir;
        if (newVol >= 0 && newVol <= 15) this.vol = newVol;
    }

    // Period 0 counts as 8 for the timer but never changes the volume.
    tickEnvelope() {
        if (--this.envTimer > 0) return;
        this.envTimer = this.envPeriod || 8;
        if (!this.envRunning || this.envPeriod === 0) return;
        const newVol = this.vol + this.envDir;
        if (newVol >= 0 && newVol <= 15) this.vol = newVol;
        else this.envRunning = false;
    }

    getOutput() {
        if (!this.enabled || this.muted || !this.dacEnabled) return 0;
        return ((this.lfsr & 1) ^ 1) * this.vol; // Bit 0 inverted
    }

    save() {
        return {
            enabled: this.enabled,
            len: this.len,
            lenEnabled: this.lenEnabled,
            vol: this.vol,
            envVol: this.envVol,
            envDir: this.envDir,
            envPeriod: this.envPeriod,
            envTimer: this.envTimer,
            envRunning: this.envRunning,
            envExtra: this.envExtra,
            clockShift: this.clockShift,
            lfsrWidth: this.lfsrWidth,
            divisorCode: this.divisorCode,
            timer: this.timer,
            counter: this.counter,
            lfsr: this.lfsr,
            dacEnabled: this.dacEnabled,
            counterActive: this.counterActive,
            bgActive: this.bgActive,
            startedDacOff: this.startedDacOff,
            didStep: this.didStep,
            reloaded: this.reloaded,
            delayedStart: this.delayedStart
        };
    }

    load(data) {
        this.enabled = data.enabled;
        this.len = data.len;
        this.lenEnabled = data.lenEnabled;
        this.vol = data.vol;
        this.envVol = data.envVol;
        this.envDir = data.envDir;
        this.envPeriod = data.envPeriod;
        this.envTimer = data.envTimer;
        this.envRunning = data.envRunning ?? true;
        this.envExtra = !!data.envExtra;
        this.clockShift = data.clockShift;
        this.lfsrWidth = data.lfsrWidth;
        this.divisorCode = data.divisorCode;
        this.counter = (data.counter | 0) & 0x3FFF;
        this.lfsr = data.lfsr;
        this.dacEnabled = data.dacEnabled;
        if (typeof data.counterActive === 'boolean') {
            this.timer = data.timer | 0;
            this.counterActive = data.counterActive;
            this.bgActive = !!data.bgActive;
            this.startedDacOff = !!data.startedDacOff;
            this.didStep = !!data.didStep;
            this.reloaded = !!data.reloaded;
            this.delayedStart = data.delayedStart | 0;
        } else {
            // Older savestates (stage-1 start model): a channel still waiting for its start
            // delay (running === false) has armTimer cycles to go, then a full period.
            const running = data.running ?? this.enabled;
            this.timer = running ? (data.timer | 0) : (data.armTimer | 0) + this.period();
            this.counterActive = !!this.enabled;
            this.bgActive = !!this.enabled;
            this.startedDacOff = false;
            this.didStep = false;
            this.reloaded = false;
            this.delayedStart = 0;
        }
    }
}

return { MODEL_DMG, MODEL_CGB_C, MODEL_CGB_D, MODEL_CGB_E, MODEL_AGB, APU };
})();

// ---- js/sgb-border.js ----
__modules["sgb-border"] = (function () {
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
function buildDefaultBorder() {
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

const DEFAULT_BORDER_W = W;
const DEFAULT_BORDER_H = H;

return { buildDefaultBorder, DEFAULT_BORDER_W, DEFAULT_BORDER_H };
})();

// ---- js/sgb.js ----
__modules["sgb"] = (function () {
// Super Game Boy: command packets, colours, attributes, border and multiplayer joypad IDs.
//
// Protocol (writes to P1/JOYP, only P14=bit4 and P15=bit5 matter):
//   $00 (both low)  : reset pulse, starts a 128-bit packet
//   $20 (P14=0,P15=1): data bit 0     $10 (P14=1,P15=0): data bit 1
//   $30 (both high) : idle, separates the pulses
// A packet is 16 bytes, LSB first, followed by one stop bit. Commands may span
// 1..7 packets; every packet starts with its own reset pulse.
//
// SGB handling only becomes active if the ROM header declares SGB support
// (0x146 == 0x03 and old licensee 0x14B == 0x33), the cartridge runs on DMG hardware (never
// for CGB carts) and the host has not switched the SGB features off (`enabled`).
//
// Implemented: PAL01/23/03/12, PAL_SET, PAL_TRN, PAL_PRI (flag only), ATTR_BLK/LIN/DIV/CHR,
// ATTR_TRN, ATTR_SET, MASK_EN, MLT_REQ (joypad IDs, per-player input via setPlayerInput),
// CHR_TRN, PCT_TRN (border), ICON_EN bit 2 (suppresses further commands), SOUND (decoded and
// reported through onSound/onMute; no SNES audio is played). Parsed and stored, no effect:
// ATRC_EN, TEST_EN, OBJ_TRN, SOU_TRN, PAL_PRI. Accepted and ignored: DATA_SND, DATA_TRN, JUMP
// (they need a SNES CPU) and unknown codes (>= $1A are stubs on real hardware).
//
// Default border (setDefaultBorder): an original generated 256x224 frame (js/sgb-border.js),
// shown while no game border has been transferred. Game borders always win.
//
// Display: the first display-related command attaches this object as the PPU's SGB output
// (ppu.setSgbOutput): the line renderers then write shade indices 0..3 (after BGP/OBPx) into
// `shades`, and frameDone() (called by the PPU at VBlank) colours them per 8x8 cell with the
// four SGB palettes into the PPU's 160x144 frameBuffer. MASK_EN is applied there (the GB side
// keeps rendering, so VRAM transfers work while the screen is frozen). VRAM transfers (*_TRN)
// read the picture as displayed: the 4 KiB are re-encoded from the shades of the first frame
// that was completely drawn after the command (tiles 0..255 = screen cells in reading order).
// With a border (PCT_TRN received) and `showBorder`, `borderShown` is true and present()
// draws a 256x224 picture (border, game picture at 48,40) to the canvas instead.
const { Utils } = __modules["utils"];
const { buildDefaultBorder } = __modules["sgb-border"];

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
function pack(r, g, b) {
    return LITTLE_ENDIAN
        ? (((255 << 24) | (b << 16) | (g << 8) | r) >>> 0)
        : (((r << 24) | (g << 16) | (b << 8) | 255) >>> 0);
}
// SNES colours are shown on a TV: plain x*255/31 scaling, no LCD correction.
function rgb555(v) {
    return pack(((v & 0x1F) * 255 / 31) | 0, (((v >> 5) & 0x1F) * 255 / 31) | 0, (((v >> 10) & 0x1F) * 255 / 31) | 0);
}
const BLACK = pack(0, 0, 0);

const SGB_BORDER_W = 256;
const SGB_BORDER_H = 224;
const GAME_X = 48, GAME_Y = 40;
// VBlanks after a *_TRN command until the transfer is read: the frame in which the command
// arrived is only partly drawn, the next one is complete.
const TRANSFER_WAIT = 2;
const BLOBS = ['sysPal', 'atf', 'chr', 'pct', 'attr'];

class SGB {
    constructor(ppu) {
        this.ppu = ppu;

        // Host settings (not part of the machine state)
        this.enabled = true;        // "Super Game Boy features"
        this.showBorder = true;     // "Show SGB border"
        this.onDisplayChange = null; // (borderShown) => void, called when borderShown changes
        this.borderShown = false;
        this.defaultBorder = 'off';  // 'off' | 'sgb-games' | 'always'
        this.hostPlayers = 4;        // pads the host provides (players above it press nothing)
        this.pads = [null, {}, {}, {}]; // buttons of players 2-4 (player 1 is the IO's own pad)
        this._soundCbs = [];
        this._muteCbs = [];
        this._playerCbs = [];
        this._lastPlayers = 1;
        this._pt = new Uint32Array(4); // plain DMG colours while only the default border is shown
        this._defaultLayer = null;

        // Packet receiver
        this.packet = new Uint8Array(16);
        this.bitIndex = 0;      // bits received in the current packet (0..128)
        this.prevState = 3;     // previous P14/P15 state (0..3)
        this.receiving = false; // between a reset pulse and the end of the packet
        this.cmdBuf = new Uint8Array(7 * 16);
        this.cmdPackets = 0;    // total packets expected for the current command
        this.cmdGot = 0;        // packets received so far

        // Machine state
        this.active = false;    // a packet start was seen
        this.colour = false;    // a display command was received: the SGB colours the picture
        this.pal = new Uint16Array(16);     // palettes 0-3 x colours 0-3 (colour 0 shared)
        this.attr = new Uint8Array(360);    // palette per 8x8 cell, 20x18
        this.sysPal = new Uint8Array(4096); // PAL_TRN: 512 system palettes
        this.atf = new Uint8Array(4050);    // ATTR_TRN: 45 attribute files
        this.chr = new Uint8Array(8192);    // CHR_TRN: 256 border tiles, 4bpp SNES format
        this.pct = new Uint8Array(0x880);   // PCT_TRN: 32x28 map + palettes 4-7
        this.hasBorder = false;
        this.mlt = 0;           // MLT_REQ: players - 1 (0, 1, 3; 2 = the invalid mode: three joypads)
        this.player = 0;        // current joypad (0..3)
        this.palPri = false;
        this.muted = false;         // SOUND: mute on (volume A = 3)
        this.iconBits = 0;          // ICON_EN disable bits (bit 2: no further commands)
        this.attractDisable = false;// ATRC_EN
        this.testEn = false;        // TEST_EN
        this.obj = { enable: false, changeColour: false, palettes: [0, 0, 0, 0] }; // OBJ_TRN
        this.pendCmd = -1;      // *_TRN command waiting for its frame
        this.pendArg = 0;
        this.pendWait = 0;

        // Output (host side)
        this.shades = new Uint32Array(160 * 144); // written by the PPU while attached
        this.shown = new Uint32Array(160 * 144);  // last displayed (not frozen) picture
        this.pal32 = new Uint32Array(16);
        this.out32 = null;
        this.borderImage = null;
        this.border32 = null;
        this.borderLayer = null;  // border pixels, 0 = transparent
        this.borderDirty = true;
        this._b64 = {};
        this.updatePal32();
    }

    reset() {
        this.receiving = false;
        this.bitIndex = 0;
        this.prevState = 3;
        this.packet.fill(0);
        this.cmdPackets = 0;
        this.cmdGot = 0;
        this.active = false;
        this.colour = false;
        this.pal.fill(0);
        this.attr.fill(0);
        this.sysPal.fill(0);
        this.atf.fill(0);
        this.chr.fill(0);
        this.pct.fill(0);
        this.hasBorder = false;
        this.mlt = 0;
        this.player = 0;
        this.palPri = false;
        this.iconBits = 0;
        this.attractDisable = false;
        this.testEn = false;
        this.obj = { enable: false, changeColour: false, palettes: [0, 0, 0, 0] };
        this.pendCmd = -1;
        this.pendArg = 0;
        this.pendWait = 0;
        this.shown.fill(0);
        this._b64 = {};
        this.updatePal32();
        this.syncOutput();
        this.setMuted(false);
        this.emitPlayers();
    }

    isSgbRom() {
        const mmu = this.ppu && this.ppu.mmu;
        const rom = mmu && mmu.rom;
        return this.enabled && !!rom && rom.length > 0x14B && rom[0x146] === 0x03 && rom[0x14B] === 0x33 && !mmu.cgbHardware;
    }

    // ---- Host settings ---------------------------------------------------------

    setEnabled(on) {
        on = !!on;
        if (on === this.enabled) return;
        this.enabled = on;
        if (!on) {
            this.receiving = false;
            if (this.ppu && this.ppu.setSgbMask) this.ppu.setSgbMask(0);
        }
        this.syncOutput();
    }

    setShowBorder(on) {
        this.showBorder = !!on;
        this.syncOutput();
    }

    // 'off': only game borders. 'sgb-games': also the generated frame for SGB-capable carts that
    // have not sent a border. 'always': also for every DMG cart (never for CGB carts/hardware).
    setDefaultBorder(mode) {
        if (mode !== 'off' && mode !== 'sgb-games' && mode !== 'always') mode = 'off';
        this.defaultBorder = mode;
        this.syncOutput();
    }

    // Call after a ROM has been loaded if reset() has not run since (reset() does it too).
    refresh() { this.syncOutput(); }

    get colouring() { return this.enabled && this.colour; }
    get gameBorder() { return this.enabled && this.colour && this.hasBorder; }

    defaultBorderApplies() {
        if (this.defaultBorder === 'off' || this.gameBorder) return false;
        const mmu = this.ppu && this.ppu.mmu;
        if (!mmu || mmu.cgbHardware || mmu.cgbMode) return false;
        return this.defaultBorder === 'always' ? true : this.isSgbRom();
    }

    // Attaches / detaches the PPU output stage and updates borderShown. The output stage is also
    // attached (plain DMG colours) when only the default border is shown, so present() is used.
    syncOutput() {
        const ppu = this.ppu;
        const attach = this.showBorder ? (this.colouring || this.defaultBorderApplies()) : this.colouring;
        if (ppu && typeof ppu.setSgbOutput === 'function') ppu.setSgbOutput(attach ? this : null);
        this.borderDirty = true;
        this.updateDisplay();
    }

    updateDisplay() {
        const shown = this.showBorder && (this.gameBorder || this.defaultBorderApplies());
        if (shown === this.borderShown) return;
        this.borderShown = shown;
        if (this.onDisplayChange) this.onDisplayChange(shown);
    }

    // ---- Host callbacks ---------------------------------------------------------

    // cb(request) for every SOUND command; returns an unsubscribe function.
    onSound(cb) { return this.addCb(this._soundCbs, cb); }
    // cb(muted, { fade: true }) when the SGB mute state changes (SOUND volume A = 3 -> mute on).
    onMute(cb) { return this.addCb(this._muteCbs, cb); }
    // cb(players) when MLT_REQ changes the number of players (1, 2 or 4).
    onPlayersChange(cb) { return this.addCb(this._playerCbs, cb); }
    addCb(list, cb) {
        if (typeof cb !== 'function') return () => {};
        list.push(cb);
        return () => { const i = list.indexOf(cb); if (i >= 0) list.splice(i, 1); };
    }
    setMuted(on, notify = true) {
        on = !!on;
        if (on === this.muted) return;
        this.muted = on;
        if (notify) for (const cb of this._muteCbs.slice()) cb(on, { fade: true });
    }
    emitPlayers() {
        const n = this.players;
        if (n === this._lastPlayers) return;
        this._lastPlayers = n;
        for (const cb of this._playerCbs.slice()) cb(n);
    }

    // ---- Multiplayer host API ---------------------------------------------------

    // Number of active players requested by MLT_REQ: 1, 2 or 4.
    get players() { return this.mlt === 0 ? 1 : this.mlt + 1; }
    // Pads the host provides (1-4). Players above it read as "no buttons pressed".
    setPlayers(n) { n = n | 0; this.hostPlayers = n < 1 ? 1 : n > 4 ? 4 : n; }
    // Buttons of player 2-4 (index 1..3): { a, b, select, start, right, left, up, down }.
    // Player 1 (index 0) is the normal joypad of the IO.
    setPlayerInput(player, buttons) {
        player |= 0;
        if (player < 1 || player > 3) return;
        this.pads[player] = buttons && typeof buttons === 'object' ? buttons : {};
    }

    // ---- Joypad ------------------------------------------------------------------

    // Called by IO on every write to P1.
    handleJoypadWrite(val) {
        const state = (val >> 4) & 3; // bit0 = P14, bit1 = P15
        const prev = this.prevState;
        this.prevState = state;

        // MLT_REQ: the next joypad is selected when P15 goes from low to high - in a mode with an even number of
        // joypads (2 or 4: mlt odd). Every rising edge counts, also the ones inside the packets a game sends
        // (the reset pulse, each '1' bit and the stop bit): SameSuite sgb/command_mlt_req.
        if ((this.mlt & 1) && (state & 2) && !(prev & 2)) this.player = (this.player + 1) & this.mlt;

        if (state === 0) {
            if (!this.isSgbRom()) return;
            this.active = true;
            this.receiving = true;
            this.bitIndex = 0;
            this.packet.fill(0);
            return;
        }

        if (!this.receiving || state === 3) return;
        // A bit is a pulse: only count it when preceded by idle (or the reset pulse). Repeated
        // writes of the same level (wide pulses) are one pulse. A direct change between the two
        // data levels ($10 <-> $20) is a falling edge on the other line: a new bit as well.
        if (prev === state) return;
        if (prev !== 3 && prev !== 0 && !(prev === 1 && state === 2) && !(prev === 2 && state === 1)) return;

        const bit = state === 1 ? 1 : 0; // $10 -> 1, $20 -> 0
        if (bit) this.packet[this.bitIndex >> 3] |= 1 << (this.bitIndex & 7);
        this.bitIndex++;

        if (this.bitIndex === 128) {
            // Packet complete (the stop bit that follows is ignored)
            this.receiving = false;
            this.packetComplete();
        }
    }

    // P1 read with MLT_REQ active: the joypad ID while both lines are high, no buttons for
    // players 2-4. -1: read the joypad normally.
    readJoypad(joypadState) {
        if (!this.mlt || !this.enabled) return -1;
        const sel = joypadState & 0x30;
        if (sel === 0x30) return 0xC0 | 0x30 | (0x0F - this.player);
        if (this.player !== 0) {
            const b = this.player < this.hostPlayers ? this.pads[this.player] || {} : {};
            let out = 0x0F;
            if (!(sel & 0x20)) {
                if (b.a) out &= ~1;
                if (b.b) out &= ~2;
                if (b.select) out &= ~4;
                if (b.start) out &= ~8;
            }
            if (!(sel & 0x10)) {
                if (b.right) out &= ~1;
                if (b.left) out &= ~2;
                if (b.up) out &= ~4;
                if (b.down) out &= ~8;
            }
            return 0xC0 | sel | out;
        }
        return -1;
    }

    // ---- Commands ----------------------------------------------------------------

    packetComplete() {
        if (this.cmdGot === 0) {
            let n = this.packet[0] & 7;
            if (n === 0) n = 1;
            this.cmdPackets = n;
            this.cmdBuf.fill(0);
        }
        this.cmdBuf.set(this.packet, this.cmdGot * 16);
        this.cmdGot++;
        if (this.cmdGot >= this.cmdPackets) {
            this.cmdGot = 0;
            this.processCommand(this.cmdBuf[0] >> 3, this.cmdBuf);
        }
    }

    processCommand(cmd, d) {
        const w = (i) => d[i] | (d[i + 1] << 8);
        if ((this.iconBits & 4) && cmd !== 0x0E) return; // ICON_EN: "register file transfer" off
        switch (cmd) {
            case 0x00: this.setPals(0, 1, d); break;   // PAL01
            case 0x01: this.setPals(2, 3, d); break;   // PAL23
            case 0x02: this.setPals(0, 3, d); break;   // PAL03
            case 0x03: this.setPals(1, 2, d); break;   // PAL12
            case 0x04: this.startColour(); this.attrBlk(d); break;
            case 0x05: this.startColour(); this.attrLin(d); break;
            case 0x06: this.startColour(); this.attrDiv(d); break;
            case 0x07: this.startColour(); this.attrChr(d); break;
            case 0x0A: { // PAL_SET
                this.startColour();
                for (let p = 0; p < 4; p++) {
                    const id = w(1 + p * 2) & 0x1FF;
                    for (let c = 0; c < 4; c++) {
                        const o = (id * 4 + c) * 2;
                        this.pal[p * 4 + c] = (this.sysPal[o] | (this.sysPal[o + 1] << 8)) & 0x7FFF;
                    }
                }
                this.shareColour0(this.pal[0]);
                const flags = d[9];
                if (flags & 0x80) this.applyAtf(flags & 0x3F);
                if (flags & 0x40) this.ppu.setSgbMask(0);
                break;
            }
            case 0x0B: this.requestTransfer(cmd, 0); break;      // PAL_TRN
            case 0x08: this.doSound(d); break;                    // SOUND
            case 0x09: break;                                     // SOU_TRN: APU data, not played
            case 0x0C: this.attractDisable = (d[1] & 1) !== 0; break; // ATRC_EN
            case 0x0D: this.testEn = (d[1] & 1) !== 0; break;     // TEST_EN
            case 0x0E: this.iconBits = d[1] & 7; break;           // ICON_EN
            case 0x0F: case 0x10: case 0x12: break;               // DATA_SND, DATA_TRN, JUMP: SNES only
            case 0x18:                                            // OBJ_TRN: stored, not drawn
                this.obj = { enable: (d[1] & 1) !== 0, changeColour: (d[1] & 2) !== 0,
                    palettes: [w(2) & 0x1FF, w(4) & 0x1FF, w(6) & 0x1FF, w(8) & 0x1FF] };
                break;
            case 0x11: {                                          // MLT_REQ
                // Mode 3 = 4 players, 1 = 2 players, 0 = one. The invalid mode 2 acts as three joypads whose
                // counter takes one extra step (a glitched player 3; SameSuite sgb/command_mlt_req). The
                // current joypad is ANDed with the new mode (players - 1); a switch from one player starts at 0.
                this.mlt = d[1] & 3;
                if (this.mlt === 2) this.player++;
                this.player &= this.mlt;
                this.emitPlayers();
                break;
            }
            case 0x13: this.requestTransfer(cmd, d[1]); break;   // CHR_TRN
            case 0x14: this.requestTransfer(cmd, 0); break;      // PCT_TRN
            case 0x15: this.requestTransfer(cmd, 0); break;      // ATTR_TRN
            case 0x16:                                           // ATTR_SET
                this.startColour();
                this.applyAtf(d[1] & 0x3F);
                if (d[1] & 0x40) this.ppu.setSgbMask(0);
                break;
            case 0x17:                                           // MASK_EN
                this.startColour();
                this.ppu.setSgbMask(d[1] & 3);
                break;
            case 0x19: this.palPri = (d[1] & 1) !== 0; break;    // PAL_PRI
            default:
                break; // sound / SNES data / unknown commands are accepted and ignored
        }
    }

    // SOUND: decode per Pan Docs. Volume A = 3 (bits 2-3 both set) is "mute on"; any other
    // volume turns the mute off again. The SNES sound engine itself is not emulated.
    doSound(d) {
        const attr = d[3];
        const pitchA = attr & 3, volumeA = (attr >> 2) & 3, pitchB = (attr >> 4) & 3, volumeB = (attr >> 6) & 3;
        const req = {
            effectA: d[1], effectB: d[2], attributes: attr,
            pitch: { a: pitchA, b: pitchB }, volume: { a: volumeA, b: volumeB },
            pitchA, pitchB, volumeA, volumeB,
            musicScore: d[4], mute: volumeA === 3,
        };
        for (const cb of this._soundCbs.slice()) cb(req);
        this.setMuted(req.mute);
    }

    // The first display command switches the PPU to SGB output. Until the game sets palettes,
    // all four show the host's DMG colours, so the picture does not change.
    startColour() {
        if (this.colour) return;
        this.colour = true;
        const cols = (this.ppu && this.ppu.colors) || [[255, 255, 255], [170, 170, 170], [85, 85, 85], [0, 0, 0]];
        for (let p = 0; p < 4; p++) {
            for (let c = 0; c < 4; c++) {
                const [r, g, b] = cols[c];
                this.pal[p * 4 + c] = (r >> 3) | ((g >> 3) << 5) | ((b >> 3) << 10);
            }
        }
        this.updatePal32();
        this.syncOutput();
    }

    setPals(a, b, d) {
        this.startColour();
        const w = (i) => (d[i] | (d[i + 1] << 8)) & 0x7FFF;
        for (let c = 1; c < 4; c++) {
            this.pal[a * 4 + c] = w(1 + c * 2);
            this.pal[b * 4 + c] = w(7 + c * 2);
        }
        this.shareColour0(w(1));
    }

    // Colour 0 is the backdrop, shared by all palettes (the last one written wins).
    shareColour0(c0) {
        for (let p = 0; p < 4; p++) this.pal[p * 4] = c0;
        this.updatePal32();
    }

    updatePal32() {
        for (let i = 0; i < 16; i++) this.pal32[i] = rgb555(this.pal[i]);
        this.borderDirty = true; // the backdrop shows through the border
    }

    attrChanged() { this._b64.attr = null; }

    attrBlk(d) {
        const n = Math.min(d[1], 18);
        for (let k = 0; k < n; k++) {
            const o = 2 + k * 6;
            const ctrl = d[o] & 7, p = d[o + 1];
            const x1 = d[o + 2] & 0x1F, y1 = d[o + 3] & 0x1F, x2 = d[o + 4] & 0x1F, y2 = d[o + 5] & 0x1F;
            const pin = p & 3, pout = (p >> 4) & 3;
            let pline = (p >> 2) & 3, line = (ctrl & 2) !== 0;
            // Changing only the inside or only the outside also changes the surrounding line.
            if (ctrl === 1) { pline = pin; line = true; } else if (ctrl === 4) { pline = pout; line = true; }
            for (let y = 0; y < 18; y++) {
                for (let x = 0; x < 20; x++) {
                    let v = -1;
                    if (x < x1 || x > x2 || y < y1 || y > y2) { if (ctrl & 4) v = pout; }
                    else if (x > x1 && x < x2 && y > y1 && y < y2) { if (ctrl & 1) v = pin; }
                    else if (line) v = pline;
                    if (v >= 0) this.attr[y * 20 + x] = v;
                }
            }
        }
        this.attrChanged();
    }

    attrLin(d) {
        const n = Math.min(d[1], 110);
        for (let k = 0; k < n; k++) {
            const b = d[2 + k], line = b & 0x1F, p = (b >> 5) & 3;
            if (b & 0x80) { if (line < 18) this.attr.fill(p, line * 20, line * 20 + 20); }
            else if (line < 20) { for (let y = 0; y < 18; y++) this.attr[y * 20 + line] = p; }
        }
        this.attrChanged();
    }

    attrDiv(d) {
        const b = d[1], c = d[2] & 0x1F;
        const pBR = b & 3, pTL = (b >> 2) & 3, pLine = (b >> 4) & 3, horiz = (b & 0x40) !== 0;
        for (let y = 0; y < 18; y++) {
            for (let x = 0; x < 20; x++) {
                const v = horiz ? y : x;
                this.attr[y * 20 + x] = v < c ? pTL : (v === c ? pLine : pBR);
            }
        }
        this.attrChanged();
    }

    attrChr(d) {
        let x = d[1], y = d[2];
        const n = Math.min(d[3] | (d[4] << 8), 360, (d.length - 6) * 4);
        const vertical = (d[5] & 1) !== 0;
        if (x >= 20 || y >= 18) return;
        for (let i = 0; i < n; i++) {
            this.attr[y * 20 + x] = (d[6 + (i >> 2)] >> (6 - 2 * (i & 3))) & 3;
            if (vertical) { if (++y === 18) { y = 0; if (++x === 20) x = 0; } }
            else if (++x === 20) { x = 0; if (++y === 18) y = 0; }
        }
        this.attrChanged();
    }

    applyAtf(n) {
        if (n >= 45) return;
        const base = n * 90;
        for (let y = 0; y < 18; y++) {
            for (let x = 0; x < 20; x++) {
                this.attr[y * 20 + x] = (this.atf[base + y * 5 + (x >> 2)] >> (6 - 2 * (x & 3))) & 3;
            }
        }
        this.attrChanged();
    }

    // ---- VRAM transfers --------------------------------------------------------

    requestTransfer(cmd, arg) {
        this.startColour(); // the transfer is read from the SGB's copy of the picture
        this.pendCmd = cmd;
        this.pendArg = arg;
        // The transfer reads the first picture drawn completely after the command. Sent during
        // active display that is the frame after the current one (two VBlanks away); sent during
        // VBlank (this frame was already handed over) it is the next VBlank.
        this.pendWait = this.ppu && this.ppu.ly >= 144 ? 1 : TRANSFER_WAIT;
    }

    // The 4 KiB a transfer receives: the displayed tiles 0..255 (20 per row) as 2bpp data.
    readTransfer() {
        const out = new Uint8Array(4096), s = this.shades;
        for (let t = 0; t < 256; t++) {
            const cx = t % 20, cy = (t / 20) | 0;
            for (let r = 0; r < 8; r++) {
                const base = (cy * 8 + r) * 160 + cx * 8;
                let lo = 0, hi = 0;
                for (let x = 0; x < 8; x++) {
                    const v = s[base + x];
                    lo = (lo << 1) | (v & 1);
                    hi = (hi << 1) | ((v >> 1) & 1);
                }
                out[t * 16 + r * 2] = lo;
                out[t * 16 + r * 2 + 1] = hi;
            }
        }
        return out;
    }

    finishTransfer() {
        const cmd = this.pendCmd, data = this.readTransfer();
        this.pendCmd = -1;
        switch (cmd) {
            case 0x0B: this.sysPal.set(data); this._b64.sysPal = null; break;
            case 0x13:
                this.chr.set(data, (this.pendArg & 1) * 4096);
                this._b64.chr = null;
                this.borderDirty = true;
                break;
            case 0x14:
                this.pct.set(data.subarray(0, this.pct.length));
                this._b64.pct = null;
                this.hasBorder = true;
                this.borderDirty = true;
                this.updateDisplay();
                break;
            case 0x15: this.atf.set(data.subarray(0, this.atf.length)); this._b64.atf = null; break;
        }
    }

    // ---- Output --------------------------------------------------------------------

    // Called by the PPU when a frame is complete (VBlank) while attached.
    frameDone() {
        if (this.pendCmd >= 0 && --this.pendWait <= 0) this.finishTransfer();
        const mask = this.colouring ? this.ppu.sgbMask : 0;
        if (mask !== 1) this.shown.set(this.shades); // 1 = freeze: keep the old picture
        this.composeGame(mask);
    }

    composeGame(mask) {
        if (!this.out32) this.out32 = new Uint32Array(this.ppu.frameBuffer.data.buffer);
        const out = this.out32, pal32 = this.pal32;
        if (!this.colouring) { // default border only: the plain DMG colours of the host
            const cols = this.ppu.colors, pt = this._pt;
            for (let c = 0; c < 4; c++) pt[c] = pack(cols[c][0], cols[c][1], cols[c][2]);
            const sh = this.shades;
            for (let i = 0; i < 160 * 144; i++) out[i] = pt[sh[i] & 3];
            return;
        }
        if (mask === 2) { out.fill(BLACK); return; }
        if (mask === 3) { out.fill(pal32[0]); return; }
        const src = this.shown, attr = this.attr;
        let i = 0;
        for (let y = 0; y < 144; y++) {
            const row = (y >> 3) * 20;
            for (let cx = 0; cx < 20; cx++) {
                const base = attr[row + cx] << 2;
                for (let k = 0; k < 8; k++, i++) out[i] = pal32[base + (src[i] & 3)];
            }
        }
    }

    // Draws the border picture (border + game picture at 48,40) to a 2D context.
    present(ctx) {
        if (!this.borderImage) {
            this.borderImage = typeof ImageData !== 'undefined'
                ? new ImageData(SGB_BORDER_W, SGB_BORDER_H)
                : { width: SGB_BORDER_W, height: SGB_BORDER_H, data: new Uint8ClampedArray(SGB_BORDER_W * SGB_BORDER_H * 4) };
            this.border32 = new Uint32Array(this.borderImage.data.buffer);
            this.borderLayer = new Uint32Array(SGB_BORDER_W * SGB_BORDER_H);
            this.borderDirty = true;
        }
        if (this.borderDirty) this.renderBorder();
        if (!this.out32) this.out32 = new Uint32Array(this.ppu.frameBuffer.data.buffer);
        const out = this.out32, b = this.border32, layer = this.borderLayer;
        for (let y = 0; y < 144; y++) {
            let li = (y + GAME_Y) * SGB_BORDER_W + GAME_X, gi = y * 160;
            for (let x = 0; x < 160; x++, li++, gi++) {
                const l = layer[li];
                b[li] = l !== 0 ? l : out[gi];
            }
        }
        if (ctx) ctx.putImageData(this.borderImage, 0, 0);
        return this.borderImage;
    }

    // Border layer from CHR_TRN tiles and the PCT_TRN map (colour 0 transparent), and the
    // part of the picture outside the game area (backdrop where transparent).
    renderBorder() {
        this.borderDirty = false;
        const layer = this.borderLayer, pct = this.pct, chr = this.chr;
        if (!layer) return;
        if (!this.gameBorder) { // generated default frame (window area transparent)
            if (!this._defaultLayer) this._defaultLayer = buildDefaultBorder();
            layer.set(this._defaultLayer);
            this.border32.set(this._defaultLayer);
            return;
        }
        const bp = new Uint32Array(64);
        for (let i = 0; i < 64; i++) bp[i] = rgb555(pct[0x800 + i * 2] | (pct[0x801 + i * 2] << 8));
        for (let ty = 0; ty < 28; ty++) {
            for (let tx = 0; tx < 32; tx++) {
                const e = pct[(ty * 32 + tx) * 2] | (pct[(ty * 32 + tx) * 2 + 1] << 8);
                const t = (e & 0xFF) * 32, pb = ((e >> 10) & 3) * 16, hf = (e & 0x4000) !== 0, vf = (e & 0x8000) !== 0;
                for (let r = 0; r < 8; r++) {
                    const row = vf ? 7 - r : r;
                    const p0 = chr[t + row * 2], p1 = chr[t + row * 2 + 1], p2 = chr[t + 16 + row * 2], p3 = chr[t + 17 + row * 2];
                    let li = (ty * 8 + r) * SGB_BORDER_W + tx * 8;
                    for (let c = 0; c < 8; c++, li++) {
                        const bit = hf ? c : 7 - c;
                        const idx = ((p0 >> bit) & 1) | (((p1 >> bit) & 1) << 1) | (((p2 >> bit) & 1) << 2) | (((p3 >> bit) & 1) << 3);
                        layer[li] = idx ? bp[pb + idx] : 0;
                    }
                }
            }
        }
        const b = this.border32, back = this.pal32[0];
        for (let y = 0; y < SGB_BORDER_H; y++) {
            const inY = y >= GAME_Y && y < GAME_Y + 144;
            for (let x = 0; x < SGB_BORDER_W; x++) {
                if (inY && x >= GAME_X && x < GAME_X + 160) continue;
                const i = y * SGB_BORDER_W + x;
                b[i] = layer[i] !== 0 ? layer[i] : back;
            }
        }
    }

    // ---- Save states ------------------------------------------------------------

    blob(name) {
        return this._b64[name] || (this._b64[name] = Utils.bytesToBase64(this[name]));
    }

    save() {
        const out = {
            active: this.active,
            colour: this.colour,
            pal: Array.from(this.pal),
            hasBorder: this.hasBorder,
            mlt: this.mlt,
            player: this.player,
            palPri: this.palPri,
            muted: this.muted,
            iconBits: this.iconBits,
            attractDisable: this.attractDisable,
            testEn: this.testEn,
            obj: { enable: this.obj.enable, changeColour: this.obj.changeColour, palettes: this.obj.palettes.slice() },
            pendCmd: this.pendCmd,
            pendArg: this.pendArg,
            pendWait: this.pendWait,
            packet: Array.from(this.packet),
            bitIndex: this.bitIndex,
            prevState: this.prevState,
            receiving: this.receiving,
            cmdBuf: Array.from(this.cmdBuf),
            cmdPackets: this.cmdPackets,
            cmdGot: this.cmdGot,
        };
        // big tables as (cached) base64 strings: unchanged ones are shared by rewind snapshots
        for (const k of BLOBS) out[k] = this.blob(k);
        return out;
    }

    // Missing state (older savestates): SGB defaults (inactive, no colours, no border).
    load(data) {
        this.reset();
        if (!data || typeof data !== 'object') return;
        const num = (v, lo, hi, def) => (Number.isInteger(v) && v >= lo && v <= hi ? v : def);
        this.active = !!data.active;
        this.colour = !!data.colour;
        if (Array.isArray(data.pal)) this.pal.set(data.pal.slice(0, 16).map((v) => v & 0x7FFF));
        for (const k of BLOBS) {
            if (typeof data[k] !== 'string') continue;
            try {
                const bytes = Utils.base64ToBytes(data[k]);
                this[k].set(bytes.subarray(0, this[k].length));
                if (k === 'attr') for (let i = 0; i < 360; i++) this.attr[i] &= 3;
            } catch (e) { /* damaged: keep the default */ }
        }
        this._b64 = {};
        this.hasBorder = !!data.hasBorder;
        this.mlt = [0, 1, 2, 3].includes(data.mlt) ? data.mlt : 0;
        this.player = num(data.player, 0, 3, 0) & this.mlt;
        this.palPri = !!data.palPri;
        this.iconBits = num(data.iconBits, 0, 7, 0);
        this.attractDisable = !!data.attractDisable;
        this.testEn = !!data.testEn;
        if (data.obj && typeof data.obj === 'object') {
            const p = Array.isArray(data.obj.palettes) ? data.obj.palettes : [];
            this.obj = { enable: !!data.obj.enable, changeColour: !!data.obj.changeColour,
                palettes: [0, 1, 2, 3].map((i) => num(p[i], 0, 511, 0)) };
        }
        this.setMuted(!!data.muted);
        this.pendCmd = [0x0B, 0x13, 0x14, 0x15].includes(data.pendCmd) ? data.pendCmd : -1;
        this.pendArg = num(data.pendArg, 0, 255, 0);
        this.pendWait = num(data.pendWait, 0, TRANSFER_WAIT, 0);
        if (Array.isArray(data.packet)) this.packet.set(data.packet.slice(0, 16));
        this.bitIndex = num(data.bitIndex, 0, 127, 0);
        this.prevState = num(data.prevState, 0, 3, 3);
        this.receiving = !!data.receiving;
        if (Array.isArray(data.cmdBuf)) this.cmdBuf.set(data.cmdBuf.slice(0, 112));
        this.cmdPackets = num(data.cmdPackets, 0, 7, 0);
        this.cmdGot = num(data.cmdGot, 0, 6, 0);
        if (this.cmdGot >= Math.max(1, this.cmdPackets)) this.cmdGot = 0;
        this.updatePal32();
        this.syncOutput();
        this.emitPlayers();
    }
}

// ---- Super Game Boy hardware hand-over ---------------------------------------------------------
// The SGB boot ROM (not shipped, not run) sends the cartridge header $0104-$014F to the SNES
// through the same JOYP packet protocol that games use: six 16-byte packets (command $F1, $F3 ...
// $FB, checksum byte, 14 header bytes, the bytes past $014F as zero). Pan Docs "Power Up Sequence":
// the packet routine sends a set bit one M-cycle faster than a reset bit, so the time the boot ROM
// takes - and with it the divider at the hand-over to $0100 - depends on the header ("static for a
// given header"). The model: DIV counter (T-cycles, 16 bit) = base - 4 * (number of set bits sent).
// `base` is FITTED to Mooneye boot_div-S / boot_div2-S (two headers that differ in the global
// checksum only; both fit the one-M-cycle-per-bit slope exactly, as the same value for SGB and
// SGB2). The boot ROM's wait of 4 VBlanks per packet, which groups the durations on the real
// machine, is not modelled.
// FITTED: base $DD74 is not derived. Any value from $DD74 to $DD77 passes boot_div-S / boot_div2-S
// equally, so the tests leave the counter's low 2 bits unconstrained; $DD74 is the lowest of them.
const SGB_BOOT = { base: 0xDD74 };

// The first Super Game Boy runs its CPU at the SNES master clock / 5 (NTSC: 21.477272 MHz / 5 = 4.295454 MHz), 2.41 % faster than a
// Game Boy (4.194304 MHz). The SGB2 has its own 4.194304 MHz crystal. Used by the host loop for pacing and audio rate (js/main.js);
// the emulated machine itself counts cycles only.
const SGB_CLOCK_RATIO = 21477272.727 / 5 / 4194304;

// Set bits in the packets the SGB boot ROM sends for this ROM image (command bytes, checksums, header).
function sgbBootBits(rom) {
    const ones = (v) => { let n = 0; for (; v; v >>= 1) n += v & 1; return n; };
    let total = 0;
    for (let k = 0; k < 6; k++) {
        let sum = 0;
        for (let i = 0; i < 14; i++) {
            const a = 0x104 + 14 * k + i;
            const v = a <= 0x14F && rom && a < rom.length ? rom[a] : 0;
            sum += v; total += ones(v);
        }
        total += ones(sum & 0xFF) + ones(0xF1 + 2 * k);
    }
    return total;
}

// Internal divider (T-cycle counter) when the SGB / SGB2 boot ROM hands over to the cartridge.
function sgbBootDiv(rom) {
    return (SGB_BOOT.base - 4 * sgbBootBits(rom)) & 0xFFFF;
}

return { SGB_BORDER_W, SGB_BORDER_H, SGB, SGB_BOOT, SGB_CLOCK_RATIO, sgbBootBits, sgbBootDiv };
})();

// ---- js/io.js ----
__modules["io"] = (function () {
// Joypad (FF00), serial port (FF01/FF02), timer (FF04-FF07), gamepad polling
// and CGB speed switch (FF4D).
const { Bindings, BUTTON_ACTIONS, keyToken } = __modules["settings"];
const { sgbBootDiv } = __modules["sgb"];

// TIMA is clocked by the falling edge of one bit of the internal 16-bit
// divider counter, selected by TAC bits 0-1 (00: 4096 Hz, 01: 262144 Hz,
// 10: 65536 Hz, 11: 16384 Hz at the normal-speed CPU clock).
const TAC_BIT = [9, 3, 5, 7];

// Serial transfer length in CPU T-cycles (8 bits). The bit clock is 8192 Hz
// normally and 262144 Hz with the CGB fast clock; both are expressed in CPU
// cycles, so they are the same in double-speed mode (the clock doubles too).
const SERIAL_CYCLES_NORMAL = 4096;
const SERIAL_CYCLES_FAST = 128;
const NEVER = 0x10000; // "nothing will fire" horizon for cyclesUntilNextIrq()
const ACK_WINDOW = 2;   // T-cycles after the IF clear in which a request of the same timer/serial source is merged with it (+2 on CGB)
const MCYCLE = 4;       // T-cycles per CPU M-cycle
const RELOAD_DELAY = 4; // T-cycles from a TIMA overflow to the TMA reload + interrupt (one M-cycle)
const DMG_BOOT_DIV = 0xABCC; // internal divider at PC=0100 after the DMG boot ROM (mooneye boot_div)
const CGB_NATIVE_BOOT_DIV = 0x1EA0; // same, for a CGB-flagged cartridge (the compat-mode palette setup is skipped): Gambatte initstate.cpp (cycleCounter 0x102A0 - divLastUpdate -0x1C00), div/start_inc_*_cgb04c
const CGB_BOOT_DIV = 0x2678; // same, after the CGB boot ROM (mooneye boot_div-cgbABCDE; 0x2678..0x267B all satisfy it)

const BUTTON_NAMES = ['right', 'left', 'up', 'down', 'a', 'b', 'select', 'start'];

// Keyboard / gamepad -> button bindings live in js/settings.js (Bindings) and are
// reachable as io.input.bindings; this file only applies them.
const BUTTON_SET = new Set(BUTTON_ACTIONS);
const PAD_EXTRAS = ['turbo', 'rewind', 'pause']; // padMask bits 8..10: emulator actions, not joypad buttons

// Typing in a text field must never reach the game.
function isTypingTarget(t) {
    if (!t || !t.tagName) return false;
    if (t.isContentEditable || t.tagName === 'TEXTAREA') return true;
    if (t.tagName !== 'INPUT') return false;
    return !/^(checkbox|radio|range|button|file|submit|reset|color|image)$/i.test(t.type || 'text');
}

class IO {
    constructor(cpu, mmu, sgb) {
        this.cpu = cpu;
        this.mmu = mmu;
        this.sgb = sgb; // SGB

        // Joypad: P1 select lines (bits 4-5, active low) as last written.
        this.joypadState = 0xFF;
        this.buttons = {
            right: false, left: false, up: false, down: false,
            a: false, b: false, select: false, start: false
        };

        // Timer
        this.divCounter = 0; // internal 16-bit counter; DIV (FF04) is its upper byte
        this.tima = 0;       // FF05
        this.tma = 0;        // FF06
        this.tac = 0;        // FF07 (3 bits)
        // TIMA overflow delay: T-cycles until TMA is loaded and IF bit 2 is
        // requested (0 = no overflow pending). While > 0, TIMA reads 00.
        this.reloadDelay = 0;
        // T-cycles since TMA was last reloaded into TIMA (-1: long ago). A CPU write
        // in the M-cycle of the reload (reloadedAgo === 0) sees the reload window.
        this.reloadedAgo = -1;
        // T-cycles until a CGB speed switch's DIV reset lands (0 = none; see CPU.speedSwitch)
        this.divResetIn = 0;

        // Serial port
        this.sb = 0;            // FF01
        this.sc = 0;            // FF02 bits 7, 1, 0 as written
        this.serialCycles = 0;  // T-cycles left in a running transfer (0 = none; external clock only with a link partner)
        this.serialRx = -1;     // byte the link partner delivered for the running transfer (-1: none)
        this.serialStall = 0;   // 1: internal-clock transfer past its last bit, waiting for the partner's reply
        // Interrupt requests of the timer / serial port that the CPU's interrupt acknowledge swallows (ackIrq)
        this.ackTimer = false;
        this.ackSerial = false;
        this.serialClock = false; // serial master clock (SameBoy serial_master_clock): flips on every falling edge of divider bit 7 (bit 2 with the CGB fast clock)
        this.serialBits = 0;    // bit clocks of the running internal-clock transfer already shifted into SB (0..8)
        this.onSerialByte = null; // (byte) => void, called when a transfer starts being clocked out
        this.serialIn = null;     // () => byte shifted in; null = no partner (0xFF)
        this.link = null;         // LinkPort (js/link.js) while a link cable is plugged in; null = no cable

        // Joypad sources: which sources (keys, touch, gamepad) hold each button.
        this.holders = {};
        for (const n of BUTTON_NAMES) this.holders[n] = new Set();
        this.padMask = 0; // last polled gamepad state, bit i = BUTTON_NAMES[i] (bits 8..10: turbo, rewind, pause)

        // Host-side input configuration. Not enumerable: it is not machine state.
        //   bindings  key / gamepad bindings (see settings.js)
        //   blocked   true while a dialog is open or a key is being rebound: keys are ignored
        //   onAction  (action, pressed) => void for the non-joypad actions (turbo, rewind, pause, ...)
        Object.defineProperty(this, 'input', {
            value: { bindings: new Bindings(), blocked: false, onAction: null, heldExtras: new Set() },
            enumerable: false, writable: true, configurable: true,
        });

        // CGB Speed (KEY1)
        this.prepareSpeedSwitch = false;
        this.doubleSpeed = false;

        if (typeof document !== 'undefined') this.bindEvents();
    }

    // Set a button's state on behalf of `source` (keyboard key, 'touch',
    // 'gamepad', ...). A button stays down until every source holding it has
    // released it. The joypad interrupt is requested on a released -> pressed
    // transition when the button's group is currently selected in P1.
    setButton(name, pressed, source = 'default') {
        const set = this.holders[name];
        if (!set) return;
        const was = this.buttons[name];
        if (pressed) set.add(source); else set.delete(source);
        const now = set.size > 0;
        this.buttons[name] = now;
        if (now && !was) {
            const bit = (this.joypadState & ((name === 'a' || name === 'b' || name === 'select' || name === 'start') ? 0x20 : 0x10));
            if (bit === 0) this.mmu.io[0x0F] |= 0x10;
        }
    }

    // Poll the first connected gamepad (call once per animation frame).
    pollGamepad() {
        const nav = globalThis.navigator;
        if (!nav || typeof nav.getGamepads !== 'function') return;
        const pads = nav.getGamepads();
        let pad = null;
        if (pads) {
            for (let i = 0; i < pads.length; i++) {
                const p = pads[i];
                if (p && p.connected !== false) {
                    if (p.mapping === 'standard') { pad = p; break; }
                    if (!pad) pad = p;
                }
            }
        }
        let mask = 0;
        if (pad) {
            const b = pad.buttons, ax = pad.axes;
            const bind = this.input.bindings;
            const on = (name) => bind.padPressed(name, b);
            const x = ax && ax.length > 0 ? ax[0] : 0;
            const y = ax && ax.length > 1 ? ax[1] : 0;
            if (on('right') || x > 0.5) mask |= 1;
            if (on('left') || x < -0.5) mask |= 2;
            if (on('up') || y < -0.5) mask |= 4;
            if (on('down') || y > 0.5) mask |= 8;
            if (on('a')) mask |= 16;
            if (on('b')) mask |= 32;
            if (on('select')) mask |= 64;
            if (on('start')) mask |= 128;
            for (let i = 0; i < PAD_EXTRAS.length; i++) if (on(PAD_EXTRAS[i])) mask |= 256 << i;
        }
        const diff = mask ^ this.padMask;
        if (diff === 0) return;
        this.padMask = mask;
        for (let i = 0; i < 8; i++) {
            if (diff & (1 << i)) this.setButton(BUTTON_NAMES[i], (mask & (1 << i)) !== 0, 'gamepad');
        }
        for (let i = 0; i < PAD_EXTRAS.length; i++) {
            const bit = 256 << i;
            if ((diff & bit) && this.input.onAction) this.input.onAction(PAD_EXTRAS[i], (mask & bit) !== 0, 'gamepad');
        }
    }

    // Releases every keyboard-held button and held extra action (window blur, dialog opened).
    releaseKeys() {
        const inp = this.input;
        for (const name of BUTTON_NAMES) {
            for (const src of [...this.holders[name]]) if (src.startsWith('key:')) this.setButton(name, false, src);
        }
        const held = [...inp.heldExtras];
        inp.heldExtras.clear();
        if (inp.onAction) for (const a of held) inp.onAction(a, false, 'key');
    }

    bindEvents() {
        document.addEventListener('keydown', (e) => {
            const inp = this.input;
            if (inp.blocked || isTypingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
            const token = keyToken(e);
            const action = inp.bindings.actionForKey(token);
            if (!action) return;
            e.preventDefault(); // Prevent scrolling / browser shortcuts (F5, Backspace)
            if (BUTTON_SET.has(action)) {
                this.setButton(action, true, 'key:' + token);
            } else if (!e.repeat) {
                inp.heldExtras.add(action);
                if (inp.onAction) inp.onAction(action, true, 'key');
            }
        });

        document.addEventListener('keyup', (e) => {
            const inp = this.input;
            const token = keyToken(e);
            const action = inp.bindings.actionForKey(token);
            if (!action) return;
            if (BUTTON_SET.has(action)) {
                this.setButton(action, false, 'key:' + token); // always release, even while blocked
            } else if (inp.heldExtras.delete(action) && inp.onAction) {
                inp.onAction(action, false, 'key');
            }
            if (!inp.blocked && !isTypingTarget(e.target)) e.preventDefault();
        });

        if (typeof window !== 'undefined' && window.addEventListener) {
            window.addEventListener('blur', () => this.releaseKeys());
        }

        // Touch bindings for mobile gamepad
        // Non-Directional Buttons (Click/Tap style)
        const actionBtns = {
            'btn-a': 'a', 'btn-b': 'b', 'btn-start': 'start', 'btn-select': 'select'
        };

        Object.entries(actionBtns).forEach(([id, key]) => {
            const btn = document.getElementById(id);
            if (btn) {
                const handlePress = (e) => {
                    e.preventDefault();
                    this.setButton(key, true, 'touch');
                    btn.classList.add('active');
                };
                const handleRelease = (e) => {
                    e.preventDefault();
                    this.setButton(key, false, 'touch');
                    btn.classList.remove('active');
                };
                btn.addEventListener('touchstart', handlePress, { passive: false });
                btn.addEventListener('touchend', handleRelease, { passive: false });
                btn.addEventListener('touchcancel', handleRelease, { passive: false });
                btn.addEventListener('mousedown', handlePress);
                btn.addEventListener('mouseup', handleRelease);
                btn.addEventListener('mouseleave', handleRelease);
            }
        });

        // Directional Buttons (Touch & Drag / Multi-touch style)
        const dpadIds = { 'btn-up': 'up', 'btn-down': 'down', 'btn-left': 'left', 'btn-right': 'right' };
        const dpadContainer = document.querySelector('.dpad');

        if (dpadContainer) {
            const handleDpad = (e) => {
                e.preventDefault();
                const next = { up: false, down: false, left: false, right: false };

                // Check all active touches against each button
                const touches = e.touches;
                for (const id of Object.keys(dpadIds)) {
                    const el = document.getElementById(id);
                    if (!el) continue;
                    const rect = el.getBoundingClientRect();
                    // Expand rect slightly for better "diagonal" feel between buttons
                    const buffer = 10;
                    let hit = false;
                    for (let i = 0; i < touches.length; i++) {
                        const x = touches[i].clientX;
                        const y = touches[i].clientY;
                        if (x >= rect.left - buffer && x <= rect.right + buffer &&
                            y >= rect.top - buffer && y <= rect.bottom + buffer) {
                            hit = true;
                            break;
                        }
                    }
                    if (hit) next[dpadIds[id]] = true;
                    el.classList.toggle('active', hit);
                }

                for (const key of Object.keys(next)) this.setButton(key, next[key], 'touch');
            };

            dpadContainer.addEventListener('touchstart', handleDpad, { passive: false });
            dpadContainer.addEventListener('touchmove', handleDpad, { passive: false });
            dpadContainer.addEventListener('touchend', handleDpad, { passive: false });
            dpadContainer.addEventListener('touchcancel', handleDpad, { passive: false });
        }
    }

    // KEY0 (FF4C) as written by a boot ROM, latched when it unmaps itself by writing FF50: the
    // cartridge-compatibility choice. Bit 2 = DMG compatibility mode; otherwise a value with
    // bit 7 set (the header's CGB flag) = CGB mode. Only meaningful on CGB hardware. Called by
    // MMU.writeIO on the first non-zero FF50 write while the boot ROM is mapped:
    //     if (val !== 0) { this.bootRomActive = false; if (this.ioHandler) this.ioHandler.bootLocked(this.io[0x4C]); }
    // (cpu.reset() already picks the mode from the header, so this only matters for a boot ROM
    // that decides differently.)
    bootLocked(key0) {
        if (!this.mmu.cgbHardware) return;
        if (key0 & 0x04) this.mmu.cgbMode = false;
        else if (key0 & 0x80) this.mmu.cgbMode = true;
    }

    reset() {
        this.ackTimer = this.ackSerial = false;
        // FF46 (OAM DMA source) reads back the last value written; neither boot ROM writes it, so it
        // holds its power-on value: FF on DMG, 00 on CGB (mooneye/wilbertpol boot_hwio-G and -C
        // tables, gbmicrotest poweron_dma_000).
        this.mmu.io[0x46] = this.cgbHardware ? 0x00 : 0xFF;
        if (this.mmu.bootRomActive) {
            // Power-on: system counter, timer and IF clear, P1 reads CF, serial idle
            this.joypadState = 0xCF;
            this.divCounter = 0;
            this.serialClock = false;
            if (this.mmu.apu) this.mmu.apu.fsTimer = 0;
            this.tima = 0; this.tma = 0; this.tac = 0;
            this.reloadDelay = 0; this.reloadedAgo = -1; this.divResetIn = 0;
            this.sb = 0; this.sc = 0;
            this.serialCycles = 0; this.serialRx = -1; this.serialStall = 0; this.serialBits = 0;
            this.mmu.io[0x0F] = 0;
            if (this.link !== null) this.link.resync();
            this.prepareSpeedSwitch = false;
            this.doubleSpeed = false;
            if (this.sgb) this.sgb.reset();
            return;
        }
        // Post-boot state: P1 reads CF (both groups selected); the internal divider
        // is at ABCC when the DMG boot ROM hands over at 0100.
        this.joypadState = this.cgbHardware || this.mmu.sgbModel ? 0xFF : 0xCF; // CGB / SGB boot ROM leaves no group selected
        this.divCounter = this.cgbHardware ? (this.mmu.cgbMode ? CGB_NATIVE_BOOT_DIV : CGB_BOOT_DIV) + this.agbBootExtra() : this.mmu.sgbModel ? sgbBootDiv(this.mmu.rom) : DMG_BOOT_DIV;
        this.serialClock = (this.divCounter & 0x100) !== 0; // flipped at each bit-7 fall since power-on, nothing else touched it
        if (this.mmu.apu) this.mmu.apu.fsTimer = this.divCounter & 0x1FFF; // frame sequencer follows DIV
        this.tima = 0;
        this.tma = 0;
        this.tac = 0;
        this.reloadDelay = 0;
        this.reloadedAgo = -1;
        this.divResetIn = 0;
        this.sb = 0;
        this.sc = 0;
        this.serialCycles = 0;
        this.serialRx = -1;
        this.serialStall = 0;
        this.serialBits = 0;
        if (this.link !== null) this.link.resync();
        this.prepareSpeedSwitch = false;
        this.doubleSpeed = false;
        if (this.sgb) this.sgb.reset();
    }

    // The AGB boot ROM ends with one extra instruction (INC B, Pan Docs "Power Up Sequence"), one
    // M-cycle that the divider counts before 0100: mooneye misc/boot_div-A reads DIV one NOP earlier
    // than boot_div-cgbABCDE for the same values; Gambatte initstate: cycleCounter 0x102A0 + agb * 4.
    agbBootExtra() {
        return this.cpu && this.cpu.gbaMode ? MCYCLE : 0;
    }

    // Kept for compatibility: unconditionally requests the joypad interrupt.
    updateJoypadInt() {
        this.mmu.io[0x0F] |= 0x10;
    }

    readJoypad() {
        // SGB / colour: MLT_REQ multiplayer (joypad ID with both lines high, players 2-4 idle)
        if (this.sgb && this.sgb.mlt) { const v = this.sgb.readJoypad(this.joypadState); if (v >= 0) return v; }
        const selectAction = (this.joypadState & 0x20) === 0;
        const selectDirection = (this.joypadState & 0x10) === 0;
        const btn = this.buttons;

        let out = 0x0F;

        if (selectAction) {
            if (btn.a) out &= ~0x01;
            if (btn.b) out &= ~0x02;
            if (btn.select) out &= ~0x04;
            if (btn.start) out &= ~0x08;
        }

        if (selectDirection) {
            if (btn.right) out &= ~0x01;
            if (btn.left) out &= ~0x02;
            if (btn.up) out &= ~0x04;
            if (btn.down) out &= ~0x08;
        }

        // Bits 6-7 are unused and read as 1.
        return 0xC0 | (this.joypadState & 0x30) | out;
    }

    writeJoypad(val) {
        const old = this.joypadState;
        this.joypadState = (val & 0x30) | 0xCF;
        // Newly selecting a group (select line goes low) in which a button is
        // already held pulls an input line low: joypad interrupt.
        const newly = old & ~this.joypadState; // select lines that went 1 -> 0
        if (newly !== 0) {
            const b = this.buttons;
            if (((newly & 0x20) && (b.a || b.b || b.select || b.start)) ||
                ((newly & 0x10) && (b.right || b.left || b.up || b.down))) {
                this.mmu.io[0x0F] |= 0x10;
            }
        }

        // Pass to SGB
        if (this.sgb) this.sgb.handleJoypadWrite(val);
    }

    // ---- Timer ----

    // Selected divider bit is currently 1 and the timer is enabled.
    timerSignal() {
        return (this.tac & 0x04) !== 0 && ((this.divCounter >> TAC_BIT[this.tac & 3]) & 1) !== 0;
    }

    // TIMA overflow (GBCTR "Timer", cycles A and B; mooneye tima_reload /
    // tima_write_reloading / tma_write_reloading), in T-cycles of the counter clock:
    //  - at the falling edge at counter time E that overflows it, TIMA becomes 00;
    //  - cycle A: a CPU access at T in [E, E + RELOAD_DELAY) sees TIMA 00 (further edges
    //    are ignored); a TIMA write there cancels the reload and the interrupt
    //    (reloadDelay = T-cycles left until the reload, > 0);
    //  - at E + RELOAD_DELAY TMA is loaded and IF bit 2 is requested;
    //  - cycle B: an access at T in [E + RELOAD_DELAY, E + RELOAD_DELAY + MCYCLE)
    //    (reloadedAgo in [0, MCYCLE)): a TIMA write is ignored (TMA wins) and a TMA
    //    write is copied into TIMA as well (inReloadCycle()).
    // "Access at T" = the T-cycle of the CPU's read sample / write strobe (cpu.js
    // T_READ / T_WRITE), with the counter clocked through T first.
    inReloadCycle() {
        return this.reloadedAgo >= 0 && this.reloadedAgo < MCYCLE;
    }

    incrementTima() {
        if (this.reloadDelay > 0) return;
        if (this.tima === 0xFF) {
            this.tima = 0;
            this.reloadDelay = RELOAD_DELAY;
        } else {
            this.tima++;
        }
    }

    // Writing DIV (or executing STOP) clears the whole internal counter. If
    // the selected bit was 1 this is a falling edge and TIMA ticks.
    // The serial bit clock (internal clock) is another counter bit: a running transfer
    // is re-timed onto the restarted counter (a set bit falling to 0 is one bit clock).
    // `ahead` (CGB speed switch, see speedSwitchDivReset): T-cycles by which the timer's falling-edge
    // detector runs ahead of the reset.
    resetDiv(ahead = 0) {
        this.ackTimer = false;
        if (this.timerSignal()) this.incrementTima();
        else if (ahead !== 0 && (this.tac & 0x04) !== 0) {
            // the selected bit rises within `ahead` T-cycles: an edge 1 -> 0 all the same
            const half = 1 << TAC_BIT[this.tac & 3];
            if ((this.divCounter & ((half << 1) - 1)) >= half - ahead) this.incrementTima();
        }
        this.syncSb();
        if ((this.divCounter & this.serialMask()) !== 0) this.serialMasterEdge(); // bit 7 (2) falls
        this.divCounter = 0;
        if (this.serialCycles > 0 && this.serialStall === 0 && (this.sc & 0x81) === 0x81 && this.link === null) this.serialCycles = this.serialEnd(8 - this.serialBits);
        // The APU frame sequencer is clocked by a falling edge of a DIV bit
        const cpu = this.cpu;
        if (cpu && cpu.apu) { cpu.flushApu(); cpu.apu.divReset(); }
    }

    // The CPU clock changes speed (CPU.speedSwitch). The APU's frame-sequencer counter counts
    // system cycles and stands for the divider bits above the speed bit (APU.fsTimer ===
    // (divCounter >> doubleSpeed) & 0x1FFF), so it is re-derived from the divider at the change.
    setDoubleSpeed(on) {
        const cpu = this.cpu;
        if (cpu && cpu.apu) cpu.flushApu();
        this.doubleSpeed = on;
        const apu = cpu && cpu.apu;
        if (apu && typeof apu.fsTimer === 'number') apu.fsTimer = (this.divCounter >> (on ? 1 : 0)) & 0x1FFF;
    }

    // The DIV reset of a CGB speed switch (CPU.speedSwitch). Its immediate TIMA increment is decided
    // one M-cycle ahead for the faster timer clocks: a selected bit that is 0 but rises within the
    // next M-cycle still counts as a falling edge. Gambatte Tima::speedChange (lastUpdate_ -= 4 for
    // TAC clocks 1-3, CGB C) and AGE spsw-tima (hardware-verified on CGB B, C and E): on CGB B/C for
    // the 262144, 65536 and 16384 Hz clocks; on CGB E only for 262144 Hz (the OFS of spsw-tima-cgbE).
    // CGB D is assumed to behave like E. 4096 Hz: never (AGE: its edge is "1 m-cycle late").
    speedSwitchDivReset() {
        const clk = this.tac & 3;
        const ppu = this.cpu && this.cpu.ppu;
        const revC = !!ppu && ppu.cgbRevision === 'C';
        this.resetDiv(clk === 1 || (clk !== 0 && revC) ? MCYCLE : 0);
    }

    // CPU write phase of a timer register: T-cycles relative to the CPU's T_WRITE at which the
    // write reaches the timer (0 = at T_WRITE, the end of the M-cycle). SameBoy's cycle_write
    // conflict maps (sm83_cpu.c: dmg / sgb / cgb / cgb_double_conflict_map) have no entry for
    // DIV, TIMA, TMA or TAC, i.e. GB_CONFLICT_READ_OLD: the write lands after all pending
    // cycles. The write races of these registers are modelled by the timer itself (TIMA
    // reload cycles A/B, DIV/TAC falling edges), so every timer register returns 0.
    writePhase(addr) {
        return 0;
    }

    writeTac(val) {
        const before = this.timerSignal();
        this.tac = val & 0x07;
        // Disabling the timer or switching to a bit that is 0 while the old
        // signal was 1 produces a falling edge (DMG behaviour).
        if (before && !this.timerSignal()) this.incrementTima();
    }

    // Advance the divider and serial clock by `cycles` CPU T-cycles. Exact for
    // any `cycles`: one call of n equals n/4 calls of 4.
    updateTimers(cycles) {
        if (this.divResetIn !== 0) {
            const d = this.divResetIn;
            this.divResetIn = 0;
            if (cycles < d) { this.updateTimers(cycles); this.divResetIn = d - cycles; return; }
            this.updateTimers(d);
            this.speedSwitchDivReset();
            if (cycles > d) this.updateTimers(cycles - d);
            return;
        }
        if (this.reloadedAgo >= 0) this.reloadedAgo = this.reloadedAgo + cycles > 8 ? -1 : this.reloadedAgo + cycles;
        const old = this.divCounter;
        this.divCounter = (old + cycles) & 0xFFFF;
        const sh = (this.sc & 0x02) !== 0 && this.mmu.cgbMode ? 3 : 8; // falling edges of divider bit 2 / 7 pass multiples of 8 / 256
        if ((((old + cycles) >> sh) - (old >> sh)) & 1) this.serialClock = !this.serialClock;
        if (this.serialCycles > 0) this.advanceSerial(cycles);
        if (this.link !== null) this.link.advance(cycles); // link partner's request waiting for SC=$80
        if (this.reloadDelay > 0 || (this.tac & 0x04) !== 0) this.timerAdvance(old, cycles);
    }

    // Timer part of updateTimers. `old` is the divider value before the call.
    timerAdvance(old, cycles) {
        let pos = 0; // cycle offset up to which edges are ignored (reload delay)
        if (this.reloadDelay > 0) {
            if (cycles < this.reloadDelay) { this.reloadDelay -= cycles; return; }
            pos = this.reloadDelay;
            this.reloadDelay = 0;
            this.tima = this.tma;
            this.reloadedAgo = cycles - pos;
            if (this.ackTimer) this.ackTimer = false; else this.mmu.io[0x0F] |= 0x04;
        }
        if ((this.tac & 0x04) === 0) return;

        // Falling edges of the selected bit occur whenever the counter reaches
        // a multiple of `period` (which divides 65536, so wrap is harmless).
        const period = 2 << TAC_BIT[this.tac & 3];
        let e = period - (old & (period - 1)); // offset of the first edge, 1..period
        if (e <= pos) e += period * (((pos - e) / period | 0) + 1);
        if (e > cycles) return;
        const ticks = ((cycles - e) / period | 0) + 1;
        if (this.tima + ticks <= 0xFF) { this.tima += ticks; return; }

        while (e <= cycles) {
            if (this.tima === 0xFF) {
                this.tima = 0;
                const reloadAt = e + RELOAD_DELAY;
                if (reloadAt > cycles) { this.reloadDelay = reloadAt - cycles; return; }
                this.tima = this.tma;
                this.reloadedAgo = cycles - reloadAt;
                if (this.ackTimer) this.ackTimer = false; else this.mmu.io[0x0F] |= 0x04;
                e += period; // the next edge is >= 16 cycles later, i.e. after the reload
            } else {
                this.tima++;
                e += period;
            }
        }
    }

    // ---- Serial ----

    get cgb() { return !!this.mmu.cgbMode; }           // cartridge runs in CGB mode (fast serial clock, ...)
    get cgbHardware() { return !!this.mmu.cgbHardware; } // CGB console, even when running a DMG cart

    writeSC(val) {
        const cgb = this.cgb;
        const old = this.sc;
        // SameBoy (GB_IO_SC write): the bit counter restarts, and a master clock that is high
        // is forced through its edge (it shifts a running transfer once more) before SC changes.
        this.syncSb();
        this.serialBits = 0;
        if (this.serialClock) this.serialMasterEdge();
        this.sc = val & (cgb ? 0x83 : 0x81);
        if ((this.sc & 0x81) === 0x81) {
            // Internal clock: the byte in SB starts being shifted out. The serial clock is
            // derived from the divider (bit 8, or bit 3 for the CGB fast clock): the transfer
            // ends on its 8th falling edge, so it is up to one bit period shorter than 8 bits.
            const fast = cgb && (this.sc & 0x02) !== 0;
            this.serialCycles = this.serialEnd(8 - this.serialBits);
            this.serialRx = -1;
            this.serialStall = 0;
            if (this.onSerialByte) this.onSerialByte(this.sb);
            if (this.link !== null) this.link.masterStart(this.sb, fast);
        } else {
            // Start bit clear aborts; external clock waits for a partner (forever without a
            // link cable). An exchange the link partner is already clocking in keeps running.
            if (!((this.sc & 0x80) !== 0 && (old & 0x81) === 0x80 && this.serialRx >= 0 && this.serialCycles > 0)) {
                this.serialCycles = 0;
                this.serialRx = -1;
                this.serialStall = 0;
                this.serialBits = 0;
            }
            if (this.link !== null) this.link.scChanged();
        }
    }

    // Divider bit that clocks the serial port: bit 7 (bit 2 with the CGB fast clock). The master clock
    // flips on each of its falling edges and a bit is shifted when it goes low, i.e. every 512 (16)
    // cycles. (SameBoy GB_serial_master_edge / GB_set_internal_div_counter; Gambatte serial end =
    // counter-aligned-to-256 + 0x1000, memory.cpp case 0x02.)
    serialMask() { return this.cgb && (this.sc & 0x02) !== 0 ? 0x04 : 0x80; }

    // T-cycles from now until the `n`-th bit shift of an internal-clock transfer.
    serialEnd(n) {
        const half = (this.serialMask() << 1) >> 0; // distance between falling edges: 256 or 8
        const toEdge = half - (this.divCounter & (half - 1));
        return toEdge + (this.serialClock ? 0 : half) + (n - 1) * 2 * half;
    }

    // The master clock edge: a bit is shifted when the clock goes low during a running transfer
    // (the 8th raises the interrupt).
    serialMasterEdge() {
        this.serialClock = !this.serialClock;
        if (this.serialClock || (this.sc & 0x81) !== 0x81 || this.link !== null) return;
        this.sb = ((this.sb << 1) | 1) & 0xFF;
        if (++this.serialBits === 8) {
            this.serialBits = 0;
            this.serialCycles = 0;
            this.sc &= 0x7F;
            this.mmu.io[0x0F] |= 0x08;
        }
    }

    // SB shifts left once per serial bit clock (SameBoy advance_serial; Gambatte serial/start_wait_read_sb:
    // a read between the 7th and 8th clock sees 7F). Without a link partner the bits shifted in are 1.
    // Computed lazily from the clocks still to come, since the 8th falls at serialCycles.
    syncSb() {
        if (this.serialCycles <= 0 || this.serialStall !== 0 || (this.sc & 0x81) !== 0x81 || this.link !== null) return;
        const period = this.serialMask() << 2; // 512 or 16
        const done = 8 - Math.ceil(this.serialCycles / period);
        while (this.serialBits < done) { this.sb = ((this.sb << 1) | 1) & 0xFF; this.serialBits++; }
    }

    advanceSerial(cycles) {
        this.serialCycles -= cycles;
        if (this.serialCycles > 0) return;
        // Link cable: the last bit is due but the partner's byte has not arrived yet: the
        // bit clock stalls (up to the link timeout) instead of completing with garbage.
        if (this.serialStall === 0 && this.serialRx < 0 && (this.sc & 0x01) !== 0
            && this.link !== null && this.link.awaitingReply()) {
            this.serialStall = 1;
            this.serialCycles += this.link.timeoutCycles;
            if (this.serialCycles > 0) return;
        }
        const timedOut = this.serialStall !== 0 && this.serialRx < 0;
        const rx = this.serialRx;
        this.serialCycles = 0;
        this.serialRx = -1;
        this.serialStall = 0;
        this.serialBits = 0;
        this.sb = rx >= 0 ? rx : (this.serialIn ? (this.serialIn() & 0xFF) : 0xFF);
        this.sc &= 0x7F;
        if (this.ackSerial) this.ackSerial = false; else this.mmu.io[0x0F] |= 0x08;
        if (this.link !== null) this.link.transferDone(timedOut);
    }

    // Number of T-cycles N >= 1 such that updateTimers(k) for any k < N (in one
    // or several calls) requests no timer/serial interrupt; the interrupt may
    // be requested exactly at k = N. Returns 0x10000 when nothing can fire.
    // Register writes by the CPU can change the answer; call it again after
    // any instruction executed in between.
    cyclesUntilNextIrq() {
        let n = NEVER;
        if (this.serialCycles > 0 && this.serialCycles < n) n = this.serialCycles;
        if (this.reloadDelay > 0) {
            if (this.reloadDelay < n) n = this.reloadDelay;
        } else if ((this.tac & 0x04) !== 0) {
            const period = 2 << TAC_BIT[this.tac & 3];
            const first = period - (this.divCounter & (period - 1));
            // The (256 - TIMA)-th edge overflows; the interrupt follows 4 cycles later.
            const t = first + (255 - this.tima) * period + RELOAD_DELAY;
            if (t < n) n = t;
        }
        return n;
    }

    // The CPU is acknowledging interrupt `bit` (clearing it in IF as the dispatch's last act; call it
    // just before the clear). A request of the same source that is raised within the next ACK_WINDOW
    // T-cycles (one M-cycle more on CGB) is merged with the acknowledged one: Gambatte Memory::ackIrq
    // runs the serial and timer events slightly ahead of the clear (cc + 3 + cgb / cc + 2 + cgb in its
    // clock). The window here is measured from the CPU's clear point and bracketed by Gambatte
    // tima/tc00_irq_late_retrigger_{1,2,3,ds_1,ds_2} and serial/start_wait_trigger_int8_read_if_*
    // (it does not shrink in double speed).
    ackIrq(bit) {
        this.ackTimer = this.ackSerial = false;
        const w = ACK_WINDOW + (this.cgbHardware ? 2 : 0);
        if (bit === 0x04) {
            this.ackTimer = this.timerIrqIn() <= w;
        } else if (bit === 0x08) {
            this.ackSerial = this.serialCycles > 0 && this.serialCycles <= w && this.serialStall === 0 && (this.sc & 0x81) === 0x81;
        }
    }

    // T-cycles until the timer next requests its interrupt (NEVER when none is in sight).
    timerIrqIn() {
        if (this.reloadDelay > 0) return this.reloadDelay;
        if ((this.tac & 0x04) === 0 || this.tima !== 0xFF) return NEVER;
        const period = 2 << TAC_BIT[this.tac & 3];
        return period - (this.divCounter & (period - 1)) + RELOAD_DELAY;
    }

    readByte(addr) {
        switch (addr) {
            case 0xFF00: return this.readJoypad();
            case 0xFF04: return this.divCounter >> 8;
            case 0xFF05: return this.tima;
            case 0xFF06: return this.tma;
            case 0xFF07: return this.tac | 0xF8;
            case 0xFF4D: // KEY1
                return (this.doubleSpeed ? 0x80 : 0x00) | (this.prepareSpeedSwitch ? 0x01 : 0x00) | 0x7E;
            case 0xFF01: this.syncSb(); return this.sb;
            case 0xFF02: return this.sc | (this.cgb ? 0x7C : 0x7E);
        }
        return 0xFF;
    }

    writeByte(addr, val) {
        switch (addr) {
            case 0xFF00: this.writeJoypad(val); return;
            case 0xFF04: this.resetDiv(); return;
            case 0xFF01: this.syncSb(); this.sb = val & 0xFF; return;
            case 0xFF02: this.writeSC(val); return;
            case 0xFF05:
                this.ackTimer = false;
                if (this.inReloadCycle()) return; // cycle B: TMA wins
                this.tima = val & 0xFF;
                this.reloadDelay = 0; // cycle A: cancels the pending reload and its interrupt
                return;
            case 0xFF06:
                this.tma = val & 0xFF;
                if (this.inReloadCycle()) this.tima = this.tma; // cycle B: the new TMA goes through
                return;
            case 0xFF07: this.ackTimer = false; this.writeTac(val); return;
            case 0xFF4D: // KEY1
                this.prepareSpeedSwitch = (val & 0x01) !== 0;
                return;
        }
    }

    save() {
        return {
            joypadState: this.joypadState,
            tima: this.tima,
            tma: this.tma,
            tac: this.tac,
            divCounter: this.divCounter,
            prepareSpeedSwitch: this.prepareSpeedSwitch,
            doubleSpeed: this.doubleSpeed,
            reloadDelay: this.reloadDelay,
            // only a reload within the last 8 T-cycles is observable (a long updateTimers() call can leave a larger value)
            reloadedAgo: this.reloadedAgo >= 0 && this.reloadedAgo <= 8 ? this.reloadedAgo : -1,
            divResetIn: this.divResetIn,
            sb: this.sb,
            sc: this.sc,
            serialCycles: this.serialCycles,
            serialRx: this.serialRx,
            serialStall: this.serialStall,
            serialBits: this.serialBits,
            ackTimer: this.ackTimer,
            ackSerial: this.ackSerial,
            serialClock: this.serialClock
        };
    }

    load(data) {
        if (!data) return;
        this.joypadState = (data.joypadState ?? 0xFF) & 0xFF;
        this.tima = (data.tima ?? 0) & 0xFF;
        this.tma = (data.tma ?? 0) & 0xFF;
        this.tac = (data.tac ?? 0) & 0x07;
        // Old savestates stored an unbounded counter; only the low 16 bits matter.
        this.divCounter = (data.divCounter ?? 0) & 0xFFFF;
        this.prepareSpeedSwitch = !!data.prepareSpeedSwitch;
        this.doubleSpeed = !!data.doubleSpeed;
        this.reloadDelay = (data.reloadDelay ?? 0) & 7;
        // Absent in older states: "long ago"
        this.reloadedAgo = typeof data.reloadedAgo === 'number' && data.reloadedAgo >= 0 && data.reloadedAgo <= 8 ? data.reloadedAgo : -1;
        this.divResetIn = Math.min(2 * MCYCLE, Math.max(0, data.divResetIn | 0)); // absent in older states: none
        this.sb = (data.sb ?? 0) & 0xFF;
        this.sc = (data.sc ?? 0) & 0x83;
        this.serialCycles = Math.max(0, data.serialCycles ?? 0);
        // Link cable state (absent in older states: nothing in flight)
        this.serialRx = Number.isInteger(data.serialRx) && data.serialRx >= 0 && data.serialRx <= 0xFF ? data.serialRx : -1;
        this.serialStall = data.serialStall ? 1 : 0;
        this.serialBits = Math.min(8, Math.max(0, data.serialBits | 0));
        this.ackTimer = !!data.ackTimer;
        this.ackSerial = !!data.ackSerial;
        this.serialClock = typeof data.serialClock === 'boolean' ? data.serialClock : (this.divCounter & 0x100) !== 0;
        if (this.link !== null) this.link.resync(); // re-requests a reply still awaited, or gives up
        else if (this.serialStall !== 0 && this.serialRx < 0 && this.serialCycles > 1) this.serialCycles = 1; // no partner: 0xFF now
    }
}

return { IO };
})();

// ---- js/link.js ----
__modules["link"] = (function () {
// Two-player link cable: a transport-independent link endpoint (LinkPort) for the serial
// port in js/io.js, plus the transports (same-browser BroadcastChannel, WebRTC DataChannel).
//
// ---- Protocol ---------------------------------------------------------------------------
//
// The two emulators are not cycle-locked and messages take time to arrive, so a transfer is
// a request/response exchange instead of a bit-by-bit simulation of the wire:
//
//   master (SC = $81, internal clock)            slave (SC = $80, external clock)
//   writes SC: sends   x {s: seq, b: SB, f, d}  ->  waits (in its own emulated time) up to
//   the bit clock runs as usual (4096 or 128          HOLD cycles for its game to arm SC = $80,
//   CPU cycles); if the reply is not there yet        then replies r {s, b: its SB} and starts
//   when the 8th bit is due, the bit clock stalls     clocking the master's byte in: after one
//   (the CPU keeps running) for up to                 transfer time (converted to its own clock
//   TIMEOUT cycles                              <-    speed) SB = master's byte, SC bit 7 = 0,
//   r arrives: SB = slave's byte, SC bit 7 = 0,       IF bit 3 (serial interrupt).
//   IF bit 3 (at the nominal end if the reply was
//   early, else at once)
//
//  - A slave that is not armed when the HOLD expires answers with its SB anyway (the master
//    clocks in whatever the port shifts out) and its own state is unchanged.
//  - Both masters: a side whose own internal-clock transfer is running answers 0xFF to the
//    peer's request; both transfers then complete with 0xFF, like with no cable.
//  - Timeout: when no reply arrives within TIMEOUT stalled cycles, the master completes with
//    0xFF (no cable); a late reply is recognised by its sequence number and ignored.
//  - No link attached, or attached without a partner (not connected yet, disconnected):
//    exactly today's no-cable behaviour (internal clock shifts in 0xFF on time, external
//    clock never completes).
//  - Disconnect: a master waiting for a reply completes at once with 0xFF; a held request is
//    dropped; a slave exchange already being clocked in completes normally.
//  - Requests are applied at safe points only: between emulation slices (message handlers
//    run between animation frames) or when the slave's game writes SC.
//  - A held request older than MAX_AGE_MS of wall time (this side was paused) is dropped, so
//    a resumed emulator never acts on a request whose master has long timed out.
//  - Savestates: SB/SC/serialCycles plus io.serialRx (byte being clocked in) and
//    io.serialStall are saved. After a load (or reset) the endpoint forgets held/pending
//    requests and re-sends the request of a master transfer still waiting for its byte, so a
//    restored state never waits for a reply nobody will send (and the timeout still bounds it).
//
// Messages are small plain objects {p: 'gbl', v: 1, from: id, t, ...}:
//   h   hello (a: 1 = answer to a hello, to: id). Pairs this endpoint with the first peer
//       that says hello; others (a third tab in the same room) are ignored.
//   x   transfer request {s, b, f: CGB fast clock, d: master in double speed}
//   r   reply {s, b, m: 1 when the answering side is itself a master}
//   bye the peer leaves (page closed, disconnect)
//
// ---- Transports ---------------------------------------------------------------------------
//
// Any object with: send(msg), close(), state ('connecting' | 'open' | 'closed'), and the
// callbacks onmessage(msg) and onstatechange(state) that LinkPort sets.
//   BroadcastTransport   two tabs / windows of the same browser (no network at all)
//   RtcTransport         WebRTC DataChannel (ordered, reliable) between two devices, with
//                        manual signalling: createRtcHost() -> offer code, createRtcGuest(offer)
//                        -> answer code, host.acceptAnswer(answer). No server is contacted,
//                        except the STUN server the user explicitly opts into.

const LINK_VERSION = 1;
const LINK_TIMEOUT_CYCLES = 1 << 22; // ~1 s: master's bit clock stall before it gives up (0xFF)
const LINK_HOLD_CYCLES = 1 << 18;    // ~62 ms: slave waits this long for its game to arm SC=$80
const LINK_MAX_AGE_MS = 250;         // wall time after which a held request is stale
const LINK_FAST_SLICE = 1024;         // ~0.24 ms: slice length (CPU cycles) while a transfer is hot, see sliceCycles()
const LINK_HOT_CYCLES = 1 << 19;        // ~125 ms of emulated time after the last serial activity
const DEFAULT_STUN_URL = 'stun:stun.l.google.com:19302';

const AUX_MAX_JSON = 512;

const validAuxType = (t) => typeof t === 'string' && /^[a-z0-9_.-]{1,32}$/.test(t);

const ICE_URL = /^(stun|stuns|turn|turns):[A-Za-z0-9._~%\[\]:-]{1,200}(\?transport=(udp|tcp))?$/i;

// Validates and normalises a list of RTCIceServer entries supplied by the user. TURN(S) entries need
// a username and a credential. Unknown fields are dropped.
function validateIceServers(list) {
    if (list === undefined || list === null) return [];
    if (!Array.isArray(list)) throw new Error('ICE servers must be a list');
    if (list.length > 8) throw new Error('At most 8 ICE servers are supported');
    return list.map((e, i) => {
        if (!e || typeof e !== 'object') throw new Error('ICE server #' + (i + 1) + ' is not an object');
        const urls = Array.isArray(e.urls) ? e.urls : [e.urls];
        if (urls.length === 0 || urls.length > 4) throw new Error('ICE server #' + (i + 1) + ' needs 1-4 URLs');
        let needsAuth = false;
        for (const u of urls) {
            if (typeof u !== 'string' || !ICE_URL.test(u.trim())) throw new Error('ICE server #' + (i + 1) + ': "' + String(u).slice(0, 60) + '" is not a stun:/stuns:/turn:/turns: URL');
            if (/^turns?:/i.test(u.trim())) needsAuth = true;
        }
        const out = { urls: Array.isArray(e.urls) ? urls.map((u) => u.trim()) : urls[0].trim() };
        const okStr = (v) => typeof v === 'string' && v.length > 0 && v.length <= 512;
        if (e.username !== undefined && !okStr(e.username)) throw new Error('ICE server #' + (i + 1) + ': invalid username');
        if (e.credential !== undefined && !okStr(e.credential)) throw new Error('ICE server #' + (i + 1) + ': invalid credential');
        if (needsAuth && (e.username === undefined || e.credential === undefined)) throw new Error('ICE server #' + (i + 1) + ': TURN needs a username and a credential');
        if (e.username !== undefined) out.username = e.username;
        if (e.credential !== undefined) out.credential = e.credential;
        return out;
    });
}

const SERIAL_NORMAL = 4096; // CPU cycles per byte, see io.js
const SERIAL_FAST = 128;

function randomId() {
    const c = globalThis.crypto;
    if (c && typeof c.getRandomValues === 'function') {
        const a = new Uint32Array(2);
        c.getRandomValues(a);
        return a[0].toString(36) + a[1].toString(36);
    }
    return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

const defaultNow = () => (globalThis.performance && typeof performance.now === 'function' ? performance.now() : Date.now());
const byteOf = (v) => (Number.isInteger(v) ? v & 0xFF : 0xFF);

class LinkPort {
    constructor({ now = defaultNow, id = randomId(), iceServers = [] } = {}) {
        this.io = null;
        this.transport = null;
        this.id = id;
        this.peer = null;       // id of the paired peer (null: none)
        this.seq = 0;           // last request number sent
        this.pending = 0;       // request this master waits a reply for (0: none)
        this.held = null;       // request received while this slave was not armed yet
        this.now = now;
        this.timeoutCycles = LINK_TIMEOUT_CYCLES;
        this.holdCycles = LINK_HOLD_CYCLES;
        this.maxAgeMs = LINK_MAX_AGE_MS;
        this.hot = 0;           // emulated cycles left in which messages should be polled promptly
        this.auxHandlers = new Map();
        this.iceServers = validateIceServers(iceServers);
        this.onstatus = null;   // (state) => void, for the UI
        this.stats = { sent: 0, received: 0, timeouts: 0 };
    }

    // 'off' (no transport) | 'connecting' | 'waiting' (open, no partner) | 'connected' | 'closed'
    get state() {
        const t = this.transport;
        if (!t) return 'off';
        if (t.state === 'closed') return 'closed';
        if (t.state !== 'open') return 'connecting';
        return this.peer !== null ? 'connected' : 'waiting';
    }

    get connected() {
        return this.peer !== null && this.transport !== null && this.transport.state === 'open';
    }

    attachIO(io) {
        this.io = io;
        io.link = this;
    }

    detachIO() {
        if (this.io && this.io.link === this) this.io.link = null;
        this.io = null;
    }

    connect(transport) {
        if (this.transport) this.disconnect();
        this.transport = transport;
        transport.onmessage = (msg) => this.receive(msg);
        transport.onstatechange = (state) => this.transportState(transport, state);
        if (transport.state === 'open') this.post({ t: 'h' });
        this.emit();
    }

    disconnect() {
        const t = this.transport;
        if (!t) return;
        if (t.state === 'open') this.post({ t: 'bye' });
        this.transport = null;
        t.onmessage = null;
        t.onstatechange = null;
        try { t.close(); } catch (e) { /* already gone */ }
        this.peerLost();
        this.emit();
    }

    transportState(t, state) {
        if (t !== this.transport) return;
        if (state === 'open') this.post({ t: 'h' });
        else if (state === 'closed') this.peerLost();
        this.emit();
    }

    emit() {
        if (this.onstatus) {
            try { this.onstatus(this.state); } catch (e) { console.error(e); }
        }
    }

    post(msg) {
        const t = this.transport;
        if (!t || t.state !== 'open') return;
        msg.p = 'gbl';
        msg.v = LINK_VERSION;
        msg.from = this.id;
        try {
            t.send(msg);
            this.stats.sent++;
        } catch (e) {
            console.warn('Link: send failed', e);
        }
    }

    // ---- incoming messages (untrusted: validated) ----

    receive(msg) {
        if (!msg || typeof msg !== 'object' || msg.p !== 'gbl' || msg.v !== LINK_VERSION) return;
        if (typeof msg.from !== 'string' || msg.from === this.id || msg.from.length > 64) return;
        if (msg.to !== undefined && msg.to !== this.id) return;
        this.stats.received++;
        if (msg.t === 'h') {
            if (this.peer === null) {
                this.peer = msg.from;
                this.held = null;
                this.pending = 0;
                if (!msg.a) this.post({ t: 'h', a: 1, to: msg.from });
                this.emit();
            } else if (this.peer === msg.from && !msg.a) {
                this.post({ t: 'h', a: 1, to: msg.from });
            }
            return;
        }
        if (msg.from !== this.peer) return;
        const s = msg.s;
        switch (msg.t) {
            case 'x': if (Number.isInteger(s)) this.onRequest(s, byteOf(msg.b), !!msg.f, !!msg.d); break;
            case 'r': if (Number.isInteger(s)) this.onReply(s, byteOf(msg.b)); break;
            case 'aux': this.onAuxMessage(msg.k, msg.d); break;
            case 'bye':
                this.peerLost();
                this.post({ t: 'h' }); // look for a new partner (the other tab may be reloading)
                this.emit();
                break;
        }
    }

    // ---- side channel (e.g. infrared state between the two front ends) ----
    // Small JSON-able payloads (up to AUX_MAX_JSON characters) tagged with a type string; delivered
    // to the paired peer only, in order, outside the byte-exchange protocol and never saved.

    sendAux(type, payload = null) {
        if (!validAuxType(type)) throw new TypeError('Aux type must be 1-32 characters of a-z 0-9 _ . -');
        const json = JSON.stringify(payload === undefined ? null : payload);
        if (json === undefined || json.length > AUX_MAX_JSON) throw new RangeError('Aux payload is not JSON or is larger than ' + AUX_MAX_JSON + ' characters');
        if (!this.connected) return false;
        this.post({ t: 'aux', k: type, d: payload === undefined ? null : payload });
        return true;
    }

    // cb(payload) for aux messages of this type; returns a function that removes it.
    onAux(type, cb) {
        if (!validAuxType(type)) throw new TypeError('Aux type must be 1-32 characters of a-z 0-9 _ . -');
        if (typeof cb !== 'function') throw new TypeError('onAux needs a function');
        let set = this.auxHandlers.get(type);
        if (!set) this.auxHandlers.set(type, set = new Set());
        set.add(cb);
        return () => { set.delete(cb); };
    }

    onAuxMessage(type, payload) {
        if (!validAuxType(type)) return;
        const set = this.auxHandlers.get(type);
        if (!set || set.size === 0) return;
        let json;
        try { json = JSON.stringify(payload === undefined ? null : payload); } catch (e) { return; }
        if (json === undefined || json.length > AUX_MAX_JSON) return;
        for (const cb of [...set]) {
            try { cb(payload === undefined ? null : payload); } catch (e) { console.error(e); }
        }
    }

    // ---- ICE servers for the WebRTC path (API only; nothing is contacted unless configured) ----

    // list: [{ urls: 'stun:host:3478' | [...], username?, credential? }, ...]; throws on invalid input
    // and then keeps the previous list. [] clears it.
    setIceServers(list) {
        this.iceServers = validateIceServers(list);
        return this.getIceServers();
    }

    getIceServers() {
        return this.iceServers.map((e) => ({ ...e, urls: Array.isArray(e.urls) ? [...e.urls] : e.urls }));
    }

    // Options for createRtcHost / createRtcGuest: { ...extra, iceServers }.
    rtcOptions(extra = {}) {
        return { ...extra, iceServers: this.getIceServers() };
    }

    peerLost() {
        this.peer = null;
        this.held = null;
        this.pending = 0;
        const io = this.io;
        // a master stalled for a reply that will never come: no cable -> 0xFF now
        if (io && io.serialStall && io.serialRx < 0 && io.serialCycles > 1) io.serialCycles = 1;
    }

    // ---- master side (called by io.js) ----

    masterBusy() {
        const io = this.io;
        return (io.sc & 0x81) === 0x81 && io.serialCycles > 0;
    }

    // The game started an internal-clock transfer of `sb`.
    masterStart(sb, fast) {
        this.hot = LINK_HOT_CYCLES;
        if (this.held) { this.post({ t: 'r', s: this.held.s, b: 0xFF, m: 1 }); this.held = null; }
        if (!this.connected) { this.pending = 0; return; }
        this.seq = (this.seq % 0x3FFFFFFF) + 1;
        this.pending = this.seq;
        this.post({ t: 'x', s: this.seq, b: sb & 0xFF, f: fast ? 1 : 0, d: this.io.doubleSpeed ? 1 : 0 });
    }

    // io.js: may the finished bit clock stall for the partner's reply?
    awaitingReply() {
        return this.pending !== 0 && this.connected;
    }

    // Front end: how many CPU cycles it may emulate before it should return to the event loop so
    // that incoming link messages are delivered (JS only receives them between tasks). Infinity
    // when the cable is idle (use the normal frame length); LINK_FAST_SLICE while a transfer is
    // hot, so a byte exchange costs about one network round trip instead of one or two display
    // frames. Both sides should use it; a side that does not still works, just slower.
    sliceCycles() {
        if (!this.connected) return Infinity;
        return this.hot > 0 || this.pending !== 0 || this.held !== null ? LINK_FAST_SLICE : Infinity;
    }

    // io.js: the running transfer completed (timedOut: the master gave up waiting).
    transferDone(timedOut) {
        this.pending = 0;
        if (timedOut) this.stats.timeouts++;
    }

    onReply(s, b) {
        this.hot = LINK_HOT_CYCLES;
        if (s !== this.pending) return; // late reply to a transfer that timed out / was restarted
        this.pending = 0;
        const io = this.io;
        if (!io || !this.masterBusy() || io.serialRx >= 0) return;
        io.serialRx = b;
        if (io.serialStall && io.serialCycles > 1) io.serialCycles = 1; // complete on the next M-cycle
    }

    // ---- slave side ----

    onRequest(s, b, fast, ds) {
        const io = this.io;
        this.hot = LINK_HOT_CYCLES;
        if (!io || this.masterBusy()) { this.post({ t: 'r', s, b: 0xFF, m: 1 }); return; } // both masters
        // one byte time of the master's clock, in this side's CPU cycles
        let cycles = fast ? SERIAL_FAST : SERIAL_NORMAL;
        if (ds) cycles >>= 1;
        if (io.doubleSpeed) cycles <<= 1;
        this.held = { s, b, cycles, left: this.holdCycles, at: this.now() }; // a newer request replaces an older one
        this.serve();
    }

    // Start the held exchange if the game has armed the port (SC = $80, nothing running).
    serve() {
        const h = this.held, io = this.io;
        if (!h || !io) return;
        if (this.now() - h.at > this.maxAgeMs) { this.held = null; return; }
        if ((io.sc & 0x81) !== 0x80 || io.serialCycles > 0) return;
        this.held = null;
        this.post({ t: 'r', s: h.s, b: io.sb });
        io.serialRx = h.b;
        io.serialStall = 0;
        io.serialCycles = h.cycles;
    }

    // io.js: SC was written with the internal clock off (armed as slave, or aborted).
    scChanged() {
        this.hot = LINK_HOT_CYCLES;
        if (this.pending !== 0 && !this.masterBusy()) this.pending = 0;
        this.serve();
    }

    // io.js: `cycles` CPU cycles passed (the hold window runs in emulated time).
    advance(cycles) {
        if (this.hot > 0) this.hot -= cycles;
        const h = this.held;
        if (h === null) return;
        h.left -= cycles;
        if (h.left > 0) return;
        this.held = null;
        // port not armed: the master still clocks in whatever is in SB
        if (this.now() - h.at <= this.maxAgeMs && this.io) this.post({ t: 'r', s: h.s, b: this.io.sb });
    }

    // io.js after load()/reset(): forget the in-flight exchange of the old timeline.
    resync() {
        this.held = null;
        this.pending = 0;
        const io = this.io;
        if (!io || !this.masterBusy() || io.serialRx >= 0) return;
        if (this.connected) {
            this.seq = (this.seq % 0x3FFFFFFF) + 1;
            this.pending = this.seq;
            this.post({ t: 'x', s: this.seq, b: io.sb, f: (io.sc & 0x02) && io.cgb ? 1 : 0, d: io.doubleSpeed ? 1 : 0 });
        } else if (io.serialStall && io.serialCycles > 1) {
            io.serialCycles = 1;
        }
    }
}

// ---- Same-browser transport --------------------------------------------------------------

class BroadcastTransport {
    constructor(room, { BroadcastChannel: BC = globalThis.BroadcastChannel } = {}) {
        if (typeof BC !== 'function') throw new Error('BroadcastChannel is not available in this browser');
        this.room = String(room || 'gbc').slice(0, 40);
        this.channel = new BC('gbc-link:' + this.room);
        this.state = 'open';
        this.onmessage = null;
        this.onstatechange = null;
        this.channel.onmessage = (e) => {
            if (this.state === 'open' && this.onmessage) this.onmessage(e.data);
        };
    }

    send(msg) {
        if (this.state === 'open') this.channel.postMessage(msg);
    }

    close() {
        if (this.state === 'closed') return;
        this.state = 'closed';
        try { this.channel.close(); } catch (e) { /* ignore */ }
        if (this.onstatechange) this.onstatechange('closed');
    }
}

// ---- WebRTC transport --------------------------------------------------------------------

const MAX_MESSAGE = 1024;

class RtcTransport {
    constructor(pc) {
        this.pc = pc;
        this.channel = null;
        this.state = 'connecting';
        this.onmessage = null;
        this.onstatechange = null;
        pc.onconnectionstatechange = () => {
            if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this.close();
        };
    }

    setState(s) {
        if (this.state === s || this.state === 'closed') return;
        this.state = s;
        if (this.onstatechange) this.onstatechange(s);
    }

    bindChannel(dc) {
        this.channel = dc;
        dc.onopen = () => this.setState('open');
        dc.onclose = () => this.close();
        dc.onerror = () => {};
        dc.onmessage = (e) => {
            if (this.state !== 'open' || typeof e.data !== 'string' || e.data.length > MAX_MESSAGE) return;
            let msg;
            try { msg = JSON.parse(e.data); } catch (err) { return; }
            if (this.onmessage) this.onmessage(msg);
        };
        if (dc.readyState === 'open') this.setState('open');
    }

    send(msg) {
        if (this.state === 'open' && this.channel) this.channel.send(JSON.stringify(msg));
    }

    close() {
        if (this.state === 'closed') return;
        this.state = 'closed';
        try { if (this.channel) this.channel.close(); } catch (e) { /* ignore */ }
        try { this.pc.close(); } catch (e) { /* ignore */ }
        if (this.onstatechange) this.onstatechange('closed');
    }
}

// ICE configuration: no servers at all unless the user opted into a STUN server or supplied their own list.
function rtcConfig(stunUrl, iceServers = []) {
    const servers = validateIceServers(iceServers);
    const url = typeof stunUrl === 'string' ? stunUrl.trim() : '';
    if (!url) return { iceServers: servers };
    if (!/^stuns?:[^\s/?#]+$/i.test(url)) throw new Error('The STUN address must look like stun:host:port');
    return { iceServers: [...servers, { urls: url }] };
}

// ---- Offer / answer codes ----
// "GBL1" + kind (O = offer, A = answer) + encoding (z = deflate-raw, p = plain) + base64url
// of the session description's SDP, taken after ICE gathering finished (so it carries all
// candidates and no further signalling is needed).

const CODE_PREFIX = 'GBL1';

function toBase64Url(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text) {
    const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64 + '==='.slice((b64.length + 3) % 4));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

async function pipeBytes(bytes, stream) {
    const out = new Blob([bytes]).stream().pipeThrough(stream);
    return new Uint8Array(await new Response(out).arrayBuffer());
}

const packSignal = async (desc, { compress = true } = {}) => {
    if (!desc || (desc.type !== 'offer' && desc.type !== 'answer') || typeof desc.sdp !== 'string') {
        throw new Error('Not a session description');
    }
    const raw = new TextEncoder().encode(desc.sdp);
    let enc = 'p', body = raw;
    if (compress && typeof CompressionStream === 'function') {
        try { body = await pipeBytes(raw, new CompressionStream('deflate-raw')); enc = 'z'; } catch (e) { body = raw; enc = 'p'; }
    }
    return CODE_PREFIX + (desc.type === 'offer' ? 'O' : 'A') + enc + toBase64Url(body);
}

const unpackSignal = async (code, expectType) => {
    const text = String(code || '').replace(/\s+/g, '');
    if (!text.startsWith(CODE_PREFIX) || text.length < CODE_PREFIX.length + 3 || text.length > 20000) {
        throw new Error('This is not a link code');
    }
    const kind = text[CODE_PREFIX.length], enc = text[CODE_PREFIX.length + 1];
    const type = kind === 'O' ? 'offer' : kind === 'A' ? 'answer' : null;
    if (!type) throw new Error('This is not a link code');
    if (expectType && type !== expectType) throw new Error(expectType === 'offer' ? 'This is an answer code, not an offer code' : 'This is an offer code, not an answer code');
    let bytes;
    try { bytes = fromBase64Url(text.slice(CODE_PREFIX.length + 2)); } catch (e) { throw new Error('The link code is damaged'); }
    if (enc === 'z') {
        if (typeof DecompressionStream !== 'function') throw new Error('This browser cannot read compressed link codes');
        try { bytes = await pipeBytes(bytes, new DecompressionStream('deflate-raw')); } catch (e) { throw new Error('The link code is damaged'); }
    } else if (enc !== 'p') {
        throw new Error('This is not a link code');
    }
    const sdp = new TextDecoder().decode(bytes);
    if (!sdp.startsWith('v=0')) throw new Error('The link code is damaged');
    return { type, sdp };
}

function waitIceGathering(pc, timeoutMs) {
    if (pc.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise((resolve) => {
        let done = false;
        const finish = () => { if (!done) { done = true; clearTimeout(timer); resolve(); } };
        const timer = setTimeout(finish, timeoutMs); // use the candidates gathered so far
        pc.onicecandidate = (e) => { if (!e || !e.candidate) finish(); };
        pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') finish(); };
    });
}

function rtcClass(opts) {
    const RTC = opts.RTCPeerConnection || globalThis.RTCPeerConnection;
    if (typeof RTC !== 'function') throw new Error('WebRTC is not available in this browser');
    return RTC;
}

// Host: returns { transport, offer, acceptAnswer(code) }.
const createRtcHost = async (opts = {}) => {
    const RTC = rtcClass(opts);
    const pc = new RTC(rtcConfig(opts.stunUrl, opts.iceServers));
    const transport = new RtcTransport(pc);
    try {
        transport.bindChannel(pc.createDataChannel('gbc-link', { ordered: true }));
        await pc.setLocalDescription(await pc.createOffer());
        await waitIceGathering(pc, opts.gatherTimeoutMs ?? 8000);
        const offer = await packSignal(pc.localDescription, opts);
        const acceptAnswer = async (code) => {
            const desc = await unpackSignal(code, 'answer');
            await pc.setRemoteDescription(desc);
        };
        return { transport, offer, acceptAnswer };
    } catch (e) {
        transport.close();
        throw e;
    }
}

// Guest: returns { transport, answer } for the host's offer code.
const createRtcGuest = async (offerCode, opts = {}) => {
    const RTC = rtcClass(opts);
    const desc = await unpackSignal(offerCode, 'offer');
    const pc = new RTC(rtcConfig(opts.stunUrl, opts.iceServers));
    const transport = new RtcTransport(pc);
    try {
        pc.ondatachannel = (e) => transport.bindChannel(e.channel);
        await pc.setRemoteDescription(desc);
        await pc.setLocalDescription(await pc.createAnswer());
        await waitIceGathering(pc, opts.gatherTimeoutMs ?? 8000);
        const answer = await packSignal(pc.localDescription, opts);
        return { transport, answer };
    } catch (e) {
        transport.close();
        throw e;
    }
}

return { LINK_VERSION, LINK_TIMEOUT_CYCLES, LINK_HOLD_CYCLES, LINK_MAX_AGE_MS, LINK_FAST_SLICE, LINK_HOT_CYCLES, DEFAULT_STUN_URL, AUX_MAX_JSON, validateIceServers, LinkPort, BroadcastTransport, RtcTransport, rtcConfig, packSignal, unpackSignal, createRtcHost, createRtcGuest };
})();

// ---- js/printer.js ----
__modules["printer"] = (function () {
// Game Boy Printer: a serial peer that answers every byte the emulated Game Boy shifts out
// (the printer is the external-clock slave; the Game Boy is the master and drives the clock).
//
// Protocol (Pan Docs "Game Boy Printer"): packets of
//   88 33 | cmd | compression flag | length lo, hi | data[length] | checksum lo, hi | 00 | 00
// where the printer answers 00 to everything, then 81 ("alive") to the first trailing byte and
// its status to the second. Commands: 01 INIT, 02 PRINT, 04 DATA, 08 BREAK, 0F STATUS.
// The checksum is the 16-bit sum of command, flag, length and data bytes. Compressed data
// (flag 1) is RLE: control byte with bit 7 clear = copy the next (n+1) bytes, bit 7 set = repeat
// the next byte (n+2) times (n = low 7 bits).
//
// The status byte reports the state *before* the command of the packet it acknowledges takes
// effect (INIT/DATA answer 00, STATUS after data answers 08, PRINT still answers 08, then 06
// while printing and 04 when done), except for a checksum error, which is reported at once.
//
// Use:
//   const printer = new GBPrinter();
//   printer.onPage((page) => ...);   // page = { width: 160, height, pixels: Uint8Array (0 white .. 3 black),
//                                    //          strip, final, copies, exposure, palette }
//   printer.attachIO(io);            // io.link = printer (a LinkPort set earlier is restored by detachIO)
//   const rgba = pageToRGBA(page);   // Uint8ClampedArray, width*height*4, for ImageData
//
// A print with a zero "margin after" does not feed the paper out: the next print continues the
// same strip (as on real hardware). onPage is called after every print with the whole strip so
// far (same `strip` number, growing `height`, `final: false`) and, once a print has a non-zero
// margin after, with `final: true`; the next print starts a new strip. printer.flush() hands out
// a pending (non-final) strip as final (e.g. when the user asks to tear the paper off).
// Nothing here touches the DOM, the network or savestates.

const PRINTER_WIDTH = 160;
const PRINTER_BUFFER_SIZE = 0x2000;       // 8 KiB image RAM = 160 x 200 pixels
const PRINTER_PACKET_TIMEOUT_CYCLES = 419430; // ~100 ms without a byte inside a packet: the receiver resyncs
const PRINT_CYCLES_PER_LINE = 41943;      // ~10 ms per pixel line of burn time (144 lines: ~1.5 s)
const PRINT_FEED_CYCLES_PER_LINE = 8389;  // ~2 ms per blank line

const STATUS = {
    CHECKSUM: 0x01, PRINTING: 0x02, FULL: 0x04, UNPROCESSED: 0x08,
    PACKET_ERROR: 0x10, PAPER_JAM: 0x20, OTHER_ERROR: 0x40, LOW_BATTERY: 0x80,
};

const CMD_INIT = 0x01, CMD_PRINT = 0x02, CMD_DATA = 0x04, CMD_BREAK = 0x08, CMD_STATUS = 0x0F;

// states of the packet receiver
const S_SYNC1 = 0, S_SYNC2 = 1, S_CMD = 2, S_COMP = 3, S_LEN_LO = 4, S_LEN_HI = 5, S_DATA = 6,
      S_SUM_LO = 7, S_SUM_HI = 8, S_ALIVE = 9, S_STATUS = 10;

const DEFAULT_PRINTER_PALETTE = [[255, 255, 255], [170, 170, 170], [85, 85, 85], [0, 0, 0]];

// RLE decoder; returns { bytes: Uint8Array, ok } (ok = false when the data ends mid-run).
function decompressRle(src) {
    const out = [];
    let i = 0, ok = true;
    while (i < src.length) {
        const c = src[i++];
        if (c & 0x80) {
            if (i >= src.length) { ok = false; break; }
            const v = src[i++];
            for (let n = (c & 0x7F) + 2; n > 0; n--) out.push(v);
        } else {
            const n = (c & 0x7F) + 1;
            if (i + n > src.length) { ok = false; for (; i < src.length; i++) out.push(src[i]); break; }
            for (let k = 0; k < n; k++) out.push(src[i++]);
        }
    }
    return { bytes: Uint8Array.from(out), ok };
}

// 2bpp tile data (20 tiles per row, tiles in tilemap order) -> shades through the palette byte.
function decodeTiles(buf, len, palette) {
    const tileRows = Math.ceil(len / 320);
    const height = tileRows * 8;
    const pixels = new Uint8Array(PRINTER_WIDTH * height);
    for (let t = 0; t * 16 < len; t++) {
        const tx = t % 20, ty = (t / 20) | 0;
        for (let y = 0; y < 8; y++) {
            const o = t * 16 + y * 2;
            const lo = o < len ? buf[o] : 0, hi = o + 1 < len ? buf[o + 1] : 0;
            const row = (ty * 8 + y) * PRINTER_WIDTH + tx * 8;
            for (let x = 0; x < 8; x++) {
                const c = ((lo >> (7 - x)) & 1) | (((hi >> (7 - x)) & 1) << 1);
                pixels[row + x] = (palette >> (c * 2)) & 3;
            }
        }
    }
    return { height, pixels };
}

// Page -> RGBA bytes. `palette`: 4 colours as [r, g, b] (shade 0 = paper .. 3 = darkest).
function pageToRGBA(page, palette = DEFAULT_PRINTER_PALETTE) {
    const { width, height, pixels } = page;
    const out = new Uint8ClampedArray(width * height * 4);
    for (let i = 0, n = width * height; i < n; i++) {
        const c = palette[pixels[i] & 3];
        out[i * 4] = c[0]; out[i * 4 + 1] = c[1]; out[i * 4 + 2] = c[2]; out[i * 4 + 3] = 255;
    }
    return out;
}

class GBPrinter {
    constructor({ cyclesPerLine = PRINT_CYCLES_PER_LINE } = {}) {
        this.cyclesPerLine = cyclesPerLine;
        this.callbacks = [];
        this.io = null;
        this.prevLink = null;
        this.timeoutCycles = 0;      // (LinkPort interface: the printer never makes a master wait)
        this.stripCount = 0;
        this.pages = 0;              // prints done so far
        this.resetAll();
    }

    resetAll() {
        this.state = S_SYNC1;
        this.buf = new Uint8Array(PRINTER_BUFFER_SIZE);
        this.len = 0;                // bytes in the image buffer
        this.terminated = false;     // an empty DATA packet was received (print allowed)
        this.err = 0;                // sticky error bits (checksum, packet, ...)
        this.full = false;
        this.printing = false;
        this.printDone = false;
        this.busyLeft = 0;
        this.idle = 0;               // cycles since the last byte inside a packet
        this.ack = 0;
        this.strip = null;           // { id, width, pixels: [], height } continuing strip
        this.packet = null;
    }

    // ---- DOM-free public API ----

    onPage(cb) {
        if (typeof cb !== 'function') throw new TypeError('onPage needs a function');
        this.callbacks.push(cb);
        return () => { const i = this.callbacks.indexOf(cb); if (i >= 0) this.callbacks.splice(i, 1); };
    }

    get status() {
        return this.err
            | (this.printing ? STATUS.PRINTING : 0)
            | (this.full || this.printing || this.printDone ? STATUS.FULL : 0)
            | (this.len > 0 && !this.printing ? STATUS.UNPROCESSED : 0);
    }

    // Hand out a strip that is waiting for more prints (no feed after the last print).
    flush() {
        const s = this.strip;
        if (!s) return null;
        this.strip = null;
        const page = this.makePage(s, true);
        this.emit(page);
        return page;
    }

    attachIO(io) {
        if (this.io) this.detachIO();
        this.io = io;
        this.prevLink = io.link || null;
        io.link = this;
    }

    detachIO() {
        const io = this.io;
        if (io && io.link === this) io.link = this.prevLink;
        this.io = null;
        this.prevLink = null;
    }

    // ---- the byte exchange: returns the byte the printer shifts back for `b` ----

    exchange(b) {
        b &= 0xFF;
        this.idle = 0;
        const p = this.packet;
        switch (this.state) {
            case S_SYNC1:
                if (b === 0x88) this.state = S_SYNC2;
                return 0x00;
            case S_SYNC2:
                if (b === 0x33) {
                    this.state = S_CMD;
                    this.packet = { cmd: 0, comp: 0, len: 0, data: [], sum: 0, got: 0 };
                } else if (b !== 0x88) this.state = S_SYNC1;
                return 0x00;
            case S_CMD: p.cmd = b; p.sum += b; this.state = S_COMP; return 0x00;
            case S_COMP: p.comp = b; p.sum += b; this.state = S_LEN_LO; return 0x00;
            case S_LEN_LO: p.len = b; p.sum += b; this.state = S_LEN_HI; return 0x00;
            case S_LEN_HI:
                p.len |= b << 8; p.sum += b;
                this.state = p.len > 0 ? S_DATA : S_SUM_LO;
                return 0x00;
            case S_DATA:
                p.data.push(b); p.sum += b;
                if (p.data.length >= p.len) this.state = S_SUM_LO;
                return 0x00;
            case S_SUM_LO: p.got = b; this.state = S_SUM_HI; return 0x00;
            case S_SUM_HI:
                p.got |= b << 8;
                this.finishPacket(p);
                this.state = S_ALIVE;
                return 0x00;
            case S_ALIVE: this.state = S_STATUS; return 0x81;
            default: // S_STATUS
                this.state = S_SYNC1;
                this.packet = null;
                return this.ack;
        }
    }

    finishPacket(p) {
        if ((p.sum & 0xFFFF) !== p.got) {
            this.ack = this.status | STATUS.CHECKSUM; // reported once; the command is dropped
            this.err &= ~STATUS.PACKET_ERROR;
            return;
        }
        this.ack = this.status;     // reported before the command takes effect
        this.err &= ~STATUS.PACKET_ERROR;
        switch (p.cmd) {
            case CMD_INIT:
                this.len = 0; this.terminated = false; this.full = false; this.printDone = false;
                this.err = 0;
                break;
            case CMD_DATA: this.cmdData(p); break;
            case CMD_PRINT: this.cmdPrint(p); break;
            case CMD_BREAK: // stops feeding / cancels a print in progress
                if (this.printing) { this.printing = false; this.busyLeft = 0; this.printDone = true; }
                break;
            case CMD_STATUS: break;
            default: this.err |= STATUS.PACKET_ERROR; break;
        }
    }

    cmdData(p) {
        this.printDone = false;
        if (p.len === 0) { this.terminated = true; return; }
        let bytes = p.data;
        if (p.comp & 1) {
            const r = decompressRle(bytes);
            bytes = r.bytes;
            if (!r.ok) this.err |= STATUS.PACKET_ERROR;
        }
        this.terminated = false;
        for (let i = 0; i < bytes.length; i++) {
            if (this.len >= PRINTER_BUFFER_SIZE) { this.full = true; break; }
            this.buf[this.len++] = bytes[i];
        }
        if (this.len >= PRINTER_BUFFER_SIZE) this.full = true;
    }

    cmdPrint(p) {
        if (p.len !== 4) { this.err |= STATUS.PACKET_ERROR; return; }
        const sheets = p.data[0], margins = p.data[1], palette = p.data[2], exposure = p.data[3] & 0x7F;
        const before = margins >> 4, after = margins & 0x0F;
        if (this.printing) return;
        if (this.len === 0) {   // line feed only
            if (before + after > 0) this.feed(before + after, after);
            return;
        }
        if (!this.terminated || sheets === 0) { if (sheets === 0 && before + after > 0) this.feed(before + after, after); return; }
        const dec = decodeTiles(this.buf, this.len, palette);
        const lines = dec.height;
        // join the continuing strip, or start a new one
        let s = this.strip;
        if (!s) { s = this.strip = { id: ++this.stripCount, rows: [], height: 0 }; }
        if (before) { s.rows.push(new Uint8Array(PRINTER_WIDTH * before)); s.height += before; }
        s.rows.push(dec.pixels); s.height += lines;
        if (after) { s.rows.push(new Uint8Array(PRINTER_WIDTH * after)); s.height += after; }
        s.copies = sheets; s.exposure = exposure; s.palette = palette;
        const final = after > 0;
        const page = this.makePage(s, final);
        if (final) this.strip = null;
        this.pages++;
        this.len = 0; this.terminated = false; this.full = false; this.printDone = false;
        this.printing = true;
        this.busyLeft = Math.max(1, (lines + before + after) * this.cyclesPerLine) * sheets;
        this.emit(page);
    }

    feed(lines, after) {
        this.printing = true;
        this.busyLeft = Math.max(1, lines * PRINT_FEED_CYCLES_PER_LINE);
        const s = this.strip;
        if (s) {                // paper feed on a continuing strip
            s.rows.push(new Uint8Array(PRINTER_WIDTH * lines)); s.height += lines;
            if (after > 0) this.flush();
        }
    }

    makePage(s, final) {
        const pixels = new Uint8Array(PRINTER_WIDTH * s.height);
        let o = 0;
        for (const r of s.rows) { pixels.set(r, o); o += r.length; }
        return {
            width: PRINTER_WIDTH, height: s.height, pixels, strip: s.id, final,
            copies: s.copies || 1, exposure: s.exposure ?? 0x40, palette: s.palette ?? 0xE4,
        };
    }

    emit(page) {
        for (const cb of this.callbacks.slice()) {
            try { cb(page); } catch (e) { console.error(e); }
        }
    }

    // ---- LinkPort interface used by io.js (serial port master side) ----

    masterBusy() {
        const io = this.io;
        return !!io && (io.sc & 0x81) === 0x81 && io.serialCycles > 0;
    }

    masterStart(sb) {
        const io = this.io;
        if (!io) return;
        io.serialRx = this.exchange(sb);  // io completes the transfer on time with this byte
    }

    awaitingReply() { return false; }
    transferDone() {}
    scChanged() {}
    onSerialBytes() {}

    advance(cycles) {
        if (this.busyLeft > 0) {
            this.busyLeft -= cycles;
            if (this.busyLeft <= 0) { this.busyLeft = 0; this.printing = false; this.printDone = true; }
        }
        if (this.state !== S_SYNC1 && this.state !== S_ALIVE && this.state !== S_STATUS) {
            this.idle += cycles;
            if (this.idle > PRINTER_PACKET_TIMEOUT_CYCLES) { this.state = S_SYNC1; this.packet = null; this.idle = 0; }
        }
    }

    resync() {
        const io = this.io;
        if (io && this.masterBusy() && io.serialRx < 0) io.serialRx = 0x00;
    }
}

return { PRINTER_WIDTH, PRINTER_BUFFER_SIZE, PRINTER_PACKET_TIMEOUT_CYCLES, PRINT_CYCLES_PER_LINE, PRINT_FEED_CYCLES_PER_LINE, STATUS, DEFAULT_PRINTER_PALETTE, decompressRle, decodeTiles, pageToRGBA, GBPrinter };
})();

// ---- js/debugger.js ----
__modules["debugger"] = (function () {
// DEBUGGER: SM83 disassembler, breakpoints / watchpoints, execution control, trace log and the
// debugger panel (CPU / Memory / Video / Breakpoints / Trace).
//
// The first half (disassembler, side-effect-free memory access, condition compiler, Debugger
// class, pixel renderers) has no DOM dependency and is unit tested in tests/debugger.test.mjs.
// DebuggerUI at the end builds the panel with document.createElement inside #dbg-root.
// This module imports nothing, so it can sit anywhere before js/main.js in a bundle.

const hex = (v, d = 2) => (v >>> 0).toString(16).toUpperCase().padStart(d, '0');

// ---------------------------------------------------------------------------
// Disassembler
// ---------------------------------------------------------------------------

const R8 = ['B', 'C', 'D', 'E', 'H', 'L', '(HL)', 'A'];
const ALU = ['ADD A,', 'ADC A,', 'SUB ', 'SBC A,', 'AND ', 'XOR ', 'OR ', 'CP '];
const ROT = ['RLC', 'RRC', 'RL', 'RR', 'SLA', 'SRA', 'SWAP', 'SRL'];

// Operand tokens: d8 / d16 immediates, a16 absolute address, a8 = FF00+n, r8 relative jump,
// e8 signed offset (ADD SP / LD HL,SP+e8). '--' = illegal opcode.
const TOP = [
    'NOP', 'LD BC,d16', 'LD (BC),A', 'INC BC', 'INC B', 'DEC B', 'LD B,d8', 'RLCA', 'LD (a16),SP', 'ADD HL,BC', 'LD A,(BC)', 'DEC BC', 'INC C', 'DEC C', 'LD C,d8', 'RRCA',
    'STOP', 'LD DE,d16', 'LD (DE),A', 'INC DE', 'INC D', 'DEC D', 'LD D,d8', 'RLA', 'JR r8', 'ADD HL,DE', 'LD A,(DE)', 'DEC DE', 'INC E', 'DEC E', 'LD E,d8', 'RRA',
    'JR NZ,r8', 'LD HL,d16', 'LD (HL+),A', 'INC HL', 'INC H', 'DEC H', 'LD H,d8', 'DAA', 'JR Z,r8', 'ADD HL,HL', 'LD A,(HL+)', 'DEC HL', 'INC L', 'DEC L', 'LD L,d8', 'CPL',
    'JR NC,r8', 'LD SP,d16', 'LD (HL-),A', 'INC SP', 'INC (HL)', 'DEC (HL)', 'LD (HL),d8', 'SCF', 'JR C,r8', 'ADD HL,SP', 'LD A,(HL-)', 'DEC SP', 'INC A', 'DEC A', 'LD A,d8', 'CCF',
];
const BOTTOM = [
    'RET NZ', 'POP BC', 'JP NZ,a16', 'JP a16', 'CALL NZ,a16', 'PUSH BC', 'ADD A,d8', 'RST $00', 'RET Z', 'RET', 'JP Z,a16', 'PREFIX CB', 'CALL Z,a16', 'CALL a16', 'ADC A,d8', 'RST $08',
    'RET NC', 'POP DE', 'JP NC,a16', '--', 'CALL NC,a16', 'PUSH DE', 'SUB d8', 'RST $10', 'RET C', 'RETI', 'JP C,a16', '--', 'CALL C,a16', '--', 'SBC A,d8', 'RST $18',
    'LDH (a8),A', 'POP HL', 'LD (C),A', '--', '--', 'PUSH HL', 'AND d8', 'RST $20', 'ADD SP,e8', 'JP HL', 'LD (a16),A', '--', '--', '--', 'XOR d8', 'RST $28',
    'LDH A,(a8)', 'POP AF', 'LD A,(C)', 'DI', '--', 'PUSH AF', 'OR d8', 'RST $30', 'LD HL,SPe8', 'LD SP,HL', 'LD A,(a16)', 'EI', '--', '--', 'CP d8', 'RST $38',
];

const OP_TEXT = new Array(256);
const OP_LEN = new Uint8Array(256);
for (let op = 0; op < 256; op++) {
    let t;
    if (op < 0x40) t = TOP[op];
    else if (op < 0x80) t = op === 0x76 ? 'HALT' : 'LD ' + R8[(op >> 3) & 7] + ',' + R8[op & 7];
    else if (op < 0xC0) t = ALU[(op >> 3) & 7] + R8[op & 7];
    else t = BOTTOM[op - 0xC0];
    OP_TEXT[op] = t;
    let len = 1;
    if (t === 'STOP' || t === 'PREFIX CB') len = 2;
    else if (t.includes('d16') || t.includes('a16')) len = 3;
    else if (/d8|r8|a8|e8/.test(t)) len = 2;
    OP_LEN[op] = len;
}
const CB_TEXT = new Array(256);
for (let cb = 0; cb < 256; cb++) {
    const r = R8[cb & 7];
    const n = (cb >> 3) & 7;
    CB_TEXT[cb] = cb < 0x40 ? ROT[n] + ' ' + r : ['', 'BIT', 'RES', 'SET'][cb >> 6] + ' ' + n + ',' + r;
}
const ILLEGAL = new Set([0xD3, 0xDB, 0xDD, 0xE3, 0xE4, 0xEB, 0xEC, 0xED, 0xF4, 0xFC, 0xFD]);

/** Length in bytes of the instruction starting with `op` (CB prefix: pass the prefix, result 2). */
function instrLength(op) { return OP_LEN[op & 0xFF]; }

/**
 * Disassembles the instruction at `addr`. `read(addr)` returns a byte (use peek(), not readByte()).
 * Returns { addr, len, bytes, text, kind, cond, target }:
 *   kind: '' | 'jr' | 'jp' | 'jphl' | 'call' | 'rst' | 'ret' | 'reti' | 'illegal'
 *   cond: true for conditional jumps / calls / returns
 *   target: jump / call / rst destination, or -1
 */
function disassemble(read, addr) {
    addr &= 0xFFFF;
    const op = read(addr) & 0xFF;
    if (op === 0xCB) {
        const cb = read((addr + 1) & 0xFFFF) & 0xFF;
        return { addr, len: 2, bytes: [op, cb], text: CB_TEXT[cb], kind: '', cond: false, target: -1 };
    }
    const len = OP_LEN[op];
    const bytes = [op];
    for (let i = 1; i < len; i++) bytes.push(read((addr + i) & 0xFFFF) & 0xFF);
    if (ILLEGAL.has(op)) {
        return { addr, len: 1, bytes, text: 'DB $' + hex(op), kind: 'illegal', cond: false, target: -1 };
    }
    const b1 = bytes[1] | 0, w = b1 | ((bytes[2] | 0) << 8);
    let target = -1;
    const text = OP_TEXT[op].replace(/d16|a16|d8|r8|a8|e8/g, (tok) => {
        switch (tok) {
            case 'd16': case 'a16': if (tok === 'a16' && (op === 0xC3 || (op & 0xE7) === 0xC2 || (op & 0xE7) === 0xC4 || op === 0xCD)) target = w; return '$' + hex(w, 4);
            case 'd8': return '$' + hex(b1);
            case 'a8': return '$FF' + hex(b1);
            case 'e8': return (b1 & 0x80 ? '-' : '+') + (b1 & 0x80 ? 256 - b1 : b1);
            case 'r8': target = (addr + 2 + (b1 & 0x80 ? b1 - 256 : b1)) & 0xFFFF; return '$' + hex(target, 4);
        }
        return tok;
    });
    let kind = '', cond = false;
    if (op === 0x18 || (op < 0x40 && (op & 0xE7) === 0x20)) { kind = 'jr'; cond = op !== 0x18; }
    else if (op === 0xC3 || (op & 0xE7) === 0xC2) { kind = 'jp'; cond = op !== 0xC3; }
    else if (op === 0xE9) { kind = 'jphl'; }
    else if (op === 0xCD || (op & 0xE7) === 0xC4) { kind = 'call'; cond = op !== 0xCD; }
    else if ((op & 0xC7) === 0xC7) { kind = 'rst'; target = op & 0x38; }
    else if (op === 0xC9) kind = 'ret';
    else if (op === 0xD9) kind = 'reti';
    else if ((op & 0xE7) === 0xC0) { kind = 'ret'; cond = true; }
    return { addr, len, bytes, text, kind, cond, target };
}

// ---------------------------------------------------------------------------
// Side-effect-free memory access (reads the underlying arrays, never mmu.readByte)
// ---------------------------------------------------------------------------

function peekSram(mmu, a) {
    const eram = mmu.eram;
    if (mmu.mapper) { const v = eram[a - 0xA000]; return v === undefined ? 0xFF : v; }
    if (mmu.rtcReg >= 0) return mmu.rtcLatched[mmu.rtcReg];
    const v = eram[mmu.ramOffset + (a & mmu.ramAddrMask)];
    return v === undefined ? 0xFF : (v | mmu.ramOr);
}

function peekIO(mmu, a) {
    if (a === 0xFF0F) return mmu.io[0x0F] | 0xE0;
    const h = mmu.ioHandler, p = mmu.ppu;
    if (a <= 0xFF07 && h) return h.readByte(a);
    if (a === 0xFF4D && h) return h.readByte(a);
    if (a >= 0xFF40 && a <= 0xFF4B && p) return p.readByte(a);
    if (a === 0xFF4F) return mmu.vbk | 0xFE;
    if (a === 0xFF70) return mmu.svbk | 0xF8;
    return mmu.io[a & 0x7F];
}

/** Reads one byte as the CPU would see it, without any side effect and ignoring PPU/DMA blocking. */
function peek(mmu, addr) {
    const a = addr & 0xFFFF;
    if (a < 0x4000) { const v = mmu.rom[mmu.romBank0Offset + a]; return v === undefined ? 0xFF : v; }
    if (a < 0x8000) { const v = mmu.rom[mmu.romBankOffset + a]; return v === undefined ? 0xFF : v; }
    if (a < 0xA000) return mmu.vram[mmu.vramOffset + a];
    if (a < 0xC000) return peekSram(mmu, a);
    if (a < 0xD000) return mmu.wram[a - 0xC000];
    if (a < 0xE000) return mmu.wram[mmu.wramOffset + a];
    if (a < 0xFE00) return peek(mmu, a - 0x2000);
    if (a < 0xFEA0) return mmu.oam[a - 0xFE00];
    if (a < 0xFF00) return 0;
    if (a < 0xFF80) return peekIO(mmu, a);
    if (a < 0xFFFF) return mmu.hram[a - 0xFF80];
    return mmu.ie;
}

/**
 * Writes straight into the backing array (no MBC / PPU side effects). ROM is patched in place.
 * I/O registers go through mmu.writeByte() on purpose (a debugger edit of LCDC should act like a write).
 */
function poke(mmu, addr, v) {
    const a = addr & 0xFFFF;
    v &= 0xFF;
    if (a < 0x4000) { if (mmu.romBank0Offset + a < mmu.rom.length) mmu.rom[mmu.romBank0Offset + a] = v; return; }
    if (a < 0x8000) { if (mmu.romBankOffset + a < mmu.rom.length) mmu.rom[mmu.romBankOffset + a] = v; return; }
    if (a < 0xA000) { mmu.vram[mmu.vramOffset + a] = v; return; }
    if (a < 0xC000) {
        const idx = mmu.mapper ? a - 0xA000 : mmu.ramOffset + (a & mmu.ramAddrMask);
        if (mmu.rtcReg < 0 || mmu.mapper) { if (idx < mmu.eram.length) { mmu.eram[idx] = v; mmu.ramDirty = true; } }
        return;
    }
    if (a < 0xD000) { mmu.wram[a - 0xC000] = v; return; }
    if (a < 0xE000) { mmu.wram[mmu.wramOffset + a] = v; return; }
    if (a < 0xFE00) { poke(mmu, a - 0x2000, v); return; }
    if (a < 0xFEA0) { mmu.oam[a - 0xFE00] = v; return; }
    if (a < 0xFF00) return;
    if (a < 0xFF80) { mmu.writeByte(a, v); return; }
    if (a < 0xFFFF) { mmu.hram[a - 0xFF80] = v; return; }
    mmu.ie = v;
}

const REGIONS = [
    { id: 'rom0', label: 'ROM0', start: 0x0000, end: 0x3FFF },
    { id: 'romx', label: 'ROMx', start: 0x4000, end: 0x7FFF },
    { id: 'vram', label: 'VRAM', start: 0x8000, end: 0x9FFF },
    { id: 'sram', label: 'SRAM', start: 0xA000, end: 0xBFFF },
    { id: 'wram', label: 'WRAM', start: 0xC000, end: 0xDFFF },
    { id: 'oam', label: 'OAM', start: 0xFE00, end: 0xFE9F },
    { id: 'io', label: 'I/O', start: 0xFF00, end: 0xFF7F },
    { id: 'hram', label: 'HRAM', start: 0xFF80, end: 0xFFFF },
];

/** Effective ROM bank mapped at `addr` (0x0000-0x7FFF), or -1 elsewhere. */
function romBankAt(mmu, addr) {
    if (addr < 0x4000) return mmu.romBank0Offset >> 14;
    if (addr < 0x8000) return (mmu.romBankOffset + 0x4000) >> 14;
    return -1;
}

// ---------------------------------------------------------------------------
// Conditions: "A==0x12", "HL>=0xC000", "zf && [HL]==0", "LY!=144", "SP<$DF00"
// ---------------------------------------------------------------------------

const REG8 = { a: 'a', f: 'f', b: 'b', c: 'c', d: 'd', e: 'e', h: 'h', l: 'l' };
const FLAGS = { zf: 0x80, nf: 0x40, hf: 0x20, cf: 0x10 };

function operandGetter(tok, ctx) {
    tok = tok.trim();
    if (tok === '') throw new Error('missing operand');
    if (/^(0x[0-9a-f]+|\$[0-9a-f]+)$/i.test(tok)) { const n = parseInt(tok.replace('$', '0x'), 16); return () => n; }
    if (/^\d+$/.test(tok)) { const n = parseInt(tok, 10); return () => n; }
    if (tok[0] === '[' && tok[tok.length - 1] === ']') {
        const inner = operandGetter(tok.slice(1, -1), ctx);
        return () => peek(ctx.mmu, inner());
    }
    const t = tok.toLowerCase();
    const cpu = ctx.cpu;
    if (REG8[t]) return () => cpu[REG8[t]];
    switch (t) {
        case 'af': return () => (cpu.a << 8) | cpu.f;
        case 'bc': return () => (cpu.b << 8) | cpu.c;
        case 'de': return () => (cpu.d << 8) | cpu.e;
        case 'hl': return () => (cpu.h << 8) | cpu.l;
        case 'sp': return () => cpu.sp;
        case 'pc': return () => cpu.pc;
        case 'ime': return () => (cpu.ime ? 1 : 0);
        case 'ly': return () => ctx.ppu.ly;
        case 'lcdc': return () => ctx.ppu.lcdc;
        case 'ie': return () => ctx.mmu.ie;
        case 'if': return () => ctx.mmu.io[0x0F] & 0x1F;
        case 'bank': return () => ctx.mmu.romBank;
    }
    if (FLAGS[t]) { const m = FLAGS[t]; return () => ((cpu.f & m) ? 1 : 0); }
    throw new Error('unknown operand "' + tok + '"');
}

/**
 * Compiles a condition into a function returning a boolean. Clauses are joined with "&&";
 * a clause is `lhs op rhs` (op: == != < <= > >= &) or just `lhs` (non-zero). Operands:
 * registers A F B C D E H L AF BC DE HL SP PC, flags zf nf hf cf, ime, ly, lcdc, ie, if, bank,
 * numbers (0x12, $12, 12) and [memory] reads. Throws Error on a syntax problem.
 * ctx = { cpu, mmu, ppu }. An empty text returns null.
 */
function compileCondition(text, ctx) {
    text = (text || '').trim();
    if (!text) return null;
    const clauses = text.split('&&').map((clause) => {
        const m = /^(.+?)\s*(==|!=|<=|>=|<|>|&)\s*(.+)$/.exec(clause.trim());
        if (!m) { const g = operandGetter(clause, ctx); return () => g() !== 0; }
        const l = operandGetter(m[1], ctx), r = operandGetter(m[3], ctx);
        switch (m[2]) {
            case '==': return () => l() === r();
            case '!=': return () => l() !== r();
            case '<': return () => l() < r();
            case '<=': return () => l() <= r();
            case '>': return () => l() > r();
            case '>=': return () => l() >= r();
            default: return () => (l() & r()) !== 0;
        }
    });
    return clauses.length === 1 ? clauses[0] : () => { for (const c of clauses) if (!c()) return false; return true; };
}

/** Parses a number typed into a panel field: hexadecimal, with or without a 0x / $ prefix. NaN if invalid. */
function parseNumber(text) {
    const s = String(text == null ? '' : text).trim().replace(/^(0x|\$)/i, '');
    return /^[0-9a-f]{1,8}$/i.test(s) ? parseInt(s, 16) : NaN;
}

// ---------------------------------------------------------------------------
// Debugger (logic)
// ---------------------------------------------------------------------------

const TRACE_DEFAULT = 4096;
const MAX_STEP_CYCLES = 8 * 1048576;     // a synchronous step over / out / run-to gives up after this
const STORAGE_PREFIX = 'gbc_debugger_v1:';

class Debugger {
    /** gb: { cpu, mmu, ppu, io } (a Gameboy or any object with those). */
    constructor(gb, storage) {
        this.gb = gb;
        this.cpu = gb.cpu;
        this.mmu = gb.mmu;
        this.ppu = gb.ppu;
        this.storage = storage !== undefined ? storage : (typeof localStorage !== 'undefined' ? localStorage : null);
        this.active = false;             // debugger open: the front end routes the frame loop through run()
        this.resume = true;              // the next instruction is exempt from PC breakpoints
        this.hit = null;                 // set by watchpoints / by exec() when it stops
        this.suspended = false;          // watchpoints ignore accesses made by the front end itself
        this.romId = '';

        this.breakpoints = [];           // { id, addr, bank (-1 = any), enabled, cond, hits, fn }
        this.watchpoints = [];           // { id, start, end, read, write, enabled, cond, hits, fn }
        this.nextId = 1;
        this.bpFlags = new Uint8Array(65536);   // 1 = an enabled PC breakpoint is at this address
        this.bpCount = 0;
        this.watchR = new Uint8Array(65536);
        this.watchW = new Uint8Array(65536);
        this.watchInstalled = false;
        this.watchSaved = null;
        this.curPc = 0;                  // pc of the instruction in progress (valid while watching)

        // Trace ring buffer
        this.traceOn = true;
        this.setTraceSize(TRACE_DEFAULT);
    }

    // ---- activation -----------------------------------------------------------

    setActive(on) {
        on = !!on;
        if (on === this.active) return;
        this.active = on;
        this.resume = true;
        this.syncWatch();
    }

    // ---- trace -----------------------------------------------------------------

    setTraceSize(n) {
        n = Math.max(16, Math.min(1 << 20, 1 << Math.ceil(Math.log2(n | 0 || TRACE_DEFAULT))));
        this.tSize = n;
        this.tMask = n - 1;
        this.tPc = new Uint16Array(n);
        this.tBank = new Uint16Array(n);
        this.tOp = new Uint32Array(n);
        this.tRegs = new Uint16Array(n * 5);   // AF BC DE HL SP
        this.tInt = new Uint8Array(n);         // 1 = interrupt dispatch
        this.tHead = 0;
        this.tCount = 0;
    }

    clearTrace() { this.tHead = 0; this.tCount = 0; }

    record(pc) {
        const cpu = this.cpu, mmu = this.mmu;
        const sp = cpu.special;
        const pending = mmu.ie & mmu.io[0x0F] & 0x1F;
        if ((sp & 8) || ((sp & 1) && pending === 0)) return;   // locked / halted idle: nothing executes
        const i = this.tHead;
        this.tHead = (i + 1) & this.tMask;
        if (this.tCount < this.tSize) this.tCount++;
        this.tPc[i] = pc;
        let b0, b1, b2, bank;
        if (pc < 0x3FFD) {
            const rom = mmu.rom, o = mmu.romBank0Offset + pc;
            b0 = rom[o]; b1 = rom[o + 1]; b2 = rom[o + 2]; bank = mmu.romBank0Offset >> 14;
        } else {
            b0 = peek(mmu, pc); b1 = peek(mmu, pc + 1); b2 = peek(mmu, pc + 2);
            bank = pc < 0x8000 ? (mmu.romBankOffset + 0x4000) >> 14 : 0xFFFF;
        }
        this.tBank[i] = bank;
        this.tOp[i] = (b0 | (b1 << 8) | (b2 << 16)) >>> 0;
        const r = i * 5;
        this.tRegs[r] = (cpu.a << 8) | cpu.f;
        this.tRegs[r + 1] = (cpu.b << 8) | cpu.c;
        this.tRegs[r + 2] = (cpu.d << 8) | cpu.e;
        this.tRegs[r + 3] = (cpu.h << 8) | cpu.l;
        this.tRegs[r + 4] = cpu.sp;
        this.tInt[i] = cpu.ime && pending !== 0 ? 1 : 0;
    }

    /** Last `n` executed instructions, oldest first: [{ pc, bank, text, bytes, regs, irq }]. */
    traceEntries(n = this.tCount) {
        n = Math.min(n, this.tCount);
        const out = [];
        for (let k = n; k >= 1; k--) {
            const i = (this.tHead - k) & this.tMask;
            const op = this.tOp[i];
            const bytes = [op & 0xFF, (op >> 8) & 0xFF, (op >> 16) & 0xFF];
            const d = disassemble((a) => bytes[(a - this.tPc[i]) & 0xFFFF] | 0, this.tPc[i]);
            const r = i * 5;
            out.push({
                pc: this.tPc[i], bank: this.tBank[i] === 0xFFFF ? -1 : this.tBank[i], text: d.text, len: d.len,
                bytes: d.bytes, irq: this.tInt[i] === 1,
                regs: { af: this.tRegs[r], bc: this.tRegs[r + 1], de: this.tRegs[r + 2], hl: this.tRegs[r + 3], sp: this.tRegs[r + 4] },
            });
        }
        return out;
    }

    traceText(n = this.tCount) {
        return this.traceEntries(n).map((e) => {
            const where = (e.bank >= 0 ? hex(e.bank) + ':' : '  ') + hex(e.pc, 4);
            const bytes = e.bytes.map((b) => hex(b)).join(' ').padEnd(8);
            const t = (e.irq ? '(IRQ) ' : '') + e.text;
            return `${where}  ${bytes} ${t.padEnd(18)} AF=${hex(e.regs.af, 4)} BC=${hex(e.regs.bc, 4)} DE=${hex(e.regs.de, 4)} HL=${hex(e.regs.hl, 4)} SP=${hex(e.regs.sp, 4)}`;
        }).join('\n');
    }

    // ---- breakpoints -------------------------------------------------------------

    ctx() { return { cpu: this.cpu, mmu: this.mmu, ppu: this.ppu }; }

    /** Adds a PC breakpoint. Throws on a bad condition. Returns the breakpoint. */
    addBreakpoint(addr, { bank = -1, cond = '', enabled = true } = {}) {
        const fn = compileCondition(cond, this.ctx());
        const bp = { id: this.nextId++, addr: addr & 0xFFFF, bank: bank == null ? -1 : bank, enabled, cond: cond || '', hits: 0, fn };
        this.breakpoints.push(bp);
        this.rebuild();
        return bp;
    }

    addWatchpoint(start, end = start, { read = false, write = true, cond = '', enabled = true } = {}) {
        start &= 0xFFFF; end &= 0xFFFF;
        if (end < start) [start, end] = [end, start];
        if (!read && !write) throw new Error('watchpoint needs read and/or write');
        const fn = compileCondition(cond, this.ctx());
        const wp = { id: this.nextId++, start, end, read: !!read, write: !!write, enabled, cond: cond || '', hits: 0, fn };
        this.watchpoints.push(wp);
        this.rebuild();
        return wp;
    }

    remove(id) {
        const n = this.breakpoints.length + this.watchpoints.length;
        this.breakpoints = this.breakpoints.filter((b) => b.id !== id);
        this.watchpoints = this.watchpoints.filter((w) => w.id !== id);
        if (n !== this.breakpoints.length + this.watchpoints.length) this.rebuild();
    }

    setEnabled(id, on) {
        for (const b of this.breakpoints) if (b.id === id) b.enabled = !!on;
        for (const w of this.watchpoints) if (w.id === id) w.enabled = !!on;
        this.rebuild();
    }

    clearAll() { this.breakpoints = []; this.watchpoints = []; this.rebuild(); }

    /** Toggles an "any bank" PC breakpoint at addr (adds it, or removes the existing ones). */
    toggleBreakpointAt(addr) {
        addr &= 0xFFFF;
        const here = this.breakpoints.filter((b) => b.addr === addr);
        if (here.length) { for (const b of here) this.remove(b.id); return false; }
        this.addBreakpoint(addr);
        return true;
    }

    hasBreakpointAt(addr) { return this.breakpoints.some((b) => b.addr === (addr & 0xFFFF)); }

    /** Recomputes the fast flag maps, installs / removes the memory wrappers and persists. */
    rebuild() {
        this.bpFlags.fill(0);
        this.bpCount = 0;
        for (const b of this.breakpoints) if (b.enabled) { this.bpFlags[b.addr] = 1; this.bpCount++; }
        this.watchR.fill(0);
        this.watchW.fill(0);
        for (const w of this.watchpoints) {
            if (!w.enabled) continue;
            for (let a = w.start; a <= w.end; a++) {
                if (w.read) this.watchR[a] = 1;
                if (w.write) this.watchW[a] = 1;
                // Work RAM and its echo are the same memory
                if (a >= 0xC000 && a < 0xDE00) { if (w.read) this.watchR[a + 0x2000] = 1; if (w.write) this.watchW[a + 0x2000] = 1; }
                else if (a >= 0xE000 && a < 0xFE00) { if (w.read) this.watchR[a - 0x2000] = 1; if (w.write) this.watchW[a - 0x2000] = 1; }
            }
        }
        this.syncWatch();
        this.save();
    }

    get watching() { return this.watchpoints.some((w) => w.enabled); }

    /** The wrappers exist only while the debugger is open and an enabled watchpoint exists. */
    syncWatch() {
        const want = this.active && this.watching;
        if (want === this.watchInstalled) return;
        const mmu = this.mmu;
        if (want) {
            this.watchSaved = {
                read: Object.prototype.hasOwnProperty.call(mmu, 'readByte') ? mmu.readByte : null,
                write: Object.prototype.hasOwnProperty.call(mmu, 'writeByte') ? mmu.writeByte : null,
            };
            const origR = mmu.readByte, origW = mmu.writeByte;
            const self = this, rf = this.watchR, wf = this.watchW;
            mmu.readByte = function (addr) {
                const v = origR.call(this, addr);
                if (rf[addr] === 1) self.onWatch(addr, v, false);
                return v;
            };
            mmu.writeByte = function (addr, val) {
                origW.call(this, addr, val);
                if (wf[addr] === 1) self.onWatch(addr, val, true);
            };
            this.watchInstalled = true;
        } else {
            const s = this.watchSaved;
            if (s.read) mmu.readByte = s.read; else delete mmu.readByte;
            if (s.write) mmu.writeByte = s.write; else delete mmu.writeByte;
            this.watchSaved = null;
            this.watchInstalled = false;
        }
    }

    onWatch(addr, value, isWrite) {
        if (this.hit !== null || this.suspended) return;
        // Work RAM and its echo are the same memory
        const alias = addr >= 0xE000 && addr < 0xFE00 ? addr - 0x2000 : (addr >= 0xC000 && addr < 0xDE00 ? addr + 0x2000 : addr);
        for (const w of this.watchpoints) {
            if (!w.enabled || ((addr < w.start || addr > w.end) && (alias < w.start || alias > w.end))) continue;
            if (isWrite ? !w.write : !w.read) continue;
            if (w.fn !== null) { try { if (!w.fn()) continue; } catch (e) { continue; } }
            w.hits++;
            this.hit = {
                kind: 'watch', id: w.id, addr, value: value & 0xFF, write: isWrite, pc: this.curPc,
                text: `Watch ${isWrite ? 'write' : 'read'} ${hex(addr, 4)} = ${hex(value)} (PC ${hex(this.curPc, 4)})`,
            };
            return;
        }
    }

    bpMatches(pc) {
        const bank = pc < 0x8000 ? romBankAt(this.mmu, pc) : -1;
        for (const b of this.breakpoints) {
            if (!b.enabled || b.addr !== pc) continue;
            if (b.bank >= 0 && b.bank !== bank) continue;
            if (b.fn !== null) { try { if (!b.fn()) continue; } catch (e) { continue; } }
            b.hits++;
            this.hit = { kind: 'break', id: b.id, pc, text: `Breakpoint ${bank >= 0 ? hex(bank) + ':' : ''}${hex(pc, 4)}` };
            return true;
        }
        return false;
    }

    // ---- persistence -----------------------------------------------------------

    static romId(rom) {
        if (!rom || rom.length < 0x150) return 'unknown';
        let title = '';
        for (let i = 0x134; i < 0x144; i++) { const c = rom[i]; if (c >= 32 && c < 127) title += String.fromCharCode(c); }
        return `${title.trim()}|${hex(rom[0x14E])}${hex(rom[0x14F])}|${rom.length}`;
    }

    serialize() {
        return JSON.stringify({
            v: 1,
            bp: this.breakpoints.map((b) => ({ a: b.addr, b: b.bank, e: b.enabled, c: b.cond })),
            wp: this.watchpoints.map((w) => ({ s: w.start, t: w.end, r: w.read, w: w.write, e: w.enabled, c: w.cond })),
        });
    }

    save() {
        if (!this.storage || !this.romId) return;
        const key = STORAGE_PREFIX + this.romId;
        try {
            if (this.breakpoints.length || this.watchpoints.length) this.storage.setItem(key, this.serialize());
            else this.storage.removeItem(key);
        } catch (e) { /* quota / private mode: breakpoints just do not persist */ }
    }

    /** Called after a ROM was loaded: switches to that ROM's persisted breakpoints. */
    onRomLoaded() {
        this.romId = Debugger.romId(this.mmu.rom);
        this.breakpoints = [];
        this.watchpoints = [];
        let data = null;
        try {
            const raw = this.storage && this.storage.getItem(STORAGE_PREFIX + this.romId);
            if (raw) data = JSON.parse(raw);
        } catch (e) { data = null; }
        const ctx = this.ctx();
        if (data && typeof data === 'object') {
            for (const b of Array.isArray(data.bp) ? data.bp : []) {
                if (!Number.isInteger(b.a)) continue;
                let fn = null;
                try { fn = compileCondition(b.c, ctx); } catch (e) { continue; }
                this.breakpoints.push({ id: this.nextId++, addr: b.a & 0xFFFF, bank: Number.isInteger(b.b) ? b.b : -1, enabled: b.e !== false, cond: typeof b.c === 'string' ? b.c : '', hits: 0, fn });
            }
            for (const w of Array.isArray(data.wp) ? data.wp : []) {
                if (!Number.isInteger(w.s) || !Number.isInteger(w.t) || (!w.r && !w.w)) continue;
                let fn = null;
                try { fn = compileCondition(w.c, ctx); } catch (e) { continue; }
                this.watchpoints.push({ id: this.nextId++, start: w.s & 0xFFFF, end: w.t & 0xFFFF, read: !!w.r, write: !!w.w, enabled: w.e !== false, cond: typeof w.c === 'string' ? w.c : '', hits: 0, fn });
            }
        }
        this.clearTrace();
        const id = this.romId;
        this.romId = '';          // rebuild() must not rewrite storage while loading
        this.rebuild();
        this.romId = id;
        this.resume = true;
    }

    // ---- execution -------------------------------------------------------------

    /**
     * Runs instructions until a breakpoint / watchpoint / stop condition or `maxCycles` T-cycles.
     * opts: { frameStop: stop when a frame completes, until: (pcBefore) => bool checked after each
     * instruction, pending: nothing }. Returns { cycles, frames, stopped, hit }.
     * `stopped` is true when a breakpoint / watchpoint / `until` ended the run (not just the cycle budget).
     * Frame-complete flags are cleared here (the caller counts them via `frames`).
     */
    exec(maxCycles, opts) {
        const cpu = this.cpu, ppu = this.ppu;
        const flags = this.bpFlags;
        const trace = this.traceOn;
        const watching = this.watchInstalled;
        const until = opts && opts.until ? opts.until : null;
        const frameStop = !!(opts && opts.frameStop);
        const anyBp = this.bpCount > 0;
        let first = this.resume;
        this.resume = false;
        this.hit = null;
        let cycles = 0, frames = 0, stopped = false;
        while (cycles < maxCycles) {
            const pc = cpu.pc;
            if (anyBp && flags[pc] === 1) {
                if (!first && this.bpMatches(pc)) { stopped = true; break; }
            }
            first = false;
            if (trace) this.record(pc);
            if (watching) this.curPc = pc;
            cycles += cpu.step();
            if (ppu.frameComplete) {
                ppu.frameComplete = false;
                frames++;
                if (frameStop) { stopped = true; this.hit = { kind: 'frame', text: 'Frame complete' }; break; }
            }
            if (this.hit !== null) { stopped = true; break; }
            if (until !== null && until(pc)) { stopped = true; break; }
        }
        if (stopped) this.resume = true;
        return { cycles, frames, stopped, hit: this.hit };
    }

    /** One slice of the continuous run (called by the front end's frame loop with its cycle budget). */
    run(budget) { return this.exec(budget, null); }

    peek(addr) { return peek(this.mmu, addr); }

    /** Disassembles one instruction (side-effect free). */
    disasmAt(addr) { return disassemble((a) => peek(this.mmu, a), addr); }

    /** Start address from which decoding lands exactly on `pc` after about `before` instructions. */
    disasmStart(pc, before) {
        pc &= 0xFFFF;
        let best = pc, bestCount = 0;
        for (let k = 1; k <= before * 3; k++) {
            let a = (pc - k) & 0xFFFF, count = 0;
            if (a > pc) break;
            while (a < pc) { a += OP_LEN[peek(this.mmu, a)]; count++; }
            if (a === pc && count <= before && count >= bestCount) { best = pc - k; bestCount = count; }
        }
        return best;
    }

    /** Lines of a disassembly window around `pc`: [{ addr, bank, len, bytes, text, kind, target }]. */
    disasmWindow(pc, before = 6, after = 12) {
        const lines = [];
        let a = this.disasmStart(pc, before);
        for (let n = 0; n < before + after + 1 && lines.length < 64; n++) {
            const d = this.disasmAt(a);
            d.bank = a < 0x8000 ? romBankAt(this.mmu, a) : -1;
            lines.push(d);
            a = (a + d.len) & 0xFFFF;
        }
        return lines;
    }

    /**
     * Synchronous execution control. kind: 'into' | 'over' | 'out' | 'frame' | 'line' | 'to' (arg = address).
     * Returns { stopped, reason, text, cycles }.
     */
    control(kind, arg) {
        const cpu = this.cpu, mmu = this.mmu, ppu = this.ppu;
        this.resume = true;
        let r, until = null, max = MAX_STEP_CYCLES, frameStop = false;
        switch (kind) {
            case 'into':
                r = this.exec(1, null);
                return { stopped: true, reason: this.hit ? this.hit.kind : 'step', text: this.hit ? this.hit.text : 'Step', cycles: r.cycles };
            case 'over': {
                const op = peek(mmu, cpu.pc);
                if (op === 0xCD || (op & 0xE7) === 0xC4 || (op & 0xC7) === 0xC7) {
                    const ret = (cpu.pc + OP_LEN[op]) & 0xFFFF, sp = cpu.sp;
                    until = () => cpu.pc === ret && cpu.sp >= sp;
                } else {
                    r = this.exec(1, null);
                    return { stopped: true, reason: this.hit ? this.hit.kind : 'step', text: this.hit ? this.hit.text : 'Step over', cycles: r.cycles };
                }
                break;
            }
            case 'out': {
                const entry = cpu.sp;
                let prev = cpu.sp;
                until = (pcBefore) => {
                    const sp = cpu.sp, op = peek(mmu, pcBefore);
                    const wasRet = op === 0xC9 || op === 0xD9 || (op & 0xE7) === 0xC0;
                    const popped = ((sp - prev) & 0xFFFF) === 2;
                    prev = sp;
                    return wasRet && popped && sp > entry;
                };
                break;
            }
            case 'frame': frameStop = true; max = 140000; break;
            case 'line': {
                const ly = ppu.ly;
                until = () => ppu.ly !== ly;
                max = 70224 * 2;
                break;
            }
            case 'to': {
                const target = arg & 0xFFFF;
                until = () => cpu.pc === target;
                break;
            }
            default: throw new Error('unknown control ' + kind);
        }
        r = this.exec(max, { until, frameStop });
        const label = { over: 'Step over', out: 'Step out', frame: 'Frame', line: 'Scanline', to: 'Run to cursor' }[kind];
        if (r.hit && (r.hit.kind === 'break' || r.hit.kind === 'watch')) return { stopped: true, reason: r.hit.kind, text: r.hit.text, cycles: r.cycles };
        if (!r.stopped) {
            if (kind === 'frame') return { stopped: true, reason: 'frame', text: 'Frame (LCD off, gave up after one frame time)', cycles: r.cycles };
            return { stopped: true, reason: 'timeout', text: `${label}: gave up after ${r.cycles} cycles`, cycles: r.cycles };
        }
        return { stopped: true, reason: kind, text: label, cycles: r.cycles };
    }

    // ---- registers --------------------------------------------------------------

    /** Sets a register ('a','f','af','sp','pc','ime',...). Returns false for an unknown name. */
    setRegister(name, v) {
        const c = this.cpu;
        v = Number(v) | 0;
        switch (String(name).toLowerCase()) {
            case 'a': c.a = v & 0xFF; break;
            case 'f': c.f = v & 0xF0; break;
            case 'b': c.b = v & 0xFF; break;
            case 'c': c.c = v & 0xFF; break;
            case 'd': c.d = v & 0xFF; break;
            case 'e': c.e = v & 0xFF; break;
            case 'h': c.h = v & 0xFF; break;
            case 'l': c.l = v & 0xFF; break;
            case 'af': c.setAF(v & 0xFFFF); break;
            case 'bc': c.setBC(v & 0xFFFF); break;
            case 'de': c.setDE(v & 0xFFFF); break;
            case 'hl': c.setHL(v & 0xFFFF); break;
            case 'sp': c.sp = v & 0xFFFF; break;
            case 'pc': c.pc = v & 0xFFFF; break;
            case 'ime': c.ime = !!v; break;
            default: return false;
        }
        return true;
    }

    /** 16 words from SP: [{ addr, value, callerLooksLikeCall }]. */
    stackWords(n = 12) {
        const out = [];
        for (let i = 0; i < n; i++) {
            const addr = (this.cpu.sp + i * 2) & 0xFFFF;
            const value = peek(this.mmu, addr) | (peek(this.mmu, addr + 1) << 8);
            const b3 = peek(this.mmu, value - 3), b1 = peek(this.mmu, value - 1);
            const call = value >= 3 && (b3 === 0xCD || (b3 & 0xE7) === 0xC4 || (b1 & 0xC7) === 0xC7);
            out.push({ addr, value, call });
        }
        return out;
    }
}

// ---------------------------------------------------------------------------
// Pixel renderers for the Video views (pure; produce packed Uint32 pixels)
// ---------------------------------------------------------------------------

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
function packRgb(r, g, b) {
    return LITTLE_ENDIAN ? (((255 << 24) | (b << 16) | (g << 8) | r) >>> 0) : (((r << 24) | (g << 16) | (b << 8) | 255) >>> 0);
}
const CHECK = packRgb(0x30, 0x30, 0x38);

/** Palette (4 packed colours) for a view: kind 'bg' | 'obj0' | 'obj1'; idx = CGB palette number. */
function viewPalette(mmu, ppu, kind, idx = 0) {
    if (mmu.cgbMode) return (kind === 'bg' ? ppu.cgbBg32 : ppu.cgbObj32).subarray(idx * 4, idx * 4 + 4);
    if (kind === 'bg') return ppu.dmgBg32;
    return ppu.dmgObj32.subarray(kind === 'obj1' ? 4 : 0, kind === 'obj1' ? 8 : 4);
}

/** All 384 tiles of one VRAM bank as a 128x192 picture. */
function renderTiles(mmu, bank, pal) {
    const out = new Uint32Array(128 * 192);
    const vram = mmu.vram;
    for (let t = 0; t < 384; t++) {
        const tx = (t & 15) * 8, ty = (t >> 4) * 8, base = bank * 0x2000 + t * 16;
        for (let r = 0; r < 8; r++) {
            const lo = vram[base + r * 2], hi = vram[base + r * 2 + 1];
            const o = (ty + r) * 128 + tx;
            for (let x = 0; x < 8; x++) out[o + x] = pal[((lo >> (7 - x)) & 1) | (((hi >> (7 - x)) & 1) << 1)];
        }
    }
    return out;
}

/**
 * A 32x32 tile map as a 256x256 picture with the palettes applied.
 * mapBase: 0x9800 or 0x9C00; unsignedTiles: LCDC bit 4 (tile data at 8000 instead of 8800 signed).
 */
function renderMap(mmu, ppu, mapBase, unsignedTiles) {
    const out = new Uint32Array(256 * 256);
    const vram = mmu.vram, cgb = !!mmu.cgbMode;
    const dmg = ppu.dmgBg32;
    for (let ty = 0; ty < 32; ty++) {
        for (let tx = 0; tx < 32; tx++) {
            const m = mapBase - 0x8000 + ty * 32 + tx;
            const id = vram[m];
            const attr = cgb ? vram[m + 0x2000] : 0;
            const base = (cgb && (attr & 8) ? 0x2000 : 0) + (unsignedTiles ? id * 16 : 0x1000 + ((id << 24) >> 24) * 16);
            const pal = cgb ? ppu.cgbBg32 : dmg, po = cgb ? (attr & 7) * 4 : 0;
            for (let r = 0; r < 8; r++) {
                const row = cgb && (attr & 0x40) ? 7 - r : r;
                const lo = vram[base + row * 2], hi = vram[base + row * 2 + 1];
                const o = (ty * 8 + r) * 256 + tx * 8;
                for (let x = 0; x < 8; x++) {
                    const bit = cgb && (attr & 0x20) ? x : 7 - x;
                    out[o + x] = pal[po + (((lo >> bit) & 1) | (((hi >> bit) & 1) << 1))];
                }
            }
        }
    }
    return out;
}

/** Sprite sheet: 40 objects in a 10x4 grid of 8x16 cells (80x64 pixels); colour 0 is a dark checker. */
function renderSprites(mmu, ppu) {
    const W = 80, out = new Uint32Array(W * 64);
    const oam = mmu.oam, vram = mmu.vram, cgb = !!mmu.cgbMode;
    const tall = (ppu.lcdc & 4) !== 0;
    for (let i = 0; i < 40; i++) {
        const tile = oam[i * 4 + 2], attr = oam[i * 4 + 3];
        const cx = (i % 10) * 8, cy = ((i / 10) | 0) * 16;
        const pal = cgb ? viewPalette(mmu, ppu, 'obj0', attr & 7) : viewPalette(mmu, ppu, (attr & 0x10) ? 'obj1' : 'obj0');
        const h = tall ? 16 : 8;
        for (let r = 0; r < h; r++) {
            const sr = attr & 0x40 ? h - 1 - r : r;
            const t = tall ? ((tile & 0xFE) | (sr >> 3)) : tile;
            const base = (cgb && (attr & 8) ? 0x2000 : 0) + t * 16 + (sr & 7) * 2;
            const lo = vram[base], hi = vram[base + 1];
            for (let x = 0; x < 8; x++) {
                const bit = attr & 0x20 ? x : 7 - x;
                const c = ((lo >> bit) & 1) | (((hi >> bit) & 1) << 1);
                out[(cy + r) * W + cx + x] = c === 0 ? CHECK : pal[c];
            }
        }
    }
    return out;
}

/** 40 decoded OAM entries for the sprite table. */
function oamEntries(mmu) {
    const out = [];
    for (let i = 0; i < 40; i++) {
        const y = mmu.oam[i * 4], x = mmu.oam[i * 4 + 1], tile = mmu.oam[i * 4 + 2], attr = mmu.oam[i * 4 + 3];
        out.push({
            index: i, y: y - 16, x: x - 8, tile, attr,
            visible: y > 0 && y < 160 && x > 0 && x < 168,
            behind: (attr & 0x80) !== 0, yflip: (attr & 0x40) !== 0, xflip: (attr & 0x20) !== 0,
            pal: mmu.cgbMode ? (attr & 7) : ((attr >> 4) & 1), bank: mmu.cgbMode ? (attr >> 3) & 1 : 0,
        });
    }
    return out;
}

function lcdcFlags(v) {
    return [
        (v & 0x80) ? 'LCD' : '', (v & 0x40) ? 'WIN9C00' : 'WIN9800', (v & 0x20) ? 'WIN' : '',
        (v & 0x10) ? 'TILES8000' : 'TILES8800', (v & 0x08) ? 'BG9C00' : 'BG9800', (v & 0x04) ? 'OBJ8x16' : 'OBJ8x8',
        (v & 0x02) ? 'OBJ' : '', (v & 0x01) ? 'BG' : '',
    ].filter(Boolean).join(' ');
}

function statFlags(v) {
    const mode = v & 3;
    return `mode ${mode} ${(v & 4) ? 'LY=LYC ' : ''}${(v & 8) ? 'I-HBL ' : ''}${(v & 0x10) ? 'I-VBL ' : ''}${(v & 0x20) ? 'I-OAM ' : ''}${(v & 0x40) ? 'I-LYC' : ''}`.trim();
}

const IRQ_NAMES = ['VBL', 'LCD', 'TMR', 'SER', 'JOY'];
function irqFlags(v) { return IRQ_NAMES.filter((n, i) => v & (1 << i)).join(' ') || '-'; }

// ---------------------------------------------------------------------------
// DebuggerUI: the panel (browser only)
// ---------------------------------------------------------------------------

function el(tag, props, ...kids) {
    const e = document.createElement(tag);
    if (props) {
        for (const k of Object.keys(props)) {
            const v = props[k];
            if (k === 'class') e.className = v;
            else if (k === 'text') e.textContent = v;
            else if (k === 'style') e.style.cssText = v;
            else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
            else e.setAttribute(k, v);
        }
    }
    for (const c of kids) if (c) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    return e;
}

const TABS = [['cpu', 'CPU'], ['mem', 'Memory'], ['video', 'Video'], ['brk', 'Breakpoints'], ['trace', 'Trace']];
const VIDEO_VIEWS = [['tiles', 'TILES'], ['bg', 'BG MAP'], ['win', 'WINDOW'], ['oam', 'SPRITES'], ['pal', 'PALETTES']];
const REFRESH_MS = 100;

class DebuggerUI {
    /**
     * gb: the Gameboy (cpu, mmu, ppu, io, running, dbg, dbgControl / dbgContinue / dbgPause).
     * root: the mount element (#dbg-root).
     */
    constructor(gb, root) {
        this.gb = gb;
        this.dbg = gb.dbg;
        this.root = root;
        this.tab = 'cpu';
        this.videoView = 'tiles';
        this.memBase = 0xC000;
        this.memRegion = 'wram';
        this.cursor = -1;          // selected disassembly address
        this.disasmFrom = -1;      // -1 = follow PC
        this.memSel = -1;
        this.dirty = true;
        this.timer = null;
        this.canvases = {};
        this.build();
    }

    // ---- construction ---------------------------------------------------------

    build() {
        const root = this.root;
        this.status = el('div', { class: 'dbg-status', text: 'Debugger ready' });
        this.btnRun = this.button('CONT', 'Continue / pause (F9)', () => this.gb.dbgToggleRun());
        const bar = el('div', { class: 'dbg-bar' },
            this.btnRun,
            this.button('STEP', 'Step into (F11)', () => this.gb.dbgControl('into')),
            this.button('OVER', 'Step over CALL / RST (F10)', () => this.gb.dbgControl('over')),
            this.button('OUT', 'Step out of the function (Shift+F11)', () => this.gb.dbgControl('out')),
            this.button('FRAME', 'Run to the next frame', () => this.gb.dbgControl('frame')),
            this.button('LINE', 'Run to the next scanline', () => this.gb.dbgControl('line')),
            this.button('RUN TO', 'Run to the selected disassembly line', () => {
                if (this.cursor >= 0) this.gb.dbgControl('to', this.cursor);
                else this.setStatus('Select a disassembly line first');
            }));
        this.tabBar = el('div', { class: 'dbg-tabs', role: 'tablist' });
        this.tabButtons = {};
        this.panes = {};
        for (const [id, label] of TABS) {
            const b = el('button', { class: 'dbg-tab', role: 'tab', text: label, onclick: () => this.showTab(id) });
            this.tabButtons[id] = b;
            this.tabBar.appendChild(b);
            this.panes[id] = el('div', { class: 'dbg-pane', role: 'tabpanel' });
        }
        this.buildCpu(this.panes.cpu);
        this.buildMem(this.panes.mem);
        this.buildVideo(this.panes.video);
        this.buildBrk(this.panes.brk);
        this.buildTrace(this.panes.trace);
        root.appendChild(bar);
        root.appendChild(this.status);
        root.appendChild(this.tabBar);
        for (const [id] of TABS) root.appendChild(this.panes[id]);
        this.showTab('cpu');
    }

    button(text, title, fn) {
        return el('button', { class: 'sys-btn dbg-btn', text, title, onclick: fn });
    }

    input(size, onchange, extra) {
        const i = el('input', Object.assign({ class: 'dbg-in', type: 'text', size: String(size), spellcheck: 'false', autocomplete: 'off' }, extra || {}));
        if (onchange) i.addEventListener('change', () => onchange(i));
        return i;
    }

    buildCpu(p) {
        // Registers
        this.regInputs = {};
        const regs = el('div', { class: 'dbg-regs' });
        for (const name of ['AF', 'BC', 'DE', 'HL', 'SP', 'PC']) {
            const i = this.input(4, (inp) => {
                const v = parseNumber(inp.value);
                if (!isNaN(v)) { this.dbg.setRegister(name, v); this.gb.dbgChanged(); } else this.dirty = true;
                this.refresh(true);
            });
            this.regInputs[name] = i;
            regs.appendChild(el('label', { class: 'dbg-reg' }, name, i));
        }
        this.flagBoxes = {};
        const flags = el('div', { class: 'dbg-flags' });
        for (const [n, m] of [['Z', 0x80], ['N', 0x40], ['H', 0x20], ['C', 0x10]]) {
            const cb = el('input', { type: 'checkbox' });
            cb.addEventListener('change', () => { const c = this.gb.cpu; c.f = cb.checked ? (c.f | m) : (c.f & ~m); this.gb.dbgChanged(); this.refresh(true); });
            this.flagBoxes[n] = cb;
            flags.appendChild(el('label', { class: 'dbg-flag' }, cb, n));
        }
        this.imeBox = el('input', { type: 'checkbox' });
        this.imeBox.addEventListener('change', () => { this.gb.cpu.ime = this.imeBox.checked; this.gb.dbgChanged(); this.refresh(true); });
        flags.appendChild(el('label', { class: 'dbg-flag' }, this.imeBox, 'IME'));
        this.haltText = el('span', { class: 'dbg-dim' });
        flags.appendChild(this.haltText);
        // Interrupts, timers, LCD
        this.ieInput = this.input(2, (i) => { const v = parseNumber(i.value); if (!isNaN(v)) this.gb.mmu.ie = v & 0xFF; this.refresh(true); });
        this.ifInput = this.input(2, (i) => { const v = parseNumber(i.value); if (!isNaN(v)) this.gb.mmu.io[0x0F] = v & 0x1F; this.refresh(true); });
        this.irqText = el('span', { class: 'dbg-dim' });
        const irq = el('div', { class: 'dbg-row' }, el('label', null, 'IE ', this.ieInput), el('label', null, ' IF ', this.ifInput), this.irqText);
        this.timerText = el('pre', { class: 'dbg-pre' });
        this.lcdText = el('pre', { class: 'dbg-pre' });
        // Disassembly
        this.disasmGo = this.input(5, (i) => {
            const v = parseNumber(i.value);
            if (i.value.trim() === '') this.disasmFrom = -1; else if (!isNaN(v)) { this.disasmFrom = v & 0xFFFF; this.cursor = this.disasmFrom; }
            this.refresh(true);
        }, { placeholder: 'PC', title: 'Disassemble from this address (empty = follow PC)' });
        const dTools = el('div', { class: 'dbg-row' }, el('label', null, 'GOTO ', this.disasmGo),
            this.button('BP', 'Toggle a breakpoint on the selected line (double click a line too)', () => this.toggleCursorBp()));
        this.disasmEl = el('div', { class: 'dbg-disasm' });
        this.disasmLines = [];
        for (let i = 0; i < 19; i++) {
            const line = el('div', { class: 'dbg-line' });
            line.addEventListener('click', () => { if (line._addr !== undefined) { this.cursor = line._addr; this.refresh(true); } });
            line.addEventListener('dblclick', () => { if (line._addr !== undefined) { this.dbg.toggleBreakpointAt(line._addr); this.refresh(true); this.refreshBrk(); } });
            this.disasmLines.push(line);
            this.disasmEl.appendChild(line);
        }
        this.stackText = el('pre', { class: 'dbg-pre' });
        p.appendChild(regs);
        p.appendChild(flags);
        p.appendChild(irq);
        p.appendChild(dTools);
        p.appendChild(this.disasmEl);
        p.appendChild(el('div', { class: 'dbg-cols' }, this.stackText, el('div', null, this.timerText, this.lcdText)));
    }

    buildMem(p) {
        const regionBar = el('div', { class: 'dbg-row dbg-wrap' });
        this.regionButtons = {};
        for (const r of REGIONS) {
            const b = el('button', { class: 'dbg-tab dbg-small', text: r.label, onclick: () => { this.memRegion = r.id; this.memBase = r.start & 0xFFF0; this.refresh(true); } });
            this.regionButtons[r.id] = b;
            regionBar.appendChild(b);
        }
        this.memGo = this.input(5, (i) => {
            const v = parseNumber(i.value);
            if (!isNaN(v)) { this.memBase = v & 0xFFF0; this.memSel = v & 0xFFFF; this.memRegion = ''; }
            this.refresh(true);
        }, { placeholder: 'ADDR' });
        const nav = el('div', { class: 'dbg-row' }, el('label', null, 'GO ', this.memGo),
            this.button('<', 'Previous page', () => { this.memBase = (this.memBase - 256) & 0xFFF0; this.refresh(true); }),
            this.button('>', 'Next page', () => { this.memBase = (this.memBase + 256) & 0xFFF0; this.refresh(true); }),
            this.button('SP', 'Show the stack', () => { this.memBase = this.gb.cpu.sp & 0xFFF0; this.refresh(true); }),
            this.button('HL', 'Show HL', () => { this.memBase = this.gb.cpu.getHL() & 0xFFF0; this.refresh(true); }));
        this.memRows = [];
        const grid = el('div', { class: 'dbg-mem' });
        for (let r = 0; r < 16; r++) {
            const row = { addr: el('span', { class: 'dbg-maddr' }), bytes: [], ascii: el('span', { class: 'dbg-mascii' }) };
            const line = el('div', { class: 'dbg-mrow' }, row.addr);
            for (let c = 0; c < 16; c++) {
                const s = el('span', { class: 'dbg-mb' });
                s.addEventListener('click', () => { if (s._addr !== undefined) { this.memSel = s._addr; this.memAddrIn.value = hex(s._addr, 4); this.memValIn.value = hex(peek(this.gb.mmu, s._addr)); this.refresh(true); } });
                row.bytes.push(s);
                line.appendChild(s);
            }
            line.appendChild(row.ascii);
            this.memRows.push(row);
            grid.appendChild(line);
        }
        this.memAddrIn = this.input(5, null, { placeholder: 'ADDR' });
        this.memValIn = this.input(2, null, { placeholder: 'VAL' });
        const setByte = () => {
            const a = parseNumber(this.memAddrIn.value), v = parseNumber(this.memValIn.value);
            if (isNaN(a) || isNaN(v)) { this.setStatus('Bad address or value'); return; }
            poke(this.gb.mmu, a, v);
            this.gb.dbgChanged();
            this.refresh(true);
        };
        this.memValIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') setByte(); });
        const edit = el('div', { class: 'dbg-row' }, this.memAddrIn, '=', this.memValIn, this.button('SET', 'Write the byte (I/O goes through the bus, ROM is patched in place)', setByte),
            this.button('WATCH', 'Add a write watchpoint on this address', () => {
                const a = parseNumber(this.memAddrIn.value);
                if (!isNaN(a)) { this.dbg.addWatchpoint(a, a, { read: false, write: true }); this.refreshBrk(); this.setStatus('Write watch on ' + hex(a, 4)); }
            }));
        p.appendChild(regionBar);
        p.appendChild(nav);
        p.appendChild(grid);
        p.appendChild(edit);
    }

    canvas(id, w, h, scale) {
        const c = el('canvas', { class: 'dbg-canvas', width: String(w), height: String(h) });
        c.style.width = (w * scale) + 'px';
        c.style.height = (h * scale) + 'px';
        this.canvases[id] = c;
        return c;
    }

    buildVideo(p) {
        const bar = el('div', { class: 'dbg-row dbg-wrap' });
        this.videoButtons = {};
        this.videoPanes = {};
        for (const [id, label] of VIDEO_VIEWS) {
            const b = el('button', { class: 'dbg-tab dbg-small', text: label, onclick: () => { this.videoView = id; this.refresh(true); } });
            this.videoButtons[id] = b;
            bar.appendChild(b);
            this.videoPanes[id] = el('div', { class: 'dbg-vpane' });
        }
        p.appendChild(bar);
        // tiles
        this.tilePal = el('select', { class: 'dbg-in', title: 'Palette used to draw the tiles' });
        const opts = [['bg', 'BG pal 0']];
        for (let i = 1; i < 8; i++) opts.push(['bg' + i, 'BG pal ' + i]);
        for (let i = 0; i < 8; i++) opts.push(['obj' + i, 'OBJ pal ' + i]);
        for (const [v, t] of opts) this.tilePal.appendChild(el('option', { value: v, text: t }));
        this.tilePal.addEventListener('change', () => this.refresh(true));
        this.tileInfo = el('span', { class: 'dbg-dim' });
        this.videoPanes.tiles.appendChild(el('div', { class: 'dbg-row' }, this.tilePal, this.tileInfo));
        this.videoPanes.tiles.appendChild(el('div', { class: 'dbg-row dbg-wrap' }, this.canvas('tiles0', 128, 192, 2), this.canvas('tiles1', 128, 192, 2)));
        // maps
        this.bgMapSel = el('select', { class: 'dbg-in' }, el('option', { value: 'auto', text: 'map: LCDC' }), el('option', { value: '9800', text: 'map: 9800' }), el('option', { value: '9C00', text: 'map: 9C00' }));
        this.bgMapSel.addEventListener('change', () => this.refresh(true));
        this.bgInfo = el('span', { class: 'dbg-dim' });
        this.videoPanes.bg.appendChild(el('div', { class: 'dbg-row' }, this.bgMapSel, this.bgInfo));
        this.videoPanes.bg.appendChild(this.canvas('bg', 256, 256, 1));
        this.winMapSel = el('select', { class: 'dbg-in' }, el('option', { value: 'auto', text: 'map: LCDC' }), el('option', { value: '9800', text: 'map: 9800' }), el('option', { value: '9C00', text: 'map: 9C00' }));
        this.winMapSel.addEventListener('change', () => this.refresh(true));
        this.winInfo = el('span', { class: 'dbg-dim' });
        this.videoPanes.win.appendChild(el('div', { class: 'dbg-row' }, this.winMapSel, this.winInfo));
        this.videoPanes.win.appendChild(this.canvas('win', 256, 256, 1));
        // sprites
        this.oamText = el('pre', { class: 'dbg-pre dbg-oam' });
        this.videoPanes.oam.appendChild(this.canvas('oam', 80, 64, 3));
        this.videoPanes.oam.appendChild(this.oamText);
        // palettes
        this.palEl = el('div', { class: 'dbg-pal' });
        this.palSwatches = [];
        const addPal = (label, count) => {
            const row = el('div', { class: 'dbg-palrow' }, el('span', { class: 'dbg-palname', text: label }));
            const sw = [];
            for (let i = 0; i < count; i++) { const s = el('span', { class: 'dbg-sw' }); sw.push(s); row.appendChild(s); }
            this.palEl.appendChild(row);
            return sw;
        };
        this.palDmg = [addPal('BGP', 4), addPal('OBP0', 4), addPal('OBP1', 4)];
        this.palCgbBg = []; this.palCgbObj = [];
        for (let i = 0; i < 8; i++) this.palCgbBg.push(addPal('BG' + i, 4));
        for (let i = 0; i < 8; i++) this.palCgbObj.push(addPal('OBJ' + i, 4));
        this.palCgbRows = [...this.palEl.children].slice(3);
        this.videoPanes.pal.appendChild(this.palEl);
        for (const [id] of VIDEO_VIEWS) p.appendChild(this.videoPanes[id]);
    }

    buildBrk(p) {
        this.bpAddr = this.input(5, null, { placeholder: 'ADDR' });
        this.bpBank = this.input(3, null, { placeholder: 'BANK', title: 'Optional ROM bank' });
        this.bpCond = this.input(14, null, { placeholder: 'cond e.g. A==0x12', title: 'A==0x12, HL>=0xC000, zf && [HL]==0' });
        const addBp = () => {
            const a = parseNumber(this.bpAddr.value);
            if (isNaN(a)) { this.setStatus('Bad breakpoint address'); return; }
            const bank = this.bpBank.value.trim() === '' ? -1 : parseNumber(this.bpBank.value);
            try { this.dbg.addBreakpoint(a, { bank: isNaN(bank) ? -1 : bank, cond: this.bpCond.value.trim() }); this.setStatus('Breakpoint added at ' + hex(a, 4)); } catch (e) { this.setStatus('Condition: ' + e.message); }
            this.refreshBrk(); this.refresh(true);
        };
        this.wpStart = this.input(5, null, { placeholder: 'START' });
        this.wpEnd = this.input(5, null, { placeholder: 'END' });
        this.wpRead = el('input', { type: 'checkbox' });
        this.wpWrite = el('input', { type: 'checkbox', checked: 'checked' });
        this.wpWrite.checked = true;
        this.wpCond = this.input(14, null, { placeholder: 'cond', title: 'Evaluated at the access, mid-instruction' });
        const addWp = () => {
            const s = parseNumber(this.wpStart.value);
            const e = this.wpEnd.value.trim() === '' ? s : parseNumber(this.wpEnd.value);
            if (isNaN(s) || isNaN(e)) { this.setStatus('Bad watchpoint range'); return; }
            try { this.dbg.addWatchpoint(s, e, { read: this.wpRead.checked, write: this.wpWrite.checked, cond: this.wpCond.value.trim() }); this.setStatus('Watchpoint added'); } catch (err) { this.setStatus(err.message); }
            this.refreshBrk();
        };
        p.appendChild(el('div', { class: 'dbg-sub', text: 'PC BREAKPOINT' }));
        p.appendChild(el('div', { class: 'dbg-row dbg-wrap' }, this.bpAddr, this.bpBank, this.bpCond, this.button('ADD', 'Add breakpoint', addBp)));
        p.appendChild(el('div', { class: 'dbg-sub', text: 'WATCHPOINT' }));
        p.appendChild(el('div', { class: 'dbg-row dbg-wrap' }, this.wpStart, this.wpEnd, el('label', null, this.wpRead, 'R'), el('label', null, this.wpWrite, 'W'), this.wpCond, this.button('ADD', 'Add watchpoint', addWp)));
        this.brkList = el('div', { class: 'dbg-list' });
        p.appendChild(this.brkList);
        p.appendChild(el('div', { class: 'dbg-row' }, this.button('DELETE ALL', 'Remove every breakpoint and watchpoint', () => { this.dbg.clearAll(); this.refreshBrk(); this.refresh(true); })));
    }

    buildTrace(p) {
        this.traceBox = el('input', { type: 'checkbox' });
        this.traceBox.checked = true;
        this.traceBox.addEventListener('change', () => { this.dbg.traceOn = this.traceBox.checked; });
        this.traceCount = this.input(4, null, { value: '200', title: 'Number of lines shown / copied' });
        this.traceCount.value = '200';
        this.traceText = el('textarea', { class: 'dbg-trace', readonly: 'readonly', rows: '12', spellcheck: 'false' });
        this.traceCopy = this.button('COPY', 'Copy the shown trace', () => this.copyTrace());
        p.appendChild(el('div', { class: 'dbg-row dbg-wrap' }, el('label', null, this.traceBox, 'record'),
            el('label', null, 'last ', this.traceCount), this.button('REFRESH', 'Reload the trace', () => this.refreshTrace()),
            this.button('CLEAR', 'Empty the trace buffer', () => { this.dbg.clearTrace(); this.refreshTrace(); }), this.traceCopy));
        p.appendChild(this.traceText);
    }

    // ---- behaviour ---------------------------------------------------------------

    setStatus(text) { this.status.textContent = text; }

    showTab(id) {
        this.tab = id;
        for (const [t] of TABS) {
            this.panes[t].style.display = t === id ? 'block' : 'none';
            this.tabButtons[t].classList.toggle('active', t === id);
            this.tabButtons[t].setAttribute('aria-selected', t === id ? 'true' : 'false');
        }
        this.refresh(true);
    }

    toggleCursorBp() {
        if (this.cursor < 0) { this.setStatus('Select a disassembly line first'); return; }
        const on = this.dbg.toggleBreakpointAt(this.cursor);
        this.setStatus((on ? 'Breakpoint set at ' : 'Breakpoint removed at ') + hex(this.cursor, 4));
        this.refreshBrk(); this.refresh(true);
    }

    async copyTrace() {
        const text = this.dbg.traceText(Math.max(1, parseInt(this.traceCount.value, 10) || 200));
        let ok = false;
        try { if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); ok = true; } } catch (e) { ok = false; }
        if (!ok) { this.traceText.value = text; this.traceText.select(); ok = document.execCommand('copy'); }
        this.traceCopy.textContent = ok ? 'COPIED!' : 'FAILED';
        setTimeout(() => { this.traceCopy.textContent = 'COPY'; }, 1000);
    }

    /** Starts / stops the 10 Hz refresh (panel open / closed). */
    setOpen(open) {
        if (open && this.timer === null) {
            this.timer = setInterval(() => this.tick(), REFRESH_MS);
            this.refresh(true);
        } else if (!open && this.timer !== null) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }

    tick() {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        if (this.gb.running || this.dirty) this.refresh(false);
    }

    refresh(force) {
        this.dirty = false;
        const running = !!this.gb.running;
        this.btnRun.textContent = running ? 'PAUSE' : 'CONT';
        if (!this.gb.romLoaded) return;
        if (this.tab === 'cpu') this.refreshCpu(running);
        else if (this.tab === 'mem') this.refreshMem();
        else if (this.tab === 'video') this.refreshVideo();
        else if (this.tab === 'brk') this.refreshBrk();
        else if (this.tab === 'trace' && (force || running)) this.refreshTrace();
    }

    setIf(input, text) { if (document.activeElement !== input) input.value = text; }

    refreshCpu(running) {
        const gb = this.gb, c = gb.cpu, m = gb.mmu, p = gb.ppu, io = gb.io;
        const vals = { AF: c.getAF(), BC: c.getBC(), DE: c.getDE(), HL: c.getHL(), SP: c.sp, PC: c.pc };
        for (const k of Object.keys(vals)) { this.setIf(this.regInputs[k], hex(vals[k], 4)); this.regInputs[k].disabled = running; }
        for (const [n, mk] of [['Z', 0x80], ['N', 0x40], ['H', 0x20], ['C', 0x10]]) { this.flagBoxes[n].checked = (c.f & mk) !== 0; this.flagBoxes[n].disabled = running; }
        this.imeBox.checked = !!c.ime; this.imeBox.disabled = running;
        this.haltText.textContent = (c.halted ? ' HALT' : '') + (c.locked ? ' LOCKED' : '') + (c.eiPending ? ' EI-PENDING' : '');
        const ie = m.ie, iff = m.io[0x0F] & 0x1F;
        this.setIf(this.ieInput, hex(ie)); this.setIf(this.ifInput, hex(iff));
        this.ieInput.disabled = this.ifInput.disabled = running;
        this.irqText.textContent = ` IE:${irqFlags(ie)}  IF:${irqFlags(iff)}`;
        const tac = io.tac & 7;
        this.timerText.textContent = `DIV ${hex(io.divCounter >> 8)}  TIMA ${hex(io.tima)}  TMA ${hex(io.tma)}  TAC ${hex(tac)} (${tac & 4 ? [4096, 262144, 65536, 16384][tac & 3] + ' Hz' : 'off'})\nSB ${hex(io.sb)}  SC ${hex(io.sc)}  speed ${io.doubleSpeed ? 'double' : 'normal'}  ROM bank ${m.romBank}  RAM bank ${m.ramBank}`;
        this.lcdText.textContent = `LCDC ${hex(p.lcdc)} ${lcdcFlags(p.lcdc)}\nSTAT ${hex(p.stat | 0x80)} ${statFlags(p.stat)}  mode ${p.mode}\nLY ${p.ly}  LYC ${p.lyc}  SCX ${p.scx}  SCY ${p.scy}  WX ${p.wx}  WY ${p.wy}  winLine ${p.windowLine}`;
        // disassembly
        const center = this.disasmFrom >= 0 ? this.disasmFrom : c.pc;
        const lines = this.dbg.disasmWindow(center, this.disasmFrom >= 0 ? 2 : 6, this.disasmFrom >= 0 ? 16 : 12);
        for (let i = 0; i < this.disasmLines.length; i++) {
            const e = this.disasmLines[i], d = lines[i];
            if (!d) { e.textContent = ''; e._addr = undefined; continue; }
            const isPc = d.addr === c.pc, bp = this.dbg.hasBreakpointAt(d.addr);
            e._addr = d.addr;
            e.className = 'dbg-line' + (isPc ? ' pc' : '') + (d.addr === this.cursor ? ' cur' : '') + (bp ? ' bp' : '');
            const where = (d.bank >= 0 ? hex(d.bank) + ':' : '  ') + hex(d.addr, 4);
            e.textContent = `${isPc ? '>' : ' '}${bp ? '*' : ' '}${where}  ${d.bytes.map((b) => hex(b)).join(' ').padEnd(8)} ${d.text}`;
        }
        // stack
        let s = 'STACK\n';
        for (const w of this.dbg.stackWords(8)) s += `${hex(w.addr, 4)}: ${hex(w.value, 4)}${w.call ? ' <-ret' : ''}\n`;
        this.stackText.textContent = s;
    }

    refreshMem() {
        const m = this.gb.mmu;
        for (const r of REGIONS) this.regionButtons[r.id].classList.toggle('active', r.id === this.memRegion);
        for (let r = 0; r < 16; r++) {
            const row = this.memRows[r], base = (this.memBase + r * 16) & 0xFFFF;
            row.addr.textContent = hex(base, 4);
            let ascii = '';
            for (let c = 0; c < 16; c++) {
                const a = (base + c) & 0xFFFF, v = peek(m, a), s = row.bytes[c];
                s._addr = a;
                const t = hex(v);
                if (s.textContent !== t) s.textContent = t;
                s.className = 'dbg-mb' + (a === this.memSel ? ' sel' : '');
                ascii += v >= 32 && v < 127 ? String.fromCharCode(v) : '.';
            }
            row.ascii.textContent = ascii;
        }
    }

    draw(id, w, h, pixels, overlay) {
        const cv = this.canvases[id];
        const ctx = cv.getContext('2d');
        if (!ctx) return;
        let img = cv._img;
        if (!img) { img = cv._img = ctx.createImageData(w, h); cv._u32 = new Uint32Array(img.data.buffer); }
        cv._u32.set(pixels);
        ctx.putImageData(img, 0, 0);
        if (overlay) overlay(ctx);
    }

    refreshVideo() {
        const gb = this.gb, m = gb.mmu, p = gb.ppu;
        for (const [id] of VIDEO_VIEWS) {
            this.videoPanes[id].style.display = id === this.videoView ? 'block' : 'none';
            this.videoButtons[id].classList.toggle('active', id === this.videoView);
        }
        const cgb = !!m.cgbMode;
        switch (this.videoView) {
            case 'tiles': {
                const sel = this.tilePal.value;
                const kind = sel.startsWith('obj') ? 'obj' : 'bg';
                const idx = cgb ? parseInt(sel.replace(/\D/g, '') || '0', 10) : 0;
                const pal = cgb ? viewPalette(m, p, kind, idx) : viewPalette(m, p, kind === 'obj' ? (idx === 1 ? 'obj1' : 'obj0') : 'bg', 0);
                this.draw('tiles0', 128, 192, renderTiles(m, 0, pal));
                this.canvases.tiles1.style.display = cgb ? '' : 'none';
                if (cgb) this.draw('tiles1', 128, 192, renderTiles(m, 1, pal));
                this.tileInfo.textContent = cgb ? 'bank 0 / bank 1' : 'DMG: obj palette 0 / 1 = OBJ pal 0 / 1';
                break;
            }
            case 'bg': {
                const sel = this.bgMapSel.value;
                const base = sel === 'auto' ? ((p.lcdc & 8) ? 0x9C00 : 0x9800) : parseInt(sel, 16);
                const unsigned = (p.lcdc & 0x10) !== 0;
                this.draw('bg', 256, 256, renderMap(m, p, base, unsigned), (ctx) => {
                    ctx.strokeStyle = '#ff2040'; ctx.lineWidth = 1;
                    const x = p.scx, y = p.scy;
                    for (const [ox, oy] of [[0, 0], [-256, 0], [0, -256], [-256, -256]]) ctx.strokeRect(x + ox + 0.5, y + oy + 0.5, 159, 143);
                });
                this.bgInfo.textContent = `${hex(base, 4)} tiles ${unsigned ? '8000' : '8800'}  SCX ${p.scx} SCY ${p.scy}`;
                break;
            }
            case 'win': {
                const sel = this.winMapSel.value;
                const base = sel === 'auto' ? ((p.lcdc & 0x40) ? 0x9C00 : 0x9800) : parseInt(sel, 16);
                const unsigned = (p.lcdc & 0x10) !== 0;
                this.draw('win', 256, 256, renderMap(m, p, base, unsigned), (ctx) => {
                    ctx.strokeStyle = '#ff2040'; ctx.lineWidth = 1;
                    const w = Math.max(0, 160 - (p.wx - 7)), h = Math.max(0, 144 - p.wy);
                    ctx.strokeRect(0.5, 0.5, Math.min(w, 256) - 1, Math.min(h, 256) - 1);
                });
                this.winInfo.textContent = `${hex(base, 4)} window ${(p.lcdc & 0x20) ? 'on' : 'off'}  WX ${p.wx} WY ${p.wy}`;
                break;
            }
            case 'oam': {
                this.draw('oam', 80, 64, renderSprites(m, p));
                let s = ' #  Y   X   TILE ATTR  FLAGS\n';
                for (const e of oamEntries(m)) {
                    s += `${String(e.index).padStart(2)} ${String(e.y).padStart(4)} ${String(e.x).padStart(4)}  ${hex(e.tile)}   ${hex(e.attr)}  ${e.visible ? 'vis' : '   '}${e.behind ? ' BG' : '   '}${e.xflip ? ' X' : '  '}${e.yflip ? ' Y' : '  '} pal${e.pal}${cgb ? ' vb' + e.bank : ''}\n`;
                }
                this.oamText.textContent = s;
                break;
            }
            case 'pal': {
                const css = (v) => '#' + (v & 0xFF).toString(16).padStart(2, '0') + ((v >> 8) & 0xFF).toString(16).padStart(2, '0') + ((v >> 16) & 0xFF).toString(16).padStart(2, '0');
                const px = (v) => { const u = v >>> 0; return LITTLE_ENDIAN ? css(u) : css(((u >>> 24) & 0xFF) | (((u >>> 16) & 0xFF) << 8) | (((u >>> 8) & 0xFF) << 16)); };
                const regs = [p.bgp, p.obp0, p.obp1];
                for (let r = 0; r < 3; r++) {
                    const pal = r === 0 ? p.dmgBg32 : p.dmgObj32.subarray((r - 1) * 4, r * 4);
                    for (let i = 0; i < 4; i++) { this.palDmg[r][i].style.background = px(pal[i]); this.palDmg[r][i].title = `shade ${(regs[r] >> (i * 2)) & 3}`; this.palDmg[r][i].textContent = String((regs[r] >> (i * 2)) & 3); }
                }
                for (const row of this.palCgbRows) row.style.display = cgb || m.cgbHardware ? '' : 'none';
                for (let pi = 0; pi < 8; pi++) {
                    for (let i = 0; i < 4; i++) {
                        const bgRaw = p.cgbBgPal[(pi * 4 + i) * 2] | (p.cgbBgPal[(pi * 4 + i) * 2 + 1] << 8);
                        const obRaw = p.cgbObjPal[(pi * 4 + i) * 2] | (p.cgbObjPal[(pi * 4 + i) * 2 + 1] << 8);
                        this.palCgbBg[pi][i].style.background = px(p.cgbBg32[pi * 4 + i]); this.palCgbBg[pi][i].title = hex(bgRaw, 4);
                        this.palCgbObj[pi][i].style.background = px(p.cgbObj32[pi * 4 + i]); this.palCgbObj[pi][i].title = hex(obRaw, 4);
                    }
                }
                break;
            }
        }
    }

    refreshBrk() {
        const list = this.brkList;
        if (!list) return;
        while (list.firstChild) list.removeChild(list.firstChild);
        const row = (item, label) => {
            const cb = el('input', { type: 'checkbox' });
            cb.checked = item.enabled;
            cb.addEventListener('change', () => { this.dbg.setEnabled(item.id, cb.checked); this.refresh(true); });
            list.appendChild(el('div', { class: 'dbg-brow' }, cb,
                el('span', { class: 'dbg-bdesc', text: label }),
                el('span', { class: 'dbg-dim', text: item.hits ? ' x' + item.hits : '' }),
                el('button', { class: 'sys-btn dbg-btn dbg-small', text: 'DEL', title: 'Delete', onclick: () => { this.dbg.remove(item.id); this.refreshBrk(); this.refresh(true); } })));
        };
        for (const b of this.dbg.breakpoints) row(b, `PC ${b.bank >= 0 ? hex(b.bank) + ':' : ''}${hex(b.addr, 4)}${b.cond ? '  if ' + b.cond : ''}`);
        for (const w of this.dbg.watchpoints) row(w, `${w.read ? 'R' : ''}${w.write ? 'W' : ''} ${hex(w.start, 4)}${w.end !== w.start ? '-' + hex(w.end, 4) : ''}${w.cond ? '  if ' + w.cond : ''}`);
        if (!this.dbg.breakpoints.length && !this.dbg.watchpoints.length) list.appendChild(el('div', { class: 'dbg-dim', text: 'No breakpoints. Double click a disassembly line to add one.' }));
    }

    refreshTrace() {
        const n = Math.max(1, parseInt(this.traceCount.value, 10) || 200);
        this.traceText.value = this.dbg.traceText(n);
        this.traceText.scrollTop = this.traceText.scrollHeight;
    }

    onRomLoaded() {
        this.cursor = -1;
        this.disasmFrom = -1;
        this.refreshBrk();
        this.refresh(true);
    }
}

return { instrLength, disassemble, peek, poke, REGIONS, romBankAt, compileCondition, parseNumber, Debugger, packRgb, viewPalette, renderTiles, renderMap, renderSprites, oamEntries, lcdcFlags, statFlags, irqFlags, DebuggerUI };
})();

// ---- js/main.js ----
__modules["main"] = (function () {
const { CPU } = __modules["cpu"];
const { MMU } = __modules["mmu"];
const { PPU } = __modules["ppu"];
const { APU } = __modules["apu"];
const { IO } = __modules["io"];
const { SGB, SGB_CLOCK_RATIO } = __modules["sgb"];
const { Utils } = __modules["utils"];
const { StateStore } = __modules["storage"];
const { RecentRoms } = __modules["recent"];
const { RewindBuffer } = __modules["rewind"];
const { CheatSet, parseCheat } = __modules["cheats"];
const { Settings, ACTIONS, PAD_ACTIONS, ACTION_LABELS, keyToken, keyLabel, padLabel } = __modules["settings"];
// SGB / colour
const { DMG_PALETTES, COLOR_CORRECTION_LABELS } = __modules["settings"];
// DEBUGGER
const { Debugger, DebuggerUI } = __modules["debugger"];
// LINK
const { LinkPort, BroadcastTransport, createRtcHost, createRtcGuest, DEFAULT_STUN_URL } = __modules["link"];
// PRINTER
const { GBPrinter, pageToRGBA } = __modules["printer"];
// Hardware options (PPU accuracy, SGB default border)
const { PPU_ACCURACY_MODES, SGB_DEFAULT_BORDER_MODES, SGB_MODELS } = __modules["settings"];

const SLOT_COUNT = 4;
const THUMB_W = 80;
const THUMB_H = 72;
const REWIND_INTERVAL = 4;       // emulated frames between rewind snapshots (~15 per second)
const REWIND_MAX_SNAPSHOTS = 600; // ~40 s of history
const REWIND_EVERY = 2;          // one snapshot restored per 2 display frames: ~2x real time backwards
const FRAME_SECONDS = 70224 / 4194304;
const CHEAT_ROWS = 10;           // rows in the CHEATS list (index.html)
const ICE_ROWS = 4;              // rows in the ICE server list (index.html)
const BOOT_ROM_KEY = 'bootrom:user'; // IndexedDB key of the user's boot ROM (never shipped, never fetched)
const PRINTER_STRIPS = 8;        // strips kept on the printer paper
const PRINTER_GAP = 8;           // blank pixels between two strips on the paper
const RUMBLE_PULSE_MS = 250;     // length of one vibration effect; renewed while the motor stays on
const IGNORED_BIND_KEYS =new Set(['Control', 'Alt', 'Meta', 'AltGraph', 'OS', 'ContextMenu', 'CapsLock', 'Tab', 'Escape']);

const $ = (id) => document.getElementById(id);

class Gameboy {
    constructor() {
        this.mmu = new MMU();
        this.cpu = new CPU(this.mmu);
        this.ppu = new PPU(this.mmu);
        this.apu = new APU();
        this.sgb = new SGB(this.ppu);
        this.io = new IO(this.cpu, this.mmu, this.sgb);

        this.mmu.attachPPU(this.ppu);
        this.mmu.attachIO(this.io);
        this.mmu.attachAPU(this.apu);
        // The CPU advances PPU, APU, timers/serial and OAM DMA itself, M-cycle by M-cycle;
        // cpu.step() / cpu.idle() return the T-cycles they took and nothing else is stepped.
        this.cpu.attachBus({ ppu: this.ppu, apu: this.apu, io: this.io });

        this.romLoaded = false;
        this.romName = null;
        this.running = false;

        this.lastTime = 0;
        this.frameId = null;
        this.cycleDebt = 0;   // unconsumed cycles carried between loop() calls
        this.sramFrames = 0;  // completed frames since the last battery flush
        this.lastFrameTime = 0; // timestamp of the last completed frame (LCD-off safety)
        this.stateStore = new StateStore();
        this.recents = new RecentRoms(this.stateStore);

        // Cheats of the loaded game (stored per ROM name). mmu.cheats is only set while a Game
        // Genie patch is enabled, so a game without them reads ROM exactly as before.
        this.cheats = new CheatSet();
        this.cheatRam = false;  // an enabled GameShark code exists: written once per frame
        this.cheatWrite = (a, v, b) => this.mmu.cheatWrite(a, v, b); // b: the code's RAM bank

        // The SGB mutes the Game Boy sound (SOUND command); the user's own mute is separate
        this.sgbMuted = false;
        this.sgb.onMute((muted) => { this.sgbMuted = !!muted; this.applyVolume(); });
        // Rumble cartridges and the infrared port (js/mmu.js host hooks; set once, kept across ROMs)
        this.mmu.onRumble((on) => this.rumbleChanged(on));
        this.mmu.irOut((on) => this.irOutChanged(on));

        // Persisted preferences and input bindings (shared with the IO key / gamepad mapping)
        this.settings = new Settings();
        this.io.input.bindings = this.settings.bindings;
        this.io.input.onAction = (action, pressed, source) => this.handleAction(action, pressed, source);

        // Savestate slots (1..SLOT_COUNT); slot 1 is the legacy single slot
        this.slot = 1;

        // Rewind: a ring of recent snapshots, filled from the frame loop
        this.rewindBuf = new RewindBuffer({ maxSnapshots: REWIND_MAX_SNAPSHOTS });
        this.rewindOn = this.settings.get('rewind');
        this.rewinding = false;
        this.rewindSources = new Set();
        this.rewindFrames = 0;
        this.rewindTick = 0;
        this.rewindStats = { captures: 0, totalMs: 0, maxMs: 0 };

        // Menu dialog / key rebinding state
        this.menuOpen = false;
        this.menuResume = false;
        this.capture = null;

        this.debugMode = false;

        // FPS and Turbo
        this.fpsEnabled = false;
        this.turboMode = false;
        this.frameCount = 0;
        this.lastFpsTime = 0;

        // Frame loop slicing (see loop()): a pending continuation is identified by runToken
        this.runToken = 0;
        this.job = null;
        this.yieldChan = null;
        this.yieldFn = null;
        this.accuracyDirty = true; // the PPU accuracy setting is applied between frames
        this.rumbleActive = false;
        this.rumbleLast = 0;
        this.padCount = 1;

        this.bindUI();
        this.bindExtraUI();
        this.bindVideoUI(); // SGB / colour
        this.hardwareInit(); // boot ROM, rumble, extra gamepads (before applySettings: it syncs their UI)
        this.applySettings();
        this.dbgInit(); // DEBUGGER
        this.linkInit(); // LINK
        this.printerInit(); // PRINTER
    }

    bindUI() {
        const fileInput = document.getElementById('rom-file');
        fileInput.addEventListener('change', (e) => this.loadROM(e.target.files[0]));

        document.getElementById('btn-reset').addEventListener('click', () => this.reset());
        document.getElementById('btn-pause').addEventListener('click', () => this.togglePause());

        // Debug Bindings
        document.getElementById('btn-debug').addEventListener('click', () => this.toggleDebug());
        const btnStep = document.getElementById('btn-step');
        if (btnStep) {
            btnStep.addEventListener('click', () => this.step());
        }
        document.getElementById('btn-copy').addEventListener('click', () => this.copyDebugLog());

        document.getElementById('btn-save').addEventListener('click', async () => {
            const btn = document.getElementById('btn-save');
            const ok = await this.saveState();
            btn.textContent = ok ? "SAVED!" : "FAILED";
            setTimeout(() => btn.textContent = "SAVE STATE", 1000);
        });

        document.getElementById('btn-load').addEventListener('click', async () => {
            if (await this.loadState()) {
                document.getElementById('btn-load').textContent = "LOADED!";
                setTimeout(() => document.getElementById('btn-load').textContent = "LOAD STATE", 1000);
            } else {
                document.getElementById('btn-load').textContent = "NO STATE";
                setTimeout(() => document.getElementById('btn-load').textContent = "LOAD STATE", 1000);
            }
        });

        const btnTurbo = document.getElementById('btn-turbo');
        if (btnTurbo) {
            btnTurbo.addEventListener('click', () => {
                this.toggleTurbo();
            });
        }

        // Turbo / rewind / pause / quick save keys come from the bindings (io.input.onAction)

        const mobileFileInput = document.getElementById('mobile-rom-file');
        if (mobileFileInput) {
            mobileFileInput.addEventListener('change', (e) => this.loadROM(e.target.files[0]));
        }

        const btnSaveMobile = document.getElementById('btn-save-mobile');
        if (btnSaveMobile) {
            btnSaveMobile.addEventListener('click', async () => {
                const ok = await this.saveState();
                btnSaveMobile.textContent = ok ? "SAVED!" : "FAILED";
                setTimeout(() => btnSaveMobile.textContent = "SAVE", 1000);
            });
        }

        const btnLoadMobile = document.getElementById('btn-load-mobile');
        if (btnLoadMobile) {
            btnLoadMobile.addEventListener('click', async () => {
                if (await this.loadState()) {
                    btnLoadMobile.textContent = "LOADED!";
                    setTimeout(() => btnLoadMobile.textContent = "LOAD", 1000);
                } else {
                    btnLoadMobile.textContent = "EMPTY";
                    setTimeout(() => btnLoadMobile.textContent = "LOAD", 1000);
                }
            });
        }

        const btnTurboMobile = document.getElementById('btn-turbo-mobile');
        if (btnTurboMobile) {
            btnTurboMobile.addEventListener('click', () => {
                this.toggleTurbo();
            });
        }

        document.addEventListener('click', () => {
            if (this.apu.ctx && this.apu.ctx.state === 'suspended') {
                this.apu.ctx.resume();
            }
        }, { once: true });

        // Persist battery RAM when the page is going away or being hidden
        window.addEventListener('pagehide', () => this.flushBatteryRam());

        // Drag & drop a ROM file anywhere on the page (works without a web server)
        document.addEventListener('dragover', (e) => e.preventDefault());
        document.addEventListener('drop', (e) => {
            e.preventDefault();
            const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
            if (file) this.loadROM(file);
        });
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') this.flushBatteryRam();
        });
    }

    // ---- Run control -------------------------------------------------------

    // Starts the frame loop. Cancels any pending frame first so there is never more than one loop.
    start() {
        if (this.frameId !== null) cancelAnimationFrame(this.frameId);
        this.runToken++;          // drops a frame continuation still waiting for its slice
        this.job = null;
        this.running = true;
        this.lastTime = 0;
        this.cycleDebt = 0;
        this.lastFpsTime = performance.now();
        this.lastFrameTime = performance.now();
        this.frameCount = 0;
        const btnPause = document.getElementById('btn-pause');
        if (btnPause) btnPause.textContent = "PAUSE";
        this.frameId = requestAnimationFrame((t) => this.loop(t));
        if (this.mmu.rumbleOn) this.rumbleChanged(true); // the motor was on when we paused
    }

    // Stops the frame loop and saves battery RAM.
    stop() {
        this.running = false;
        this.runToken++;
        this.job = null;
        this.rumbleSilence();
        this.flushBatteryRam();
        if (typeof this.apu.flush === 'function') this.apu.flush();
        if (this.frameId !== null) cancelAnimationFrame(this.frameId);
        this.frameId = null;
    }

    // ---- ROM loading -------------------------------------------------------

    // Shared boot path for both loaders.
    bootRom(romData, name) {
        this.flushBatteryRam();          // save the previous game, if any
        this.romName = name;
        this.mmu.sgbModel = this.settings.get('sgbModel'); // the console, read by loadRom
        this.mmu.loadRom(romData);
        this.setupCartSensors();
        this.dbgRomLoaded(); // DEBUGGER
        this.restoreBatteryRam();
        this.loadCheats();
        this.apu.init();
        this.applyVolume();
        this.romLoaded = true;
        this.reset();                    // resets components and starts the loop
        if (typeof this.apu.setSpeed === 'function') this.apu.setSpeed(this.speedFactor());
        document.getElementById('status-text').textContent = "Running: " + name;
    }

    // ---- Cartridge sensors (MBC7 tilt, Pocket Camera) -------------------------

    // Called after every ROM load: connects the host's sensors to carts that have one.
    setupCartSensors() {
        const type = this.mmu.rom ? this.mmu.rom[0x147] : 0;
        this.tiltCart = type === 0x22;
        this.tiltKeys = { left: false, right: false, up: false, down: false };
        this.stopCamera();
        if (type === 0xFC) this.startCamera();
        this.updateTiltPrompt(); // TILT PROMPT (iOS permission button)
        if (this.tiltCart && !this.tiltBound) {
            this.tiltBound = true;
            // Phone / tablet: tilt the device. 45 degrees = 1 g.
            window.addEventListener('deviceorientation', (e) => {
                if (!this.tiltCart || e.gamma == null || e.beta == null) return;
                this.mmu.setTilt(e.gamma / 45, (e.beta - 30) / 45); // held at ~30 degrees is "level"
            });
            // Keyboard: I/J/K/L tilt while held.
            const key = (e, down) => {
                if (!this.tiltCart || this.capture || e.ctrlKey || e.altKey || e.metaKey) return;
                const t = e.target;
                if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
                const dir = { KeyJ: 'left', KeyL: 'right', KeyI: 'up', KeyK: 'down' }[e.code];
                if (!dir) return;
                this.tiltKeys[dir] = down;
                const k = this.tiltKeys;
                this.mmu.setTilt((k.right ? 0.6 : 0) - (k.left ? 0.6 : 0), (k.down ? 0.6 : 0) - (k.up ? 0.6 : 0));
            };
            document.addEventListener('keydown', (e) => key(e, true));
            document.addEventListener('keyup', (e) => key(e, false));
        }
    }

    // ---- TILT PROMPT: iOS grants motion access only after a request made from a tap --------------

    needsMotionPermission() {
        return typeof DeviceOrientationEvent !== 'undefined'
            && typeof DeviceOrientationEvent.requestPermission === 'function';
    }

    // Shows the ENABLE TILT button while an MBC7 cart is loaded and the permission is still due.
    updateTiltPrompt() {
        const btn = document.getElementById('btn-tilt');
        if (!btn) return;
        if (!this.tiltPromptBound) {
            this.tiltPromptBound = true;
            btn.addEventListener('click', () => this.requestTilt());
        }
        const need = !!this.tiltCart && this.needsMotionPermission() && !this.tiltGranted;
        btn.style.display = need ? 'block' : 'none';
        if (need) btn.textContent = 'ENABLE TILT';
    }

    // Must run synchronously inside the tap handler (the browser checks for the user gesture).
    requestTilt() {
        const btn = document.getElementById('btn-tilt');
        if (!this.needsMotionPermission()) return;
        let p;
        try { p = DeviceOrientationEvent.requestPermission(); } catch (e) { p = Promise.reject(e); }
        Promise.resolve(p).then((state) => {
            if (state === 'granted') {
                this.tiltGranted = true;
                if (btn) btn.style.display = 'none';
                document.getElementById('status-text').textContent = 'Tilt enabled: tilt the device to play';
            } else if (btn) {
                btn.textContent = 'TILT DENIED (reset in Safari settings)';
            }
        }, () => { if (btn) btn.textContent = 'TILT UNAVAILABLE'; });
    }

    // ---- DEBUGGER: glue between the Gameboy, js/debugger.js and the panel ------------------------
    // The frame loop calls this.dbg.run() instead of its own instruction loop only while the
    // panel is open (dbg.active); closed, the only cost is one property read per frame.

    dbgInit() {
        this.dbg = new Debugger(this);
        this.dbgUi = null;
        const btn = document.getElementById('btn-debug-mobile');
        if (btn) btn.addEventListener('click', () => this.toggleDebug());
        document.addEventListener('keydown', (e) => this.dbgKey(e));
    }

    dbgRomLoaded() {
        this.dbg.onRomLoaded();
        if (this.dbgUi) this.dbgUi.onRomLoaded();
    }

    // Called at the end of toggleDebug().
    dbgToggled() {
        this.dbg.setActive(this.debugMode);
        if (this.debugMode) {
            if (!this.dbgUi) {
                const root = document.getElementById('dbg-root');
                if (root && typeof root.appendChild === 'function') {
                    try { this.dbgUi = new DebuggerUI(this, root); } catch (e) { console.warn('Debugger UI failed:', e); }
                }
            }
            if (this.dbgUi) { this.dbgUi.setOpen(true); this.dbgUi.setStatus('Paused'); }
        } else if (this.dbgUi) {
            this.dbgUi.setOpen(false);
        }
    }

    // F9 continue / pause, F10 step over, F11 step into, Shift+F11 step out, F6 next frame.
    dbgKey(e) {
        if (!this.dbg.active || !this.romLoaded || this.capture || e.ctrlKey || e.altKey || e.metaKey) return;
        const t = e.target;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
        if (e.key === 'F9') { e.preventDefault(); this.dbgToggleRun(); return; }
        if (this.running) return; // the stepping keys need a paused machine
        if (e.key === 'F10') { e.preventDefault(); this.dbgControl('over'); }
        else if (e.key === 'F11') { e.preventDefault(); this.dbgControl(e.shiftKey ? 'out' : 'into'); }
        else if (e.key === 'F6') { e.preventDefault(); this.dbgControl('frame'); }
    }

    dbgToggleRun() {
        if (!this.romLoaded) return;
        if (this.running) {
            this.togglePause();
            this.dbgAfterStop('Paused');
        } else {
            this.dbg.resume = true;   // do not stop again on the breakpoint we are standing on
            this.togglePause();
            if (this.dbgUi) { this.dbgUi.setStatus('Running'); this.dbgUi.refresh(true); }
        }
    }

    // kind: 'into' | 'over' | 'out' | 'frame' | 'line' | 'to' (arg = address)
    dbgControl(kind, arg) {
        if (!this.romLoaded) return;
        if (this.running) this.stop();
        const btn = document.getElementById('btn-pause');
        if (btn) btn.textContent = 'RESUME';
        const r = this.dbg.control(kind, arg);
        this.dbgAfterStop(r.text);
    }

    // The frame loop stopped on a breakpoint / watchpoint.
    dbgHalt(text) {
        if (this.running) this.stop();
        const btn = document.getElementById('btn-pause');
        if (btn) btn.textContent = 'RESUME';
        this.dbgAfterStop(text);
    }

    dbgAfterStop(text) {
        this.ppu.renderFrame();   // show the picture as far as it got
        this.dbg.suspended = true;  // the log's bus reads must not trigger watchpoints
        try { this.dumpState(); } finally { this.dbg.suspended = false; }
        document.getElementById('status-text').textContent = 'Paused (Debug): ' + text;
        if (this.dbgUi) { this.dbgUi.setStatus(text); this.dbgUi.refresh(true); }
    }

    // The panel changed machine state (register / memory edit).
    dbgChanged() {
        this.dbg.suspended = true;
        try { this.dumpState(); } finally { this.dbg.suspended = false; }
    }

    // Pocket Camera: feed the webcam (if the user allows it) to the cartridge as a 128x112
    // greyscale picture. Without a camera the cartridge falls back to its test pattern.
    startCamera() {
        const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : null;
        if (!md || typeof md.getUserMedia !== 'function') return;
        const W = 128, H = 112;
        md.getUserMedia({ video: { width: 320, height: 240, facingMode: 'user' }, audio: false }).then((stream) => {
            if (!this.mmu.rom || this.mmu.rom[0x147] !== 0xFC) { // another game was loaded meanwhile
                stream.getTracks().forEach((t) => t.stop());
                return;
            }
            const video = document.createElement('video');
            video.muted = true;
            video.playsInline = true;
            video.srcObject = stream;
            const played = video.play();
            if (played && typeof played.catch === 'function') played.catch(() => {});
            const canvas = document.createElement('canvas');
            canvas.width = W; canvas.height = H;
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            const grey = new Uint8Array(W * H);
            this.camera = { stream, video };
            this.mmu.cameraSource = () => {
                const vw = video.videoWidth, vh = video.videoHeight;
                if (!vw || !vh) return null; // no frame yet: test pattern
                // Centre-crop to the sensor's 8:7 shape.
                const sw = Math.min(vw, vh * W / H), sh = sw * H / W;
                ctx.drawImage(video, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, W, H);
                const px = ctx.getImageData(0, 0, W, H).data;
                for (let i = 0, j = 0; i < grey.length; i++, j += 4) {
                    grey[i] = (px[j] * 77 + px[j + 1] * 150 + px[j + 2] * 29) >> 8;
                }
                return grey;
            };
        }).catch((e) => console.warn('Camera not available, using the test pattern:', e && e.name));
    }

    stopCamera() {
        this.mmu.cameraSource = null;
        if (this.camera) {
            this.camera.stream.getTracks().forEach((t) => t.stop());
            this.camera = null;
        }
    }

    async loadROMFromUrl(url) {
        try {
            document.getElementById('status-text').textContent = "Fetching: " + url;
            const response = await fetch(url);
            if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
            const arrayBuffer = await response.arrayBuffer();
            const romData = new Uint8Array(arrayBuffer);

            await this.bootRomReady; // the stored boot ROM (if any) is installed before the game starts
            this.bootRom(romData, url.split('/').pop() || "unknown_rom");
            console.log("Loaded ROM from URL:", url);
        } catch (e) {
            console.error("Failed to load ROM from URL:", e);
            document.getElementById('status-text').textContent = location.protocol === 'file:'
                ? "No web server: use Load ROM or drop a ROM file here"
                : "Load Failed: " + url;
        }
    }

    async loadROM(file) {
        if (!file) return;

        try {
            const arrayBuffer = await file.arrayBuffer();
            const romData = new Uint8Array(arrayBuffer);
            await this.bootRomReady;
            this.bootRom(romData, file.name);
            this.rememberRom(file.name, romData); // only files the user picked / dropped
        } catch (e) {
            console.error("Failed to load ROM:", e);
            document.getElementById('status-text').textContent = "Load Failed: " + file.name;
        }
    }

    // ---- Battery saves -----------------------------------------------------

    flushBatteryRam() {
        const mmu = this.mmu;
        if (!this.romLoaded || !this.romName) return;
        if (typeof mmu.exportBatteryRam !== 'function') return;
        if (!mmu.hasBattery || !mmu.ramDirty) return;
        try {
            const data = mmu.exportBatteryRam();
            if (data) {
                localStorage.setItem('gb_sram_' + this.romName, Utils.bytesToBase64(data));
            }
            mmu.ramDirty = false;
        } catch (e) {
            console.error("Battery save failed", e);
        }
    }

    restoreBatteryRam() {
        const mmu = this.mmu;
        if (typeof mmu.importBatteryRam !== 'function') return;
        try {
            const b64 = localStorage.getItem('gb_sram_' + this.romName);
            if (b64) mmu.importBatteryRam(Utils.base64ToBytes(b64));
            mmu.ramDirty = false;
        } catch (e) {
            // Unreadable save: start with blank cartridge RAM
        }
    }

    // ---- Controls ----------------------------------------------------------

    reset() {
        this.cancelRewind();
        this.rewindBuf.clear();
        this.rewindFrames = 0;
        // A boot ROM the user supplied: map it and put the MMU in power-on state, then the machine
        // starts at PC=0 instead of the post-boot hand-over (cold = true). The flag goes along as the
        // third argument of cpu.reset and the first of the others (they ignore it until they use it).
        const model = this.settings.get('sgbModel');
        if (this.romLoaded && model !== this.mmu.sgbModel) this.mmu.setSgbModel(model); // a console change takes effect here
        const cold = this.romLoaded && !!this.mmu.startBoot();
        this.cpu.gbaMode = !!this.settings.get('gbaMode');
        this.cpu.reset(this.mmu.cgbHardware, this.mmu.cgbMode, cold);
        this.ppu.reset(cold, true);
        this.apu.reset(cold);
        this.io.reset(cold);
        if (typeof this.apu.setSpeed === 'function') this.apu.setSpeed(this.speedFactor());
        if (this.romLoaded) this.start();
    }

    // Emulated cycles per Game Boy cycle of wall-clock time: turbo x3; the first Super Game Boy's CPU clock is 2.41 % fast (the
    // audio follows: more emulated cycles per output sample, i.e. a slightly higher pitch, as on the SNES).
    speedFactor() {
        return (this.turboMode ? 3 : 1) * (this.mmu.sgbModel === 'sgb' ? SGB_CLOCK_RATIO : 1);
    }

    togglePause() {
        if (!this.romLoaded) return;
        const btn = document.getElementById('btn-pause');
        if (this.running) {
            this.stop();
            document.getElementById('status-text').textContent = "Paused";
            if (btn) btn.textContent = "RESUME";
        } else {
            this.start();
            document.getElementById('status-text').textContent = "Running";
            if (btn) btn.textContent = "PAUSE";
        }
    }

    toggleDebug() {
        this.debugMode = !this.debugMode;
        const panel = document.getElementById('debug-area');
        panel.style.display = this.debugMode ? 'block' : 'none';
        if (this.debugMode) {
            this.stop(); // Auto-pause
            document.getElementById('status-text').textContent = "Paused (Debug)";
            const btnPause = document.getElementById('btn-pause');
            if (btnPause) btnPause.textContent = "RESUME";
            this.dumpState();
        }
        this.dbgToggled(); // DEBUGGER
    }

    toggleTurbo() {
        if (!this.turboMode && this.linkBlocks('Turbo')) return; // LINK
        this.turboMode = !this.turboMode;
        const btn = document.getElementById('btn-turbo');
        // Button is optional now
        if (btn) btn.textContent = this.turboMode ? "TURBO: ON" : "TURBO: OFF";

        const btnMobile = document.getElementById('btn-turbo-mobile');
        if (btnMobile) {
            btnMobile.textContent = this.turboMode ? "TURBO: ON" : "TURBO";
            btnMobile.style.color = this.turboMode ? "#5849c2" : "#bbb"; // Visual feedback
        }

        if (typeof this.apu.setSpeed === 'function') this.apu.setSpeed(this.speedFactor());

        console.log("Turbo Mode:", this.turboMode);
    }

    step() {
        if (!this.romLoaded) return;

        // Run one instruction (the CPU advances the rest of the machine itself)
        this.cpu.step();

        this.dumpState();
    }

    dumpState() {
        const log = document.getElementById('debug-log');
        if (!log) return;

        const toHex = (n, d = 2) => n.toString(16).toUpperCase().padStart(d, '0');

        let output = "--- CPU STATE ---\n";
        output += `PC: ${toHex(this.cpu.pc, 4)}  SP: ${toHex(this.cpu.sp, 4)}\n`;
        output += `AF: ${toHex(this.cpu.getAF(), 4)}  BC: ${toHex(this.cpu.getBC(), 4)}\n`;
        output += `DE: ${toHex(this.cpu.getDE(), 4)}  HL: ${toHex(this.cpu.getHL(), 4)}\n`;
        output += `Flags: Z:${this.cpu.getZ() ? 1 : 0} N:${this.cpu.getN() ? 1 : 0} H:${this.cpu.getH() ? 1 : 0} C:${this.cpu.getC() ? 1 : 0}\n`;
        output += `IME: ${this.cpu.ime}\n\n`;

        output += "--- MEMORY ---\n";
        output += `LCDC (FF40): ${toHex(this.mmu.readByte(0xFF40))}\n`;
        output += `STAT (FF41): ${toHex(this.mmu.readByte(0xFF41))}\n`;
        output += `LY   (FF44): ${toHex(this.mmu.readByte(0xFF44))}\n`;
        output += `IE   (FFFF): ${toHex(this.mmu.readByte(0xFFFF))}\n`;
        output += `IF   (FF0F): ${toHex(this.mmu.readByte(0xFF0F))}\n`;
        output += `ROM Bank: ${this.mmu.romBank}\n`;
        output += `CGB: ${this.mmu.cgbMode}\n`;
        output += `PPU Mode: ${this.ppu.mode}\n`;
        output += `BGP: ${toHex(this.ppu.bgp)}  OBP0: ${toHex(this.ppu.obp0)}  OBP1: ${toHex(this.ppu.obp1)}\n`;
        output += `WX: ${this.ppu.wx}  WY: ${this.ppu.wy}\n`;
        output += `VRAM[8000]: ${toHex(this.mmu.vram[0])} ${toHex(this.mmu.vram[1])} ${toHex(this.mmu.vram[2])} ${toHex(this.mmu.vram[3])}\n`;

        output += "--- VISIBLE SPRITES ---\n";
        let visibleCount = 0;
        for (let i = 0; i < 40; i++) {
            const y = this.mmu.oam[i * 4];
            const x = this.mmu.oam[i * 4 + 1];
            const t = this.mmu.oam[i * 4 + 2];
            const a = this.mmu.oam[i * 4 + 3];

            // Visible check: Y > 0 and Y < 160 (approx) and X > 0 and X < 168
            // Note: Hardware Y is Y+16, X is X+8.
            // So on screen (0-144), Y should be 16-160.
            if (x > 0 && x < 168 && y > 8 && y < 160) {
                visibleCount++;
                output += `OBJ${i.toString().padStart(2, '0')}: X=${x} Y=${y} T=${toHex(t)} A=${toHex(a)}`;

                // Dump first 2 bytes of tile data to check if solid
                const tAddr = t * 16; // Note: if 8x16 mode, this might check top tile
                // We access via VRAM assuming Bank 0 for simple dump
                const b1 = this.mmu.vram[tAddr];
                const b2 = this.mmu.vram[tAddr + 1];
                output += ` Data: ${toHex(b1)} ${toHex(b2)}\n`;
            }
        }
        if (visibleCount === 0) output += "None\n";
        output += "\n";

        // Dump Tiles 0-3 Data
        for (let tId = 0; tId < 4; tId++) {
            const tAddr = tId * 16;
            output += `Tile ${toHex(tId)}: `;
            for (let i = 0; i < 16; i++) {
                output += toHex(this.mmu.vram[tAddr + i]) + " ";
            }
            output += "\n";
        }

        // VRAM Usage Stats
        let nonzero = 0;
        for (let i = 0; i < 0x1800; i++) { // 6KB
            if (this.mmu.vram[i] !== 0) nonzero++;
        }
        output += `VRAM (8000-9800) Non-Zero Bytes: ${nonzero}\n`;
        output += "\n";

        output += "--- INSTRUCTION ---\n";
        const op = this.mmu.readByte(this.cpu.pc);
        const imm1 = this.mmu.readByte(this.cpu.pc + 1);
        const imm2 = this.mmu.readByte(this.cpu.pc + 2);
        output += `[PC]: ${toHex(op)} ${toHex(imm1)} ${toHex(imm2)}\n`;

        log.value = output;
    }

    copyDebugLog() {
        const log = document.getElementById('debug-log');
        if (!log) return;

        const btn = document.getElementById('btn-copy');
        const showCopied = () => {
            if (btn) btn.textContent = "COPIED!";
            setTimeout(() => { if (btn) btn.textContent = "COPY LOG"; }, 1000);
        };
        const legacyCopy = () => {
            log.select();
            document.execCommand('copy');
            showCopied();
        };

        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(log.value).then(showCopied, legacyCopy);
        } else {
            legacyCopy();
        }
    }

    toggleFps() {
        this.fpsEnabled = !this.fpsEnabled;
        const btn = document.getElementById('btn-fps');
        const counter = document.getElementById('fps-counter');

        if (this.fpsEnabled) {
            if (btn) btn.textContent = "FPS: ON";
            if (counter) counter.style.display = 'inline';
            this.frameCount = 0;
            this.lastFpsTime = performance.now();
        } else {
            if (btn) btn.textContent = "FPS: OFF";
            if (counter) counter.style.display = 'none';
        }
    }

    // ---- Savestates --------------------------------------------------------

    // Returns true if the state was stored, false otherwise.
    // Primary store is IndexedDB; falls back to localStorage (legacy location).
    // `slot` is 1..SLOT_COUNT; slot 1 uses the original single-slot keys, so states saved by
    // older versions load as slot 1.
    slotKey(slot) {
        return slot === 1 ? 'state:' + this.romName : 'state:' + this.romName + '#slot' + slot;
    }

    slotLegacyKey(slot) {
        return slot === 1 ? 'gb_savestate_' + this.romName : 'gb_savestate_' + this.romName + '#slot' + slot;
    }

    // The per-component state objects (what a savestate and a rewind snapshot are made of).
    captureState() {
        return {
            cpu: this.cpu.save(),
            mmu: this.mmu.save(),
            ppu: this.ppu.save(),
            apu: this.apu.save(),
            io: this.io.save(),
            sgb: this.sgb.save() // SGB / colour
        };
    }

    restoreState(state) {
        this.cpu.load(state.cpu);
        this.cpu.gbaMode = !!this.settings.get('gbaMode'); // a hardware choice of the user, not of the state
        this.mmu.load(state.mmu);
        // SGB / colour: before the PPU (it decides where the PPU's line pixels go); absent in
        // older states -> SGB defaults
        this.sgb.load(state.sgb);
        this.ppu.load(state.ppu);
        this.apu.load(state.apu);
        this.io.load(state.io);
        this.lastTime = 0;   // avoid a time jump on the next frame
        this.cycleDebt = 0;
        if (typeof this.apu.flush === 'function') this.apu.flush();
    }

    // 80x72 RGB preview of the last rendered frame, base64 encoded (undefined if unavailable).
    makeThumb() {
        try {
            const fb = this.ppu.frameBuffer;
            if (!fb || !fb.data || fb.data.length !== 160 * 144 * 4) return undefined;
            const out = new Uint8Array(THUMB_W * THUMB_H * 3);
            let o = 0;
            for (let y = 0; y < THUMB_H; y++) {
                for (let x = 0; x < THUMB_W; x++) {
                    const i = ((y * 2) * 160 + x * 2) * 4;
                    out[o++] = fb.data[i]; out[o++] = fb.data[i + 1]; out[o++] = fb.data[i + 2];
                }
            }
            return Utils.bytesToBase64(out);
        } catch (e) {
            return undefined;
        }
    }

    async saveState(slot = this.slot) {
        if (!this.romLoaded || !this.romName) return false;
        const state = this.captureState();
        state.savedAt = Date.now();
        state.thumb = this.makeThumb();
        try {
            await this.stateStore.set(this.slotKey(slot), state);
            console.log("State Saved for " + this.romName);
            return true;
        } catch (e) {
            console.warn("IndexedDB save failed, trying localStorage", e);
        }
        try {
            localStorage.setItem(this.slotLegacyKey(slot), JSON.stringify(state));
            console.log("State Saved for " + this.romName);
            return true;
        } catch (e) {
            console.error("Save Failed", e);
            document.getElementById('status-text').textContent = "Save failed (storage full?)";
            return false;
        }
    }

    // Reads a slot's raw record (IndexedDB first, then the legacy localStorage copy); null if empty.
    async readSlot(slot) {
        let state = null;
        try {
            state = await this.stateStore.get(this.slotKey(slot));
        } catch (e) {
            state = null;
        }
        if (state === null) {
            // States written by the previous (localStorage-only) version
            const json = localStorage.getItem(this.slotLegacyKey(slot));
            if (!json) return null;
            state = JSON.parse(json);
        }
        return state;
    }

    async loadState(slot = this.slot) {
        if (!this.romLoaded || !this.romName) return false;

        try {
            const state = await this.readSlot(slot);
            if (state === null) return false;

            this.cancelRewind();
            this.restoreState(state);
            this.afterRestore();
            this.rewindBuf.clear(); // the old history belongs to a different timeline
            this.rewindFrames = 0;
            console.log("State Loaded for " + this.romName);
            return true;
        } catch (e) {
            console.error("Load Failed", e);
            document.getElementById('status-text').textContent = "State load failed";
            return false;
        }
    }

    // ---- Rewind --------------------------------------------------------------

    // Called from the frame loop every REWIND_INTERVAL emulated frames.
    captureRewind() {
        const t0 = performance.now();
        this.rewindBuf.push(this.captureState());
        const dt = performance.now() - t0;
        const st = this.rewindStats;
        st.captures++;
        st.totalMs += dt;
        if (dt > st.maxMs) st.maxMs = dt;
    }

    // Shared by rewind and savestate loads: cartridge RAM may now differ from what is on disk.
    afterRestore() {
        if (this.mmu.hasBattery) this.mmu.ramDirty = true;
    }

    // Runs the machine until the PPU finishes the next frame (bounded; the LCD may be off).
    runOneFrame() {
        const cpu = this.cpu, ppu = this.ppu;
        ppu.frameComplete = false;
        let c = 0;
        while (c < 80000) {
            c += cpu.step();
            if (ppu.frameComplete) break;
        }
        ppu.frameComplete = false;
    }

    // One display frame while the rewind input is held: every REWIND_EVERY-th call steps one
    // snapshot back, shows it and keeps the oldest snapshot as a floor.
    rewindStep() {
        const buf = this.rewindBuf;
        if (this.rewindTick++ % REWIND_EVERY !== 0) return;
        const snap = buf.length > 1 ? buf.pop() : buf.peek();
        if (snap) {
            this.restoreState(snap);
            this.afterRestore();
            this.runOneFrame();         // the snapshot has no picture: run one frame to draw it
            this.ppu.renderFrame();
        }
        this.updateRewindIndicator();
    }

    rewindSeconds() {
        return this.rewindBuf.length * REWIND_INTERVAL * FRAME_SECONDS;
    }

    updateRewindIndicator() {
        const ind = $('rewind-indicator');
        if (!ind) return;
        const left = this.rewindSeconds();
        ind.textContent = left > 0.2 ? '<< REWIND ' + left.toFixed(1) + 's' : '<< REWIND (START)';
        ind.style.display = 'block';
    }

    // `source` identifies who holds the rewind input ('key', 'gamepad', 'btn', ...); rewinding
    // lasts while any source holds it.
    setRewind(source, on) {
        if (on) this.rewindSources.add(source); else this.rewindSources.delete(source);
        const want = this.rewindSources.size > 0;
        if (want === this.rewinding) return;
        if (want) this.beginRewind(); else this.endRewind();
    }

    beginRewind() {
        if (!this.romLoaded || !this.running || !this.rewindOn || this.menuOpen) return;
        if (this.linkBlocks('Rewind')) return; // LINK
        this.rewinding = true;
        this.rewindTick = 0;
        this.applyVolume();      // mutes: the frames replayed to draw each step must not be heard
        if (typeof this.apu.flush === 'function') this.apu.flush();
        const wrap = $('screen-wrapper');
        if (wrap) wrap.classList.add('rewinding');
        const btn = $('btn-rewind');
        if (btn) btn.classList.add('active');
        this.updateRewindIndicator();
        this.setStatus('Rewinding');
    }

    endRewind() {
        if (!this.rewinding) return;
        this.rewinding = false;
        this.lastTime = 0;       // resume without a time jump
        this.cycleDebt = 0;
        this.rewindFrames = 0;
        if (typeof this.apu.flush === 'function') this.apu.flush();
        this.applyVolume();
        this.flushBatteryRam();  // the restored cartridge RAM is what the player now has
        const ind = $('rewind-indicator');
        if (ind) ind.style.display = 'none';
        const wrap = $('screen-wrapper');
        if (wrap) wrap.classList.remove('rewinding');
        const btn = $('btn-rewind');
        if (btn) btn.classList.remove('active');
        if (this.running) this.setStatus('Running: ' + this.romName);
    }

    cancelRewind() {
        this.rewindSources.clear();
        this.endRewind();
    }

    setStatus(text) {
        const el = $('status-text');
        if (el) el.textContent = text;
    }

    // ---- Actions (keys / gamepad / buttons) -----------------------------------

    handleAction(action, pressed, source = 'key') {
        if (action === 'rewind') { this.setRewind(source, pressed); return; }
        if (!pressed) return;
        switch (action) {
            case 'turbo': this.toggleTurbo(); break;
            case 'pause': this.togglePause(); break;
            case 'quicksave': this.quickSave(); break;
            case 'quickload': this.quickLoad(); break;
            case 'nextslot': this.cycleSlot(); break;
            case 'fullscreen': this.toggleFullscreen(); break;
            case 'mute': this.toggleMute(); break;
            case 'screenshot': this.screenshot(); break;
        }
    }

    // ---- Cheats (Game Genie / GameShark, js/cheats.js) -------------------------------

    cheatsKey() { return 'gb_cheats_' + this.romName; }

    // Replaces the active set with the one stored for the loaded ROM.
    loadCheats() {
        let data = null;
        try { data = JSON.parse(localStorage.getItem(this.cheatsKey()) || 'null'); } catch (e) { data = null; }
        this.cheats = CheatSet.fromJSON(data);
        this.cheatsChanged(false);
    }

    // Call after every change of the set: refreshes the fast-path flags and, if asked, the storage.
    cheatsChanged(save = true) {
        const list = this.cheats.list;
        this.mmu.cheats = this.cheats.hasRomPatches ? this.cheats : null;
        this.cheatRam = list.some((e) => e.type === 'gs' && e.enabled);
        if (save && this.romName) {
            try {
                if (list.length) localStorage.setItem(this.cheatsKey(), JSON.stringify(this.cheats.toJSON()));
                else localStorage.removeItem(this.cheatsKey());
            } catch (e) {
                this.setStatus('Cheats not saved (storage full?)');
            }
        }
        this.renderCheats();
    }

    cheatError(text) {
        const el = $('cheat-error');
        if (el) el.textContent = text;
    }

    addCheat(text, label = '') {
        text = String(text || '').trim();
        if (!this.romLoaded) { this.cheatError('Load a game first.'); return false; }
        if (!text) { this.cheatError('Enter a code.'); return false; }
        if (!parseCheat(text)) { this.cheatError('Invalid code. Game Genie: ABC-DEF-GHI, GameShark: 01VVAAAA.'); return false; }
        if (this.cheats.list.length >= CHEAT_ROWS) { this.cheatError('Too many cheats (max ' + CHEAT_ROWS + ').'); return false; }
        const entry = this.cheats.add(text, String(label || '').trim().slice(0, 40));
        if (!entry) { this.cheatError('Code already in the list.'); return false; }
        this.cheatError('');
        this.cheatsChanged();
        return true;
    }

    toggleCheat(i) {
        this.cheats.toggle(i);
        this.cheatsChanged();
    }

    removeCheat(i) {
        this.cheats.remove(i);
        this.cheatsChanged();
    }

    renderCheats() {
        const list = this.cheats.list;
        for (let i = 1; i <= CHEAT_ROWS; i++) {
            const row = $('cheat-' + i + '-row');
            if (!row) continue;
            const e = list[i - 1];
            row.style.display = e ? 'flex' : 'none';
            if (!e) continue;
            const text = $('cheat-' + i + '-text');
            if (text) text.textContent = e.code + (e.label ? ' ' + e.label : '');
            const on = $('cheat-' + i + '-on');
            if (on) on.checked = !!e.enabled;
            const del = $('cheat-' + i + '-del');
            if (del && del.setAttribute) del.setAttribute('aria-label', 'Delete cheat ' + e.code);
        }
        const none = $('cheat-empty');
        if (none) none.style.display = list.length ? 'none' : 'block';
    }

    // ---- Screenshot / battery file export ---------------------------------------------

    // Game title from the cartridge header (printable ASCII), else the file name without extension.
    romTitle() {
        const rom = this.mmu.rom;
        let t = '';
        if (rom && rom.length > 0x143) {
            for (let i = 0x134; i < 0x143 && rom[i] >= 0x20 && rom[i] < 0x7F; i++) t += String.fromCharCode(rom[i]);
        }
        t = t.trim() || String(this.romName || 'screenshot').replace(/\.[^.]*$/, '');
        return t.replace(/[\\/:*?"<>|\x00-\x1F]/g, '_').trim() || 'screenshot';
    }

    downloadBlob(blob, filename) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.style.display = 'none';
        const body = document.body;
        if (body && body.appendChild) body.appendChild(a);
        a.click();
        if (body && body.removeChild) body.removeChild(a);
        const t = setTimeout(() => URL.revokeObjectURL(url), 10000);
        if (t && t.unref) t.unref();
    }

    // The canvas holds the picture exactly as emulated (160x144, or 256x224 with the SGB border):
    // CSS scaling and smoothing do not touch its pixels.
    screenshot() {
        if (!this.romLoaded) { this.setStatus('No game loaded'); return false; }
        const canvas = $('screen');
        if (!canvas || typeof canvas.toBlob !== 'function') { this.setStatus('Screenshots are not supported here'); return false; }
        const name = this.romTitle() + '.png';
        canvas.toBlob((blob) => {
            if (!blob) { this.setStatus('Screenshot failed'); return; }
            this.downloadBlob(blob, name);
            this.setStatus('Screenshot: ' + name);
        }, 'image/png');
        return true;
    }

    savMessage(text) {
        this.setStatus(text);
        const el = $('sav-message');
        if (el) el.textContent = text;
    }

    // Battery save as a .sav in the layout other emulators share (mmu.exportSave): cartridge RAM,
    // plus the clock of MBC3 carts (48 byte trailer) and the extra data of MBC6 / TAMA5 / HuC-3.
    exportSav() {
        const mmu = this.mmu;
        if (!this.romLoaded) { this.savMessage('No game loaded'); return false; }
        const data = mmu.hasBattery ? mmu.exportSave() : null;
        if (!data) { this.savMessage('This game has no battery save'); return false; }
        const name = String(this.romName).replace(/\.[^.]*$/, '') + '.sav';
        this.downloadBlob(new Blob([data], { type: 'application/octet-stream' }), name);
        this.savMessage('Saved ' + name + ' (' + data.length + ' bytes' + (mmu.hasRtc ? ', with clock' : '') + ')');
        return true;
    }

    // Loads a .sav into the running game (mmu.importSave checks the size and the clock trailer),
    // stores it like battery RAM and resets the game.
    async importSav(file) {
        if (!file) return false;
        const mmu = this.mmu;
        if (!this.romLoaded) { this.savMessage('Load a game first'); return false; }
        if (!mmu.hasBattery) { this.savMessage('This game has no battery save'); return false; }
        let bytes;
        try {
            bytes = new Uint8Array(await file.arrayBuffer());
        } catch (e) {
            this.savMessage('Could not read ' + file.name);
            return false;
        }
        const r = mmu.importSave(bytes);
        if (!r || !r.ok) { this.savMessage((r && r.reason) || 'Not a valid save file'); return false; }
        this.flushBatteryRam();  // persist like battery RAM today
        this.reset();            // the game starts from its boot code and reads the new save
        if (this.menuOpen) { // keep the menu's pause
            this.stop();
            this.menuResume = true;
            const bp = $('btn-pause');
            if (bp) bp.textContent = 'RESUME';
        }
        this.savMessage('Save loaded: ' + file.name + (r.rtc ? ' (with clock)' : ''));
        return true;
    }

    // ---- Savestate slots -------------------------------------------------------

    setSlot(n) {
        this.slot = n;
        const btn = $('btn-slot');
        if (btn) btn.textContent = 'SLOT ' + n;
        for (let i = 1; i <= SLOT_COUNT; i++) {
            const row = $('slot-' + i + '-row');
            if (row) { if (i === n) row.classList.add('current'); else row.classList.remove('current'); }
        }
    }

    cycleSlot() {
        this.setSlot(this.slot % SLOT_COUNT + 1);
        this.setStatus('State slot ' + this.slot);
    }

    async quickSave() {
        if (!this.romLoaded) return false;
        const ok = await this.saveState();
        this.setStatus(ok ? 'Saved to slot ' + this.slot : 'Save failed');
        if (this.menuOpen) this.renderSlots();
        return ok;
    }

    async quickLoad() {
        if (!this.romLoaded) return false;
        const ok = await this.loadState();
        if (ok) this.setStatus('Loaded slot ' + this.slot);
        else if (!/failed/i.test($('status-text') ? $('status-text').textContent : '')) this.setStatus('Slot ' + this.slot + ' is empty');
        return ok;
    }

    // Fills the slot list of the menu (thumbnail, time, load enabled).
    async renderSlots() {
        const token = this.slotsToken = (this.slotsToken || 0) + 1;
        this.setSlot(this.slot);
        for (let n = 1; n <= SLOT_COUNT; n++) {
            let state = null;
            if (this.romLoaded && this.romName) {
                try { state = await this.readSlot(n); } catch (e) { state = null; }
            }
            if (token !== this.slotsToken) return; // a newer render started
            const time = $('slot-' + n + '-time');
            if (time) time.textContent = state && state.savedAt ? new Date(state.savedAt).toLocaleString() : (state ? 'SAVED' : 'EMPTY');
            const load = $('slot-' + n + '-load');
            if (load) load.disabled = !state;
            const canvas = $('slot-' + n + '-thumb');
            if (canvas && canvas.getContext) {
                const ctx = canvas.getContext('2d');
                if (ctx) {
                    if (state && typeof state.thumb === 'string' && typeof ImageData !== 'undefined') {
                        const rgb = Utils.base64ToBytes(state.thumb);
                        const img = new ImageData(THUMB_W, THUMB_H);
                        for (let i = 0, o = 0; i < THUMB_W * THUMB_H; i++) {
                            img.data[i * 4] = rgb[o++]; img.data[i * 4 + 1] = rgb[o++]; img.data[i * 4 + 2] = rgb[o++]; img.data[i * 4 + 3] = 255;
                        }
                        ctx.putImageData(img, 0, 0);
                    } else {
                        ctx.fillStyle = '#000';
                        ctx.fillRect(0, 0, THUMB_W, THUMB_H);
                    }
                }
            }
        }
    }

    // ---- Settings (volume, scaling, smoothing, rewind) --------------------------

    applyVolume() {
        const s = this.settings;
        // silent while going backwards, and while the SGB asks for silence (its SOUND command)
        const v = (s.get('muted') || this.sgbMuted || this.rewinding) ? 0 : s.get('volume');
        // the APU's own master gain is 0.5 at full volume
        if (typeof this.apu.setMasterVolume === 'function') this.apu.setMasterVolume(v * 0.5);
    }

    toggleMute() {
        this.settings.set('muted', !this.settings.get('muted'));
        this.applyVolume();
        this.syncSettingsUI();
        this.setStatus(this.settings.get('muted') ? 'Sound muted' : 'Sound on');
    }

    // Size of the canvas wrapper: whole multiples of 160x144 when "integer scaling" is on.
    applyScale() {
        const wrap = $('screen-wrapper'), col = $('screen-column'), canvas = $('screen');
        if (canvas && canvas.style) canvas.style.imageRendering = this.settings.get('smoothing') ? 'auto' : 'pixelated';
        if (!wrap || !wrap.style) return;
        let w = '', h = '';
        if (this.settings.get('integerScale') && col && col.clientWidth) {
            const mobile = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(max-width: 600px)').matches
                && !(typeof document !== 'undefined' && document.fullscreenElement);
            const availH = mobile ? window.innerHeight * 0.5 : col.clientHeight;
            // SGB / colour: 256x224 while an SGB border is shown
            const bw = this.sgb && this.sgb.borderShown ? 256 : 160, bh = bw === 256 ? 224 : 144;
            const k = Math.floor(Math.min(col.clientWidth / bw, (availH || Infinity) / bh));
            if (k >= 1) { w = bw * k + 'px'; h = bh * k + 'px'; }
        }
        wrap.style.width = w;
        wrap.style.height = h;
    }

    toggleFullscreen() {
        if (typeof document === 'undefined') return;
        const exit = document.exitFullscreen || document.webkitExitFullscreen;
        if (document.fullscreenElement || document.webkitFullscreenElement) {
            if (exit) exit.call(document);
            return;
        }
        const el = $('screen-column');
        const req = el && (el.requestFullscreen || el.webkitRequestFullscreen);
        if (!req) { this.setStatus('Fullscreen is not supported here'); return; }
        const p = req.call(el);
        if (p && typeof p.catch === 'function') p.catch(() => this.setStatus('Fullscreen was blocked'));
    }

    // Applies all persisted settings to the machine and the page.
    applySettings() {
        this.rewindOn = !!this.settings.get('rewind');
        if (!this.rewindOn) { this.cancelRewind(); this.rewindBuf.clear(); }
        this.applyVolume();
        this.applyVideoSettings(); // SGB / colour
        this.applyScale();
        this.syncSettingsUI();
        this.updateLegend();
        this.renderBindings();
    }

    syncSettingsUI() {
        const s = this.settings;
        const vol = $('volume-slider');
        if (vol) vol.value = String(Math.round(s.get('volume') * 100));
        const mute = $('btn-mute');
        if (mute) {
            mute.textContent = s.get('muted') ? 'UNMUTE' : 'MUTE';
            if (mute.setAttribute) mute.setAttribute('aria-pressed', String(!!s.get('muted')));
        }
        const set = (id, v) => { const el = $(id); if (el) el.checked = !!v; };
        set('opt-integer', s.get('integerScale'));
        set('opt-smooth', s.get('smoothing'));
        set('opt-rewind', s.get('rewind'));
        this.syncVideoUI(); // SGB / colour
    }

    // ---- SGB / colour ---------------------------------------------------------------
    // Settings: sgb (bool), sgbBorder (bool), colorCorrection ('raw'|'cgb'|'gba'), dmgPalette.

    bindVideoUI() {
        this.sgb.onDisplayChange = () => this.updateScreenSize();
        const on = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };
        on('opt-sgb', 'change', () => { this.settings.set('sgb', !!$('opt-sgb').checked); this.applyVideoSettings(); });
        on('opt-sgb-border', 'change', () => { this.settings.set('sgbBorder', !!$('opt-sgb-border').checked); this.applyVideoSettings(); });
        on('opt-color-correction', 'change', () => {
            const v = $('opt-color-correction').value;
            if (Object.prototype.hasOwnProperty.call(COLOR_CORRECTION_LABELS, v)) this.settings.set('colorCorrection', v);
            this.applyVideoSettings();
        });
        on('opt-dmg-palette', 'change', () => {
            const v = $('opt-dmg-palette').value;
            if (Object.prototype.hasOwnProperty.call(DMG_PALETTES, v)) this.settings.set('dmgPalette', v);
            this.applyVideoSettings();
        });
        on('opt-sgb-default-border', 'change', () => {
            const v = $('opt-sgb-default-border').value;
            if (SGB_DEFAULT_BORDER_MODES.includes(v)) this.settings.set('sgbDefaultBorder', v);
            this.applyVideoSettings();
        });
        on('opt-sgb-model', 'change', () => {
            const v = $('opt-sgb-model').value;
            if (SGB_MODELS.includes(v)) this.settings.set('sgbModel', v);
            this.applyVideoSettings();
        });
        on('opt-ppu-accuracy', 'change', () => {
            const v = $('opt-ppu-accuracy').value;
            if (PPU_ACCURACY_MODES.includes(v)) this.settings.set('ppuAccuracy', v);
            this.applyVideoSettings();
        });
        on('opt-gba-mode', 'change', () => {
            this.settings.set('gbaMode', !!$('opt-gba-mode').checked);
            this.applyVideoSettings();
        });
    }

    // The PPU renderer is switched between frames: at the top of loop() while the game runs (a
    // frame never changes renderer half way), at once while it is paused or not started.
    applyAccuracy(fromLoop) {
        const want = this.settings.get('ppuAccuracy');
        if (want === this.ppu.accuracy) { this.accuracyDirty = false; return; }
        if (!fromLoop && this.running) { this.accuracyDirty = true; return; }
        this.ppu.accuracy = want;
        this.accuracyDirty = false;
    }

    // Pushes the video settings into the PPU / SGB and redraws the current picture.
    applyVideoSettings() {
        const s = this.settings;
        if (typeof this.ppu.setColorCorrection === 'function') this.ppu.setColorCorrection(s.get('colorCorrection'));
        const pal = DMG_PALETTES[s.get('dmgPalette')] || DMG_PALETTES.green;
        this.ppu.setDmgColors(pal.colors);
        this.sgb.setEnabled(s.get('sgb') || !!s.get('sgbModel')); // a Super Game Boy console has its features
        this.sgb.setShowBorder(s.get('sgbBorder'));
        this.sgb.setDefaultBorder(s.get('sgbDefaultBorder'));
        this.cpu.gbaMode = !!s.get('gbaMode'); // read by the next reset
        this.applyAccuracy(false);
        this.updateScreenSize();
        this.syncVideoUI();
        if (this.romLoaded && !this.running) this.ppu.renderFrame(); // paused: show the change
    }

    // Canvas size: 256x224 with an SGB border, else 160x144.
    updateScreenSize() {
        const canvas = $('screen'), wrap = $('screen-wrapper');
        const border = !!this.sgb.borderShown;
        const w = border ? 256 : 160, h = border ? 224 : 144;
        if (canvas && (canvas.width !== w || canvas.height !== h)) {
            canvas.width = w;
            canvas.height = h;
            if (this.romLoaded) this.ppu.renderFrame(); // resizing clears the canvas
        }
        if (wrap && wrap.classList) wrap.classList.toggle('sgb-border', border);
        this.applyScale();
    }

    syncVideoUI() {
        const s = this.settings;
        const chk = (id, v) => { const el = $(id); if (el) el.checked = !!v; };
        const val = (id, v) => { const el = $(id); if (el) el.value = v; };
        chk('opt-sgb', s.get('sgb'));
        chk('opt-sgb-border', s.get('sgbBorder'));
        val('opt-color-correction', s.get('colorCorrection'));
        val('opt-dmg-palette', s.get('dmgPalette'));
        val('opt-sgb-default-border', s.get('sgbDefaultBorder'));
        val('opt-sgb-model', s.get('sgbModel'));
        val('opt-ppu-accuracy', s.get('ppuAccuracy'));
        chk('opt-gba-mode', s.get('gbaMode'));
        chk('opt-rumble', s.get('rumble'));
    }
    // ---- end SGB / colour ---------------------------------------------------------

    // ---- Menu dialog -------------------------------------------------------------

    openMenu(section) {
        const dlg = $('menu-dialog');
        if (!dlg) return;
        if (!this.menuOpen) {
            this.cancelRewind();
            this.menuOpen = true;
            this.io.input.blocked = true;
            this.io.releaseKeys();
            this.menuResume = this.running && !this.debugMode;
            if (this.menuResume) {
                this.stop();
                this.setStatus('Paused (menu)');
                const bp = $('btn-pause');
                if (bp) bp.textContent = 'RESUME';
            }
            this.syncSettingsUI();
            this.renderBindings();
            this.renderSlots();
            this.renderRecents();
            if (dlg.showModal) dlg.showModal();
            else if (dlg.setAttribute) dlg.setAttribute('open', '');
        }
        const sec = section && $(section);
        if (sec && sec.scrollIntoView) sec.scrollIntoView({ block: 'start' });
    }

    closeMenu() {
        const dlg = $('menu-dialog');
        if (dlg && dlg.open !== false && dlg.close) dlg.close(); // fires 'close' -> onMenuClosed
        else if (dlg && dlg.removeAttribute) dlg.removeAttribute('open');
        this.onMenuClosed();
    }

    onMenuClosed() {
        if (!this.menuOpen) return;
        this.endCapture();
        this.menuOpen = false;
        this.io.input.blocked = false;
        if (this.menuResume && this.romLoaded && !this.running && !this.debugMode) {
            this.start();
            this.setStatus('Running: ' + this.romName);
        }
        this.menuResume = false;
    }

    // ---- Rebinding -----------------------------------------------------------------

    renderBindings() {
        const b = this.settings.bindings;
        for (const a of ACTIONS) {
            const btn = $('bind-key-' + a);
            if (!btn) continue;
            const capturing = this.capture && this.capture.kind === 'key' && this.capture.action === a;
            btn.textContent = capturing ? 'PRESS A KEY...' : b.keysText(a);
            if (btn.setAttribute) btn.setAttribute('aria-label', 'Keyboard binding for ' + ACTION_LABELS[a] + ': ' + b.keysText(a) + '. Activate to change.');
        }
        for (const a of PAD_ACTIONS) {
            const btn = $('bind-pad-' + a);
            if (!btn) continue;
            const capturing = this.capture && this.capture.kind === 'pad' && this.capture.action === a;
            const text = b.pad[a].length ? b.pad[a].map(padLabel).join(' / ') : '-';
            btn.textContent = capturing ? 'PRESS A BUTTON...' : text;
            if (btn.setAttribute) btn.setAttribute('aria-label', 'Gamepad binding for ' + ACTION_LABELS[a] + ': ' + text + '. Activate to change.');
        }
    }

    beginCapture(kind, action) {
        this.capture = { kind, action, baseline: new Set() };
        if (kind === 'pad') {
            const pad = this.firstPad();
            if (pad) pad.buttons.forEach((bt, i) => { if (bt && bt.pressed) this.capture.baseline.add(i); });
            requestAnimationFrame(() => this.capturePadTick());
        }
        this.renderBindings();
    }

    endCapture() {
        if (!this.capture) return;
        this.capture = null;
        this.renderBindings();
    }

    firstPad() {
        const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : null;
        if (!pads) return null;
        for (let i = 0; i < pads.length; i++) if (pads[i] && pads[i].connected !== false) return pads[i];
        return null;
    }

    capturePadTick() {
        const cap = this.capture;
        if (!cap || cap.kind !== 'pad') return;
        const pad = this.firstPad();
        if (pad) {
            for (let i = 0; i < pad.buttons.length; i++) {
                const down = !!(pad.buttons[i] && pad.buttons[i].pressed);
                if (!down) cap.baseline.delete(i);
                else if (!cap.baseline.has(i)) {
                    this.settings.bindings.bindPad(cap.action, i);
                    this.settings.save();
                    this.capture = null;
                    this.renderBindings();
                    return;
                }
            }
        }
        requestAnimationFrame(() => this.capturePadTick());
    }

    onCaptureKey(e) {
        const cap = this.capture;
        if (!cap || cap.kind !== 'key') return false;
        e.preventDefault();
        if (e.stopPropagation) e.stopPropagation();
        if (e.key === 'Escape') { this.endCapture(); return true; }
        const token = keyToken(e);
        if (!token || IGNORED_BIND_KEYS.has(token)) return true;
        this.settings.bindings.bindKey(cap.action, token);
        this.settings.save();
        this.capture = null;
        this.renderBindings();
        this.updateLegend();
        return true;
    }

    resetBindings() {
        this.endCapture();
        this.settings.resetBindings();
        this.renderBindings();
        this.updateLegend();
    }

    // The on-page control legend follows the current key bindings.
    updateLegend() {
        const b = this.settings.bindings;
        const first = (a) => (b.keys[a].length ? keyLabel(b.keys[a][0]) : '-');
        const set = (id, text) => { const el = $(id); if (el) el.textContent = text; };
        const arrows = b.keys.up[0] === 'ArrowUp' && b.keys.down[0] === 'ArrowDown'
            && b.keys.left[0] === 'ArrowLeft' && b.keys.right[0] === 'ArrowRight';
        set('legend-dpad', arrows ? 'ARROWS' : ['up', 'left', 'down', 'right'].map(first).join(' '));
        set('legend-ba', first('b') + ' / ' + first('a'));
        set('legend-start', first('start'));
        set('legend-select', first('select'));
        set('legend-turbo', first('turbo'));
        set('legend-rewind', first('rewind'));
        set('legend-pause', first('pause'));
    }

    // ---- Recently loaded ROM files ---------------------------------------------------

    async rememberRom(name, bytes) {
        try {
            await this.recents.add(name, bytes);
            if (this.menuOpen) this.renderRecents();
        } catch (e) {
            console.warn("Could not remember ROM", e);
        }
    }

    async renderRecents() {
        let list = [];
        try { list = await this.recents.list(); } catch (e) { list = []; }
        this.recentList = list;
        for (let i = 1; i <= 6; i++) {
            const row = $('recent-' + i + '-row');
            if (!row) continue;
            const entry = list[i - 1];
            row.style.display = entry ? 'flex' : 'none';
            const open = $('recent-' + i + '-open');
            const del = $('recent-' + i + '-del');
            if (entry && open) {
                open.textContent = entry.name + ' (' + Math.max(1, Math.round(entry.size / 1024)) + ' KB)';
                if (open.setAttribute) open.setAttribute('aria-label', 'Open ' + entry.name);
            }
            if (entry && del && del.setAttribute) del.setAttribute('aria-label', 'Remove ' + entry.name + ' from the list');
        }
        const none = $('recent-empty');
        if (none) none.style.display = list.length ? 'none' : 'block';
    }

    async openRecent(index) {
        const entry = this.recentList && this.recentList[index];
        if (!entry) return false;
        let bytes = null;
        try { bytes = await this.recents.get(entry.name); } catch (e) { bytes = null; }
        if (!bytes) { this.setStatus('Could not read ' + entry.name); await this.renderRecents(); return false; }
        this.closeMenu();
        await this.bootRomReady;
        this.bootRom(bytes, entry.name);
        this.recents.touch(entry.name).catch(() => {});
        return true;
    }

    async deleteRecent(index) {
        const entry = this.recentList && this.recentList[index];
        if (!entry) return;
        try { await this.recents.remove(entry.name); } catch (e) { console.warn("Remove failed", e); }
        await this.renderRecents();
    }

    // ---- Page wiring for the features above -------------------------------------------

    bindExtraUI() {
        const on = (id, type, fn) => { const el = $(id); if (el) el.addEventListener(type, fn); };
        const flash = (btn, text, back) => {
            if (!btn) return;
            btn.textContent = text;
            setTimeout(() => { btn.textContent = back; }, 1000);
        };

        // Menu dialog
        on('btn-states', 'click', () => this.openMenu('sec-states'));
        on('btn-recent', 'click', () => this.openMenu('sec-recent'));
        on('btn-settings', 'click', () => this.openMenu('sec-display'));
        on('btn-menu-mobile', 'click', () => this.openMenu('sec-states'));
        on('menu-close', 'click', () => this.closeMenu());
        const dlg = $('menu-dialog');
        if (dlg) {
            dlg.addEventListener('close', () => this.onMenuClosed());
            dlg.addEventListener('cancel', (e) => { if (this.capture) e.preventDefault(); });
            dlg.addEventListener('click', (e) => { if (e.target === dlg) this.closeMenu(); });
        }
        // Key capture runs before everything else (capture phase) so the pressed key is not acted on
        document.addEventListener('keydown', (e) => { this.onCaptureKey(e); }, true);

        // Rewind: hold the button (pointer or Space)
        for (const [id, src] of [['btn-rewind', 'btn'], ['btn-rewind-mobile', 'btn-mobile']]) {
            const btn = $(id);
            if (!btn) continue;
            const down = (e) => { if (e && e.preventDefault) e.preventDefault(); this.setRewind(src, true); };
            const up = () => this.setRewind(src, false);
            btn.addEventListener('pointerdown', down);
            btn.addEventListener('pointerup', up);
            btn.addEventListener('pointercancel', up);
            btn.addEventListener('pointerleave', up);
            btn.addEventListener('blur', up);
            btn.addEventListener('contextmenu', (e) => { if (e && e.preventDefault) e.preventDefault(); });
            btn.addEventListener('keydown', (e) => {
                if (e.key === ' ' || e.key === 'Spacebar') { e.preventDefault(); if (!e.repeat) this.setRewind(src, true); }
            });
            btn.addEventListener('keyup', (e) => {
                if (e.key === ' ' || e.key === 'Spacebar') { e.preventDefault(); this.setRewind(src, false); }
            });
        }

        // Slots
        on('btn-slot', 'click', () => this.cycleSlot());
        for (let n = 1; n <= SLOT_COUNT; n++) {
            on('slot-' + n + '-save', 'click', async () => {
                this.setSlot(n);
                const btn = $('slot-' + n + '-save');
                const ok = await this.saveState(n);
                flash(btn, ok ? 'SAVED!' : 'FAILED', 'SAVE');
                this.renderSlots();
            });
            on('slot-' + n + '-load', 'click', async () => {
                this.setSlot(n);
                const btn = $('slot-' + n + '-load');
                const ok = await this.loadState(n);
                flash(btn, ok ? 'LOADED!' : 'EMPTY', 'LOAD');
            });
        }

        // Settings
        on('volume-slider', 'input', () => {
            const v = Number($('volume-slider').value) / 100;
            if (!Number.isFinite(v)) return;
            this.settings.set('volume', Math.min(1, Math.max(0, v)));
            if (this.settings.get('muted') && v > 0) this.settings.set('muted', false);
            this.applyVolume();
            this.syncSettingsUI();
        });
        on('btn-mute', 'click', () => this.toggleMute());
        on('opt-integer', 'change', () => { this.settings.set('integerScale', !!$('opt-integer').checked); this.applyScale(); });
        on('opt-smooth', 'change', () => { this.settings.set('smoothing', !!$('opt-smooth').checked); this.applyScale(); });
        on('opt-rewind', 'change', () => { this.settings.set('rewind', !!$('opt-rewind').checked); this.applySettings(); });
        on('btn-fullscreen', 'click', () => this.toggleFullscreen());
        if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('resize', () => this.applyScale());
        document.addEventListener('fullscreenchange', () => this.applyScale());

        // Bindings
        for (const a of ACTIONS) on('bind-key-' + a, 'click', () => this.beginCapture('key', a));
        for (const a of PAD_ACTIONS) on('bind-pad-' + a, 'click', () => this.beginCapture('pad', a));
        on('btn-bindings-reset', 'click', () => this.resetBindings());

        // Recent ROMs
        for (let i = 1; i <= 6; i++) {
            on('recent-' + i + '-open', 'click', () => this.openRecent(i - 1));
            on('recent-' + i + '-del', 'click', () => this.deleteRecent(i - 1));
        }

        // Cheats
        on('btn-cheats', 'click', () => this.openMenu('sec-cheats'));
        const addFromForm = () => {
            if (this.addCheat($('cheat-code').value, $('cheat-label') ? $('cheat-label').value : '')) {
                $('cheat-code').value = '';
                if ($('cheat-label')) $('cheat-label').value = '';
            }
        };
        on('cheat-add', 'click', addFromForm);
        for (const id of ['cheat-code', 'cheat-label']) {
            on(id, 'keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addFromForm(); } });
        }
        for (let i = 1; i <= CHEAT_ROWS; i++) {
            on('cheat-' + i + '-on', 'change', () => this.toggleCheat(i - 1));
            on('cheat-' + i + '-del', 'click', () => this.removeCheat(i - 1));
        }
        this.renderCheats();

        // Screenshot, battery save export / import
        on('btn-screenshot', 'click', () => this.screenshot());
        on('btn-screenshot-mobile', 'click', () => this.screenshot());
        on('btn-sav-export', 'click', () => this.exportSav());
        on('sav-file', 'change', async (e) => {
            const input = e.target;
            const file = input && input.files && input.files[0];
            await this.importSav(file);
            if (input) input.value = ''; // the same file can be chosen again
        });
    }

    // ==== LINK: two-player link cable (js/link.js) ==========================================
    // While a link transport is attached (connecting, waiting or connected):
    //  - turbo and rewind are refused (they would run this side's time faster than the
    //    partner's or rewrite history the partner already reacted to); turbo is switched off
    //    when a link is set up;
    //  - pause / the menu / a hidden tab simply stop this side: the partner's transfers time
    //    out (its game reads 0xFF, as with no cable) and requests held here meanwhile are
    //    dropped as stale on resume (see js/link.js);
    //  - loading a savestate or resetting is allowed: the link endpoint forgets the in-flight
    //    exchange and re-sends a request still awaited, so nothing deadlocks; the partner's
    //    game is not rolled back, so games may notice the jump;
    //  - closing / leaving the page tells the partner (bye).

    linkInit() {
        this.link = new LinkPort();
        this.link.attachIO(this.io);
        this.link.onstatus = (state) => this.linkStatusChanged(state);
        this.linkHostSession = null; // host: { transport, offer, acceptAnswer } until connected
        this.linkBusy = false;
        this.linkWasConnected = false;
        this.linkPrefs = this.linkLoadPrefs();
        // Infrared: the partner's LED state is our sensor input while the cable is connected
        this.link.onAux('ir', (v) => this.mmu.irIn(v === 1 || v === true));
        this.iceLoad();
        this.linkBindUI();
        this.linkSyncUI();
        this.iceRender();
        this.linkStatusChanged(this.link.state);
        if (typeof window !== 'undefined' && window.addEventListener) {
            window.addEventListener('pagehide', () => this.link.disconnect());
        }
    }

    linkActive() {
        const s = this.link ? this.link.state : 'off';
        return s !== 'off' && s !== 'closed';
    }

    // True (and explains it in the status line) when `what` must not run while linked.
    linkBlocks(what) {
        if (!this.linkActive()) return false;
        this.setStatus(what + ' is off while the link cable is in use');
        return true;
    }

    linkLoadPrefs() {
        const d = { mode: 'local', room: 'gbc', stun: false, stunUrl: DEFAULT_STUN_URL };
        try {
            const p = JSON.parse(localStorage.getItem('gb_link') || 'null');
            if (p && typeof p === 'object') {
                if (['local', 'host', 'join'].includes(p.mode)) d.mode = p.mode;
                if (typeof p.room === 'string' && p.room.trim()) d.room = p.room.trim().slice(0, 40);
                d.stun = !!p.stun;
                if (typeof p.stunUrl === 'string') d.stunUrl = p.stunUrl.trim().slice(0, 200);
            }
        } catch (e) { /* defaults */ }
        return d;
    }

    linkReadForm() {
        const p = this.linkPrefs;
        const mode = $('link-mode');
        if (mode && ['local', 'host', 'join'].includes(mode.value)) p.mode = mode.value;
        const room = $('link-room');
        if (room) p.room = String(room.value || '').trim().slice(0, 40) || 'gbc';
        const stun = $('link-stun');
        if (stun) p.stun = !!stun.checked;
        const url = $('link-stun-url');
        if (url) p.stunUrl = String(url.value || '').trim().slice(0, 200);
        try { localStorage.setItem('gb_link', JSON.stringify(p)); } catch (e) { /* not persisted */ }
        return p;
    }

    linkSyncUI() {
        const p = this.linkPrefs;
        const set = (id, prop, v) => { const el = $(id); if (el) el[prop] = v; };
        set('link-mode', 'value', p.mode);
        set('link-room', 'value', p.room);
        set('link-stun', 'checked', p.stun);
        set('link-stun-url', 'value', p.stunUrl);
        set('link-local', 'hidden', p.mode !== 'local');
        set('link-rtc', 'hidden', p.mode === 'local');
        set('link-host', 'hidden', p.mode !== 'host');
        set('link-join', 'hidden', p.mode !== 'join');
    }

    linkBindUI() {
        const on = (id, type, fn) => { const el = $(id); if (el) el.addEventListener(type, fn); };
        on('btn-link', 'click', () => this.openMenu('sec-link'));
        on('link-mode', 'change', () => { this.linkReadForm(); this.linkSyncUI(); this.linkMessage(''); });
        for (const id of ['link-room', 'link-stun', 'link-stun-url']) on(id, 'change', () => this.linkReadForm());
        on('link-local-connect', 'click', () => this.linkConnectLocal());
        on('link-host-start', 'click', () => this.linkHost());
        on('link-answer-accept', 'click', () => this.linkAcceptAnswer());
        on('link-join-start', 'click', () => this.linkJoin());
        on('link-offer-copy', 'click', () => this.linkCopy('link-offer-out', 'link-offer-copy'));
        on('link-answer-copy', 'click', () => this.linkCopy('link-answer-out', 'link-answer-copy'));
        on('link-disconnect', 'click', () => this.linkDisconnect());
        on('link-ice-add', 'click', () => this.iceAdd());
        for (const id of ['link-ice-url', 'link-ice-user', 'link-ice-cred']) {
            on(id, 'keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); this.iceAdd(); } });
        }
        for (let i = 1; i <= ICE_ROWS; i++) on('link-ice-' + i + '-del', 'click', () => this.iceRemove(i - 1));
    }

    // Plugs a transport into the link port (replacing any previous one).
    linkUse(transport) {
        if (this.printer) { // the printer sits in the same port
            this.printerDisconnect();
            this.setStatus('Printer disconnected: the link cable uses the same port');
        }
        if (this.turboMode) this.toggleTurbo();
        this.cancelRewind();
        this.link.connect(transport);
    }

    // ---- Custom ICE servers (WebRTC): STUN / TURN entries the user adds; stored in this browser ----
    // Nothing is contacted unless an entry is added here or the STUN box above is ticked.

    iceLoad() {
        let list = [];
        try { list = JSON.parse(localStorage.getItem('gb_link_ice') || '[]'); } catch (e) { list = []; }
        try { this.link.setIceServers(Array.isArray(list) ? list.slice(0, ICE_ROWS) : []); } catch (e) { this.link.setIceServers([]); }
    }

    iceSave() {
        try {
            const list = this.link.getIceServers();
            if (list.length) localStorage.setItem('gb_link_ice', JSON.stringify(list));
            else localStorage.removeItem('gb_link_ice');
        } catch (e) { this.iceError('Not saved (storage full?)'); }
    }

    iceError(text) {
        const el = $('link-ice-error');
        if (el) el.textContent = text;
    }

    iceAdd() {
        const val = (id) => ($(id) ? String($(id).value || '').trim() : '');
        const url = val('link-ice-url'), user = val('link-ice-user'), cred = val('link-ice-cred');
        const list = this.link.getIceServers();
        if (!url) { this.iceError('Enter a server URL (stun:host:port or turn:host:port).'); return false; }
        if (list.length >= ICE_ROWS) { this.iceError('Too many servers (max ' + ICE_ROWS + ').'); return false; }
        const entry = { urls: url };
        if (user) entry.username = user;
        if (cred) entry.credential = cred;
        try {
            this.link.setIceServers([...list, entry]); // validates; on an error the old list stays
        } catch (e) {
            this.iceError(e && e.message ? e.message : String(e));
            return false;
        }
        this.iceError('');
        for (const id of ['link-ice-url', 'link-ice-user', 'link-ice-cred']) if ($(id)) $(id).value = '';
        this.iceSave();
        this.iceRender();
        return true;
    }

    iceRemove(i) {
        const list = this.link.getIceServers();
        if (i < 0 || i >= list.length) return;
        list.splice(i, 1);
        try { this.link.setIceServers(list); } catch (e) { return; }
        this.iceError('');
        this.iceSave();
        this.iceRender();
    }

    iceRender() {
        const list = this.link.getIceServers();
        for (let i = 1; i <= ICE_ROWS; i++) {
            const row = $('link-ice-' + i + '-row');
            if (!row) continue;
            const e = list[i - 1];
            row.style.display = e ? 'flex' : 'none';
            if (!e) continue;
            const text = $('link-ice-' + i + '-text');
            const urls = Array.isArray(e.urls) ? e.urls.join(', ') : e.urls;
            if (text) text.textContent = urls + (e.username ? ' (user ' + e.username + ')' : '');
            const del = $('link-ice-' + i + '-del');
            if (del && del.setAttribute) del.setAttribute('aria-label', 'Remove ICE server ' + urls);
        }
        const none = $('link-ice-empty');
        if (none) none.style.display = list.length ? 'none' : 'block';
    }

    linkConnectLocal() {
        const p = this.linkReadForm();
        this.linkHostSession = null;
        try {
            this.linkUse(new BroadcastTransport(p.room));
            this.linkMessage('Room "' + p.room + '": open this page in another tab or window and connect to the same room.');
        } catch (e) {
            this.linkError(e);
        }
    }

    // The STUN server is only used when the user ticked the box.
    linkStunUrl() {
        const p = this.linkReadForm();
        return p.stun ? (p.stunUrl || DEFAULT_STUN_URL) : '';
    }

    async linkHost() {
        if (this.linkBusy) return;
        this.linkBusy = true;
        this.linkDisconnect();
        const out = $('link-offer-out');
        if (out) out.value = '';
        this.linkMessage('Creating the offer code...');
        try {
            const h = await createRtcHost(this.link.rtcOptions({ stunUrl: this.linkStunUrl() }));
            this.linkHostSession = h;
            this.linkUse(h.transport);
            if (out) out.value = h.offer;
            this.linkMessage('Send the offer code to the other player, then paste their answer code below.');
        } catch (e) {
            this.linkError(e);
        } finally {
            this.linkBusy = false;
        }
    }

    async linkAcceptAnswer() {
        const h = this.linkHostSession;
        if (!h || h.transport !== this.link.transport) { this.linkMessage('Create an offer code first.'); return; }
        try {
            await h.acceptAnswer($('link-answer-in') ? $('link-answer-in').value : '');
            this.linkMessage('Connecting...');
        } catch (e) {
            this.linkError(e);
        }
    }

    async linkJoin() {
        if (this.linkBusy) return;
        this.linkBusy = true;
        const code = $('link-offer-in') ? $('link-offer-in').value : '';
        this.linkDisconnect();
        const out = $('link-answer-out');
        if (out) out.value = '';
        this.linkMessage('Creating the answer code...');
        try {
            const g = await createRtcGuest(code, this.link.rtcOptions({ stunUrl: this.linkStunUrl() }));
            this.linkUse(g.transport);
            if (out) out.value = g.answer;
            this.linkMessage('Send the answer code back to the host.');
        } catch (e) {
            this.linkError(e);
        } finally {
            this.linkBusy = false;
        }
    }

    linkDisconnect() {
        this.linkHostSession = null;
        this.link.disconnect();
    }

    linkCopy(fromId, btnId) {
        const el = $(fromId), btn = $(btnId);
        if (!el || !el.value) return;
        const done = (ok) => {
            if (!btn) return;
            btn.textContent = ok ? 'COPIED!' : 'SELECT + COPY';
            setTimeout(() => { btn.textContent = 'COPY'; }, 1000);
        };
        const legacy = () => {
            let ok = false;
            try { el.select(); ok = !!document.execCommand('copy'); } catch (e) { ok = false; }
            done(ok);
        };
        if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(el.value).then(() => done(true), legacy);
        } else {
            legacy();
        }
    }

    linkMessage(text) {
        const el = $('link-message');
        if (el) el.textContent = text;
    }

    linkError(e) {
        this.linkMessage('Error: ' + (e && e.message ? e.message : String(e)));
    }

    linkStatusChanged(state) {
        const text = {
            off: 'NOT CONNECTED', connecting: 'CONNECTING...', waiting: 'WAITING FOR THE OTHER PLAYER',
            connected: 'CONNECTED', closed: 'DISCONNECTED',
        }[state] || String(state).toUpperCase();
        const el = $('link-status');
        if (el) el.textContent = text;
        const btn = $('link-disconnect');
        if (btn) btn.disabled = state === 'off';
        const head = $('btn-link');
        if (head) head.classList.toggle('active', state === 'connected');
        if (state === 'connected') {
            if (this.turboMode) this.toggleTurbo();
            this.linkHostSession = null;
            this.linkMessage('');
            if (!this.linkWasConnected) {
                this.setStatus('Link cable connected');
                this.linkWasConnected = true;
                this.irOutChanged(!!this.mmu.irLedOut); // tell the partner where our IR LED stands
            }
        } else {
            this.mmu.irIn(false); // no partner: no light
            if (this.linkWasConnected) {
                this.linkWasConnected = false;
                this.setStatus('Link cable disconnected');
            }
        }
    }

    // The emulated IR LED (CGB port / HuC cartridges) changed: the partner's sensor sees it.
    irOutChanged(on) {
        const link = this.link;
        if (!link || !link.connected) return;
        try { link.sendAux('ir', on ? 1 : 0); } catch (e) { console.warn('IR not sent:', e); }
    }
    // ==== /LINK ================================================================================

    // ==== Hardware extras: rumble, SGB pads 2-4, user boot ROM ====================================

    hardwareInit() {
        const on = (id, type, fn) => { const el = $(id); if (el) el.addEventListener(type, fn); };
        on('opt-rumble', 'change', () => {
            this.settings.set('rumble', !!$('opt-rumble').checked);
            if (!this.settings.get('rumble')) this.rumbleSilence();
            else if (this.mmu.rumbleOn) this.rumbleChanged(true);
        });
        on('bootrom-file', 'change', async (e) => {
            const input = e.target;
            const file = input && input.files && input.files[0];
            await this.loadUserBootRom(file);
            if (input) input.value = ''; // the same file can be chosen again
        });
        on('bootrom-clear', 'click', () => this.clearUserBootRom());
        if (typeof window !== 'undefined' && window.addEventListener) {
            window.addEventListener('gamepadconnected', () => this.updatePads());
            window.addEventListener('gamepaddisconnected', () => this.updatePads());
        }
        this.sgb.onPlayersChange(() => this.updatePads());
        this.updatePads();
        this.userBootRom = null;     // { name, kind, size, stored } while a boot ROM is installed
        this.bootRomMessage = '';
        this.bootRomReady = this.restoreUserBootRom();
    }

    // ---- Rumble: Gamepad vibration (dual-rumble) and navigator.vibrate on phones ----------------
    // The motor of a rumble cartridge is on or off; a vibration effect has a length, so it is
    // renewed from the frame loop while the motor stays on.

    rumbleChanged(on) {
        if (!on || !this.settings.get('rumble')) { this.rumbleSilence(); return; }
        this.rumbleActive = true;
        this.rumblePulse(performance.now());
    }

    rumblePulse(now) {
        this.rumbleLast = now;
        const pad = this.connectedPads()[0];
        const act = pad && pad.vibrationActuator;
        if (act && typeof act.playEffect === 'function') {
            try {
                const p = act.playEffect('dual-rumble', { startDelay: 0, duration: RUMBLE_PULSE_MS, weakMagnitude: 0.5, strongMagnitude: 1 });
                if (p && typeof p.catch === 'function') p.catch(() => {});
            } catch (e) { /* this pad cannot rumble */ }
        }
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            try { navigator.vibrate(RUMBLE_PULSE_MS); } catch (e) { /* not allowed (no user gesture yet) */ }
        }
    }

    rumbleSilence() {
        if (!this.rumbleActive) return;
        this.rumbleActive = false;
        const pad = this.connectedPads()[0];
        const act = pad && pad.vibrationActuator;
        if (act && typeof act.reset === 'function') {
            try { const p = act.reset(); if (p && typeof p.catch === 'function') p.catch(() => {}); } catch (e) { /* ignore */ }
        }
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            try { navigator.vibrate(0); } catch (e) { /* ignore */ }
        }
    }

    // ---- Gamepads for the Super Game Boy's players 2-4 -------------------------------------------
    // Player 1 is the joypad of the IO (keys, touch, the pad io.pollGamepad picks); the pads after
    // it are players 2-4 of an SGB game that asked for several players (MLT_REQ).

    // Connected gamepads, player 1's pad first (io.pollGamepad: the first one with the standard mapping).
    connectedPads() {
        const list = typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : null;
        const pads = [];
        if (list) for (let i = 0; i < list.length; i++) if (list[i] && list[i].connected !== false) pads.push(list[i]);
        const k = pads.findIndex((p) => p.mapping === 'standard');
        if (k > 0) pads.unshift(pads.splice(k, 1)[0]);
        return pads;
    }

    padButtons(pad) {
        const b = this.settings.bindings, bt = pad.buttons, ax = pad.axes;
        const x = ax && ax.length > 0 ? ax[0] : 0;
        const y = ax && ax.length > 1 ? ax[1] : 0;
        return {
            right: b.padPressed('right', bt) || x > 0.5, left: b.padPressed('left', bt) || x < -0.5,
            up: b.padPressed('up', bt) || y < -0.5, down: b.padPressed('down', bt) || y > 0.5,
            a: b.padPressed('a', bt), b: b.padPressed('b', bt),
            select: b.padPressed('select', bt), start: b.padPressed('start', bt),
        };
    }

    updatePads() {
        const pads = this.connectedPads();
        const n = Math.max(1, Math.min(4, pads.length));
        if (n !== this.padCount || !this.padsKnown) { this.padCount = n; this.padsKnown = true; this.sgb.setPlayers(n); }
        if (this.sgb.players > 1) {
            for (let i = 1; i < 4; i++) this.sgb.setPlayerInput(i, i < pads.length ? this.padButtons(pads[i]) : {});
        }
    }

    // ---- Boot ROM: a file the user supplies, kept in IndexedDB (never bundled, never fetched) -------

    async restoreUserBootRom() {
        try {
            const rec = await this.stateStore.get(BOOT_ROM_KEY);
            if (rec && rec.bytes) {
                const bytes = new Uint8Array(rec.bytes);
                const r = this.mmu.loadBootRom(bytes);
                if (r.ok) this.userBootRom = { name: String(rec.name || 'boot ROM'), kind: r.kind, size: bytes.length, stored: true };
            }
        } catch (e) { /* no IndexedDB: no stored boot ROM */ }
        this.syncBootRomUI();
    }

    async loadUserBootRom(file) {
        if (!file) return false;
        let bytes;
        try {
            bytes = new Uint8Array(await file.arrayBuffer());
        } catch (e) {
            this.bootRomMessage = 'Could not read ' + file.name;
            this.syncBootRomUI();
            return false;
        }
        const r = this.mmu.loadBootRom(bytes);
        if (!r.ok) {
            this.bootRomMessage = r.reason || 'Not a boot ROM';
            this.syncBootRomUI();
            return false;
        }
        let stored = true;
        try {
            await this.stateStore.set(BOOT_ROM_KEY, { name: String(file.name).slice(0, 80), bytes: bytes.slice(), savedAt: Date.now() });
        } catch (e) { stored = false; }
        this.userBootRom = { name: String(file.name).slice(0, 80), kind: r.kind, size: bytes.length, stored };
        this.bootRomMessage = stored ? '' : 'Could not store it in this browser: it is used until the page is closed.';
        this.syncBootRomUI();
        return true;
    }

    async clearUserBootRom() {
        this.mmu.loadBootRom(null);
        this.userBootRom = null;
        this.bootRomMessage = '';
        try { await this.stateStore.delete(BOOT_ROM_KEY); } catch (e) { /* nothing stored */ }
        this.syncBootRomUI();
        return true;
    }

    syncBootRomUI() {
        const el = $('bootrom-status');
        const b = this.userBootRom;
        if (el) {
            el.textContent = (b
                ? 'Boot ROM: ' + (b.kind === 'cgb' ? 'CGB' : 'DMG') + ', ' + b.size + ' bytes (' + b.name + '). Used when a game is loaded or reset.'
                : 'Boot ROM: none (games start right after the boot logo).') + (this.bootRomMessage ? ' ' + this.bootRomMessage : '');
        }
        const clear = $('bootrom-clear');
        if (clear) clear.disabled = !b;
    }

    // ==== /Hardware extras =====================================================================

    // ==== PRINTER: Game Boy Printer on the serial port (js/printer.js) ===============================
    // The printer replaces the link cable in the port: connecting one disconnects the other.
    // The paper shows the strips printed so far, one below the other.

    printerInit() {
        this.printer = null;
        this.printerStrips = [];   // [{ id, page }], oldest first
        const on = (id, type, fn) => { const el = $(id); if (el) el.addEventListener(type, fn); };
        on('btn-printer', 'click', () => this.openMenu('sec-printer'));
        on('printer-connect', 'click', () => this.printerConnect());
        on('printer-disconnect', 'click', () => this.printerDisconnect());
        on('printer-save', 'click', () => this.printerSave());
        on('printer-clear', 'click', () => this.printerClear());
        this.printerDraw();
        this.printerSyncUI();
    }

    printerMessage(text) {
        const el = $('printer-message');
        if (el) el.textContent = text;
    }

    printerConnect() {
        if (this.printer) return true;
        let note = '';
        if (this.linkActive()) {
            this.linkDisconnect();
            note = 'Link cable disconnected: the printer uses the same port. ';
        }
        const p = new GBPrinter();
        p.onPage((page) => this.printerPage(page));
        p.attachIO(this.io);
        this.printer = p;
        this.printerSyncUI();
        this.printerMessage(note + 'Printer connected. Print from the game.');
        this.setStatus(note + 'Printer connected');
        return true;
    }

    printerDisconnect() {
        const p = this.printer;
        if (!p) return false;
        p.detachIO();
        this.printer = null;
        this.printerSyncUI();
        this.printerMessage('Printer disconnected.');
        this.setStatus('Printer disconnected');
        return true;
    }

    printerPage(page) {
        const i = this.printerStrips.findIndex((s) => s.id === page.strip);
        if (i >= 0) this.printerStrips[i] = { id: page.strip, page }; // the same strip grew: redraw it
        else {
            this.printerStrips.push({ id: page.strip, page });
            if (this.printerStrips.length > PRINTER_STRIPS) this.printerStrips.shift();
        }
        this.printerDraw();
        this.printerMessage('Strip ' + page.strip + ': ' + page.height + ' lines' + (page.final ? '' : ' (the next print may continue it)'));
    }

    printerDraw() {
        const canvas = $('printer-canvas');
        const strips = this.printerStrips;
        if (!canvas) return;
        let h = 0;
        for (const s of strips) h += s.page.height + (h ? PRINTER_GAP : 0);
        canvas.width = 160;
        canvas.height = Math.max(1, h); // resizing clears the canvas
        const ctx = canvas.getContext ? canvas.getContext('2d') : null;
        if (canvas.style) canvas.style.display = strips.length ? 'block' : 'none';
        const none = $('printer-empty');
        if (none) none.style.display = strips.length ? 'none' : 'block';
        if (!ctx) return;
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, 160, canvas.height);
        let y = 0;
        for (const s of strips) {
            const img = new ImageData(s.page.width, s.page.height);
            img.data.set(pageToRGBA(s.page));
            ctx.putImageData(img, 0, y);
            y += s.page.height + PRINTER_GAP;
        }
    }

    printerSave() {
        const canvas = $('printer-canvas');
        if (!this.printerStrips.length) { this.printerMessage('Nothing printed yet.'); return false; }
        if (!canvas || typeof canvas.toBlob !== 'function') { this.printerMessage('Saving images is not supported here.'); return false; }
        const name = (this.romLoaded ? this.romTitle() : 'printer') + '-print.png';
        canvas.toBlob((blob) => {
            if (!blob) { this.printerMessage('Saving failed.'); return; }
            this.downloadBlob(blob, name);
            this.printerMessage('Saved ' + name);
        }, 'image/png');
        return true;
    }

    printerClear() {
        this.printerStrips = [];
        this.printerDraw();
        this.printerMessage('Paper cleared.');
    }

    printerSyncUI() {
        const on = !!this.printer;
        const st = $('printer-status');
        if (st) st.textContent = on ? 'CONNECTED' : 'NOT CONNECTED';
        const c = $('printer-connect'), d = $('printer-disconnect');
        if (c) c.disabled = on;
        if (d) d.disabled = !on;
        const head = $('btn-printer');
        if (head && head.classList) head.classList.toggle('active', on);
    }
    // ==== /PRINTER ==============================================================================

    // Offline support: only over http(s); file:// has no service workers.
    registerServiceWorker() {
        if (typeof navigator === 'undefined' || !navigator.serviceWorker || typeof location === 'undefined'
            || !/^https?:$/.test(location.protocol)) return null;
        try {
            return Promise.resolve(navigator.serviceWorker.register('sw.js')).catch((e) => console.warn("Service worker not registered", e));
        } catch (e) {
            return null;
        }
    }

    // ---- Main loop ---------------------------------------------------------

    // One animation frame: gamepads, then the emulation of this frame's cycle budget (runJob).
    // The budget runs in one piece, exactly as before, unless a link transfer is hot (see runJob).
    loop(timestamp) {
        if (!this.running) return;
        if (this.accuracyDirty) this.applyAccuracy(true); // between frames, never inside a job
        if (typeof this.io.pollGamepad === 'function') this.io.pollGamepad();
        if (this.sgb.players > 1) this.updatePads(); // SGB multiplayer: pads 2-4
        if (this.rumbleActive) {
            const now = performance.now();
            if (now - this.rumbleLast >= RUMBLE_PULSE_MS - 50) this.rumblePulse(now);
        }

        if (this.rewinding) {
            try {
                this.rewindStep();
            } catch (e) {
                console.error("Rewind failed:", e);
                this.cancelRewind();
                this.rewindBuf.clear();
            }
            this.frameId = requestAnimationFrame((t) => this.loop(t));
            return;
        }

        if (this.lastTime === 0) this.lastTime = timestamp;
        const elapsed = timestamp - this.lastTime;
        this.lastTime = timestamp;

        // Cap wall time so a stalled tab does not produce a huge burst of cycles
        const safeElapsed = Math.min(elapsed, 100);

        let speedMult = 1;
        if (this.io.doubleSpeed) speedMult = 2;
        if (this.turboMode) speedMult *= 3;
        if (this.mmu.sgbModel === 'sgb') speedMult *= SGB_CLOCK_RATIO;

        // GB clock: 4194.304 cycles per ms, plus any remainder from the previous frame
        const budget = safeElapsed * 4194.304 * speedMult + this.cycleDebt;

        this.job = { timestamp, budget, cyclesRun: 0, frameReady: false };
        this.runJob(this.runToken);
    }

    // Hands control to the event loop for one task and then calls fn (MessageChannel: no timer
    // clamping, so a link message that arrived meanwhile is handled within a fraction of a
    // millisecond). Tests replace this method to step the continuation by hand.
    scheduleSlice(fn) {
        if (typeof MessageChannel === 'undefined') { setTimeout(fn, 0); return; }
        let ch = this.yieldChan;
        if (!ch) {
            ch = this.yieldChan = new MessageChannel();
            ch.port1.onmessage = () => { const f = this.yieldFn; this.yieldFn = null; if (f) f(); };
            if (typeof ch.port1.unref === 'function') ch.port1.unref(); // Node: do not keep the process alive
        }
        this.yieldFn = fn;
        ch.port2.postMessage(0);
    }

    // Emulates this.job's cycle budget. While the link cable is idle (link.sliceCycles() is
    // Infinity) the whole budget is one slice: one extra method call per frame, otherwise the loop
    // is the plain one. While a transfer is hot the budget is cut into slices of sliceCycles()
    // and the loop yields to the event loop between them (scheduleSlice), so the partner's
    // reply is delivered after a fraction of a millisecond instead of after the frame. Slices
    // only decide where the instruction stream pauses: the emulated result is the same. The frame
    // is finished (render, timing, next animation frame) after its last slice. `token` is the
    // runToken the job was started under: stop() / start() invalidate a waiting continuation.
    runJob(token) {
        if (!this.running || token !== this.runToken) return;
        const job = this.job;
        if (!job) return;
        const { timestamp, budget } = job;

        const cpu = this.cpu;
        const ppu = this.ppu;
        const io = this.io;
        const mmu = this.mmu;

        const canSkip = typeof ppu.cyclesUntilNextEvent === 'function'
            && typeof io.cyclesUntilNextIrq === 'function'
            && typeof cpu.idle === 'function';

        let cyclesRun = job.cyclesRun;
        let frameReady = job.frameReady;
        // DEBUGGER: with the panel open the instruction loop below is skipped (limit 0) and
        // this.dbg.run() runs the slice instead; closed, the loop is exactly what it was.
        const dbgOn = this.dbg.active;

        try {
          for (;;) {
            const before = cyclesRun;
            const slice = this.link.sliceCycles(); // Infinity unless a link transfer is hot
            const target = budget - cyclesRun > slice ? cyclesRun + Math.max(slice, 1) : budget;
            const runLimit = dbgOn ? 0 : target;
            while (cyclesRun < runLimit) {
                let cycles;
                if (canSkip && cpu.halted && (mmu.ie & mmu.io[0x0F] & 0x1F) === 0) {
                    // HALT with no pending interrupt: skip ahead to the next event
                    const ds = io.doubleSpeed;
                    let n = ppu.cyclesUntilNextEvent();      // in system cycles
                    if (ds) n *= 2;                            // -> CPU cycles
                    const t = io.cyclesUntilNextIrq();         // already CPU cycles
                    if (t < n) n = t;
                    const left = budget - cyclesRun;
                    if (left < n) n = left;
                    n &= ~3;                                   // whole machine cycles
                    cycles = n > 4 ? cpu.idle(n) : cpu.step();
                } else {
                    cycles = cpu.step();
                }
                // PPU, APU and timers have already been advanced by the CPU
                cyclesRun += cycles;

                if (ppu.frameComplete) {
                    ppu.frameComplete = false;
                    frameReady = true;
                    this.frameCount++;
                    this.sramFrames++;
                    if (this.cheatRam) this.cheats.applyRam(this.cheatWrite);
                    if (this.rewindOn && ++this.rewindFrames >= REWIND_INTERVAL) {
                        this.rewindFrames = 0;
                        this.captureRewind();
                    }
                }
            }

            if (dbgOn) { // DEBUGGER
                const r = this.dbg.run(target - cyclesRun);
                cyclesRun += r.cycles;
                if (r.frames > 0 && this.cheatRam) this.cheats.applyRam(this.cheatWrite);
                if (r.frames > 0) { frameReady = true; this.frameCount += r.frames; this.sramFrames += r.frames; }
                if (r.stopped) { ppu.renderFrame(); this.dbgHalt(r.hit ? r.hit.text : 'Stopped'); return; }
            }

            if (cyclesRun >= budget || cyclesRun === before) break; // done (or no progress: do not spin)
            // sliced: let the event loop deliver link messages, then go on with the same frame
            job.cyclesRun = cyclesRun;
            job.frameReady = frameReady;
            this.scheduleSlice(() => this.runJob(token));
            return;
          }

            this.job = null;
            this.cycleDebt = budget - cyclesRun; // <= 0: overshoot carried to next call

            // Render once per loop call, not once per completed frame (matters in turbo)
            if (frameReady) {
                ppu.renderFrame();
                this.lastFrameTime = timestamp;
            } else if (timestamp - this.lastFrameTime >= 2000) {
                // No frame for 2s (LCD off): present whatever the PPU has
                ppu.renderFrame();
                this.lastFrameTime = timestamp;
            }

            if (this.sramFrames >= 120) {
                this.sramFrames = 0;
                this.flushBatteryRam();
            }
        } catch (e) {
            console.error("Emulator Crash:", e);
            this.stop();
            document.getElementById('status-text').textContent = "CRASHED (See Console)";
            this.toggleDebug(); // Auto-open debug
            return;
        }

        // FPS Calculation
        const now = performance.now();
        if (now - this.lastFpsTime >= 1000) {
            if (this.fpsEnabled) {
                const fps = Math.round((this.frameCount * 1000) / (now - this.lastFpsTime));
                document.getElementById('fps-counter').textContent = `FPS: ${fps}`;
            }
            this.frameCount = 0;
            this.lastFpsTime = now;
        }

        this.frameId = requestAnimationFrame((t) => this.loop(t));
    }
}

// Initialise once the DOM is ready (the script may be injected after DOMContentLoaded)
function initEmulator() {
    const gb = new Gameboy();
    window.gb = gb; // For debugging
    // Offline support (http/https only); registered after load so it never competes with startup
    if (document.readyState === 'complete') gb.registerServiceWorker();
    else window.addEventListener('load', () => gb.registerServiceWorker());
}
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initEmulator);
} else {
    initEmulator();
}

return {  };
})();
})();
