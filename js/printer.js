// Game Boy Printer: a serial peer that answers every byte the emulated Game Boy shifts out
// (the printer is the external-clock slave; the Game Boy is the master and drives the clock).
//
// Protocol (Pan Docs "Game Boy Printer"): packets of
//   88 33 | cmd | compression flag | length lo, hi | data[length] | checksum lo, hi | 00 | 00
// where the printer answers 00 to everything, then 81 ("alive") to the first trailing byte and
// its status to the second. Commands: 01 INIT, 02 PRINT, 04 DATA, 08 BREAK, 0F STATUS.
// The checksum is the 16-bit sum of command, flag, length and data bytes. Compressed data
// (flag 1) is RLE: control byte with bit 7 clear = copy the next (n+1) bytes, bit 7 set = repeat
// the next byte (n+2) times (n = low 7 bits).
//
// The status byte reports the state *before* the command of the packet it acknowledges takes
// effect (INIT/DATA answer 00, STATUS after data answers 08, PRINT still answers 08, then 06
// while printing and 04 when done), except for a checksum error, which is reported at once.
//
// Use:
//   const printer = new GBPrinter();
//   printer.onPage((page) => ...);   // page = { width: 160, height, pixels: Uint8Array (0 white .. 3 black),
//                                    //          strip, final, copies, exposure, palette }
//   printer.attachIO(io);            // io.link = printer (a LinkPort set earlier is restored by detachIO)
//   const rgba = pageToRGBA(page);   // Uint8ClampedArray, width*height*4, for ImageData
//
// A print with a zero "margin after" does not feed the paper out: the next print continues the
// same strip (as on real hardware). onPage is called after every print with the whole strip so
// far (same `strip` number, growing `height`, `final: false`) and, once a print has a non-zero
// margin after, with `final: true`; the next print starts a new strip. printer.flush() hands out
// a pending (non-final) strip as final (e.g. when the user asks to tear the paper off).
// Nothing here touches the DOM, the network or savestates.

export const PRINTER_WIDTH = 160;
export const PRINTER_BUFFER_SIZE = 0x2000;       // 8 KiB image RAM = 160 x 200 pixels
export const PRINTER_PACKET_TIMEOUT_CYCLES = 419430; // ~100 ms without a byte inside a packet: the receiver resyncs
export const PRINT_CYCLES_PER_LINE = 41943;      // ~10 ms per pixel line of burn time (144 lines: ~1.5 s)
export const PRINT_FEED_CYCLES_PER_LINE = 8389;  // ~2 ms per blank line

export const STATUS = {
    CHECKSUM: 0x01, PRINTING: 0x02, FULL: 0x04, UNPROCESSED: 0x08,
    PACKET_ERROR: 0x10, PAPER_JAM: 0x20, OTHER_ERROR: 0x40, LOW_BATTERY: 0x80,
};

const CMD_INIT = 0x01, CMD_PRINT = 0x02, CMD_DATA = 0x04, CMD_BREAK = 0x08, CMD_STATUS = 0x0F;

// states of the packet receiver
const S_SYNC1 = 0, S_SYNC2 = 1, S_CMD = 2, S_COMP = 3, S_LEN_LO = 4, S_LEN_HI = 5, S_DATA = 6,
      S_SUM_LO = 7, S_SUM_HI = 8, S_ALIVE = 9, S_STATUS = 10;

export const DEFAULT_PRINTER_PALETTE = [[255, 255, 255], [170, 170, 170], [85, 85, 85], [0, 0, 0]];

// RLE decoder; returns { bytes: Uint8Array, ok } (ok = false when the data ends mid-run).
export function decompressRle(src) {
    const out = [];
    let i = 0, ok = true;
    while (i < src.length) {
        const c = src[i++];
        if (c & 0x80) {
            if (i >= src.length) { ok = false; break; }
            const v = src[i++];
            for (let n = (c & 0x7F) + 2; n > 0; n--) out.push(v);
        } else {
            const n = (c & 0x7F) + 1;
            if (i + n > src.length) { ok = false; for (; i < src.length; i++) out.push(src[i]); break; }
            for (let k = 0; k < n; k++) out.push(src[i++]);
        }
    }
    return { bytes: Uint8Array.from(out), ok };
}

// 2bpp tile data (20 tiles per row, tiles in tilemap order) -> shades through the palette byte.
export function decodeTiles(buf, len, palette) {
    const tileRows = Math.ceil(len / 320);
    const height = tileRows * 8;
    const pixels = new Uint8Array(PRINTER_WIDTH * height);
    for (let t = 0; t * 16 < len; t++) {
        const tx = t % 20, ty = (t / 20) | 0;
        for (let y = 0; y < 8; y++) {
            const o = t * 16 + y * 2;
            const lo = o < len ? buf[o] : 0, hi = o + 1 < len ? buf[o + 1] : 0;
            const row = (ty * 8 + y) * PRINTER_WIDTH + tx * 8;
            for (let x = 0; x < 8; x++) {
                const c = ((lo >> (7 - x)) & 1) | (((hi >> (7 - x)) & 1) << 1);
                pixels[row + x] = (palette >> (c * 2)) & 3;
            }
        }
    }
    return { height, pixels };
}

// Page -> RGBA bytes. `palette`: 4 colours as [r, g, b] (shade 0 = paper .. 3 = darkest).
export function pageToRGBA(page, palette = DEFAULT_PRINTER_PALETTE) {
    const { width, height, pixels } = page;
    const out = new Uint8ClampedArray(width * height * 4);
    for (let i = 0, n = width * height; i < n; i++) {
        const c = palette[pixels[i] & 3];
        out[i * 4] = c[0]; out[i * 4 + 1] = c[1]; out[i * 4 + 2] = c[2]; out[i * 4 + 3] = 255;
    }
    return out;
}

export class GBPrinter {
    constructor({ cyclesPerLine = PRINT_CYCLES_PER_LINE } = {}) {
        this.cyclesPerLine = cyclesPerLine;
        this.callbacks = [];
        this.io = null;
        this.prevLink = null;
        this.timeoutCycles = 0;      // (LinkPort interface: the printer never makes a master wait)
        this.stripCount = 0;
        this.pages = 0;              // prints done so far
        this.resetAll();
    }

    resetAll() {
        this.state = S_SYNC1;
        this.buf = new Uint8Array(PRINTER_BUFFER_SIZE);
        this.len = 0;                // bytes in the image buffer
        this.terminated = false;     // an empty DATA packet was received (print allowed)
        this.err = 0;                // sticky error bits (checksum, packet, ...)
        this.full = false;
        this.printing = false;
        this.printDone = false;
        this.busyLeft = 0;
        this.idle = 0;               // cycles since the last byte inside a packet
        this.ack = 0;
        this.strip = null;           // { id, width, pixels: [], height } continuing strip
        this.packet = null;
    }

    // ---- DOM-free public API ----

    onPage(cb) {
        if (typeof cb !== 'function') throw new TypeError('onPage needs a function');
        this.callbacks.push(cb);
        return () => { const i = this.callbacks.indexOf(cb); if (i >= 0) this.callbacks.splice(i, 1); };
    }

    get status() {
        return this.err
            | (this.printing ? STATUS.PRINTING : 0)
            | (this.full || this.printing || this.printDone ? STATUS.FULL : 0)
            | (this.len > 0 && !this.printing ? STATUS.UNPROCESSED : 0);
    }

    // Hand out a strip that is waiting for more prints (no feed after the last print).
    flush() {
        const s = this.strip;
        if (!s) return null;
        this.strip = null;
        const page = this.makePage(s, true);
        this.emit(page);
        return page;
    }

    attachIO(io) {
        if (this.io) this.detachIO();
        this.io = io;
        this.prevLink = io.link || null;
        io.link = this;
    }

    detachIO() {
        const io = this.io;
        if (io && io.link === this) io.link = this.prevLink;
        this.io = null;
        this.prevLink = null;
    }

    // ---- the byte exchange: returns the byte the printer shifts back for `b` ----

    exchange(b) {
        b &= 0xFF;
        this.idle = 0;
        const p = this.packet;
        switch (this.state) {
            case S_SYNC1:
                if (b === 0x88) this.state = S_SYNC2;
                return 0x00;
            case S_SYNC2:
                if (b === 0x33) {
                    this.state = S_CMD;
                    this.packet = { cmd: 0, comp: 0, len: 0, data: [], sum: 0, got: 0 };
                } else if (b !== 0x88) this.state = S_SYNC1;
                return 0x00;
            case S_CMD: p.cmd = b; p.sum += b; this.state = S_COMP; return 0x00;
            case S_COMP: p.comp = b; p.sum += b; this.state = S_LEN_LO; return 0x00;
            case S_LEN_LO: p.len = b; p.sum += b; this.state = S_LEN_HI; return 0x00;
            case S_LEN_HI:
                p.len |= b << 8; p.sum += b;
                this.state = p.len > 0 ? S_DATA : S_SUM_LO;
                return 0x00;
            case S_DATA:
                p.data.push(b); p.sum += b;
                if (p.data.length >= p.len) this.state = S_SUM_LO;
                return 0x00;
            case S_SUM_LO: p.got = b; this.state = S_SUM_HI; return 0x00;
            case S_SUM_HI:
                p.got |= b << 8;
                this.finishPacket(p);
                this.state = S_ALIVE;
                return 0x00;
            case S_ALIVE: this.state = S_STATUS; return 0x81;
            default: // S_STATUS
                this.state = S_SYNC1;
                this.packet = null;
                return this.ack;
        }
    }

    finishPacket(p) {
        if ((p.sum & 0xFFFF) !== p.got) {
            this.ack = this.status | STATUS.CHECKSUM; // reported once; the command is dropped
            this.err &= ~STATUS.PACKET_ERROR;
            return;
        }
        this.ack = this.status;     // reported before the command takes effect
        this.err &= ~STATUS.PACKET_ERROR;
        switch (p.cmd) {
            case CMD_INIT:
                this.len = 0; this.terminated = false; this.full = false; this.printDone = false;
                this.err = 0;
                break;
            case CMD_DATA: this.cmdData(p); break;
            case CMD_PRINT: this.cmdPrint(p); break;
            case CMD_BREAK: // stops feeding / cancels a print in progress
                if (this.printing) { this.printing = false; this.busyLeft = 0; this.printDone = true; }
                break;
            case CMD_STATUS: break;
            default: this.err |= STATUS.PACKET_ERROR; break;
        }
    }

    cmdData(p) {
        this.printDone = false;
        if (p.len === 0) { this.terminated = true; return; }
        let bytes = p.data;
        if (p.comp & 1) {
            const r = decompressRle(bytes);
            bytes = r.bytes;
            if (!r.ok) this.err |= STATUS.PACKET_ERROR;
        }
        this.terminated = false;
        for (let i = 0; i < bytes.length; i++) {
            if (this.len >= PRINTER_BUFFER_SIZE) { this.full = true; break; }
            this.buf[this.len++] = bytes[i];
        }
        if (this.len >= PRINTER_BUFFER_SIZE) this.full = true;
    }

    cmdPrint(p) {
        if (p.len !== 4) { this.err |= STATUS.PACKET_ERROR; return; }
        const sheets = p.data[0], margins = p.data[1], palette = p.data[2], exposure = p.data[3] & 0x7F;
        const before = margins >> 4, after = margins & 0x0F;
        if (this.printing) return;
        if (this.len === 0) {   // line feed only
            if (before + after > 0) this.feed(before + after, after);
            return;
        }
        if (!this.terminated || sheets === 0) { if (sheets === 0 && before + after > 0) this.feed(before + after, after); return; }
        const dec = decodeTiles(this.buf, this.len, palette);
        const lines = dec.height;
        // join the continuing strip, or start a new one
        let s = this.strip;
        if (!s) { s = this.strip = { id: ++this.stripCount, rows: [], height: 0 }; }
        if (before) { s.rows.push(new Uint8Array(PRINTER_WIDTH * before)); s.height += before; }
        s.rows.push(dec.pixels); s.height += lines;
        if (after) { s.rows.push(new Uint8Array(PRINTER_WIDTH * after)); s.height += after; }
        s.copies = sheets; s.exposure = exposure; s.palette = palette;
        const final = after > 0;
        const page = this.makePage(s, final);
        if (final) this.strip = null;
        this.pages++;
        this.len = 0; this.terminated = false; this.full = false; this.printDone = false;
        this.printing = true;
        this.busyLeft = Math.max(1, (lines + before + after) * this.cyclesPerLine) * sheets;
        this.emit(page);
    }

    feed(lines, after) {
        this.printing = true;
        this.busyLeft = Math.max(1, lines * PRINT_FEED_CYCLES_PER_LINE);
        const s = this.strip;
        if (s) {                // paper feed on a continuing strip
            s.rows.push(new Uint8Array(PRINTER_WIDTH * lines)); s.height += lines;
            if (after > 0) this.flush();
        }
    }

    makePage(s, final) {
        const pixels = new Uint8Array(PRINTER_WIDTH * s.height);
        let o = 0;
        for (const r of s.rows) { pixels.set(r, o); o += r.length; }
        return {
            width: PRINTER_WIDTH, height: s.height, pixels, strip: s.id, final,
            copies: s.copies || 1, exposure: s.exposure ?? 0x40, palette: s.palette ?? 0xE4,
        };
    }

    emit(page) {
        for (const cb of this.callbacks.slice()) {
            try { cb(page); } catch (e) { console.error(e); }
        }
    }

    // ---- LinkPort interface used by io.js (serial port master side) ----

    masterBusy() {
        const io = this.io;
        return !!io && (io.sc & 0x81) === 0x81 && io.serialCycles > 0;
    }

    masterStart(sb) {
        const io = this.io;
        if (!io) return;
        io.serialRx = this.exchange(sb);  // io completes the transfer on time with this byte
    }

    awaitingReply() { return false; }
    transferDone() {}
    scChanged() {}
    onSerialBytes() {}

    advance(cycles) {
        if (this.busyLeft > 0) {
            this.busyLeft -= cycles;
            if (this.busyLeft <= 0) { this.busyLeft = 0; this.printing = false; this.printDone = true; }
        }
        if (this.state !== S_SYNC1 && this.state !== S_ALIVE && this.state !== S_STATUS) {
            this.idle += cycles;
            if (this.idle > PRINTER_PACKET_TIMEOUT_CYCLES) { this.state = S_SYNC1; this.packet = null; this.idle = 0; }
        }
    }

    resync() {
        const io = this.io;
        if (io && this.masterBusy() && io.serialRx < 0) io.serialRx = 0x00;
    }
}
