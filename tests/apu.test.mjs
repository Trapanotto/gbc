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
    test('period for divisor codes 0..7 at clock shift 0 and 3', () => {
        const apu = powerOn();
        const base = [8, 16, 32, 48, 64, 80, 96, 112];
        for (let code = 0; code < 8; code++) {
            apu.writeByte(0xFF22, code);
            assert.equal(apu.ch4.getPeriod(), base[code], `shift 0, code ${code}`);

            apu.writeByte(0xFF22, (3 << 4) | code);
            assert.equal(apu.ch4.getPeriod(), base[code] * 8, `shift 3, code ${code}`);
        }
    });

    test('trigger loads the timer with the period', () => {
        const apu = powerOn();
        apu.writeByte(0xFF21, 0xF0);
        apu.writeByte(0xFF22, (2 << 4) | 5);
        apu.writeByte(0xFF23, 0x80);
        assert.equal(apu.ch4.timer, 80 << 2);
    });
});

describe('noise 7-bit LFSR', () => {
    test('7-bit mode repeats its low 7 bits every 127 clocks', () => {
        const apu = powerOn();
        apu.writeByte(0xFF22, 0x09); // shift 0, 7-bit, divisor code 1 -> period 16
        apu.writeByte(0xFF21, 0xF0);
        apu.writeByte(0xFF23, 0x80);
        const ch4 = apu.ch4;
        const start = ch4.lfsr & 0x7F;

        const repeats = [];
        for (let i = 1; i <= 127; i++) {
            ch4.step(16); // exactly one LFSR clock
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
