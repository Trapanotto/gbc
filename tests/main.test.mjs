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

// ---- Comfort features: rewind, bindings, slots, settings, recent ROMs, PWA ------------------

const { Settings, Bindings, SETTINGS_KEY } = await import('../js/settings.js');
const { Utils } = await import('../js/utils.js');
const flushTimers = () => new Promise((r) => setTimeout(r, 0));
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
        env.el('game-selector').value = 'roms/listed.gb';
        env.el('game-selector').dispatch('change');
        await env.settle();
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
