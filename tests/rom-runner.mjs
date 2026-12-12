// Headless ROM runner for test ROMs (Blargg, Mooneye). Used by tests/roms.test.mjs.
import { readFileSync } from 'node:fs';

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
 * @param {'auto'|'dmg'|'cgb'} [opts.model] 'auto' (default) lets the ROM header pick DMG/CGB; 'dmg' forces DMG mode;
 *   'cgb' = CGB hardware (DMG-header carts run in compatibility mode).
 * @param {boolean} [opts.stopOnLdBB] stop at the first LD B,B (opcode 0x40) breakpoint: status 'pass' when the
 *   registers hold the Fibonacci numbers, 'fail' otherwise (screenshot tests judge `frame` themselves).
 *   Disables the Blargg / Mooneye heuristics.
 * @param {number} [opts.runFrames] run exactly this many frames, then stop with status 'done' (no heuristics).
 * @param {boolean} [opts.captureFrame] return `frame`: a copy of the RGBA framebuffer when the run stops. DMG shades
 *   are rendered as 0xFF/0xAA/0x55/0x00 grey.
 * @param {Array<[number, string, boolean]>} [opts.inputs] joypad script: [frame, button, pressed] (button names as
 *   in IO.setButton: a b select start right left up down), applied when that frame begins.
 * @param {'wall'|'emulated'} [opts.clock] MBC3 RTC clock source: 'wall' (default, Date.now) or 'emulated'
 *   (derived from the emulated cycle count, deterministic).
 * @param {'C'|'D'} [opts.cgbRevision] CPU-CGB revision modelled by the PPU (ppu.cgbRevision): 'D' (default) or 'C'.
 * @param {'accurate'|'fast'} [opts.accuracy] PPU renderer (ppu.accuracy); default: env ROM_ACCURACY, else 'accurate'.
 * @returns {Promise<{status:'pass'|'fail'|'timeout'|'crash'|'break'|'done', detail:string, frames:number,
 *   serial:string, cgbMode?:boolean, frame?:Uint8Array}>}
 */
export async function runRom(romPath, {
    maxFrames = 3600, model = 'auto', stopOnLdBB = false, runFrames = 0, captureFrame = false, inputs = [], clock = 'wall',
    cgbRevision = 'D', accuracy = '',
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
        mmu.loadRom(new Uint8Array(readFileSync(romPath)));
        if (model === 'dmg') mmu.cgbMode = mmu.cgbHardware = false;
        // 'cgb': CGB hardware; a DMG-header cart then runs in compatibility mode (cgbMode stays false).
        if (model === 'cgb') mmu.cgbHardware = true;
        cpu.reset(mmu.cgbHardware, mmu.cgbMode); ppu.reset(); apu.reset(); io.reset();
        ppu.cgbRevision = cgbRevision;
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
        const heuristics = !stopOnLdBB && !runFrames;
        const extra = () => ({ cgbMode: !!mmu.cgbMode, ...(captureFrame ? { frame: ppu.frameBuffer.data.slice() } : {}) });

        const setVerdict = (status, detail) => { verdict = { status, detail }; verdictAt = cycles; };

        while (cycles < limit) {
            while (nextInput < script.length && cycles >= script[nextInput][0] * CYCLES_PER_FRAME) {
                const [, button, pressed] = script[nextInput++];
                io.setButton(button, pressed, 'script');
            }
            if (!heuristics) {
                if (stopOnLdBB && mmu.readByte(cpu.pc) === 0x40) {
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
        if (runFrames) return { status: 'done', detail: `ran ${runFrames} frames`, frames, serial: text, ...extra() };
        if (!heuristics) return { status: 'timeout', detail: text || `no LD B,B after ${maxFrames} frames`, frames, serial: text, ...extra() };
        return { status: 'timeout', detail: text || `no verdict after ${maxFrames} frames`, frames, serial: text };
    } catch (e) {
        return { status: 'crash', detail: (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : String(e)), frames: Math.round(cycles / CYCLES_PER_FRAME), serial: serial.trim() };
    } finally {
        console.log = savedLog; console.warn = savedWarn; console.info = savedInfo;
    }
}
