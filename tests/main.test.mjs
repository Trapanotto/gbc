// Integration test for the browser front end (js/main.js) run under Node with a small
// hand-written fake DOM (tests/fake-dom.mjs) and synthetic ROMs; no commercial ROM needed.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { installFakeDom, makeRom } from './fake-dom.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const INDEX_HTML = ROOT + 'index.html';

// Ids main.js / io.js look up but only use when present (guarded by `if (el)`).
const OPTIONAL_IDS = new Set(['btn-step', 'btn-fps']);

let env;
let gb;

// Wall clock seen by the emulated cartridge (mmu.now). A real clock would tick the MBC3 RTC
// registers while a test runs, so any test that takes more than a second under CPU load would
// see RTC registers change between two snapshots. Frozen, the RTC only moves when a test sets it.
const WALL_NOW = Date.UTC(2026, 11, 13, 12, 0, 0);

// No file-level after hook: in a name-filtered run it can start while the selected test is still
// running, so anything it tears down (or any fixed delay in it) races the test. Each test file
// runs in its own process, which exits and releases everything anyway.
before(async () => {
    console.log = console.warn = console.info = console.error = () => {};
    env = installFakeDom({ indexHtml: INDEX_HTML });
    await import('../js/main.js'); // runs initEmulator() -> window.gb
    gb = env.window.gb;
    gb.mmu.now = () => WALL_NOW;
    gb.mmu.rtcLast = WALL_NOW;
    gb.mmu.rtcSub = 0;
});

// ---- helpers ---------------------------------------------------------------

function fakeFile(name, bytes) {
    return { name, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
}

// The path used by the "Load ROM" button: the file input's change event.
async function loadViaInput(bytes, name, inputId = 'rom-file') {
    const input = env.el(inputId);
    input.files = [fakeFile(name, bytes)];
    input.dispatch('change');
    await env.settle();
}

// Instruction-level run (independent of the loop's wall-clock budget bookkeeping).
function runCycles(n) {
    let c = 0;
    while (c < n) {
        c += gb.cpu.step();
        if (gb.ppu.frameComplete) gb.ppu.frameComplete = false;
    }
}

// Full machine state (RTC timestamp excluded: it is wall-clock based).
function snapshot() {
    const s = {
        cpu: gb.cpu.save(), mmu: gb.mmu.save(), ppu: gb.ppu.save(), io: gb.io.save(),
    };
    delete s.mmu.rtcLast;
    delete s.mmu.rtcSub; // sub-second RTC remainder, also wall-clock based
    return JSON.parse(JSON.stringify(s));
}

const wramByte = (addr) => gb.mmu.wram[addr - 0xC000];

// ---- tests -----------------------------------------------------------------

test('every element id the scripts look up exists in index.html', () => {
    const ids = env.idTags;
    assert.ok(ids.has('screen') && ids.has('rom-file') && ids.has('status-text'), 'index.html parsed');

    // Static: string literals passed to getElementById in the page scripts
    for (const file of ['js/main.js', 'js/io.js', 'js/ppu.js']) {
        const src = readFileSync(ROOT + file, 'utf8');
        // getElementById('x') and main.js's shorthand $('x')
        const used = [...src.matchAll(/(?:getElementById|(?<![\w$])\$)\(\s*(['"`])([^'"`$]+)\1\s*\)/g)].map((m) => m[2]);
        if (file === 'js/main.js') assert.ok(used.length > 10, file + ' uses getElementById');
        for (const id of used) {
            if (OPTIONAL_IDS.has(id)) continue;
            assert.ok(ids.has(id), `${file} looks up #${id}, which index.html does not define`);
        }
    }

    // Dynamic: everything requested while the page script initialised (incl. ids built at run time)
    for (const id of env.missingIds) {
        assert.ok(OPTIONAL_IDS.has(id), `#${id} was requested at init but index.html has no such element`);
    }
});

test('page script initialises and wires the UI', () => {
    assert.ok(gb, 'window.gb is set');
    assert.equal(gb.romLoaded, false);
    assert.equal(gb.running, false);
    assert.equal(env.pendingFrames(), 0, 'nothing is scheduled before a ROM is loaded');
    for (const id of ['rom-file', 'mobile-rom-file']) {
        assert.equal(env.el(id).listenerCount('change'), 1, id + ' change handler');
    }
    for (const id of ['btn-reset', 'btn-pause', 'btn-save', 'btn-load', 'btn-debug', 'btn-turbo', 'btn-copy',
        'btn-save-mobile', 'btn-load-mobile', 'btn-turbo-mobile']) {
        assert.equal(env.el(id).listenerCount('click'), 1, id + ' click handler');
    }
    // Controls are harmless without a ROM
    env.el('btn-pause').dispatch('click');
    env.el('btn-reset').dispatch('click');
    assert.equal(gb.running, false);
    assert.equal(env.pendingFrames(), 0);
    assert.equal(gb.step(), undefined);
});

test('save/load state without a ROM report failure', async () => {
    assert.equal(await gb.saveState(), false);
    assert.equal(await gb.loadState(), false);
});

test('DMG ROM: file input starts emulation and animation frames advance the machine', async () => {
    await loadViaInput(makeRom(), 'dmg-test.gb');
    assert.equal(gb.romLoaded, true);
    assert.equal(gb.romName, 'dmg-test.gb');
    assert.equal(gb.mmu.cgbMode, false);
    assert.equal(gb.running, true);
    assert.equal(env.pendingFrames(), 1, 'exactly one pending animation frame');
    assert.equal(env.el('status-text').textContent, 'Running: dmg-test.gb');
    assert.equal(env.el('btn-pause').textContent, 'PAUSE');
    assert.equal(gb.cpu.pc, 0x100);
    assert.equal(gb.cpu.ticks, 0);

    const putBefore = env.ctx.putImageDataCalls;
    env.frames(12);
    assert.equal(env.pendingFrames(), 1, 'loop keeps rescheduling itself');
    // 11 frames of budget (the first call only latches the timestamp)
    assert.ok(gb.cpu.ticks > 10 * 70224 && gb.cpu.ticks < 13 * 70224, 'cpu ticks ' + gb.cpu.ticks);
    assert.ok(env.ctx.putImageDataCalls - putBefore >= 10, 'frames were presented');
    assert.equal(env.ctx.lastImage, gb.ppu.frameBuffer);

    // The synthetic program ran: tile 0 written, counter at C001 incrementing
    assert.equal(gb.mmu.vram[0], 0xFF);
    assert.equal(gb.mmu.vram[15], 0xFF);
    assert.ok(gb.cpu.pc >= 0x150 && gb.cpu.pc <= 0x17A, 'pc in the main loop: ' + gb.cpu.pc.toString(16));
    const c1 = wramByte(0xC001);
    env.frames(3);
    assert.notEqual(wramByte(0xC001), c1, 'program counter byte advances');

    // Whole BG is colour 3 of the DMG palette -> uniform dark pixels, alpha 255
    const d = gb.ppu.frameBuffer.data;
    for (const px of [0, 160 * 70 + 80, 160 * 144 - 1]) {
        assert.ok(d[px * 4] < 0x60 && d[px * 4 + 1] < 0x60 && d[px * 4 + 2] < 0x60, 'dark pixel ' + px);
        assert.equal(d[px * 4 + 3], 255);
    }
});

test('CGB ROM (header flag 0x80): drag & drop loads it in CGB mode', async () => {
    const over = env.docEvent('dragover');
    assert.equal(over.defaultPrevented, true);
    const ev = env.docEvent('drop', { dataTransfer: { files: [fakeFile('cgb-test.gbc', makeRom({ cgb: true }))] } });
    assert.equal(ev.defaultPrevented, true);
    await env.settle();
    assert.equal(gb.romName, 'cgb-test.gbc');
    assert.equal(gb.mmu.cgbMode, true);
    assert.equal(gb.mmu.cgbHardware, true);
    assert.equal(gb.cpu.a, 0x11, 'CGB boot register state');
    assert.equal(env.el('status-text').textContent, 'Running: cgb-test.gbc');

    // a drop without files is ignored
    env.docEvent('drop', { dataTransfer: { files: [] } });
    env.docEvent('drop', {});
    await env.settle();
    assert.equal(gb.romName, 'cgb-test.gbc');

    const putBefore = env.ctx.putImageDataCalls;
    env.frames(12);
    assert.ok(gb.cpu.ticks > 10 * 70224);
    assert.ok(env.ctx.putImageDataCalls - putBefore >= 10);
    assert.equal(gb.mmu.vram[0], 0xFF);
    const d = gb.ppu.frameBuffer.data;
    assert.ok(d[0] < 0x60 && d[1] < 0x60 && d[2] < 0x60, 'dark CGB pixel');
    assert.equal(d[3], 255);
    assert.equal(gb.io.doubleSpeed, false);
});

test('ROM from a URL and from the mobile file input; load failures are reported', async () => {
    const realFetch = globalThis.fetch;
    const rom = makeRom();
    globalThis.fetch = async (url) => {
        if (url.endsWith('missing.gb')) return { ok: false, status: 404 };
        return { ok: true, arrayBuffer: async () => rom.buffer.slice(0) };
    };
    try {
        await gb.loadROMFromUrl('roms/listed-a.gb');
        assert.equal(gb.romName, 'listed-a.gb');
        assert.equal(env.el('status-text').textContent, 'Running: listed-a.gb');
        await gb.loadROMFromUrl('roms/missing.gb');
        assert.equal(env.el('status-text').textContent, 'Load Failed: roms/missing.gb');
        env.location.protocol = 'file:';
        await gb.loadROMFromUrl('roms/missing.gb');
        assert.match(env.el('status-text').textContent, /No web server/);
        env.location.protocol = 'http:';
    } finally {
        if (realFetch) globalThis.fetch = realFetch; else delete globalThis.fetch;
    }
    await loadViaInput(makeRom(), 'mobile.gb', 'mobile-rom-file');
    assert.equal(gb.romName, 'mobile.gb');
    // a file whose bytes cannot be read -> "Load Failed", the running game is untouched
    const input = env.el('rom-file');
    input.files = [{ name: 'broken.gb', arrayBuffer: async () => { throw new Error('read error'); } }];
    input.dispatch('change');
    await env.settle();
    assert.equal(env.el('status-text').textContent, 'Load Failed: broken.gb');
    assert.equal(gb.romName, 'mobile.gb');
    // no file chosen (dialog cancelled)
    input.files = [];
    input.dispatch('change');
    await env.settle();
    assert.equal(gb.romName, 'mobile.gb');
});

test('keyboard, touch and gamepad input reach the joypad register the ROM reads', async () => {
    await loadViaInput(makeRom(), 'input.gb');
    env.frames(4);
    // C000 = P1 with the d-pad selected, C002 = P1 with the buttons selected
    assert.equal(wramByte(0xC000), 0xEF, 'idle d-pad');
    assert.equal(wramByte(0xC002), 0xDF, 'idle buttons');

    const down = env.keydown('ArrowRight');
    assert.equal(down.defaultPrevented, true, 'mapped keys are not passed on to the page');
    assert.equal(gb.io.buttons.right, true);
    env.frames(3);
    assert.equal(wramByte(0xC000), 0xEE, 'right pressed (bit 0 low)');
    env.keyup('ArrowRight');
    env.frames(3);
    assert.equal(wramByte(0xC000), 0xEF);

    env.keydown('ArrowDown'); env.keydown('ArrowLeft');
    env.keydown('x');       // A
    env.keydown('Enter');   // START
    env.frames(3);
    assert.equal(wramByte(0xC000), 0xEF & ~0x08 & ~0x02);
    assert.equal(wramByte(0xC002), 0xDF & ~0x01 & ~0x08);
    for (const k of ['ArrowDown', 'ArrowLeft', 'x', 'Enter']) env.keyup(k);
    env.frames(3);
    assert.equal(wramByte(0xC000), 0xEF);
    assert.equal(wramByte(0xC002), 0xDF);

    assert.equal(env.keydown('q').defaultPrevented, false, 'unmapped keys are left alone');

    // Two keys for one button: stays down until both are released
    env.keydown('x'); env.keydown('a');
    env.keyup('x');
    assert.equal(gb.io.buttons.a, true);
    env.keyup('a');
    assert.equal(gb.io.buttons.a, false);

    // On-screen (mobile) button
    const btnB = env.el('btn-b');
    const press = btnB.dispatch('touchstart');
    assert.equal(press.defaultPrevented, true);
    env.frames(3);
    assert.equal(wramByte(0xC002), 0xDF & ~0x02);
    assert.ok(btnB.classList.contains('active'));
    btnB.dispatch('touchend');
    env.frames(3);
    assert.equal(wramByte(0xC002), 0xDF);

    // Gamepad: polled once per animation frame
    const buttons = Array.from({ length: 16 }, () => ({ pressed: false }));
    buttons[15] = { pressed: true }; // d-pad right
    env.gamepads[0] = { connected: true, mapping: 'standard', buttons, axes: [0, 0] };
    env.frames(3);
    assert.equal(wramByte(0xC000), 0xEE, 'gamepad right');
    env.gamepads[0] = null;
    env.frames(3);
    assert.equal(wramByte(0xC000), 0xEF);
});

test('pause / resume / reset', async () => {
    await loadViaInput(makeRom(), 'ctl.gb');
    env.frames(5);
    const pause = env.el('btn-pause');

    pause.dispatch('click');
    assert.equal(gb.running, false);
    assert.equal(env.pendingFrames(), 0, 'loop cancelled');
    assert.equal(pause.textContent, 'RESUME');
    assert.equal(env.el('status-text').textContent, 'Paused');
    const ticks = gb.cpu.ticks;
    env.frames(5);
    assert.equal(gb.cpu.ticks, ticks, 'nothing runs while paused');

    pause.dispatch('click');
    assert.equal(gb.running, true);
    assert.equal(pause.textContent, 'PAUSE');
    assert.equal(env.el('status-text').textContent, 'Running');
    assert.equal(env.pendingFrames(), 1, 'one loop only');
    env.frames(5);
    assert.ok(gb.cpu.ticks > ticks);

    // Starting twice must not leave two loops behind
    gb.start(); gb.start();
    assert.equal(env.pendingFrames(), 1);

    env.frames(3);
    env.el('btn-reset').dispatch('click');
    assert.equal(gb.cpu.pc, 0x100);
    assert.equal(gb.cpu.ticks, 0);
    assert.equal(gb.ppu.ly, 0);
    assert.equal(gb.running, true);
    assert.equal(env.pendingFrames(), 1);
    env.frames(5);
    assert.ok(gb.cpu.ticks > 0);

    // Reset while paused resumes (reset() restarts the loop)
    pause.dispatch('click');
    env.el('btn-reset').dispatch('click');
    assert.equal(gb.running, true);
    assert.equal(pause.textContent, 'PAUSE');
});

test('turbo runs ~3x as many cycles per frame and switches audio speed', async () => {
    await loadViaInput(makeRom(), 'turbo.gb');
    env.frames(2);
    let t0 = gb.cpu.ticks;
    env.frames(10);
    const normal = gb.cpu.ticks - t0;

    env.el('btn-turbo').dispatch('click');
    assert.equal(gb.turboMode, true);
    assert.equal(env.el('btn-turbo').textContent, 'TURBO: ON');
    assert.equal(gb.apu.speed, 3);
    t0 = gb.cpu.ticks;
    env.frames(10);
    const turbo = gb.cpu.ticks - t0;
    assert.ok(turbo / normal > 2.7 && turbo / normal < 3.3, `turbo ratio ${turbo / normal}`);

    // Numpad 0 toggles it off again (and is not passed on to the page)
    const ev = env.keydown('0', { code: 'Numpad0' });
    assert.equal(ev.defaultPrevented, true);
    assert.equal(gb.turboMode, false);
    assert.equal(env.el('btn-turbo').textContent, 'TURBO: OFF');
    assert.equal(gb.apu.speed, 1);

    // Mobile turbo button
    env.el('btn-turbo-mobile').dispatch('click');
    assert.equal(gb.turboMode, true);
    assert.equal(env.el('btn-turbo-mobile').textContent, 'TURBO: ON');
    assert.equal(env.el('btn-turbo-mobile').style.color, '#5849c2');
    env.el('btn-turbo-mobile').dispatch('click');
    assert.equal(gb.turboMode, false);
    assert.equal(env.el('btn-turbo-mobile').textContent, 'TURBO');

    // A new ROM keeps the chosen speed for audio
    gb.toggleTurbo();
    await loadViaInput(makeRom(), 'turbo2.gb');
    assert.equal(gb.apu.speed, 3);
    gb.toggleTurbo();
});

test('debug panel, single step, copy log, fps toggle', async () => {
    await loadViaInput(makeRom(), 'dbg.gb');
    env.frames(3);
    env.el('btn-debug').dispatch('click');
    assert.equal(gb.debugMode, true);
    assert.equal(env.el('debug-area').style.display, 'block');
    assert.equal(gb.running, false, 'auto-pause');
    assert.equal(env.el('status-text').textContent, 'Paused (Debug)');
    assert.match(env.el('debug-log').value, /CPU STATE/);
    assert.match(env.el('debug-log').value, /VRAM \(8000-9800\) Non-Zero Bytes: 16/);

    const pc = gb.cpu.pc, ticks = gb.cpu.ticks;
    gb.step();
    assert.ok(gb.cpu.ticks > ticks);
    assert.notEqual(gb.cpu.pc, pc);

    env.el('btn-copy').dispatch('click');
    assert.equal(env.el('btn-copy').textContent, 'COPIED!');

    env.el('btn-debug').dispatch('click');
    assert.equal(env.el('debug-area').style.display, 'none');

    gb.toggleFps();
    assert.equal(env.el('fps-counter').style.display, 'inline');
    gb.toggleFps();
    assert.equal(env.el('fps-counter').style.display, 'none');

    env.el('btn-pause').dispatch('click'); // resume
    assert.equal(gb.running, true);
});

test('an exception in the emulation core is caught: stop, status, debug panel', async () => {
    await loadViaInput(makeRom(), 'crash.gb');
    env.frames(2);
    gb.cpu.step = () => { throw new Error('boom'); };
    try {
        env.frames(2);
    } finally {
        delete gb.cpu.step;
    }
    assert.equal(gb.running, false);
    assert.equal(env.el('status-text').textContent, 'Paused (Debug)', 'the crash handler opens the debug panel (which overwrites the CRASHED status)');
    assert.equal(env.el('debug-area').style.display, 'block');
    env.el('btn-debug').dispatch('click'); // close the panel again
    env.el('btn-pause').dispatch('click'); // resume
    assert.equal(gb.running, true);
    env.frames(3);
});

test('save state then load state restores the machine and is deterministic', async () => {
    await loadViaInput(makeRom(), 'state.gb');
    env.frames(7);
    const s0 = snapshot();
    assert.equal(await gb.saveState(), true);

    env.frames(5);
    const later = snapshot();
    assert.notDeepEqual(later.cpu, s0.cpu);
    assert.ok(later.cpu.clock.t > s0.cpu.clock.t);
    assert.notEqual(later.mmu.wram, s0.mmu.wram, 'the program counter byte in RAM moved on');

    // Reference: keep running from the save point for K cycles (instruction stepping)
    const K = 3 * 70224 + 1234;
    assert.equal(await gb.loadState(), true);
    assert.deepEqual(snapshot(), s0, 'state right after loading equals the state at save time');
    assert.equal(gb.cpu.pc, s0.cpu.pc);
    assert.equal(gb.ppu.ly, s0.ppu.ly);
    assert.equal(gb.ppu.cycles, s0.ppu.cycles);
    assert.equal(wramByte(0xC001), gb.mmu.wram[1]);
    runCycles(K);
    const reference = snapshot();

    assert.equal(await gb.loadState(), true);
    assert.deepEqual(snapshot(), s0);
    runCycles(K);
    assert.deepEqual(snapshot(), reference, 'running K cycles after the load is deterministic');

    // Same through the animation-frame loop: two loads followed by identical frames agree
    assert.equal(await gb.loadState(), true);
    assert.equal(gb.lastTime, 0, 'no time jump after load');
    env.frames(8);
    const viaLoopA = snapshot();
    assert.ok(viaLoopA.cpu.clock.t > s0.cpu.clock.t);
    assert.equal(await gb.loadState(), true);
    env.frames(8);
    assert.deepEqual(snapshot(), viaLoopA);

    // The load did not stop the loop
    assert.equal(gb.running, true);
    assert.equal(env.pendingFrames(), 1);
});

test('save/load buttons (desktop and mobile) give feedback', async () => {
    await loadViaInput(makeRom(), 'buttons.gb');
    env.frames(3);
    const save = env.el('btn-save'), load = env.el('btn-load');
    load.dispatch('click');
    await env.settle();
    assert.equal(load.textContent, 'NO STATE');
    save.dispatch('click');
    await env.settle();
    assert.equal(save.textContent, 'SAVED!');
    load.dispatch('click');
    await env.settle();
    assert.equal(load.textContent, 'LOADED!');

    const saveM = env.el('btn-save-mobile'), loadM = env.el('btn-load-mobile');
    await loadViaInput(makeRom(), 'buttons-mobile.gb');
    loadM.dispatch('click');
    await env.settle();
    assert.equal(loadM.textContent, 'EMPTY');
    saveM.dispatch('click');
    await env.settle();
    assert.equal(saveM.textContent, 'SAVED!');
    loadM.dispatch('click');
    await env.settle();
    assert.equal(loadM.textContent, 'LOADED!');
});

test('savestates are per ROM name and live in IndexedDB', async () => {
    await loadViaInput(makeRom(), 'one.gb');
    env.frames(4);
    assert.equal(await gb.saveState(), true);
    const stored = await gb.stateStore.get('state:one.gb');
    assert.ok(stored && stored.cpu && stored.mmu && stored.ppu && stored.apu && stored.io);
    assert.equal(env.localStorage.getItem('gb_savestate_one.gb'), null, 'localStorage not used when IndexedDB works');
    await loadViaInput(makeRom(), 'two.gb');
    assert.equal(await gb.loadState(), false, 'no state for another ROM');
});

test('localStorage fallback when IndexedDB fails, and legacy localStorage states load', async () => {
    await loadViaInput(makeRom(), 'ls.gb');
    env.frames(6);
    const s0 = snapshot();
    const realStore = gb.stateStore;
    gb.stateStore = { get: async () => { throw new Error('no idb'); }, set: async () => { throw new Error('no idb'); } };
    try {
        assert.equal(await gb.saveState(), true);
        assert.ok(env.localStorage.getItem('gb_savestate_ls.gb'));
        env.frames(5);
        assert.equal(await gb.loadState(), true);
        assert.deepEqual(snapshot(), s0);
    } finally {
        gb.stateStore = realStore;
    }
    // IndexedDB is back but empty for this ROM: the legacy localStorage state is found
    assert.equal(await realStore.get('state:ls.gb'), null);
    env.frames(5);
    assert.equal(await gb.loadState(), true);
    assert.deepEqual(snapshot(), s0);

    // Storage full in both places
    const origSet = env.localStorage.setItem;
    env.localStorage.setItem = () => { throw new Error('quota'); };
    gb.stateStore = { get: async () => null, set: async () => { throw new Error('no idb'); } };
    try {
        assert.equal(await gb.saveState(), false);
        assert.equal(env.el('status-text').textContent, 'Save failed (storage full?)');
    } finally {
        env.localStorage.setItem = origSet;
        gb.stateStore = realStore;
    }
    // A state without the newer fields (older version) still loads
    const old = JSON.parse(env.localStorage.getItem('gb_savestate_ls.gb'));
    delete old.ppu.earlyOamIrq;
    delete old.io.reloadedAgo;
    env.localStorage.setItem('gb_savestate_ls.gb', JSON.stringify(old));
    assert.equal(await gb.loadState(), true);
    // An unreadable state is reported, not thrown
    env.localStorage.setItem('gb_savestate_ls.gb', '{not json');
    assert.equal(await gb.loadState(), false);
    assert.equal(env.el('status-text').textContent, 'State load failed');
});

test('battery RAM is flushed on pagehide / hidden and restored on the next load', async () => {
    const rom = makeRom({ battery: true });
    await loadViaInput(rom, 'batt.gb');
    assert.equal(gb.mmu.hasBattery, true);
    gb.mmu.writeByte(0x0000, 0x0A);   // enable cartridge RAM
    gb.mmu.writeByte(0xA000, 0x42);
    assert.equal(gb.mmu.ramDirty, true);
    assert.equal(env.localStorage.getItem('gb_sram_batt.gb'), null);
    env.winEvent('pagehide');
    assert.ok(env.localStorage.getItem('gb_sram_batt.gb'), 'flushed on pagehide');
    assert.equal(gb.mmu.ramDirty, false);

    gb.mmu.writeByte(0xA001, 0x99);
    env.document.visibilityState = 'hidden';
    env.docEvent('visibilitychange');
    env.document.visibilityState = 'visible';
    assert.equal(gb.mmu.ramDirty, false, 'flushed when the tab is hidden');

    await loadViaInput(makeRom(), 'plain.gb');     // switching games saves the old one first
    await loadViaInput(rom, 'batt.gb');
    gb.mmu.writeByte(0x0000, 0x0A);
    assert.equal(gb.mmu.readByte(0xA000), 0x42);
    assert.equal(gb.mmu.readByte(0xA001), 0x99);
});

test('audio: samples are produced and posted to the worklet without throwing', async () => {
    const { FakeAudioContext, FakeAudioWorkletNode } = env;
    assert.ok(FakeAudioContext.instances.length >= 1, 'AudioContext created by the first ROM load');
    assert.equal(FakeAudioContext.instances.length, 1, 'one context is reused across ROM loads');
    assert.match(FakeAudioContext.moduleUrls[0], /audio-worklet\.js$/);
    const node = FakeAudioWorkletNode.instances.at(-1);
    assert.ok(node, 'worklet node created once the module loaded');
    assert.equal(node.name, 'gb-audio');
    assert.equal(gb.apu.mode, 'worklet');

    await loadViaInput(makeRom(), 'audio.gb');
    node.messages.length = 0;
    env.frames(31);
    const batches = node.messages.filter((m) => m.type === 'samples');
    assert.ok(batches.length >= 1, 'sample batches posted');
    let sampleFrames = 0;
    for (const b of batches) {
        assert.ok(b.data instanceof Float32Array);
        assert.equal(b.data.length % 2, 0, 'interleaved stereo');
        for (const v of b.data) assert.ok(Number.isFinite(v) && Math.abs(v) <= 1, 'sample in range');
        sampleFrames += b.data.length / 2;
    }
    // 30 frames * (48000 / 59.7275) ~ 24100 stereo frames, minus the unposted tail of the batch
    assert.ok(sampleFrames > 22000 && sampleFrames < 26000, 'sample count ' + sampleFrames);

    // Worklet feedback drives the rate controller without throwing
    node.port.onmessage({ data: { type: 'fill', frames: 1000, underruns: 0 } });
    node.port.onmessage({ data: { type: 'fill', frames: 9000, underruns: 2 } });
    env.frames(3);
    assert.equal(gb.apu.underruns, 2);

    // A suspended context gets resumed by the first click anywhere on the page
    gb.apu.ctx.state = 'suspended';
    env.docEvent('click');
    assert.equal(gb.apu.ctx.state, 'running');

    // Pausing flushes the audio queue
    const flushes = node.messages.filter((m) => m.type === 'flush').length;
    env.el('btn-pause').dispatch('click');
    assert.equal(node.messages.filter((m) => m.type === 'flush').length, flushes + 1);
    env.el('btn-pause').dispatch('click');
});

test('audio fallback: a failing worklet falls back to ScriptProcessor and still produces samples', async () => {
    const { APU } = await import('../js/apu.js');
    const { FakeAudioContext } = env;
    const apu = new APU();
    const origCtor = env.window.AudioContext;
    env.window.AudioContext = class extends FakeAudioContext {
        constructor() {
            super();
            this.audioWorklet = { addModule: () => Promise.reject(new Error('no worklet')) };
        }
    };
    try {
        apu.init();
        await env.settle();
    } finally {
        env.window.AudioContext = origCtor;
    }
    assert.equal(apu.mode, 'ring');
    assert.equal(apu.ctx.scriptProcessors.length, 1);
    // Feed it by running the machine's APU a while, then pull audio like the browser would
    gb.apu.ctx.state; // (main APU untouched)
    apu.mmu = gb.mmu;
    for (let i = 0; i < 20000; i++) apu.step(4);
    const node = apu.ctx.scriptProcessors[0];
    const L = new Float32Array(4096), R = new Float32Array(4096);
    node.onaudioprocess({ outputBuffer: { getChannelData: (c) => (c === 0 ? L : R) } });
    for (const v of L) assert.ok(Number.isFinite(v));
});

// ---- Comfort features: rewind, bindings, slots, settings, recent ROMs, PWA ------------------

const { Settings, Bindings, SETTINGS_KEY } = await import('../js/settings.js');
const { Utils } = await import('../js/utils.js');
// A gamepad whose given standard-mapping buttons are pressed
const padWith = (...pressed) => ({
    connected: true, mapping: 'standard', axes: [0, 0],
    buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: pressed.includes(i) })),
});
const clockT = () => gb.cpu.save().clock.t;
const resetSettings = () => {
    gb.settings.values = { ...gb.settings.values, volume: 1, muted: false, integerScale: false, smoothing: false, rewind: true };
    gb.settings.bindings.reset();
    gb.settings.save();
    gb.applySettings();
};
const closeMenuIfOpen = () => { if (gb.menuOpen) env.el('menu-close').dispatch('click'); };

test('rewind: holding the key steps back through history, release continues forward', async () => {
    await loadViaInput(makeRom(), 'rewind.gb');
    env.frames(61);
    const len0 = gb.rewindBuf.length;
    assert.ok(len0 >= 13 && len0 <= 16, 'a snapshot every 4 frames: ' + len0);
    assert.ok(gb.rewindStats.captures >= len0);
    const t0 = clockT();
    const gain = () => gb.apu.masterGain.gain.value;
    assert.equal(gain(), 0.5, 'full volume');

    const down = env.keydown('Backspace');
    assert.equal(down.defaultPrevented, true);
    assert.equal(gb.rewinding, true);
    assert.equal(gain(), 0, 'muted while rewinding');
    assert.equal(env.el('rewind-indicator').style.display, 'block');
    assert.match(env.el('rewind-indicator').textContent, /REWIND/);
    assert.equal(env.el('status-text').textContent, 'Rewinding');
    env.keydown('Backspace', { repeat: true }); // auto-repeat is ignored
    env.frames(10);
    const t1 = clockT();
    assert.equal(gb.rewindBuf.length, len0 - 5, 'one snapshot per 2 display frames');
    assert.ok(t1 < t0 - 10 * 70224, `machine went back in time: ${t0} -> ${t1}`);
    assert.equal(gb.running, true);
    assert.equal(env.pendingFrames(), 1);

    env.keyup('Backspace');
    assert.equal(gb.rewinding, false);
    assert.equal(gain(), 0.5, 'sound is back');
    assert.equal(env.el('rewind-indicator').style.display, 'none');
    assert.equal(env.el('status-text').textContent, 'Running: rewind.gb');
    const lenAfter = gb.rewindBuf.length;
    env.frames(9);
    assert.ok(clockT() > t1 + 5 * 70224, 'time moves forward again');
    assert.ok(gb.rewindBuf.length > lenAfter, 'recording resumed');

    // Rewinding far enough stops at the oldest snapshot instead of failing
    env.keydown('Backspace');
    env.frames(80);
    assert.equal(gb.rewindBuf.length, 1);
    const floor = clockT();
    env.frames(6);
    assert.ok(Math.abs(clockT() - floor) < 3 * 70224, 'stays at the start of the history');
    assert.match(env.el('rewind-indicator').textContent, /START/);
    env.keyup('Backspace');
    env.frames(5);
    assert.ok(clockT() > floor);
});

test('rewind restores an earlier state exactly and continues deterministically', async () => {
    await loadViaInput(makeRom(), 'rewind-det.gb');
    env.frames(45);
    const snap = gb.rewindBuf.peek();
    assert.ok(snap && snap.cpu && snap.mmu && snap.ppu && snap.apu && snap.io);
    const expected = JSON.parse(JSON.stringify({ cpu: snap.cpu, mmu: snap.mmu, ppu: snap.ppu, io: snap.io }));
    delete expected.mmu.rtcLast; delete expected.mmu.rtcSub;
    env.frames(8);
    assert.notDeepEqual(snapshot().cpu, expected.cpu);
    gb.restoreState(snap);
    assert.deepEqual(snapshot(), expected, 'state equals the snapshot');
    const K = 2 * 70224 + 777;
    runCycles(K);
    const ref = snapshot();
    gb.restoreState(snap);
    assert.deepEqual(snapshot(), expected);
    runCycles(K);
    assert.deepEqual(snapshot(), ref, 'same cycles after the restore give the same machine');

    // Through the key: rewind, release, and two further runs from the same point agree
    env.keydown('Backspace'); env.frames(4); env.keyup('Backspace');
    const point = gb.captureState();
    env.frames(6);
    const runA = snapshot();
    gb.restoreState(point);
    env.frames(6);
    assert.deepEqual(snapshot(), runA);
});

test('rewind: bounded history, can be disabled, ignored while paused / without a ROM', async () => {
    await loadViaInput(makeRom(), 'rewind-cap.gb');
    gb.rewindBuf.maxSnapshots = 6;
    env.frames(60);
    assert.equal(gb.rewindBuf.length, 6, 'ring is bounded by snapshot count');
    assert.ok(gb.rewindBuf.bytes > 0 && gb.rewindBuf.bytes < 6 * 400 * 1024);
    // unchanged big memory images are shared between neighbouring snapshots
    const a = gb.rewindBuf.items.at(-1).snap.mmu, b = gb.rewindBuf.items.at(-2).snap.mmu;
    assert.equal(a.vram, b.vram);
    gb.rewindBuf.maxSnapshots = 600;

    // pause: rewind input does nothing
    env.el('btn-pause').dispatch('click');
    env.keydown('Backspace');
    assert.equal(gb.rewinding, false);
    env.keyup('Backspace');
    env.el('btn-pause').dispatch('click');

    // setting off: history cleared and not recorded; input ignored
    env.el('opt-rewind').checked = false;
    env.el('opt-rewind').dispatch('change');
    assert.equal(gb.rewindBuf.length, 0);
    env.frames(30);
    assert.equal(gb.rewindBuf.length, 0);
    env.keydown('Backspace');
    assert.equal(gb.rewinding, false);
    env.keyup('Backspace');
    env.el('opt-rewind').checked = true;
    env.el('opt-rewind').dispatch('change');
    env.frames(10);
    assert.ok(gb.rewindBuf.length > 0);

    // loading a state or resetting starts a new timeline
    assert.equal(await gb.saveState(), true);
    env.frames(10);
    assert.ok(gb.rewindBuf.length > 0);
    assert.equal(await gb.loadState(), true);
    assert.equal(gb.rewindBuf.length, 0);
    env.frames(10);
    env.el('btn-reset').dispatch('click');
    assert.equal(gb.rewindBuf.length, 0);
    resetSettings();
});

test('rewind: mobile button and gamepad button hold; cartridge RAM follows the rewound state', async () => {
    await loadViaInput(makeRom({ battery: true }), 'rewind-sram.gb');
    gb.mmu.writeByte(0x0000, 0x0A);
    gb.mmu.writeByte(0xA000, 0x42);
    env.frames(16);
    gb.mmu.writeByte(0xA000, 0x99);
    env.frames(8);
    assert.equal(gb.mmu.readByte(0xA000), 0x99);

    const btn = env.el('btn-rewind-mobile');
    btn.dispatch('pointerdown');
    assert.equal(gb.rewinding, true);
    assert.ok(env.el('screen-wrapper').classList.contains('rewinding'));
    env.frames(24);
    btn.dispatch('pointerup');
    assert.equal(gb.rewinding, false);
    assert.equal(gb.mmu.readByte(0xA000), 0x42, 'cartridge RAM was rewound too');
    assert.equal(Utils.base64ToBytes(env.localStorage.getItem('gb_sram_rewind-sram.gb'))[0], 0x42, 'battery save follows');

    // two holders: rewinding lasts until both let go
    btn.dispatch('pointerdown');
    env.el('btn-rewind').dispatch('pointerdown');
    btn.dispatch('pointerup');
    assert.equal(gb.rewinding, true);
    env.el('btn-rewind').dispatch('pointerleave');
    assert.equal(gb.rewinding, false);

    // gamepad (default: button 4 = LB)
    await loadViaInput(makeRom(), 'rewind-pad.gb');
    env.frames(20);
    env.gamepads[0] = padWith(4);
    env.frames(2);
    assert.equal(gb.rewinding, true, 'pad button starts rewinding');
    env.gamepads[0] = null;
    env.frames(2);
    assert.equal(gb.rewinding, false);
    env.frames(2);
});

test('keys: rebinding changes which key reaches the joypad, persists, and the legend follows', async () => {
    resetSettings();
    await loadViaInput(makeRom(), 'bind.gb');
    env.frames(4);
    assert.equal(env.el('legend-ba').textContent, 'Z / X');
    assert.equal(env.el('legend-dpad').textContent, 'ARROWS');

    env.el('btn-settings').dispatch('click');
    assert.equal(gb.menuOpen, true);
    assert.equal(env.el('menu-dialog').open, true);
    assert.equal(gb.running, false, 'the game pauses while the menu is open');
    assert.equal(gb.io.input.blocked, true);
    assert.equal(env.el('bind-key-a').textContent, 'X / A');

    // keys do not reach the game while the dialog is open
    env.keydown('x');
    assert.equal(gb.io.buttons.a, false);
    env.keyup('x');

    env.el('bind-key-a').dispatch('click');
    assert.equal(env.el('bind-key-a').textContent, 'PRESS A KEY...');
    const ev = env.keydown('k');
    assert.equal(ev.defaultPrevented, true);
    assert.deepEqual(gb.settings.bindings.keys.a, ['k']);
    assert.equal(env.el('bind-key-a').textContent, 'K');
    assert.equal(env.el('legend-ba').textContent, 'Z / K');

    // Escape cancels a capture and leaves the dialog open
    env.el('bind-key-b').dispatch('click');
    const dlg = env.el('menu-dialog');
    const cancel = dlg.dispatch('cancel');
    assert.equal(cancel.defaultPrevented, true, 'Escape does not close the dialog while rebinding');
    env.keydown('Escape');
    assert.equal(gb.capture, null);
    assert.deepEqual(gb.settings.bindings.keys.b, ['z', 'y', 's']);
    assert.equal(dlg.open, true);

    // a key can belong to one action only
    env.el('bind-key-select').dispatch('click');
    env.keydown('k');
    assert.deepEqual(gb.settings.bindings.keys.select, ['k']);
    assert.deepEqual(gb.settings.bindings.keys.a, [], 'taken away from A');
    assert.equal(env.el('bind-key-a').textContent, '-');
    env.el('bind-key-a').dispatch('click');
    env.keydown('a'); // 'a' was A's old second key: moves back
    assert.deepEqual(gb.settings.bindings.keys.a, ['a']);
    env.el('bind-key-turbo').dispatch('click');
    env.keydown('t');
    env.el('bind-key-up').dispatch('click');
    env.keydown('w');
    assert.equal(env.el('legend-dpad').textContent, 'W LEFT DOWN RIGHT');
    assert.equal(env.el('legend-turbo').textContent, 'T');

    env.el('menu-close').dispatch('click');
    assert.equal(gb.menuOpen, false);
    assert.equal(gb.io.input.blocked, false);
    assert.equal(gb.running, true, 'the game resumes when the menu closes');
    assert.equal(env.el('menu-dialog').open, false);

    env.frames(3);
    assert.equal(env.keydown('x').defaultPrevented, false, 'old key no longer mapped');
    env.keyup('x');
    env.keydown('a');
    env.keydown('w');
    env.keydown('ArrowUp');
    env.frames(3);
    assert.equal(wramByte(0xC002), 0xDF & ~0x01, 'A on the new key');
    assert.equal(wramByte(0xC000), 0xEF & ~0x04, 'up on W only; ArrowUp does nothing');
    env.keyup('a'); env.keyup('w'); env.keyup('ArrowUp');
    env.frames(3);
    assert.equal(wramByte(0xC000), 0xEF);

    // turbo on the new key (Numpad0 is free now)
    assert.equal(gb.turboMode, false);
    env.keydown('t');
    assert.equal(gb.turboMode, true);
    env.keyup('t');
    assert.equal(env.keydown('0', { code: 'Numpad0' }).defaultPrevented, false);
    assert.equal(gb.turboMode, true);
    env.keydown('t');
    assert.equal(gb.turboMode, false);

    // Typing in a text field never reaches the game or the shortcuts
    const typing = env.keydown('w', { target: { tagName: 'INPUT', type: 'text' } });
    assert.equal(typing.defaultPrevented, false);
    assert.equal(gb.io.buttons.up, false);
    env.keydown('t', { target: { tagName: 'TEXTAREA' } });
    assert.equal(gb.turboMode, false);
    // ... while a checkbox / the file input do not count as typing
    assert.equal(env.keydown('w', { target: { tagName: 'INPUT', type: 'checkbox' } }).defaultPrevented, true);
    env.keyup('w');
    // modifier combos (Ctrl+A etc.) belong to the browser
    assert.equal(env.keydown('a', { ctrlKey: true }).defaultPrevented, false);

    // persisted
    const saved = JSON.parse(env.localStorage.getItem(SETTINGS_KEY));
    assert.deepEqual(saved.bindings.keys.a, ['a']);
    assert.deepEqual(saved.bindings.keys.turbo, ['t']);
    const fresh = new Settings(env.localStorage);
    assert.deepEqual(fresh.bindings.toJSON(), gb.settings.bindings.toJSON());

    // reset to defaults
    env.el('btn-settings').dispatch('click');
    env.el('btn-bindings-reset').dispatch('click');
    assert.deepEqual(gb.settings.bindings.keys.a, ['x', 'a']);
    assert.equal(env.el('legend-ba').textContent, 'Z / X');
    assert.equal(env.el('legend-dpad').textContent, 'ARROWS');
    assert.deepEqual(JSON.parse(env.localStorage.getItem(SETTINGS_KEY)).bindings.keys.turbo, ['Numpad0']);
    closeMenuIfOpen();
    env.frames(2);
    env.keydown('x');
    assert.equal(gb.io.buttons.a, true);
    env.keyup('x');
});

test('gamepad: buttons can be rebound, including turbo / rewind, and persist', async () => {
    resetSettings();
    await loadViaInput(makeRom(), 'padbind.gb');
    env.frames(4);
    env.el('btn-menu-mobile').dispatch('click');
    assert.equal(gb.menuOpen, true);
    assert.equal(env.el('bind-pad-a').textContent, 'A/CROSS / Y/TRIANGLE');
    env.gamepads[0] = padWith(7);          // already held when the capture starts: ignored
    env.el('bind-pad-a').dispatch('click');
    assert.equal(env.el('bind-pad-a').textContent, 'PRESS A BUTTON...');
    env.frames(2);
    assert.ok(gb.capture, 'a held button is not captured');
    env.gamepads[0] = padWith();
    env.frames(2);
    env.gamepads[0] = padWith(6);
    env.frames(2);
    assert.equal(gb.capture, null);
    assert.deepEqual(gb.settings.bindings.pad.a, [6]);
    assert.equal(env.el('bind-pad-a').textContent, 'LT');
    // turbo onto pad button 7
    env.gamepads[0] = padWith();
    env.el('bind-pad-turbo').dispatch('click');
    env.gamepads[0] = padWith();
    env.frames(1);
    env.gamepads[0] = padWith(7);
    env.frames(2);
    assert.deepEqual(gb.settings.bindings.pad.turbo, [7]);
    env.gamepads[0] = null;
    assert.deepEqual(JSON.parse(env.localStorage.getItem(SETTINGS_KEY)).bindings.pad.a, [6]);
    closeMenuIfOpen();
    env.frames(2);

    env.gamepads[0] = padWith(6);
    env.frames(3);
    assert.equal(gb.io.buttons.a, true, 'new A button');
    env.gamepads[0] = padWith(0);
    env.frames(3);
    assert.equal(gb.io.buttons.a, false, 'old A button no longer works');
    env.gamepads[0] = padWith(7);
    env.frames(3);
    assert.equal(gb.turboMode, true, 'pad turbo button toggles turbo');
    env.gamepads[0] = padWith();
    env.frames(2);
    env.gamepads[0] = padWith(7);
    env.frames(3);
    assert.equal(gb.turboMode, false);
    env.gamepads[0] = null;
    env.frames(2);
    resetSettings();
});

test('save slots: independent, with preview and time; slot 1 is the legacy slot; shortcuts', async () => {
    resetSettings();
    await loadViaInput(makeRom(), 'slots.gb');
    env.frames(6);
    assert.equal(gb.slot, 1);
    const s1 = snapshot();
    assert.equal(await gb.saveState(1), true);
    env.frames(9);
    const s2 = snapshot();
    assert.equal(await gb.saveState(2), true);
    env.frames(7);
    assert.equal(await gb.saveState(3), true);

    // the old key is slot 1; the others have their own keys
    const rec1 = await gb.stateStore.get('state:slots.gb');
    assert.ok(rec1 && rec1.cpu && rec1.savedAt > 0);
    assert.equal(typeof rec1.thumb, 'string');
    assert.equal(Utils.base64ToBytes(rec1.thumb).length, 80 * 72 * 3);
    assert.ok(await gb.stateStore.get('state:slots.gb#slot2'));
    assert.equal(await gb.stateStore.get('state:slots.gb#slot4'), null);

    assert.equal(await gb.loadState(1), true);
    assert.deepEqual(snapshot(), s1);
    assert.equal(await gb.loadState(2), true);
    assert.deepEqual(snapshot(), s2);
    assert.equal(await gb.loadState(1), true);
    assert.deepEqual(snapshot(), s1, 'slots do not overwrite each other');
    assert.equal(await gb.loadState(4), false, 'empty slot');

    // overwriting one slot leaves the others alone
    env.frames(3);
    assert.equal(await gb.saveState(2), true);
    assert.equal(await gb.loadState(1), true);
    assert.deepEqual(snapshot(), s1);

    // a state written by the single-slot version (no thumbnail) loads as slot 1
    await loadViaInput(makeRom(), 'legacy-slot.gb');
    env.frames(5);
    const before = snapshot();
    const old = { cpu: gb.cpu.save(), mmu: gb.mmu.save(), ppu: gb.ppu.save(), apu: gb.apu.save(), io: gb.io.save(), savedAt: 1700000000000 };
    await gb.stateStore.set('state:legacy-slot.gb', old);
    env.frames(5);
    assert.equal(await gb.loadState(), true);
    assert.deepEqual(snapshot(), before);

    // the dialog lists the slots with thumbnail and time
    await loadViaInput(makeRom(), 'slots.gb');
    env.frames(2);
    env.el('btn-states').dispatch('click');
    await env.settle();
    assert.equal(env.el('sec-states').scrolledTo !== undefined, true);
    assert.notEqual(env.el('slot-1-time').textContent, 'EMPTY');
    assert.equal(env.el('slot-4-time').textContent, 'EMPTY');
    assert.equal(env.el('slot-1-load').disabled, false);
    assert.equal(env.el('slot-4-load').disabled, true);
    assert.ok(env.el('slot-1-thumb').getContext('2d').putImageDataCalls >= 1, 'preview drawn');
    assert.equal(env.el('slot-1-thumb').getContext('2d').lastImage.data[3], 255);
    env.el('slot-3-save').dispatch('click');
    await env.settle();
    assert.equal(env.el('slot-3-save').textContent, 'SAVED!');
    assert.equal(gb.slot, 3);
    assert.ok(env.el('slot-3-row').classList.contains('current'));
    env.el('slot-4-load').dispatch('click');
    await env.settle();
    env.el('slot-2-load').dispatch('click');
    await env.settle();
    assert.equal(env.el('slot-2-load').textContent, 'LOADED!');
    assert.equal(gb.slot, 2);
    closeMenuIfOpen();
    env.frames(2);

    // keyboard shortcuts: F8 next slot, F5 quick save, F7 quick load
    gb.setSlot(1);
    env.keydown('F8');
    assert.equal(gb.slot, 2);
    assert.equal(env.el('btn-slot').textContent, 'SLOT 2');
    env.keydown('F8'); env.keydown('F8'); env.keydown('F8');
    assert.equal(gb.slot, 1, 'wraps around');
    env.el('btn-slot').dispatch('click');
    assert.equal(gb.slot, 2);
    gb.setSlot(4);
    env.frames(4);
    const q = snapshot();
    assert.equal(env.keydown('F5').defaultPrevented, true, 'F5 does not reload the page');
    await env.settle();
    assert.equal(env.el('status-text').textContent, 'Saved to slot 4');
    env.frames(6);
    env.keydown('F7');
    await env.settle();
    assert.equal(env.el('status-text').textContent, 'Loaded slot 4');
    assert.deepEqual(snapshot(), q);
    gb.setSlot(1);
});

test('settings: volume, mute, integer scaling, smoothing and fullscreen persist', async () => {
    resetSettings();
    await loadViaInput(makeRom(), 'settings.gb');
    env.frames(2);
    const gain = () => gb.apu.masterGain.gain.value;
    assert.equal(gain(), 0.5);
    env.el('btn-settings').dispatch('click');
    env.el('volume-slider').value = '40';
    env.el('volume-slider').dispatch('input');
    assert.ok(Math.abs(gain() - 0.2) < 1e-9);
    assert.equal(JSON.parse(env.localStorage.getItem(SETTINGS_KEY)).volume, 0.4);
    env.el('btn-mute').dispatch('click');
    assert.equal(gain(), 0);
    assert.equal(env.el('btn-mute').textContent, 'UNMUTE');
    assert.equal(env.el('btn-mute').getAttribute('aria-pressed'), 'true');
    env.el('btn-mute').dispatch('click');
    assert.ok(Math.abs(gain() - 0.2) < 1e-9);
    // dragging the slider while muted unmutes
    env.el('btn-mute').dispatch('click');
    env.el('volume-slider').value = '70';
    env.el('volume-slider').dispatch('input');
    assert.equal(gb.settings.get('muted'), false);
    closeMenuIfOpen();
    // the mute shortcut
    env.keydown('m');
    assert.equal(gain(), 0);
    env.keydown('m');
    assert.ok(Math.abs(gain() - 0.35) < 1e-9);
    // a new ROM keeps the volume (init creates no new context, but the setting is re-applied)
    await loadViaInput(makeRom(), 'settings2.gb');
    assert.ok(Math.abs(gain() - 0.35) < 1e-9);

    // integer scaling: whole multiples of 160x144 that fit the column
    const col = env.el('screen-column'), wrap = env.el('screen-wrapper'), canvas = env.el('screen');
    col.clientWidth = 900; col.clientHeight = 650;
    assert.equal(canvas.style.imageRendering, 'pixelated');
    env.el('btn-settings').dispatch('click');
    env.el('opt-integer').checked = true;
    env.el('opt-integer').dispatch('change');
    assert.equal(wrap.style.width, '640px');   // min(900/160, 650/144) = 4.5 -> 4
    assert.equal(wrap.style.height, '576px');
    col.clientWidth = 1600; col.clientHeight = 900;
    env.winEvent('resize');
    assert.equal(wrap.style.width, '960px');   // 6x (min(10, 6.25))
    env.el('opt-smooth').checked = true;
    env.el('opt-smooth').dispatch('change');
    assert.equal(canvas.style.imageRendering, 'auto');
    let saved = JSON.parse(env.localStorage.getItem(SETTINGS_KEY));
    assert.equal(saved.integerScale, true);
    assert.equal(saved.smoothing, true);
    // settings survive a "reload": a fresh Settings object reads them back
    const fresh = new Settings(env.localStorage);
    assert.equal(fresh.get('integerScale'), true);
    assert.equal(fresh.get('smoothing'), true);
    assert.equal(fresh.get('volume'), 0.7);
    assert.equal(fresh.get('muted'), false);
    env.el('opt-integer').checked = false;
    env.el('opt-integer').dispatch('change');
    assert.equal(wrap.style.width, '');
    closeMenuIfOpen();

    // fullscreen toggles on the screen column; unsupported browsers get a message
    let requested = 0, exited = 0;
    col.requestFullscreen = () => { requested++; return Promise.resolve(); };
    env.document.exitFullscreen = () => { exited++; };
    env.el('btn-fullscreen').dispatch('click');
    assert.equal(requested, 1);
    env.document.fullscreenElement = col;
    env.keydown('f');
    assert.equal(exited, 1);
    delete env.document.fullscreenElement;
    delete env.document.exitFullscreen;
    delete col.requestFullscreen;
    env.keydown('f');
    assert.match(env.el('status-text').textContent, /not supported/);
    delete col.clientWidth; delete col.clientHeight;
    resetSettings();
});

test('settings: damaged or hostile stored values fall back to the defaults', () => {
    const mk = (raw) => new Settings({ getItem: () => raw, setItem() {} });
    for (const raw of [null, '', '{not json', '[]', '"x"', '{"volume":7,"muted":"yes","bindings":{"keys":{"a":"x","b":[1,2],"up":["", "q", "q"]},"pad":{"a":[-1,"3",2.5,5]}}}']) {
        const s = mk(raw);
        assert.ok(s.get('volume') >= 0 && s.get('volume') <= 1);
        assert.equal(typeof s.get('muted'), 'boolean');
        for (const a of ['up', 'down', 'left', 'right', 'a', 'b', 'start', 'select']) assert.ok(Array.isArray(s.bindings.keys[a]));
    }
    const s = mk('{"volume":7,"bindings":{"keys":{"a":"x","b":[1,2],"up":["", "q", "q"]},"pad":{"a":[-1,"3",2.5,5]}}}');
    assert.equal(s.get('volume'), 1);
    assert.deepEqual(s.bindings.keys.a, ['x', 'a'], 'malformed list -> default');
    assert.deepEqual(s.bindings.keys.b, [], 'non-string entries dropped');
    assert.deepEqual(s.bindings.keys.up, ['q']);
    assert.deepEqual(s.bindings.pad.a, [5]);
    // duplicates across actions: the first action keeps the key
    const b = new Bindings({ keys: { a: ['k'], b: ['k', 'j'] } });
    assert.deepEqual(b.keys.a, ['k']);
    assert.deepEqual(b.keys.b, ['j']);
});

test('recent ROMs: only user-loaded files are kept; reopen without the file picker; delete', async () => {
    resetSettings();
    for (const e of await gb.recents.list()) await gb.recents.remove(e.name); // earlier tests loaded files too
    // a ROM fetched from the game list is not stored
    const realFetch = globalThis.fetch;
    globalThis.fetch = async () => ({ ok: true, arrayBuffer: async () => makeRom().buffer.slice(0) });
    try {
        await gb.loadROMFromUrl('roms/listed.gb');
    } finally {
        if (realFetch) globalThis.fetch = realFetch; else delete globalThis.fetch;
    }
    assert.equal(gb.romName, 'listed.gb');
    assert.ok(!(await gb.recents.list()).some((e) => e.name === 'listed.gb'));

    const rom = makeRom({ battery: true });
    await loadViaInput(rom, 'mine.gb');
    await loadViaInput(makeRom({ cgb: true }), 'second.gbc');
    await loadViaInput(makeRom(), 'broken-size.gb'); // fine; just a third entry
    const list = await gb.recents.list();
    assert.deepEqual(list.map((e) => e.name).slice(0, 3), ['broken-size.gb', 'second.gbc', 'mine.gb']);
    assert.equal(list.find((e) => e.name === 'mine.gb').size, 0x8000);

    env.el('btn-recent').dispatch('click');
    await env.settle();
    assert.equal(env.el('recent-1-row').style.display, 'flex');
    assert.match(env.el('recent-3-open').textContent, /^mine\.gb \(32 KB\)$/);
    assert.equal(env.el('recent-4-row').style.display, 'none');
    assert.equal(env.el('recent-empty').style.display, 'none');

    env.el('recent-3-open').dispatch('click');
    await env.settle();
    assert.equal(gb.romName, 'mine.gb');
    assert.equal(gb.mmu.hasBattery, true, 'the stored bytes are the ROM');
    assert.equal(gb.menuOpen, false, 'the menu closes');
    assert.equal(gb.running, true);
    assert.equal((await gb.recents.list())[0].name, 'mine.gb', 'moved to the front');

    env.el('btn-recent').dispatch('click');
    await env.settle();
    env.el('recent-3-del').dispatch('click'); // order is now: mine, broken-size, second
    await env.settle();
    const after = (await gb.recents.list()).map((e) => e.name);
    assert.equal(after.length, 2);
    assert.ok(!after.includes('second.gbc'), 'the deleted entry is gone');
    assert.equal(await gb.stateStore.get('rom:second.gbc'), null, 'the ROM bytes are deleted too');
    for (const name of [...after]) await gb.recents.remove(name);
    await gb.renderRecents();
    assert.equal(env.el('recent-empty').style.display, 'block');
    assert.equal(env.el('recent-1-row').style.display, 'none');
    closeMenuIfOpen();
    await loadViaInput(makeRom(), 'after-recent.gb');
});

test('service worker is registered over http(s) only', () => {
    const calls = [];
    const nav = globalThis.navigator;
    nav.serviceWorker = { register: (url) => { calls.push(url); return Promise.resolve({}); } };
    try {
        env.location.protocol = 'file:';
        assert.equal(gb.registerServiceWorker(), null);
        assert.equal(calls.length, 0);
        env.location.protocol = 'http:';
        assert.ok(gb.registerServiceWorker());
        assert.deepEqual(calls, ['sw.js']);
        // a failing registration is swallowed
        nav.serviceWorker = { register: () => Promise.reject(new Error('nope')) };
        return gb.registerServiceWorker();
    } finally {
        delete nav.serviceWorker;
        env.location.protocol = 'http:';
    }
});
test('MBC7 cart: tilt keys and device orientation reach mmu.setTilt; other carts ignore them', async () => {
    const rom = makeRom();
    rom[0x147] = 0x22; // MBC7+SENSOR+RUMBLE+RAM+BATTERY
    await loadViaInput(rom, 'tilt.gb');
    const calls = [];
    const real = gb.mmu.setTilt;
    gb.mmu.setTilt = (x, y) => { calls.push([x, y]); };
    try {
        env.keydown('l', { code: 'KeyL' });
        assert.deepEqual(calls.pop(), [0.6, 0]);
        env.keydown('i', { code: 'KeyI' });
        assert.deepEqual(calls.pop(), [0.6, -0.6]);
        env.keyup('l', { code: 'KeyL' });
        env.keyup('i', { code: 'KeyI' });
        assert.deepEqual(calls.pop(), [0, 0]);
        env.winEvent('deviceorientation', { gamma: 45, beta: 30 });
        assert.deepEqual(calls.pop(), [1, 0]);

        calls.length = 0;
        await loadViaInput(makeRom(), 'plain.gb');
        gb.mmu.setTilt = (x, y) => { calls.push([x, y]); };
        env.keydown('l', { code: 'KeyL' });
        env.winEvent('deviceorientation', { gamma: 45, beta: 30 });
        assert.equal(calls.length, 0);
        assert.equal(gb.mmu.cameraSource, null);
    } finally {
        gb.mmu.setTilt = real;
    }
});

// ---- DEBUGGER / TILT PROMPT (additive) ----
test('iOS: MBC7 cart shows ENABLE TILT, a tap requests the motion permission', async () => {
    const calls = [];
    globalThis.DeviceOrientationEvent = { requestPermission: () => { calls.push('ask'); return Promise.resolve('granted'); } };
    try {
        const rom = makeRom();
        rom[0x147] = 0x22;
        await loadViaInput(rom, 'tilt-ios.gb');
        assert.equal(env.el('btn-tilt').style.display, 'block');
        assert.equal(calls.length, 0, 'not asked before the tap');
        env.el('btn-tilt').dispatch('click');
        assert.equal(calls.length, 1, 'requested synchronously in the click handler');
        await env.settle();
        assert.equal(env.el('btn-tilt').style.display, 'none');
        await loadViaInput(makeRom(), 'plain-ios.gb');
        assert.equal(env.el('btn-tilt').style.display, 'none', 'other carts never show it');
    } finally {
        delete globalThis.DeviceOrientationEvent;
    }
    await loadViaInput(Object.assign(makeRom(), { [0x147]: 0x22 }), 'tilt-desktop.gb');
    assert.equal(env.el('btn-tilt').style.display, 'none', 'no permission API (desktop / Android): no button');
});

test('debugger: open panel routes the frame loop through breakpoints; closed it is the plain loop', async () => {
    await loadViaInput(makeRom(), 'dbg-bp.gb');
    env.frames(2);
    assert.equal(gb.dbg.active, false);
    gb.dbg.addBreakpoint(0x0174);                 // ld hl,C001 in the test program's loop
    env.frames(3);
    assert.equal(gb.running, true, 'a closed debugger ignores breakpoints');
    env.el('btn-debug').dispatch('click');       // open: pauses
    assert.equal(gb.dbg.active, true);
    assert.equal(gb.running, false);
    gb.dbgToggleRun();                            // continue
    assert.equal(gb.running, true);
    env.frames(3);
    assert.equal(gb.running, false, 'stopped on the breakpoint');
    assert.equal(gb.cpu.pc, 0x0174);
    assert.match(env.el('status-text').textContent, /Breakpoint 00:0174/);
    const hits = gb.dbg.breakpoints[0].hits;
    gb.dbgControl('into');
    assert.equal(gb.cpu.pc, 0x0177);
    gb.dbgKey({ key: 'F11', target: {}, preventDefault() {} });
    assert.equal(gb.cpu.pc, 0x0178, 'F11 steps into');
    gb.dbgKey({ key: 'F9', target: {}, preventDefault() {} });   // continue: hits the breakpoint again
    env.frames(3);
    assert.equal(gb.cpu.pc, 0x0174);
    assert.equal(gb.dbg.breakpoints[0].hits, hits + 1);
    gb.dbg.clearAll();
    env.el('btn-debug').dispatch('click');       // close
    assert.equal(gb.dbg.active, false);
    env.el('btn-pause').dispatch('click');
    assert.equal(gb.running, true);
    env.frames(3);
});

// ---- cheats, screenshot, .sav export / import ----------------------------------------------

const { decodePng } = await import('./png.mjs');
const lastDownload = () => env.downloads[env.downloads.length - 1];
const addCheatViaUI = (code, label = '') => {
    env.el('cheat-code').value = code;
    env.el('cheat-label').value = label;
    env.el('cheat-add').dispatch('click');
};

test('cheats: add / toggle / delete in the panel, errors, and stored per ROM', async () => {
    await loadViaInput(makeRom(), 'cheat-a.gb');
    assert.equal(env.el('cheat-empty').style.display, 'block');
    env.el('btn-cheats').dispatch('click');
    assert.equal(gb.menuOpen, true);
    assert.equal(env.el('sec-cheats').scrolledTo !== undefined, true, 'the button opens the CHEATS section');

    addCheatViaUI('nonsense');
    assert.match(env.el('cheat-error').textContent, /Invalid code/);
    assert.equal(gb.cheats.list.length, 0);
    addCheatViaUI('');
    assert.match(env.el('cheat-error').textContent, /Enter a code/);

    addCheatViaUI('ab2-00f', 'my patch');
    assert.equal(env.el('cheat-error').textContent, '', 'error cleared');
    assert.equal(env.el('cheat-code').value, '', 'inputs cleared');
    addCheatViaUI('019900C1');
    addCheatViaUI('AB2-00F');
    assert.match(env.el('cheat-error').textContent, /already/);
    assert.equal(gb.cheats.list.length, 2);
    assert.equal(env.el('cheat-1-row').style.display, 'flex');
    assert.equal(env.el('cheat-2-row').style.display, 'flex');
    assert.equal(env.el('cheat-3-row').style.display, 'none');
    assert.equal(env.el('cheat-empty').style.display, 'none');
    assert.equal(env.el('cheat-1-text').textContent, 'AB2-00F my patch');
    assert.equal(env.el('cheat-2-text').textContent, '019900C1');
    assert.equal(env.el('cheat-1-on').checked, true);
    assert.deepEqual(JSON.parse(env.localStorage.getItem('gb_cheats_cheat-a.gb')),
        [{ code: 'AB2-00F', label: 'my patch', enabled: true }, { code: '019900C1', label: '', enabled: true }]);

    // Enter in the code field adds too
    env.el('cheat-code').value = 'AB3-00F';
    env.el('cheat-code').dispatch('keydown', { key: 'Enter' });
    assert.equal(gb.cheats.list.length, 3);
    env.el('cheat-3-del').dispatch('click');
    assert.equal(gb.cheats.list.length, 2);

    env.el('cheat-2-on').checked = false;
    env.el('cheat-2-on').dispatch('change');
    assert.equal(gb.cheats.list[1].enabled, false);
    assert.equal(JSON.parse(env.localStorage.getItem('gb_cheats_cheat-a.gb'))[1].enabled, false, 'toggle is stored');

    // another game has its own list; coming back restores this one (also the disabled state)
    closeMenuIfOpen();
    await loadViaInput(makeRom(), 'cheat-b.gb');
    assert.equal(gb.cheats.list.length, 0);
    assert.equal(gb.mmu.cheats, null);
    assert.equal(env.el('cheat-1-row').style.display, 'none');
    assert.equal(env.localStorage.getItem('gb_cheats_cheat-b.gb'), null);
    await loadViaInput(makeRom(), 'cheat-a.gb');
    assert.deepEqual(gb.cheats.toJSON(),
        [{ code: 'AB2-00F', label: 'my patch', enabled: true }, { code: '019900C1', label: '', enabled: false }]);
    assert.equal(env.el('cheat-1-row').style.display, 'flex');
    assert.equal(env.el('cheat-2-on').checked, false);

    // damaged stored data is ignored
    env.localStorage.setItem('gb_cheats_cheat-c.gb', '{not json');
    await loadViaInput(makeRom(), 'cheat-c.gb');
    assert.equal(gb.cheats.list.length, 0);

    // deleting the last cheat removes the stored entry
    await loadViaInput(makeRom(), 'cheat-a.gb');
    env.el('cheat-1-del').dispatch('click');
    env.el('cheat-1-del').dispatch('click');
    assert.equal(gb.cheats.list.length, 0);
    assert.equal(env.localStorage.getItem('gb_cheats_cheat-a.gb'), null);
    assert.equal(env.el('cheat-empty').style.display, 'block');
});

test('cheats: Game Genie patch is visible through the MMU read, not in the ROM image or savestates', async () => {
    const rom = makeRom();
    await loadViaInput(rom, 'gg.gb');
    assert.equal(gb.mmu.cheats, null, 'no patches: the MMU hook is off');
    assert.equal(gb.mmu.readByte(0x0200), 0x00);
    addCheatViaUI('AB2-00F');               // 0x0200 -> 0xAB
    assert.equal(gb.mmu.cheats, gb.cheats);
    assert.equal(gb.mmu.readByte(0x0200), 0xAB);
    assert.equal(gb.mmu.rom[0x0200], 0x00, 'the ROM image is untouched');
    assert.equal(gb.mmu.readByte(0x0201), 0x00, 'neighbours are untouched');
    env.el('cheat-1-on').checked = false;
    env.el('cheat-1-on').dispatch('change');
    assert.equal(gb.mmu.readByte(0x0200), 0x00, 'disabled');
    assert.equal(gb.mmu.cheats, null, 'back to the plain read path');
    env.el('cheat-1-on').checked = true;
    env.el('cheat-1-on').dispatch('change');
    assert.equal(gb.mmu.readByte(0x0200), 0xAB);
    assert.ok(!JSON.stringify(gb.captureState()).includes('"cheat'), 'savestates do not carry cheats');
    // loading the same ROM again (header parsing, battery restore) with the cheat stored still works
    await loadViaInput(rom, 'gg.gb');
    assert.equal(gb.mmu.readByte(0x0200), 0xAB);
    assert.equal(gb.mmu.rom[0x0200], 0x00);
    env.el('cheat-1-del').dispatch('click');
    assert.equal(gb.mmu.readByte(0x0200), 0x00);
});

test('cheats: GameShark RAM writes are applied once per emulated frame', async () => {
    await loadViaInput(makeRom(), 'gs.gb');
    env.frames(3);
    assert.equal(wramByte(0xC100), 0x00);
    assert.equal(gb.cheatRam, false);
    addCheatViaUI('019900C1');               // C100 = 0x99
    assert.equal(gb.cheatRam, true);
    assert.equal(wramByte(0xC100), 0x00, 'nothing is written until a frame completes');
    env.frames(2);
    assert.equal(wramByte(0xC100), 0x99);
    gb.mmu.writeByte(0xC100, 0x11);           // the game changes it: the next frame puts it back
    env.frames(2);
    assert.equal(wramByte(0xC100), 0x99);
    env.el('cheat-1-on').checked = false;
    env.el('cheat-1-on').dispatch('change');
    assert.equal(gb.cheatRam, false);
    gb.mmu.writeByte(0xC100, 0x11);
    env.frames(3);
    assert.equal(wramByte(0xC100), 0x11, 'disabled codes are not written');
    env.el('cheat-1-del').dispatch('click');
});

test('screenshot: button and F2 download the canvas as PNG named after the ROM title', async () => {
    resetSettings();
    env.downloads.length = 0;
    await loadViaInput(makeRom(), 'shot-file-name.gb');
    env.frames(3);
    env.downloads.length = 0;
    env.el('btn-screenshot').dispatch('click');
    await env.settle();
    assert.equal(env.downloads.length, 1);
    assert.equal(lastDownload().download, 'SYNTH.png', 'the title from the cartridge header');
    const png = decodePng(await env.downloadBytes(lastDownload()));
    assert.equal(png.width, 160);
    assert.equal(png.height, 144);
    assert.deepEqual([...png.data.subarray(0, 4)], [...gb.ppu.frameBuffer.data.subarray(0, 4)], 'the pixels of the emulated frame');
    assert.match(env.el('status-text').textContent, /Screenshot: SYNTH\.png/);

    // default key F2, and the mobile button
    assert.equal(gb.settings.bindings.keys.screenshot[0], 'F2');
    assert.equal(env.keydown('F2').defaultPrevented, true);
    await env.settle();
    assert.equal(env.downloads.length, 2);
    env.keyup('F2');
    env.el('btn-screenshot-mobile').dispatch('click');
    await env.settle();
    assert.equal(env.downloads.length, 3);

    // rebinding through the controls table
    env.el('btn-settings').dispatch('click');
    env.el('bind-key-screenshot').dispatch('click');
    env.keydown('F3');
    assert.deepEqual(gb.settings.bindings.keys.screenshot, ['F3']);
    assert.equal(env.el('bind-key-screenshot').textContent, 'F3');
    closeMenuIfOpen();
    env.keydown('F2'); env.keyup('F2');
    env.keydown('F3'); env.keyup('F3');
    await env.settle();
    assert.equal(env.downloads.length, 4, 'only the new key takes the screenshot');

    // SGB border size: the canvas dimensions are what is saved
    const canvas = env.el('screen');
    canvas.width = 256; canvas.height = 224;
    env.el('btn-screenshot').dispatch('click');
    await env.settle();
    const big = decodePng(await env.downloadBytes(lastDownload()));
    assert.deepEqual([big.width, big.height], [256, 224]);
    canvas.width = 160; canvas.height = 144;
    resetSettings();
});

test('battery .sav: export is the raw cartridge RAM, import checks the size, stores and resets', async () => {
    await loadViaInput(makeRom(), 'nobatt.gb');
    env.downloads.length = 0;
    env.el('btn-sav-export').dispatch('click');
    assert.equal(env.downloads.length, 0);
    assert.match(env.el('sav-message').textContent, /no battery/);

    await loadViaInput(makeRom({ battery: true }), 'game.gbc.gb');
    gb.mmu.writeByte(0x0000, 0x0A);
    for (let i = 0; i < 16; i++) gb.mmu.writeByte(0xA000 + i, 0xC0 + i);
    gb.mmu.writeByte(0xBFFF, 0x5A);
    env.el('btn-sav-export').dispatch('click');
    assert.equal(env.downloads.length, 1);
    assert.equal(lastDownload().download, 'game.gbc.sav');
    const sav = await env.downloadBytes(lastDownload());
    assert.equal(sav.length, 8192, 'raw RAM, no header or trailer');
    assert.deepEqual([...sav.subarray(0, 16)], Array.from({ length: 16 }, (_, i) => 0xC0 + i));
    assert.equal(sav[8191], 0x5A);

    // wrong sizes are rejected and change nothing
    const input = env.el('sav-file');
    for (const n of [0, 100, 8191, 8193, 32768]) {
        input.files = [fakeFile('bad.sav', new Uint8Array(n).fill(1))];
        input.dispatch('change');
        await env.settle();
        assert.match(env.el('sav-message').textContent, /Wrong save size/, 'size ' + n);
        assert.equal(gb.mmu.eram[0], 0xC0, 'RAM unchanged after size ' + n);
    }
    assert.equal(input.value, '', 'the file input is cleared so the same file can be chosen again');

    // a proper file: stored like battery RAM and the game is reset
    const incoming = new Uint8Array(8192);
    for (let i = 0; i < incoming.length; i++) incoming[i] = (i * 7) & 0xFF;
    env.frames(5);
    const ticksBefore = gb.cpu.ticks;
    assert.ok(ticksBefore > 70224);
    input.files = [fakeFile('mine.sav', incoming)];
    input.dispatch('change');
    await env.settle();
    assert.match(env.el('sav-message').textContent, /Save loaded: mine\.sav/);
    assert.deepEqual([...gb.mmu.eram], [...incoming]);
    assert.deepEqual([...Utils.base64ToBytes(env.localStorage.getItem('gb_sram_game.gbc.gb'))], [...incoming], 'persisted');
    assert.equal(gb.cpu.pc, 0x100, 'the game was reset');
    assert.equal(gb.cpu.ticks, 0);
    assert.equal(gb.running, true);
    assert.equal(gb.mmu.ramDirty, false);
    // and it survives a reload of the game
    await loadViaInput(makeRom(), 'plain.gb');
    await loadViaInput(makeRom({ battery: true }), 'game.gbc.gb');
    assert.deepEqual([...gb.mmu.eram], [...incoming]);

    // imported with the menu open: the menu keeps the game paused
    env.el('btn-settings').dispatch('click');
    assert.equal(gb.running, false);
    input.files = [fakeFile('again.sav', incoming)];
    input.dispatch('change');
    await env.settle();
    assert.equal(gb.running, false, 'still paused behind the menu');
    closeMenuIfOpen();
    assert.equal(gb.running, true, 'closing the menu resumes the reset game');
});

// ---- hardware options, SGB, rumble, IR, boot ROM, printer, sliced loop, ICE servers ----------------

const { LINK_VERSION } = await import('../js/link.js');
const { Settings: SettingsClass } = await import('../js/settings.js');

// A cartridge with the given header type (checksum fixed up); 8 KiB RAM by default.
function cartRom({ type, ramSize = 2, cgb = false } = {}) {
    const rom = makeRom({ cgb, battery: true });
    rom[0x147] = type;
    rom[0x149] = ramSize;
    let sum = 0;
    for (let i = 0x134; i <= 0x14C; i++) sum = (sum - rom[i] - 1) & 0xFF;
    rom[0x14D] = sum;
    return rom;
}

const gainNow = () => gb.apu.masterGain.gain.value;
const uiChange = (id, value) => { const el = env.el(id); if (typeof value === 'boolean') el.checked = value; else el.value = value; el.dispatch('change'); };
const resetHardwareSettings = () => {
    gb.settings.values = { ...gb.settings.values, ppuAccuracy: 'accurate', sgbDefaultBorder: 'off', rumble: true, gbaMode: false, sgbModel: '' };
    gb.settings.save();
    gb.applySettings();
};

test('PPU accuracy: persisted, applied at once while paused and between frames while running', async () => {
    resetHardwareSettings();
    await loadViaInput(makeRom(), 'accuracy.gb');
    env.frames(3);
    assert.equal(gb.ppu.accuracy, 'accurate', 'default');
    assert.equal(env.el('opt-ppu-accuracy').value, 'accurate');

    env.el('btn-settings').dispatch('click');          // the menu pauses the game
    assert.equal(gb.running, false);
    uiChange('opt-ppu-accuracy', 'fast');
    assert.equal(gb.ppu.accuracy, 'fast', 'paused: applied at once');
    assert.equal(JSON.parse(env.localStorage.getItem(SETTINGS_KEY)).ppuAccuracy, 'fast');
    assert.equal(new SettingsClass(env.localStorage).get('ppuAccuracy'), 'fast', 'survives a reload');
    closeMenuIfOpen();
    env.frames(3);
    assert.equal(gb.ppu.accuracy, 'fast');

    // running: the switch waits for the next frame boundary (the top of loop())
    gb.settings.set('ppuAccuracy', 'accurate');
    gb.applyVideoSettings();
    assert.equal(gb.ppu.accuracy, 'fast', 'not switched in the middle of a frame');
    assert.equal(gb.accuracyDirty, true);
    env.frames(1);
    assert.equal(gb.ppu.accuracy, 'accurate');
    assert.equal(gb.accuracyDirty, false);
    env.frames(3);
    assert.equal(gb.mmu.vram[0], 0xFF, 'the game keeps running');

    // hostile stored values fall back to the defaults
    const s = new SettingsClass({ getItem: () => JSON.stringify({ ppuAccuracy: 'turbo', sgbDefaultBorder: 'x', rumble: 1, gbaMode: 'y' }), setItem() {} });
    assert.deepEqual([s.get('ppuAccuracy'), s.get('sgbDefaultBorder'), s.get('rumble'), s.get('gbaMode')], ['accurate', 'off', true, false]);
    resetHardwareSettings();
});

test('SGB: default border mode reaches the SGB, SGB mute is separate from the user mute, pads 2-4 are fed', async () => {
    resetSettings();
    resetHardwareSettings();
    await loadViaInput(makeRom(), 'sgb-hooks.gb');
    env.frames(2);

    const modes = [];
    const orig = gb.sgb.setDefaultBorder.bind(gb.sgb);
    gb.sgb.setDefaultBorder = (m) => { modes.push(m); orig(m); };
    env.el('btn-settings').dispatch('click');
    uiChange('opt-sgb-default-border', 'always');
    assert.equal(modes[modes.length - 1], 'always');
    assert.equal(gb.sgb.defaultBorder, 'always');
    assert.equal(JSON.parse(env.localStorage.getItem(SETTINGS_KEY)).sgbDefaultBorder, 'always');
    uiChange('opt-sgb-default-border', 'sgb-games');
    assert.equal(gb.sgb.defaultBorder, 'sgb-games');
    uiChange('opt-sgb-default-border', 'bogus');
    assert.equal(gb.sgb.defaultBorder, 'sgb-games', 'an unknown value is ignored');
    delete gb.sgb.setDefaultBorder;
    closeMenuIfOpen();
    resetHardwareSettings();
    assert.equal(gb.sgb.defaultBorder, 'off');
    assert.equal(env.el('opt-sgb-default-border').value, 'off');

    // SGB mute (SOUND command) silences the output and gives it back; the user's mute is its own
    assert.equal(gainNow(), 0.5);
    gb.sgb.setMuted(true);
    assert.equal(gainNow(), 0, 'muted by the SGB');
    gb.sgb.setMuted(false);
    assert.equal(gainNow(), 0.5);
    env.keydown('m'); env.keyup('m');                 // the user mutes
    gb.sgb.setMuted(true);
    gb.sgb.setMuted(false);
    assert.equal(gainNow(), 0, 'the SGB unmuting does not undo the user mute');
    env.keydown('m'); env.keyup('m');
    assert.equal(gainNow(), 0.5);
    gb.sgb.setMuted(true);
    env.keydown('m'); env.keyup('m');                 // user mute + SGB mute, then the user unmutes
    env.keydown('m'); env.keyup('m');
    assert.equal(gainNow(), 0, 'still muted by the SGB');
    gb.sgb.setMuted(false);
    assert.equal(gainNow(), 0.5);

    // gamepads 2-4 -> sgb.setPlayerInput, the number of pads -> sgb.setPlayers
    assert.equal(gb.sgb.hostPlayers, 1);
    env.gamepads[0] = padWith();
    env.gamepads[1] = padWith(0, 15, 9);              // A, right, start
    env.winEvent('gamepadconnected');
    assert.equal(gb.sgb.hostPlayers, 2);
    gb.sgb.mlt = 1;                                   // MLT_REQ: two players
    env.frames(2);
    assert.equal(gb.sgb.pads[1].a, true);
    assert.equal(gb.sgb.pads[1].right, true);
    assert.equal(gb.sgb.pads[1].start, true);
    assert.equal(gb.sgb.pads[1].b, false);
    assert.equal(gb.sgb.pads[1].left, false);
    env.gamepads[1] = { ...padWith(), axes: [-1, 0.9] }; // the stick counts as the d-pad
    env.frames(1);
    assert.equal(gb.sgb.pads[1].left, true);
    assert.equal(gb.sgb.pads[1].down, true);
    assert.equal(gb.sgb.pads[1].a, false);
    env.gamepads[2] = padWith(1);
    env.gamepads[3] = padWith(8);
    gb.sgb.mlt = 3;                                   // four players
    env.winEvent('gamepadconnected');
    env.frames(1);
    assert.equal(gb.sgb.hostPlayers, 4);
    assert.equal(gb.sgb.pads[2].b, true);
    assert.equal(gb.sgb.pads[3].select, true);
    env.gamepads.length = 1; env.gamepads[0] = null;
    gb.sgb.mlt = 0;
    env.winEvent('gamepaddisconnected');
    assert.equal(gb.sgb.hostPlayers, 1);
    env.frames(2);
});

test('battery .sav with a clock: export has the 48 byte trailer, import accepts 44 / 48 byte trailers', async () => {
    await loadViaInput(cartRom({ type: 0x10 }), 'clock.gb');   // MBC3 + TIMER + RAM + BATTERY
    assert.equal(gb.mmu.hasRtc, true);
    gb.mmu.writeByte(0x0000, 0x0A);
    for (let i = 0; i < 8; i++) gb.mmu.writeByte(0xA000 + i, 0x40 + i);
    env.downloads.length = 0;
    env.el('btn-sav-export').dispatch('click');
    assert.equal(env.downloads.length, 1);
    const sav = await env.downloadBytes(lastDownload());
    assert.equal(sav.length, 8192 + 48, 'RAM + the common 48 byte clock trailer');
    assert.deepEqual([...sav.subarray(0, 8)], [0x40, 0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47]);
    assert.match(env.el('sav-message').textContent, /with clock/);
    assert.doesNotMatch(env.el('sav-message').textContent, /no clock/);

    // import: RAM + a 48 byte trailer: live S=5 M=6 H=7 DL=8 DH=0, latched 1 2 3 4 0, saved just now
    const incoming = new Uint8Array(8192 + 48);
    for (let i = 0; i < 8192; i++) incoming[i] = (i * 5) & 0xFF;
    const dv = new DataView(incoming.buffer);
    [5, 6, 7, 8, 0].forEach((v, i) => dv.setUint32(8192 + i * 4, v, true));
    [1, 2, 3, 4, 0].forEach((v, i) => dv.setUint32(8192 + 20 + i * 4, v, true));
    dv.setUint32(8192 + 40, Math.floor(WALL_NOW / 1000), true);
    dv.setUint32(8192 + 44, 0, true);
    const input = env.el('sav-file');
    input.files = [fakeFile('clock.sav', incoming)];
    input.dispatch('change');
    await env.settle();
    assert.match(env.el('sav-message').textContent, /Save loaded: clock\.sav \(with clock\)/);
    assert.deepEqual([...gb.mmu.eram], [...incoming.subarray(0, 8192)]);
    assert.deepEqual([...gb.mmu.rtcLatched].slice(0, 5), [1, 2, 3, 4, 0]);
    assert.equal(gb.mmu.rtc[1], 6);
    assert.equal(gb.mmu.rtc[2], 7);
    assert.equal(gb.mmu.rtc[3], 8);
    assert.equal(gb.cpu.pc, 0x100, 'the game was reset');
    assert.ok(env.localStorage.getItem('gb_sram_clock.gb'), 'persisted like battery RAM');

    // 44 byte trailer (32 bit time) is accepted, odd sizes are not and change nothing
    const std44 = incoming.slice(0, 8192 + 44);
    input.files = [fakeFile('clock44.sav', std44)];
    input.dispatch('change');
    await env.settle();
    assert.match(env.el('sav-message').textContent, /Save loaded: clock44\.sav/);
    for (const n of [8192 + 47, 8192 + 1, 8192 - 1]) {
        input.files = [fakeFile('bad.sav', new Uint8Array(n))];
        input.dispatch('change');
        await env.settle();
        assert.match(env.el('sav-message').textContent, /Wrong save size/, 'size ' + n);
    }
    assert.deepEqual([...gb.mmu.eram], [...incoming.subarray(0, 8192)], 'rejected files change nothing');
});

test('cheats: the GameShark bank byte is passed to mmu.cheatWrite', async () => {
    await loadViaInput(makeRom(), 'bank.gb');
    env.frames(2);
    const calls = [];
    const orig = gb.mmu.cheatWrite.bind(gb.mmu);
    gb.mmu.cheatWrite = (a, v, b) => { calls.push([a, v, b]); orig(a, v, b); };
    addCheatViaUI('019900C1');                        // bank 01, value 99, address C100
    env.frames(2);
    assert.ok(calls.length >= 1);
    assert.deepEqual(calls[0], [0xC100, 0x99, 1]);
    assert.equal(wramByte(0xC100), 0x99);
    env.el('cheat-1-del').dispatch('click');
    delete gb.mmu.cheatWrite;
});

test('rumble: motor changes vibrate the gamepad and the phone, the setting switches it off', async () => {
    resetHardwareSettings();
    const effects = [], resets = [], vibes = [];
    env.gamepads[0] = { ...padWith(), vibrationActuator: {
        playEffect: (type, p) => { effects.push([type, p]); return Promise.resolve('complete'); },
        reset: () => { resets.push(1); return Promise.resolve('complete'); },
    } };
    const nav = globalThis.navigator;
    nav.vibrate = (ms) => { vibes.push(ms); return true; };
    try {
        await loadViaInput(cartRom({ type: 0x1C, ramSize: 0 }), 'rumble.gb');   // MBC5 + RUMBLE
        assert.equal(gb.mmu.hasRumble, true);
        env.frames(2);
        gb.mmu.writeByte(0x4000, 0x08);               // motor on
        assert.equal(effects.length, 1);
        assert.equal(effects[0][0], 'dual-rumble');
        assert.ok(effects[0][1].duration > 0 && effects[0][1].strongMagnitude > 0);
        assert.deepEqual(vibes, [effects[0][1].duration]);
        assert.equal(gb.rumbleActive, true);
        // the effect has a length: the frame loop renews it while the motor stays on
        gb.rumbleLast = -1e9;
        env.frames(1);
        assert.equal(effects.length, 2);
        env.frames(1);
        assert.equal(effects.length, 2, 'not renewed every frame');
        gb.mmu.writeByte(0x4000, 0x00);               // motor off
        assert.equal(resets.length, 1);
        assert.equal(vibes[vibes.length - 1], 0);
        assert.equal(gb.rumbleActive, false);
        // pausing silences a running motor, resuming starts it again
        gb.mmu.writeByte(0x4000, 0x08);
        assert.equal(effects.length, 3);
        env.el('btn-pause').dispatch('click');
        assert.equal(resets.length, 2);
        env.el('btn-pause').dispatch('click');
        assert.equal(effects.length, 4);
        // the setting (default on)
        assert.equal(gb.settings.get('rumble'), true);
        env.el('btn-settings').dispatch('click');
        uiChange('opt-rumble', false);
        assert.equal(gb.settings.get('rumble'), false);
        assert.equal(JSON.parse(env.localStorage.getItem(SETTINGS_KEY)).rumble, false);
        assert.equal(gb.rumbleActive, false);
        closeMenuIfOpen();
        const n = effects.length;
        gb.mmu.writeByte(0x4000, 0x00);
        gb.mmu.writeByte(0x4000, 0x08);
        assert.equal(effects.length, n, 'rumble off: nothing vibrates');
        gb.mmu.writeByte(0x4000, 0x00);
        env.el('btn-settings').dispatch('click');
        uiChange('opt-rumble', true);
        closeMenuIfOpen();
        gb.mmu.writeByte(0x4000, 0x08);
        assert.equal(effects.length, n + 1);
        gb.mmu.writeByte(0x4000, 0x00);
    } finally {
        delete nav.vibrate;
        env.gamepads.length = 1; env.gamepads[0] = null;
        resetHardwareSettings();
    }
});

test('infrared: the LED goes over the link cable aux channel, the partner LED is the sensor', async () => {
    const sent = [];
    const transport = { state: 'open', onmessage: null, onstatechange: null, send: (m) => sent.push(m), close() { this.state = 'closed'; } };
    const peer = (msg) => transport.onmessage({ p: 'gbl', v: LINK_VERSION, from: 'peer-1', ...msg });
    await loadViaInput(makeRom({ cgb: true }), 'ir.gbc');
    assert.equal(gb.mmu.cgbMode, true);
    gb.mmu.writeByte(0xFF56, 0xC1);                   // LED on, nobody listening
    gb.mmu.writeByte(0xFF56, 0xC0);
    gb.linkUse(transport);
    assert.equal(sent.filter((m) => m.t === 'aux').length, 0, 'no partner yet: nothing sent');
    peer({ t: 'h', a: 1, to: gb.link.id });
    assert.equal(gb.link.state, 'connected');
    const aux = () => sent.filter((m) => m.t === 'aux' && m.k === 'ir').map((m) => m.d);
    assert.deepEqual(aux(), [0], 'the state of the LED is announced when the link comes up');
    gb.mmu.writeByte(0xFF56, 0xC1);
    gb.mmu.writeByte(0xFF56, 0xC0);
    assert.deepEqual(aux(), [0, 1, 0]);
    // incoming light
    assert.equal(gb.mmu.irLight, false);
    peer({ t: 'aux', k: 'ir', d: 1 });
    assert.equal(gb.mmu.irLight, true);
    assert.equal(gb.mmu.readByte(0xFF56) & 2, 0, 'FF56 bit 1 is low while light is seen');
    peer({ t: 'aux', k: 'ir', d: 0 });
    assert.equal(gb.mmu.irLight, false);
    peer({ t: 'aux', k: 'ir', d: 1 });
    gb.linkDisconnect();                              // no partner: no light, and nothing is sent
    assert.equal(gb.mmu.irLight, false);
    const before = sent.length;
    gb.mmu.writeByte(0xFF56, 0xC1);
    assert.equal(sent.length, before);
    gb.mmu.writeByte(0xFF56, 0xC0);
});

test('boot ROM: loaded from a file, kept in IndexedDB, restored, cleared; reset starts the boot', async () => {
    const bytes = new Uint8Array(256);
    bytes.set([0x3E, 0x01, 0xE0, 0x50, 0xC3, 0x00, 0x01], 0);    // ld a,1; ldh (50),a; jp 0100
    const input = env.el('bootrom-file');
    const origReset = gb.cpu.reset.bind(gb.cpu);
    try {
        assert.equal(gb.mmu.hasBootRom, false);
        assert.match(env.el('bootrom-status').textContent, /none/);
        assert.equal(env.el('bootrom-clear').disabled, true);

        // a file of the wrong size is refused and nothing is stored
        input.files = [fakeFile('short.bin', new Uint8Array(100))];
        input.dispatch('change');
        await env.settle();
        assert.equal(gb.mmu.hasBootRom, false);
        assert.match(env.el('bootrom-status').textContent, /256 bytes/);
        assert.equal(await gb.stateStore.get('bootrom:user'), null);

        input.files = [fakeFile('dmg_boot.bin', bytes)];
        input.dispatch('change');
        await env.settle();
        assert.equal(gb.mmu.hasBootRom, true);
        assert.equal(gb.mmu.bootRomKind, 'dmg');
        assert.match(env.el('bootrom-status').textContent, /DMG, 256 bytes \(dmg_boot\.bin\)/);
        assert.equal(env.el('bootrom-clear').disabled, false);
        assert.equal(input.value, '');
        const rec = await gb.stateStore.get('bootrom:user');
        assert.equal(rec.bytes.length, 256);
        assert.equal(rec.bytes[0], 0x3E);

        // a "reload": the store is read again on start-up
        gb.mmu.loadBootRom(null);
        assert.equal(gb.mmu.hasBootRom, false);
        await gb.restoreUserBootRom();
        assert.equal(gb.mmu.hasBootRom, true);
        assert.match(env.el('bootrom-status').textContent, /dmg_boot\.bin/);

        // loading a game / reset: startBoot() first, the cold-start flag goes to cpu.reset
        const resets = [];
        gb.cpu.reset = (...a) => { resets.push(a); return origReset(...a); };
        let startBoots = 0;
        const origStart = gb.mmu.startBoot.bind(gb.mmu);
        gb.mmu.startBoot = () => { startBoots++; return origStart(); };
        await loadViaInput(makeRom(), 'boot-game.gb');
        assert.equal(startBoots, 1);
        assert.equal(gb.mmu.bootRomActive, true);
        assert.deepEqual(resets[0], [false, false, true], 'cpu.reset(cgbHardware, cgbMode, coldStart)');
        env.el('btn-reset').dispatch('click');
        assert.equal(startBoots, 2);
        assert.equal(resets[1][2], true);
        delete gb.cpu.reset;
        delete gb.mmu.startBoot;

        // clear: gone from the MMU and from the store
        env.el('bootrom-clear').dispatch('click');
        await env.settle();
        assert.equal(gb.mmu.hasBootRom, false);
        assert.equal(await gb.stateStore.get('bootrom:user'), null);
        assert.match(env.el('bootrom-status').textContent, /none/);
        assert.equal(env.el('bootrom-clear').disabled, true);
        await loadViaInput(makeRom(), 'no-boot.gb');
        assert.equal(gb.mmu.bootRomActive, false);
        assert.equal(gb.cpu.pc, 0x100);
        const resets2 = [];
        gb.cpu.reset = (...a) => { resets2.push(a); return origReset(...a); };
        gb.reset();
        assert.equal(resets2[0][2], false);
        delete gb.cpu.reset;

        // a 2304 byte image is a CGB boot ROM
        input.files = [fakeFile('cgb_boot.bin', new Uint8Array(2304))];
        input.dispatch('change');
        await env.settle();
        assert.equal(gb.mmu.bootRomKind, 'cgb');
        assert.match(env.el('bootrom-status').textContent, /CGB, 2304 bytes/);
    } finally {
        delete gb.cpu.reset;
        delete gb.mmu.startBoot;
        env.el('bootrom-clear').dispatch('click');
        await env.settle();
        await loadViaInput(makeRom(), 'after-boot.gb');
    }
    assert.equal(gb.mmu.hasBootRom, false);
});

test('GBA mode: the toggle is stored and the next reset hands over the AGB registers', async () => {
    resetHardwareSettings();
    await loadViaInput(makeRom({ cgb: true }), 'gba.gbc');
    assert.equal(gb.cpu.gbaMode, false);
    assert.equal(gb.cpu.b, 0x00);
    env.el('btn-settings').dispatch('click');
    uiChange('opt-gba-mode', true);
    closeMenuIfOpen();
    assert.equal(gb.cpu.gbaMode, true);
    assert.equal(JSON.parse(env.localStorage.getItem(SETTINGS_KEY)).gbaMode, true);
    env.el('btn-reset').dispatch('click');
    assert.equal(gb.cpu.b, 0x01, 'AGB: B is one more than on the CGB');
    assert.equal(gb.cpu.f, 0x00);
    await gb.saveState();
    await gb.loadState();
    assert.equal(gb.cpu.gbaMode, true, 'a loaded state does not change the hardware choice');
    resetHardwareSettings();
    env.el('btn-reset').dispatch('click');
    assert.equal(gb.cpu.b, 0x00);
});

test('Super Game Boy console: the selector is stored; the next reset hands over the SGB registers, the SGB1 clock is 2.4 % fast; states carry the console', async () => {
    resetHardwareSettings();
    await loadViaInput(makeRom({ cgb: true }), 'sgb-console.gbc');
    assert.equal(gb.mmu.cgbMode, true);
    assert.equal(gb.speedFactor(), 1);
    env.el('btn-settings').dispatch('click');
    uiChange('opt-sgb-model', 'bogus');
    assert.equal(gb.settings.get('sgbModel'), '', 'an unknown value is ignored');
    uiChange('opt-sgb-model', 'sgb');
    closeMenuIfOpen();
    assert.equal(JSON.parse(env.localStorage.getItem(SETTINGS_KEY)).sgbModel, 'sgb');
    assert.equal(gb.mmu.sgbModel, '', 'applied at reset');
    env.el('btn-reset').dispatch('click');
    assert.equal(gb.mmu.sgbModel, 'sgb');
    assert.equal(gb.mmu.cgbMode, false, 'the SGB never runs a cartridge in colour mode');
    assert.deepEqual([gb.cpu.a, gb.cpu.f, gb.cpu.c, gb.cpu.h, gb.cpu.l], [0x01, 0x00, 0x14, 0xC0, 0x60]);
    assert.equal(gb.sgb.enabled, true);
    assert.ok(Math.abs(gb.speedFactor() - 1.0241) < 1e-4, 'SNES clock / 5');
    assert.ok(Math.abs(gb.apu.speed - gb.speedFactor()) < 1e-9, 'the audio follows the clock');
    env.el('btn-settings').dispatch('click');
    uiChange('opt-sgb-model', 'sgb2');
    closeMenuIfOpen();
    env.el('btn-reset').dispatch('click');
    assert.equal(gb.cpu.a, 0xFF);
    assert.equal(gb.speedFactor(), 1, 'SGB2 has its own crystal');
    await gb.saveState();
    resetHardwareSettings();
    env.el('btn-reset').dispatch('click');
    assert.equal(gb.mmu.sgbModel, '');
    assert.equal(gb.mmu.cgbMode, true, 'back to the cartridge\'s own console');
    await gb.loadState();
    assert.equal(gb.mmu.sgbModel, 'sgb2', 'the state carries the console');
    resetHardwareSettings();
    env.el('btn-reset').dispatch('click');
    assert.equal(gb.mmu.cgbMode, true);
});

// ---- printer ------------------------------------------------------------------------------------

function printerPacket(cmd, data = []) {
    const body = [cmd, 0, data.length & 0xFF, data.length >> 8, ...data];
    const sum = body.reduce((a, b) => a + b, 0) & 0xFFFF;
    return [0x88, 0x33, ...body, sum & 0xFF, sum >> 8, 0x00, 0x00];
}
// What the game does for one print: INIT, 640 bytes of tiles (two tile rows, colour 3), end of data, PRINT
function gamePrints(printer, margins) {
    const send = (bytes) => bytes.forEach((b) => printer.exchange(b));
    send(printerPacket(0x01));
    send(printerPacket(0x04, new Array(640).fill(0xFF)));
    send(printerPacket(0x04, []));
    send(printerPacket(0x02, [1, margins, 0xE4, 0x40]));
    printer.advance(1e8);                              // the paper has been fed
}

test('printer: connect, pages are drawn by strip, SAVE PNG downloads the paper, CLEAR empties it', async () => {
    await loadViaInput(makeRom(), 'print.gb');
    env.frames(2);
    assert.equal(env.el('printer-status').textContent, 'NOT CONNECTED');
    assert.equal(env.el('printer-disconnect').disabled, true);
    env.el('btn-printer').dispatch('click');
    assert.equal(env.el('sec-printer').scrolledTo !== undefined, true, 'the button opens the PRINTER section');
    env.el('printer-save').dispatch('click');
    assert.match(env.el('printer-message').textContent, /Nothing printed/);
    closeMenuIfOpen();

    env.el('printer-connect').dispatch('click');
    assert.ok(gb.printer);
    assert.equal(gb.io.link, gb.printer, 'the printer sits in the serial port');
    assert.equal(env.el('printer-status').textContent, 'CONNECTED');
    assert.equal(env.el('printer-connect').disabled, true);
    assert.equal(env.el('printer-disconnect').disabled, false);

    const canvas = env.el('printer-canvas');
    const ctx = canvas.getContext('2d');
    gamePrints(gb.printer, 0x00);                     // no feed afterwards: the strip may continue
    assert.equal(canvas.height, 16);
    assert.equal(canvas.style.display, 'block');
    assert.equal(env.el('printer-empty').style.display, 'none');
    assert.equal(ctx.images.length, 1);
    assert.deepEqual([...ctx.images[0].img.data.subarray(0, 4)], [0, 0, 0, 255], 'colour 3 is black ink');
    assert.match(env.el('printer-message').textContent, /Strip 1: 16 lines/);
    gamePrints(gb.printer, 0x01);                     // continues strip 1 and feeds one line: redrawn by id
    assert.equal(canvas.height, 16 + 16 + 1);
    assert.equal(ctx.images.length, 1, 'the same strip is redrawn, not drawn twice');
    assert.equal(gb.printerStrips.length, 1);
    gamePrints(gb.printer, 0x01);                     // a new strip below it
    assert.equal(gb.printerStrips.length, 2);
    assert.equal(canvas.height, 33 + 8 + 17);
    assert.equal(ctx.images.length, 2);

    env.downloads.length = 0;
    env.el('printer-save').dispatch('click');
    await env.settle();
    assert.equal(env.downloads.length, 1);
    assert.equal(lastDownload().download, 'SYNTH-print.png');
    const png = decodePng(await env.downloadBytes(lastDownload()));
    assert.deepEqual([png.width, png.height], [160, 58]);
    const px = (x, y) => [...png.data.subarray((y * 160 + x) * 4, (y * 160 + x) * 4 + 4)];
    assert.deepEqual(px(0, 0), [0, 0, 0, 255], 'strip 1');
    assert.deepEqual(px(159, 32), [255, 255, 255, 255], 'the feed line of strip 1 is white');
    assert.deepEqual(px(5, 36), [255, 255, 255, 255], 'the gap between the strips');
    assert.deepEqual(px(80, 41), [0, 0, 0, 255], 'strip 2');
    assert.match(env.el('printer-message').textContent, /Saved SYNTH-print\.png/);

    env.el('printer-clear').dispatch('click');
    assert.equal(gb.printerStrips.length, 0);
    assert.equal(env.el('printer-empty').style.display, 'block');
    assert.equal(canvas.style.display, 'none');
    assert.equal(ctx.images.length, 0);

    env.el('printer-disconnect').dispatch('click');
    assert.equal(gb.printer, null);
    assert.equal(gb.io.link, gb.link, 'the link port is back in the socket');
    assert.equal(env.el('printer-status').textContent, 'NOT CONNECTED');
});

test('printer and link cable exclude each other', async () => {
    await loadViaInput(makeRom(), 'excl.gb');
    const transport = { state: 'open', onmessage: null, onstatechange: null, send() {}, close() { this.state = 'closed'; } };
    gb.linkUse(transport);
    assert.equal(gb.linkActive(), true);
    env.el('printer-connect').dispatch('click');
    assert.equal(gb.linkActive(), false, 'the cable was disconnected first');
    assert.equal(transport.state, 'closed');
    assert.ok(gb.printer);
    assert.match(env.el('printer-message').textContent, /Link cable disconnected/);
    assert.match(env.el('status-text').textContent, /Link cable disconnected: the printer uses the same port/);
    assert.equal(gb.io.link, gb.printer);

    const t2 = { state: 'open', onmessage: null, onstatechange: null, send() {}, close() { this.state = 'closed'; } };
    gb.linkUse(t2);
    assert.equal(gb.printer, null, 'plugging the cable in removes the printer');
    assert.match(env.el('status-text').textContent, /Printer disconnected: the link cable uses the same port/);
    assert.equal(gb.io.link, gb.link);
    assert.equal(env.el('printer-status').textContent, 'NOT CONNECTED');
    gb.linkDisconnect();
});

// ---- sliced frame loop ----------------------------------------------------------------------------

// Runs n animation frames; in sliced mode every continuation is run by hand (instead of by MessageChannel).
function runFramesSliced(n, queue) {
    for (let i = 0; i < n; i++) {
        env.frames(1);
        while (queue.length) queue.shift()();
    }
}
function machine() {
    const s = snapshot();
    s.apu = JSON.parse(JSON.stringify(gb.apu.save()));
    s.debt = gb.cycleDebt;
    // gb.frameCount is not compared: it is the FPS counter, which main.js resets from performance.now()
    return s;
}
function slicedMode(slice = 1024) {
    const queue = [];
    const stats = { scheduled: 0 };
    gb.link.sliceCycles = () => slice;
    gb.scheduleSlice = (fn) => { stats.scheduled++; queue.push(fn); };
    return { queue, stats, off() { delete gb.link.sliceCycles; delete gb.scheduleSlice; } };
}

test('sliced frame loop: same emulated result as the plain loop; idle link costs no slices', async () => {
    let scheduled = 0;
    gb.scheduleSlice = () => { scheduled++; };      // must never be called while the link is idle
    await loadViaInput(makeRom(), 'plain.gb');
    for (let i = 0; i < 12; i++) env.frames(1, 16.7 + (i % 3));
    assert.equal(scheduled, 0, 'link idle: the budget runs in one piece');
    const plain = machine();
    delete gb.scheduleSlice;

    await loadViaInput(makeRom(), 'plain.gb');
    const mode = slicedMode(1024);
    try {
        for (let i = 0; i < 12; i++) { env.frames(1, 16.7 + (i % 3)); while (mode.queue.length) mode.queue.shift()(); }
    } finally { mode.off(); }
    assert.ok(mode.stats.scheduled > 12 * 40, 'the frames were cut into slices: ' + mode.stats.scheduled);
    assert.deepEqual(machine(), plain);
    assert.equal(env.pendingFrames(), 1, 'one animation frame is waiting after the last slice');
    assert.equal(gb.running, true);
});

test('sliced frame loop: pause, reset, savestates, rewind, turbo and the debugger keep working', async () => {
    await loadViaInput(makeRom(), 'sliced.gb');
    const mode = slicedMode(512);
    try {
        runFramesSliced(6, mode.queue);
        assert.ok(gb.cpu.ticks > 4 * 70224);
        assert.ok(wramByte(0xC001) > 0);

        // pausing in the middle of a frame drops the continuation
        env.frames(1);
        assert.equal(mode.queue.length, 1, 'a continuation is waiting');
        env.el('btn-pause').dispatch('click');
        const ticks = gb.cpu.ticks;
        while (mode.queue.length) mode.queue.shift()();
        assert.equal(gb.cpu.ticks, ticks, 'nothing runs after pause');
        assert.equal(env.pendingFrames(), 0);
        env.el('btn-pause').dispatch('click');
        runFramesSliced(3, mode.queue);
        assert.ok(gb.cpu.ticks > ticks);

        // savestate: save, run on, load -> the saved machine
        assert.equal(await gb.saveState(), true);
        const saved = machine();
        runFramesSliced(5, mode.queue);
        assert.notDeepEqual(snapshot().cpu, saved.cpu);
        assert.equal(await gb.loadState(), true);
        assert.deepEqual(snapshot().cpu, saved.cpu);
        runFramesSliced(4, mode.queue);

        // reset in the middle of a frame
        env.frames(1);
        env.el('btn-reset').dispatch('click');
        while (mode.queue.length) mode.queue.shift()();
        assert.equal(gb.cpu.pc, 0x100);
        assert.equal(gb.cpu.ticks, 0, 'the stale continuation did not run the reset machine');
        runFramesSliced(4, mode.queue);
        assert.ok(gb.cpu.ticks > 2 * 70224);

        // turbo: three times the cycles per frame, also when sliced
        runFramesSliced(1, mode.queue);
        let t0 = gb.cpu.ticks;
        runFramesSliced(4, mode.queue);
        const normal = gb.cpu.ticks - t0;
        env.keydown('Numpad0'); env.keyup('Numpad0');
        assert.equal(gb.turboMode, true);
        runFramesSliced(1, mode.queue);
        t0 = gb.cpu.ticks;
        runFramesSliced(4, mode.queue);
        const turbo = gb.cpu.ticks - t0;
        assert.ok(turbo > normal * 2.5 && turbo < normal * 3.5, 'turbo ' + turbo + ' vs ' + normal);
        env.keydown('Numpad0'); env.keyup('Numpad0');
        assert.equal(gb.turboMode, false);

        // rewind: history is captured while sliced, holding the key goes back, release goes on
        runFramesSliced(24, mode.queue);
        assert.ok(gb.rewindBuf.length >= 4);
        const len = gb.rewindBuf.length;
        env.keydown('Backspace');
        assert.equal(gb.rewinding, true);
        runFramesSliced(6, mode.queue);
        assert.ok(gb.rewindBuf.length < len, 'stepped back');
        env.keyup('Backspace');
        assert.equal(gb.rewinding, false);
        runFramesSliced(4, mode.queue);
        assert.ok(gb.running);

        // debugger: breakpoints are honoured by a slice in the middle of a frame
        gb.dbg.addBreakpoint(0x0174);
        env.el('btn-debug').dispatch('click');
        gb.dbgToggleRun();
        runFramesSliced(4, mode.queue);
        assert.equal(gb.running, false, 'stopped on the breakpoint');
        assert.equal(gb.cpu.pc, 0x0174);
        assert.match(env.el('status-text').textContent, /Breakpoint/);
        gb.dbg.clearAll();
        env.el('btn-debug').dispatch('click');
        env.el('btn-pause').dispatch('click');
        assert.equal(gb.running, true);
        runFramesSliced(3, mode.queue);
    } finally {
        mode.off();
    }
});

test('sliced frame loop: a real MessageChannel carries the continuation; slices end when the link cools down', async () => {
    await loadViaInput(makeRom(), 'hot.gb');
    let hot = true;
    gb.link.sliceCycles = () => (hot ? 2048 : Infinity);
    try {
        env.frames(3);                                // first call latches the timestamp, then slices
        await env.settle();                           // the MessageChannel continuations run
        assert.ok(gb.cpu.ticks > 0);
        const t = gb.cpu.ticks;
        assert.equal(env.pendingFrames(), 1, 'the frame was finished through the channel');
        hot = false;
        env.frames(2);
        await env.settle();
        assert.ok(gb.cpu.ticks > t + 70224);
    } finally {
        delete gb.link.sliceCycles;
    }
});

// ---- ICE servers ---------------------------------------------------------------------------------

test('LINK: custom ICE servers are validated inline, stored locally and handed to WebRTC', async () => {
    const add = (url, user = '', cred = '') => {
        env.el('link-ice-url').value = url;
        env.el('link-ice-user').value = user;
        env.el('link-ice-cred').value = cred;
        env.el('link-ice-add').dispatch('click');
    };
    const err = () => env.el('link-ice-error').textContent;
    assert.deepEqual(gb.link.getIceServers(), [], 'nothing configured: nothing is contacted');
    assert.deepEqual(gb.link.rtcOptions({ stunUrl: '' }).iceServers, []);
    assert.equal(env.el('link-ice-empty').style.display, 'block');
    assert.equal(env.localStorage.getItem('gb_link_ice'), null);

    add('');
    assert.match(err(), /Enter a server URL/);
    add('http://example.org');
    assert.match(err(), /not a stun:\/stuns:\/turn:\/turns: URL/);
    assert.equal(gb.link.getIceServers().length, 0);
    assert.equal(env.el('link-ice-url').value, 'http://example.org', 'the input is kept for correction');
    add('turn:turn.example.org:3478');
    assert.match(err(), /TURN needs a username and a credential/);
    add('turn:turn.example.org:3478', 'bob');
    assert.match(err(), /TURN needs a username and a credential/);
    assert.equal(gb.link.getIceServers().length, 0);
    assert.equal(env.localStorage.getItem('gb_link_ice'), null, 'nothing invalid is stored');

    add('turn:turn.example.org:3478', 'bob', 's3cret');
    assert.equal(err(), '');
    assert.deepEqual(gb.link.getIceServers(), [{ urls: 'turn:turn.example.org:3478', username: 'bob', credential: 's3cret' }]);
    assert.equal(env.el('link-ice-1-row').style.display, 'flex');
    assert.equal(env.el('link-ice-2-row').style.display, 'none');
    assert.equal(env.el('link-ice-empty').style.display, 'none');
    assert.match(env.el('link-ice-1-text').textContent, /turn:turn\.example\.org:3478 \(user bob\)/);
    assert.doesNotMatch(env.el('link-ice-1-text').textContent, /s3cret/, 'the credential is not shown');
    assert.deepEqual([env.el('link-ice-url').value, env.el('link-ice-user').value, env.el('link-ice-cred').value], ['', '', '']);
    assert.deepEqual(JSON.parse(env.localStorage.getItem('gb_link_ice')), gb.link.getIceServers());
    assert.deepEqual(gb.link.rtcOptions({ stunUrl: '' }).iceServers, gb.link.getIceServers(), 'handed to createRtcHost / Guest');

    env.el('link-ice-url').value = 'stun:stun.example.org:3478';
    env.el('link-ice-url').dispatch('keydown', { key: 'Enter' });
    assert.equal(gb.link.getIceServers().length, 2, 'Enter adds');
    add('stun:b.example.org'); add('stun:c.example.org');
    assert.equal(gb.link.getIceServers().length, 4);
    add('stun:d.example.org');
    assert.match(err(), /Too many servers/);

    // stored entries are read back at start-up; a damaged store is ignored
    gb.link.setIceServers([]);
    gb.iceLoad();
    assert.equal(gb.link.getIceServers().length, 4);
    env.localStorage.setItem('gb_link_ice', '[{"urls":"ftp://x"}]');
    gb.iceLoad();
    assert.deepEqual(gb.link.getIceServers(), []);
    env.localStorage.setItem('gb_link_ice', '{not json');
    gb.iceLoad();
    assert.deepEqual(gb.link.getIceServers(), []);

    // remove
    gb.link.setIceServers([{ urls: 'stun:a.example.org' }, { urls: 'stun:b.example.org' }]);
    gb.iceSave(); gb.iceRender();
    env.el('link-ice-1-del').dispatch('click');
    assert.deepEqual(gb.link.getIceServers(), [{ urls: 'stun:b.example.org' }]);
    assert.equal(env.el('link-ice-1-text').textContent, 'stun:b.example.org');
    env.el('link-ice-1-del').dispatch('click');
    assert.deepEqual(gb.link.getIceServers(), []);
    assert.equal(env.localStorage.getItem('gb_link_ice'), null, 'the store is emptied with the list');
    assert.equal(env.el('link-ice-empty').style.display, 'block');
});

// ---- mobile layout (CSS only: nothing here runs a browser) ---------------------------------------------

test('mobile CSS: the touch button bar wraps in rows of three; the new panels have phone rules', () => {
    const css = readFileSync(ROOT + 'style.css', 'utf8');
    const html = readFileSync(INDEX_HTML, 'utf8');
    const tail = css.slice(css.lastIndexOf('@media (max-width: 600px)'));
    assert.match(tail, /\.mobile-savestate-controls\s*\{[^}]*flex-wrap:\s*wrap/);
    assert.match(tail, /\.sys-btn-mobile-state\s*\{[^}]*flex:\s*1 1 calc\(\(100% - 16px\) \/ 3\)[^}]*width:\s*auto[^}]*max-width:\s*none/);
    assert.match(tail, /\.opt-row\s*\{[^}]*flex-wrap:\s*wrap/);
    assert.match(css, /\.printer-paper\s*\{[^}]*max-width:\s*320px/);
    assert.match(css, /\.ice-form\s*\{[^}]*flex-direction:\s*column/);
    assert.equal((html.match(/class="sys-btn-mobile-state"/g) || []).length, 6, 'six buttons: two rows of three');
    for (const id of ['sec-printer', 'sec-hardware', 'printer-canvas', 'link-ice-url', 'opt-ppu-accuracy', 'bootrom-file']) assert.ok(env.idTags.has(id), id);
});
