// Game Genie / GameShark cheat code parsing and application.
// Pure logic: no DOM, no imports.

const HEX_RE = /^[0-9A-F]+$/;

export function parseCheat(text) {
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

export class CheatSet {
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
