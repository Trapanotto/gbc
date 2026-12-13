// Link cable (js/link.js + the serial port in js/io.js): two emulators connected through an
// in-memory transport with a virtual clock and configurable latency. Synthetic ROMs only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { CPU } from '../js/cpu.js';
import { MMU } from '../js/mmu.js';
import { PPU } from '../js/ppu.js';
import { APU } from '../js/apu.js';
import { IO } from '../js/io.js';
import { SGB } from '../js/sgb.js';
import {
    LinkPort, BroadcastTransport, validateIceServers, LINK_FAST_SLICE, LINK_HOT_CYCLES, AUX_MAX_JSON,
    LinkPort as _LP, packSignal, unpackSignal, createRtcHost, createRtcGuest, rtcConfig,
    LINK_TIMEOUT_CYCLES, LINK_HOLD_CYCLES, DEFAULT_STUN_URL,
} from '../js/link.js';

const MS_PER_CYCLE = 1 / 4194.304;
const clone = (o) => JSON.parse(JSON.stringify(o));

// ---- virtual network ---------------------------------------------------------------------
// Messages are JSON round-tripped and delivered `latency` virtual ms after they were sent,
// in order, whenever the test calls net.deliver() (between emulation slices: the safe point).
class Net {
    constructor(latency = 0) { this.t = 0; this.latency = latency; this.queue = []; }
    pair() {
        const a = new MemTransport(this), b = new MemTransport(this);
        a.other = b; b.other = a;
        return [a, b];
    }
    push(fn) { this.queue.push({ at: this.t + this.latency, fn }); }
    deliver() {
        while (this.queue.length && this.queue[0].at <= this.t + 1e-9) this.queue.shift().fn();
    }
}

class MemTransport {
    constructor(net) {
        this.net = net; this.other = null; this.state = 'open';
        this.onmessage = null; this.onstatechange = null; this.sent = [];
    }
    send(msg) {
        const data = JSON.stringify(msg);
        this.sent.push(JSON.parse(data));
        const o = this.other;
        this.net.push(() => { if (o.state === 'open' && o.onmessage) o.onmessage(JSON.parse(data)); });
    }
    close() {
        if (this.state === 'closed') return;
        this.state = 'closed';
        if (this.onstatechange) this.onstatechange('closed');
        const o = this.other;
        this.net.push(() => { if (o.state !== 'closed') { o.state = 'closed'; if (o.onstatechange) o.onstatechange('closed'); } });
    }
}

// ---- IO-level sides (serial unit + link endpoint, no CPU) ---------------------------------
function side(net, transport, { cgb = false, link = true } = {}) {
    const mmu = { io: new Uint8Array(128), cgbMode: cgb };
    const io = new IO(null, mmu, { handleJoypadWrite() {}, reset() {} });
    const s = { io, mmu, link: null, paused: false };
    if (link) {
        s.link = new LinkPort({ now: () => net.t });
        s.link.attachIO(io);
        if (transport) s.link.connect(transport);
    }
    return s;
}

// Advance every non-paused side by `cycles` CPU cycles (M-cycle steps), delivering messages
// every `slice` cycles.
function run(net, sides, cycles, slice = 256) {
    for (let done = 0; done < cycles; done += slice) {
        const n = Math.min(slice, cycles - done);
        for (const s of sides) if (!s.paused) for (let i = 0; i < n; i += 4) s.io.updateTimers(4);
        net.t += n * MS_PER_CYCLE;
        net.deliver();
    }
}

// Two connected sides (hello exchanged).
function linkedPair(latency = 0, opts = {}) {
    const net = new Net(latency);
    const [ta, tb] = net.pair();
    const A = side(net, ta, opts), B = side(net, tb, opts);
    run(net, [A, B], Math.ceil((latency * 2 + 1) / MS_PER_CYCLE / 4) * 4 + 256);
    assert.equal(A.link.state, 'connected');
    assert.equal(B.link.state, 'connected');
    for (const s of [A, B]) { s.mmu.io[0x0F] = 0; s.io.divCounter = 0; }
    return { net, A, B, ta, tb };
}

const IF = (s) => s.mmu.io[0x0F] & 0x08;
const SC = (s) => s.io.readByte(0xFF02);
const SB = (s) => s.io.readByte(0xFF01);

// ---- byte exchange ---------------------------------------------------------------------

test('link: master -> slave exchange, both get the other byte and a serial interrupt; master timing unchanged', () => {
    const { net, A, B } = linkedPair(0);
    const hooked = [];
    A.io.onSerialByte = (b) => hooked.push(b);
    B.io.writeByte(0xFF01, 0x99); B.io.writeByte(0xFF02, 0x80);
    A.io.writeByte(0xFF01, 0x42); A.io.writeByte(0xFF02, 0x81);
    assert.deepEqual(hooked, [0x42], 'onSerialByte still fires');
    run(net, [A, B], 4092, 4);
    assert.equal(IF(A), 0, 'not before the 8th bit');
    run(net, [A, B], 4, 4);
    assert.equal(IF(A), 8, 'master completes after exactly 4096 cycles');
    assert.equal(SB(A), 0x99);
    assert.equal(SC(A) & 0x80, 0);
    // the slave started clocking in when the request arrived (first delivery point)
    run(net, [A, B], 8, 4);
    assert.equal(IF(B), 8);
    assert.equal(SB(B), 0x42);
    assert.equal(SC(B) & 0x80, 0);
    assert.equal(A.io.serialStall, 0);
});

test('link: slave -> master direction (the other side is master), and the slave really waits for SC=$80', () => {
    const { net, A, B } = linkedPair(5);
    A.io.writeByte(0xFF01, 0xC7); A.io.writeByte(0xFF02, 0x80); // A is slave
    B.io.writeByte(0xFF01, 0x13); B.io.writeByte(0xFF02, 0x81); // B is master
    run(net, [A, B], 200000);
    assert.equal(IF(A), 8); assert.equal(IF(B), 8);
    assert.equal(SB(A), 0x13); assert.equal(SB(B), 0xC7);

    // slave not armed when the request arrives: held until the game writes SC=$80
    for (const s of [A, B]) s.mmu.io[0x0F] = 0;
    A.io.writeByte(0xFF01, 0x55); A.io.writeByte(0xFF02, 0x00);
    B.io.writeByte(0xFF01, 0x66); B.io.writeByte(0xFF02, 0x81);
    run(net, [A, B], 60000);
    assert.equal(IF(A), 0, 'unarmed slave is not clocked');
    assert.equal(IF(B), 0, 'master stalls for the reply');
    assert.equal(B.io.serialStall, 1);
    A.io.writeByte(0xFF02, 0x80);
    run(net, [A, B], 100000);
    assert.equal(IF(A), 8); assert.equal(IF(B), 8);
    assert.equal(SB(A), 0x66); assert.equal(SB(B), 0x55);
});

test('link: an unarmed slave answers with its SB after the hold window and is itself unchanged', () => {
    const { net, A, B } = linkedPair(0);
    B.io.writeByte(0xFF01, 0x77); B.io.writeByte(0xFF02, 0x00);
    A.io.writeByte(0xFF01, 0x10); A.io.writeByte(0xFF02, 0x81);
    run(net, [A, B], LINK_HOLD_CYCLES - 1024);
    assert.equal(IF(A), 0);
    run(net, [A, B], 4096);
    assert.equal(IF(A), 8);
    assert.equal(SB(A), 0x77);
    assert.equal(IF(B), 0); assert.equal(SB(B), 0x77); assert.equal(B.io.serialCycles, 0);
});

test('link: both sides master -> both complete with 0xFF on time, like with no cable', () => {
    const { net, A, B } = linkedPair(0);
    A.io.writeByte(0xFF01, 0x01); B.io.writeByte(0xFF01, 0x02);
    A.io.writeByte(0xFF02, 0x81); B.io.writeByte(0xFF02, 0x81);
    run(net, [A, B], 4092, 4);
    assert.equal(IF(A) | IF(B), 0);
    run(net, [A, B], 4, 4);
    assert.equal(IF(A), 8); assert.equal(IF(B), 8);
    assert.equal(SB(A), 0xFF); assert.equal(SB(B), 0xFF);
    // and with latency (requests cross on the wire)
    const p = linkedPair(20);
    p.A.io.writeByte(0xFF02, 0x81); p.B.io.writeByte(0xFF02, 0x81);
    run(p.net, [p.A, p.B], 400000);
    assert.equal(IF(p.A), 8); assert.equal(IF(p.B), 8);
    assert.equal(SB(p.A), 0xFF); assert.equal(SB(p.B), 0xFF);
});

test('link: CGB fast clock and double speed convert the master byte time into the slave clock', () => {
    const cases = [
        { aDs: false, bDs: false, slave: 128 },
        { aDs: false, bDs: true, slave: 256 },
        { aDs: true, bDs: false, slave: 64 },
    ];
    for (const c of cases) {
        const { net, A, B } = linkedPair(0, { cgb: true });
        A.io.doubleSpeed = c.aDs; B.io.doubleSpeed = c.bDs;
        B.io.writeByte(0xFF01, 0xAB); B.io.writeByte(0xFF02, 0x80);
        A.io.writeByte(0xFF01, 0xCD); A.io.writeByte(0xFF02, 0x83);
        run(net, [A], 4, 4); // A's request goes out and is answered at the next delivery point
        assert.equal(B.io.serialCycles, c.slave, JSON.stringify(c));
        run(net, [A, B], c.slave, 4);
        assert.equal(IF(B), 8);
        assert.equal(SB(B), 0xCD);
        run(net, [A], 128, 4);
        assert.equal(IF(A), 8, 'master: 128 cycles, reply already there');
        assert.equal(SB(A), 0xAB);
    }
});

// ---- no partner / timeout / disconnect --------------------------------------------------

test('link: attached without a partner behaves exactly like no cable', () => {
    const script = (s, net) => {
        const trace = [];
        const step = (n) => { run(net, [s], n, 4); trace.push([s.io.cyclesUntilNextIrq(), clone(s.io.save()), s.mmu.io[0x0F]]); };
        s.io.divCounter = 0x1CC;
        s.io.writeByte(0xFF01, 0x42); s.io.writeByte(0xFF02, 0x81); step(1000); step(4000);
        s.io.writeByte(0xFF01, 0x24); s.io.writeByte(0xFF02, 0x80); step(100000);
        s.mmu.cgbMode = true; s.io.writeByte(0xFF02, 0x83); step(200);
        return trace;
    };
    const net = new Net(0);
    const ref = script(side(net, null, { link: false }), net);
    const [lonely] = net.pair(); // the other end is never attached: no hello is answered
    const waiting = side(net, lonely);
    assert.equal(waiting.link.state, 'waiting');
    assert.deepEqual(script(waiting, net), ref);
    const off = side(net, null); // link endpoint without a transport
    assert.equal(off.link.state, 'off');
    assert.deepEqual(script(off, net), ref);
});

test('link: no reply -> the master stalls, then completes with 0xFF after the timeout; late replies are ignored', () => {
    const { net, A, B } = linkedPair(1500); // the request reaches B after ~1.5 s
    A.io.writeByte(0xFF01, 0x31); A.io.writeByte(0xFF02, 0x81);
    B.io.writeByte(0xFF01, 0x46); B.io.writeByte(0xFF02, 0x80);
    run(net, [A, B], 4096 + LINK_TIMEOUT_CYCLES - 4, 4096);
    assert.equal(IF(A), 0, 'still stalled');
    assert.equal(A.io.serialStall, 1);
    assert.ok(A.io.cyclesUntilNextIrq() <= 4, 'HALT skipping lands on the timeout');
    run(net, [A], 4, 4);
    assert.equal(IF(A), 8);
    assert.equal(SB(A), 0xFF);
    assert.equal(A.link.stats.timeouts, 1);
    A.mmu.io[0x0F] = 0;
    // B gets the request later, exchanges (it was armed) and replies: A ignores the stale reply
    run(net, [A, B], 4 * 4194304, 8192);
    assert.equal(IF(B), 8); assert.equal(SB(B), 0x31);
    assert.equal(IF(A), 0); assert.equal(SB(A), 0xFF);
});

test('link: a paused peer makes transfers time out and drops the stale request when it resumes', () => {
    const { net, A, B } = linkedPair(0);
    B.io.writeByte(0xFF01, 0x12); B.io.writeByte(0xFF02, 0x00); // not armed
    B.paused = true;
    A.io.writeByte(0xFF02, 0x81);
    run(net, [A, B], 4096 + LINK_TIMEOUT_CYCLES + 4096, 8192);
    assert.equal(IF(A), 8); assert.equal(SB(A), 0xFF);
    assert.ok(B.link.held, 'request held while paused');
    B.paused = false;
    const sentBefore = B.link.stats.sent;
    B.io.writeByte(0xFF02, 0x80); // resumes and arms: the old request is stale (wall time)
    run(net, [A, B], 100000);
    assert.equal(IF(B), 0);
    assert.equal(B.link.held, null);
    assert.equal(B.link.stats.sent, sentBefore, 'no reply sent for the stale request');
});

test('link: disconnect mid-transfer completes the master with 0xFF (on time, or at once when stalled)', () => {
    // before the 8th bit: completes on time with 0xFF
    let p = linkedPair(0);
    p.B.io.writeByte(0xFF02, 0x00);
    p.A.io.writeByte(0xFF01, 0x5A); p.A.io.writeByte(0xFF02, 0x81);
    run(p.net, [p.A, p.B], 2048, 4);
    p.B.link.disconnect();
    run(p.net, [p.A, p.B], 2044, 4);
    assert.equal(IF(p.A), 0);
    run(p.net, [p.A, p.B], 4, 4);
    assert.equal(IF(p.A), 8); assert.equal(SB(p.A), 0xFF);
    assert.equal(p.A.link.connected, false, 'partner gone');
    assert.equal(p.B.link.state, 'off');

    // while stalled: the transport closes (no bye) -> completes on the next M-cycle
    p = linkedPair(0);
    p.B.io.writeByte(0xFF02, 0x00);
    p.A.io.writeByte(0xFF02, 0x81);
    run(p.net, [p.A, p.B], 20000, 4);
    assert.equal(p.A.io.serialStall, 1);
    p.tb.close();
    p.net.deliver(); // A notices at its next safe point
    run(p.net, [p.A], 4, 4);
    assert.equal(IF(p.A), 8); assert.equal(SB(p.A), 0xFF);
    assert.equal(p.A.link.state, 'closed');

    // the slave side: an external-clock transfer never completes after the partner left
    p = linkedPair(0);
    p.B.io.writeByte(0xFF02, 0x80);
    p.A.link.disconnect();
    run(p.net, [p.A, p.B], 300000, 4096);
    assert.equal(IF(p.B), 0);
    assert.equal(SC(p.B) & 0x80, 0x80);
});

test('link: a third endpoint in the same room is ignored by a paired couple', () => {
    const net = new Net(0);
    const hub = [];
    const mk = () => {
        const t = { state: 'open', onmessage: null, onstatechange: null, send(msg) { const d = JSON.stringify(msg); for (const o of hub) if (o !== t) net.push(() => o.onmessage && o.onmessage(JSON.parse(d))); }, close() { this.state = 'closed'; } };
        hub.push(t);
        return t;
    };
    const A = side(net, mk()), B = side(net, mk());
    run(net, [A, B], 1024);
    const C = side(net, mk());
    run(net, [A, B, C], 1024);
    assert.equal(A.link.peer, B.link.id);
    assert.equal(B.link.peer, A.link.id);
    assert.equal(C.link.state, 'waiting');
    // C's requests are ignored too
    C.io.writeByte(0xFF02, 0x81);
    B.io.writeByte(0xFF02, 0x80);
    run(net, [A, B, C], 8192);
    assert.equal(IF(B), 0);
    assert.equal(IF(C), 8); assert.equal(SB(C), 0xFF);
});

// ---- savestates -----------------------------------------------------------------------------

test('link: savestates - a restored stalled master never deadlocks; a slave exchange in flight survives', () => {
    // A stalls waiting for a peer that never answers (paused, not armed)
    const p = linkedPair(0);
    p.B.paused = true;
    p.A.io.writeByte(0xFF01, 0x3C); p.A.io.writeByte(0xFF02, 0x81);
    run(p.net, [p.A, p.B], 50000, 4096);
    assert.equal(p.A.io.serialStall, 1);
    const state = clone(p.A.io.save());
    assert.equal(state.serialStall, 1);
    assert.equal(state.serialRx, -1);

    // 1. loaded next to an armed partner: the request is re-sent and answered
    const q = linkedPair(0);
    q.B.io.writeByte(0xFF01, 0xE1); q.B.io.writeByte(0xFF02, 0x80);
    q.A.io.load(state);
    run(q.net, [q.A, q.B], 8192, 4);
    assert.equal(IF(q.A), 8); assert.equal(SB(q.A), 0xE1);
    assert.equal(IF(q.B), 8); assert.equal(SB(q.B), 0x3C);

    // 2. loaded without a cable: completes with 0xFF at once
    const net = new Net(0);
    const solo = side(net, null, { link: false });
    solo.io.load(state);
    run(net, [solo], 4, 4);
    assert.equal(IF(solo), 8); assert.equal(SB(solo), 0xFF);

    // 3. loaded next to a partner that never answers: bounded by the timeout
    const r = linkedPair(0);
    r.B.paused = true;
    r.A.io.load(state);
    run(r.net, [r.A, r.B], LINK_TIMEOUT_CYCLES + 8, 8192);
    assert.equal(IF(r.A), 8); assert.equal(SB(r.A), 0xFF);

    // 4. a slave exchange in flight is saved with the byte being clocked in
    const s = linkedPair(0);
    s.B.io.writeByte(0xFF01, 0x0F); s.B.io.writeByte(0xFF02, 0x80);
    s.A.io.writeByte(0xFF01, 0xF0); s.A.io.writeByte(0xFF02, 0x81);
    run(s.net, [s.A], 4, 4); // B started clocking in, nothing completed yet
    assert.ok(s.B.io.serialCycles > 0);
    const slaveState = clone(s.B.io.save());
    assert.equal(slaveState.serialRx, 0xF0);
    const fresh = side(net, null, { link: false });
    fresh.io.load(slaveState);
    run(net, [fresh], 4096, 4);
    assert.equal(IF(fresh), 8); assert.equal(SB(fresh), 0xF0);
    assert.equal(SC(fresh) & 0x80, 0);
});

// ---- synthetic ROM pair: a 16-byte ping-pong protocol ---------------------------------------

function makeRom(code, isr = null) {
    const rom = new Uint8Array(0x8000);
    rom.set([0x00, 0xC3, 0x50, 0x01], 0x100); // nop; jp 0150
    const title = 'LINKTEST';
    for (let i = 0; i < title.length; i++) rom[0x134 + i] = title.charCodeAt(i);
    let sum = 0;
    for (let i = 0x134; i <= 0x14C; i++) sum = (sum - rom[i] - 1) & 0xFF;
    rom[0x14D] = sum;
    rom.set(code, 0x150);
    if (isr) { rom.set([0xC3, 0x00, 0x02], 0x58); rom.set(isr, 0x200); } // serial vector -> 0200
    return rom;
}

// Master: sends 1..16 back to back (no delay at all: relies on the link waiting for the
// slave), polls SC bit 7, logs every received byte at C100+, then C000 = 1.
const MASTER_ROM = makeRom([
    0x31, 0xFE, 0xFF,       // 0150 ld sp,FFFE
    0xAF,                   // 0153 xor a
    0xE0, 0xFF,             // 0154 ldh (FF),a      IE = 0: polling
    0x21, 0x00, 0xC1,       // 0156 ld hl,C100
    0x06, 0x01,             // 0159 ld b,1
    0x78,                   // 015B ld a,b          loop:
    0xE0, 0x01,             // 015C ldh (01),a      SB = b
    0x3E, 0x81,             // 015E ld a,81
    0xE0, 0x02,             // 0160 ldh (02),a      start, internal clock
    0xF0, 0x02,             // 0162 ldh a,(02)      wait:
    0x87,                   // 0164 add a,a
    0x38, 0xFB,             // 0165 jr c,wait
    0xF0, 0x01,             // 0167 ldh a,(01)
    0x22,                   // 0169 ld (hl+),a
    0x04,                   // 016A inc b
    0x78,                   // 016B ld a,b
    0xFE, 0x11,             // 016C cp 17
    0x20, 0xEB,             // 016E jr nz,loop
    0x3E, 0x01,             // 0170 ld a,1
    0xEA, 0x00, 0xC0,       // 0172 ld (C000),a
    0x18, 0xFE,             // 0175 jr 0175
]);

// Slave: interrupt driven. ISR logs the received byte, answers it XOR A5 next time, burns
// ~3000 cycles (the master is faster: its next request must wait), then re-arms SC=$80.
const SLAVE_ROM = makeRom([
    0x31, 0xFE, 0xFF,       // 0150 ld sp,FFFE
    0x21, 0x00, 0xC1,       // 0153 ld hl,C100
    0x3E, 0x5A,             // 0156 ld a,5A
    0xE0, 0x01,             // 0158 ldh (01),a      first answer
    0x3E, 0x08,             // 015A ld a,08
    0xE0, 0xFF,             // 015C ldh (FF),a      IE = serial
    0xAF,                   // 015E xor a
    0xE0, 0x0F,             // 015F ldh (0F),a
    0x3E, 0x80,             // 0161 ld a,80
    0xE0, 0x02,             // 0163 ldh (02),a      armed, external clock
    0xFB,                   // 0165 ei
    0x76,                   // 0166 halt
    0x00,                   // 0167 nop
    0x18, 0xFC,             // 0168 jr 0166
], [
    0xF5,                   // 0200 push af
    0xC5,                   // 0201 push bc
    0xF0, 0x01,             // 0202 ldh a,(01)
    0x22,                   // 0204 ld (hl+),a
    0xEE, 0xA5,             // 0205 xor A5
    0xE0, 0x01,             // 0207 ldh (01),a
    0x06, 0xC8,             // 0209 ld b,200
    0x05,                   // 020B dec b
    0x20, 0xFD,             // 020C jr nz,020B
    0x3E, 0x80,             // 020E ld a,80
    0xE0, 0x02,             // 0210 ldh (02),a      re-arm
    0xC1,                   // 0212 pop bc
    0xF1,                   // 0213 pop af
    0xD9,                   // 0214 reti
]);

function machine(rom, net, transport) {
    const log = console.log; console.log = () => {};
    try {
        const mmu = new MMU(), cpu = new CPU(mmu), ppu = new PPU(mmu), apu = new APU();
        const sgb = new SGB(ppu), io = new IO(cpu, mmu, sgb);
        mmu.verbose = false;
        mmu.attachPPU(ppu); mmu.attachIO(io); mmu.attachAPU(apu);
        cpu.attachBus({ ppu, apu, io });
        mmu.loadRom(rom);
        cpu.reset(mmu.cgbHardware, mmu.cgbMode); ppu.reset(); apu.reset(); io.reset();
        const link = new LinkPort({ now: () => net.t });
        link.attachIO(io);
        link.connect(transport);
        return { mmu, cpu, ppu, io, link, debt: 0 };
    } finally { console.log = log; }
}

// Runs `budget` cycles the way the frame loop does (HALT skipping included).
function runMachine(m, budget) {
    budget += m.debt;
    let c = 0;
    const { cpu, ppu, io, mmu } = m;
    while (c < budget) {
        if (cpu.halted && (mmu.ie & mmu.io[0x0F] & 0x1F) === 0) {
            let n = ppu.cyclesUntilNextEvent();
            if (io.doubleSpeed) n *= 2;
            const t = io.cyclesUntilNextIrq();
            if (t < n) n = t;
            if (budget - c < n) n = budget - c;
            n &= ~3;
            c += n > 4 ? cpu.idle(n) : cpu.step();
        } else {
            c += cpu.step();
        }
    }
    m.debt = budget - c;
}

function pingPong(latency, slice) {
    const net = new Net(latency);
    const [ta, tb] = net.pair();
    const A = machine(MASTER_ROM, net, ta), B = machine(SLAVE_ROM, net, tb);
    while (!(A.link.connected && B.link.connected)) { net.t += 1; net.deliver(); } // plugged in before the games start
    const wram = (m, a, n) => [...m.mmu.wram.slice(a - 0xC000, a - 0xC000 + n)];
    let elapsed = 0;
    while (elapsed < 30 * 4194304 && wram(A, 0xC000, 1)[0] !== 1) {
        runMachine(A, slice); runMachine(B, slice);
        elapsed += slice;
        net.t += slice * MS_PER_CYCLE;
        net.deliver();
    }
    for (let x = 0; x < 300000; x += slice) { runMachine(A, slice); runMachine(B, slice); net.t += slice * MS_PER_CYCLE; net.deliver(); } // let the slave finish its last byte
    return {
        done: wram(A, 0xC000, 1)[0], master: wram(A, 0xC100, 16), slave: wram(B, 0xC100, 16),
        seconds: elapsed / 4194304, timeouts: A.link.stats.timeouts,
    };
}

test('link: ROM pair ping-pong completes identically under 0 ms and large latency', () => {
    const expectMaster = [0x5A, ...Array.from({ length: 15 }, (_, i) => (i + 1) ^ 0xA5)];
    const expectSlave = Array.from({ length: 16 }, (_, i) => i + 1);
    const results = [
        pingPong(0, 456),       // fine slices (one scanline)
        pingPong(0, 70224),     // one display frame per slice, like the browser loop
        pingPong(30, 70224),
        pingPong(150, 70224),   // large latency
    ];
    for (const r of results) {
        assert.equal(r.done, 1, 'master finished: ' + JSON.stringify(r));
        assert.deepEqual(r.master, expectMaster);
        assert.deepEqual(r.slave, expectSlave);
        assert.equal(r.timeouts, 0);
    }
    assert.ok(results[3].seconds > results[1].seconds, 'latency costs time, not correctness');
});

// ---- throughput ------------------------------------------------------------------------------
// The master game sends COUNT bytes back to back; the slave answers from an interrupt handler.
// Two headless machines, a virtual network with `latency` ms one way. mode 'frame': both sides
// run whole display frames between message deliveries, which is what the browser loop did
// before (messages only arrive between animation frames). mode 'adaptive': both sides use
// link.sliceCycles() as the slice length, as the front end does (it yields to the event
// loop between slices while a transfer is hot). Returns bytes per second of wall time.
const BENCH_COUNT = 100;
const benchMasterRom = () => {
    const rom = new Uint8Array(MASTER_ROM);
    rom[0x16D] = BENCH_COUNT + 1; // cp COUNT+1
    return rom;
};

function bench(latency, mode) {
    const net = new Net(latency);
    const [ta, tb] = net.pair();
    const A = machine(benchMasterRom(), net, ta), B = machine(SLAVE_ROM, net, tb);
    while (!(A.link.connected && B.link.connected)) { net.t += 1; net.deliver(); }
    const done = () => A.mmu.wram[0] === 1;
    // the two emulators' frame loops are not in phase: B runs half a frame ahead
    if (mode === 'frame') { runMachine(B, 35112); }
    const t0 = net.t;
    let guard = 0;
    while (!done() && guard++ < 4e6) {
        let n = 70224;
        if (mode === 'adaptive') n = Math.min(70224, A.link.sliceCycles(), B.link.sliceCycles());
        runMachine(A, n); runMachine(B, n);
        net.t += n * MS_PER_CYCLE;
        net.deliver();
    }
    assert.ok(done(), 'finished (' + latency + ' ms, ' + mode + ')');
    const secs = (net.t - t0) / 1000;
    const got = [...A.mmu.wram.slice(0x100, 0x100 + BENCH_COUNT)];
    assert.equal(got[0], 0x5A);
    for (let i = 1; i < BENCH_COUNT; i++) assert.equal(got[i], (i ^ 0xA5) & 0xFF, 'byte ' + i + ' (' + latency + ' ms, ' + mode + ')');
    assert.equal(A.link.stats.timeouts, 0);
    return BENCH_COUNT / secs;
}

test('link: throughput - frame-sliced delivery vs adaptive slicing at 0 / 5 / 50 ms one-way latency', () => {
    const rows = [];
    for (const latency of [0, 5, 50]) {
        const before = bench(latency, 'frame'), after = bench(latency, 'adaptive');
        rows.push({ latencyMs: latency, frameSlicedBytesPerSec: +before.toFixed(1), adaptiveBytesPerSec: +after.toFixed(1), speedup: +(after / before).toFixed(1) });
    }
    if (process.env.LINK_BENCH) console.table(rows);
    assert.ok(rows[0].adaptiveBytesPerSec > 5 * rows[0].frameSlicedBytesPerSec, JSON.stringify(rows));
    assert.ok(rows[1].adaptiveBytesPerSec > 3 * rows[1].frameSlicedBytesPerSec, JSON.stringify(rows));
    assert.ok(rows[2].adaptiveBytesPerSec >= 0.95 * rows[2].frameSlicedBytesPerSec, JSON.stringify(rows)); // round-trip bound at 50 ms
});

// ---- transports -------------------------------------------------------------------------------

test('link: BroadcastTransport pairs two tabs of a room and exchanges a byte (real BroadcastChannel)', { skip: typeof BroadcastChannel !== 'function' }, async () => {
    const room = 'test-' + Math.random().toString(36).slice(2);
    const clock = { t: 0 };
    const mkSide = (r) => {
        const s = side({ t: 0 }, null);
        s.link.now = () => clock.t;
        s.link.connect(new BroadcastTransport(r));
        return s;
    };
    const A = mkSide(room), B = mkSide(room), other = mkSide(room + '-other');
    const tick = () => new Promise((r) => setTimeout(r, 5));
    for (let i = 0; i < 100 && !(A.link.connected && B.link.connected); i++) await tick();
    assert.equal(A.link.state, 'connected');
    assert.equal(B.link.state, 'connected');
    assert.equal(other.link.state, 'waiting', 'other rooms are separate');
    B.io.writeByte(0xFF01, 0x21); B.io.writeByte(0xFF02, 0x80);
    A.io.writeByte(0xFF01, 0x84); A.io.writeByte(0xFF02, 0x81);
    for (let i = 0; i < 200 && !(IF(A) && IF(B)); i++) {
        for (let k = 0; k < 256; k++) { A.io.updateTimers(4); B.io.updateTimers(4); }
        await tick();
    }
    assert.equal(SB(A), 0x21); assert.equal(SB(B), 0x84);
    A.link.disconnect();
    for (let i = 0; i < 100 && B.link.connected; i++) await tick();
    assert.equal(B.link.state, 'waiting', 'bye received');
    B.link.disconnect(); other.link.disconnect();
});

// Fake WebRTC: enough of RTCPeerConnection / RTCDataChannel for the signalling code.
function fakeRtc() {
    const registry = new Map();
    let n = 0;
    class FakeDC {
        constructor(label, opts) { this.label = label; this.opts = opts; this.readyState = 'connecting'; this.peer = null; }
        send(data) {
            if (this.readyState !== 'open') throw new Error('InvalidStateError');
            const p = this.peer;
            setTimeout(() => p.onmessage && p.onmessage({ data }), 0);
        }
        open() { this.readyState = 'open'; if (this.onopen) this.onopen(); }
        close() {
            if (this.readyState === 'closed') return;
            this.readyState = 'closed';
            if (this.onclose) this.onclose();
            const p = this.peer;
            if (p) setTimeout(() => p.close(), 0);
        }
    }
    class FakePC {
        constructor(config) {
            this.config = config; this.token = 'u' + (++n) + 'x'.repeat(10);
            registry.set(this.token, this);
            this.iceGatheringState = 'new'; this.connectionState = 'new'; this.localDescription = null;
            FakePC.instances.push(this);
        }
        sdp(type) {
            return 'v=0\r\no=- 4611731400430051336 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=group:BUNDLE 0\r\n'
                + 'a=extmap-allow-mixed\r\na=msid-semantic: WMS\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'
                + 'c=IN IP4 0.0.0.0\r\na=ice-ufrag:' + this.token + '\r\na=ice-pwd:asd88fgpdd777uzjYhagZg9pcq0D4bta\r\n'
                + 'a=ice-options:trickle\r\na=fingerprint:sha-256 7B:8B:F0:65:5F:78:E2:51:3B:AC:6F:F3:3F:46:1B:35:DC:B8:5F:64:1A:24:C2:43:F0:A1:58:D0:A1:2C:19:08\r\n'
                + 'a=setup:' + (type === 'offer' ? 'actpass' : 'active') + '\r\na=mid:0\r\na=sctp-port:5000\r\na=max-message-size:262144\r\n';
        }
        createDataChannel(label, opts) { this.dc = new FakeDC(label, opts); return this.dc; }
        async createOffer() { return { type: 'offer', sdp: this.sdp('offer') }; }
        async createAnswer() { return { type: 'answer', sdp: this.sdp('answer') }; }
        async setLocalDescription(d) {
            this.localDescription = { type: d.type, sdp: d.sdp };
            this.iceGatheringState = 'gathering';
            if (FakePC.neverGather) return;
            setTimeout(() => {
                this.localDescription = { type: d.type, sdp: d.sdp + 'a=candidate:842163049 1 udp 1677729535 192.168.1.20 50000 typ host generation 0\r\n' };
                if (this.onicecandidate) this.onicecandidate({ candidate: { candidate: 'candidate:842163049' } });
                this.iceGatheringState = 'complete';
                if (this.onicecandidate) this.onicecandidate({ candidate: null });
                if (this.onicegatheringstatechange) this.onicegatheringstatechange();
            }, 2);
        }
        async setRemoteDescription(d) {
            if (!d || typeof d.sdp !== 'string') throw new Error('bad description');
            this.remoteDescription = d;
            const other = registry.get(/a=ice-ufrag:(\S+)/.exec(d.sdp)[1]);
            if (d.type === 'answer') {
                const hostDc = this.dc, guestDc = new FakeDC(hostDc.label, hostDc.opts);
                hostDc.peer = guestDc; guestDc.peer = hostDc;
                setTimeout(() => {
                    if (other.ondatachannel) other.ondatachannel({ channel: guestDc });
                    guestDc.open(); hostDc.open();
                }, 1);
            }
        }
        close() { this.connectionState = 'closed'; if (this.dc) this.dc.close(); }
    }
    FakePC.instances = [];
    FakePC.neverGather = false;
    return FakePC;
}

test('link: offer/answer codes pack the full SDP compactly and reject wrong or damaged codes', async () => {
    const sdp = 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n' + 'a=candidate:1 1 udp 2113937151 192.168.1.20 50000 typ host\r\n'.repeat(6);
    const z = await packSignal({ type: 'offer', sdp });
    const p = await packSignal({ type: 'answer', sdp }, { compress: false });
    assert.match(z, /^GBL1Oz[A-Za-z0-9_-]+$/);
    assert.match(p, /^GBL1Ap[A-Za-z0-9_-]+$/);
    assert.ok(z.length < p.length / 2, `compressed ${z.length} vs plain ${p.length}`);
    assert.deepEqual(await unpackSignal(z, 'offer'), { type: 'offer', sdp });
    assert.deepEqual(await unpackSignal(' ' + p.slice(0, 30) + '\n' + p.slice(30) + ' ', 'answer'), { type: 'answer', sdp }, 'whitespace from copy/paste is ignored');
    await assert.rejects(() => unpackSignal(z, 'answer'), /offer code, not an answer/);
    await assert.rejects(() => unpackSignal(p, 'offer'), /answer code, not an offer/);
    await assert.rejects(() => unpackSignal('hello', 'offer'), /not a link code/);
    await assert.rejects(() => unpackSignal(z.slice(0, 20) + 'AAAA', 'offer'), /damaged/);
    await assert.rejects(() => packSignal({ type: 'rollback', sdp }), /session description/);
});

test('link: ICE servers - none by default, one STUN server only when opted in', () => {
    assert.deepEqual(rtcConfig(''), { iceServers: [] });
    assert.deepEqual(rtcConfig(undefined), { iceServers: [] });
    assert.deepEqual(rtcConfig(DEFAULT_STUN_URL), { iceServers: [{ urls: DEFAULT_STUN_URL }] });
    assert.throws(() => rtcConfig('turn:evil.example:3478'));
    assert.throws(() => rtcConfig('https://example.com/stun'));
});

test('link: WebRTC host/guest signalling with a fake RTCPeerConnection connects two link ports', async () => {
    const RTC = fakeRtc();
    const net = { t: 0 };
    const host = await createRtcHost({ RTCPeerConnection: RTC });
    assert.match(host.offer, /^GBL1O/);
    assert.deepEqual(RTC.instances[0].config, { iceServers: [] }, 'no ICE server unless asked');
    assert.equal(RTC.instances[0].dc.opts.ordered, true);
    assert.match((await unpackSignal(host.offer)).sdp, /a=candidate:/, 'offer taken after ICE gathering');
    const guest = await createRtcGuest(host.offer, { RTCPeerConnection: RTC, stunUrl: DEFAULT_STUN_URL });
    assert.deepEqual(RTC.instances[1].config, { iceServers: [{ urls: DEFAULT_STUN_URL }] });
    assert.match(guest.answer, /^GBL1A/);
    await assert.rejects(() => host.acceptAnswer(host.offer), /offer code/);

    const A = side(net, null), B = side(net, null);
    A.link.connect(host.transport); B.link.connect(guest.transport);
    assert.equal(A.link.state, 'connecting');
    await host.acceptAnswer(guest.answer);
    const tick = () => new Promise((r) => setTimeout(r, 2));
    for (let i = 0; i < 100 && !(A.link.connected && B.link.connected); i++) await tick();
    assert.equal(A.link.state, 'connected'); assert.equal(B.link.state, 'connected');

    B.io.writeByte(0xFF01, 0x6B); B.io.writeByte(0xFF02, 0x80);
    A.io.writeByte(0xFF01, 0xB6); A.io.writeByte(0xFF02, 0x81);
    for (let i = 0; i < 100 && !(IF(A) && IF(B)); i++) {
        for (let k = 0; k < 256; k++) { A.io.updateTimers(4); B.io.updateTimers(4); }
        await tick();
    }
    assert.equal(SB(A), 0x6B); assert.equal(SB(B), 0xB6);

    // garbage on the data channel is ignored
    B.link.transport.channel.onmessage({ data: '{not json' });
    B.link.transport.channel.onmessage({ data: 'x'.repeat(5000) });
    A.link.disconnect();
    for (let i = 0; i < 100 && B.link.state !== 'closed'; i++) await tick();
    assert.equal(B.link.state, 'closed');

    // gathering that never finishes still yields a code after the timeout
    RTC.neverGather = true;
    const slow = await createRtcHost({ RTCPeerConnection: RTC, gatherTimeoutMs: 20 });
    assert.match(slow.offer, /^GBL1O/);
    slow.transport.close();
});

test('link: sliceCycles - Infinity when idle or unconnected, fast while a transfer is hot, back to idle after', () => {
    const lone = side(new Net(0), null);
    assert.equal(lone.link.sliceCycles(), Infinity);
    const { net, A, B } = linkedPair(0);
    assert.equal(A.link.sliceCycles(), Infinity);
    B.io.writeByte(0xFF02, 0x80);
    assert.equal(B.link.sliceCycles(), LINK_FAST_SLICE, 'arming makes it hot');
    A.io.writeByte(0xFF02, 0x81);
    assert.equal(A.link.sliceCycles(), LINK_FAST_SLICE);
    run(net, [A, B], 8192, 4);
    assert.equal(IF(A), 8);
    assert.equal(A.link.sliceCycles(), LINK_FAST_SLICE, 'still hot right after');
    run(net, [A, B], LINK_HOT_CYCLES + 8192, 4096);
    assert.equal(A.link.sliceCycles(), Infinity);
    assert.equal(B.link.sliceCycles(), Infinity);
    // a master waiting for an unresponsive peer keeps polling
    B.paused = true;
    A.io.writeByte(0xFF02, 0x81);
    run(net, [A], LINK_HOT_CYCLES + 100000, 4096);
    assert.equal(A.link.sliceCycles(), LINK_FAST_SLICE, 'reply pending');
});

test('link: aux side channel - typed JSON messages reach the paired peer only; validated; not part of the byte protocol', () => {
    const { net, A, B, ta } = linkedPair(3);
    const got = [], other = [];
    const off = B.link.onAux('ir', (p) => got.push(p));
    B.link.onAux('other', (p) => other.push(p));
    assert.equal(A.link.sendAux('ir', { on: true, t: 123 }), true);
    A.link.sendAux('ir', 0); A.link.sendAux('other', 'x'); A.link.sendAux('nobody-listens', [1]);
    assert.deepEqual(got, [], 'delivered with the network latency');
    run(net, [A, B], 40000);
    assert.deepEqual(got, [{ on: true, t: 123 }, 0]);
    assert.deepEqual(other, ['x']);
    off();
    A.link.sendAux('ir', 1);
    run(net, [A, B], 40000);
    assert.equal(got.length, 2, 'unsubscribed');
    // does not disturb transfers
    B.io.writeByte(0xFF01, 0x44); B.io.writeByte(0xFF02, 0x80);
    A.io.writeByte(0xFF01, 0x11); A.io.writeByte(0xFF02, 0x81);
    A.link.sendAux('ir', 'during');
    run(net, [A, B], 60000);
    assert.equal(SB(A), 0x44); assert.equal(SB(B), 0x11);
    // validation (sender side)
    assert.throws(() => A.link.sendAux('BAD TYPE', 1), /Aux type/);
    assert.throws(() => A.link.sendAux('ir', 'x'.repeat(AUX_MAX_JSON)), /larger/);
    assert.throws(() => A.link.onAux('', () => {}), /Aux type/);
    assert.throws(() => B.link.onAux('ir', null), /function/);
    // receiver side: oversized or malformed aux from the wire is dropped, handlers that throw do not break the link
    const errs = console.error; console.error = () => {};
    B.link.onAux('boom', () => { throw new Error('x'); });
    B.link.onAux('big', (p) => got.push(p));
    try {
        const m = (k, d) => ({ p: 'gbl', v: 1, from: A.link.id, t: 'aux', k, d });
        B.link.receive(m('boom', 1)); B.link.receive(m('big', 'y'.repeat(AUX_MAX_JSON + 10))); B.link.receive(m(5, 1)); B.link.receive(m('ir'));
        B.link.receive({ ...m('big', 1), from: 'stranger' });
    } finally { console.error = errs; }
    assert.equal(got.length, 2, 'nothing extra delivered');
    // not connected: sendAux reports false
    B.link.disconnect();
    assert.equal(B.link.sendAux('ir', 1), false);
    assert.equal(ta.sent.filter((m) => m.t === 'aux').length, 6);
});

test('link: user supplied ICE servers (STUN/TURN) are validated, normalised and passed to WebRTC; none by default', async () => {
    assert.deepEqual(validateIceServers(undefined), []);
    assert.deepEqual(validateIceServers([{ urls: ' stun:stun.example.org:3478 ', extra: 1 }]), [{ urls: 'stun:stun.example.org:3478' }]);
    const turn = { urls: ['turn:turn.example.org:3478?transport=udp', 'turns:turn.example.org:5349'], username: 'u', credential: 'p' };
    assert.deepEqual(validateIceServers([turn]), [turn]);
    for (const bad of [
        'stun:x', [null], [{}], [{ urls: [] }], [{ urls: 'http://x/y' }], [{ urls: 'turn:t.example:3478' }],
        [{ urls: 'turn:t.example:3478', username: 'u' }], [{ urls: 'stun:a b' }], [{ urls: 'stun:x', username: 5 }],
        [{ urls: 'stun:x', credential: '' }], Array.from({ length: 9 }, () => ({ urls: 'stun:x' })),
        [{ urls: 'turn:x:1', username: 'u'.repeat(600), credential: 'p' }], [{ urls: ['stun:a', 'stun:b', 'stun:c', 'stun:d', 'stun:e'] }],
    ]) assert.throws(() => validateIceServers(bad), Error, JSON.stringify(bad).slice(0, 60));
    assert.deepEqual(rtcConfig('', [turn]), { iceServers: [turn] });
    assert.deepEqual(rtcConfig(DEFAULT_STUN_URL, [turn]), { iceServers: [turn, { urls: DEFAULT_STUN_URL }] });

    const link = new LinkPort();
    assert.deepEqual(link.getIceServers(), []);
    assert.deepEqual(link.rtcOptions({ stunUrl: '' }), { stunUrl: '', iceServers: [] });
    assert.deepEqual(link.setIceServers([turn]), [turn]);
    assert.throws(() => link.setIceServers([{ urls: 'bogus' }]));
    assert.deepEqual(link.getIceServers(), [turn], 'a rejected list keeps the old one');
    link.getIceServers()[0].urls.push('stun:mutated'); // copies: the stored list is safe
    assert.deepEqual(link.getIceServers(), [turn]);
    assert.deepEqual(new LinkPort({ iceServers: [{ urls: 'stun:a.example:1' }] }).getIceServers(), [{ urls: 'stun:a.example:1' }]);
    assert.throws(() => new LinkPort({ iceServers: 'x' }));

    const RTC = fakeRtc();
    await createRtcHost(link.rtcOptions({ RTCPeerConnection: RTC }));
    assert.deepEqual(RTC.instances[0].config, { iceServers: [turn] });
    link.setIceServers([]);
    const g = await createRtcHost(link.rtcOptions({ RTCPeerConnection: RTC }));
    assert.deepEqual(RTC.instances[1].config, { iceServers: [] }, 'cleared: nothing is contacted');
    g.transport.close();
});

// ---- front end (js/main.js LINK block) with the fake DOM; runs last: it installs globals ----

test('link UI: same-browser connect from the menu; turbo and rewind refused while linked; disconnect', { skip: typeof BroadcastChannel !== 'function' }, async () => {
    const { installFakeDom, makeRom: makeSynthRom } = await import('./fake-dom.mjs');
    const env = installFakeDom({ indexHtml: fileURLToPath(new URL('../index.html', import.meta.url)) });
    const saved = { log: console.log, warn: console.warn, info: console.info, error: console.error };
    console.log = console.warn = console.info = console.error = () => {};
    const room = 'ui-' + Math.random().toString(36).slice(2);
    const tick = () => new Promise((r) => setTimeout(r, 5));
    let peer = null, gb = null;
    try {
        await import('../js/main.js');
        gb = env.window.gb;
        assert.ok(gb.link instanceof LinkPort);
        assert.equal(gb.io.link, gb.link);
        assert.equal(env.el('link-status').textContent, 'NOT CONNECTED');
        assert.equal(env.el('link-disconnect').disabled, true);
        gb.bootRom(makeSynthRom(), 'synth.gb');

        // mode switch shows the matching panel
        env.el('link-mode').value = 'host';
        env.el('link-mode').dispatch('change');
        assert.equal(env.el('link-host').hidden, false);
        assert.equal(env.el('link-local').hidden, true);
        env.el('link-mode').value = 'local';
        env.el('link-mode').dispatch('change');
        assert.equal(env.el('link-local').hidden, false);

        gb.toggleTurbo();
        assert.equal(gb.turboMode, true, 'turbo works while not linked');
        peer = side({ t: 0 }, null);
        peer.link.connect(new BroadcastTransport(room));
        env.el('link-room').value = room;
        env.el('link-local-connect').dispatch('click');
        assert.equal(gb.turboMode, false, 'linking switches turbo off');
        for (let i = 0; i < 100 && !gb.link.connected; i++) await tick();
        assert.equal(env.el('link-status').textContent, 'CONNECTED');
        assert.equal(env.el('link-disconnect').disabled, false);
        assert.equal(JSON.parse(env.localStorage.getItem('gb_link')).room, room, 'room remembered');

        gb.toggleTurbo();
        assert.equal(gb.turboMode, false, 'turbo refused while linked');
        assert.match(env.el('status-text').textContent, /Turbo is off while the link cable is in use/);
        gb.rewindOn = true;
        gb.setRewind('key', true);
        assert.equal(gb.rewinding, false, 'rewind refused while linked');
        gb.setRewind('key', false);

        env.el('link-disconnect').dispatch('click');
        assert.equal(gb.link.state, 'off');
        assert.equal(env.el('link-status').textContent, 'NOT CONNECTED');
        for (let i = 0; i < 100 && peer.link.connected; i++) await tick();
        assert.equal(peer.link.state, 'waiting', 'the partner got the bye');
        gb.toggleTurbo();
        assert.equal(gb.turboMode, true, 'turbo allowed again');
    } finally {
        if (gb) { gb.stop(); gb.link.disconnect(); }
        if (peer) peer.link.disconnect();
        Object.assign(console, saved);
        env.uninstall();
    }
});
