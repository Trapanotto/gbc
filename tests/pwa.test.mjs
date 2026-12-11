// PWA files: manifest, icons and the service worker (run in a vm with a tiny fake worker scope).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (f) => readFileSync(ROOT + f, 'utf8');

test('manifest.webmanifest is valid and its icons exist with the right size', () => {
    const m = JSON.parse(read('manifest.webmanifest'));
    assert.ok(m.name && m.short_name);
    assert.equal(m.display, 'standalone');
    assert.ok(existsSync(ROOT + m.start_url.replace('./', '')));
    assert.ok(m.icons.length >= 2);
    for (const icon of m.icons) {
        const file = ROOT + icon.src;
        assert.ok(existsSync(file), icon.src + ' exists');
        if (icon.type === 'image/png') {
            const buf = readFileSync(file);
            assert.deepEqual([...buf.subarray(0, 8)], [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
            const [w, h] = icon.sizes.split('x').map(Number);
            assert.equal(buf.readUInt32BE(16), w);
            assert.equal(buf.readUInt32BE(20), h);
        } else {
            assert.match(readFileSync(file, 'utf8'), /^<svg /);
        }
    }
    const html = read('index.html');
    assert.match(html, /<link rel="manifest" href="manifest\.webmanifest">/);
    assert.match(html, /<meta name="theme-color"/);
});

test('the fonts stylesheet does not block rendering and the CSS has a local fallback', () => {
    const html = read('index.html');
    const link = html.match(/<link[^>]*fonts\.googleapis\.com[^>]*>/)[0];
    assert.match(link, /media="print"/, 'loaded asynchronously');
    assert.ok(!/rel="stylesheet"[^>]*>\s*<link[^>]*fonts/.test(html));
    const css = read('style.css');
    for (const m of css.matchAll(/font-family:\s*'Press Start 2P',\s*([a-z-]+)/g)) assert.equal(m[1], 'monospace');
});

function loadWorker({ fetchImpl, cached = new Map() }) {
    const listeners = {};
    const caches = new Map();
    const makeCache = (name) => {
        if (!caches.has(name)) caches.set(name, new Map());
        const store = caches.get(name);
        return {
            match: async (req) => store.get(typeof req === 'string' ? req : req.url) || undefined,
            put: async (req, res) => { store.set(typeof req === 'string' ? req : req.url, res); },
            add: async (req) => { const r = typeof req === 'string' ? req : req.url; store.set(r, await fetchImpl(req)); },
        };
    };
    const ctx = {
        self: {
            location: { origin: 'http://localhost:8080' },
            addEventListener: (t, fn) => { listeners[t] = fn; },
            skipWaiting: async () => {},
            clients: { claim: async () => {} },
        },
        caches: { open: async (n) => makeCache(n), keys: async () => [...caches.keys()], delete: async (n) => caches.delete(n) },
        fetch: (...a) => fetchImpl(...a),
        Request: class { constructor(url, init) { this.url = new URL(url, 'http://localhost:8080/').href; Object.assign(this, init); } },
        URL, Promise,
    };
    vm.createContext(ctx);
    vm.runInContext(read('sw.js'), ctx);
    const fire = async (url, extra = {}) => {
        let responded = null;
        const event = { request: { method: 'GET', url, mode: 'no-cors', ...extra }, respondWith: (p) => { responded = p; } };
        listeners.fetch(event);
        return responded ? await responded : undefined;
    };
    return { ctx, listeners, caches, fire };
}

test('service worker: never touches ROMs, serves the shell network-first with offline fallback', async () => {
    let online = true;
    const fetched = [];
    const fetchImpl = async (req) => {
        const url = typeof req === 'string' ? req : req.url;
        fetched.push(url);
        if (!online) throw new Error('offline');
        return { ok: true, status: 200, url, clone() { return this; }, body: 'fresh:' + url };
    };
    const w = loadWorker({ fetchImpl });

    // ROMs and saves are left to the browser: the worker does not respond at all
    for (const rom of ['tetris.gb', 'a/b/zelda.gbc', 'x.ROM', 'y.sav']) {
        assert.equal(await w.fire('http://localhost:8080/' + rom), undefined, rom);
    }
    // non-GET and unrelated cross-origin requests are ignored
    assert.equal(await w.fire('http://localhost:8080/js/main.js', { method: 'POST' }), undefined);
    assert.equal(await w.fire('https://example.com/x.js'), undefined);

    // install precaches the shell, activate drops old caches
    let installed;
    w.listeners.install({ waitUntil: (p) => { installed = p; } });
    await installed;
    const shell = w.caches.get([...w.caches.keys()].find((k) => k.startsWith('gbc-shell-')));
    for (const f of ['index.html', 'style.css', 'js/main.js', 'js/settings.js', 'js/rewind.js', 'js/recent.js', 'manifest.webmanifest']) {
        assert.ok([...shell.keys()].some((k) => k.endsWith('/' + f)), f + ' precached');
    }
    assert.ok(![...shell.keys()].some((k) => /\.(gb|gbc)$/.test(k)), 'no ROM in the shell cache');
    w.caches.set('gbc-shell-old', new Map());
    let activated;
    w.listeners.activate({ waitUntil: (p) => { activated = p; } });
    await activated;
    assert.ok(!w.caches.has('gbc-shell-old'), 'old cache removed');

    // online: fresh copy wins and is cached; offline: the cached copy is served
    const res = await w.fire('http://localhost:8080/js/main.js');
    assert.equal(res.body, 'fresh:http://localhost:8080/js/main.js');
    online = false;
    const off = await w.fire('http://localhost:8080/js/main.js');
    assert.equal(off.body, 'fresh:http://localhost:8080/js/main.js', 'served from the cache while offline');
    // offline navigation falls back to index.html
    const nav = await w.fire('http://localhost:8080/', { mode: 'navigate' });
    assert.ok(nav, 'navigation answered offline');
    // a file that was never cached fails like the network would
    await assert.rejects(() => w.fire('http://localhost:8080/js/never-seen.js'));
    // fonts: stale-while-revalidate
    online = true;
    const f1 = await w.fire('https://fonts.googleapis.com/css2?family=Press+Start+2P');
    assert.ok(f1);
    online = false;
    const f2 = await w.fire('https://fonts.googleapis.com/css2?family=Press+Start+2P');
    assert.equal(f2, f1, 'font stylesheet served from cache offline');
});

test('every file the service worker precaches exists', () => {
    const src = read('sw.js');
    const list = src.match(/const SHELL = \[([\s\S]*?)\];/)[1];
    const files = [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    assert.ok(files.length > 15);
    for (const f of files) assert.ok(f === './' || existsSync(ROOT + f), f + ' missing');
    for (const f of readFileSyncJsList()) assert.ok(files.includes('js/' + f), 'js/' + f + ' is not precached');
});

function readFileSyncJsList() {
    return readdirSync(ROOT + 'js').filter((f) => f.endsWith('.js'));
}
