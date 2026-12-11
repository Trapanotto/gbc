// Integration test for the browser front end (js/main.js) run under Node with a small
// hand-written fake DOM (tests/fake-dom.mjs) and synthetic ROMs; no commercial ROM needed.
import { test, before, after } from 'node:test';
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
const realConsole = { log: console.log, warn: console.warn, info: console.info, error: console.error };

before(async () => {
    console.log = console.warn = console.info = console.error = () => {};
    env = installFakeDom({ indexHtml: INDEX_HTML });
    await import('../js/main.js'); // runs initEmulator() -> window.gb
    gb = env.window.gb;
});

after(async () => {
    await new Promise((r) => setTimeout(r, 1100)); // let the buttons' 1 s caption-reset timers fire
    Object.assign(console, realConsole);
    env.uninstall();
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
        const used = [...src.matchAll(/getElementById\(\s*(['"`])([^'"`$]+)\1\s*\)/g)].map((m) => m[2]);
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
    for (const id of ['rom-file', 'mobile-rom-file', 'game-selector', 'mobile-game-selector']) {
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

test('ROM from the game list (URL) and from the mobile file input; load failures are reported', async () => {
    const realFetch = globalThis.fetch;
    const rom = makeRom();
    globalThis.fetch = async (url) => {
        if (url.endsWith('missing.gb')) return { ok: false, status: 404 };
        return { ok: true, arrayBuffer: async () => rom.buffer.slice(0) };
    };
    try {
        for (const id of ['game-selector', 'mobile-game-selector']) {
            const sel = env.el(id);
            sel.value = 'roms/' + id + '.gb';
            sel.dispatch('change');
            await env.settle();
            assert.equal(gb.romName, id + '.gb');
            assert.equal(env.el('status-text').textContent, 'Running: ' + id + '.gb');
        }
        env.el('game-selector').value = 'roms/missing.gb';
        env.el('game-selector').dispatch('change');
        await env.settle();
        assert.equal(env.el('status-text').textContent, 'Load Failed: roms/missing.gb');
        env.location.protocol = 'file:';
        env.el('game-selector').dispatch('change');
        await env.settle();
        assert.match(env.el('status-text').textContent, /No web server/);
        env.location.protocol = 'http:';
        env.el('game-selector').value = ''; // empty selection: nothing happens
        env.el('game-selector').dispatch('change');
        await env.settle();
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
