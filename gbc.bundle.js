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
const EXTRA_ACTIONS = ['turbo', 'rewind', 'pause', 'quicksave', 'quickload', 'nextslot', 'fullscreen', 'mute'];
const ACTIONS = [...BUTTON_ACTIONS, ...EXTRA_ACTIONS];
// Actions that can also be bound to a gamepad button.
const PAD_ACTIONS = [...BUTTON_ACTIONS, 'turbo', 'rewind', 'pause'];

const DEFAULT_KEYS = {
    up: ['ArrowUp'], down: ['ArrowDown'], left: ['ArrowLeft'], right: ['ArrowRight'],
    a: ['x', 'a'], b: ['z', 'y', 's'], start: ['Enter'], select: ['Shift'],
    turbo: ['Numpad0'], rewind: ['Backspace'], pause: ['p'],
    quicksave: ['F5'], quickload: ['F7'], nextslot: ['F8'], fullscreen: ['f'], mute: ['m'],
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
    bindings: null,
};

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

return { BUTTON_ACTIONS, EXTRA_ACTIONS, ACTIONS, PAD_ACTIONS, DEFAULT_KEYS, DEFAULT_PAD, ACTION_LABELS, keyToken, keyLabel, padLabel, Bindings, SETTINGS_KEY, DEFAULT_SETTINGS, Settings };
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

// ---- js/cpu.js ----
__modules["cpu"] = (function () {
// Sharp SM83 (Game Boy / Game Boy Color) CPU core.
//
// Timing is reported in T-cycles (4 per M-cycle) at the CPU clock.
// Flags live in `f` as Z N H C 0 0 0 0 and are computed with plain bit
// arithmetic; opcode decode is a single dense switch so V8 can build a
// jump table.
//
// M-cycle timing: every opcode performs its bus accesses and internal delays
// in the documented M-cycle order. Each M-cycle adds 4 to `pend` (T-cycles of
// the current instruction the rest of the machine has not seen yet). An
// access happens at the END of its M-cycle: before an access that can observe
// or change peripheral state (VRAM 8000-9FFF, OAM/unusable FE00-FEFF, I/O
// FF00-FF7F, IE FFFF) the peripherals are advanced by `pend` (sync()). ROM,
// cartridge RAM, WRAM and HRAM accesses only accumulate. step() flushes the
// remainder, so after it returns every component is at the same time.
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

const FZ = 0x80; // Zero
const FN = 0x40; // Subtract
const FH = 0x20; // Half carry
const FC = 0x10; // Carry

// Bits of CPU.special: rare states that force step() onto its slow path.
const S_HALTED = 1;    // in HALT, waiting for an interrupt
const S_EI = 2;        // EI executed: IME turns on after the next instruction
const S_HALT_BUG = 4;  // next opcode fetch does not increment PC
const S_LOCKED = 8;    // executed an illegal opcode: the CPU hangs until reset()

// Interrupts are sampled at the end of the opcode-fetch M-cycle of the next
// instruction (the fetched opcode is then discarded and the dispatch goes on
// for 4 more M-cycles). To sample them with the peripherals up to date, step()
// leaves the peripherals advanced through that fetch M-cycle: between steps
// they are LOOKAHEAD T-cycles ahead of the instruction boundary and `pend`
// starts at -LOOKAHEAD.
const LOOKAHEAD = 4;
const APU_BATCH = 128; // see advance()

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

        // State
        this.ime = false;  // Interrupt Master Enable
        this.special = 0;  // S_* bits; exposed as halted / eiPending / haltBug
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
    reset(isCGB = false, cgbFeatures = isCGB) {
        if (isCGB && !cgbFeatures) {
            this.a = 0x11;
            this.f = 0x80;
            this.b = 0x00; this.c = 0x00;
            this.d = 0x00; this.e = 0x08;
            this.h = 0x00; this.l = 0x7C;
        } else if (isCGB) {
            this.a = 0x11;
            this.f = 0x80;
            this.b = 0x00; this.c = 0x00;
            this.d = 0xFF; this.e = 0x56;
            this.h = 0x00; this.l = 0x0D;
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
    advance(c) {
        const io = this.io;
        const mmu = this.mmu;
        if (mmu.dmaState !== 0) mmu.stepDma(c >> 2);
        const sys = io.doubleSpeed ? (c >> 1) : c;
        this.ppu.step(sys);
        const a = this.apuPend + sys;
        if (a >= APU_BATCH) { this.apuPend = 0; this.apu.step(a); } else this.apuPend = a;
        io.updateTimers(c);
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
        if (c > 0 && this.bus !== null) {
            this.pend = 0;
            this.flushed += c;
            this.advance(c);
        }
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
    rd(addr) {
        this.pend += 4;
        if (addr >= 0x8000 && (addr < 0xA000 || (addr >= 0xFE00 && (addr < 0xFF80 || addr === 0xFFFF)))) {
            this.sync();
            if ((addr >= 0xFF10 && addr < 0xFF40) || addr === 0xFF76 || addr === 0xFF77) this.flushApu();
            else if (addr >= 0xFE00 && addr < 0xFF00 && this.ppu !== null) this.ppu.oamBug(OAMBUG_READ);
        }
        return this.mmu.readByte(addr);
    }

    wr(addr, val) {
        this.pend += 4;
        if (addr >= 0x8000 && (addr < 0xA000 || (addr >= 0xFE00 && (addr < 0xFF80 || addr === 0xFFFF)))) {
            this.sync();
            if (addr >= 0xFF10 && addr < 0xFF40) this.flushApu();
            else if (addr >= 0xFE00 && addr < 0xFF00 && this.ppu !== null) this.ppu.oamBug(OAMBUG_WRITE);
        }
        this.mmu.writeByte(addr, val);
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
            this.pend += 4;
            this.sync();
            this.ppu.oamBug(OAMBUG_READ_INC);
            return this.mmu.readByte(addr);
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

        if (this.special & S_HALTED) {
            if (pending === 0) {
                this.pend += 4;
                return this.endStep();
            }
            // Any pending interrupt ends HALT (even with IME=0). The M-cycle that
            // noticed it is the first of the dispatch (IME=1) or the opcode fetch
            // of the next instruction (IME=0): leaving HALT costs no extra cycle.
            this.special &= ~S_HALTED;
        }

        if (this.ime && pending !== 0) {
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
        const opcode = this.rd(pc);
        if (this.special & S_HALT_BUG) {
            this.special &= ~S_HALT_BUG; // HALT bug: PC is not incremented for this fetch
        } else {
            this.pc = (pc + 1) & 0xFFFF;
        }
        this.execute(opcode);
        if (ei && opcode !== 0xF3) this.ime = true;
        return this.endStep();
    }

    // Fast-forward `cycles` T-cycles (a positive multiple of 4) while halted.
    // Equivalent to cycles/4 halted step() calls in which no interrupt became
    // pending; the caller guarantees that (see IO.cyclesUntilNextIrq()).
    idle(cycles) {
        this.ticks += cycles;
        if (this.bus !== null) this.advance(cycles);
        return cycles;
    }

    // Interrupt dispatch, 5 M-cycles: two idle cycles, push PC high, push PC
    // low, jump. The interrupt to service is chosen between the two pushes:
    // an interrupt that became pending meanwhile can win, and if the high-byte
    // push overwrote IE (SP=0000) so that nothing is pending any more, the
    // dispatch is cancelled and PC becomes 0000.
    dispatch() {
        const mmu = this.mmu;
        this.ime = false;
        this.pend += 4;
        this.idu(this.sp);
        const pc = this.pc;
        let sp = (this.sp - 1) & 0xFFFF;
        this.wr(sp, pc >> 8);
        this.sync();
        const pending = mmu.ie & mmu.io[0x0F] & 0x1F;
        sp = (sp - 1) & 0xFFFF;
        this.wr(sp, pc & 0xFF);
        this.sp = sp;
        if (pending !== 0) {
            const bit = pending & -pending; // lowest set bit = highest priority
            mmu.io[0x0F] &= ~bit;
            // bit 1,2,4,8,16 -> vector 0x40,0x48,0x50,0x58,0x60
            this.pc = 0x40 + 8 * (31 - Math.clz32(bit));
        } else {
            this.pc = 0;
        }
        this.pend += 4;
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
        } else if (!this.ime) {
            // HALT bug: HALT is skipped and the following byte is read twice.
            this.special |= S_HALT_BUG;
        }
        // IME=1 with an interrupt already pending: HALT completes immediately and
        // the interrupt is serviced on the next step (return address = after HALT).
    }

    stop() {
        this.pc = (this.pc + 1) & 0xFFFF; // STOP is 2 bytes (10 00)
        this.sync(); // cycles so far run at the old speed / with the old DIV
        const io = this.mmu.ioHandler;
        if (io && this.mmu.cgbMode && io.prepareSpeedSwitch) {
            io.doubleSpeed = !io.doubleSpeed;
            io.prepareSpeedSwitch = false;
        }
        // STOP resets the DIV counter.
        if (io && typeof io.resetDiv === 'function') io.resetDiv();
        // Low-power STOP mode (wait for joypad) is not emulated: continue execution.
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
            locked: this.locked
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
    }
}

return { CPU };
})();

// ---- js/mmu.js ----
__modules["mmu"] = (function () {
// Memory management unit: cartridge mappers (none/MBC1/MBC2/MBC3/MBC5 in the MMU; MBC7, HuC1,
// HuC-3, Pocket Camera and MMM01 as mapper objects at the end of this file), VRAM/WRAM
// banking, IO dispatch, OAM DMA, CGB HDMA, battery saves, savestates.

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

const BATTERY_TYPES = new Set([0x03, 0x06, 0x09, 0x0D, 0x0F, 0x10, 0x13, 0x1B, 0x1E, 0x22, 0xFC, 0xFE, 0xFF]);
const RAM_SIZES = [0, 2048, 8192, 32768, 131072, 65536];
const RTC_TRAILER = 13; // 5 RTC registers + 8 byte ms timestamp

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

        this.opri = 0; // FF6C Object Priority Mode
        this.ie = 0;

        this.ppu = null;
        this.ppuBlocks = false;
        this.ioHandler = null;
        this.apu = null;

        this.cgbMode = false;     // cartridge uses CGB features (header flag 0x80/0xC0)
        this.cgbHardware = false; // running on CGB hardware (superset of cgbMode; DMG carts run in compatibility mode)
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
    attachAPU(apu) { this.apu = apu; apu.mmu = this; }

    // ------------------------------------------------------------------
    // ROM loading
    // ------------------------------------------------------------------
    loadRom(romData) {
        this.rom = romData;
        // MMM01 multicarts boot the menu in the last 32 KiB, which carries the real header
        const hdr = mmm01HeaderBase(romData);
        this.cgbMode = this.rom[hdr + 0x143] === 0x80 || this.rom[hdr + 0x143] === 0xC0;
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
        if (this.mapper) this.mapper.reset();

        // Banking state
        this.ramEnabled = false;
        this.ramBank = 0;
        this.bankingMode = 0;
        this.mbc1Low = 1;
        this.mbc1High = 0;
        this.mbc2Bank = 1;
        this.romBank = 1;
        this.rtcReg = -1;
        this.rtc.fill(0);
        this.rtcLatched.fill(0);
        this.rtcLatchState = 0xFF;
        this.rtcLast = this.now();
        this.rtcSub = 0;
        this.ramDirty = false;

        // Clear memory to prevent artifacts from previous games
        this.vram.fill(0);
        this.oam.fill(0);
        this.wram.fill(0);
        this.hram.fill(0);
        this.io.fill(0);
        this.io[0x0F] = 0x01; // the boot ROM leaves the VBlank request pending (IF reads E1)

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
        this.resetDma();

        this.updateBanks();

        if (this.verbose) {
            console.log(`Loading ROM size: ${romData.length} bytes, CGB: ${this.cgbMode}, MBC: ${this.mbcType} (Type 0x${type.toString(16)}), RAM: ${ramSize}, battery: ${this.hasBattery}`);
        }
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
            this.ramOffset = ramBanks > 0 ? (this.ramBank % ramBanks) * 8192 : 0;
        }

        this.vramOffset = this.vramBank * 8192 - 0x8000;
        this.wramOffset = (this.wramBank === 0 ? 1 : this.wramBank) * 4096 - 0xD000;
    }

    // ------------------------------------------------------------------
    // Reads
    // ------------------------------------------------------------------
    readByte(addr) {
        if (addr < 0x4000) {
            const v = this.rom[this.romBank0Offset + addr];
            return v === undefined ? 0xFF : v;
        }
        if (addr < 0x8000) {
            const v = this.rom[this.romBankOffset + addr];
            return v === undefined ? 0xFF : v;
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
        if (addr < 0xFEA0) {
            if (this.dmaActive || (this.ppuBlocks && this.ppu.oamBlocked())) return 0xFF;
            return this.oam[addr - 0xFE00];
        }
        if (addr < 0xFF00) {
            // Unusable area: 0 on DMG, repeating high-nibble pattern on CGB
            return this.cgbHardware ? (addr & 0xF0) | ((addr >> 4) & 0x0F) : 0;
        }
        if (addr < 0xFF80) return this.readIO(addr);
        if (addr < 0xFFFF) return this.hram[addr - 0xFF80];
        if (addr === 0xFFFF) return this.ie;
        return 0;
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
            case 0xFF56: return this.cgbMode ? ((this.io[0x56] & 0xC1) | 0x3E) : 0xFF; // RP: no IR light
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
        if (addr < 0xFEA0) {
            if (this.dmaActive || (this.ppuBlocks && this.ppu.oamWriteBlocked())) return;
            this.oam[addr - 0xFE00] = val;
            return;
        }
        if (addr < 0xFF00) return;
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
                    this.romBank = (val & 0x7F) || 1;
                    this.updateBanks();
                } else if (addr < 0x6000) {
                    if (val <= 0x03 || (val >= 0x08 && val <= 0x0C)) {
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
                }
                break;

            default: // ROM only: ignore; mapper objects handle their own registers
                if (this.mapper !== null) this.mapper.writeRom(addr, val);
                break;
        }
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
        if (this.hasRtc && u8.length >= size + RTC_TRAILER) {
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
            if (this.dmaStart === 0 && !this.dmaActive) { this.dmaState = this.hdmaRun ? 1 : 0; return; }
        }
        while (mcycles-- > 0 && this.dmaState !== 0) {
            if (this.dmaStart > 0 && --this.dmaStart === 0) {
                this.dmaSrc = this.dmaPendingSrc;
                this.dmaIndex = 0;
                this.dmaActive = true;
            }
            if (!this.dmaActive) continue;
            const i = this.dmaIndex;
            if (i < 160) {
                let src = this.dmaSrc + i;
                if (src >= 0xE000) src -= 0x2000;
                this.oam[i] = this.readByte(src);
                this.dmaIndex = i + 1;
            } else {
                this.dmaActive = false; // released one M-cycle after the last byte
                if (this.dmaStart === 0 && !this.hdmaRun) this.dmaState = 0;
            }
        }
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
            this.hdmaActive = false;
            this.hdmaRun = false;
            this.updateHdma5();
            return;
        }
        this.hdmaActive = (val & 0x80) !== 0;
        if (!this.hdmaActive || this.ppuInMode0()) this.hdmaRequest();
        else this.hdmaRun = false;
        this.updateHdma5();
    }

    /** STAT mode 0 (HBlank) or LCD off, as far as starting an HBlank transfer is concerned. */
    ppuInMode0() {
        const p = this.ppu;
        if (!p || typeof p.mode !== 'number') return false;
        return !(p.lcdc & 0x80) || p.mode === 0;
    }

    /** The PPU calls this when an HBlank (mode 0) begins on lines 0-143. */
    stepHDMA() {
        if (!this.hdmaActive) return;
        const cpu = this.ioHandler && this.ioHandler.cpu;
        if (cpu && cpu.halted) return; // no transfer for an HBlank that starts during HALT
        this.hdmaRequest();
    }

    /** LCDC write hook: turning the LCD off outside mode 0 copies one pending HBlank block. */
    hdmaLcdOff() {
        if (this.hdmaActive && !this.hdmaRun && this.ppu && (this.ppu.lcdc & 0x80) && this.ppu.mode !== 0) this.hdmaRequest();
    }

    // Schedule the transfer: it runs at the end of the current CPU instruction, when the
    // CPU (between instructions: pend < 0) steps OAM DMA - or right now without a CPU.
    hdmaRequest() {
        this.hdmaRun = true;
        const cpu = this.ioHandler && this.ioHandler.cpu;
        if (!cpu || typeof cpu.pend !== 'number' || !cpu.bus) { this.runHdma(); return; }
        if (cpu.pend < 0) { this.runHdma(); return; }
        this.dmaState = 1; // makes the CPU call stepDma() on its next advance
    }

    /** Perform the due transfer and stall the CPU for its duration. */
    runHdma() {
        if (!this.hdmaRun) return;
        this.hdmaRun = false;
        const base = this.vramBank * 8192;
        let blocks = 0;
        do {
            for (let i = 0; i < 16; i++) {
                const s = this.hdmaSource;
                // only ROM, cartridge RAM and WRAM are readable by the DMA
                const v = (s < 0x8000 || (s >= 0xA000 && s < 0xE000)) ? this.readByte(s) : 0xFF;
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
            // 2 bytes per microsecond, plus one M-cycle (single speed) of setup
            const ds = !!this.ioHandler.doubleSpeed;
            cpu.pend += ds ? 4 + 64 * blocks : 4 + 32 * blocks;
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
            ie: this.ie,
            opri: this.opri,
            cgbMode: this.cgbMode,
            cgbHardware: this.cgbHardware,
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
            dmaStart: this.dmaStart,
            dmaPendingSrc: this.dmaPendingSrc,
            dmaActive: this.dmaActive,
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

        this.ie = d(data.ie, 0);
        this.opri = d(data.opri, 0);
        this.cgbMode = !!data.cgbMode;
        this.cgbHardware = data.cgbHardware !== undefined ? !!data.cgbHardware : this.cgbMode;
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
        this.dmaSrc = d(data.dmaSrc, 0) & 0xFF00;
        this.dmaIndex = Math.min(160, Math.max(0, d(data.dmaIndex, 0) | 0));
        this.dmaState = (this.dmaStart > 0 || this.dmaActive || this.hdmaRun) ? 1 : 0;

        this.updateBanks();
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
        if (this.irMode) return 0xC0;
        const i = ramIndex(this.mmu.eram, this.ramBank, addr);
        return i < 0 ? 0xFF : this.mmu.eram[i];
    }

    writeRam(addr, val) {
        if (this.irMode) { this.irLed = val & 1; return; }
        const i = ramIndex(this.mmu.eram, this.ramBank, addr);
        if (i >= 0) { this.mmu.eram[i] = val; this.mmu.ramDirty = true; }
    }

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
    reset() { this.load(undefined); }
    bank0() { return 0; }
    romBank() { return this.bank; }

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
            case 0xE: return 0xC0;                                  // IR: no light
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
            case 0xE: this.irLed = val & 1; break;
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

/** Mapper object for cartridge type byte `type`, or null (handled by the MMU itself). */
function createMapper(type, mmu) {
    switch (type) {
        case 0x22: return new MBC7(mmu);
        case 0xFF: return new HuC1(mmu);
        case 0xFE: return new HuC3(mmu);
        case 0xFC: return new PocketCamera(mmu);
        case 0x0B: case 0x0C: case 0x0D: return new MMM01(mmu);
        default: return null;
    }
}

/** mmu.mbcType values for the mappers above (for logs and savestates). */
const MAPPER_MBC_TYPE = { 0x22: 7, 0xFF: 0xC1, 0xFE: 0xC3, 0xFC: 0xCA, 0x0B: 0x0B, 0x0C: 0x0B, 0x0D: 0x0B };

return { MMU, MBC7, HuC1, HuC3, CAMERA_W, CAMERA_H, cameraTestPattern, cameraProcess, PocketCamera, MMM01, mmm01HeaderBase, createMapper, MAPPER_MBC_TYPE };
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

const SGB_FREEZE_TIMEOUT_FRAMES = 300; // safety: release a never-cancelled FREEZE

// ---- Line timing (dots = T-cycles at single speed) ----------------------
// Every visible line is 456 dots: mode 2 (80) + mode 3 (variable) + mode 0 (376 - mode 3).
// Mode 3 length follows Pan Docs "Mode 3 length": 172 + SCX%8 + 6 if the window is drawn
// on the line + the per-OBJ penalty (6..11 dots, see computeMode3Len), capped at 289.
// That formula and a whole-line render are the fast path. The first pixel-affecting register
// write during a line's pixel transfer switches that line to a dot-by-dot pixel FIFO/fetcher
// model (beginSlow/runLine), which replays the line from its first dot and then follows the
// writes, so mid-line changes land on the right pixels; LCDC/SCX/WX writes re-derive the mode-3
// length from the model. Both paths agree exactly when nothing changes (see tests/ppu.test.mjs).
// Set to false to get the old fixed 172/204 split (e.g. to bisect a timing regression).
const VARIABLE_MODE3 = true;
const LINE_DOTS = 456;
const MODE2_DOTS = 80;
const MODE3_MIN = 172;
const MODE3_MAX = 289;
const FRAME_DOTS = 70224;
// First line after LCD turn-on: no OAM scan, reported as mode 0, 4 dots shorter overall.
const LCD_ON_MODE0_DOTS = MODE2_DOTS;
// LY reads 153 only for this many dots of line 153, then 0.
const LY153_DOTS = 4;
const CGB_EARLY_OAM_DOTS = 4; // CGB: the line-144 mode 2 STAT request leads VBlank by this many dots
// LY reads the next line number this many dots before the end of HBlank.
const LY_EARLY_DOTS = 4;
// Line 0 (after VBlank): the mode 2 STAT request comes this many dots into the line rather
// than at its start as on lines 1-143, while its time relative to VBlank stays the same
// (mooneye intr_1_2_timing; the Mealybug Tearoom handlers compensate for it).
const LINE0_EARLY = 4;
// ---- Mode 3 dot model (see runLine) ----------------------------------------
// Lines on which no pixel-affecting register changes during mode 3 are drawn in one go when
// mode 3 ends (fast path, renderRange). The first such write in mode 3 switches the line to
// a dot-accurate model of the BG/window fetcher, the BG FIFO, object fetches and the pixel
// output, run lazily up to the dot of each write. Both give the same picture and the same
// mode 3 length for a line without writes. Dot numbers below are in units of this.cycles
// during mode 3 (a CPU write is seen at the end of its M-cycle).
// First real BG tile enters the FIFO at this dot; a dummy tile (8 discarded pixels) at
// PX0 - 8; then SCX%8 more pixels are discarded, so pixel x is output at dot PX0 + SCX%8 + x
// plus stalls. Pixel output ends END_LAG dots after STAT reports mode 0.
const PX0 = 15;
const END_LAG = PX0 + 160 - MODE3_MIN;
// The line is completed (drawn, window line counter advanced) this many dots into mode 0, so
// writes during the last pixels (up to END_LAG + 3 dots after mode 0 started) still count.
const LINE_TAIL = 8;
// BG fetcher: tile map read, tile data low and high read this many dots after the FIFO
// was (re)filled; the fetched tile can be pushed FETCH_DOTS dots after the fetch started.
const F_MAP = 0, F_LO = 2, F_HI = 4, FETCH_DOTS = 6;
const CGB_DATA_LATE = 1; // CGB: tile data reads one dot later
// Object fetch: tile data low/high read when this many stall dots are left.
const OBJ_LO_AT = 2, OBJ_HI_AT = 0;
// Write latencies (dots after the write's M-cycle end at which the new value is first used).
const LAT_LCDC = 0, LAT_SCROLL = 0, LAT_PAL = 0, LAT_WIN = 1;
const CGB_LAT_EXTRA = 2; // CGB: LCDC/scroll/window register writes reach the PPU later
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
        outLcdc: 0,    // LCDC as seen by the pixel mixer (one dot late)
        win: false,    // fetcher in window mode
        winX: 0, bgX: 0, winCount: 0,
        winLx: 0,      // X at which the window was last activated
        end: -1,       // dot after the last pixel
        ord: new Uint8Array(10),     // objects in X order (index into spO/spX/spRow)
        oCol: new Uint8Array(176),   // object pixels by X + 8: colour 1..3 (0 = none)
        oAttr: new Uint8Array(176),  // palette base | 0x80 behind BG
        oIdx: new Uint8Array(176),   // OAM offset (CGB priority)
    };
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
        this.frameComplete = false;
        this.statLine = false; // STAT interrupt line (for rising-edge detection)
        this.earlyOamIrq = false; // CGB: line-144 mode 2 request already raised (see step())
        this.hblankExtra = 0;     // line 0: HBlank is LINE0_EARLY dots longer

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
        this.penSeen = new Int16Array(10);

        // Line state
        this.lineScx7 = 0;         // SCX & 7 latched at the start of mode 3
        this.lm = newLineModel();  // mode 3 dot model (lines with mid-mode-3 writes)
        this.linePending = false;  // mode 3 over, line not completed yet (see LINE_TAIL)
        this.mode3Len = MODE3_MIN; // length of the current line's mode 3
        this.winTriggered = false; // window drawn on the current line
        this.lyWrapped = false;    // line 153 after its first 4 dots (LY reads 0)
        this.lcdOnLine = false;    // first line after LCD turn-on (pseudo mode 0)

        // SGB State
        this.sgbMask = 0; // 0=Cancel, 1=Freeze, 2=Black, 3=Color0
        this.sgbFreezeFrames = 0;
        this.sgbPalettes = new Uint16Array(2048); // 4KB system palette memory (PAL_TRN)
        this.sgbPalettesLoaded = false;
        this.sgbPal = new Uint16Array(16);        // 4 palettes x 4 colours, BGR555
        this.sgbColorEnabled = false;

        this.rebuildAllPalettes();
    }

    reset() {
        this.lcdc = 0x91;
        this.scy = 0;
        this.scx = 0;
        this.ly = 0;
        this.lyc = 0;
        this.bgp = 0xFC; // post-boot value
        this.obp0 = 0xE4;
        this.obp1 = 0xE4;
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

        // SGB state
        this.sgbMask = 0;
        this.sgbFreezeFrames = 0;
        this.sgbPalettes.fill(0);
        this.sgbPalettesLoaded = false;
        this.sgbPal.fill(0);
        this.sgbColorEnabled = false;

        this.cycles = 0;
        this.mode = 2;
        this.mode3Len = MODE3_MIN;
        this.lineScx7 = 0;
        this.lm.slow = false;
        this.linePending = false;
        this.winTriggered = false;
        this.lyWrapped = false;
        this.lcdOnLine = false;
        this.spCount = 0;
        this.stat = 0x80 | 2;       // writable bits clear, mode 2
        this.statLine = false;
        this.earlyOamIrq = false;
        this.hblankExtra = 0;
        this.updateLycFlag();
        this.updateStatLine(false);

        this.rebuildAllPalettes();
        this.bootVram();

        // Blank screen (light shade of the DMG palette)
        this.pix32.fill(pack(0x9b, 0xbc, 0x0f));
        if (this.ctx) this.renderFrame();
    }

    // VRAM as the boot ROM leaves it (the boot ROM itself is not run): the ® tile ($8190,
    // tile $19; on DMG and CGB) and, on DMG, the logo decompressed from the cartridge header
    // into tiles 1-24 plus its tile map. Only done for a cartridge that carries the logo.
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

    rebuildAllPalettes() {
        this.rebuildDmgPalettes();
        for (let i = 0; i < 32; i++) {
            this.cgbBg32[i] = pack555(this.cgbBgPal[i * 2] | (this.cgbBgPal[i * 2 + 1] << 8));
            this.cgbObj32[i] = pack555(this.cgbObjPal[i * 2] | (this.cgbObjPal[i * 2 + 1] << 8));
        }
    }

    rebuildDmgPalettes() {
        for (let s = 0; s < 4; s++) {
            if (this.sgbColorEnabled) {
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
        (isObj ? this.cgbObj32 : this.cgbBg32)[i] = pack555(pal[i * 2] | (pal[i * 2 + 1] << 8));
    }

    // ---- Registers ------------------------------------------------------

    readByte(addr) {
        switch (addr) {
            case 0xFF40: return this.lcdc;
            case 0xFF41:
                if (this.inLyEarly()) return (this.stat & ~0x04) | 0x80; // LY=LYC flag is 0 while LY changes
                return this.stat | 0x80;
            case 0xFF42: return this.scy;
            case 0xFF43: return this.scx;
            case 0xFF44: return this.inLyEarly() ? this.ly + 1 : this.ly;
            case 0xFF45: return this.lyc;
            case 0xFF47: return this.bgp;
            case 0xFF48: return this.obp0;
            case 0xFF49: return this.obp1;
            case 0xFF4A: return this.wy;
            case 0xFF4B: return this.wx;

            case 0xFF68: return this.bgpi;
            case 0xFF69: return this.cgbBgPal[this.bgpi & 0x3F];
            case 0xFF6A: return this.obpi;
            case 0xFF6B: return this.cgbObjPal[this.obpi & 0x3F];
        }
        return 0xFF;
    }

    // Last LY_EARLY_DOTS of HBlank: LY (and the LY=LYC flag) already show the next line.
    inLyEarly() {
        return this.mode === 0 && !this.lcdOnLine && (this.lcdc & 0x80) !== 0 &&
            this.cycles >= LINE_DOTS - MODE2_DOTS - this.mode3Len + this.hblankExtra - LY_EARLY_DOTS;
    }

    // CPU access to OAM is blocked during the OAM scan and pixel transfer, and from the
    // moment LY changes at the end of HBlank (next line's OAM scan is about to start).
    oamBlocked() {
        if (!(this.lcdc & 0x80)) return false;
        const m = this.mode;
        if (m === 2 || m === 3) return true;
        return m === 0 && this.ly < 143 && this.inLyEarly();
    }

    // CPU access to VRAM is blocked during pixel transfer, and in the last M-cycle of the
    // OAM scan (not on the first line after LCD on, which has no OAM scan).
    vramBlocked() {
        if (!(this.lcdc & 0x80)) return false;
        const m = this.mode;
        if (m === 3) return true;
        return m === 2 && this.cycles >= MODE2_DOTS - 4;
    }

    // Writes are blocked slightly later than reads: OAM writes during the OAM scan except its
    // last M-cycle and during pixel transfer; VRAM writes during pixel transfer only.
    oamWriteBlocked() {
        if (!(this.lcdc & 0x80)) return false;
        const m = this.mode;
        return m === 3 || (m === 2 && this.cycles < MODE2_DOTS - 4);
    }

    vramWriteBlocked() {
        return this.mode === 3 && (this.lcdc & 0x80) !== 0;
    }

    // ---- DMG OAM corruption bug (Pan Docs "OAM Corruption Bug") ----------
    // Called by the CPU (at the end of the M-cycle) for an access to FE00-FEFF or a 16-bit
    // INC/DEC of a value in that range. During the OAM scan the PPU reads one 8-byte row of
    // OAM per M-cycle; a CPU access in the same M-cycle corrupts that row. OAM has a 16-bit
    // data bus, but the patterns are bitwise, so each word is handled as two bytes.
    // kind: 0 = write, 1 = read, 2 = read during increment/decrement.
    oamBug(kind) {
        if (this.mode !== 2 || !(this.lcdc & 0x80) || this.mmu.cgbMode || this.mmu.cgbHardware) return;
        // (line 0: the scan keeps its timing relative to the STAT request, see LINE0_EARLY)
        const row = ((this.cycles - this.hblankExtra) >> 2) + OAM_BUG_ROW_OFFSET;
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

    // Registers that affect pixels call m3Sync() (via inPx()) BEFORE the new value is applied
    // during pixel transfer, so the dot model has drawn the line up to "now" with the old value.
    //
    // Timing: with the CPU bus attached (cpu.attachBus), the CPU advances the PPU to the end
    // of the M-cycle doing the access before every VRAM/OAM/IO access, so `this.cycles` is
    // the exact dot of the write. Without a bus (callers stepping the PPU per instruction),
    // it still points at the start of the writing instruction.
    writeByte(addr, val) {
        switch (addr) {
            case 0xFF40: {
                const m3 = this.inPx() && val !== this.lcdc && (this.lcdc & 0x80) !== 0;
                if (m3) this.m3Sync(LAT_LCDC);
                if (this.linePending && !(val & 0x80)) this.flushLine(); // LCD off: complete the line
                const wasOn = (this.lcdc & 0x80) !== 0;
                this.lcdc = val;
                const isOn = (val & 0x80) !== 0;
                if (m3 && isOn) this.m3Retime();
                if (wasOn && !isOn) {
                    this.lm.slow = false; // the partly drawn line stays as it is
                    // LCD off: LY=0, mode 0. this.cycles now paces blank frames. The LY=LYC
                    // flag keeps its last value (no comparisons while off; mooneye
                    // stat_lyc_onoff), and so does the STAT line it drives (updateStatLine).
                    this.ly = 0;
                    this.cycles = 0;
                    this.mode = 0;
                    this.stat &= ~0x03;
                    this.windowLine = 0;
                    this.windowEnableLatch = false;
                    this.updateStatLine(false);
                    this.earlyOamIrq = false;
                    this.hblankExtra = 0;
                    this.lyWrapped = false;
                    this.lcdOnLine = false;
                } else if (!wasOn && isOn) {
                    // LCD on: line 0 starts without OAM scan, reported as mode 0 (no mode-2 or
                    // mode-0 STAT source on this pseudo mode 0), and is 4 dots shorter.
                    this.cycles = 0;
                    this.windowLine = 0;
                    this.windowEnableLatch = (this.wy === 0);
                    this.lyWrapped = false;
                    this.lcdOnLine = true;
                    this.mode3Len = MODE3_MIN;
                    this.lm.slow = false;
                    this.enter(0, 0);
                }
                break;
            }
            case 0xFF41:
                this.stat = (this.stat & 0x07) | (val & 0x78);
                this.updateStatLine(true);
                break;
            case 0xFF42: if (this.inPx() && val !== this.scy) this.m3Sync(LAT_SCROLL); this.scy = val; break;
            case 0xFF43:
                if (this.inPx() && val !== this.scx) {
                    this.m3Sync(LAT_SCROLL);
                    this.scx = val;
                    if (this.lm.dot < PX0 - 8) this.m3Retime(); // SCX % 8 not latched yet
                }
                this.scx = val;
                break;
            case 0xFF44: break;
            case 0xFF45:
                this.lyc = val;
                if (this.lcdc & 0x80) {
                    this.updateLycFlag();
                    this.updateStatLine(true);
                }
                break;
            case 0xFF47:
                if (this.inPx() && val !== this.bgp) this.m3PalWrite(0, val);
                this.bgp = val; this.updateDmgPalette(0); break;
            case 0xFF48:
                if (this.inPx() && val !== this.obp0) this.m3PalWrite(1, val);
                this.obp0 = val; this.updateDmgPalette(1); break;
            case 0xFF49:
                if (this.inPx() && val !== this.obp1) this.m3PalWrite(2, val);
                this.obp1 = val; this.updateDmgPalette(2); break;
            case 0xFF4A: if (this.inPx() && val !== this.wy) this.m3Sync(LAT_WIN); this.wy = val; break;
            case 0xFF4B:
                if (this.inPx() && val !== this.wx) {
                    this.m3Sync(LAT_WIN);
                    this.wx = val;
                    this.m3Retime();
                }
                this.wx = val;
                break;

            case 0xFF68: this.bgpi = val; break;
            case 0xFF69: {
                if (this.inPx()) this.m3Sync(LAT_PAL, false);
                const i = this.bgpi & 0x3F;
                this.cgbBgPal[i] = val;
                this.updateCgbEntry(false, i);
                if (this.bgpi & 0x80) this.bgpi = (this.bgpi & 0x80) | ((this.bgpi + 1) & 0x3F);
                break;
            }
            case 0xFF6A: this.obpi = val; break;
            case 0xFF6B: {
                if (this.inPx()) this.m3Sync(LAT_PAL, false);
                const i = this.obpi & 0x3F;
                this.cgbObjPal[i] = val;
                this.updateCgbEntry(true, i);
                if (this.obpi & 0x80) this.obpi = (this.obpi & 0x80) | ((this.obpi + 1) & 0x3F);
                break;
            }
        }
    }

    // ---- STAT line ------------------------------------------------------

    updateLycFlag() {
        if (this.ly === this.lyc) this.stat |= 0x04; else this.stat &= ~0x04;
    }

    // Single STAT interrupt line: OR of all enabled sources; IRQ on rising edge only.
    updateStatLine(raise = true) {
        let line = false;
        if (!(this.lcdc & 0x80)) {
            // LCD off: only the frozen LY=LYC flag can hold the line; no IRQ while off, but
            // a line still high when the LCD is turned back on gives no new rising edge.
            this.statLine = (this.stat & 0x44) === 0x44;
            return;
        }
        const s = this.stat;
        switch (this.mode) {
            case 0: line = (s & 0x08) !== 0 && !this.lcdOnLine; break;
            case 1: line = (s & 0x10) !== 0; break;
            case 2: line = (s & 0x20) !== 0; break;
        }
        if (!line && (s & 0x40) && (s & 0x04)) line = true;
        if (line && !this.statLine && raise) this.mmu.io[0x0F] |= 2;
        this.statLine = line;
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

    checkLYC() {
        if (!(this.lcdc & 0x80)) return;
        this.updateLycFlag();
        this.updateStatLine(true);
    }

    // ---- Timing ---------------------------------------------------------

    // `this.cycles` counts dots since the start of the current mode (mode 1: of the current
    // line). With the LCD off it counts dots towards the next blank frame.
    step(cycles) {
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

        for (;;) {
            switch (this.mode) {
                case 2: // OAM Search (80 cycles)
                    if (this.cycles < MODE2_DOTS) return;
                    this.cycles -= MODE2_DOTS;
                    this.startMode3();
                    break;
                case 3: // Pixel Transfer (mode3Len cycles)
                    if (this.cycles < this.mode3Len) return;
                    this.cycles -= this.mode3Len;
                    this.finishLine();
                    this.setMode(0);
                    if (this.mmu.cgbMode) this.mmu.stepHDMA(); // HBlank DMA
                    break;
                case 0: { // HBlank (376 - mode3Len cycles)
                    if (this.linePending) {
                        if (this.cycles < LINE_TAIL) return;
                        this.flushLine();
                    }
                    if (this.lcdOnLine) { // first line after LCD on: no OAM scan
                        if (this.cycles < LCD_ON_MODE0_DOTS) return;
                        this.cycles -= LCD_ON_MODE0_DOTS;
                        this.lcdOnLine = false;
                        this.startMode3();
                        break;
                    }
                    const len = LINE_DOTS - MODE2_DOTS - this.mode3Len + this.hblankExtra;
                    if (this.ly === 143 && this.mmu.cgbHardware && !this.earlyOamIrq && this.cycles >= len - CGB_EARLY_OAM_DOTS) {
                        // CGB: the line-144 mode 2 STAT request comes 4 dots before VBlank starts.
                        this.earlyOamIrq = true;
                        if ((this.stat & 0x20) && !this.statLine) this.mmu.io[0x0F] |= 2;
                    }
                    if (this.cycles < len) return;
                    this.cycles -= len;
                    this.hblankExtra = 0;
                    const ly = this.ly + 1;
                    if (ly >= 144) {
                        // DMG/CGB quirk: the mode 2 (OAM) STAT source also fires when line 144 starts
                        if (!this.earlyOamIrq && (this.stat & 0x20) && !this.statLine) this.mmu.io[0x0F] |= 2;
                        this.earlyOamIrq = false;
                        this.enter(ly, 1);
                        this.mmu.io[0x0F] |= 1; // VBlank IRQ
                        this.frameComplete = true;
                        if (this.sgbMask === 1 && ++this.sgbFreezeFrames >= SGB_FREEZE_TIMEOUT_FRAMES) {
                            this.sgbMask = 0;
                            this.sgbFreezeFrames = 0;
                        }
                    } else {
                        this.enter(ly, 2);
                        if (ly === this.wy) this.windowEnableLatch = true;
                    }
                    break;
                }
                case 1: { // VBlank (10 lines x 456)
                    if (this.ly === 153 && !this.lyWrapped) {
                        // LY=153 quirk: LY (and the LYC compare) switch to 0 after 4 dots
                        if (this.cycles < LY153_DOTS) return;
                        this.lyWrapped = true;
                        this.ly = 0;
                        this.updateLycFlag();
                        this.updateStatLine(true);
                    }
                    if (this.cycles < LINE_DOTS) return;
                    this.cycles -= LINE_DOTS;
                    if (this.lyWrapped) {
                        this.lyWrapped = false;
                        this.windowLine = 0;
                        this.windowEnableLatch = (this.wy === 0);
                        // Line 0 runs LINE0_EARLY dots ahead of its mode 2 STAT request; its
                        // HBlank is longer by as much, so line 1 starts on time.
                        this.cycles += LINE0_EARLY;
                        this.hblankExtra = LINE0_EARLY;
                        this.enter(0, 2);
                    } else {
                        this.enter(this.ly + 1, 1);
                    }
                    break;
                }
            }
        }
    }

    // T-cycles until the next mode change, LY change, STAT/VBlank request, frameComplete or
    // HDMA step; step(n) with n <= this value triggers nothing before its final cycle, and
    // exactly this value triggers the transition. LCD off: <= 456 (next blank-frame tick).
    cyclesUntilNextEvent() {
        let r;
        if (!(this.lcdc & 0x80)) {
            r = FRAME_DOTS - this.cycles;
            return r >= LINE_DOTS ? LINE_DOTS : (r > 0 ? r : 1);
        }
        switch (this.mode) {
            case 2: r = MODE2_DOTS - this.cycles; break;
            case 3: r = this.mode3Len - this.cycles; break;
            case 0:
                r = (this.lcdOnLine ? LCD_ON_MODE0_DOTS : LINE_DOTS - MODE2_DOTS - this.mode3Len + this.hblankExtra) - this.cycles;
                if (this.ly === 143 && this.mmu.cgbHardware && !this.earlyOamIrq && !this.lcdOnLine && r > CGB_EARLY_OAM_DOTS) r -= CGB_EARLY_OAM_DOTS;
                break;
            default: r = (this.ly === 153 && !this.lyWrapped ? LY153_DOTS : LINE_DOTS) - this.cycles; break;
        }
        return r > 0 ? r : 1;
    }

    // Mode 2 -> 3: latch per-line state, select sprites, size mode 3.
    startMode3() {
        this.setMode(3);
        this.lm.slow = false;
        this.lineScx7 = this.scx & 7;
        this.winTriggered = false;
        this.scanSprites();
        this.mode3Len = VARIABLE_MODE3 ? this.computeMode3Len() : MODE3_MIN;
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
            return;
        }
        this.renderRange(0, 160);
        if (this.winTriggered) this.windowLine++;
    }

    // ---- Mode 3 dot model -------------------------------------------------

    // Pixel transfer in progress: mode 3, or the start of mode 0 before the line is completed.
    inPx() {
        return this.mode === 3 || this.linePending;
    }

    // A pixel-affecting register is about to change during pixel transfer: switch the line to
    // the dot model (the registers have not changed since mode 3 started, so it can start
    // from dot 0) and run it up to the dot at which the new value is first used.
    m3Sync(lat, fetchReg = true) {
        if (!(this.lcdc & 0x80)) return;
        if (!this.lm.slow) this.beginSlow();
        if (fetchReg && this.mmu.cgbHardware) lat += CGB_LAT_EXTRA;
        this.runLine((this.mode === 3 ? this.cycles : this.mode3Len + this.cycles) + lat, false);
    }

    // BGP/OBP0/OBP1 write in mode 3. DMG: for the pixel output in the dot of the write the
    // palette reads as old | new.
    m3PalWrite(which, val) {
        this.m3Sync(LAT_PAL, false);
        if (this.mmu.cgbHardware || !(this.lcdc & 0x80)) return;
        const old = which === 0 ? this.bgp : (which === 1 ? this.obp0 : this.obp1);
        if (which === 0) this.bgp = old | val; else if (which === 1) this.obp0 = old | val; else this.obp1 = old | val;
        this.updateDmgPalette(which);
        this.runLine(this.lm.dot + 1, false);
    }

    // After an LCDC/WX change in mode 3: re-derive the mode 3 length from the model.
    m3Retime() {
        if (!this.lm.slow || this.mode !== 3) return;
        const m = this.lm;
        const snap = Object.assign({}, m);
        this.runLine(0x7FFFFFFF, true);
        const end = m.end, drawn = m.drawn;
        Object.assign(m, snap);
        let len = end - END_LAG - (drawn ? 3 : 0);
        if (len > MODE3_MAX) len = MODE3_MAX;
        this.mode3Len = len;
    }

    beginSlow() {
        const m = this.lm;
        m.slow = true;
        m.dot = 0;
        m.lx = -8 - this.lineScx7;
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
        m.outLcdc = this.lcdc;
        m.win = false;
        m.winX = m.bgX = m.winCount = 0;
        m.end = -1;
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
        const mixLag = !this.mmu.cgbHardware; // DMG: the mixer sees LCDC one dot late
        let d = m.dot;
        for (; d < until && m.lx < 160; d++) {
            const lcdc = this.lcdc;
            const outLcdc = mixLag ? m.outLcdc : lcdc;
            m.outLcdc = lcdc;
            if (m.stall > 0) { // object fetch: pixel output stalls, the BG fetch goes on
                if (m.stage < 3) this.lmFetch(d, dry);
                const st = --m.stall;
                if (!dry) {
                    if (st === OBJ_LO_AT) m.oLo = this.lmObjByte(m.sprPend, 0);
                    else if (st === OBJ_HI_AT) m.oHi = this.lmObjByte(m.sprPend, 1);
                    if (st === 0) this.lmObject(m.sprPend);
                }
                continue;
            }
            // Window: starts when the next pixel is at WX - 7; the fetcher restarts.
            if (!m.win && (lcdc & 0x20) && this.windowEnableLatch && m.lx === this.wx - 7) {
                m.win = true;
                if (m.winCount++ > 0 && !dry) this.windowLine++; // re-activated: next window row
                m.winLx = m.lx;
                m.winX = 0;
                m.fifoN = 0;
                m.p = d;
                m.stage = 0;
            }
            if (m.fifoN === 0 && m.stage === 3 && d >= m.p + FETCH_DOTS) {
                if (d === PX0 - 8 && !m.win) { // dummy tile: SCX % 8 pixels more will be dropped
                    m.lx = -8 - (this.scx & 7);
                    if (!dry) this.lineScx7 = this.scx & 7;
                }
                m.lo = m.fLo; m.hi = m.fHi; m.attr = m.fAttr;
                m.fifoN = 8;
                m.p = d;
                m.stage = 0;
                m.tileUsed = false;
            }
            if (m.stage < 3) this.lmFetch(d, dry);
            if (m.fifoN === 0) continue; // waiting for the fetcher
            // WX matching again while the window is shown, at the start of a window tile:
            // one pixel of colour 0 is inserted.
            if (m.win && m.fifoN === 8 && m.lx === this.wx - 7 && m.lx !== m.winLx && (lcdc & 0x20)) {
                const x = m.lx++;
                if (!dry) this.lmPixel(x, -1, outLcdc);
                if (m.lx === 160) m.end = d + 1;
                continue;
            }
            // Objects starting at this pixel
            while (m.sprIdx < count && spX[ord[m.sprIdx]] < m.lx) m.sprIdx++;
            if (m.sprIdx < count && spX[ord[m.sprIdx]] === m.lx) {
                const s = ord[m.sprIdx++];
                if (lcdc & 0x02) {
                    let st;
                    if (m.lx === -8) { // OAM X = 0
                        st = m.x0Used ? 6 : 11;
                        m.x0Used = true;
                    } else {
                        const j = 8 - m.fifoN;
                        st = (m.tileUsed || j >= 5) ? 6 : 11 - j;
                        m.tileUsed = true;
                    }
                    m.stall = st - 1;
                    m.sprPend = s;
                    m.drawn = true;
                    continue;
                }
            }
            // Pop one pixel. The mixer sees LCDC one dot late.
            const i = 8 - m.fifoN--;
            const x = m.lx++;
            if (!dry) this.lmPixel(x, i, outLcdc);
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
                a = ((lcdc & 0x08) ? 0x1C00 : 0x1800) + ((y >> 3) << 5) + (((this.scx >> 3) + m.bgX++) & 0x1F);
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
            if (!m.fWin && !mmu.cgbHardware) row = (this.ly + this.scy) & 7; // DMG: SCY read per step
            const attr = m.fAttr;
            if (attr & 0x40) row = 7 - row;
            const t = m.fTile;
            let a = (lcdc & 0x10) ? (t << 4) : (0x1000 + (((t ^ 0x80) - 0x80) << 4));
            a += (row << 1) + (hiStep ? 1 : 0) + ((attr & 0x08) ? 0x2000 : 0);
            let v = vram[a];
            if (attr & 0x20) v = REV8[v];
            if (hiStep) m.fHi = v; else m.fLo = v;
            if (hiStep) return;
            if (j >= F_HI) this.lmFetch(d, dry);
        }
    }

    // Object tile data read (hi: 0 = low bitplane, 1 = high), with the OBJ size as of now.
    lmObjByte(s, hi) {
        const mmu = this.mmu;
        const o = this.spO[s];
        const attr = mmu.oam[o + 3];
        const h16 = (this.lcdc & 0x04) !== 0;
        let t = mmu.oam[o + 2];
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
        const attr = mmu.oam[o + 3];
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
        const mask = this.sgbMask;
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
            winStart = wx - 7; // < 0 for WX < 7: objects left of the screen see window tiles too
        }
        const count = this.spCount;
        if (count && (lcdc & 0x02)) {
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
                }
                len += 6;
                drawn = true;
            }
            // The CPU sees STAT mode 0 in the M-cycle in which an OBJ-extended mode 3 ends
            // (mooneye intr_2_mode0_timing_sprites: M-cycles = floor(dots / 4)), while this
            // model shows it at the end of an M-cycle: end 3 dots earlier to match.
            if (drawn) len -= 3;
        }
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
        const mask = this.sgbMask;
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
        if (this.ctx) this.ctx.putImageData(this.frameBuffer, 0, 0);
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
            earlyOamIrq: this.earlyOamIrq,
            hblankExtra: this.hblankExtra,
            windowLine: this.windowLine,
            windowEnableLatch: this.windowEnableLatch,
            sgbMask: this.sgbMask,
            sgbFreezeFrames: this.sgbFreezeFrames,
            sgbColorEnabled: this.sgbColorEnabled,
            sgbPal: Array.from(this.sgbPal),
            sgbPalettesLoaded: this.sgbPalettesLoaded,
            sgbPalettes: this.sgbPalettesLoaded ? Array.from(this.sgbPalettes) : null,
            // incremental line state (absent in older states)
            mode3Len: this.mode3Len,
            lineScx7: this.lineScx7,
            lm: this.lm.slow ? this.saveLineModel() : null,
            linePending: this.linePending,
            winTriggered: this.winTriggered,
            lyWrapped: this.lyWrapped,
            lcdOnLine: this.lcdOnLine,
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
        this.earlyOamIrq = !!data.earlyOamIrq; // absent in older states
        this.hblankExtra = data.hblankExtra === LINE0_EARLY ? LINE0_EARLY : 0; // absent in older states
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

        this.lyWrapped = !!data.lyWrapped;
        this.lcdOnLine = !!data.lcdOnLine;
        // absent in older states: their lines were completed when mode 3 ended
        this.linePending = !!data.linePending && this.mode === 0 && (this.lcdc & 0x80) !== 0;
        if (typeof data.mode3Len === 'number') {
            this.mode3Len = data.mode3Len;
            this.lineScx7 = data.lineScx7 || 0;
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

        // Restore STAT line state without raising a spurious interrupt
        if (typeof data.statLine === 'boolean') this.statLine = data.statLine;
        else this.updateStatLine(false);
    }
}

return { DEFAULT_DMG_COLORS, VARIABLE_MODE3, PPU };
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

// Extra T-cycles before the first duty step after a pulse trigger
const PULSE_START_DELAY = 8;
const PULSE_RESTART_DELAY = 4;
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

// Cycles between a sweep update and the overflow check of the following calculation
const SWEEP_CHECK_DELAY = 32;
// Noise: minimum cycles from a trigger to the start of stage 1 (see NoiseChannel.trigger)
const NOISE_START_LOOKAHEAD = 4;
const NOISE_START_LOOKAHEAD_FAST = 8;
const NOISE_RESTART_EXTRA = 8;
const SWEEP_TRIGGER_CHECK_DELAY = 36;
const SWEEP_OVERFLOW_DELAY = 4;
const SWEEP_TRIGGER_LOCK = 12;

const MAX_RATE_ADJ = 0.005;     // dynamic rate control limit (+-0.5 %)
const WORKLET_RING_FRAMES = 8192; // must match audio-worklet.js

// DMG wave-channel quirks, in APU cycles as seen by readByte/writeByte (the APU is
// stepped after each instruction, so an access sees the state at the start of its
// instruction; trigger writes are shifted the same way, so relative timing holds).
// Both are pinned down by blargg dmg_sound 09/10/12 (neighbouring values fail).
// Exact only when the trigger and the access use instructions whose memory
// access falls in the same M-cycle (the tests use LDH for both).
const WAVE_DMG_ACCESS_WINDOW = 2; // wave RAM reachable only right after a sample read (age < 2)
const WAVE_CORRUPT_MIN = 1;       // retrigger corrupts wave RAM if MIN < timer <= MAX,
const WAVE_CORRUPT_MAX = 3;       // i.e. the next sample read is 2-3 cycles away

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

        // Frame Sequencer
        this.fsTimer = 0;
        this.fsStep = 0;
        this.fsSkip = false;
        this.clk = 0; // cycles since power-on (aligns the noise channel's divider)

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
        this.ch1.delayedSweepCheck = this.cgbMode;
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
        this.clk = 0;
        this.enabled = true;

        // Clear buffers, accumulators and rate controller
        this.flush();

        this.leftHP = 0;
        this.rightHP = 0;
        this.prevLeft = 0;
        this.prevRight = 0;

        this.setPostBootState();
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
    }

    step(cycles) {
        // Large steps (HALT fast-forward passes hundreds of cycles at once) must be
        // split: the sampler below averages everything accumulated in one call into
        // a single sample, so a step spanning several output samples would emit one
        // real sample followed by zeros (audible as rattling). 16 cycles is shorter
        // than one output sample at any realistic sample rate.
        // Chunks also end exactly at frame sequencer events, so every event happens
        // at its exact cycle relative to channel state (PCM12/PCM34 reads see it).
        while (cycles > 0) {
            let n = cycles > 16 ? 16 : cycles;
            const toFs = 8192 - this.fsTimer;
            if (n > toFs) n = toFs;
            const sc = this.ch1.sweepCheckTimer;
            if (sc > 0 && n > sc) n = sc;
            cycles -= n;
            this.stepChunk(n);
        }
    }

    stepChunk(cycles) {
        // Frame Sequencer (512 Hz, DIV-APU): GB Clock = 4194304 Hz, 512 Hz = every
        // 8192 cycles. Free-running (like DIV) even while powered off, so its
        // phase is preserved across power cycles.
        this.fsTimer += cycles;
        if (this.enabled) {
            this.clk += cycles;
            // Accumulate integrated samples (Band-limited Synthesis)
            this.accum1 += this.ch1.step(cycles);
            this.accum2 += this.ch2.step(cycles);
            this.accum3 += this.ch3.step(cycles);
            this.accum4 += this.ch4.step(cycles);
            if (this.ch1.sweepCheckTimer > 0) this.ch1.tickSweepCheck(cycles);
            if (this.fsTimer >= 8192) {
                this.fsTimer -= 8192;
                this.stepFrameSequencer();
            }
        } else {
            // Powered off: no sequencer clocks or channel stepping, output silence
            if (this.fsTimer >= 8192) this.fsTimer -= 8192;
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
        if (this.enabled && this.fsTimer >= 4096) this.stepFrameSequencer();
        this.fsTimer = 0;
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

        if ((step & 1) === 0) { // 0, 2, 4, 6 -> Length
            this.ch1.tickLength();
            this.ch2.tickLength();
            this.ch3.tickLength();
            this.ch4.tickLength();
        }

        if (step === 2 || step === 6) { // 2, 6 -> Sweep
            this.ch1.tickSweep();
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
    readPcm(addr) {
        if (addr === 0xFF76) return this.ch1.getOutput() | (this.ch2.getOutput() << 4);
        return this.ch3.getOutput() | (this.ch4.getOutput() << 4);
    }

    // NRx4 length-enable / trigger bookkeeping shared by all channels.
    // Returns true when the channel should be triggered.
    // Extra length clocking: if the next frame sequencer step doesn't clock
    // length, enabling length (0 -> 1) clocks it once now, and a trigger that
    // reloads an expired counter with length enabled loads max - 1.
    writeLenTrigger(ch, val, maxLen) {
        const extra = (this.fsStep & 1) !== 0 || this.fsSkip;
        const wasEnabled = ch.lenEnabled;
        ch.lenEnabled = (val & 0x40) !== 0;
        if (extra && !wasEnabled && ch.lenEnabled && ch.len > 0) {
            ch.len--;
            if (ch.len === 0 && !(val & 0x80)) ch.enabled = false;
        }
        if (!(val & 0x80)) return false;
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
            case 0xFF10: this.nr10 = val; this.ch1.updateSweep(val); break;
            case 0xFF11: this.nr11 = val; this.ch1.len = 64 - (val & 0x3F); this.ch1.duty = (val >> 6) & 3; break;
            case 0xFF12: this.nr12 = val; this.ch1.updateEnvelope(val); break;
            case 0xFF13: this.nr13 = val; this.ch1.setFreq((this.ch1.freq & 0x700) | val); break;
            case 0xFF14:
                this.nr14 = val;
                this.ch1.setFreq((this.ch1.freq & 0x0FF) | ((val & 7) << 8));
                if (this.writeLenTrigger(this.ch1, val, 64)) this.ch1.trigger(this.fsStep);
                break;

            case 0xFF16: this.nr21 = val; this.ch2.len = 64 - (val & 0x3F); this.ch2.duty = (val >> 6) & 3; break;
            case 0xFF17: this.nr22 = val; this.ch2.updateEnvelope(val); break;
            case 0xFF18: this.nr23 = val; this.ch2.setFreq((this.ch2.freq & 0x700) | val); break;
            case 0xFF19:
                this.nr24 = val;
                this.ch2.setFreq((this.ch2.freq & 0x0FF) | ((val & 7) << 8));
                if (this.writeLenTrigger(this.ch2, val, 64)) this.ch2.trigger(this.fsStep);
                break;

            case 0xFF1A: this.nr30 = val; this.ch3.dacEnabled = (val & 0x80) !== 0; if (!this.ch3.dacEnabled) this.ch3.enabled = false; break;
            case 0xFF1B: this.nr31 = val; this.ch3.len = 256 - val; break;
            case 0xFF1C: this.nr32 = val; this.ch3.volCode = (val >> 5) & 3; break;
            case 0xFF1D: this.nr33 = val; this.ch3.freq = (this.ch3.freq & 0x700) | val; break;
            case 0xFF1E: {
                this.nr34 = val;
                this.ch3.freq = (this.ch3.freq & 0x0FF) | ((val & 7) << 8);
                const wasPlaying = this.ch3.enabled;
                if (this.writeLenTrigger(this.ch3, val, 256)) this.ch3.trigger(wasPlaying && !this.cgbMode);
                break;
            }

            case 0xFF20: this.nr41 = val; this.ch4.len = 64 - (val & 0x3F); break;
            case 0xFF21: this.nr42 = val; this.ch4.updateEnvelope(val); break;
            case 0xFF22: this.nr43 = val; this.ch4.updateFreq(val); break;
            case 0xFF23:
                this.nr44 = val;
                if (this.writeLenTrigger(this.ch4, val, 64)) this.ch4.trigger(this.fsStep, this.clk);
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
                    this.clk = 0;
                    this.clearRegisters(); // duty positions and wave sample buffer start at 0
                    this.fsStep = 0;       // next DIV-APU event is step 0 (but see fsSkip)
                    this.fsSkip = this.fsTimer >= 4096; // DIV bit already set: the first event is skipped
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
            clk: this.clk,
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
        this.clk = data.clk | 0;
        this.flush();
        if (data.ch1) this.ch1.load(data.ch1);
        if (data.ch2) this.ch2.load(data.ch2);
        if (data.ch3) this.ch3.load(data.ch3);
        if (data.ch4) this.ch4.load(data.ch4);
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

        this.sweepPeriod = 0;
        this.sweepDir = 0;
        this.sweepShift = 0;
        this.sweepTimer = 0;
        this.shadowFreq = 0;
        this.sweepEnabled = false;
        this.sweepNegUsed = false; // a negate-mode calculation happened since the last trigger
        this.delayedSweepCheck = true; // CGB: the overflow checks come a few cycles after the update/trigger
        this.sweepForce = false;   // the pending check is an overflow stop, not a recalculation
        this.trigAge = 1000;       // cycles since the last trigger (capped)
        this.sweepCheckTimer = 0;  // cycles until the overflow check that follows a sweep update (0 = none)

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
        this.updateSweep(0);
        this.sweepTimer = 0; this.shadowFreq = 0;
        this.sweepEnabled = false; this.sweepNegUsed = false; this.sweepCheckTimer = 0; this.sweepForce = false; this.trigAge = 1000;
    }

    updateEnvelope(val) {
        if (this.enabled) envelopeWriteGlitch(this, val);
        this.envVol = (val >> 4) & 0xF;
        this.envDir = (val & 8) ? 1 : -1;
        this.envPeriod = (val & 7);
        this.dacEnabled = (val & 0xF8) !== 0;
        if (!this.dacEnabled) this.enabled = false;
    }

    updateSweep(val) {
        // Leaving negate mode after a negate calculation disables the channel
        if (this.sweepEnabled && this.sweepNegUsed && !(val & 8)) this.enabled = false;
        this.sweepPeriod = (val >> 4) & 7;
        this.sweepDir = (val & 8) ? -1 : 1;
        this.sweepShift = val & 7;
    }

    // Frequency write. The reload at a timer expiry samples the frequency a few
    // cycles late: a write within 3 cycles after the expiry still applies to it.
    setFreq(f) {
        if (this.enabled && this.since < 4) this.timer += (this.freq - f) * 4;
        this.freq = f;
    }

    // fsStep: the frame sequencer step that will run next.
    trigger(fsStep) {
        const wasEnabled = this.enabled;
        this.enabled = true;
        this.vol = this.envVol;
        this.envTimer = this.envPeriod || 8;
        if (fsStep === 7) this.envTimer++; // next step clocks the envelope
        this.envRunning = true;
        this.envExtra = false;
        // The frequency timer counts in 1 MHz ticks aligned to the APU's power-on; its
        // low two bits are that phase and are not modified. The first duty step comes
        // a little later than a plain period (shorter when restarting a running channel).
        this.dutyLatch = this.duty;
        this.since = 1000;
        if (!wasEnabled) this.suppressed = true;
        this.timer = (this.timer & 3) + (2048 - this.freq) * 4 + (wasEnabled ? PULSE_RESTART_DELAY : PULSE_START_DELAY);

        if (this.id === 1) {
            this.shadowFreq = this.freq;
            this.sweepNegUsed = false;
            this.sweepCheckTimer = 0;
            this.sweepForce = false;
            this.trigAge = 0;
            this.sweepTimer = this.sweepPeriod || 8;
            this.sweepEnabled = (this.sweepPeriod > 0 || this.sweepShift > 0);
            if (this.sweepShift > 0) { // overflow check only
                if (this.delayedSweepCheck) this.sweepCheckTimer = SWEEP_TRIGGER_CHECK_DELAY;
                else this.calcSweep(false);
            }
        }
        if (!this.dacEnabled) this.enabled = false;
    }

    // New frequency from the shadow register; disables the channel on overflow.
    // With update, writes it back (shadow + channel frequency) when shift > 0.
    calcSweep(update) {
        let delta = this.shadowFreq >> this.sweepShift;
        if (this.sweepDir === -1) {
            delta = -delta;
            this.sweepNegUsed = true;
        }
        const newFreq = this.shadowFreq + delta;
        if (newFreq > 2047) {
            if (update && this.delayedSweepCheck) {
                // CGB: the channel stops a few cycles after the overflowing update
                this.sweepCheckTimer = SWEEP_OVERFLOW_DELAY;
                this.sweepForce = true;
            } else {
                this.enabled = false;
            }
        } else if (update && this.sweepShift > 0) {
            this.shadowFreq = newFreq;
            this.freq = newFreq;
        }
    }

    step(cycles) {
        if (this.trigAge < 1000) this.trigAge += cycles;
        if (!this.enabled) {
            // Duty position and countdown stay frozen, but the 1 MHz phase keeps running
            this.timer = (this.timer - cycles) & 3;
            return 0;
        }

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

    // Period 0 counts as 8 for the timer; calculations need period > 0.
    tickSweep() {
        // A trigger just before the tick is still reloading the sweep unit: the tick is lost
        if (this.delayedSweepCheck && this.trigAge < SWEEP_TRIGGER_LOCK) return;
        if (--this.sweepTimer > 0) return;
        this.sweepTimer = this.sweepPeriod || 8;
        if (this.sweepEnabled && this.sweepPeriod > 0) {
            this.calcSweep(true);
            // The overflow check for the next update comes a little later (hardware quirk);
            // a retrigger, or clearing the shift, cancels it.
            if (this.enabled && this.sweepShift > 0) {
                if (this.delayedSweepCheck) this.sweepCheckTimer = SWEEP_CHECK_DELAY;
                else this.calcSweep(false);
            }
        }
    }

    // Advance the delayed overflow check bycycles (the APU never steps past its expiry).
    tickSweepCheck(cycles) {
        this.sweepCheckTimer -= cycles;
        if (this.sweepCheckTimer <= 0) {
            this.sweepCheckTimer = 0;
            if (this.sweepForce) { this.sweepForce = false; this.enabled = false; }
            else if (this.enabled && this.sweepShift > 0) this.calcSweep(false);
        }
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
            vol: this.vol,
            envVol: this.envVol,
            envDir: this.envDir,
            envPeriod: this.envPeriod,
            envTimer: this.envTimer,
            envRunning: this.envRunning,
            envExtra: this.envExtra,
            sweepPeriod: this.sweepPeriod,
            sweepDir: this.sweepDir,
            sweepShift: this.sweepShift,
            sweepTimer: this.sweepTimer,
            shadowFreq: this.shadowFreq,
            sweepEnabled: this.sweepEnabled,
            sweepNegUsed: this.sweepNegUsed,
            sweepCheckTimer: this.sweepCheckTimer,
            sweepForce: this.sweepForce,
            trigAge: this.trigAge,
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
        this.vol = data.vol;
        this.envVol = data.envVol;
        this.envDir = data.envDir;
        this.envPeriod = data.envPeriod;
        this.envTimer = data.envTimer;
        this.envRunning = data.envRunning ?? true;
        this.envExtra = !!data.envExtra;
        this.sweepPeriod = data.sweepPeriod;
        this.sweepDir = data.sweepDir;
        this.sweepShift = data.sweepShift;
        this.sweepTimer = data.sweepTimer;
        this.shadowFreq = data.shadowFreq;
        this.sweepEnabled = data.sweepEnabled;
        this.sweepNegUsed = !!data.sweepNegUsed;
        this.sweepCheckTimer = data.sweepCheckTimer | 0;
        this.sweepForce = !!data.sweepForce;
        this.trigAge = data.trigAge ?? 1000;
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

    // corruptDmg: DMG retrigger while playing; if the channel is about to read a
    // byte, the first bytes of wave RAM get overwritten.
    trigger(corruptDmg) {
        if (corruptDmg && this.dacEnabled && this.timer > WAVE_CORRUPT_MIN && this.timer <= WAVE_CORRUPT_MAX) {
            const pos = ((this.pos + 1) & 31) >> 1; // byte about to be read
            const ram = this.waveRam;
            if (pos < 4) {
                ram[0] = ram[pos];
            } else {
                const base = pos & ~3;
                ram[0] = ram[base]; ram[1] = ram[base + 1]; ram[2] = ram[base + 2]; ram[3] = ram[base + 3];
            }
        }
        this.enabled = this.dacEnabled;
        // Position resets but the sample buffer is not refilled: the buffered
        // sample plays first, the next read is index 1. Reload has a 6-cycle delay.
        this.pos = 0;
        this.timer = (2048 - this.freq) * 2 + 6;
        this.readAge = -1;
    }

    // Wave RAM index the CPU reaches while the channel plays, or -1 (DMG: only
    // right when the channel reads wave RAM; CGB: always the byte being played).
    accessIndex(cgb) {
        if (cgb) return this.pos >> 1;
        return (this.readAge >= 0 && this.readAge < WAVE_DMG_ACCESS_WINDOW) ? (this.pos >> 1) : -1;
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

        // The LFSR is clocked by a free-running 14-bit counter: stage 1 increments it every
        // 8*divisor cycles (4 for divisor 0), the LFSR steps on a rising edge of counter bit
        // clockShift. A trigger clears the counter, and starts stage 1 on a grid.
        this.running = false; // stage 1 started (the trigger's start delay elapsed)
        this.armTimer = 0;    // cycles until stage 1 starts
        this.timer = 0;       // cycles until the next counter increment
        this.counter = 0;
        this.prevBit = 0;     // selected counter bit after the last increment
        this.lfsr = 0x7FFF;
    }

    reset() {
        this.enabled = false;
        this.lenEnabled = false;
        this.vol = 0; this.envTimer = 0; this.envRunning = false;
        this.updateEnvelope(0);
        this.updateFreq(0);
        this.running = false; this.armTimer = 0; this.timer = 0; this.counter = 0; this.prevBit = 0;
        this.lfsr = 0x7FFF;
    }

    updateEnvelope(val) {
        if (this.enabled) envelopeWriteGlitch(this, val);
        this.envVol = (val >> 4) & 0xF;
        this.envDir = (val & 8) ? 1 : -1;
        this.envPeriod = (val & 7);
        this.dacEnabled = (val & 0xF8) !== 0;
        if (!this.dacEnabled) this.enabled = false;
    }

    updateFreq(val) {
        this.clockShift = (val >> 4) & 0xF;
        this.lfsrWidth = (val & 8) ? 1 : 0; // 0=15, 1=7
        this.divisorCode = val & 7;
        if (this.running) this.checkEdge(); // a different selected bit can produce an edge at once
    }

    // Cycles between counter increments
    getStage1() {
        return this.divisorCode === 0 ? 4 : this.divisorCode * 8;
    }

    // Clock the LFSR on a rising edge of the selected counter bit.
    checkEdge() {
        const bit = (this.counter >> this.clockShift) & 1;
        if (bit && !this.prevBit) this.clockLfsr();
        this.prevBit = bit;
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

    // clk: APU cycles since power-on (stage 1 starts on a grid anchored there).
    trigger(fsStep, clk) {
        const wasRunning = this.enabled && this.running;
        this.enabled = this.dacEnabled;
        this.vol = this.envVol;
        this.envTimer = this.envPeriod || 8;
        if (fsStep === 7) this.envTimer++; // next step clocks the envelope
        this.envRunning = true;
        this.envExtra = false;
        this.lfsr = 0x7FFF;
        this.counter = 0;
        this.prevBit = 0;
        this.running = false;
        // Stage 1 starts at the first tick of an 8-cycle grid (4-cycle for divisor 0)
        // at least NOISE_START_LOOKAHEAD cycles after the trigger.
        const q = this.getStage1();
        const grid = q === 4 ? 4 : 8, phase = q === 4 ? 0 : 4;
        const target = clk + (q <= 8 ? NOISE_START_LOOKAHEAD_FAST : NOISE_START_LOOKAHEAD) + (wasRunning ? NOISE_RESTART_EXTRA : 0);
        const tick = phase + Math.ceil((target - phase) / grid) * grid;
        this.armTimer = tick - clk;
    }

    step(cycles) {
        if (!this.enabled) return 0;

        let total = 0;
        let remaining = cycles;
        const audible = !this.muted && this.vol !== 0;

        while (remaining > 0) {
            const next = this.running ? this.timer : this.armTimer;
            const out = audible ? ((this.lfsr & 1) ^ 1) * this.vol : 0; // Bit 0 inverted

            if (remaining < next) {
                total += out * remaining;
                if (this.running) this.timer -= remaining; else this.armTimer -= remaining;
                remaining = 0;
            } else {
                total += out * next;
                remaining -= next;
                if (!this.running) {
                    this.running = true;
                    this.timer = this.getStage1();
                } else {
                    this.timer = this.getStage1();
                    this.counter = (this.counter + 1) & 0x3FFF;
                    this.checkEdge();
                }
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
            running: this.running,
            armTimer: this.armTimer,
            counter: this.counter,
            prevBit: this.prevBit,
            lfsr: this.lfsr,
            dacEnabled: this.dacEnabled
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
        this.timer = data.timer;
        this.running = data.running ?? this.enabled;
        this.armTimer = data.armTimer | 0;
        this.counter = data.counter | 0;
        this.prevBit = data.prevBit | 0;
        this.lfsr = data.lfsr;
        this.dacEnabled = data.dacEnabled;
    }
}

return { APU };
})();

// ---- js/io.js ----
__modules["io"] = (function () {
// Joypad (FF00), serial port (FF01/FF02), timer (FF04-FF07), gamepad polling
// and CGB speed switch (FF4D).
const { Bindings, BUTTON_ACTIONS, keyToken } = __modules["settings"];

// TIMA is clocked by the falling edge of one bit of the internal 16-bit
// divider counter, selected by TAC bits 0-1 (00: 4096 Hz, 01: 262144 Hz,
// 10: 65536 Hz, 11: 16384 Hz at the normal-speed CPU clock).
const TAC_BIT = [9, 3, 5, 7];

// Serial transfer length in CPU T-cycles (8 bits). The bit clock is 8192 Hz
// normally and 262144 Hz with the CGB fast clock; both are expressed in CPU
// cycles, so they are the same in double-speed mode (the clock doubles too).
const SERIAL_CYCLES_NORMAL = 4096;
const SERIAL_CYCLES_FAST = 128;
const NEVER = 0x10000;
const DMG_BOOT_DIV = 0xABCC; // internal divider at PC=0100 after the DMG boot ROM (mooneye boot_div) // "nothing will fire" horizon for cyclesUntilNextIrq()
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

        // Serial port
        this.sb = 0;            // FF01
        this.sc = 0;            // FF02 bits 7, 1, 0 as written
        this.serialCycles = 0;  // T-cycles left in a running internal-clock transfer (0 = none)
        this.onSerialByte = null; // (byte) => void, called when a transfer starts being clocked out
        this.serialIn = null;     // () => byte shifted in; null = no partner (0xFF)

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

    reset() {
        // Post-boot state: P1 reads CF (both groups selected); the internal divider
        // is at ABCC when the DMG boot ROM hands over at 0100.
        this.joypadState = this.cgbHardware ? 0xFF : 0xCF; // CGB boot ROM leaves no group selected
        this.divCounter = this.cgbHardware ? CGB_BOOT_DIV : DMG_BOOT_DIV;
        if (this.mmu.apu) this.mmu.apu.fsTimer = this.divCounter & 0x1FFF; // frame sequencer follows DIV
        this.tima = 0;
        this.tma = 0;
        this.tac = 0;
        this.reloadDelay = 0;
        this.reloadedAgo = -1;
        this.sb = 0;
        this.sc = 0;
        this.serialCycles = 0;
        this.prepareSpeedSwitch = false;
        this.doubleSpeed = false;
        if (this.sgb) this.sgb.reset();
    }

    // Kept for compatibility: unconditionally requests the joypad interrupt.
    updateJoypadInt() {
        this.mmu.io[0x0F] |= 0x10;
    }

    readJoypad() {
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

    // TIMA overflow: it reads 00 for 4 T-cycles (one M-cycle), then TMA is loaded
    // and IF bit 2 is requested (see timerAdvance). Edges during the delay are
    // ignored. With the CPU accessing the bus at the end of each M-cycle:
    //  - a TIMA write in the M-cycle after the overflow (reloadDelay > 0)
    //    cancels the reload and the interrupt;
    //  - in the M-cycle of the reload (reloadedAgo === 0) a TIMA write is
    //    ignored (TMA wins) and a TMA write is copied into TIMA as well.
    incrementTima() {
        if (this.reloadDelay > 0) return;
        if (this.tima === 0xFF) {
            this.tima = 0;
            this.reloadDelay = 4;
        } else {
            this.tima++;
        }
    }

    // Writing DIV (or executing STOP) clears the whole internal counter. If
    // the selected bit was 1 this is a falling edge and TIMA ticks.
    resetDiv() {
        if (this.timerSignal()) this.incrementTima();
        this.divCounter = 0;
        // The APU frame sequencer is clocked by a falling edge of a DIV bit
        const cpu = this.cpu;
        if (cpu && cpu.apu) { cpu.flushApu(); cpu.apu.divReset(); }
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
        if (this.reloadedAgo >= 0) this.reloadedAgo = this.reloadedAgo + cycles > 8 ? -1 : this.reloadedAgo + cycles;
        const old = this.divCounter;
        this.divCounter = (old + cycles) & 0xFFFF;
        if (this.serialCycles > 0) this.advanceSerial(cycles);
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
            this.mmu.io[0x0F] |= 0x04;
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
                const reloadAt = e + 4;
                if (reloadAt > cycles) { this.reloadDelay = reloadAt - cycles; return; }
                this.tima = this.tma;
                this.reloadedAgo = cycles - reloadAt;
                this.mmu.io[0x0F] |= 0x04;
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
        this.sc = val & (cgb ? 0x83 : 0x81);
        if ((this.sc & 0x81) === 0x81) {
            // Internal clock: the byte in SB starts being shifted out. The serial clock is
            // derived from the divider (bit 8, or bit 3 for the CGB fast clock): the transfer
            // ends on its 8th falling edge, so it is up to one bit period shorter than 8 bits.
            const total = (cgb && (this.sc & 0x02)) ? SERIAL_CYCLES_FAST : SERIAL_CYCLES_NORMAL;
            this.serialCycles = total - (this.divCounter & ((total >> 3) - 1));
            if (this.onSerialByte) this.onSerialByte(this.sb);
        } else {
            // Start bit clear aborts; external clock waits for a partner forever.
            this.serialCycles = 0;
        }
    }

    advanceSerial(cycles) {
        this.serialCycles -= cycles;
        if (this.serialCycles > 0) return;
        this.serialCycles = 0;
        this.sb = this.serialIn ? (this.serialIn() & 0xFF) : 0xFF;
        this.sc &= 0x7F;
        this.mmu.io[0x0F] |= 0x08;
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
            const t = first + (255 - this.tima) * period + 4;
            if (t < n) n = t;
        }
        return n;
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
            case 0xFF01: return this.sb;
            case 0xFF02: return this.sc | (this.cgb ? 0x7C : 0x7E);
        }
        return 0xFF;
    }

    writeByte(addr, val) {
        switch (addr) {
            case 0xFF00: this.writeJoypad(val); return;
            case 0xFF04: this.resetDiv(); return;
            case 0xFF01: this.sb = val & 0xFF; return;
            case 0xFF02: this.writeSC(val); return;
            case 0xFF05:
                if (this.reloadedAgo === 0) return; // reload cycle: TMA wins
                this.tima = val & 0xFF;
                this.reloadDelay = 0; // cancels a pending reload and its interrupt
                return;
            case 0xFF06:
                this.tma = val & 0xFF;
                if (this.reloadedAgo === 0) this.tima = this.tma; // reload cycle: new TMA goes through
                return;
            case 0xFF07: this.writeTac(val); return;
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
            sb: this.sb,
            sc: this.sc,
            serialCycles: this.serialCycles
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
        this.sb = (data.sb ?? 0) & 0xFF;
        this.sc = (data.sc ?? 0) & 0x83;
        this.serialCycles = Math.max(0, data.serialCycles ?? 0);
    }
}

return { IO };
})();

// ---- js/sgb.js ----
__modules["sgb"] = (function () {
// Super Game Boy command receiver.
//
// Protocol (writes to P1/JOYP, only P14=bit4 and P15=bit5 matter):
//   $00 (both low)  : reset pulse, starts a 128-bit packet
//   $20 (P14=0,P15=1): data bit 0     $10 (P14=1,P15=0): data bit 1
//   $30 (both high) : idle, separates the pulses
// A packet is 16 bytes, LSB first, followed by one stop bit. Commands may span
// 1..7 packets; every packet starts with its own reset pulse.
//
// SGB handling only becomes active if the ROM header declares SGB support
// (0x146 == 0x03 and old licensee 0x14B == 0x33).
//
// Implemented: PAL01/23/03/12, PAL_SET, PAL_TRN, MASK_EN. Colours are applied to the
// whole screen using SGB palette 0 (no ATTR_* attribute files, no border, no sound).

class SGB {
    constructor(ppu) {
        this.ppu = ppu;
        this.active = false;

        this.packet = new Uint8Array(16);
        this.bitIndex = 0;      // bits received in the current packet (0..128)
        this.prevState = 3;     // previous P14/P15 state (0..3)
        this.receiving = false; // between a reset pulse and the end of the packet

        this.cmdBuf = new Uint8Array(7 * 16);
        this.cmdPackets = 0;    // total packets expected for the current command
        this.cmdGot = 0;        // packets received so far
    }

    reset() {
        this.active = false;
        this.receiving = false;
        this.bitIndex = 0;
        this.prevState = 3;
        this.packet.fill(0);
        this.cmdPackets = 0;
        this.cmdGot = 0;
    }

    isSgbRom() {
        const rom = this.ppu && this.ppu.mmu && this.ppu.mmu.rom;
        return !!rom && rom.length > 0x14B && rom[0x146] === 0x03 && rom[0x14B] === 0x33;
    }

    // Called by IO on every write to P1.
    handleJoypadWrite(val) {
        const state = (val >> 4) & 3; // bit0 = P14, bit1 = P15
        const prev = this.prevState;
        this.prevState = state;

        if (state === 0) {
            if (!this.isSgbRom()) return;
            this.active = true;
            this.receiving = true;
            this.bitIndex = 0;
            this.packet.fill(0);
            return;
        }

        if (!this.receiving || state === 3) return;
        // A bit is a pulse: only count it when preceded by idle (or the reset pulse)
        if (prev === state) return;
        if (prev !== 3 && prev !== 0) return;

        const bit = state === 1 ? 1 : 0; // $10 -> 1, $20 -> 0
        if (bit) this.packet[this.bitIndex >> 3] |= 1 << (this.bitIndex & 7);
        this.bitIndex++;

        if (this.bitIndex === 128) {
            // Packet complete (the stop bit that follows is ignored)
            this.receiving = false;
            this.packetComplete();
        }
    }

    packetComplete() {
        if (this.cmdGot === 0) {
            const cmd = this.packet[0] >> 3;
            let n = this.packet[0] & 7;
            if (n === 0) n = 1;
            if (cmd > 0x1F) return; // not a valid command: line noise
            this.cmdPackets = n;
        }
        this.cmdBuf.set(this.packet, this.cmdGot * 16);
        this.cmdGot++;
        if (this.cmdGot >= this.cmdPackets) {
            this.cmdGot = 0;
            this.processCommand(this.cmdBuf[0] >> 3, this.cmdBuf);
        }
    }

    processCommand(cmd, d) {
        const ppu = this.ppu;
        const w = (i) => d[i] | (d[i + 1] << 8);
        switch (cmd) {
            case 0x00: // PAL01
                ppu.setSgbPalette(0, [w(1), w(3), w(5), w(7)]);
                ppu.setSgbPalette(1, [w(1), w(9), w(11), w(13)]);
                break;
            case 0x01: // PAL23
                ppu.setSgbPalette(2, [w(1), w(3), w(5), w(7)]);
                ppu.setSgbPalette(3, [w(1), w(9), w(11), w(13)]);
                break;
            case 0x02: // PAL03
                ppu.setSgbPalette(0, [w(1), w(3), w(5), w(7)]);
                ppu.setSgbPalette(3, [w(1), w(9), w(11), w(13)]);
                break;
            case 0x03: // PAL12
                ppu.setSgbPalette(1, [w(1), w(3), w(5), w(7)]);
                ppu.setSgbPalette(2, [w(1), w(9), w(11), w(13)]);
                break;
            case 0x0A: // PAL_SET
                ppu.sgbPaletteSet([w(1), w(3), w(5), w(7)]);
                if (d[9] & 0x40) ppu.setSgbMask(0); // cancel screen mask
                break;
            case 0x0B: // PAL_TRN
                ppu.sgbPaletteTransfer();
                break;
            case 0x17: // MASK_EN
                ppu.setSgbMask(d[1] & 3);
                break;
            default:
                break; // other commands are accepted and ignored
        }
    }
}

return { SGB };
})();

// ---- js/main.js ----
__modules["main"] = (function () {
const { CPU } = __modules["cpu"];
const { MMU } = __modules["mmu"];
const { PPU } = __modules["ppu"];
const { APU } = __modules["apu"];
const { IO } = __modules["io"];
const { SGB } = __modules["sgb"];
const { Utils } = __modules["utils"];
const { StateStore } = __modules["storage"];
const { RecentRoms } = __modules["recent"];
const { RewindBuffer } = __modules["rewind"];
const { Settings, ACTIONS, PAD_ACTIONS, ACTION_LABELS, keyToken, keyLabel, padLabel } = __modules["settings"];

const SLOT_COUNT = 4;
const THUMB_W = 80;
const THUMB_H = 72;
const REWIND_INTERVAL = 4;       // emulated frames between rewind snapshots (~15 per second)
const REWIND_MAX_SNAPSHOTS = 600; // ~40 s of history
const REWIND_EVERY = 2;          // one snapshot restored per 2 display frames: ~2x real time backwards
const FRAME_SECONDS = 70224 / 4194304;
const IGNORED_BIND_KEYS = new Set(['Control', 'Alt', 'Meta', 'AltGraph', 'OS', 'ContextMenu', 'CapsLock', 'Tab', 'Escape']);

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

        this.bindUI();
        this.bindExtraUI();
        this.applySettings();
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

        const gameSelector = document.getElementById('game-selector');
        if (gameSelector) {
            gameSelector.addEventListener('change', async (e) => {
                const romName = e.target.value;
                if (romName) {
                    await this.loadROMFromUrl(romName);
                }
            });
        }

        // Mobile ROM selection
        const mobileGameSelector = document.getElementById('mobile-game-selector');
        if (mobileGameSelector) {
            mobileGameSelector.addEventListener('change', async (e) => {
                const romName = e.target.value;
                if (romName) {
                    await this.loadROMFromUrl(romName);
                }
            });
        }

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
        this.running = true;
        this.lastTime = 0;
        this.cycleDebt = 0;
        this.lastFpsTime = performance.now();
        this.lastFrameTime = performance.now();
        this.frameCount = 0;
        const btnPause = document.getElementById('btn-pause');
        if (btnPause) btnPause.textContent = "PAUSE";
        this.frameId = requestAnimationFrame((t) => this.loop(t));
    }

    // Stops the frame loop and saves battery RAM.
    stop() {
        this.running = false;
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
        this.mmu.loadRom(romData);
        this.setupCartSensors();
        this.restoreBatteryRam();
        this.apu.init();
        this.applyVolume();
        this.romLoaded = true;
        this.reset();                    // resets components and starts the loop
        if (typeof this.apu.setSpeed === 'function') this.apu.setSpeed(this.turboMode ? 3 : 1);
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
        this.cpu.reset(this.mmu.cgbHardware, this.mmu.cgbMode);
        this.ppu.reset();
        this.apu.reset();
        this.io.reset();
        if (this.romLoaded) this.start();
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
    }

    toggleTurbo() {
        this.turboMode = !this.turboMode;
        const btn = document.getElementById('btn-turbo');
        // Button is optional now
        if (btn) btn.textContent = this.turboMode ? "TURBO: ON" : "TURBO: OFF";

        const btnMobile = document.getElementById('btn-turbo-mobile');
        if (btnMobile) {
            btnMobile.textContent = this.turboMode ? "TURBO: ON" : "TURBO";
            btnMobile.style.color = this.turboMode ? "#5849c2" : "#bbb"; // Visual feedback
        }

        if (typeof this.apu.setSpeed === 'function') this.apu.setSpeed(this.turboMode ? 3 : 1);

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
            io: this.io.save()
        };
    }

    restoreState(state) {
        this.cpu.load(state.cpu);
        this.mmu.load(state.mmu);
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
        }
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
        const v = (s.get('muted') || this.rewinding) ? 0 : s.get('volume'); // silent while going backwards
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
            const k = Math.floor(Math.min(col.clientWidth / 160, (availH || Infinity) / 144));
            if (k >= 1) { w = 160 * k + 'px'; h = 144 * k + 'px'; }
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
    }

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
    }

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

    loop(timestamp) {
        if (!this.running) return;
        if (typeof this.io.pollGamepad === 'function') this.io.pollGamepad();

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

        // GB clock: 4194.304 cycles per ms, plus any remainder from the previous frame
        const budget = safeElapsed * 4194.304 * speedMult + this.cycleDebt;

        const cpu = this.cpu;
        const ppu = this.ppu;
        const io = this.io;
        const mmu = this.mmu;

        const canSkip = typeof ppu.cyclesUntilNextEvent === 'function'
            && typeof io.cyclesUntilNextIrq === 'function'
            && typeof cpu.idle === 'function';

        let cyclesRun = 0;
        let frameReady = false;

        try {
            while (cyclesRun < budget) {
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
                    if (this.rewindOn && ++this.rewindFrames >= REWIND_INTERVAL) {
                        this.rewindFrames = 0;
                        this.captureRewind();
                    }
                }
            }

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
