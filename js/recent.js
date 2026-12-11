// "Recent ROMs": ROM files the user picked or dropped, kept in IndexedDB (through a
// StateStore) so they can be reopened without the file picker. ROMs fetched from the
// game list are never stored. Bounded by entry count, size per ROM and total size.

export const RECENT_LIMITS = {
    maxEntries: 6,
    maxRomBytes: 8 * 1024 * 1024,     // the largest Game Boy cartridges are 8 MiB
    maxTotalBytes: 24 * 1024 * 1024,
};

const INDEX_KEY = 'recent:index';
const romKey = (name) => 'rom:' + name;

export class RecentRoms {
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
