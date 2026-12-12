// Headless emulation speed benchmark. Usage:
//   node tools/bench.mjs [romPath ...] [--frames N] [--model dmg|cgb] [--accuracy fast|accurate]
// Without ROM paths, runs the default test ROMs under tests/roms that exist.
// No dependencies. The machine is built the same way tests/rom-runner.mjs builds it (that
// module's runRom() owns its machine, so it cannot expose one for timing; importing it only
// installs the document/ImageData stubs the emulator modules need).
import '../tests/rom-runner.mjs';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const { CPU } = await import('../js/cpu.js');
const { MMU } = await import('../js/mmu.js');
const { PPU } = await import('../js/ppu.js');
const { APU } = await import('../js/apu.js');
const { IO } = await import('../js/io.js');
const { SGB } = await import('../js/sgb.js');

const CYCLES_PER_FRAME = 70224;   // 4194304 Hz / 59.7275 fps
const REAL_FPS = 59.73;
const WARMUP_FRAMES = 60;
const DEFAULT_FRAMES = 600;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_ROMS = [
    'tests/roms/dmg-acid2/dmg-acid2.gb',
    'tests/roms/cgb-acid2/cgb-acid2.gbc',
    'tests/roms/blargg/cpu_instrs/cpu_instrs.gb',
    'tests/roms/mealybug-tearoom-tests/ppu/m3_bgp_change.gb',
].map((p) => path.join(root, p));

function usage(msg) {
    console.error(`${msg}\nusage: node tools/bench.mjs [romPath ...] [--frames N] [--model dmg|cgb] [--accuracy fast|accurate]`);
    process.exit(2);
}

// ---- arguments ----
const args = process.argv.slice(2);
const roms = [];
let frames = DEFAULT_FRAMES, model = 'auto', accuracy = null;
for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--frames') {
        frames = Number(args[++i]);
        if (!Number.isInteger(frames) || frames < 1) usage('--frames needs a positive integer');
    } else if (a === '--model') {
        model = args[++i];
        if (model !== 'dmg' && model !== 'cgb') usage('--model must be dmg or cgb');
    } else if (a === '--accuracy') {
        accuracy = args[++i];
        if (accuracy !== 'fast' && accuracy !== 'accurate') usage('--accuracy must be fast or accurate');
    } else if (a.startsWith('--')) {
        usage(`unknown option ${a}`);
    } else {
        roms.push(path.resolve(a));
    }
}

let targets = roms;
if (targets.length === 0) {
    targets = DEFAULT_ROMS.filter((p) => existsSync(p));
    if (targets.length === 0) {
        console.log('No default test ROMs found under tests/roms; pass ROM paths explicitly.');
        process.exit(0);
    }
} else {
    for (const r of targets) if (!existsSync(r)) usage(`ROM not found: ${r}`);
}

// ---- machine ----
function buildMachine(romPath) {
    const mmu = new MMU(), cpu = new CPU(mmu), ppu = new PPU(mmu), apu = new APU();
    const sgb = new SGB(ppu), io = new IO(cpu, mmu, sgb);
    mmu.verbose = false;
    mmu.attachPPU(ppu); mmu.attachIO(io); mmu.attachAPU(apu);
    cpu.attachBus({ ppu, apu, io });
    mmu.loadRom(new Uint8Array(readFileSync(romPath)));
    if (model === 'dmg') mmu.cgbMode = mmu.cgbHardware = false;
    if (model === 'cgb') mmu.cgbHardware = true;
    const savedLog = console.log;
    console.log = () => {};   // cpu.reset() prints a status line
    try { cpu.reset(mmu.cgbHardware, mmu.cgbMode); } finally { console.log = savedLog; }
    ppu.reset(); apu.reset(); io.reset();
    return { cpu, ppu, io };
}

// Runs whole frames by emulated cycle count (works with the LCD off too).
function runFrames(m, n) {
    const { cpu, ppu, io } = m;
    for (let f = 0; f < n; f++) {
        let cycles = 0;
        while (cycles < CYCLES_PER_FRAME) {
            const c = cpu.step();
            ppu.frameComplete = false;
            cycles += io.doubleSpeed ? (c >> 1) : c;
        }
    }
}

// ---- run ----
const modeNote = model === 'auto' ? 'auto (header)' : model;
console.log(`model: ${modeNote}, frames: ${frames} (+${WARMUP_FRAMES} warm-up)`);
const results = [];
for (const romPath of targets) {
    const name = path.basename(romPath);
    const m = buildMachine(romPath);
    if (accuracy !== null) {
        if ('accuracy' in m.ppu) {
            m.ppu.accuracy = accuracy;
            console.log(`accuracy: ${accuracy} (PPU mode set)`);
        } else {
            console.log(`accuracy: flag ignored, PPU has no accuracy property`);
        }
    }
    runFrames(m, WARMUP_FRAMES);
    const t0 = performance.now();
    runFrames(m, frames);
    const ms = performance.now() - t0;
    const fps = frames * 1000 / ms;
    const speed = fps / REAL_FPS;
    results.push({ fps, speed, ms });
    console.log(`${name}, ${frames} frames, ${ms.toFixed(1)} ms, ${fps.toFixed(1)} fps, ${speed.toFixed(1)}x`);
}

const avgFps = results.reduce((s, r) => s + r.fps, 0) / results.length;
const avgSpeed = avgFps / REAL_FPS;
console.log(`average: ${avgFps.toFixed(1)} fps, ${avgSpeed.toFixed(1)}x over ${results.length} ROM(s)`);
process.exit(0);
