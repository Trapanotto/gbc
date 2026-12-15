// Unit tests for the pure front-end modules: rewind ring buffer, bindings, recent ROMs store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RewindBuffer } from '../js/rewind.js';
import { Bindings, keyToken, keyLabel, DEFAULT_KEYS, ACTIONS } from '../js/settings.js';
import { RecentRoms } from '../js/recent.js';
import { StateStore } from '../js/storage.js';
import { createFakeIndexedDB } from './fake-dom.mjs';

const big = (ch, n = 40000) => ch.repeat(n);

test('RewindBuffer: LIFO, bounded by count and bytes, shares unchanged big strings', () => {
    const rb = new RewindBuffer({ maxSnapshots: 5 });
    for (let i = 0; i < 8; i++) rb.push({ mmu: { vram: big('v'), wram: big(String(i)), n: i }, cpu: { pc: i } });
    assert.equal(rb.length, 5);
    assert.equal(rb.items[0].snap.cpu.pc, 3, 'oldest dropped first');
    assert.equal(rb.peek().cpu.pc, 7);
    assert.strictEqual(rb.items[0].snap.mmu.vram, rb.items[4].snap.mmu.vram, 'identical strings are one object');
    // only the changing image costs bytes (plus a small overhead per snapshot)
    assert.ok(rb.bytes < 5 * 50000, 'bytes ' + rb.bytes);
    assert.equal(rb.pop().cpu.pc, 7);
    assert.equal(rb.pop().cpu.pc, 6);
    assert.equal(rb.length, 3);
    rb.clear();
    assert.equal(rb.length, 0);
    assert.equal(rb.bytes, 0);
    assert.equal(rb.pop(), null);
    assert.equal(rb.peek(), null);

    const budget = new RewindBuffer({ maxSnapshots: 1000, maxBytes: 200000 });
    for (let i = 0; i < 50; i++) budget.push({ mmu: { wram: big(String(i % 10) + String(i), 20000) } });
    assert.ok(budget.length < 50 && budget.length >= 1);
    assert.ok(budget.bytes <= 200000);
    // a single oversized snapshot is still kept (never leaves the buffer empty)
    const one = new RewindBuffer({ maxBytes: 10 });
    one.push({ mmu: { wram: big('x') } });
    assert.equal(one.length, 1);
});

test('Bindings: key tokens, conflicts, defaults, serialisation', () => {
    assert.equal(keyToken({ key: 'X' }), 'x');
    assert.equal(keyToken({ key: ' ' }), 'Space');
    assert.equal(keyToken({ key: 'Insert', code: 'Numpad0' }), 'Numpad0');
    assert.equal(keyToken({ key: 'ArrowUp' }), 'ArrowUp');
    assert.equal(keyToken({ key: 'Dead' }), '');
    assert.equal(keyToken(null), '');
    assert.equal(keyLabel('Numpad0'), 'NUM 0');
    assert.equal(keyLabel('ArrowLeft'), 'LEFT');
    assert.equal(keyLabel('Backspace'), 'BKSP');

    const b = new Bindings();
    for (const a of ACTIONS) assert.deepEqual(b.keys[a], DEFAULT_KEYS[a]);
    const seen = new Set();
    for (const a of ACTIONS) for (const t of b.keys[a]) { assert.ok(!seen.has(t), 'default key used twice: ' + t); seen.add(t); }
    assert.equal(b.actionForKey('x'), 'a');
    assert.equal(b.actionForKey('Backspace'), 'rewind');
    assert.equal(b.actionForKey('nope'), undefined);
    assert.equal(b.bindKey('b', 'x'), true);
    assert.equal(b.actionForKey('x'), 'b');
    assert.deepEqual(b.keys.a, ['a'], 'x moved away from A');
    assert.equal(b.bindKey('nonsense', 'q'), false);
    assert.equal(b.bindPad('a', 4), true);
    assert.deepEqual(b.pad.rewind, [], 'pad button 4 moved from rewind to A');
    assert.deepEqual(new Bindings(JSON.parse(JSON.stringify(b))).toJSON(), b.toJSON(), 'JSON round trip');
    b.clearKey('a');
    assert.equal(b.actionForKey('a'), undefined);
    b.reset();
    assert.deepEqual(b.keys.a, ['x', 'a']);
    assert.equal(b.padPressed('a', [{ pressed: true }]), true);
    assert.equal(b.padPressed('a', [{ pressed: false }]), false);
    assert.equal(b.keysText('b'), 'Z / Y / S');
});

test('RecentRoms: size and count caps, reuse of a name, remove, touch', async () => {
    const realIdb = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    Object.defineProperty(globalThis, 'indexedDB', { value: createFakeIndexedDB(), configurable: true, writable: true });
    try {
        const store = new StateStore('recent-test', 'savestates');
        const r = new RecentRoms(store, { maxEntries: 3, maxRomBytes: 1000, maxTotalBytes: 2500 });
        assert.deepEqual(await r.list(), []);
        assert.equal(await r.add('big.gb', new Uint8Array(1001)), false, 'over the per-ROM cap');
        assert.equal(await r.add('empty.gb', new Uint8Array(0)), false);
        assert.equal(await store.get('rom:big.gb'), null);
        for (const n of ['a', 'b', 'c', 'd']) assert.equal(await r.add(n + '.gb', new Uint8Array(500).fill(n.charCodeAt(0))), true);
        assert.deepEqual((await r.list()).map((e) => e.name), ['d.gb', 'c.gb', 'b.gb'], 'count cap drops the oldest');
        assert.equal(await store.get('rom:a.gb'), null, 'and its bytes');
        assert.equal((await r.get('c.gb'))[0], 'c'.charCodeAt(0));
        assert.equal(await r.get('zzz.gb'), null);
        await r.add('c.gb', new Uint8Array(800).fill(1)); // same name: replaced, moved to the front
        assert.deepEqual((await r.list()).map((e) => [e.name, e.size]), [['c.gb', 800], ['d.gb', 500], ['b.gb', 500]]);
        await r.add('e.gb', new Uint8Array(900)); // total cap: 900+800+500 = 2200 ok, drop count cap first
        assert.deepEqual((await r.list()).map((e) => e.name), ['e.gb', 'c.gb', 'd.gb']);
        await r.touch('d.gb');
        assert.deepEqual((await r.list()).map((e) => e.name), ['d.gb', 'e.gb', 'c.gb']);
        await r.remove('e.gb');
        assert.ok(!(await r.list()).some((e) => e.name === 'e.gb'));
        assert.equal(await store.get('rom:e.gb'), null);
        // concurrent calls do not lose entries
        const r2 = new RecentRoms(store, { maxEntries: 6 });
        await Promise.all(['p', 'q', 'r'].map((n) => r2.add(n + '.gb', new Uint8Array(10))));
        const names = (await r2.list()).map((e) => e.name);
        for (const n of ['p.gb', 'q.gb', 'r.gb']) assert.ok(names.includes(n), n);
    } finally {
        if (realIdb) Object.defineProperty(globalThis, 'indexedDB', realIdb); else delete globalThis.indexedDB;
    }
});
test('Settings: PPU accuracy, SGB default border, rumble and GBA mode have validated defaults', async () => {
    const { Settings, DEFAULT_SETTINGS, PPU_ACCURACY_MODES, SGB_DEFAULT_BORDER_MODES } = await import('../js/settings.js');
    assert.deepEqual([DEFAULT_SETTINGS.ppuAccuracy, DEFAULT_SETTINGS.sgbDefaultBorder, DEFAULT_SETTINGS.rumble, DEFAULT_SETTINGS.gbaMode], ['accurate', 'off', true, false]);
    assert.deepEqual(PPU_ACCURACY_MODES, ['accurate', 'fast']);
    assert.deepEqual(SGB_DEFAULT_BORDER_MODES, ['off', 'sgb-games', 'always']);
    let saved = null;
    const store = { getItem: () => saved, setItem: (k, v) => { saved = v; } };
    const s = new Settings(store);
    s.set('ppuAccuracy', 'fast'); s.set('sgbDefaultBorder', 'always'); s.set('rumble', false); s.set('gbaMode', true);
    const back = new Settings(store);
    assert.deepEqual([back.get('ppuAccuracy'), back.get('sgbDefaultBorder'), back.get('rumble'), back.get('gbaMode')], ['fast', 'always', false, true]);
    const bad = new Settings({ getItem: () => JSON.stringify({ ppuAccuracy: 'turbo', sgbDefaultBorder: 7, rumble: 'no', gbaMode: 1 }), setItem() {} });
    assert.deepEqual([bad.get('ppuAccuracy'), bad.get('sgbDefaultBorder'), bad.get('rumble'), bad.get('gbaMode')], ['accurate', 'off', true, false]);
});

test('Settings: the console (sgbModel) is validated', async () => {
    const { Settings, DEFAULT_SETTINGS, SGB_MODELS } = await import('../js/settings.js');
    assert.equal(DEFAULT_SETTINGS.sgbModel, '');
    assert.deepEqual(SGB_MODELS, ['', 'sgb', 'sgb2']);
    let saved = null;
    const store = { getItem: () => saved, setItem: (k, v) => { saved = v; } };
    new Settings(store).set('sgbModel', 'sgb2');
    assert.equal(new Settings(store).get('sgbModel'), 'sgb2');
    assert.equal(new Settings({ getItem: () => JSON.stringify({ sgbModel: 'snes' }), setItem() {} }).get('sgbModel'), '');
});
