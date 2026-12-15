import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IO } from '../js/io.js';

// ---- helpers ----
function mk() {
    const mmu = { io: new Uint8Array(128) };
    const sgbWrites = [];
    const sgb = { handleJoypadWrite(v) { sgbWrites.push(v); }, reset() { } };
    const io = new IO(null, mmu, sgb); // no `document` in Node: DOM binding is skipped
    return { io, mmu, sgbWrites };
}

// Feed `total` T-cycles in instruction-sized chunks.
function run(io, total, chunk = 4) {
    for (let done = 0; done < total; done += chunk) io.updateTimers(Math.min(chunk, total - done));
}

const PERIOD = { 0: 1024, 1: 16, 2: 64, 3: 256 };

test('TIMA rate for every TAC clock select', () => {
    for (const sel of [0, 1, 2, 3]) {
        for (const chunk of [4, 8, 12, 24]) {
            const { io } = mk();
            io.writeByte(0xFF07, 0x04 | sel);
            const ticks = 40;
            run(io, PERIOD[sel] * ticks, chunk);
            assert.equal(io.readByte(0xFF05), ticks, `TAC=${sel} chunk=${chunk}`);
            // One cycle short of the next tick: no increment yet.
            run(io, PERIOD[sel] - 4, 4);
            assert.equal(io.readByte(0xFF05), ticks);
            run(io, 4, 4);
            assert.equal(io.readByte(0xFF05), ticks + 1);
        }
    }
});

test('TIMA does not count while the timer is disabled; DIV always counts', () => {
    const { io } = mk();
    io.writeByte(0xFF07, 0x01); // clock select set, enable bit clear
    run(io, 256 * 10);
    assert.equal(io.readByte(0xFF05), 0);
    assert.equal(io.readByte(0xFF04), 10);
    assert.equal(io.readByte(0xFF07), 0xF9);
});

test('DIV is the upper byte of a 16-bit counter that wraps', () => {
    const { io } = mk();
    run(io, 0xFF00, 16);
    assert.equal(io.readByte(0xFF04), 0xFF);
    run(io, 0x100 + 8, 4);
    assert.equal(io.divCounter, 8);
    assert.equal(io.readByte(0xFF04), 0);
});

test('timer keeps exact rate across the 16-bit divider wrap', () => {
    const { io } = mk();
    io.writeByte(0xFF07, 0x04); // 1024-cycle period
    run(io, 0x10000 * 3, 20);
    assert.equal(io.readByte(0xFF05), (0x10000 * 3 / 1024) & 0xFF); // 192
});

test('TIMA overflow reloads TMA and requests the timer interrupt', () => {
    const { io, mmu } = mk();
    io.writeByte(0xFF06, 0xAB);
    io.writeByte(0xFF05, 0xFE);
    io.writeByte(0xFF07, 0x05); // 16-cycle period
    run(io, 16);
    assert.equal(io.readByte(0xFF05), 0xFF);
    assert.equal(mmu.io[0x0F] & 0x04, 0);
    run(io, 16);
    assert.equal(io.readByte(0xFF05), 0x00); // overflowed: reads 00 for 4 more cycles
    assert.equal(mmu.io[0x0F] & 0x04, 0);
    run(io, 4);
    assert.equal(io.readByte(0xFF05), 0xAB);
    assert.equal(mmu.io[0x0F] & 0x04, 0x04);
    // Keeps counting from TMA
    run(io, 16 * 3);
    assert.equal(io.readByte(0xFF05), 0xAE);
});

test('overflow with TMA=0xFF requests an interrupt on every tick', () => {
    const { io, mmu } = mk();
    io.writeByte(0xFF06, 0xFF);
    io.writeByte(0xFF05, 0xFF);
    io.writeByte(0xFF07, 0x05);
    run(io, 4); // align: the first overflow is observed 4 cycles after its edge
    for (let i = 0; i < 5; i++) {
        mmu.io[0x0F] = 0;
        run(io, 16);
        assert.equal(mmu.io[0x0F], 0x04);
        assert.equal(io.readByte(0xFF05), 0xFF);
    }
});

test('writing DIV resets the divider and delays the next TIMA tick', () => {
    const { io } = mk();
    io.writeByte(0xFF07, 0x04); // 1024-cycle period, bit 9
    run(io, 500);
    io.writeByte(0xFF04, 0x12); // any value resets
    assert.equal(io.readByte(0xFF04), 0);
    assert.equal(io.divCounter, 0);
    run(io, 1020);
    assert.equal(io.readByte(0xFF05), 0); // would have ticked at 1024 without the reset
    run(io, 4);
    assert.equal(io.readByte(0xFF05), 1);
});

test('writing DIV while the selected bit is 1 ticks TIMA (falling edge)', () => {
    const { io } = mk();
    io.writeByte(0xFF07, 0x05); // bit 3
    run(io, 8);                 // counter = 8: bit 3 set
    io.writeByte(0xFF04, 0);
    assert.equal(io.readByte(0xFF05), 1);

    // Bit clear at the time of the write: no tick
    run(io, 4);                 // counter = 4
    io.writeByte(0xFF04, 0);
    assert.equal(io.readByte(0xFF05), 1);

    // Timer disabled: no tick even if the bit is set
    io.writeByte(0xFF07, 0x01);
    run(io, 8);
    io.writeByte(0xFF04, 0);
    assert.equal(io.readByte(0xFF05), 1);
});

test('DIV reset can cause TIMA overflow and interrupt', () => {
    const { io, mmu } = mk();
    io.writeByte(0xFF06, 0x42);
    io.writeByte(0xFF05, 0xFF);
    io.writeByte(0xFF07, 0x07); // bit 7
    run(io, 0x80);
    io.writeByte(0xFF04, 0);
    assert.equal(io.readByte(0xFF05), 0x00); // reload is delayed by 4 cycles
    run(io, 4);
    assert.equal(io.readByte(0xFF05), 0x42);
    assert.equal(mmu.io[0x0F] & 0x04, 0x04);
});

test('resetDiv (used by STOP) behaves like a DIV write', () => {
    const { io } = mk();
    run(io, 0x1234);
    io.resetDiv();
    assert.equal(io.divCounter, 0);
});

test('disabling the timer while the selected bit is 1 ticks TIMA', () => {
    const { io } = mk();
    io.writeByte(0xFF07, 0x05);
    run(io, 8); // bit 3 set
    io.writeByte(0xFF07, 0x01);
    assert.equal(io.readByte(0xFF05), 1);
    io.writeByte(0xFF07, 0x05);
    io.writeByte(0xFF07, 0x05); // rewriting same value: no edge
    assert.equal(io.readByte(0xFF05), 1);
});

test('KEY1 speed switch register', () => {
    const { io } = mk();
    assert.equal(io.readByte(0xFF4D), 0x7E);
    io.writeByte(0xFF4D, 0x01);
    assert.equal(io.prepareSpeedSwitch, true);
    assert.equal(io.readByte(0xFF4D), 0x7F);
    io.doubleSpeed = true;
    io.prepareSpeedSwitch = false;
    assert.equal(io.readByte(0xFF4D), 0xFE);
});

// ---- Joypad ----
test('P1 read: upper bits read 1, selected group reports pressed buttons as 0', () => {
    const { io, sgbWrites } = mk();
    io.writeByte(0xFF00, 0x30); // nothing selected
    assert.equal(io.readByte(0xFF00), 0xFF);
    io.buttons.a = true; io.buttons.start = true; io.buttons.left = true;
    io.writeByte(0xFF00, 0x10); // select action buttons (P15 low)
    assert.equal(io.readByte(0xFF00), 0xC0 | 0x10 | 0x06);
    io.writeByte(0xFF00, 0x20); // select directions (P14 low)
    assert.equal(io.readByte(0xFF00), 0xC0 | 0x20 | 0x0D);
    io.writeByte(0xFF00, 0x00); // both
    assert.equal(io.readByte(0xFF00), 0xC0 | 0x04);
    assert.deepEqual(sgbWrites, [0x30, 0x10, 0x20, 0x00]);
});

test('joypad interrupt only on released -> pressed transitions', () => {
    const { io, mmu } = mk();
    io.writeByte(0xFF00, 0x10); // action buttons selected
    io.setButton('a', true);
    assert.equal(mmu.io[0x0F] & 0x10, 0x10);
    mmu.io[0x0F] = 0;
    io.setButton('a', true); // key repeat
    assert.equal(mmu.io[0x0F], 0);
    io.setButton('a', false);
    assert.equal(mmu.io[0x0F], 0);
    assert.equal(io.buttons.a, false);
    io.setButton('a', true);
    assert.equal(mmu.io[0x0F], 0x10);
});

// ---- State ----
test('save/load round trip and tolerant loading of old savestates', () => {
    const { io } = mk();
    io.writeByte(0xFF07, 0x06); io.writeByte(0xFF06, 0x11); io.writeByte(0xFF05, 0x22);
    run(io, 1000);
    const s = JSON.parse(JSON.stringify(io.save()));
    const b = mk().io;
    b.load(s);
    assert.deepEqual(b.save(), io.save());

    // Old format: unbounded divCounter plus fields that no longer exist
    const c = mk().io;
    c.load({ joypadState: 0xFF, div: 0, tima: 5, tma: 6, tac: 5, divCounter: 0x123456789, timaCounter: 12, prepareSpeedSwitch: false, doubleSpeed: true });
    assert.equal(c.divCounter, 0x6789);
    assert.equal(c.readByte(0xFF04), 0x67);
    assert.equal(c.tima, 5);
    assert.equal(c.doubleSpeed, true);
    run(c, 16);
    assert.equal(c.tima, 6);
});

test('reset clears timer and speed state', () => {
    const { io } = mk();
    io.writeByte(0xFF07, 0x05); run(io, 100); io.doubleSpeed = true;
    io.reset();
    // DMG post-boot divider phase (mooneye boot_div-dmgABCmgb); P1 reads CF after boot
    assert.deepEqual([io.divCounter, io.tima, io.tma, io.tac, io.doubleSpeed], [0xABCC, 0, 0, 0, false]);
    assert.equal(io.readByte(0xFF00), 0xCF);
});

// ---- Serial ----
const IF = (mmu) => mmu.io[0x0F];

test('serial: SB/SC storage and unused-bit masks (DMG and CGB)', () => {
    const { io, mmu } = mk();
    assert.equal(io.readByte(0xFF02), 0x7E);
    io.writeByte(0xFF01, 0x5A);
    assert.equal(io.readByte(0xFF01), 0x5A);
    io.writeByte(0xFF02, 0x02); // DMG: bit 1 does not exist
    assert.equal(io.readByte(0xFF02), 0x7E);
    mmu.cgbMode = true;
    assert.equal(io.readByte(0xFF02), 0x7C);
    io.writeByte(0xFF02, 0x02);
    assert.equal(io.readByte(0xFF02), 0x7E);
});

test('serial: internal clock transfer takes 4096 cycles, sets SB=FF, clears SC bit 7, raises IF bit 3', () => {
    const { io, mmu } = mk();
    const sent = [];
    io.onSerialByte = (b) => sent.push(b);
    io.writeByte(0xFF01, 0x42);
    io.writeByte(0xFF02, 0x81);
    assert.deepEqual(sent, [0x42]);
    assert.equal(io.readByte(0xFF02), 0xFF);
    run(io, 4092);
    assert.equal(IF(mmu) & 0x08, 0);
    assert.equal(io.readByte(0xFF02) & 0x80, 0x80);
    assert.equal(io.readByte(0xFF01), 0x7F, 'after the 7th bit clock the first byte is gone, 1s shifted in');
    run(io, 4);
    assert.equal(IF(mmu) & 0x08, 0x08);
    assert.equal(io.readByte(0xFF01), 0xFF);
    assert.equal(io.readByte(0xFF02), 0x7F);
    // no repeat
    mmu.io[0x0F] = 0;
    run(io, 10000);
    assert.equal(IF(mmu), 0);
    assert.deepEqual(sent, [0x42]);
});

test('serial: serialIn supplies the received byte; rewriting SC restarts; clearing bit 7 aborts', () => {
    const { io, mmu } = mk();
    io.serialIn = () => 0x3C;
    io.writeByte(0xFF02, 0x81);
    run(io, 4096);
    assert.equal(io.readByte(0xFF01), 0x3C);
    io.writeByte(0xFF02, 0x81);
    run(io, 4000);
    io.writeByte(0xFF02, 0x01); // abort
    mmu.io[0x0F] = 0;
    run(io, 8000);
    assert.equal(IF(mmu), 0);
});

test('serial: CGB fast clock is 128 cycles per byte; double speed does not change CPU-cycle timing', () => {
    for (const dbl of [false, true]) {
        const { io, mmu } = mk();
        mmu.cgbMode = true; io.doubleSpeed = dbl;
        io.writeByte(0xFF02, 0x83);
        run(io, 124);
        assert.equal(IF(mmu) & 8, 0);
        run(io, 4);
        assert.equal(IF(mmu) & 8, 8);
        // normal clock on CGB (started on a serial clock edge: DIV bits 0-8 clear)
        mmu.io[0x0F] = 0;
        io.divCounter = 0;
        io.writeByte(0xFF02, 0x81);
        run(io, 4092);
        assert.equal(IF(mmu), 0);
        run(io, 4);
        assert.equal(IF(mmu) & 8, 8);
    }
    // On DMG bit 1 is ignored
    const { io, mmu } = mk();
    io.writeByte(0xFF02, 0x83);
    run(io, 128);
    assert.equal(IF(mmu), 0);
});

// Counter position that the serial master clock would have without any DIV write: it is high while
// divider bit 8 (bit 3 for the CGB fast clock) is set. Tests that poke divCounter directly must keep it.
function setDiv(io, v, fast = false) { io.divCounter = v; io.serialClock = ((v >> (fast ? 3 : 8)) & 1) === 1; }

test('serial: the internal clock is the divider (end = counter aligned to 256 + 4096, Gambatte)', () => {
    const { io, mmu } = mk();
    // bit 8 clear: the first shift is the 2nd falling edge of bit 7, the 8th is 4096 - (c & 255) away
    setDiv(io, 0x0CC);
    io.writeByte(0xFF02, 0x81);
    assert.equal(io.serialCycles, 4096 - 0xCC);
    // bit 8 set: the start forces the high master clock through its edge: the same end
    mmu.io[0x0F] = 0; io.writeByte(0xFF02, 0x01);
    setDiv(io, 0x1CC);
    io.writeByte(0xFF02, 0x81);
    assert.equal(io.serialCycles, 4096 - 0xCC);
    run(io, io.serialCycles - 4);
    assert.equal(IF(mmu) & 8, 0);
    run(io, 4);
    assert.equal(IF(mmu) & 8, 8);
    // CGB fast clock follows divider bit 2 (a bit every 16 cycles)
    mmu.io[0x0F] = 0; mmu.cgbMode = true;
    setDiv(io, 0x0C, true);
    io.writeByte(0xFF02, 0x83);
    assert.equal(io.serialCycles, 128 - 4);
    run(io, 124 - 4);
    assert.equal(IF(mmu) & 8, 0);
    run(io, 4);
    assert.equal(IF(mmu) & 8, 8);
});

test('serial: SB shifts one bit per serial clock (7F just before the end); SB writes join the shifting', () => {
    const { io } = mk();
    io.writeByte(0xFF01, 0x00);
    io.writeByte(0xFF02, 0x81);
    const seen = [];
    for (let i = 0; i < 8; i++) { run(io, 512); seen.push(io.readByte(0xFF01)); }
    assert.deepEqual(seen, [0x01, 0x03, 0x07, 0x0F, 0x1F, 0x3F, 0x7F, 0xFF]);
    // a write in the middle: later clocks shift the new value
    io.writeByte(0xFF01, 0x00);
    io.writeByte(0xFF02, 0x81);
    run(io, 1024);
    io.writeByte(0xFF01, 0x80);
    run(io, 512);
    assert.equal(io.readByte(0xFF01), 0x01);
});

test('serial: external clock with no partner never completes and does not call the hook', () => {
    const { io, mmu } = mk();
    let calls = 0;
    io.onSerialByte = () => calls++;
    io.writeByte(0xFF01, 0x99);
    io.writeByte(0xFF02, 0x80);
    run(io, 100000, 400);
    assert.equal(IF(mmu), 0);
    assert.equal(io.readByte(0xFF02) & 0x80, 0x80);
    assert.equal(io.readByte(0xFF01), 0x99);
    assert.equal(calls, 0);
    assert.equal(io.cyclesUntilNextIrq(), 0x10000);
});

test('serial: state is saved/loaded; old savestates load', () => {
    const { io, mmu } = mk();
    io.writeByte(0xFF01, 7); io.writeByte(0xFF02, 0x81); run(io, 1000);
    const b = mk(); b.io.load(JSON.parse(JSON.stringify(io.save())));
    run(b.io, 3095); assert.equal(b.mmu.io[0x0F] & 8, 0);
    run(b.io, 4); assert.equal(b.mmu.io[0x0F] & 8, 8);
    const c = mk();
    c.io.load({ tima: 1, tma: 2, tac: 4, divCounter: 0 });
    assert.equal(c.io.serialCycles, 0);
    assert.equal(c.io.readByte(0xFF02), 0x7E);
});

// ---- TIMA overflow delay ----
test('TIMA overflow: reads 00 for 4 cycles, then TMA + IF; a TIMA write in the window cancels both', () => {
    const { io, mmu } = mk();
    io.writeByte(0xFF06, 0x77); io.writeByte(0xFF05, 0xFF); io.writeByte(0xFF07, 0x05);
    run(io, 16);                                  // edge at cycle 16
    assert.equal(io.readByte(0xFF05), 0x00);
    assert.equal(IF(mmu) & 4, 0);
    io.writeByte(0xFF05, 0x33);                   // cancel
    run(io, 4);
    assert.equal(io.readByte(0xFF05), 0x33);
    assert.equal(IF(mmu) & 4, 0);

    // TMA write during the delay is picked up
    const t = mk();
    t.io.writeByte(0xFF05, 0xFF); t.io.writeByte(0xFF07, 0x05);
    run(t.io, 16);
    t.io.writeByte(0xFF06, 0x99);
    run(t.io, 4);
    assert.equal(t.io.readByte(0xFF05), 0x99);
    assert.equal(t.mmu.io[0x0F] & 4, 4);

    // Delay can end mid-call
    const u = mk();
    u.io.writeByte(0xFF05, 0xFF); u.io.writeByte(0xFF07, 0x05); u.io.writeByte(0xFF06, 5);
    u.io.updateTimers(18);
    assert.equal(u.io.readByte(0xFF05), 0); assert.equal(u.mmu.io[0x0F] & 4, 0);
    u.io.updateTimers(2);
    assert.equal(u.io.readByte(0xFF05), 5); assert.equal(u.mmu.io[0x0F] & 4, 4);
});

// ---- TIMA reload window at T-cycle resolution ----
// Overflow edge at counter time E = 16. A write strobe at E + d (counter clocked through it):
// cycle A (d in 0..3) cancels, cycle B (d in 4..7) is overridden by TMA, from d = 8 it sticks.
test('TIMA reload window: cycle A / cycle B boundaries for every T-cycle offset', () => {
    for (let d = 0; d <= 9; d++) {
        const { io, mmu } = mk();
        io.writeByte(0xFF06, 0x77); io.writeByte(0xFF05, 0xFF); io.writeByte(0xFF07, 0x05);
        io.updateTimers(16 + d);
        io.writeByte(0xFF05, 0x33);
        io.updateTimers(16);
        const [tima, irq] = [io.readByte(0xFF05), IF(mmu) & 4];
        if (d < 4) assert.deepEqual([tima, irq], [0x34, 0], `d=${d}: cycle A write cancels (then one tick)`);
        else if (d < 8) assert.deepEqual([tima, irq], [0x78, 4], `d=${d}: cycle B write ignored (TMA, then one tick)`);
        else assert.deepEqual([tima, irq], [0x34, 4], `d=${d}: plain write`);
    }
    for (let d = 0; d <= 9; d++) {
        const { io } = mk();
        io.writeByte(0xFF06, 0x77); io.writeByte(0xFF05, 0xFF); io.writeByte(0xFF07, 0x05);
        io.updateTimers(16 + d);
        io.writeByte(0xFF06, 0x99);
        const tima = io.readByte(0xFF05);
        if (d < 4) assert.equal(tima, 0, `d=${d}: still 00 in cycle A`);
        else if (d < 8) assert.equal(tima, 0x99, `d=${d}: cycle B TMA write goes into TIMA`);
        else assert.equal(tima, 0x77, `d=${d}: TIMA keeps the reloaded value`);
    }
});

// ---- DIV write edge cases ----
test('DIV write: falling edge of the selected bit ticks TIMA, for every clock select and speed', () => {
    for (const sel of [0, 1, 2, 3]) {
        const bit = { 0: 9, 1: 3, 2: 5, 3: 7 }[sel];
        for (const ds of [false, true]) {
            for (const set of [false, true]) {
                const { io } = mk();
                io.doubleSpeed = ds; // the counter runs at the CPU clock: same bits in both speeds
                io.writeByte(0xFF07, 0x04 | sel);
                io.divCounter = set ? (1 << bit) : 0;
                io.writeByte(0xFF04, 0x12);
                assert.equal(io.divCounter, 0);
                assert.equal(io.readByte(0xFF05), set ? 1 : 0, `sel=${sel} ds=${ds} bit=${set}`);
            }
        }
    }
    // TIMA at FF: the DIV-write edge overflows it and starts the reload delay
    const { io, mmu } = mk();
    io.writeByte(0xFF05, 0xFF); io.writeByte(0xFF06, 0x42); io.writeByte(0xFF07, 0x05);
    io.divCounter = 8;
    io.writeByte(0xFF04, 0);
    assert.equal(io.readByte(0xFF05), 0);
    io.updateTimers(4);
    assert.deepEqual([io.readByte(0xFF05), IF(mmu) & 4], [0x42, 4]);
    // the restarted counter times the next edge: 16 cycles from the write
    io.updateTimers(11); assert.equal(io.readByte(0xFF05), 0x42);
    io.updateTimers(1); assert.equal(io.readByte(0xFF05), 0x43);
});

// Bit-level reference of SameBoy's serial clock (timing.c GB_serial_master_edge / GB_set_internal_div_counter,
// memory.c GB_IO_SC): returns the T-cycle (counted from the SC write) at which the 8th bit is shifted, with
// one DIV write 'resetAt' cycles after the start (-1: none).
function serialRef(startCounter, resetAt) {
    let counter = startCounter, clock = ((startCounter >> 8) & 1) === 1, count = 0;
    if (clock) clock = false; // the SC write forces a high master clock through its edge (no shift: no transfer yet)
    const edge = () => { clock = !clock; if (!clock && ++count === 8) return true; return false; };
    for (let t = 1; t < 100000; t++) {
        const old = counter;
        counter = (counter + 1) & 0xFFFF;
        if ((old & ~counter & 0x80) && edge()) return t;
        if (t === resetAt) {
            if ((counter & 0x80) && edge()) return t;
            counter = 0;
        }
    }
    return -1;
}

test('DIV write during a serial transfer: bit clocks follow the restarted counter (SameBoy master clock)', () => {
    for (const start of [0, 0x40, 0xCC, 0x100, 0x1CC, 0x1FF]) {
        for (const at of [-1, 50, 200, 300, 520, 700, 1000, 1300, 3000, 3900]) {
            const { io, mmu } = mk();
            setDiv(io, start);
            io.writeByte(0xFF01, 0x55); io.writeByte(0xFF02, 0x81);
            const want = serialRef(start, at);
            let t = 0, fired = 0;
            while (t < want + 8 && !fired) {
                if (t === at) io.writeByte(0xFF04, 0);
                io.updateTimers(1); t++;
                if (IF(mmu) & 8) fired = t;
            }
            assert.equal(fired, want, `start=${start.toString(16)} resetAt=${at}`);
        }
    }
});

test('serial: the interrupt acknowledge swallows a request raised right behind it (Gambatte ackIrq)', () => {
    const { io, mmu } = mk();
    // timer: TIMA overflowed, IF raised 4 T-cycles later (the reload delay)
    io.writeByte(0xFF07, 0x05); io.tima = 0xFF; io.divCounter = 12; // next falling edge in 4 cycles, IF 8 T away
    run(io, 6); // the acknowledge clears IF ACK_DELAY (2) T-cycles past the dispatch sample point
    io.ackIrq(0x04);
    run(io, 12);
    assert.equal(IF(mmu) & 4, 0, 'swallowed');
    assert.equal(io.readByte(0xFF05), io.tma);
    // too far away: not merged
    io.tima = 0xFF; io.divCounter = 0;
    io.ackIrq(0x04);
    run(io, 32);
    assert.equal(IF(mmu) & 4, 4);
    // serial
    mmu.io[0x0F] = 0; setDiv(io, 0);
    io.writeByte(0xFF02, 0x81);
    run(io, io.serialCycles - 2);
    io.ackIrq(0x08);
    run(io, 4);
    assert.equal(IF(mmu) & 8, 0);
    assert.equal(io.readByte(0xFF02) & 0x80, 0);
});

test('post-boot divider: CGB-flagged cartridge hands over earlier than a DMG-compat one', () => {
    const mk2 = (cgbMode) => { const { io, mmu } = mk(); mmu.cgbHardware = true; mmu.cgbMode = cgbMode; mmu.bootRomActive = false; io.reset(); return io; };
    assert.equal(mk2(true).divCounter, 0x1EA0);
    assert.equal(mk2(false).divCounter, 0x2678);
    assert.equal(mk2(true).serialClock, false);  // bit 8 of 0x1EA0 is clear
    assert.equal(mk2(false).serialClock, false); // bit 8 of 0x2678 is clear
});

// ---- Joypad IRQ gating ----
test('joypad interrupt only when the pressed button group is selected', () => {
    const { io, mmu } = mk();
    io.writeByte(0xFF00, 0x30); // none
    io.setButton('a', true); io.setButton('left', true);
    assert.equal(IF(mmu), 0);
    io.setButton('a', false); io.setButton('left', false);

    io.writeByte(0xFF00, 0x20); // d-pad selected (bit 4 low)
    io.setButton('a', true);
    assert.equal(IF(mmu), 0);
    io.setButton('left', true);
    assert.equal(IF(mmu), 0x10);
    io.setButton('a', false); io.setButton('left', false);

    mmu.io[0x0F] = 0;
    io.writeByte(0xFF00, 0x10); // action selected (bit 5 low)
    io.setButton('left', true);
    assert.equal(IF(mmu), 0);
    io.setButton('start', true);
    assert.equal(IF(mmu), 0x10);
});

test('P1 write newly selecting a group with a held button requests the interrupt', () => {
    const { io, mmu } = mk();
    io.writeByte(0xFF00, 0x30);
    io.setButton('b', true);
    io.writeByte(0xFF00, 0x20); // d-pad: B is not in it
    assert.equal(IF(mmu), 0);
    io.writeByte(0xFF00, 0x10); // action group newly selected
    assert.equal(IF(mmu), 0x10);
    mmu.io[0x0F] = 0;
    io.writeByte(0xFF00, 0x10); // same selection again: no new edge
    assert.equal(IF(mmu), 0);
});

test('harness-style direct button writes still show in P1', () => {
    const { io } = mk();
    io.buttons.start = true;
    io.writeByte(0xFF00, 0x10);
    assert.equal(io.readByte(0xFF00) & 0x0F, 0x07);
});

// ---- Duplicate keys / sources ----
test('two sources on one button: it stays down until both release', () => {
    const { io } = mk();
    io.setButton('a', true, 'key:x');
    io.setButton('a', true, 'key:a');
    io.setButton('a', false, 'key:x');
    assert.equal(io.buttons.a, true);
    io.setButton('a', true, 'key:x'); // repeat
    io.setButton('a', false, 'key:a');
    assert.equal(io.buttons.a, true);
    io.setButton('a', false, 'key:x');
    assert.equal(io.buttons.a, false);
    // touch and key are independent sources; default source still works
    io.setButton('b', true); io.setButton('b', true, 'touch');
    io.setButton('b', false, 'touch');
    assert.equal(io.buttons.b, true);
    io.setButton('b', false);
    assert.equal(io.buttons.b, false);
});

// ---- Gamepad ----
function withPads(getGamepads, fn) {
    const desc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { value: { getGamepads }, configurable: true, writable: true });
    try { fn(); } finally {
        if (desc) Object.defineProperty(globalThis, 'navigator', desc); else delete globalThis.navigator;
    }
}
function pad(pressedIdx = [], axes = [0, 0], extra = {}) {
    const buttons = Array.from({ length: 17 }, (_, i) => ({ pressed: pressedIdx.includes(i), value: 0 }));
    return { connected: true, mapping: 'standard', buttons, axes, ...extra };
}

test('pollGamepad: no navigator / no pad is a no-op', () => {
    const { io, mmu } = mk();
    const desc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { value: undefined, configurable: true, writable: true });
    try { io.pollGamepad(); } finally { Object.defineProperty(globalThis, 'navigator', desc); }
    withPads(() => [null, null], () => io.pollGamepad());
    withPads(() => null, () => io.pollGamepad());
    assert.deepEqual(Object.values(io.buttons), Array(8).fill(false));
    assert.equal(IF(mmu), 0);
});

test('pollGamepad maps buttons, d-pad and stick; only changes go through setButton', () => {
    const { io, mmu } = mk();
    io.writeByte(0xFF00, 0x00); // both groups selected
    let state = pad([0, 9, 12]);
    const calls = [];
    const orig = io.setButton.bind(io);
    io.setButton = (n, p, s) => { calls.push([n, p, s]); orig(n, p, s); };
    withPads(() => [state], () => {
        io.pollGamepad();
        assert.deepEqual(calls.sort(), [['a', true, 'gamepad'], ['start', true, 'gamepad'], ['up', true, 'gamepad']].sort());
        assert.equal(IF(mmu) & 0x10, 0x10);
        calls.length = 0;
        io.pollGamepad(); // unchanged
        assert.equal(calls.length, 0);

        state = pad([1, 8, 15], [-0.9, 0.9]);   // B, select, right, stick left+down
        io.pollGamepad();
        assert.deepEqual(io.buttons, { right: true, left: true, up: false, down: true, a: false, b: true, select: true, start: false });

        state = pad([2, 3, 13], [0.5, -0.5]);   // conveniences; stick at dead-zone edge
        io.pollGamepad();
        assert.deepEqual(io.buttons, { right: false, left: false, up: false, down: true, a: true, b: true, select: false, start: false });

        state = pad([], [0.2, 0.7]);
        io.pollGamepad();
        assert.deepEqual(io.buttons, { right: false, left: false, up: false, down: true, a: false, b: false, select: false, start: false });
        state = null; // disconnected
    });
    withPads(() => [null], () => io.pollGamepad());
    assert.equal(io.buttons.down, false);
});

test('pollGamepad prefers a standard-mapping pad, falls back to any connected pad, and shares buttons with keys', () => {
    const { io } = mk();
    const odd = pad([0], [0, 0], { mapping: '' });
    const std = pad([1]);
    withPads(() => [odd, std], () => io.pollGamepad());
    assert.equal(io.buttons.b, true); assert.equal(io.buttons.a, false);
    withPads(() => [{ ...odd, connected: false }, odd], () => io.pollGamepad());
    assert.equal(io.buttons.a, true); assert.equal(io.buttons.b, false);
    io.setButton('a', true, 'key:x');
    withPads(() => [], () => io.pollGamepad());
    assert.equal(io.buttons.a, true, 'keyboard still holds A after the pad releases it');
});

// ---- Exactness and event horizon ----
function rnd(seed) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }

function randomIO(r, cgb = false) {
    const t = mk();
    t.mmu.cgbMode = cgb;
    const io = t.io;
    io.divCounter = Math.floor(r() * 65536);
    io.tima = r() < 0.5 ? 0xFF - Math.floor(r() * 3) : Math.floor(r() * 256);
    io.tma = Math.floor(r() * 256);
    io.tac = Math.floor(r() * 8);
    if (r() < 0.2) io.reloadDelay = 1 + Math.floor(r() * 4);
    if (r() < 0.4) {
        io.sb = Math.floor(r() * 256);
        io.writeByte(0xFF02, r() < 0.7 ? (cgb && r() < 0.5 ? 0x83 : 0x81) : 0x80);
        io.updateTimers(Math.floor(r() * 100) * 4);
        t.mmu.io[0x0F] = 0;
    }
    return t;
}
const snap = (t) => JSON.stringify([t.io.save(), t.mmu.io[0x0F]]);

test('updateTimers(n) equals n/4 calls of 4 for random configurations (timer, DIV, IF, serial)', () => {
    const r = rnd(1234);
    for (let i = 0; i < 400; i++) {
        const seed = Math.floor(r() * 1e9);
        const cgb = r() < 0.5;
        const a = randomIO(rnd(seed), cgb), b = randomIO(rnd(seed), cgb);
        assert.equal(snap(a), snap(b));
        const n = 4 * Math.floor(r() * 3000);
        a.io.updateTimers(n);
        for (let k = 0; k < n; k += 4) b.io.updateTimers(4);
        assert.equal(snap(a), snap(b), `iteration ${i} n=${n}`);
        const c = randomIO(rnd(seed), cgb);
        for (let k = 0; k < n; k++) c.io.updateTimers(1);
        assert.equal(snap(a), snap(c), `iteration ${i} n=${n} (1-cycle steps)`);
    }
});

test('cyclesUntilNextIrq: equals the brute-force first-IRQ cycle (capped), never before', () => {
    const r = rnd(99);
    for (let i = 0; i < 600; i++) {
        const seed = Math.floor(r() * 1e9);
        const cgb = r() < 0.5;
        const t = randomIO(rnd(seed), cgb);
        t.mmu.io[0x0F] = 0;
        const n = t.io.cyclesUntilNextIrq();
        assert.ok(n >= 1 && n <= 0x10000);
        const b = randomIO(rnd(seed), cgb);
        b.mmu.io[0x0F] = 0;
        let first = -1;
        for (let k = 1; k <= 0x10000 + 8; k++) {
            b.io.updateTimers(1);
            if (b.mmu.io[0x0F] & 0x0C) { first = k; break; }
        }
        const expected = first < 0 ? 0x10000 : Math.min(first, 0x10000);
        assert.equal(n, expected, `iteration ${i}`);
        // Stepping by n - 4 (in 4-cycle chunks) never raises IF
        const c = randomIO(rnd(seed), cgb);
        c.mmu.io[0x0F] = 0;
        for (let k = 0; k + 4 <= n - 4; k += 4) c.io.updateTimers(4);
        assert.equal(c.mmu.io[0x0F] & 0x0C, 0);
    }
});

test('cyclesUntilNextIrq: timer off and serial idle gives the large constant; always >= 1', () => {
    const { io } = mk();
    assert.equal(io.cyclesUntilNextIrq(), 0x10000);
    io.writeByte(0xFF07, 0x01);
    run(io, 1234);
    assert.equal(io.cyclesUntilNextIrq(), 0x10000);
    io.writeByte(0xFF07, 0x05); io.tima = 0xFF;
    assert.ok(io.cyclesUntilNextIrq() >= 1);
    assert.ok(io.cyclesUntilNextIrq() <= 20);
    io.writeByte(0xFF05, 0);
    io.writeByte(0xFF07, 0x04);
    assert.equal(io.cyclesUntilNextIrq(), 0x10000); // overflow is >256k cycles away: capped
});

test('TIMA reload M-cycle: a TIMA write there is ignored, a TMA write also lands in TIMA', () => {
    for (const reg of [0xFF05, 0xFF06]) {
        const { io } = mk();
        io.divCounter = 0;
        io.writeByte(0xFF06, 0x20);
        io.writeByte(0xFF05, 0xFF);
        io.writeByte(0xFF07, 0x05);       // 16-cycle period
        run(io, 16);                       // overflow: TIMA reads 00
        assert.equal(io.readByte(0xFF05), 0);
        run(io, 4);                        // reload M-cycle: TIMA = TMA
        assert.equal(io.readByte(0xFF05), 0x20);
        io.writeByte(reg, 0x77);           // write in the same M-cycle as the reload
        assert.equal(io.readByte(0xFF05), reg === 0xFF05 ? 0x20 : 0x77);
        run(io, 4);                        // one M-cycle later writes behave normally
        io.writeByte(0xFF05, 0x55);
        assert.equal(io.readByte(0xFF05), 0x55);
    }
});

test('timer registers have no CPU write phase (SameBoy cycle_write conflict maps have no FF04-FF07 entry)', () => {
    const { io } = mk();
    for (const a of [0xFF04, 0xFF05, 0xFF06, 0xFF07]) assert.equal(io.writePhase(a), 0);
});

test('SGB model: JOYP idles with no group selected and DIV follows the header bits sent by the boot ROM', async () => {
    const { sgbBootDiv } = await import('../js/sgb.js');
    const rom = new Uint8Array(0x8000);
    const { io, mmu } = mk();
    mmu.rom = rom;
    io.reset();
    assert.equal(io.readByte(0xFF00), 0xCF, 'DMG: both groups selected');
    assert.equal(io.divCounter, 0xABCC);
    mmu.sgbModel = 'sgb';
    io.reset();
    assert.equal(io.readByte(0xFF00), 0xFF, 'SGB: no group selected');
    assert.equal(io.divCounter, sgbBootDiv(rom));
    rom[0x14E] = 0xFF; // eight more set bits sent
    io.reset();
    assert.equal(io.divCounter, sgbBootDiv(rom));
    assert.ok(((sgbBootDiv(new Uint8Array(0x8000)) - io.divCounter) & 0xFFFF) >= 32, 'each set bit shortens the boot by one M-cycle');
    assert.equal(io.serialClock, (io.divCounter & 0x100) !== 0);
});
