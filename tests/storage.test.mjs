import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StateStore } from '../js/storage.js';

// Minimal in-memory stand-in for the parts of IndexedDB that StateStore uses.
function createFakeIndexedDB() {
    const databases = new Map();

    function makeDb() {
        const stores = new Map();
        return {
            version: 0,
            objectStoreNames: { contains: (name) => stores.has(name) },
            createObjectStore(name) {
                stores.set(name, new Map());
                return stores.get(name);
            },
            transaction(storeName, mode) {
                const data = stores.get(storeName);
                if (!data) throw new Error('NotFoundError: no such store ' + storeName);
                const tx = {
                    oncomplete: null,
                    onerror: null,
                    onabort: null,
                    error: null,
                    _pending: 0,
                    _done: false,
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
        open(name, version) {
            const req = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
            queueMicrotask(() => {
                let db = databases.get(name);
                if (!db) {
                    db = makeDb();
                    databases.set(name, db);
                }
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

function withFakeIndexedDB(fn) {
    return async (t) => {
        const original = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
        globalThis.indexedDB = createFakeIndexedDB();
        try {
            await fn(t);
        } finally {
            if (original) Object.defineProperty(globalThis, 'indexedDB', original);
            else delete globalThis.indexedDB;
        }
    };
}

test('set then get round-trips a nested object', withFakeIndexedDB(async () => {
    const store = new StateStore();
    const value = { cpu: { pc: 0x100, regs: [1, 2, 3] }, io: { flags: { a: true } }, savedAt: 42 };
    await store.set('state:test.gb', value);
    assert.deepEqual(await store.get('state:test.gb'), value);
}));

test('get of a missing key resolves to null', withFakeIndexedDB(async () => {
    const store = new StateStore();
    assert.equal(await store.get('nope'), null);
}));

test('delete removes a stored key', withFakeIndexedDB(async () => {
    const store = new StateStore();
    await store.set('k', { a: 1 });
    await store.delete('k');
    assert.equal(await store.get('k'), null);
}));

test('two instances with the same database share data', withFakeIndexedDB(async () => {
    const a = new StateStore();
    const b = new StateStore();
    await a.set('shared', { n: 7 });
    assert.deepEqual(await b.get('shared'), { n: 7 });
}));

test('all methods reject when indexedDB is unavailable', async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    delete globalThis.indexedDB;
    try {
        const store = new StateStore();
        await assert.rejects(store.get('k'));
        await assert.rejects(store.set('k', 1));
        await assert.rejects(store.delete('k'));
    } finally {
        if (original) Object.defineProperty(globalThis, 'indexedDB', original);
    }
});
