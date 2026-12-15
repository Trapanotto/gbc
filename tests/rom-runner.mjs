// Headless ROM runner for test ROMs (Blargg, Mooneye). Used by tests/roms.test.mjs.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

// The emulator modules touch `document`/`ImageData` at construction time; stub once.
if (!globalThis.document) {
    const ctx = { fillRect() {}, putImageData() {}, fillStyle: '' };
    globalThis.document = {
        getElementById: (id) => (id === 'screen' ? { getContext: () => ctx } : null),
        addEventListener() {}, querySelector: () => null,
    };
}
if (!globalThis.ImageData) {
    globalThis.ImageData = class {
        constructor(w, h) { this.width = w; this.height = h; this.data = new Uint8ClampedArray(w * h * 4); }
    };
}

const { CPU } = await import('../js/cpu.js');
const { MMU } = await import('../js/mmu.js');
const { PPU } = await import('../js/ppu.js');
const { APU } = await import('../js/apu.js');
const { IO } = await import('../js/io.js');
const { SGB } = await import('../js/sgb.js');

const CYCLES_PER_FRAME = 70224;
const GRACE_CYCLES = 10 * CYCLES_PER_FRAME; // keep running briefly after a verdict to collect text

// Blargg's console draws text with tile index == ASCII code; read it back from the BG maps.
function screenText(vram) {
    const lines = [];
    for (const base of [0x1800, 0x1C00]) {
        for (let y = 0; y < 32; y++) {
            let line = '';
            for (let x = 0; x < 32; x++) {
                const t = vram[base + y * 32 + x];
                line += t >= 32 && t < 127 ? String.fromCharCode(t) : ' ';
            }
            line = line.trimEnd();
            if (line.trim()) lines.push(line.trim());
        }
    }
    return lines.join(' | ');
}

function asciiText(bytes) {
    let s = '';
    for (const b of bytes) s += b === 10 || b === 13 ? '\n' : b >= 32 && b < 127 ? String.fromCharCode(b) : '';
    return s;
}

// Greyscale DMG shades used by the screenshot-based suites (shade 0 = lightest).
export const GREY_DMG_COLORS = [[0xFF, 0xFF, 0xFF], [0xAA, 0xAA, 0xAA], [0x55, 0x55, 0x55], [0x00, 0x00, 0x00]];

const fib = (cpu) => cpu.b === 3 && cpu.c === 5 && cpu.d === 8 && cpu.e === 13 && cpu.h === 21 && cpu.l === 34;
const hex2 = (v) => v.toString(16).padStart(2, '0');

/**
 * @param {string} romPath
 * @param {object} opts
 * @param {number} [opts.maxFrames] give up after this many frames (status 'timeout')
 * @param {'auto'|'dmg'|'cgb'|'sgb'|'sgb2'} [opts.model] 'auto' (default) lets the ROM header pick DMG/CGB; 'dmg' forces DMG mode;
 *   'cgb' = CGB hardware (DMG-header carts run in compatibility mode); 'sgb' / 'sgb2' = the Super Game Boy / Super Game Boy 2
 *   (mmu.sgbModel: a DMG-class machine with the SGB boot ROM's hand-over state, the cartridge never enters CGB mode).
 * @param {boolean} [opts.stopOnLdBB] stop at the first LD B,B (opcode 0x40) breakpoint: status 'pass' when the
 *   registers hold the Fibonacci numbers, 'fail' otherwise (screenshot tests judge `frame` themselves).
 *   Disables the Blargg / Mooneye heuristics.
 * @param {boolean} [opts.stopOnED] stop at the first undefined opcode 0xED (old wilbertpol Mooneye ROMs): 'pass'
 *   when the registers hold the Fibonacci numbers.
 * @param {boolean} [opts.hramResult] GBMicrotest protocol: stop when HRAM 0xFF82 becomes 0x01 (pass) or 0xFF (fail).
 * @param {boolean} [opts.audioProbe] with runFrames: also return `audioActive`, whether the mixed (pre-filter)
 *   APU output changed at all during the last frame (Gambatte _outaudio0/_outaudio1 tests).
 * @param {number} [opts.runFrames] run exactly this many frames, then stop with status 'done' (no heuristics).
 * @param {boolean} [opts.captureFrame] return `frame`: a copy of the RGBA framebuffer when the run stops. DMG shades
 *   are rendered as 0xFF/0xAA/0x55/0x00 grey.
 * @param {Array<[number, string, boolean]>} [opts.inputs] joypad script: [frame, button, pressed] (button names as
 *   in IO.setButton: a b select start right left up down), applied when that frame begins.
 * @param {'wall'|'emulated'} [opts.clock] MBC3 RTC clock source: 'wall' (default, Date.now) or 'emulated'
 *   (derived from the emulated cycle count, deterministic).
 * @param {'C'|'D'|'E'|'AGB'} [opts.cgbRevision] CPU-CGB revision: 'D' (default; PPU D, APU at its default E), 'C' (PPU and
 *   APU revision C), 'E' (PPU D, APU E) or 'AGB' (Game Boy Advance: cpu.gbaMode, PPU D, APU AGB; model 'auto' -> 'cgb').
 *   opts.apuRevision ('C'|'D'|'E') overrides the APU revision alone.
 * @param {Uint8Array} [opts.bootRom] run through this boot ROM (256 bytes DMG, 2304 bytes CGB): the machine cold-starts
 *   at PC=0 in power-on state (mmu.startBoot). Without it the post-boot register state is set directly.
 * @param {boolean} [opts.gba] CGB hardware as a Game Boy Advance (cpu.gbaMode); implied for Mooneye '-A' ROMs, which
 *   also run as model 'cgb' unless a model is given.
 * @param {Array<[number, number]>} [opts.patch] byte patches [fileOffset, value] applied to the ROM image before loading
 *   (the Blargg oam_bug 7-timing_effect mirror patch, see tests/roms.test.mjs; the file on disk is not changed).
 * @param {'accurate'|'fast'} [opts.accuracy] PPU renderer (ppu.accuracy); default: env ROM_ACCURACY, else 'accurate'.
 * @returns {Promise<{status:'pass'|'fail'|'timeout'|'crash'|'break'|'done', detail:string, frames:number,
 *   serial:string, cgbMode?:boolean, frame?:Uint8Array}>}
 */
export async function runRom(romPath, {
    maxFrames = 3600, model = 'auto', stopOnLdBB = false, stopOnED = false, hramResult = false, audioProbe = false, runFrames = 0, captureFrame = false, inputs = [], clock = 'wall',
    cgbRevision = 'D', apuRevision = '', accuracy = '', bootRom = null, gba = undefined, patch = null,
} = {}) {
    const savedLog = console.log, savedWarn = console.warn, savedInfo = console.info;
    console.log = console.warn = console.info = () => {};
    let serial = '';
    let cycles = 0;
    try {
        const mmu = new MMU(), cpu = new CPU(mmu), ppu = new PPU(mmu), apu = new APU();
        const sgb = new SGB(ppu), io = new IO(cpu, mmu, sgb);
        mmu.verbose = false;
        // 4194304 Hz system clock = 70224 cycles per frame * 59.7275 frames per second
        // (fractional ms: the RTC prescaler needs sub-millisecond resolution)
        if (clock === 'emulated') mmu.now = () => cycles * 1000 / 4194304;
        mmu.attachPPU(ppu); mmu.attachIO(io); mmu.attachAPU(apu);
        cpu.attachBus({ ppu, apu, io }); // the CPU advances PPU/APU/timers/DMA itself
        // Mooneye '-A' ROMs (boot_regs-A, boot_div-A, ...) target the AGB: CGB hardware with cpu.gbaMode
        // cgbRevision 'AGB' selects the same AGB model (cpu.gbaMode, which the APU / MMU / PPU follow).
        const agbRom = /-A\.gbc?$/.test(romPath) || cgbRevision === 'AGB';
        if (agbRom && model === 'auto') model = 'cgb';
        if ('gbaMode' in cpu) cpu.gbaMode = gba !== undefined ? !!gba : agbRom;
        if (bootRom) { const r = mmu.loadBootRom(bootRom); if (!r.ok) throw new Error(r.reason); }
        const image = new Uint8Array(readFileSync(romPath));
        if (patch) for (const [off, v] of patch) image[off] = v;
        if (model === 'sgb' || model === 'sgb2') mmu.sgbModel = model;
        mmu.loadRom(image);
        if (model === 'dmg') mmu.cgbMode = mmu.cgbHardware = false;
        // 'cgb': CGB hardware; a DMG-header cart then runs in compatibility mode (cgbMode stays false).
        if (model === 'cgb') mmu.cgbHardware = true;
        const cold = bootRom ? mmu.startBoot() : false; // cold start through the boot ROM, else the post-boot state
        cpu.reset(mmu.cgbHardware, mmu.cgbMode, cold); ppu.reset(cold, true); apu.reset(cold); io.reset(cold);
        // 'C' / 'D' select the PPU revision; the APU models C, D and E separately (its default is E). 'D' (the default)
        // keeps the APU default, 'C' and 'E' set it explicitly ('E' = PPU revision D, which also covers CGB E).
        // 'AGB': PPU revision D (no AGB-specific PPU timing in SameBoy), APU model AGB.
        ppu.cgbRevision = cgbRevision === 'C' ? 'C' : 'D';
        if ('cgbRevision' in apu && (apuRevision || cgbRevision !== 'D')) apu.cgbRevision = apuRevision || cgbRevision;
        // ROM_ACCURACY=fast runs the whole suite with the fast line renderer (both must pass)
        ppu.accuracy = accuracy || process.env.ROM_ACCURACY || 'accurate';
        if (captureFrame) ppu.setDmgColors(GREY_DMG_COLORS);

        const serialBytes = [];
        io.onSerialByte = (b) => { serialBytes.push(b & 0xFF); serial += String.fromCharCode(b & 0xFF); };

        let verdict = null;      // { status, detail }
        let verdictAt = 0;
        const limit = (runFrames || maxFrames) * CYCLES_PER_FRAME;
        let nextBlarggPoll = 0, nextScreenPoll = 0;
        const script = [...inputs].sort((a, b) => a[0] - b[0]);
        let nextInput = 0;
        const heuristics = !stopOnLdBB && !stopOnED && !hramResult && !runFrames;
        let audioMin = Infinity, audioMax = -Infinity;
        if (audioProbe) {
            const orig = apu.queueSample;
            apu.queueSample = function () {
                if (cycles >= limit - CYCLES_PER_FRAME) {
                    const div = this.accumCount > 0 ? this.accumCount : 1;
                    const s = [this.accum1 / div, this.accum2 / div, this.accum3 / div, this.accum4 / div];
                    let l = 0, r = 0;
                    for (let i = 0; i < 4; i++) { if (this.leftMask & (1 << i)) l += s[i]; if (this.rightMask & (1 << i)) r += s[i]; }
                    const v = l * 1000 + r; // any change of either side moves this value
                    if (v < audioMin) audioMin = v;
                    if (v > audioMax) audioMax = v;
                }
                return orig.call(this);
            };
        }
        const extra = () => ({ cgbMode: !!mmu.cgbMode, ...(captureFrame ? { frame: ppu.frameBuffer.data.slice() } : {}) });

        const setVerdict = (status, detail) => { verdict = { status, detail }; verdictAt = cycles; };

        while (cycles < limit) {
            while (nextInput < script.length && cycles >= script[nextInput][0] * CYCLES_PER_FRAME) {
                const [, button, pressed] = script[nextInput++];
                io.setButton(button, pressed, 'script');
            }
            if (!heuristics) {
                if (hramResult) {
                    const v = mmu.hram[2];
                    if (v === 0x01 || v === 0xFF) {
                        const frames = Math.round(cycles / CYCLES_PER_FRAME);
                        return { status: v === 0x01 ? 'pass' : 'fail', detail: `FF82=${hex2(v)} FF80=${hex2(mmu.hram[0])} FF81=${hex2(mmu.hram[1])}`, frames, serial: '' };
                    }
                } else if (stopOnED && mmu.readByte(cpu.pc) === 0xED) {
                    const regs = `B=${hex2(cpu.b)} C=${hex2(cpu.c)} D=${hex2(cpu.d)} E=${hex2(cpu.e)} H=${hex2(cpu.h)} L=${hex2(cpu.l)}`;
                    const frames = Math.round(cycles / CYCLES_PER_FRAME);
                    return { status: fib(cpu) ? 'pass' : 'fail', detail: `0xED at ${frames} frames: ${regs}`, frames, serial: serial.trim() };
                } else if (stopOnLdBB && mmu.readByte(cpu.pc) === 0x40) {
                    const regs = `B=${hex2(cpu.b)} C=${hex2(cpu.c)} D=${hex2(cpu.d)} E=${hex2(cpu.e)} H=${hex2(cpu.h)} L=${hex2(cpu.l)}`;
                    const frames = Math.round(cycles / CYCLES_PER_FRAME);
                    return { status: fib(cpu) ? 'pass' : 'fail', detail: `LD B,B at ${frames} frames: ${regs}`, frames, serial: serial.trim(), ...extra() };
                }
            } else if (verdict) {
                if (cycles - verdictAt > GRACE_CYCLES) break;
            } else {
                // Mooneye: LD B,B with Fibonacci (pass) or 0x42 (fail) in the registers.
                if (cpu.b === 3 && cpu.c === 5 && cpu.d === 8 && cpu.e === 13 && cpu.h === 21 && cpu.l === 34) {
                    if (mmu.readByte(cpu.pc) === 0x40) { setVerdict('pass', 'mooneye: Fibonacci registers'); break; }
                } else if (cpu.b === 0x42 && cpu.c === 0x42 && cpu.d === 0x42 && cpu.e === 0x42 && cpu.h === 0x42 && cpu.l === 0x42) {
                    if (mmu.readByte(cpu.pc) === 0x40) { setVerdict('fail', 'mooneye: 0x42 registers'); break; }
                }
                // Blargg serial output
                if (serial.length && /Passed|Failed/.test(serial)) {
                    setVerdict(/Failed/.test(serial) ? 'fail' : 'pass', '');
                }
                // Blargg screen text (ROMs that only draw their result, e.g. halt_bug)
                if (!verdict && cycles >= nextScreenPoll) {
                    nextScreenPoll = cycles + 20 * CYCLES_PER_FRAME;
                    const t = screenText(mmu.vram);
                    if (/(Passed|Failed)/.test(t)) setVerdict(/Failed/.test(t) ? 'fail' : 'pass', 'screen: ' + t);
                }
                // Blargg cartridge-RAM protocol (polled, ~every frame)
                if (!verdict && cycles >= nextBlarggPoll) {
                    nextBlarggPoll = cycles + CYCLES_PER_FRAME;
                    const r = mmu.eram;
                    if (r && r.length > 4 && r[1] === 0xDE && r[2] === 0xB0 && r[3] === 0x61 && r[0] !== 0x80) {
                        let end = 4;
                        while (end < r.length && r[end] !== 0) end++;
                        const text = asciiText(r.subarray(4, end));
                        setVerdict(r[0] === 0 ? 'pass' : 'fail', `blargg ram status ${r[0].toString(16).padStart(2, '0')}\n${text}`);
                    }
                }
            }
            const c = cpu.step(); // peripherals are already advanced by the CPU
            const sys = io.doubleSpeed ? (c >> 1) : c;
            ppu.frameComplete = false;
            cycles += sys;
        }

        const frames = Math.round(cycles / CYCLES_PER_FRAME);
        const text = serial.replace(/\r/g, '').trim();
        if (verdict) {
            // Prefer the cartridge-RAM text (Blargg), else serial output, else the mooneye note.
            const detail = verdict.detail.startsWith('blargg ram') || verdict.detail.startsWith('screen:') || verdict.detail.startsWith('mooneye') ? verdict.detail : (text || verdict.detail || 'ok');
            return { status: verdict.status, detail, frames, serial: text };
        }
        if (runFrames) return { status: 'done', detail: `ran ${runFrames} frames`, frames, serial: text, ...(audioProbe ? { audioActive: audioMax - audioMin > 1e-6 } : {}), ...extra() };
        if (hramResult) return { status: 'timeout', detail: `FF82=${hex2(mmu.hram[2])} after ${maxFrames} frames`, frames, serial: text };
        if (!heuristics) return { status: 'timeout', detail: text || `no ${stopOnED ? '0xED' : 'LD B,B'} after ${maxFrames} frames`, frames, serial: text, ...extra() };
        return { status: 'timeout', detail: text || `no verdict after ${maxFrames} frames`, frames, serial: text };
    } catch (e) {
        return { status: 'crash', detail: (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : String(e)), frames: Math.round(cycles / CYCLES_PER_FRAME), serial: serial.trim() };
    } finally {
        console.log = savedLog; console.warn = savedWarn; console.info = savedInfo;
    }
}

// ---- test cases + worker pool ---------------------------------------------------------------------------
// A case is a plain (structured-cloneable) object { key, file, opts, ... } plus at most one verdict rule:
//   ref + refMap?   the final frame must equal this reference PNG (tests/screenshot.mjs colour convention)
//   gref            the final frame must equal this Gambatte reference PNG (Gambatte colour formulae, top 5 bits)
//                   (grefInvert: its complement, see compareFrameGambatte)
//   hex             Gambatte "_out<hex>": the top-left 8x8 tiles must show this hex string
//   audio           Gambatte "_outaudio0/1": 0 = APU output constant during the last frame, 1 = not constant
// and otherwise the runRom verdict (Fibonacci registers / Blargg protocol / GBMicrotest FF82) decides.
export async function runCase(c) {
    const { compareFrame, compareFrameGambatte, frameShowsHex } = await import('./screenshot.mjs');
    let r = await runRom(c.file, c.opts);
    const done = (status, detail) => { r = { ...r, status, detail }; };
    if (c.ref && r.frame) {
        const { diff, total } = compareFrame(r.frame, r.cgbMode, c.ref, c.refMap ? new Map(c.refMap) : null);
        const where = r.status === 'timeout' ? `no LD B,B within ${c.opts.maxFrames} frames, ` : '';
        if (diff === 0) done('pass', `${where}screenshot matches`);
        else done(r.status === 'timeout' ? 'timeout' : 'fail', `${where}${diff} of ${total} pixels differ from ${path.basename(c.ref)}`);
    } else if (c.gref && r.frame) {
        const { diff, total } = compareFrameGambatte(r.frame, r.cgbMode, c.gref, !!c.grefInvert);
        done(diff === 0 ? 'pass' : 'fail', diff === 0 ? 'screenshot matches' : `${diff} of ${total} pixels differ from ${path.basename(c.gref)}`);
    } else if (c.hex !== undefined && r.frame) {
        const ok = frameShowsHex(r.frame, c.hex);
        done(ok ? 'pass' : 'fail', ok ? `shows ${c.hex}` : `screen does not show ${c.hex}`);
    } else if (c.audio !== undefined && r.audioActive !== undefined) {
        const ok = r.audioActive === (c.audio === 1);
        done(ok ? 'pass' : 'fail', `expected ${c.audio ? 'sound' : 'silence'}, APU output ${r.audioActive ? 'changed' : 'constant'}`);
    } else if ((c.ref || c.gref || c.hex !== undefined || c.audio !== undefined) && r.status !== 'crash') {
        done('fail', 'no result frame');
    }
    delete r.frame;
    return r;
}

/** Run all cases (in parallel on worker threads unless workers <= 1) and return the results in case order. */
export async function runCases(cases, { workers = 0, onResult = null } = {}) {
    const n = workers || Number(process.env.ROM_WORKERS) || Math.max(1, Math.min(os.availableParallelism() - 2, 16));
    const out = new Array(cases.length);
    if (n <= 1 || cases.length < 8) {
        for (let i = 0; i < cases.length; i++) { out[i] = await runCase(cases[i]); onResult?.(i, out[i]); }
        return out;
    }
    const BATCH = 6;
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(n, Math.ceil(cases.length / BATCH)) }, () => new Promise((resolve, reject) => {
        const w = new Worker(fileURLToPath(import.meta.url), { workerData: { romWorker: true } });
        const feed = () => {
            if (next >= cases.length) { w.terminate().then(resolve, resolve); return; }
            const from = next; next = Math.min(cases.length, next + BATCH);
            w.postMessage({ from, cases: cases.slice(from, next) });
        };
        w.on('message', ({ from, results }) => { results.forEach((r, k) => { out[from + k] = r; onResult?.(from + k, r); }); feed(); });
        w.on('error', reject);
        feed();
    })));
    return out;
}

if (!isMainThread && workerData && workerData.romWorker) {
    parentPort.on('message', async ({ from, cases }) => {
        const results = [];
        for (const c of cases) results.push(await runCase(c));
        parentPort.postMessage({ from, results });
    });
}
