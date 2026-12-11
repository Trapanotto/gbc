// Promise-based key/value store for savestates, backed by IndexedDB.

export class StateStore {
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
