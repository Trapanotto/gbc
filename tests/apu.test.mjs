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
            assert.equal(apu.ch4.period(), base[code], `code ${code}`);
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

    test('a trigger resets the LFSR but not the counter (SameBoy prepare_noise_start)', () => {
        const apu = powerOn();
        apu.writeByte(0xFF21, 0xF0);
        apu.writeByte(0xFF22, 0x02);
        apu.writeByte(0xFF23, 0x80);
        apu.step(200);
        assert.notEqual(apu.ch4.lfsr, 0x7FFF);
        const counter = apu.ch4.counter;
        assert.ok(counter > 0);
        apu.writeByte(0xFF23, 0x80);
        assert.equal(apu.ch4.lfsr, 0x7FFF);
        assert.equal(apu.ch4.counter, counter);
    });

    test('the counter keeps counting in the background after the channel stops (DMG: until its DAC is turned off)', () => {
        for (const cgb of [true, false]) {
            const apu = powerOnModel(cgb);
            apu.writeByte(0xFF21, 0xF0);
            apu.writeByte(0xFF22, 0x01);       // 8 cycles per increment
            apu.writeByte(0xFF20, 0x3F);       // length 1
            apu.writeByte(0xFF23, 0xC0);       // trigger with length enabled
            apu.step(8192 * 2);
            assert.equal(apu.ch4.enabled, false, 'length expired');
            const c0 = apu.ch4.counter, lfsr = apu.ch4.lfsr;
            apu.step(80);
            assert.equal(apu.ch4.counter, (c0 + 10) & 0x3FFF, 'background counting');
            assert.equal(apu.ch4.lfsr, lfsr, 'the LFSR does not step');
            apu.writeByte(0xFF21, 0x00);       // DAC off
            const c1 = apu.ch4.counter;
            apu.step(80);
            // SameBoy NR42: only a DAC-off of a playing channel stops the CGB's background counter
            assert.equal(apu.ch4.counter, cgb ? (c1 + 10) & 0x3FFF : c1, `cgb=${cgb}`);
        }
        const apu = powerOnModel(true);        // CGB, channel playing: DAC off stops it
        apu.writeByte(0xFF21, 0xF0); apu.writeByte(0xFF22, 0x01); apu.writeByte(0xFF23, 0x80);
        apu.step(100);
        apu.writeByte(0xFF21, 0x00);
        const c2 = apu.ch4.counter;
        apu.step(80);
        assert.equal(apu.ch4.counter, c2);
    });

    test('first counter increment after a trigger from off: 4 * code + 6 ticks adjusted by alignment', () => {
        // SameBoy prepare_noise_start, CGB-E single speed, fresh channel: a = 0 -> -4 ticks,
        // a = 2 -> -2 ticks (code > 0); code 0 -> 6 ticks.
        for (const code of [0, 1, 2, 5, 7]) {
            for (const clk of [0, 4]) {
                const apu = powerOn();
                apu.writeByte(0xFF21, 0xF0);
                apu.writeByte(0xFF22, code);
                apu.clk = clk;
                apu.writeByte(0xFF23, 0x80);
                const a = (clk >> 1) & 3;
                const ticks = code === 0 ? 6 : code * 4 + 6 - (a === 2 ? 2 : code > 1 ? 4 : 0);
                assert.equal(apu.ch4.timer, ticks * 2, `code ${code} clk ${clk}`);
            }
        }
    });

    test('DMG: a trigger off the 1 MHz grid starts 6 ticks later (dmg_delayed_start)', () => {
        const apu = powerOnModel(false);
        apu.writeByte(0xFF21, 0xF0);
        apu.writeByte(0xFF22, 0x02);
        apu.step(4);                           // alignment 2
        apu.writeByte(0xFF23, 0x80);
        assert.equal(apu.ch4.enabled, false);
        assert.equal(apu.ch4.delayedStart, 12);
        apu.step(8);
        assert.equal(apu.ch4.enabled, false);
        apu.step(4);
        assert.equal(apu.ch4.enabled, true);   // started at alignment 0
        assert.equal(apu.ch4.timer, (2 * 4 + 6 - 4) * 2);
        const cgb = powerOnModel(true);
        cgb.writeByte(0xFF21, 0xF0); cgb.step(4); cgb.writeByte(0xFF23, 0x80);
        assert.equal(cgb.ch4.enabled, true);   // CGB: immediate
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

    test('a write on the tick the counter reloaded restarts the countdown with the new period plus alignment offset', () => {
        const apu = powerOn();
        const ch4 = apu.ch4;
        ch4.enabled = true;
        ch4.timer = ch4.period(); ch4.reloaded = true; // just ticked
        apu.clk = 0; // alignment 0 -> {2,1,0,3}[0] = 2 ticks = 4 cycles
        apu.writeByte(0xFF22, 0x02);
        assert.equal(ch4.timer, 16 + 4);
        ch4.timer = 3; ch4.reloaded = false; // mid-countdown: the running countdown is kept
        apu.writeByte(0xFF22, 0x03);
        assert.equal(ch4.timer, 3);
        ch4.timer = ch4.period(); ch4.reloaded = true;
        apu.clk = 4; // alignment 2 -> offset 0
        apu.writeByte(0xFF22, 0x02);
        assert.equal(ch4.timer, 16);
        ch4.reloaded = true;
        apu.cgbRevision = 'C';               // CGB-C and older: {2,1,4,3}
        apu.writeByte(0xFF22, 0x02);
        assert.equal(ch4.timer, 16 + 8);
    });

    test('the counter increments on the grid clk = 4 mod 8 after an NR43 reload write and after a trigger', () => {
        for (const code of [1, 2, 3, 5, 7]) {
            for (let clk = 0; clk < 16; clk += 2) {   // a CPU access lands on an even APU cycle
                const apu = powerOn();
                const ch4 = apu.ch4;
                apu.writeByte(0xFF21, 0xF0);
                apu.writeByte(0xFF22, 0x01);
                ch4.timer = ch4.period(); ch4.reloaded = true; // the counter ticked in this very cycle
                apu.clk = clk;
                apu.writeByte(0xFF22, code);
                assert.equal((clk + ch4.timer) & 7, 4, `NR43 code ${code} clk ${clk}`);
                assert.ok(ch4.timer >= code * 8 && ch4.timer < code * 8 + 8);
                // a trigger from off at the same clk (fresh channel) starts on the same grid
                ch4.timer = 0;
                apu.writeByte(0xFF23, 0x80);
                assert.equal((clk + ch4.timer) & 7, 4, `trigger code ${code} clk ${clk}`);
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

describe('boot ROM hand-over state (Gambatte setPostBiosState)', () => {
    // Gambatte: spu.cycleCounter 0x1E00 / 0x2400 (frame sequencer position 1 / 2), ch1 duty pos 6 / 3
    // with the next step 74 / 138 ticks ahead. Position p means this core's step p - 1 runs next.
    for (const [name, cgb, fsStep, pos, cycles] of [['CGB', true, 0, 6, 148], ['DMG', false, 1, 3, 276]]) {
        test(`${name}: frame sequencer step ${fsStep}, ch1 at duty position ${pos} for ${cycles} cycles`, () => {
            const apu = new APU();
            apu.cgbMode = cgb;
            apu.reset();
            assert.equal(apu.fsStep, fsStep);
            assert.equal(apu.ch1.enabled, true);
            assert.equal(apu.ch1.dutyPos, pos);
            assert.equal(apu.ch1.gPos, pos);
            assert.equal(apu.ch1.gNext - apu.gCount, cycles / 2);
            apu.step(cycles - 2);
            assert.equal(apu.ch1.dutyPos, pos);
            apu.step(2);
            assert.equal(apu.ch1.dutyPos, (pos + 1) & 7);
            apu.step(252); // then one step per period, (2048 - 0x7C1) * 4 cycles
            assert.equal(apu.ch1.dutyPos, (pos + 2) & 7);
        });
    }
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

describe('sweep (SameBoy pipeline)', () => {
    // Trigger channel 1 from off at clk 0 (lfDiv = 1, single speed).
    function setup(nr10, freq, cgb = true, rev = 'E') {
        const apu = new APU();
        apu.cgbMode = cgb;
        apu.cgbRevision = rev;
        apu.writeByte(0xFF26, 0x80);
        apu.writeByte(0xFF12, 0x08);
        apu.writeByte(0xFF10, nr10);
        apu.writeByte(0xFF13, freq & 0xFF);
        apu.writeByte(0xFF14, 0x80 | (freq >> 8));
        return apu;
    }
    // A sweep tick now (frame sequencer step 2) with the sweep countdown about to reach 7.
    function sweepTick(apu) {
        apu.fsStep = 2;
        apu.sweepCountdown = 6;
        apu.stepFrameSequencer();
    }

    test('the trigger overflow check lands 3 + shift 1 MHz edges after a trigger from off', () => {
        for (const [cgb, rev] of [[true, 'E'], [true, 'D'], [true, 'C'], [false, 'E']]) {
            for (let s = 1; s <= 7; s++) {
                const apu = setup(s, 0x7FF, cgb, rev);
                // 1 MHz edges at clk = 2 mod 4: the (3 + s)-th is at 2 + 4 * (2 + s)
                const at = 10 + 4 * s;
                apu.step(at - 2);
                assert.equal(apu.ch1.enabled, true, `cgb=${cgb}${rev} shift ${s}: not yet`);
                apu.step(2);
                assert.equal(apu.ch1.enabled, false, `cgb=${cgb}${rev} shift ${s}: stopped at ${at}`);
            }
        }
        assert.equal(setup(0x10, 0x7FF).ch1.enabled, true); // shift 0: no calculation
        const a = setup(0x10, 0x7FF); a.step(64);
        assert.equal(a.ch1.enabled, true);
    });

    test('restarting a running channel checks one 1 MHz edge sooner (2 + shift)', () => {
        for (let s = 1; s <= 7; s++) {
            const apu = setup(s, 0x100);
            apu.step(64);
            assert.equal(apu.ch1.enabled, true);
            apu.writeByte(0xFF13, 0xFF);
            apu.writeByte(0xFF14, 0x87);         // restart at clk 64 with 0x7FF
            const at = 6 + 4 * s;
            apu.step(at - 2);
            assert.equal(apu.ch1.enabled, true, `shift ${s}`);
            apu.step(2);
            assert.equal(apu.ch1.enabled, false, `shift ${s}`);
        }
    });

    test('a sweep tick applies the precomputed addend; its overflow check comes 2 + shift edges later', () => {
        const apu = setup(0x11, 0x500);
        apu.step(64);                            // trigger check done: shadow 0x500, addend 0x280
        assert.equal(apu.sweepShadow, 0x500);
        sweepTick(apu);                          // at clk 64
        assert.equal(apu.ch1.freq, 0x780);
        assert.equal(apu.sweepAddend, 0x3C0);
        apu.step(8);
        assert.equal(apu.ch1.enabled, true);     // 0x780 + 0x3C0 overflows, but not yet checked
        apu.step(2);                             // 3rd edge after the tick: clk 74
        assert.equal(apu.ch1.enabled, false);
        assert.equal(apu.sweepShadow, 0x780);
    });

    test('a sweep tick clocked by a DIV write checks one edge sooner (SameBoy during_div_write)', () => {
        const apu = setup(0x11, 0x500);
        apu.step(64);
        apu.fsTimer = 5000;                      // DIV-APU bit set: the reset is a falling edge
        apu.fsStep = 2; apu.sweepCountdown = 6;
        apu.divReset();
        assert.equal(apu.ch1.freq, 0x780);
        assert.equal(apu.sweepReload, 1);
        apu.step(4);
        assert.equal(apu.ch1.enabled, true);
        apu.step(2);                             // 2nd edge: clk 70
        assert.equal(apu.ch1.enabled, false);
    });

    test('period 0: the countdown wraps without calculating; an NR10 write at countdown 7 calculates at once', () => {
        const apu = setup(0x01, 0x400);
        apu.step(64);
        assert.equal(apu.sweepCountdown, 7);
        for (let i = 0; i < 8; i++) { apu.fsStep = 2; apu.stepFrameSequencer(); }
        assert.equal(apu.ch1.freq, 0x400);
        assert.equal(apu.sweepCountdown, 7);
        apu.writeByte(0xFF10, 0x11);
        assert.equal(apu.ch1.freq, 0x600);       // addend 0x200 + shadow 0x400
        assert.equal(apu.sweepCountdown, 1 ^ 7);
    });

    test('frequency writes do not touch the shadow register', () => {
        const apu = setup(0x12, 0x404);
        apu.step(64);
        apu.writeByte(0xFF13, 0x00);
        assert.equal(apu.ch1.freq, 0x400);
        assert.equal(apu.sweepShadow, 0x404);
        sweepTick(apu);
        assert.equal(apu.ch1.freq, 0x505);
    });

    test('negate: the tick subtracts the delta; leaving negate mode after the calculation disables the channel', () => {
        const apu = setup(0x19, 0x400);
        apu.step(64);                            // negate calculation done: addend = ~0x200
        assert.equal(apu.ch1.enabled, true);
        sweepTick(apu);
        assert.equal(apu.ch1.freq, 0x200);
        apu.step(64);
        apu.writeByte(0xFF10, 0x11);
        assert.equal(apu.ch1.enabled, false);

        const early = setup(0x19, 0x400);        // calculation still pending: nothing completed yet
        early.writeByte(0xFF10, 0x11);
        assert.equal(early.ch1.enabled, true);
        const b = setup(0x18, 0x400);            // shift 0: no calculation
        b.writeByte(0xFF10, 0x10);
        assert.equal(b.ch1.enabled, true);
    });

    test('DMG and CGB-C treat the old negate bit as set on NR10 writes', () => {
        // 0x555 + (0x555 >> 1) = 0x7FF: no overflow, but one more counts as one on DMG / CGB-C
        for (const [cgb, rev, alive] of [[true, 'E', true], [true, 'D', true], [true, 'C', false], [false, 'E', false]]) {
            const apu = setup(0x11, 0x555, cgb, rev);
            apu.step(64);
            assert.equal(apu.ch1.enabled, true);
            apu.writeByte(0xFF10, 0x11);
            assert.equal(apu.ch1.enabled, alive, `cgb=${cgb} ${rev}`);
        }
    });

    test('restart hold: 2 - lfDiv ticks, +2 on CGB other than CGB-D; a tick inside it keeps the addend', () => {
        assert.equal(setup(0x11, 0x400, true, 'E').ch1RestartHold, 3);
        assert.equal(setup(0x11, 0x400, true, 'C').ch1RestartHold, 3);
        assert.equal(setup(0x11, 0x400, true, 'D').ch1RestartHold, 1);
        assert.equal(setup(0x11, 0x400, false).ch1RestartHold, 1);
        const apu = setup(0x11, 0x400);
        sweepTick(apu);                          // right after the trigger: shadow still 0
        assert.equal(apu.ch1.freq, 0x200);
        assert.equal(apu.sweepAddend, 0x200);    // not reloaded from the new frequency
        apu.step(4);
        assert.equal(apu.ch1RestartHold, 1);
        apu.step(4);
        assert.equal(apu.ch1RestartHold, 0);
    });

    test('CGB-E: an NR10 write right after the reload timer was set reloads the calculation from the new shift', () => {
        const apu = setup(0x13, 0x100);          // from off: reload timer 3
        apu.step(4);                             // one edge: 2
        assert.equal(apu.sweepReload, 2);
        apu.writeByte(0xFF10, 0x15);
        assert.equal(apu.sweepCalc, 5);
        apu.writeByte(0xFF10, 0x10);             // still at 2: shift 0 cancels the calculation
        assert.equal(apu.sweepCalc, 0);
        assert.equal(apu.sweepReload, 0);
        apu.step(64);
        assert.equal(apu.ch1.enabled, true);
    });

    test('pipeline state survives a savestate round trip; old savestates still load', () => {
        const a = setup(0x23, 0x300);
        a.step(6);
        const data = JSON.parse(JSON.stringify(a.save()));
        const b = new APU();
        b.load(data);
        for (const k of ['sweepCountdown', 'sweepCalc', 'sweepReload', 'sweepAddend', 'sweepShadow', 'ch1RestartHold', 'ch1Completed', 'clk']) {
            assert.equal(b[k], a[k], k);
        }
        a.step(200); b.step(200);
        assert.equal(b.sweepShadow, a.sweepShadow);
        // old format: shadowFreq / sweepTimer in ch1, no pipeline
        delete data.sweep;
        Object.assign(data.ch1, { shadowFreq: 0x300, sweepTimer: 2, sweepNegUsed: false });
        const c = new APU();
        c.load(data);
        assert.equal(c.sweepShadow, 0x300);
        assert.equal(c.sweepAddend, 0x300 >> 3);
        assert.equal(c.sweepCountdown, 5);       // reaches 7 after 2 ticks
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
        a.writeByte(0xFF12, 0x08); a.writeByte(0xFF10, 0x19); a.writeByte(0xFF14, 0x84);
        a.step(64);                              // negate calculation completed
        a.ch3.sampleBuf = 0x5A; a.ch3.readAge = 0;
        const data = JSON.parse(JSON.stringify(a.save()));
        const b = new APU();
        b.load(data);
        assert.notEqual(b.ch1Completed, 0);
        assert.equal(b.ch1Completed, a.ch1Completed);
        assert.equal(b.ch1.envRunning, true);
        assert.equal(b.ch3.sampleBuf, 0x5A);
        assert.equal(b.ch3.readAge, 0);

        // pre-pipeline savestate: sweep state in ch1, no envRunning / sampleBuf / readAge
        delete data.sweep;
        Object.assign(data.ch1, { shadowFreq: 0x400, sweepTimer: 1, sweepNegUsed: false });
        delete data.ch1.envRunning;
        for (const k of ['sampleBuf', 'readAge']) delete data.ch3[k];
        data.ch3.waveRam[0] = 0x12; data.ch3.pos = 1;
        const c = new APU();
        c.load(data);
        assert.equal(c.ch1Completed, 0);
        assert.equal(c.sweepShadow, 0x400);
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
        for (const k of ['counter', 'timer', 'counterActive', 'bgActive', 'delayedStart']) assert.equal(b.ch4[k], a.ch4[k], k);
        assert.equal(b.fsPending, a.fsPending);
        assert.equal(b.ch1.suppressed, a.ch1.suppressed);
        a.step(5000); b.step(5000);
        assert.equal(b.ch4.lfsr, a.ch4.lfsr);
        assert.equal(b.ch4.counter, a.ch4.counter);
        // old savestates (running / armTimer noise state, no clk / fsPending) still load and play
        for (const k of ['counterActive', 'bgActive', 'startedDacOff', 'didStep', 'reloaded', 'delayedStart', 'counter']) delete data.ch4[k];
        Object.assign(data.ch4, { running: true, armTimer: 0, prevBit: 0 });
        delete data.clk; delete data.fsPending;
        const c = new APU();
        assert.doesNotThrow(() => c.load(data));
        const l0 = c.ch4.lfsr;
        c.step(2000);
        assert.notEqual(c.ch4.lfsr, l0);
    });
});

describe('pulse start delay (SameBoy NRx4 trigger, lf_div)', () => {
    // timer = ((freq ^ 0x7FF) * 2 + delay + 1) ticks of 2 system cycles
    function start(clk, wasActive, cgb = true, rev = 'E', ds = false) {
        const apu = powerOnModel(cgb);
        apu.cgbRevision = rev;
        if (ds) { apu.mmu = { cgbMode: cgb, ioHandler: { doubleSpeed: true } }; apu.gridOdd = false; } // powered on in double speed
        apu.writeByte(0xFF17, 0xF0);
        apu.writeByte(0xFF18, 0x00);
        if (wasActive) apu.writeByte(0xFF19, 0x87);
        apu.clk = clk;
        apu.writeByte(0xFF19, 0x87);
        return apu.ch2.timer / 2 - ((0x700 ^ 0x7FF) * 2 + 1);
    }

    test('lfDiv is set at every single-speed CPU access, alternates in double speed', () => {
        const apu = powerOn();
        for (const clk of [0, 4, 8, 12]) { apu.clk = clk; assert.equal(apu.lfDiv(), 1); }
        apu.clk = 2; assert.equal(apu.lfDiv(), 0);
    });

    test('from off: 6 - lfDiv ticks; restart: 4 - lfDiv ticks', () => {
        assert.equal(start(0, false), 5);
        assert.equal(start(2, false), 6);
        assert.equal(start(0, true), 3);
        assert.equal(start(2, true), 4);
    });

    test('CGB-C and older in double speed: 6 + lfDiv ticks from off', () => {
        assert.equal(start(0, false, true, 'C', true), 7);
        assert.equal(start(2, false, true, 'C', true), 6);
        assert.equal(start(0, false, true, 'E', true), 5);
        assert.equal(start(0, false, false, 'E', false), 5); // DMG
    });
});

describe('audio output unchanged for plain notes', () => {
    // Every 8th left sample (x 1e4, rounded) of a plain note, generated with the APU before the
    // timing rework (HEAD bbbebe4): 4000 cycles after power-on, write the registers, 12000 x step(4).
    const REF = {
        square: [[[0xFF16, 0x80], [0xFF17, 0xF3], [0xFF18, 0x83], [0xFF19, 0x87]],
            [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,875,1479,1455,1432,1409,1387,-120,-118,-116,-114,-112,1380,1358,1337,1315,1294,-223,-220,-216,-213,-209,511,1276,1256,1236,1217,1197,-307,-302,-297,-293,-288,1208,1189,1170,1151,1133,-383,-377,-371,-365,-359,209,1132,1114,1097,1079,1062,-441,-434,-427,-420,-414,1085,1068,1051,1034,1018,-497,-489,-481,-473,-466,-83,1029,1013,997,981,965,-537,-528,-520,-511,-503,998,982,966,951,936,-578,-569,-560,-551,-542,-338,956,941,926,911,897,-605,-595,-586,-577,-567,935,920,906,891,877,-637,-626,-617,-607,-597,-525,904,889,875,861,847,-654,-644,-633,-623,-613,891,876,862,849]],
        noise: [[[0xFF21, 0xF1], [0xFF22, 0x24], [0xFF23, 0x80]],
            [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1483,1459,1436,1413,1391,1369,1347,1325,1304,-209,1279,1259,1239,1219,1200,1181,1162,1143,313,-372,1122,1104,1086,1069,1052,1035,1019,1002,-253,-511,987,971,956,940,925,911,896,-617,-607,-598,904,889,875,861,848,834,821,510,811,-265,801,788,776,764,751,740,-767,-130,736,-763,745,733,722,710,699,500,693,-745,-811,692,697,686,675,664,654,-848,-835,-821,-808,-796,587,706,695,684,-452,679,668,657,647,636,-78,632,622,612,-885,625,615,605,595,-911,-701,599,590,-917,587,594,584,575,566,573,-927,571,562,-931,-916,473]],
    };
    for (const [name, [writes, ref]] of Object.entries(REF)) {
        test(`${name} note`, () => {
            const apu = new APU();
            apu.writeByte(0xFF26, 0x80);
            apu.writeByte(0xFF24, 0x77); apu.writeByte(0xFF25, 0xFF);
            apu.step(4000);
            for (const [a, v] of writes) apu.writeByte(a, v);
            for (let i = 0; i < 12000; i++) apu.step(4);
            const s = apu.ringBuffer.subarray(0, apu.count * 2);
            const got = [];
            for (let i = 0; i < s.length; i += 8) got.push(Math.round(s[i] * 1e4));
            assert.equal(got.length, ref.length);
            for (let i = 0; i < ref.length; i++) assert.ok(Math.abs(got[i] - ref[i]) <= 2, `${name} sample ${i}: ${got[i]} vs ${ref[i]}`);
        });
    }
});

describe('write phases', () => {
    test('no APU register has a write phase (SameBoy conflict maps: only NR10 in CGB double speed, written at the same cycle)', () => {
        const apu = powerOn();
        for (let a = 0xFF10; a <= 0xFF3F; a++) assert.equal(apu.writePhase(a), 0);
    });
});

describe('frame sequencer event inside the M-cycle', () => {
    test('the DIV-APU event runs before the APU ticks of the M-cycle the bit falls in', () => {
        const apu = powerOn();
        apu.fsTimer = 8192 - 8;
        const s = apu.fsStep;
        apu.step(4);                              // ends at 8192 - 4: event due, not yet run
        assert.equal(apu.fsStep, s);
        assert.equal(apu.fsPending, true);
        apu.step(4);                              // runs first thing in the next M-cycle
        assert.equal(apu.fsStep, (s + 1) & 7);
        assert.equal(apu.fsTimer, 0);
        apu.fsTimer = 8192 - 8;
        apu.step(4);
        apu.divReset();                           // DIV reset cancels the pending edge (it clocks its own)
        assert.equal(apu.fsPending, false);
    });
});

describe('odd tick grid in double speed (AGE spsw-ch2-lc-delay)', () => {
    function expiry(odd) {
        const apu = new APU();
        const io = { doubleSpeed: true };
        apu.mmu = { cgbMode: true, cgbHardware: true, ioHandler: io };
        apu.writeByte(0xFF26, 0x80);
        apu.gridOdd = odd;
        apu.fsTimer = 8192 - 6;
        apu.fsPending = false;
        apu.step(2); apu.step(2);   // fsTimer 8190, then 8192 -> 0
        const before = apu.fsStep;
        apu.step(2);                // the M-cycle after the falling edge
        const mid = apu.fsStep;
        apu.step(2);
        return [before, mid, apu.fsStep];
    }
    test('the DIV-APU event is one M-cycle later while the grid is odd', () => {
        const even = expiry(false), odd = expiry(true);
        assert.equal(even[1], (even[0] + 1) & 7);   // event due in the M-cycle after fsTimer reached 8190
        assert.equal(odd[1], odd[0]);               // one M-cycle later
        assert.equal(odd[2], (odd[0] + 1) & 7);
    });
    test('power-on parity, and every switch back to normal speed flips it', () => {
        const apu = new APU();
        const io = { doubleSpeed: false };
        apu.mmu = { cgbMode: true, cgbHardware: true, ioHandler: io };
        apu.writeByte(0xFF26, 0x80);
        assert.equal(apu.gridOdd, true);
        io.doubleSpeed = true; apu.step(4);
        assert.equal(apu.gridOdd, true);
        io.doubleSpeed = false; apu.step(4);
        assert.equal(apu.gridOdd, false);
        io.doubleSpeed = true; apu.step(4);
        assert.equal(apu.gridOdd, false);
        apu.writeByte(0xFF26, 0x00); apu.writeByte(0xFF26, 0x80); // power-on in double speed
        assert.equal(apu.gridOdd, false);
    });
});

describe('lf_div with an odd tick grid', () => {
    test('double speed with an odd grid sees the other 1 MHz phase; normal speed and an even grid do not', () => {
        const apu = new APU();
        const io = { doubleSpeed: false };
        apu.mmu = { cgbMode: true, cgbHardware: true, ioHandler: io };
        apu.writeByte(0xFF26, 0x80);
        apu.clk = 0;
        const base = apu.lfDiv();
        io.doubleSpeed = true;
        apu.gridOdd = false;
        assert.equal(apu.lfDiv(), base);
        apu.gridOdd = true;
        assert.equal(apu.lfDiv(), base ^ 1);
        io.doubleSpeed = false;
        assert.equal(apu.lfDiv(), base);
    });
    test('the grid parity is saved and restored (old states: even)', () => {
        const apu = new APU();
        apu.gridOdd = true;
        const s = apu.save();
        const b = new APU();
        b.load(s);
        assert.equal(b.gridOdd, true);
        delete s.gridOdd;
        b.load(s);
        assert.equal(b.gridOdd, false);
    });
});

describe('Gambatte PSG clock for pulse retriggers (APU.pulseNearStep)', () => {
    test('NR52 power-on aligns lastUpdate_ to the M-cycle grid (PSG::reset)', () => {
        const apu = new APU();
        apu.writeByte(0xFF26, 0x00);
        apu.step(48);
        apu.writeByte(0xFF26, 0x80);
        assert.equal(apu.gLast, 47); // ((L + 3) & -4) - 1 in normal speed
        assert.equal(apu.ch1.gNext, -1);
    });

    test('a retrigger takes a duty step the PSG has already counted, not one still pending', () => {
        const apu = powerOn();
        apu.cgbMode = true; apu.cgbRevision = 'C';
        apu.writeByte(0xFF12, 0xF0);
        apu.writeByte(0xFF13, 0x00);
        apu.writeByte(0xFF14, 0x87); // from off
        const pos0 = apu.ch1.dutyPos;
        // Gambatte's next step lands now, this core's countdown is still running
        apu.ch1.gNext = apu.gCount; apu.ch1.timer = 2;
        apu.writeByte(0xFF14, 0x87);
        assert.equal(apu.ch1.dutyPos, (pos0 + 1) & 7);
        // the step is due one tick later: the position is held
        apu.ch1.gNext = apu.gCount + 1; apu.ch1.timer = 2;
        apu.writeByte(0xFF14, 0x87);
        assert.equal(apu.ch1.dutyPos, (pos0 + 1) & 7);
    });

    test('the PSG clock state is saved', () => {
        const apu = powerOn();
        apu.step(1000);
        apu.writeByte(0xFF12, 0xF0);
        apu.writeByte(0xFF14, 0x80);
        const b = new APU();
        b.load(apu.save());
        assert.deepEqual([b.gcc, b.gLast, b.gCount, b.ch1.gNext, b.ch1.gPos, b.ch1.gPeriod],
            [apu.gcc, apu.gLast, apu.gCount, apu.ch1.gNext, apu.ch1.gPos, apu.ch1.gPeriod]);
    });
});
describe('AGB model (Game Boy Advance in GBC mode)', async () => {
    const { MODEL_AGB, MODEL_CGB_E, MODEL_DMG } = await import('../js/apu.js');
    // CGB hardware whose CPU is switched to the AGB (cpu.gbaMode), as the MMU / IO wiring presents it to the APU
    const agbApu = (gbaMode = true) => {
        const apu = new APU();
        apu.mmu = { cgbHardware: true, ioHandler: { cpu: { gbaMode }, doubleSpeed: false } };
        apu.reset();
        apu.writeByte(0xFF26, 0x80);
        return apu;
    };
    // channel 3 playing a slow wave (freq 0) with the given wave RAM
    const playWave = (apu) => {
        for (let i = 0; i < 16; i++) apu.writeByte(0xFF30 + i, 0x10 * i + i);
        apu.writeByte(0xFF1A, 0x80);
        apu.writeByte(0xFF1C, 0x20);
        apu.writeByte(0xFF1D, 0x00);
        apu.writeByte(0xFF1E, 0x80);
        apu.step(64);
    };

    test('the model number: cgbRevision AGB or cpu.gbaMode on CGB hardware, above CGB-E (SameBoy order)', () => {
        assert.ok(MODEL_AGB > MODEL_CGB_E);
        assert.equal(agbApu().model, MODEL_AGB);
        assert.equal(agbApu(false).model, MODEL_CGB_E);
        const a = new APU(); a.cgbMode = true; a.cgbRevision = 'AGB';
        assert.equal(a.model, MODEL_AGB);
        const d = new APU(); d.cgbMode = false; d.mmu = { ioHandler: { cpu: { gbaMode: true } } };
        assert.equal(d.model, MODEL_DMG, 'gbaMode means nothing without CGB hardware');
    });

    test('wave RAM is inaccessible while channel 3 plays: reads FF, writes ignored (SameBoy, Pan Docs)', () => {
        const agb = agbApu(), cgb = agbApu(false);
        playWave(agb); playWave(cgb);
        assert.equal(agb.ch3.enabled, true);
        const i = cgb.ch3.pos >> 1;
        assert.equal(cgb.readByte(0xFF3F), cgb.ch3.waveRam[i], 'CGB: the byte being played');
        assert.equal(agb.readByte(0xFF30), 0xFF);
        agb.writeByte(0xFF35, 0x00);
        assert.deepEqual(Array.from(agb.ch3.waveRam), Array.from({ length: 16 }, (_, k) => 0x11 * k));
        agb.writeByte(0xFF1A, 0x00); // channel off: normal access again
        assert.equal(agb.readByte(0xFF35), 0x55);
    });

    test('NRx4 frequency change: the CGB-C / AGB variant (SameBoy "On an AGB, as well as on CGB C and earlier")', () => {
        const a = new APU(); a.cgbMode = true;
        for (const [rev, old] of [['C', true], ['D', false], ['E', false], ['AGB', true]]) { a.cgbRevision = rev; assert.equal(a.oldFreqChange(), old, rev); }
    });

    test('digital mixer: no DACs, channel 3 inverted with silence 14, pulse / noise biased by their volume', () => {
        const apu = agbApu();
        // nothing routed: pulse / noise silence 0, channel 3 silence 14 (7 on this mixer's half scale)
        assert.equal(apu.agbMix(0, 0, 0, 0, 0), 7);
        // routed, all silent and inactive: channel 3's inactive sample 0 inverts to 15
        assert.equal(apu.agbMix(0, 0, 0, 0, 0x0F), 15);
        assert.equal(apu.agbMix(0, 0, 6, 0, 0x04), 9);
        apu.writeByte(0xFF12, 0xA0); apu.writeByte(0xFF14, 0x80); // channel 1 on at volume 10
        assert.equal(apu.agbMix(0, 0, 0, 0, 0x01), 7 + 5, 'bias vol / 2 while active, plus channel 3 silence');
        assert.equal(apu.agbMix(10, 0, 0, 0, 0x01), 7 + 15);
        assert.equal(apu.agbMix(10, 0, 0, 0, 0x00), 7, 'unrouted: no bias');
    });

    test('CGB output is unchanged by the AGB mixer (not used below the AGB)', () => {
        const run = (gba) => {
            const apu = agbApu(gba);
            apu.writeByte(0xFF25, 0xFF); apu.writeByte(0xFF24, 0x77);
            apu.writeByte(0xFF12, 0xF0); apu.writeByte(0xFF14, 0x87);
            apu.step(20000);
            return Array.from(apu.ringBuffer.subarray(0, apu.count * 2));
        };
        const plain = new APU(); plain.mmu = { cgbHardware: true }; plain.reset(); plain.writeByte(0xFF26, 0x80);
        plain.writeByte(0xFF25, 0xFF); plain.writeByte(0xFF24, 0x77); plain.writeByte(0xFF12, 0xF0); plain.writeByte(0xFF14, 0x87);
        plain.step(20000);
        assert.deepEqual(run(false), Array.from(plain.ringBuffer.subarray(0, plain.count * 2)));
        assert.notDeepEqual(run(true), run(false));
    });

    test('channel 3 stopped by its length counter: sample byte from the countdown (SameBoy GB_apu_div_event)', () => {
        for (const [ticks, want] of [[1, 0x22], [10, 0x00]]) {
            const apu = agbApu();
            playWave(apu);
            apu.ch3.pos = 3; apu.ch3.timer = ticks * 2; apu.ch3.sampleBuf = 0x77;
            apu.ch3.lenEnabled = true; apu.ch3.len = 1;
            apu.fsStep = 0; apu.fsSkip = false;
            apu.stepFrameSequencer();
            assert.equal(apu.ch3.enabled, false);
            assert.equal(apu.ch3.sampleBuf, want, `countdown ${ticks - 1}`);
        }
        const cgb = agbApu(false);
        playWave(cgb);
        cgb.ch3.pos = 3; cgb.ch3.timer = 2; cgb.ch3.sampleBuf = 0x77; cgb.ch3.lenEnabled = true; cgb.ch3.len = 1;
        cgb.fsStep = 0; cgb.fsSkip = false;
        cgb.stepFrameSequencer();
        assert.equal(cgb.ch3.sampleBuf, 0x77, 'CGB: unchanged');
    });

    test('post-boot: channel 1 one M-cycle further on (Gambatte initstate (37 - agb) * 2)', () => {
        assert.equal(agbApu(false).ch1.timer, 148); // 37 * 2 ticks (postBootPsg)
        const a = new APU();
        a.mmu = { cgbHardware: true, ioHandler: { cpu: { gbaMode: true } } };
        a.reset();
        assert.equal(a.ch1.timer, 144); // 36 * 2 ticks: one M-cycle nearer
    });
});
