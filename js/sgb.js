// Super Game Boy command receiver.
//
// Protocol (writes to P1/JOYP, only P14=bit4 and P15=bit5 matter):
//   $00 (both low)  : reset pulse, starts a 128-bit packet
//   $20 (P14=0,P15=1): data bit 0     $10 (P14=1,P15=0): data bit 1
//   $30 (both high) : idle, separates the pulses
// A packet is 16 bytes, LSB first, followed by one stop bit. Commands may span
// 1..7 packets; every packet starts with its own reset pulse.
//
// SGB handling only becomes active if the ROM header declares SGB support
// (0x146 == 0x03 and old licensee 0x14B == 0x33).
//
// Implemented: PAL01/23/03/12, PAL_SET, PAL_TRN, MASK_EN. Colours are applied to the
// whole screen using SGB palette 0 (no ATTR_* attribute files, no border, no sound).

export class SGB {
    constructor(ppu) {
        this.ppu = ppu;
        this.active = false;

        this.packet = new Uint8Array(16);
        this.bitIndex = 0;      // bits received in the current packet (0..128)
        this.prevState = 3;     // previous P14/P15 state (0..3)
        this.receiving = false; // between a reset pulse and the end of the packet

        this.cmdBuf = new Uint8Array(7 * 16);
        this.cmdPackets = 0;    // total packets expected for the current command
        this.cmdGot = 0;        // packets received so far
    }

    reset() {
        this.active = false;
        this.receiving = false;
        this.bitIndex = 0;
        this.prevState = 3;
        this.packet.fill(0);
        this.cmdPackets = 0;
        this.cmdGot = 0;
    }

    isSgbRom() {
        const rom = this.ppu && this.ppu.mmu && this.ppu.mmu.rom;
        return !!rom && rom.length > 0x14B && rom[0x146] === 0x03 && rom[0x14B] === 0x33;
    }

    // Called by IO on every write to P1.
    handleJoypadWrite(val) {
        const state = (val >> 4) & 3; // bit0 = P14, bit1 = P15
        const prev = this.prevState;
        this.prevState = state;

        if (state === 0) {
            if (!this.isSgbRom()) return;
            this.active = true;
            this.receiving = true;
            this.bitIndex = 0;
            this.packet.fill(0);
            return;
        }

        if (!this.receiving || state === 3) return;
        // A bit is a pulse: only count it when preceded by idle (or the reset pulse)
        if (prev === state) return;
        if (prev !== 3 && prev !== 0) return;

        const bit = state === 1 ? 1 : 0; // $10 -> 1, $20 -> 0
        if (bit) this.packet[this.bitIndex >> 3] |= 1 << (this.bitIndex & 7);
        this.bitIndex++;

        if (this.bitIndex === 128) {
            // Packet complete (the stop bit that follows is ignored)
            this.receiving = false;
            this.packetComplete();
        }
    }

    packetComplete() {
        if (this.cmdGot === 0) {
            const cmd = this.packet[0] >> 3;
            let n = this.packet[0] & 7;
            if (n === 0) n = 1;
            if (cmd > 0x1F) return; // not a valid command: line noise
            this.cmdPackets = n;
        }
        this.cmdBuf.set(this.packet, this.cmdGot * 16);
        this.cmdGot++;
        if (this.cmdGot >= this.cmdPackets) {
            this.cmdGot = 0;
            this.processCommand(this.cmdBuf[0] >> 3, this.cmdBuf);
        }
    }

    processCommand(cmd, d) {
        const ppu = this.ppu;
        const w = (i) => d[i] | (d[i + 1] << 8);
        switch (cmd) {
            case 0x00: // PAL01
                ppu.setSgbPalette(0, [w(1), w(3), w(5), w(7)]);
                ppu.setSgbPalette(1, [w(1), w(9), w(11), w(13)]);
                break;
            case 0x01: // PAL23
                ppu.setSgbPalette(2, [w(1), w(3), w(5), w(7)]);
                ppu.setSgbPalette(3, [w(1), w(9), w(11), w(13)]);
                break;
            case 0x02: // PAL03
                ppu.setSgbPalette(0, [w(1), w(3), w(5), w(7)]);
                ppu.setSgbPalette(3, [w(1), w(9), w(11), w(13)]);
                break;
            case 0x03: // PAL12
                ppu.setSgbPalette(1, [w(1), w(3), w(5), w(7)]);
                ppu.setSgbPalette(2, [w(1), w(9), w(11), w(13)]);
                break;
            case 0x0A: // PAL_SET
                ppu.sgbPaletteSet([w(1), w(3), w(5), w(7)]);
                if (d[9] & 0x40) ppu.setSgbMask(0); // cancel screen mask
                break;
            case 0x0B: // PAL_TRN
                ppu.sgbPaletteTransfer();
                break;
            case 0x17: // MASK_EN
                ppu.setSgbMask(d[1] & 3);
                break;
            default:
                break; // other commands are accepted and ignored
        }
    }
}
