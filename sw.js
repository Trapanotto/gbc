// Service worker: keeps the app shell available offline.
//
//  - Same-origin files (page, styles, scripts, icons): network first, falling back to the
//    cache, so a new deployment is picked up on the next load while offline still works.
//    Bump VERSION to drop everything cached by older versions.
//  - ROM files (.gb / .gbc / .rom) and saves are never cached or touched.
//  - Google Fonts (cross-origin): stale-while-revalidate in a separate cache, so the pixel
//    font is available offline once it has been seen. Without it the CSS falls back to monospace.
const VERSION = 'v4';
const SHELL_CACHE = 'gbc-shell-' + VERSION;
const FONT_CACHE = 'gbc-fonts-' + VERSION;

const SHELL = [
    './', 'index.html', 'style.css', 'manifest.webmanifest',
    'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
    'js/main.js', 'js/cpu.js', 'js/mmu.js', 'js/ppu.js', 'js/apu.js', 'js/io.js', 'js/sgb.js', 'js/utils.js',
    'js/storage.js', 'js/settings.js', 'js/rewind.js', 'js/recent.js', 'js/link.js', 'js/debugger.js', 'js/cheats.js', 'js/printer.js', 'js/sgb-border.js', 'js/audio-worklet.js',
];

const ROM_FILE = /\.(gb|gbc|rom|sav)$/i;
const FONT_HOSTS = new Set(['fonts.googleapis.com', 'fonts.gstatic.com']);

self.addEventListener('install', (event) => {
    event.waitUntil((async () => {
        const cache = await caches.open(SHELL_CACHE);
        // One missing file must not block the install
        await Promise.all(SHELL.map((url) => cache.add(new Request(url, { cache: 'reload' })).catch(() => {})));
        await self.skipWaiting();
    })());
});

self.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
        for (const key of await caches.keys()) {
            if (key !== SHELL_CACHE && key !== FONT_CACHE) await caches.delete(key);
        }
        await self.clients.claim();
    })());
});

async function networkFirst(request) {
    const cache = await caches.open(SHELL_CACHE);
    try {
        const response = await fetch(request);
        if (response && response.ok && response.status === 200) cache.put(request, response.clone()).catch(() => {});
        return response;
    } catch (err) {
        const hit = await cache.match(request, { ignoreSearch: true });
        if (hit) return hit;
        if (request.mode === 'navigate') {
            const page = await cache.match('index.html');
            if (page) return page;
        }
        throw err;
    }
}

async function staleWhileRevalidate(request) {
    const cache = await caches.open(FONT_CACHE);
    const hit = await cache.match(request);
    const refresh = fetch(request).then((response) => {
        if (response && (response.ok || response.type === 'opaque')) cache.put(request, response.clone()).catch(() => {});
        return response;
    });
    if (hit) { refresh.catch(() => {}); return hit; }
    return refresh;
}

self.addEventListener('fetch', (event) => {
    const request = event.request;
    if (request.method !== 'GET') return;
    let url;
    try { url = new URL(request.url); } catch (e) { return; }
    if (url.origin === self.location.origin) {
        if (ROM_FILE.test(url.pathname)) return;           // never cache ROMs: let the browser fetch them
        if (url.pathname.endsWith('/sw.js')) return;
        event.respondWith(networkFirst(request));
    } else if (FONT_HOSTS.has(url.hostname)) {
        event.respondWith(staleWhileRevalidate(request));
    }
});
