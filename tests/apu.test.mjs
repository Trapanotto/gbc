import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APU } from '../js/apu.js';

// Build an APU powered on via the FF26 register, as the CPU would.
function powerOn() {
    const apu = new APU();
    apu.writeByte(0xFF26, 0x80);
    return apu;
}

describe('power off (NR52 / 0xFF26)', () => {
    test('power off clears registers, channels and routing and stays off', () => {
        const apu = powerOn();
        apu.writeByte(0xFF24, 0x77);
        apu.writeByte(0xFF25, 0xFF);
        apu.writeByte(0xFF12, 0xF0);
        apu.writeByte(0xFF14, 0x80); // trigger CH1
        assert.equal(apu.ch1.enabled, true);

        apu.writeByte(0xFF26, 0x00);

        assert.equal(apu.enabled, false);
        assert.equal(apu.readByte(0xFF26) & 0x80, 0);
        assert.equal(apu.nr12, 0);
        assert.equal(apu.nr50, 0);
        assert.equal(apu.nr51, 0);
        assert.equal(apu.ch1.enabled, false);
        assert.deepEqual(apu.leftEn, [false, false, false, false]);
        assert.deepEqual(apu.rightEn, [false, false, false, false]);
    });

    test('register writes are ignored while powered off', () => {
        const apu = powerOn();
        apu.writeByte(0xFF26, 0x00);
        apu.writeByte(0xFF12, 0xF0);
        assert.equal(apu.nr12, 0);
        assert.equal(apu.ch1.dacEnabled, false);
    });

    test('wave RAM survives power off', () => {
        const apu = powerOn();
        apu.writeByte(0xFF30, 0xAB);
        apu.writeByte(0xFF26, 0x00);
        assert.equal(apu.ch3.waveRam[0], 0xAB);
        assert.equal(apu.readByte(0xFF30), 0xAB);
    });

    test('sample clock keeps running while powered off, producing silence', () => {
        const apu = powerOn();
        apu.writeByte(0xFF26, 0x00);
        const before = apu.count;

        // 0.1 s of GB time at 4194304 Hz
        apu.step(419430);

        const produced = apu.count - before;
        assert.ok(Math.abs(produced - 4410) <= 1, `produced ${produced} samples`);
        for (let i = 0; i < apu.head; i++) {
            assert.equal(apu.ringBuffer[i], 0, `sample ${i} is not silent`);
        }
    });

    test('power on after power off re-enables the APU', () => {
        const apu = powerOn();
        apu.writeByte(0xFF26, 0x00);
        apu.writeByte(0xFF26, 0x80);
        assert.equal(apu.enabled, true);
        assert.equal(apu.readByte(0xFF26) & 0x80, 0x80);
    });
});

describe('length counter reload on trigger', () => {
    test('pulse channels reload length 64 when it is zero', () => {
        const apu = powerOn();
        apu.writeByte(0xFF12, 0xF0);
        apu.ch1.len = 0;
        apu.writeByte(0xFF14, 0x80);
        assert.equal(apu.ch1.len, 64);

        apu.writeByte(0xFF17, 0xF0);
        apu.ch2.len = 0;
        apu.writeByte(0xFF19, 0x80);
        assert.equal(apu.ch2.len, 64);
    });

    test('wave channel reloads length 256 when it is zero', () => {
        const apu = powerOn();
        apu.writeByte(0xFF1A, 0x80);
        apu.ch3.len = 0;
        apu.writeByte(0xFF1E, 0x80);
        assert.equal(apu.ch3.len, 256);
    });

    test('noise channel reloads length 64 when it is zero', () => {
        const apu = powerOn();
        apu.writeByte(0xFF21, 0xF0);
        apu.ch4.len = 0;
        apu.writeByte(0xFF23, 0x80);
        assert.equal(apu.ch4.len, 64);
    });
});

describe('DAC check on trigger', () => {
    test('channels whose DAC is off stay disabled when triggered', () => {
        const apu = powerOn();
        apu.writeByte(0xFF12, 0x00); apu.writeByte(0xFF14, 0x80);
        apu.writeByte(0xFF17, 0x00); apu.writeByte(0xFF19, 0x80);
        apu.writeByte(0xFF1A, 0x00); apu.writeByte(0xFF1E, 0x80);
        apu.writeByte(0xFF21, 0x00); apu.writeByte(0xFF23, 0x80);

        assert.equal(apu.ch1.enabled, false);
        assert.equal(apu.ch2.enabled, false);
        assert.equal(apu.ch3.enabled, false);
        assert.equal(apu.ch4.enabled, false);
    });

    test('channels whose DAC is on are enabled when triggered', () => {
        const apu = powerOn();
        apu.writeByte(0xFF12, 0xF0); apu.writeByte(0xFF14, 0x80);
        apu.writeByte(0xFF17, 0xF0); apu.writeByte(0xFF19, 0x80);
        apu.writeByte(0xFF1A, 0x80); apu.writeByte(0xFF1E, 0x80);
        apu.writeByte(0xFF21, 0xF0); apu.writeByte(0xFF23, 0x80);

        assert.equal(apu.ch1.enabled, true);
        assert.equal(apu.ch2.enabled, true);
        assert.equal(apu.ch3.enabled, true);
        assert.equal(apu.ch4.enabled, true);
    });
});

describe('noise channel period', () => {
    test('counter increment period for divisor codes 0..7', () => {
        const apu = powerOn();
        const base = [4, 8, 16, 24, 32, 40, 48, 56];
        for (let code = 0; code < 8; code++) {
            apu.writeByte(0xFF22, code);
            assert.equal(apu.ch4.getStage1(), base[code], `code ${code}`);
        }
    });

    test('LFSR clocks every period (8*divisor << shift) once running', () => {
        const apu = powerOn();
        apu.writeByte(0xFF21, 0xF0);
        apu.writeByte(0xFF22, (2 << 4) | 5); // 80 << 2 = 320 cycles per LFSR clock
        apu.writeByte(0xFF23, 0x80);
        const ch4 = apu.ch4;
        ch4.step(64); // start delay and first counter increments
        let clocks = 0;
        let last = ch4.lfsr;
        for (let i = 0; i < 320 * 8; i++) {
            ch4.step(1);
            if (ch4.lfsr !== last) { clocks++; last = ch4.lfsr; }
        }
        assert.ok(clocks >= 7 && clocks <= 9, `clocks ${clocks}`);
    });

    test('a trigger resets the LFSR and the counter', () => {
        const apu = powerOn();
        apu.writeByte(0xFF21, 0xF0);
        apu.writeByte(0xFF22, 0x00);
        apu.writeByte(0xFF23, 0x80);
        apu.ch4.step(200);
        assert.notEqual(apu.ch4.lfsr, 0x7FFF);
        apu.writeByte(0xFF23, 0x80);
        assert.equal(apu.ch4.lfsr, 0x7FFF);
        assert.equal(apu.ch4.counter, 0);
    });
});

describe('noise NR43 write on a running channel', () => {
    test('selecting a counter bit that is high does not step the LFSR at once', () => {
        const apu = powerOn();
        const ch4 = apu.ch4;
        apu.writeByte(0xFF21, 0xF0);
        apu.writeByte(0xFF22, 0x00);
        apu.writeByte(0xFF23, 0x80);
        ch4.step(100);
        ch4.counter = 0x0F; // bits 0..3 high
        ch4.prevBit = 1;
        const lfsr = ch4.lfsr;
        apu.writeByte(0xFF22, 0x30); // shift 3: bit 3 is high, bit 0 was high
        assert.equal(ch4.lfsr, lfsr);
        ch4.counter = 0x07; ch4.prevBit = 1;
        apu.writeByte(0xFF22, 0x40); // shift 4: low bit; relatching must not produce an edge later
        assert.equal(ch4.lfsr, lfsr);
    });

    test('a write on the tick cycle restarts the divider with the new period plus alignment offset', () => {
        const apu = powerOn();
        const ch4 = apu.ch4;
        ch4.running = true; ch4.enabled = true;
        ch4.timer = ch4.getStage1(); // just ticked
        apu.clk = 0; // (clk >> 1) & 3 = 0 -> offset 2 units = 4 cycles
        apu.writeByte(0xFF22, 0x02);
        assert.equal(ch4.timer, 16 + 4);
        ch4.timer = 3; // mid-countdown: the running countdown is kept
        apu.writeByte(0xFF22, 0x03);
        assert.equal(ch4.timer, 3);
        ch4.timer = ch4.getStage1();
        apu.clk = 4; // alignment 2 -> offset 0
        apu.writeByte(0xFF22, 0x02);
        assert.equal(ch4.timer, 16);
    });

    test('the restarted divider ticks on the same 8-cycle grid (clk = 4 mod 8) as stage 1 after a trigger', () => {
        for (const code of [1, 2, 3, 5, 7]) {
            for (let clk = 0; clk < 16; clk += 2) {   // a CPU access lands on an even APU cycle
                const apu = powerOn();
                const ch4 = apu.ch4;
                apu.writeByte(0xFF21, 0xF0);
                apu.writeByte(0xFF22, 0x01);
                apu.writeByte(0xFF23, 0x80);
                ch4.running = true;
                ch4.timer = ch4.getStage1();          // the counter ticked in this very cycle
                apu.clk = clk;
                apu.writeByte(0xFF22, code);
                const firstTick = clk + ch4.timer;
                assert.equal(firstTick & 7, 4, `code ${code} clk ${clk}`);
                assert.ok(ch4.timer >= code * 8 && ch4.timer < code * 8 + 8);
                // a trigger at the same clk starts stage 1 on the same grid
                apu.writeByte(0xFF23, 0x80);
                assert.equal((clk + ch4.armTimer) & 7, 4);
            }
        }
    });
});

describe('frame sequencer follows the system counter (DIV bit 4, bit 5 in double speed)', () => {
    test('fsTimer == (divCounter >> doubleSpeed) & 0x1FFF through DIV writes, a speed switch and STOP', async () => {
        const { CPU } = await import('../js/cpu.js');
        const { MMU } = await import('../js/mmu.js');
        const { IO } = await import('../js/io.js');
        const rom = new Uint8Array(0x8000);
        rom[0x143] = 0x80; // CGB cartridge
        // 0150: LD A,1; LDH (4D),A; NOP x k; LDH (04),A; STOP; NOP...; LDH (04),A; STOP (no switch); JR $
        const code = [0x3E, 0x01, 0xE0, 0x4D, ...new Array(300).fill(0), 0xE0, 0x04, ...new Array(77).fill(0),
            0x10, 0x00, ...new Array(500).fill(0), 0xE0, 0x04, ...new Array(33).fill(0), 0x10, 0x00, 0x18, 0xFE];
        rom.set([0xC3, 0x50, 0x01], 0x100);
        rom.set(code, 0x150);
        const mmu = new MMU(); mmu.verbose = false;
        const apu = new APU();
        const cpu = new CPU(mmu);
        const io = new IO(cpu, mmu, null);
        mmu.attachIO(io); mmu.attachAPU(apu);
        cpu.attachBus({ ppu: { step() {}, tick() {}, oamBug() {} }, apu, io });
        mmu.loadRom(rom);
        const log = console.log; console.log = () => {};
        try { cpu.reset(true, true); } finally { console.log = log; }
        apu.reset(); io.reset();
        const check = (where) => {
            cpu.flushApu();
            const ds = io.doubleSpeed ? 1 : 0;
            assert.equal(apu.fsTimer, (io.divCounter >> ds) & 0x1FFF, where);
        };
        let switched = false;
        for (let i = 0; i < 4000 && cpu.pc !== 0x150 + code.length - 2; i++) {
            cpu.step();
            if (io.doubleSpeed) switched = true;
            check(`step ${i} pc ${cpu.pc.toString(16)}`);
        }
        assert.ok(switched);
        assert.equal(cpu.pc, 0x150 + code.length - 2);
    });
});

describe('noise 7-bit LFSR', () => {
    test('7-bit mode repeats its low 7 bits every 127 clocks', () => {
        const apu = powerOn();
        apu.writeByte(0xFF22, 0x09); // shift 0, 7-bit, divisor code 1 -> period 16
        apu.writeByte(0xFF21, 0xF0);
        apu.writeByte(0xFF23, 0x80);
        const ch4 = apu.ch4;
        ch4.step(64); // let the start delay pass
        const start = ch4.lfsr & 0x7F;

        const repeats = [];
        for (let i = 1; i <= 127; i++) {
            // advance until the next LFSR clock
            const before = ch4.lfsr;
            for (let n = 0; n < 64 && ch4.lfsr === before; n++) ch4.step(1);
            if ((ch4.lfsr & 0x7F) === start) repeats.push(i);
        }
        assert.deepEqual(repeats, [127]);
    });
});

describe('output range', () => {
    test('noise output stays within [-1, 1] and is audible', () => {
        const apu = powerOn();
        apu.writeByte(0xFF24, 0x77);
        apu.writeByte(0xFF25, 0xFF);
        apu.writeByte(0xFF21, 0xF0);
        apu.writeByte(0xFF23, 0x80);

        for (let i = 0; i < 10000; i++) apu.step(4);

        let min = Infinity, max = -Infinity, nonZero = 0;
        for (let i = 0; i < apu.head; i++) {
            const v = apu.ringBuffer[i];
            if (v !== 0) nonZero++;
            if (v < min) min = v;
            if (v > max) max = v;
        }
        assert.ok(min >= -1 && max <= 1, `range [${min}, ${max}]`);
        assert.ok(nonZero > 0, 'no audible samples generated');
    });
});

describe('init() outside a browser', () => {
    test('returns silently when window or AudioContext is missing', () => {
        assert.equal(typeof window, 'undefined');
        const apu = new APU();
        assert.doesNotThrow(() => apu.init());
        assert.equal(apu.ctx, null);
    });
});

describe('savestates', () => {
    test('save/load round-trips leftEn and rightEn', () => {
        const a = powerOn();
        a.writeByte(0xFF25, 0x91);
        const data = JSON.parse(JSON.stringify(a.save()));
        assert.deepEqual(data.leftEn, [true, false, false, true]);
        assert.deepEqual(data.rightEn, [true, false, false, false]);

        const b = new APU();
        b.load(data);
        assert.deepEqual(b.leftEn, [true, false, false, true]);
        assert.deepEqual(b.rightEn, [true, false, false, false]);
    });

    test('load() accepts old savestates without leftEn/rightEn by using NR51', () => {
        const a = powerOn();
        a.writeByte(0xFF25, 0x91);
        const data = a.save();
        delete data.leftEn;
        delete data.rightEn;

        const b = new APU();
        b.load(data);
        assert.deepEqual(b.leftEn, [true, false, false, true]);
        assert.deepEqual(b.rightEn, [true, false, false, false]);
    });
});

// ---------------------------------------------------------------------------
// Output pipeline: wave RAM, speed, rate control, flush, batching, worklet
// ---------------------------------------------------------------------------

function mockPort() {
    return {
        msgs: [],
        onmessage: null,
        postMessage(msg, transfer) { this.msgs.push({ msg, transfer }); }
    };
}

describe('wave RAM while powered off', () => {
    test('wave RAM remains writable with the APU off', () => {
        const apu = powerOn();
        apu.writeByte(0xFF26, 0x00);
        apu.writeByte(0xFF35, 0x5A);
        assert.equal(apu.readByte(0xFF35), 0x5A);
        assert.equal(apu.ch3.waveRam[5], 0x5A);
        // ...but other registers are still ignored
        apu.writeByte(0xFF12, 0xF0);
        assert.equal(apu.nr12, 0);
    });
});

describe('setSpeed (turbo)', () => {
    test('setSpeed(3) emits one sample per 3x the cycles, i.e. real-time output', () => {
        const b = powerOn();
        b.setSpeed(3);
        const cycles = 4194304; // one emulated second
        const c1 = powerOn();
        const c3 = powerOn(); c3.setSpeed(3);
        let n1 = 0, n3 = 0;
        for (let i = 0; i < cycles; i += 4) {
            c1.step(4); c3.step(4);
            if (c1.count > 4000) { n1 += c1.count; c1.count = 0; c1.head = c1.tail = 0; }
            if (c3.count > 4000) { n3 += c3.count; c3.count = 0; c3.head = c3.tail = 0; }
        }
        n1 += c1.count; n3 += c3.count;
        assert.ok(Math.abs(n1 - 44100) <= 2, `speed 1: ${n1}`);
        assert.ok(Math.abs(n3 - 44100 / 3) <= 2, `speed 3: ${n3}`);
        assert.equal(b.cyclesPerSample * 3, b.sampleInterval);
    });

    test('changing speed flushes, same speed does not', () => {
        const apu = powerOn();
        apu.step(40000);
        assert.ok(apu.count > 0);
        apu.setSpeed(1);
        assert.ok(apu.count > 0);
        apu.setSpeed(3);
        assert.equal(apu.count, 0);
        apu.setSpeed(1);
        assert.equal(apu.speed, 1);
    });
});

describe('dynamic rate control', () => {
    test('low fill speeds production up, high fill slows it down, within +-0.5 %', () => {
        const apu = powerOn();
        const base = apu.baseCyclesPerSample;
        const target = apu.targetFrames;

        for (let i = 0; i < 200; i++) apu.updateRate(0);
        assert.ok(apu.cyclesPerSample < base, 'low fill should shorten the interval');
        assert.ok(apu.cyclesPerSample >= base * 0.995 - 1e-9);
        assert.ok(Math.abs(apu.cyclesPerSample / base - 1) <= 0.005 + 1e-12);

        for (let i = 0; i < 200; i++) apu.updateRate(target * 10);
        assert.ok(apu.cyclesPerSample > base, 'high fill should lengthen the interval');
        assert.ok(apu.cyclesPerSample <= base * 1.005 + 1e-9);

        for (let i = 0; i < 500; i++) apu.updateRate(target);
        assert.ok(Math.abs(apu.cyclesPerSample / base - 1) < 1e-4, 'converges to nominal at target');
    });

    test('controller responds to fill reports from the worklet port', () => {
        const apu = powerOn();
        const port = mockPort();
        apu.attachPort(port);
        const base = apu.baseCyclesPerSample;
        for (let i = 0; i < 50; i++) port.onmessage({ data: { type: 'fill', frames: 100, underruns: 0 } });
        assert.ok(apu.cyclesPerSample < base);
        for (let i = 0; i < 50; i++) port.onmessage({ data: { type: 'fill', frames: 7000, underruns: 0 } });
        assert.ok(apu.cyclesPerSample > base);
    });

    test('ScriptProcessor fallback feeds ring count into the controller', () => {
        const apu = powerOn();
        apu.step(4194304 / 10);
        const out = { outputBuffer: { getChannelData: () => new Float32Array(256) } };
        const before = apu.cyclesPerSample;
        apu.fillBuffer(out); // ~4000 frames left -> above target 
        assert.ok(apu.cyclesPerSample >= before);
    });
});

describe('flush', () => {
    test('empties the buffer and resets the controller; reset() and load() flush', () => {
        const apu = powerOn();
        apu.step(100000);
        for (let i = 0; i < 30; i++) apu.updateRate(0);
        assert.ok(apu.count > 0 && apu.rateAdj !== 0);
        apu.flush();
        assert.equal(apu.count, 0);
        assert.equal(apu.head, 0);
        assert.equal(apu.tail, 0);
        assert.equal(apu.rateAdj, 0);
        assert.equal(apu.cyclesPerSample, apu.baseCyclesPerSample);

        apu.step(100000);
        apu.reset();
        assert.equal(apu.count, 0);

        const snap = apu.save();
        apu.step(100000);
        apu.load(snap);
        assert.equal(apu.count, 0);
    });

    test('flush tells the worklet to flush and discards the partial batch', () => {
        const apu = powerOn();
        const port = mockPort();
        apu.attachPort(port);
        port.msgs.length = 0;
        apu.step(20000); // < 512 frames
        assert.ok(apu.batchLen > 0);
        apu.flush();
        assert.equal(apu.batchLen, 0);
        assert.deepEqual(port.msgs.map(m => m.msg.type), ['flush']);
    });
});

describe('batching to a worklet port', () => {
    test('posts complete interleaved 512-frame chunks with transferred buffers', () => {
        const apu = powerOn();
        apu.writeByte(0xFF24, 0x77);
        apu.writeByte(0xFF25, 0xFF);
        apu.writeByte(0xFF21, 0xF0);
        apu.writeByte(0xFF23, 0x80);
        const port = mockPort();
        apu.attachPort(port);
        port.msgs.length = 0;

        const cycles = Math.ceil(apu.cyclesPerSample * 512 * 3.5);
        for (let i = 0; i < cycles; i += 4) apu.step(4);

        const sample = port.msgs.filter(m => m.msg.type === 'samples');
        assert.equal(sample.length, 3);
        for (const { msg, transfer } of sample) {
            assert.ok(msg.data instanceof Float32Array);
            assert.equal(msg.data.length, 1024);
            assert.equal(transfer[0], msg.data.buffer);
        }
        assert.equal(apu.count, 0, 'internal ring is unused in worklet mode');
        assert.ok(sample.some(m => m.msg.data.some(v => v !== 0)), 'audible data');
    });

    test('samples are discarded while the worklet is still loading', () => {
        const apu = powerOn();
        apu.mode = 'pending';
        apu.step(100000);
        assert.equal(apu.count, 0);
        assert.equal(apu.batchLen, 0);
    });
});

describe('audio worklet processor', () => {
    const src = readFileSync(new URL('../js/audio-worklet.js', import.meta.url), 'utf8');
    let registered = null;
    class FakeProcessor { constructor() { this.port = { posted: [], postMessage(m) { this.posted.push(m); } }; } }
    const mod = new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate',
        src + '\nreturn { GBAudioRing, GBAudioProcessor };')(
        FakeProcessor, (name, cls) => { registered = { name, cls }; }, 48000);

    const chunk = (frames, v) => { const d = new Float32Array(frames * 2); d.fill(v); return d; };

    test('registers as gb-audio', () => {
        assert.equal(registered.name, 'gb-audio');
        assert.equal(registered.cls, mod.GBAudioProcessor);
    });

    test('plays buffered samples in order once primed', () => {
        const ring = new mod.GBAudioRing(64, 8);
        const d = new Float32Array(32);
        for (let i = 0; i < 16; i++) { d[2 * i] = i + 1; d[2 * i + 1] = -(i + 1); }
        ring.fadeFrames = 1; // no fade ramp, to read raw values
        ring.push(d);
        const l = new Float32Array(16), r = new Float32Array(16);
        ring.render(l, r, 16);
        assert.deepEqual(Array.from(l), Array.from({ length: 16 }, (_, i) => i + 1));
        assert.deepEqual(Array.from(r), Array.from({ length: 16 }, (_, i) => -(i + 1)));
        assert.equal(ring.count, 0);
    });

    test('underrun fades the last sample to silence, then waits for re-prime', () => {
        const ring = new mod.GBAudioRing(256, 16);
        ring.push(chunk(32, 1));
        const l = new Float32Array(128), r = new Float32Array(128);
        ring.render(l, r, 128); // 32 real frames then underrun
        assert.equal(ring.underruns, 1);
        assert.ok(l[31] > 0.4, 'sample before the gap is non-zero');
        assert.ok(l[40] > 0 && l[40] < l[31], 'fading, not cut');
        for (let i = 1; i < 128; i++) assert.ok(Math.abs(l[i] - l[i - 1]) <= 1 / 64 + 1e-6, `step at ${i}`);
        assert.equal(l[127], 0);

        ring.push(chunk(8, 1)); // below prime threshold: stays silent
        ring.render(l, r, 16);
        assert.equal(l[15], 0);
        ring.push(chunk(128, 1)); // primed -> plays
        ring.render(l, r, 64);
        assert.ok(l[63] > 0.9);
        assert.equal(ring.underruns, 1);
    });

    test('overflow drops the oldest frames and keeps the newest', () => {
        const ring = new mod.GBAudioRing(16, 1);
        ring.fadeFrames = 1;
        ring.push(chunk(12, 1));
        ring.push(chunk(8, 2));
        assert.equal(ring.count, 16);
        assert.equal(ring.overflows, 4);
        const l = new Float32Array(16), r = new Float32Array(16);
        ring.render(l, r, 16);
        assert.deepEqual(Array.from(l), [...Array(8).fill(1), ...Array(8).fill(2)]);
    });

    test('processor handles messages, outputs 128-frame quanta, reports fill every ~20 ms', () => {
        const p = new mod.GBAudioProcessor();
        p.ring.fadeFrames = 1;
        p.port.onmessage({ data: { type: 'samples', data: chunk(2000, 0.5) } });
        const outs = [[new Float32Array(128), new Float32Array(128)]];
        let reports = [];
        for (let q = 0; q < 8; q++) {
            assert.equal(p.process([], outs), true);
            reports = p.port.posted.filter(m => m.type === 'fill');
        }
        assert.equal(outs[0][0][127], 0.5);
        assert.equal(outs[0][1][127], 0.5);
        // 20 ms @ 48 kHz = 960 frames = 7.5 quanta -> exactly one report after 8
        assert.equal(reports.length, 1);
        assert.equal(reports[0].frames, 2000 - 8 * 128);

        p.port.onmessage({ data: { type: 'flush' } });
        assert.equal(p.ring.count, 0);
    });
});

// ---------------------------------------------------------------------------
// Register-level hardware behaviour (blargg dmg_sound / cgb_sound, Pan Docs)
// ---------------------------------------------------------------------------

function powerOnModel(cgb) {
    const apu = new APU();
    apu.cgbMode = cgb;
    apu.writeByte(0xFF26, 0x80);
    return apu;
}
const FS = 8192; // cycles per frame sequencer step

describe('frame sequencer', () => {
    test('keeps its DIV-aligned phase while powered off; power on restarts at step 0', () => {
        const apu = powerOn();
        apu.step(FS * 3 + 100);
        assert.equal(apu.fsStep, 3);
        apu.writeByte(0xFF26, 0x00);
        apu.step(FS * 2 + 50); // timer keeps running, no steps are clocked
        assert.equal(apu.fsTimer, 150);
        apu.writeByte(0xFF26, 0x80);
        assert.equal(apu.fsStep, 0);
        assert.equal(apu.fsTimer, 150);
        apu.step(FS - 150);
        assert.equal(apu.fsStep, 1);
    });
});

describe('extra length clocking (NRx4)', () => {
    test('enabling length when the next step does not clock length clocks it once', () => {
        const apu = powerOn();
        apu.writeByte(0xFF17, 0x08);
        apu.writeByte(0xFF16, 64 - 10);   // length 10
        apu.step(FS);                     // next step (1) does not clock length
        apu.writeByte(0xFF19, 0x40);
        assert.equal(apu.ch2.len, 9);
        apu.writeByte(0xFF19, 0x40);      // enabled -> enabled: no clock
        apu.writeByte(0xFF19, 0x00);      // enabled -> disabled: no clock
        assert.equal(apu.ch2.len, 9);
    });

    test('no extra clock when the next step clocks length', () => {
        const apu = powerOn();            // next step is 0
        apu.writeByte(0xFF16, 64 - 10);
        apu.writeByte(0xFF19, 0x40);
        assert.equal(apu.ch2.len, 10);
    });

    test('extra clock reaching zero disables the channel unless triggering', () => {
        const apu = powerOn();
        apu.writeByte(0xFF17, 0x08);
        apu.writeByte(0xFF19, 0x80);
        assert.equal(apu.ch2.enabled, true);
        apu.writeByte(0xFF16, 63);        // length 1
        apu.step(FS);
        apu.writeByte(0xFF19, 0x40);
        assert.equal(apu.ch2.len, 0);
        assert.equal(apu.ch2.enabled, false);
        assert.equal(apu.readByte(0xFF26) & 2, 0);
    });

    test('trigger with expired length loads max, or max-1 with length enabled in that half', () => {
        const apu = powerOn();
        apu.writeByte(0xFF17, 0x08);
        apu.writeByte(0xFF1A, 0x80);
        apu.step(FS);
        apu.writeByte(0xFF16, 63);        // length 1
        apu.writeByte(0xFF19, 0xC0);      // enable clocks it to 0, trigger reloads 64-1
        assert.equal(apu.ch2.len, 63);
        assert.equal(apu.ch2.enabled, true);
        apu.ch3.len = 0;
        apu.writeByte(0xFF1E, 0xC0);
        assert.equal(apu.ch3.len, 255);
        apu.ch3.len = 0;
        apu.writeByte(0xFF1E, 0x80);      // length disabled: full reload
        assert.equal(apu.ch3.len, 256);
    });

    test('a disabled DAC does not stop the length effects of a trigger', () => {
        const apu = powerOn();
        apu.writeByte(0xFF17, 0x00);      // DAC off
        apu.ch2.len = 0;
        apu.writeByte(0xFF19, 0x80);
        assert.equal(apu.ch2.enabled, false);
        assert.equal(apu.ch2.len, 64);
    });
});

describe('sweep', () => {
    // DMG-style immediate overflow checks; the CGB delays are tested separately below.
    function setup(nr10, freq, cgb = false) {
        const apu = powerOn();
        apu.ch1.delayedSweepCheck = cgb;
        apu.writeByte(0xFF12, 0x08);
        apu.writeByte(0xFF10, nr10);
        apu.writeByte(0xFF13, freq & 0xFF);
        apu.writeByte(0xFF14, 0x80 | (freq >> 8));
        return apu;
    }

    test('trigger with shift > 0 runs the overflow check', () => {
        assert.equal(setup(0x01, 0x7FF).ch1.enabled, false);
        assert.equal(setup(0x11, 0x7FF).ch1.enabled, false);
        assert.equal(setup(0x10, 0x7FF).ch1.enabled, true); // shift 0: no calculation
    });

    test('CGB: the trigger overflow check lands 36 cycles after the trigger', () => {
        const apu = setup(0x01, 0x7FF, true);
        assert.equal(apu.ch1.enabled, true);
        apu.step(32);
        assert.equal(apu.ch1.enabled, true);
        apu.step(8);
        assert.equal(apu.ch1.enabled, false);
    });

    test('CGB: the overflow check after a sweep update is delayed 32 cycles', () => {
        const apu = setup(0x11, 0x500, true);
        apu.step(64); // past the trigger lock
        apu.ch1.tickSweep();
        assert.equal(apu.ch1.freq, 0x780);
        assert.equal(apu.ch1.enabled, true);
        apu.step(16);
        assert.equal(apu.ch1.enabled, true); // the follow-up check is delayed 32 cycles
        apu.step(24);
        assert.equal(apu.ch1.enabled, false);
    });

    test('sweep is enabled on trigger if period or shift is non-zero', () => {
        assert.equal(setup(0x10, 0x100).ch1.sweepEnabled, true);
        assert.equal(setup(0x01, 0x100).ch1.sweepEnabled, true);
        assert.equal(setup(0x08, 0x100).ch1.sweepEnabled, false);
    });

    test('timer treats period 0 as 8 and only calculates with period > 0', () => {
        const apu = setup(0x01, 0x400);
        const ch1 = apu.ch1;
        assert.equal(ch1.sweepTimer, 8);
        for (let i = 0; i < 8; i++) ch1.tickSweep();
        assert.equal(ch1.freq, 0x400);    // period 0: reload but no update
        assert.equal(ch1.sweepTimer, 8);
        apu.writeByte(0xFF10, 0x11);
        for (let i = 0; i < 8; i++) ch1.tickSweep();
        assert.equal(ch1.freq, 0x600);
    });

    test('update writes shadow and channel frequency, then checks overflow again', () => {
        const apu = setup(0x11, 0x500);
        apu.ch1.tickSweep();
        assert.equal(apu.ch1.freq, 0x780);
        assert.equal(apu.ch1.shadowFreq, 0x780);
        assert.equal(apu.ch1.enabled, false); // 0x780 + 0x3C0 overflows
    });

    test('frequency writes do not touch the shadow register', () => {
        const apu = setup(0x12, 0x404);
        apu.writeByte(0xFF13, 0x00);
        assert.equal(apu.ch1.freq, 0x400);
        assert.equal(apu.ch1.shadowFreq, 0x404);
        apu.ch1.tickSweep();
        assert.equal(apu.ch1.freq, 0x505);
    });

    test('leaving negate mode after a negate calculation disables the channel', () => {
        const apu = setup(0x19, 0x400);   // negate calc on trigger (shift > 0)
        assert.equal(apu.ch1.enabled, true);
        apu.writeByte(0xFF10, 0x11);
        assert.equal(apu.ch1.enabled, false);

        const b = setup(0x18, 0x400);     // shift 0: no calculation yet
        b.writeByte(0xFF10, 0x10);
        assert.equal(b.ch1.enabled, true);
    });
});

describe('envelope', () => {
    test('period 0 counts as 8 and never changes the volume', () => {
        const apu = powerOn();
        apu.writeByte(0xFF17, 0x58);      // vol 5, increase, period 0
        apu.writeByte(0xFF19, 0x80);
        assert.equal(apu.ch2.envTimer, 8);
        for (let i = 0; i < 40; i++) apu.ch2.tickEnvelope();
        assert.equal(apu.ch2.vol, 5);
    });

    test('stops at the volume limits', () => {
        const apu = powerOn();
        apu.writeByte(0xFF17, 0xE9);      // vol 14, increase, period 1
        apu.writeByte(0xFF19, 0x80);
        for (let i = 0; i < 5; i++) apu.ch2.tickEnvelope();
        assert.equal(apu.ch2.vol, 15);
        apu.writeByte(0xFF21, 0x11);      // vol 1, decrease, period 1
        apu.writeByte(0xFF23, 0x80);
        for (let i = 0; i < 5; i++) apu.ch4.tickEnvelope();
        assert.equal(apu.ch4.vol, 0);
    });

    test('trigger just before an envelope step loads the timer one higher', () => {
        const apu = powerOn();
        apu.step(FS * 7);                 // next step is 7
        apu.writeByte(0xFF17, 0xF3);
        apu.writeByte(0xFF19, 0x80);
        assert.equal(apu.ch2.envTimer, 4);
    });
});

describe('power off / register read-back', () => {
    const MASKS = {
        0xFF10: 0x80, 0xFF11: 0x3F, 0xFF12: 0x00, 0xFF13: 0xFF, 0xFF14: 0xBF,
        0xFF15: 0xFF, 0xFF16: 0x3F, 0xFF17: 0x00, 0xFF18: 0xFF, 0xFF19: 0xBF,
        0xFF1A: 0x7F, 0xFF1B: 0xFF, 0xFF1C: 0x9F, 0xFF1D: 0xFF, 0xFF1E: 0xBF,
        0xFF1F: 0xFF, 0xFF20: 0xFF, 0xFF21: 0x00, 0xFF22: 0x00, 0xFF23: 0xBF,
        0xFF24: 0x00, 0xFF25: 0x00,
    };

    test('every register reads back with its unused / write-only bits set', () => {
        const apu = powerOn();
        for (const [a, m] of Object.entries(MASKS)) {
            apu.writeByte(+a, 0x00);
            assert.equal(apu.readByte(+a), m, `0x${(+a).toString(16)} after writing 00`);
        }
        apu.writeByte(0xFF26, 0x00);
        apu.writeByte(0xFF26, 0x80);
        for (let a = 0xFF27; a <= 0xFF2F; a++) assert.equal(apu.readByte(a), 0xFF);
    });

    test('power off clears every register, including the channel DACs', () => {
        for (const cgb of [false, true]) {
            const apu = powerOnModel(cgb);
            for (let a = 0xFF10; a <= 0xFF25; a++) if (a !== 0xFF14 && a !== 0xFF19 && a !== 0xFF1E && a !== 0xFF23) apu.writeByte(a, 0xFF);
            apu.writeByte(0xFF26, 0x00);
            for (const [a, m] of Object.entries(MASKS)) assert.equal(apu.readByte(+a), m, `0x${(+a).toString(16)} cgb=${cgb}`);
            assert.equal(apu.readByte(0xFF26), 0x70);
            apu.writeByte(0xFF26, 0x80);
            apu.writeByte(0xFF14, 0x80);  // NR12 was cleared: DAC off
            assert.equal(apu.readByte(0xFF26) & 1, 0);
        }
    });

    test('DMG: length counters survive power off and stay writable (duty bits dropped)', () => {
        const apu = powerOnModel(false);
        apu.writeByte(0xFF16, 64 - 20);
        apu.writeByte(0xFF26, 0x00);
        assert.equal(apu.ch2.len, 20);
        apu.writeByte(0xFF20, 64 - 0x12);
        apu.writeByte(0xFF11, 0xC0 | 5);
        apu.writeByte(0xFF1B, 0x10);
        apu.writeByte(0xFF12, 0xF0);      // other registers still ignored
        assert.equal(apu.ch4.len, 0x12);
        assert.equal(apu.ch1.len, 59);
        assert.equal(apu.ch3.len, 0xF0);
        assert.equal(apu.readByte(0xFF11), 0x3F);
        assert.equal(apu.nr12, 0);
    });

    test('CGB: power off resets the length counters and ignores length writes', () => {
        const apu = powerOnModel(true);
        apu.writeByte(0xFF16, 64 - 20);
        apu.writeByte(0xFF26, 0x00);
        apu.writeByte(0xFF20, 64 - 0x12);
        assert.equal(apu.ch2.len, 64);
        assert.equal(apu.ch3.len, 256);
        assert.equal(apu.ch4.len, 64);
    });

    test('NR52 reports channel status; turning a DAC off disables its channel', () => {
        const apu = powerOn();
        apu.writeByte(0xFF12, 0x08); apu.writeByte(0xFF14, 0x80);
        apu.writeByte(0xFF1A, 0x80); apu.writeByte(0xFF1E, 0x80);
        assert.equal(apu.readByte(0xFF26), 0xF5);
        apu.writeByte(0xFF12, 0x07);
        apu.writeByte(0xFF1A, 0x00);
        assert.equal(apu.readByte(0xFF26), 0xF0);
    });
});

describe('wave channel', () => {
    function playing(cgb, freq = 0x7F0) {
        const apu = powerOnModel(cgb);
        for (let i = 0; i < 16; i++) apu.writeByte(0xFF30 + i, i * 0x11);
        apu.writeByte(0xFF1A, 0x80);
        apu.writeByte(0xFF1D, freq & 0xFF);
        apu.writeByte(0xFF1E, 0x80 | (freq >> 8));
        return apu;
    }

    test('trigger resets position, reloads (2048-f)*2 + 6, keeps the sample buffer', () => {
        const apu = playing(true, 0x700);
        apu.ch3.sampleBuf = 0xAB;
        apu.writeByte(0xFF1E, 0x87);
        assert.equal(apu.ch3.pos, 0);
        assert.equal(apu.ch3.timer, 256 * 2 + 6);
        assert.equal(apu.ch3.sampleBuf, 0xAB);
        apu.ch3.step(512 + 6);            // first read is sample index 1 (byte 0)
        assert.equal(apu.ch3.pos, 1);
        assert.equal(apu.ch3.sampleBuf, 0x00);
        apu.ch3.step(512 * 2);
        assert.equal(apu.ch3.pos, 3);
        assert.equal(apu.ch3.sampleBuf, 0x11);
    });

    test('CGB: wave RAM access while playing reaches the byte being played', () => {
        const apu = playing(true);        // period 32
        apu.step(38 + 32 * 6);            // sample 7 -> byte 3
        assert.equal(apu.ch3.pos, 7);
        assert.equal(apu.readByte(0xFF30), 0x33);
        assert.equal(apu.readByte(0xFF3C), 0x33);
        apu.writeByte(0xFF3F, 0xBC);
        assert.equal(apu.ch3.waveRam[3], 0xBC);
        assert.equal(apu.ch3.waveRam[15], 0xFF);
    });

    test('DMG: wave RAM is only reachable right when the channel reads it', () => {
        const apu = playing(false);
        apu.step(38 + 32 * 6);            // a sample was read just now
        assert.equal(apu.readByte(0xFF35), 0x33);
        apu.step(4);
        assert.equal(apu.readByte(0xFF35), 0xFF);
        apu.writeByte(0xFF35, 0x99);      // ignored
        assert.equal(apu.ch3.waveRam[5], 0x55);
        apu.writeByte(0xFF1A, 0x00);      // channel off: normal access
        assert.equal(apu.readByte(0xFF35), 0x55);
    });

    test('DMG: retrigger just before a sample read corrupts the first wave RAM bytes', () => {
        const apu = playing(false);
        apu.step(38 + 32 * 9 - 2);        // next read (index 11, byte 5) is 2 cycles away
        assert.equal(apu.ch3.timer, 2);
        apu.writeByte(0xFF1E, 0x87);
        assert.deepEqual(Array.from(apu.ch3.waveRam.slice(0, 4)), [0x44, 0x55, 0x66, 0x77]);

        const cgb = playing(true);
        cgb.step(38 + 32 * 9 - 2);
        cgb.writeByte(0xFF1E, 0x87);
        assert.deepEqual(Array.from(cgb.ch3.waveRam.slice(0, 4)), [0x00, 0x11, 0x22, 0x33]);
    });

    test('silent fast path tracks position and sample buffer like the audible path', () => {
        const a = playing(true, 0x7C0), b = playing(true, 0x7C0);
        a.writeByte(0xFF1C, 0x20);        // audible
        for (let i = 0; i < 300; i++) { a.step(12); b.step(12); }
        assert.equal(a.ch3.pos, b.ch3.pos);
        assert.equal(a.ch3.timer, b.ch3.timer);
        assert.equal(a.ch3.sampleBuf, b.ch3.sampleBuf);
    });
});

describe('model selection and savestates of the new state', () => {
    test('reset() and load() take the model from apu.mmu when present', () => {
        const apu = new APU();
        assert.equal(apu.cgbMode, true);
        apu.mmu = { cgbMode: false };
        apu.reset();
        assert.equal(apu.cgbMode, false);
        apu.mmu.cgbMode = true;
        apu.load(apu.save());
        assert.equal(apu.cgbMode, true);
    });

    test('envelope/sweep/wave buffer state round-trips; old savestates still load', () => {
        const a = powerOn();
        a.ch1.delayedSweepCheck = false;
        a.writeByte(0xFF12, 0x08); a.writeByte(0xFF10, 0x19); a.writeByte(0xFF14, 0x84);
        a.ch3.sampleBuf = 0x5A; a.ch3.readAge = 0;
        const data = JSON.parse(JSON.stringify(a.save()));
        const b = new APU();
        b.load(data);
        assert.equal(b.ch1.sweepNegUsed, true);
        assert.equal(b.ch1.envRunning, true);
        assert.equal(b.ch3.sampleBuf, 0x5A);
        assert.equal(b.ch3.readAge, 0);

        for (const k of ['sweepNegUsed', 'envRunning']) delete data.ch1[k];
        for (const k of ['sampleBuf', 'readAge']) delete data.ch3[k];
        data.ch3.waveRam[0] = 0x12; data.ch3.pos = 1;
        const c = new APU();
        c.load(data);
        assert.equal(c.ch1.sweepNegUsed, false);
        assert.equal(c.ch1.envRunning, true);
        assert.equal(c.ch3.sampleBuf, 0x12);
        assert.equal(c.ch3.readAge, -1);
    });
});

test('large step() calls produce the same samples as many small ones (no zero-filled gaps)', () => {
    const run = (chunk) => {
        const apu = new APU();
        apu.reset();
        apu.writeByte(0xFF26, 0x80);
        apu.writeByte(0xFF25, 0xFF);
        apu.writeByte(0xFF24, 0x77);
        apu.writeByte(0xFF11, 0x80);
        apu.writeByte(0xFF12, 0xF0);
        apu.writeByte(0xFF13, 0x00);
        apu.writeByte(0xFF14, 0x87);
        for (let done = 0; done < 45600; done += chunk) apu.step(chunk);
        return Array.from(apu.ringBuffer.subarray(0, apu.count * 2));
    };
    const small = run(4);
    const large = run(456);
    assert.equal(large.length, small.length);
    assert.ok(small.length > 800);
    let maxDiff = 0;
    for (let i = 0; i < small.length; i++) maxDiff = Math.max(maxDiff, Math.abs(small[i] - large[i]));
    // Sample boundaries fall on 16- instead of 4-cycle steps, so allow a small difference;
    // the zero-filled gaps this guards against differ by the full signal amplitude.
    assert.ok(maxDiff < 0.04, `samples differ by up to ${maxDiff}`);
});

describe('PCM12 / PCM34 and CGB timing state', () => {
    test('PCM12/PCM34 expose the current digital outputs of the channels', () => {
        const apu = powerOn();
        assert.equal(apu.readPcm(0xFF76), 0);
        assert.equal(apu.readPcm(0xFF77), 0);
        apu.ch1.enabled = true; apu.ch1.dacEnabled = true; apu.ch1.vol = 9; apu.ch1.duty = 3; apu.ch1.dutyPos = 2; apu.ch1.suppressed = false; apu.ch1.dutyLatch = 3;
        apu.ch2.enabled = true; apu.ch2.dacEnabled = true; apu.ch2.vol = 5; apu.ch2.duty = 3; apu.ch2.dutyPos = 2; apu.ch2.suppressed = false; apu.ch2.dutyLatch = 3;
        // duty 3 (75%) at step 2 is high
        assert.equal(apu.readPcm(0xFF76), 0x59);
    });

    test('a DIV reset with DIV-APU bit set produces an extra frame sequencer event', () => {
        const apu = powerOn();
        apu.step(4096);
        const step = apu.fsStep;
        apu.divReset();
        assert.equal(apu.fsStep, (step + 1) & 7);
        assert.equal(apu.fsTimer, 0);
        apu.divReset(); // bit now clear: no event
        assert.equal(apu.fsStep, (step + 1) & 7);
    });

    test('envelope zombie mode: raising the period of a running channel bumps the volume', () => {
        const apu = powerOn();
        apu.writeByte(0xFF17, 0x88);   // vol 8, increase, period 0
        apu.writeByte(0xFF19, 0x80);
        apu.writeByte(0xFF17, 0x88);   // rewritten while running: +1 glitch
        assert.equal(apu.ch2.vol, 9);
    });

    test('new timing state survives a savestate round trip', () => {
        const a = powerOn();
        a.writeByte(0xFF21, 0xF0); a.writeByte(0xFF22, 0x13); a.writeByte(0xFF23, 0x80);
        a.writeByte(0xFF12, 0xF0); a.writeByte(0xFF10, 0x11); a.writeByte(0xFF14, 0x83);
        a.step(1234);
        const data = JSON.parse(JSON.stringify(a.save()));
        const b = new APU();
        b.load(data);
        assert.equal(b.clk, a.clk);
        assert.equal(b.ch4.counter, a.ch4.counter);
        assert.equal(b.ch4.running, a.ch4.running);
        assert.equal(b.ch1.sweepCheckTimer, a.ch1.sweepCheckTimer);
        assert.equal(b.ch1.suppressed, a.ch1.suppressed);
        a.step(5000); b.step(5000);
        assert.equal(b.ch4.lfsr, a.ch4.lfsr);
        // old savestates without the new fields still load
        for (const k of ['running', 'armTimer', 'counter', 'prevBit']) delete data.ch4[k];
        delete data.clk;
        assert.doesNotThrow(() => new APU().load(data));
    });
});

describe('CGB: restart right after a negate-mode sweep update', () => {
    // NR10 = period 1, shift 7, negate or add; the channel runs at 0x7FF and the sweep tick lowers it.
    function restartTimer(nr10, ageBeforeRestart) {
        const apu = powerOnModel(true);
        apu.writeByte(0xFF12, 0x80);
        apu.writeByte(0xFF10, nr10);
        apu.writeByte(0xFF13, 0xF0);
        apu.writeByte(0xFF14, 0x86);
        const ch = apu.ch1;
        ch.trigAge = 1000;
        ch.sweepTimer = 1;
        ch.tickSweep();                       // sweep update: frequency changes
        if (ageBeforeRestart > 0) ch.sweepUpdAge = ageBeforeRestart;
        const phase = ch.timer & 3;
        ch.freq = 0x7F0;                      // same period either way, isolate the delay
        ch.trigger(0);
        return ch.timer - phase - (2048 - 0x7F0) * 4;
    }

    test('negate-mode update just before the restart lengthens the first step by 2 cycles', () => {
        const base = restartTimer(0x1F, 500);  // update long ago
        const fresh = restartTimer(0x1F, 0);   // update right before the restart
        assert.equal(fresh - base, 2);
    });

    test('an additive update does not change the restart delay', () => {
        assert.equal(restartTimer(0x17, 0), restartTimer(0x17, 500));
    });

    test('update age and direction survive a savestate round trip', () => {
        const apu = powerOnModel(true);
        apu.ch1.sweepUpdAge = 3; apu.ch1.sweepUpdNeg = true;
        const b = new APU();
        b.load(JSON.parse(JSON.stringify(apu.save())));
        assert.equal(b.ch1.sweepUpdAge, 3);
        assert.equal(b.ch1.sweepUpdNeg, true);
    });
});
