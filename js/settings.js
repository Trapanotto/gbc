// Persisted user settings and input bindings. No DOM access (only localStorage, guarded),
// so it can be imported by io.js (key/gamepad mapping) and main.js (everything else).

// Joypad buttons (handled by IO.setButton) and extra emulator actions (handled by main.js).
export const BUTTON_ACTIONS = ['up', 'down', 'left', 'right', 'a', 'b', 'start', 'select'];
export const EXTRA_ACTIONS = ['turbo', 'rewind', 'pause', 'quicksave', 'quickload', 'nextslot', 'fullscreen', 'mute', 'screenshot'];
export const ACTIONS = [...BUTTON_ACTIONS, ...EXTRA_ACTIONS];
// Actions that can also be bound to a gamepad button.
export const PAD_ACTIONS = [...BUTTON_ACTIONS, 'turbo', 'rewind', 'pause'];

export const DEFAULT_KEYS = {
    up: ['ArrowUp'], down: ['ArrowDown'], left: ['ArrowLeft'], right: ['ArrowRight'],
    a: ['x', 'a'], b: ['z', 'y', 's'], start: ['Enter'], select: ['Shift'],
    turbo: ['Numpad0'], rewind: ['Backspace'], pause: ['p'],
    quicksave: ['F5'], quickload: ['F7'], nextslot: ['F8'], fullscreen: ['f'], mute: ['m'],
    screenshot: ['F2'],
};

// Standard-mapping gamepad button indices.
export const DEFAULT_PAD = {
    up: [12], down: [13], left: [14], right: [15],
    a: [0, 3], b: [1, 2], start: [9], select: [8],
    turbo: [5], rewind: [4], pause: [],
};

export const ACTION_LABELS = {
    up: 'D-PAD UP', down: 'D-PAD DOWN', left: 'D-PAD LEFT', right: 'D-PAD RIGHT',
    a: 'A', b: 'B', start: 'START', select: 'SELECT',
    turbo: 'TURBO', rewind: 'REWIND (HOLD)', pause: 'PAUSE', quicksave: 'QUICK SAVE',
    quickload: 'QUICK LOAD', nextslot: 'NEXT SLOT', fullscreen: 'FULLSCREEN', mute: 'MUTE',
    screenshot: 'SCREENSHOT',
};

// Identifies a physical key press by a short string: keypad keys by e.code ("Numpad0"),
// single characters by their lower-case character, everything else by e.key ("ArrowUp").
export function keyToken(e) {
    if (!e) return '';
    if (typeof e.code === 'string' && e.code.startsWith('Numpad')) return e.code;
    const k = e.key;
    if (typeof k !== 'string' || k === '' || k === 'Dead' || k === 'Unidentified') return '';
    if (k === ' ') return 'Space';
    return k.length === 1 ? k.toLowerCase() : k;
}

export function keyLabel(token) {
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
export function padLabel(idx) {
    return PAD_NAMES[idx] || 'BTN ' + idx;
}

function cleanList(list, valid) {
    const out = [];
    if (Array.isArray(list)) {
        for (const v of list) if (valid(v) && !out.includes(v)) out.push(v);
    }
    return out.slice(0, 4);
}

export class Bindings {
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

export const SETTINGS_KEY = 'gbc_settings_v1';

export const DEFAULT_SETTINGS = {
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

export const PPU_ACCURACY_MODES = ['accurate', 'fast'];
export const SGB_DEFAULT_BORDER_MODES = ['off', 'sgb-games', 'always'];
export const SGB_MODELS = ['', 'sgb', 'sgb2'];

// ---- SGB / colour: DMG palettes (shade 0 = lightest .. 3 = darkest), set via ppu.setDmgColors ----
export const DMG_PALETTES = {
    green: { label: 'Classic green', colors: [[224, 248, 208], [136, 192, 112], [52, 104, 86], [8, 24, 32]] },
    grey: { label: 'Grey', colors: [[255, 255, 255], [170, 170, 170], [85, 85, 85], [0, 0, 0]] },
    pocket: { label: 'Pocket', colors: [[196, 207, 161], [139, 149, 109], [77, 83, 60], [31, 31, 31]] },
    dmg: { label: 'Original DMG', colors: [[155, 188, 15], [139, 172, 15], [48, 98, 48], [15, 56, 15]] },
};
export const COLOR_CORRECTION_LABELS = { raw: 'Off (raw)', cgb: 'CGB LCD', gba: 'GBA' };
// ---- end SGB / colour ----

// Small persisted settings object. `values` holds the plain settings, `bindings` the input map.
export class Settings {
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
