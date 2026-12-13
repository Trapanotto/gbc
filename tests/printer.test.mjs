// Game Boy Printer (js/printer.js): driven with hand-built packets, and through the serial port of a real IO.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IO } from '../js/io.js';
import { LinkPort } from '../js/link.js';
import { GBPrinter, pageToRGBA, decompressRle, STATUS, PRINTER_BUFFER_SIZE } from '../js/printer.js';

function packet(cmd, data = [], { comp = 0, badSum = false } = {}) {
    const body = [cmd, comp, data.length & 0xFF, data.length >> 8, ...data];
    let sum = body.reduce((a, b) => a + b, 0) & 0xFFFF;
    if (badSum) sum ^= 0x0101;
    return [0x88, 0x33, ...body, sum & 0xFF, sum >> 8, 0x00, 0x00];
}

// Sends the bytes; returns the printer's answers. For a full packet: [..., 0x81, status] at the end.
function send(p, bytes) { return bytes.map((b) => p.exchange(b)); }
function ack(p, bytes) { const r = send(p, bytes); assert.equal(r[r.length - 2], 0x81, 'alive byte'); assert.ok(r.slice(0, -2).every((x) => x === 0), 'zeros before the alive byte'); return r[r.length - 1]; }

// 2 tile rows of 20 tiles = 640 bytes; colour of tile t row y: pattern depends on tile index
function tileData(rows = 2, fill = null) {
    const d = [];
    for (let t = 0; t < 20 * rows; t++) for (let y = 0; y < 8; y++) d.push(fill ?? (t & 1 ? 0xFF : 0x00), fill ?? (t & 2 ? 0xFF : 0x00));
    return d;
}

test('printer: detection and status polling', () => {
    const p = new GBPrinter();
    assert.equal(ack(p, packet(0x0F)), 0x00);
    // bytes are answered as soon as they arrive: the 9 detection bytes of Pan Docs
    const r = send(p, [0x88, 0x33, 0x0F, 0x00, 0x00, 0x00, 0x0F, 0x00, 0x00, 0x00]);
    assert.deepEqual(r, [0, 0, 0, 0, 0, 0, 0, 0, 0x81, 0x00]);
});

test('printer: Pan Docs example sequence, statuses 00 -> 08 -> 06 -> 04 and a page comes out', () => {
    const p = new GBPrinter({ cyclesPerLine: 100 });
    const pages = [];
    p.onPage((pg) => pages.push(pg));
    assert.equal(ack(p, packet(0x01)), 0x00);
    assert.equal(ack(p, packet(0x04, tileData(2))), 0x00);
    assert.equal(ack(p, packet(0x0F)), 0x08);
    assert.equal(ack(p, packet(0x04, [])), 0x08);
    assert.equal(ack(p, packet(0x02, [1, 0x03, 0xE4, 0x40])), 0x08);
    assert.equal(pages.length, 1);
    const pg = pages[0];
    assert.equal(pg.width, 160);
    assert.equal(pg.height, 16 + 3, 'margin before 0, after 3');
    assert.equal(pg.final, true);
    assert.equal(pg.copies, 1);
    assert.equal(pg.exposure, 0x40);
    assert.equal(pg.pixels.length, 160 * 19);
    // tile 0: colour 0 -> white; tile 1: lo=FF only -> colour 1 -> shade 1; tile 2: colour 2; tile 3: colour 3
    assert.equal(pg.pixels[0], 0); assert.equal(pg.pixels[8], 1); assert.equal(pg.pixels[16], 2); assert.equal(pg.pixels[24], 3);
    assert.equal(pg.pixels[160 * 7 + 24], 3, 'last pixel row of the tile');
    assert.equal(pg.pixels[160 * 16], 0, 'feed after is white');
    assert.equal(ack(p, packet(0x0F)), 0x06, 'printing');
    p.advance(100 * 19 + 1);
    assert.equal(ack(p, packet(0x0F)), 0x04, 'done');
    assert.equal(ack(p, packet(0x01)), 0x04);
    assert.equal(ack(p, packet(0x0F)), 0x00, 'init clears it');
});

test('printer: palette byte maps colours to shades; pageToRGBA', () => {
    const p = new GBPrinter();
    const pages = [];
    p.onPage((pg) => pages.push(pg));
    ack(p, packet(0x04, tileData(2)));
    ack(p, packet(0x04, []));
    ack(p, packet(0x02, [1, 0x01, 0x1B, 0x7F])); // inverted palette, margin after 1
    const pg = pages[0];
    assert.equal(pg.height, 17);
    assert.deepEqual([pg.pixels[0], pg.pixels[8], pg.pixels[16], pg.pixels[24]], [3, 2, 1, 0]);
    assert.equal(pg.exposure, 0x7F);
    const rgba = pageToRGBA(pg);
    assert.ok(rgba instanceof Uint8ClampedArray);
    assert.equal(rgba.length, 160 * 17 * 4);
    assert.deepEqual([...rgba.slice(0, 4)], [0, 0, 0, 255]);
    assert.deepEqual([...rgba.slice(24 * 4, 24 * 4 + 4)], [255, 255, 255, 255]);
    const custom = pageToRGBA(pg, [[1, 2, 3], [4, 5, 6], [7, 8, 9], [10, 11, 12]]);
    assert.deepEqual([...custom.slice(0, 4)], [10, 11, 12, 255]);
});

test('printer: RLE compressed data', () => {
    assert.deepEqual([...decompressRle([0x02, 1, 2, 3, 0x83, 9, 0x00, 7]).bytes], [1, 2, 3, 9, 9, 9, 9, 9, 7]);
    assert.equal(decompressRle([0x05, 1]).ok, false);
    assert.equal(decompressRle([0x85]).ok, false);

    // a full half-page: 640 bytes of 0xFF (colour 3) as 5 runs of 130 (0x7F|0x80 -> 129? use 0xFF = 129 bytes)
    const runs = [];
    let left = 640;
    while (left > 0) { const n = Math.min(left, 129); if (n >= 2) runs.push(0x80 | (n - 2), 0xFF); else runs.push(0x00, 0xFF); left -= n; }
    const p = new GBPrinter();
    const pages = [];
    p.onPage((pg) => pages.push(pg));
    assert.equal(ack(p, packet(0x04, runs, { comp: 1 })), 0x00);
    assert.equal(p.len, 640);
    ack(p, packet(0x04, []));
    ack(p, packet(0x02, [1, 0x00, 0xE4, 0x40]));
    assert.equal(pages[0].height, 16);
    assert.ok(pages[0].pixels.every((v) => v === 3));
    assert.equal(pages[0].final, false, 'no margin after: the paper was not fed out');
});

test('printer: bad checksum is reported at once, the command is ignored, the next good packet recovers', () => {
    const p = new GBPrinter();
    const pages = [];
    p.onPage((pg) => pages.push(pg));
    assert.equal(ack(p, packet(0x04, tileData(2), { badSum: true })), STATUS.CHECKSUM);
    assert.equal(p.len, 0, 'data of the damaged packet was dropped');
    assert.equal(ack(p, packet(0x0F)), 0x00, 'error is per packet');
    ack(p, packet(0x04, tileData(2)));
    ack(p, packet(0x04, []));
    assert.equal(ack(p, packet(0x02, [1, 0x00, 0xE4, 0x40], { badSum: true })), 0x08 | STATUS.CHECKSUM);
    assert.equal(pages.length, 0, 'print with a bad checksum does nothing');
    ack(p, packet(0x02, [1, 0x00, 0xE4, 0x40]));
    assert.equal(pages.length, 1);
});

test('printer: junk before the sync bytes, unknown commands, print without terminator', () => {
    const p = new GBPrinter();
    const pages = [];
    p.onPage((pg) => pages.push(pg));
    send(p, [0x00, 0x12, 0x88, 0x88, 0x00, 0x88]); // 88 88 00 is not a sync; the final 88 starts one
    assert.equal(ack(p, packet(0x0F).slice(1)), 0x00);
    assert.equal(ack(p, packet(0x7E)), 0x00);
    assert.equal(ack(p, packet(0x0F)), STATUS.PACKET_ERROR, 'unknown command flags a packet error');
    ack(p, packet(0x01));
    ack(p, packet(0x04, tileData(2)));
    ack(p, packet(0x02, [1, 0x00, 0xE4, 0x40])); // no empty data packet before: ignored
    assert.equal(pages.length, 0);
    assert.equal(ack(p, packet(0x0F)), 0x08);
});

test('printer: multi-packet image, strips continue while the margin after is zero', () => {
    const p = new GBPrinter({ cyclesPerLine: 10 });
    const pages = [];
    p.onPage((pg) => pages.push(pg));
    // 9 packets of 2 tile rows = 160 x 144
    for (let i = 0; i < 9; i++) ack(p, packet(0x04, tileData(2, i & 1 ? 0xFF : 0x00)));
    assert.equal(p.len, 5760);
    ack(p, packet(0x04, []));
    ack(p, packet(0x02, [1, 0x00, 0xE4, 0x40]));
    assert.equal(pages.length, 1);
    assert.equal(pages[0].height, 144);
    assert.equal(pages[0].final, false);
    assert.equal(pages[0].pixels[0], 0);
    assert.equal(pages[0].pixels[160 * 16], 3, 'packet 2 is all colour 3');
    p.advance(10 * 144 + 1);
    // second print continues the same strip: margin before is added, then after ends it
    ack(p, packet(0x04, tileData(2, 0xFF)));
    ack(p, packet(0x04, []));
    ack(p, packet(0x02, [2, 0x21, 0xE4, 0x20]));
    assert.equal(pages.length, 2);
    assert.equal(pages[1].strip, pages[0].strip, 'same strip');
    assert.equal(pages[1].height, 144 + 2 + 16 + 1);
    assert.equal(pages[1].final, true);
    assert.equal(pages[1].copies, 2);
    assert.equal(pages[1].pixels[160 * 144], 0, 'margin before');
    assert.equal(pages[1].pixels[160 * 146], 3, 'new data');
    assert.deepEqual([...pages[1].pixels.slice(0, 160 * 144)], [...pages[0].pixels], 'earlier part unchanged');
    // the next print starts a new strip (once the printer is done)
    p.advance(100000);
    ack(p, packet(0x04, tileData(2, 0xFF)));
    ack(p, packet(0x04, []));
    ack(p, packet(0x02, [1, 0x00, 0xE4, 0x40]));
    assert.notEqual(pages[2].strip, pages[1].strip);
    assert.equal(pages[2].height, 16);
    assert.equal(p.flush().final, true);
    assert.equal(p.flush(), null);
});

test('printer: buffer full flag at 8 KiB, line feed only, break, byte timeout', () => {
    const p = new GBPrinter({ cyclesPerLine: 10 });
    for (let i = 0; i < 13; i++) ack(p, packet(0x04, tileData(2, 0x55)));
    assert.equal(p.len, PRINTER_BUFFER_SIZE);
    assert.equal(ack(p, packet(0x0F)) & STATUS.FULL, STATUS.FULL);
    ack(p, packet(0x01));
    assert.equal(ack(p, packet(0x0F)), 0x00);
    // line feed only: busy for a moment, no page
    const pages = [];
    p.onPage((pg) => pages.push(pg));
    ack(p, packet(0x02, [0, 0x30, 0xE4, 0x40]));
    assert.equal(pages.length, 0);
    assert.equal(ack(p, packet(0x0F)) & STATUS.PRINTING, STATUS.PRINTING);
    ack(p, packet(0x08)); // break
    assert.equal(ack(p, packet(0x0F)) & STATUS.PRINTING, 0);
    // a packet stopped mid-way is abandoned after the byte timeout
    send(p, [0x88, 0x33, 0x0F, 0x00]);
    p.advance(500000);
    assert.equal(ack(p, packet(0x0F)), 0x04 | 0, 'receiver resynced (done flag from the break remains)');
});

test('printer: attached to the serial port of an IO - bytes shift out at the normal clock, SB gets the reply, IF bit 3', () => {
    const mmu = { io: new Uint8Array(128), cgbMode: false };
    const io = new IO(null, mmu, { handleJoypadWrite() {}, reset() {} });
    const cable = new LinkPort();
    cable.attachIO(io);
    const p = new GBPrinter({ cyclesPerLine: 100000 });
    const pages = [];
    p.onPage((pg) => pages.push(pg));
    p.attachIO(io);
    assert.equal(io.link, p);
    const xfer = (b) => {
        mmu.io[0x0F] = 0;
        io.writeByte(0xFF01, b); io.writeByte(0xFF02, 0x81);
        for (let i = 0; i < 4092; i += 4) io.updateTimers(4);
        assert.equal(mmu.io[0x0F] & 8, 0, 'not early');
        io.updateTimers(4);
        assert.equal(mmu.io[0x0F] & 8, 8);
        assert.equal(io.readByte(0xFF02) & 0x80, 0);
        return io.readByte(0xFF01);
    };
    const run = (bytes) => bytes.map(xfer);
    assert.deepEqual(run(packet(0x0F)).slice(-2), [0x81, 0x00]);
    run(packet(0x04, tileData(2)));
    run(packet(0x04, []));
    assert.deepEqual(run(packet(0x02, [1, 0x00, 0xE4, 0x40])).slice(-2), [0x81, 0x08]);
    assert.equal(pages.length, 1);
    assert.deepEqual(run(packet(0x0F)).slice(-2), [0x81, 0x06], 'busy while time passes only by emulated cycles');
    p.detachIO();
    assert.equal(io.link, cable, 'the cable endpoint is back');
    // external clock: the printer never clocks the Game Boy (no cable behaviour)
    io.writeByte(0xFF02, 0x80);
    for (let i = 0; i < 2000; i++) io.updateTimers(4);
    assert.equal(io.readByte(0xFF02) & 0x80, 0x80);
});
