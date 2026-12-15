// Super Game Boy: command packets, colours, attributes, border and multiplayer joypad IDs.
//
// Protocol (writes to P1/JOYP, only P14=bit4 and P15=bit5 matter):
//   $00 (both low)  : reset pulse, starts a 128-bit packet
//   $20 (P14=0,P15=1): data bit 0     $10 (P14=1,P15=0): data bit 1
//   $30 (both high) : idle, separates the pulses
// A packet is 16 bytes, LSB first, followed by one stop bit. Commands may span
// 1..7 packets; every packet starts with its own reset pulse.
//
// SGB handling only becomes active if the ROM header declares SGB support
// (0x146 == 0x03 and old licensee 0x14B == 0x33), the cartridge runs on DMG hardware (never
// for CGB carts) and the host has not switched the SGB features off (`enabled`).
//
// Implemented: PAL01/23/03/12, PAL_SET, PAL_TRN, PAL_PRI (flag only), ATTR_BLK/LIN/DIV/CHR,
// ATTR_TRN, ATTR_SET, MASK_EN, MLT_REQ (joypad IDs, per-player input via setPlayerInput),
// CHR_TRN, PCT_TRN (border), ICON_EN bit 2 (suppresses further commands), SOUND (decoded and
// reported through onSound/onMute; no SNES audio is played). Parsed and stored, no effect:
// ATRC_EN, TEST_EN, OBJ_TRN, SOU_TRN, PAL_PRI. Accepted and ignored: DATA_SND, DATA_TRN, JUMP
// (they need a SNES CPU) and unknown codes (>= $1A are stubs on real hardware).
//
// Default border (setDefaultBorder): an original generated 256x224 frame (js/sgb-border.js),
// shown while no game border has been transferred. Game borders always win.
//
// Display: the first display-related command attaches this object as the PPU's SGB output
// (ppu.setSgbOutput): the line renderers then write shade indices 0..3 (after BGP/OBPx) into
// `shades`, and frameDone() (called by the PPU at VBlank) colours them per 8x8 cell with the
// four SGB palettes into the PPU's 160x144 frameBuffer. MASK_EN is applied there (the GB side
// keeps rendering, so VRAM transfers work while the screen is frozen). VRAM transfers (*_TRN)
// read the picture as displayed: the 4 KiB are re-encoded from the shades of the first frame
// that was completely drawn after the command (tiles 0..255 = screen cells in reading order).
// With a border (PCT_TRN received) and `showBorder`, `borderShown` is true and present()
// draws a 256x224 picture (border, game picture at 48,40) to the canvas instead.
import { Utils } from './utils.js';
import { buildDefaultBorder } from './sgb-border.js';

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
function pack(r, g, b) {
    return LITTLE_ENDIAN
        ? (((255 << 24) | (b << 16) | (g << 8) | r) >>> 0)
        : (((r << 24) | (g << 16) | (b << 8) | 255) >>> 0);
}
// SNES colours are shown on a TV: plain x*255/31 scaling, no LCD correction.
function rgb555(v) {
    return pack(((v & 0x1F) * 255 / 31) | 0, (((v >> 5) & 0x1F) * 255 / 31) | 0, (((v >> 10) & 0x1F) * 255 / 31) | 0);
}
const BLACK = pack(0, 0, 0);

export const SGB_BORDER_W = 256;
export const SGB_BORDER_H = 224;
const GAME_X = 48, GAME_Y = 40;
// VBlanks after a *_TRN command until the transfer is read: the frame in which the command
// arrived is only partly drawn, the next one is complete.
const TRANSFER_WAIT = 2;
const BLOBS = ['sysPal', 'atf', 'chr', 'pct', 'attr'];

export class SGB {
    constructor(ppu) {
        this.ppu = ppu;

        // Host settings (not part of the machine state)
        this.enabled = true;        // "Super Game Boy features"
        this.showBorder = true;     // "Show SGB border"
        this.onDisplayChange = null; // (borderShown) => void, called when borderShown changes
        this.borderShown = false;
        this.defaultBorder = 'off';  // 'off' | 'sgb-games' | 'always'
        this.hostPlayers = 4;        // pads the host provides (players above it press nothing)
        this.pads = [null, {}, {}, {}]; // buttons of players 2-4 (player 1 is the IO's own pad)
        this._soundCbs = [];
        this._muteCbs = [];
        this._playerCbs = [];
        this._lastPlayers = 1;
        this._pt = new Uint32Array(4); // plain DMG colours while only the default border is shown
        this._defaultLayer = null;

        // Packet receiver
        this.packet = new Uint8Array(16);
        this.bitIndex = 0;      // bits received in the current packet (0..128)
        this.prevState = 3;     // previous P14/P15 state (0..3)
        this.receiving = false; // between a reset pulse and the end of the packet
        this.cmdBuf = new Uint8Array(7 * 16);
        this.cmdPackets = 0;    // total packets expected for the current command
        this.cmdGot = 0;        // packets received so far

        // Machine state
        this.active = false;    // a packet start was seen
        this.colour = false;    // a display command was received: the SGB colours the picture
        this.pal = new Uint16Array(16);     // palettes 0-3 x colours 0-3 (colour 0 shared)
        this.attr = new Uint8Array(360);    // palette per 8x8 cell, 20x18
        this.sysPal = new Uint8Array(4096); // PAL_TRN: 512 system palettes
        this.atf = new Uint8Array(4050);    // ATTR_TRN: 45 attribute files
        this.chr = new Uint8Array(8192);    // CHR_TRN: 256 border tiles, 4bpp SNES format
        this.pct = new Uint8Array(0x880);   // PCT_TRN: 32x28 map + palettes 4-7
        this.hasBorder = false;
        this.mlt = 0;           // MLT_REQ: players - 1 (0, 1, 3; 2 = the invalid mode: three joypads)
        this.player = 0;        // current joypad (0..3)
        this.palPri = false;
        this.muted = false;         // SOUND: mute on (volume A = 3)
        this.iconBits = 0;          // ICON_EN disable bits (bit 2: no further commands)
        this.attractDisable = false;// ATRC_EN
        this.testEn = false;        // TEST_EN
        this.obj = { enable: false, changeColour: false, palettes: [0, 0, 0, 0] }; // OBJ_TRN
        this.pendCmd = -1;      // *_TRN command waiting for its frame
        this.pendArg = 0;
        this.pendWait = 0;

        // Output (host side)
        this.shades = new Uint32Array(160 * 144); // written by the PPU while attached
        this.shown = new Uint32Array(160 * 144);  // last displayed (not frozen) picture
        this.pal32 = new Uint32Array(16);
        this.out32 = null;
        this.borderImage = null;
        this.border32 = null;
        this.borderLayer = null;  // border pixels, 0 = transparent
        this.borderDirty = true;
        this._b64 = {};
        this.updatePal32();
    }

    reset() {
        this.receiving = false;
        this.bitIndex = 0;
        this.prevState = 3;
        this.packet.fill(0);
        this.cmdPackets = 0;
        this.cmdGot = 0;
        this.active = false;
        this.colour = false;
        this.pal.fill(0);
        this.attr.fill(0);
        this.sysPal.fill(0);
        this.atf.fill(0);
        this.chr.fill(0);
        this.pct.fill(0);
        this.hasBorder = false;
        this.mlt = 0;
        this.player = 0;
        this.palPri = false;
        this.iconBits = 0;
        this.attractDisable = false;
        this.testEn = false;
        this.obj = { enable: false, changeColour: false, palettes: [0, 0, 0, 0] };
        this.pendCmd = -1;
        this.pendArg = 0;
        this.pendWait = 0;
        this.shown.fill(0);
        this._b64 = {};
        this.updatePal32();
        this.syncOutput();
        this.setMuted(false);
        this.emitPlayers();
    }

    isSgbRom() {
        const mmu = this.ppu && this.ppu.mmu;
        const rom = mmu && mmu.rom;
        return this.enabled && !!rom && rom.length > 0x14B && rom[0x146] === 0x03 && rom[0x14B] === 0x33 && !mmu.cgbHardware;
    }

    // ---- Host settings ---------------------------------------------------------

    setEnabled(on) {
        on = !!on;
        if (on === this.enabled) return;
        this.enabled = on;
        if (!on) {
            this.receiving = false;
            if (this.ppu && this.ppu.setSgbMask) this.ppu.setSgbMask(0);
        }
        this.syncOutput();
    }

    setShowBorder(on) {
        this.showBorder = !!on;
        this.syncOutput();
    }

    // 'off': only game borders. 'sgb-games': also the generated frame for SGB-capable carts that
    // have not sent a border. 'always': also for every DMG cart (never for CGB carts/hardware).
    setDefaultBorder(mode) {
        if (mode !== 'off' && mode !== 'sgb-games' && mode !== 'always') mode = 'off';
        this.defaultBorder = mode;
        this.syncOutput();
    }

    // Call after a ROM has been loaded if reset() has not run since (reset() does it too).
    refresh() { this.syncOutput(); }

    get colouring() { return this.enabled && this.colour; }
    get gameBorder() { return this.enabled && this.colour && this.hasBorder; }

    defaultBorderApplies() {
        if (this.defaultBorder === 'off' || this.gameBorder) return false;
        const mmu = this.ppu && this.ppu.mmu;
        if (!mmu || mmu.cgbHardware || mmu.cgbMode) return false;
        return this.defaultBorder === 'always' ? true : this.isSgbRom();
    }

    // Attaches / detaches the PPU output stage and updates borderShown. The output stage is also
    // attached (plain DMG colours) when only the default border is shown, so present() is used.
    syncOutput() {
        const ppu = this.ppu;
        const attach = this.showBorder ? (this.colouring || this.defaultBorderApplies()) : this.colouring;
        if (ppu && typeof ppu.setSgbOutput === 'function') ppu.setSgbOutput(attach ? this : null);
        this.borderDirty = true;
        this.updateDisplay();
    }

    updateDisplay() {
        const shown = this.showBorder && (this.gameBorder || this.defaultBorderApplies());
        if (shown === this.borderShown) return;
        this.borderShown = shown;
        if (this.onDisplayChange) this.onDisplayChange(shown);
    }

    // ---- Host callbacks ---------------------------------------------------------

    // cb(request) for every SOUND command; returns an unsubscribe function.
    onSound(cb) { return this.addCb(this._soundCbs, cb); }
    // cb(muted, { fade: true }) when the SGB mute state changes (SOUND volume A = 3 -> mute on).
    onMute(cb) { return this.addCb(this._muteCbs, cb); }
    // cb(players) when MLT_REQ changes the number of players (1, 2 or 4).
    onPlayersChange(cb) { return this.addCb(this._playerCbs, cb); }
    addCb(list, cb) {
        if (typeof cb !== 'function') return () => {};
        list.push(cb);
        return () => { const i = list.indexOf(cb); if (i >= 0) list.splice(i, 1); };
    }
    setMuted(on, notify = true) {
        on = !!on;
        if (on === this.muted) return;
        this.muted = on;
        if (notify) for (const cb of this._muteCbs.slice()) cb(on, { fade: true });
    }
    emitPlayers() {
        const n = this.players;
        if (n === this._lastPlayers) return;
        this._lastPlayers = n;
        for (const cb of this._playerCbs.slice()) cb(n);
    }

    // ---- Multiplayer host API ---------------------------------------------------

    // Number of active players requested by MLT_REQ: 1, 2 or 4.
    get players() { return this.mlt === 0 ? 1 : this.mlt + 1; }
    // Pads the host provides (1-4). Players above it read as "no buttons pressed".
    setPlayers(n) { n = n | 0; this.hostPlayers = n < 1 ? 1 : n > 4 ? 4 : n; }
    // Buttons of player 2-4 (index 1..3): { a, b, select, start, right, left, up, down }.
    // Player 1 (index 0) is the normal joypad of the IO.
    setPlayerInput(player, buttons) {
        player |= 0;
        if (player < 1 || player > 3) return;
        this.pads[player] = buttons && typeof buttons === 'object' ? buttons : {};
    }

    // ---- Joypad ------------------------------------------------------------------

    // Called by IO on every write to P1.
    handleJoypadWrite(val) {
        const state = (val >> 4) & 3; // bit0 = P14, bit1 = P15
        const prev = this.prevState;
        this.prevState = state;

        // MLT_REQ: the next joypad is selected when P15 goes from low to high - in a mode with an even number of
        // joypads (2 or 4: mlt odd). Every rising edge counts, also the ones inside the packets a game sends
        // (the reset pulse, each '1' bit and the stop bit): SameSuite sgb/command_mlt_req.
        if ((this.mlt & 1) && (state & 2) && !(prev & 2)) this.player = (this.player + 1) & this.mlt;

        if (state === 0) {
            if (!this.isSgbRom()) return;
            this.active = true;
            this.receiving = true;
            this.bitIndex = 0;
            this.packet.fill(0);
            return;
        }

        if (!this.receiving || state === 3) return;
        // A bit is a pulse: only count it when preceded by idle (or the reset pulse). Repeated
        // writes of the same level (wide pulses) are one pulse. A direct change between the two
        // data levels ($10 <-> $20) is a falling edge on the other line: a new bit as well.
        if (prev === state) return;
        if (prev !== 3 && prev !== 0 && !(prev === 1 && state === 2) && !(prev === 2 && state === 1)) return;

        const bit = state === 1 ? 1 : 0; // $10 -> 1, $20 -> 0
        if (bit) this.packet[this.bitIndex >> 3] |= 1 << (this.bitIndex & 7);
        this.bitIndex++;

        if (this.bitIndex === 128) {
            // Packet complete (the stop bit that follows is ignored)
            this.receiving = false;
            this.packetComplete();
        }
    }

    // P1 read with MLT_REQ active: the joypad ID while both lines are high, no buttons for
    // players 2-4. -1: read the joypad normally.
    readJoypad(joypadState) {
        if (!this.mlt || !this.enabled) return -1;
        const sel = joypadState & 0x30;
        if (sel === 0x30) return 0xC0 | 0x30 | (0x0F - this.player);
        if (this.player !== 0) {
            const b = this.player < this.hostPlayers ? this.pads[this.player] || {} : {};
            let out = 0x0F;
            if (!(sel & 0x20)) {
                if (b.a) out &= ~1;
                if (b.b) out &= ~2;
                if (b.select) out &= ~4;
                if (b.start) out &= ~8;
            }
            if (!(sel & 0x10)) {
                if (b.right) out &= ~1;
                if (b.left) out &= ~2;
                if (b.up) out &= ~4;
                if (b.down) out &= ~8;
            }
            return 0xC0 | sel | out;
        }
        return -1;
    }

    // ---- Commands ----------------------------------------------------------------

    packetComplete() {
        if (this.cmdGot === 0) {
            let n = this.packet[0] & 7;
            if (n === 0) n = 1;
            this.cmdPackets = n;
            this.cmdBuf.fill(0);
        }
        this.cmdBuf.set(this.packet, this.cmdGot * 16);
        this.cmdGot++;
        if (this.cmdGot >= this.cmdPackets) {
            this.cmdGot = 0;
            this.processCommand(this.cmdBuf[0] >> 3, this.cmdBuf);
        }
    }

    processCommand(cmd, d) {
        const w = (i) => d[i] | (d[i + 1] << 8);
        if ((this.iconBits & 4) && cmd !== 0x0E) return; // ICON_EN: "register file transfer" off
        switch (cmd) {
            case 0x00: this.setPals(0, 1, d); break;   // PAL01
            case 0x01: this.setPals(2, 3, d); break;   // PAL23
            case 0x02: this.setPals(0, 3, d); break;   // PAL03
            case 0x03: this.setPals(1, 2, d); break;   // PAL12
            case 0x04: this.startColour(); this.attrBlk(d); break;
            case 0x05: this.startColour(); this.attrLin(d); break;
            case 0x06: this.startColour(); this.attrDiv(d); break;
            case 0x07: this.startColour(); this.attrChr(d); break;
            case 0x0A: { // PAL_SET
                this.startColour();
                for (let p = 0; p < 4; p++) {
                    const id = w(1 + p * 2) & 0x1FF;
                    for (let c = 0; c < 4; c++) {
                        const o = (id * 4 + c) * 2;
                        this.pal[p * 4 + c] = (this.sysPal[o] | (this.sysPal[o + 1] << 8)) & 0x7FFF;
                    }
                }
                this.shareColour0(this.pal[0]);
                const flags = d[9];
                if (flags & 0x80) this.applyAtf(flags & 0x3F);
                if (flags & 0x40) this.ppu.setSgbMask(0);
                break;
            }
            case 0x0B: this.requestTransfer(cmd, 0); break;      // PAL_TRN
            case 0x08: this.doSound(d); break;                    // SOUND
            case 0x09: break;                                     // SOU_TRN: APU data, not played
            case 0x0C: this.attractDisable = (d[1] & 1) !== 0; break; // ATRC_EN
            case 0x0D: this.testEn = (d[1] & 1) !== 0; break;     // TEST_EN
            case 0x0E: this.iconBits = d[1] & 7; break;           // ICON_EN
            case 0x0F: case 0x10: case 0x12: break;               // DATA_SND, DATA_TRN, JUMP: SNES only
            case 0x18:                                            // OBJ_TRN: stored, not drawn
                this.obj = { enable: (d[1] & 1) !== 0, changeColour: (d[1] & 2) !== 0,
                    palettes: [w(2) & 0x1FF, w(4) & 0x1FF, w(6) & 0x1FF, w(8) & 0x1FF] };
                break;
            case 0x11: {                                          // MLT_REQ
                // Mode 3 = 4 players, 1 = 2 players, 0 = one. The invalid mode 2 acts as three joypads whose
                // counter takes one extra step (a glitched player 3; SameSuite sgb/command_mlt_req). The
                // current joypad is ANDed with the new mode (players - 1); a switch from one player starts at 0.
                this.mlt = d[1] & 3;
                if (this.mlt === 2) this.player++;
                this.player &= this.mlt;
                this.emitPlayers();
                break;
            }
            case 0x13: this.requestTransfer(cmd, d[1]); break;   // CHR_TRN
            case 0x14: this.requestTransfer(cmd, 0); break;      // PCT_TRN
            case 0x15: this.requestTransfer(cmd, 0); break;      // ATTR_TRN
            case 0x16:                                           // ATTR_SET
                this.startColour();
                this.applyAtf(d[1] & 0x3F);
                if (d[1] & 0x40) this.ppu.setSgbMask(0);
                break;
            case 0x17:                                           // MASK_EN
                this.startColour();
                this.ppu.setSgbMask(d[1] & 3);
                break;
            case 0x19: this.palPri = (d[1] & 1) !== 0; break;    // PAL_PRI
            default:
                break; // sound / SNES data / unknown commands are accepted and ignored
        }
    }

    // SOUND: decode per Pan Docs. Volume A = 3 (bits 2-3 both set) is "mute on"; any other
    // volume turns the mute off again. The SNES sound engine itself is not emulated.
    doSound(d) {
        const attr = d[3];
        const pitchA = attr & 3, volumeA = (attr >> 2) & 3, pitchB = (attr >> 4) & 3, volumeB = (attr >> 6) & 3;
        const req = {
            effectA: d[1], effectB: d[2], attributes: attr,
            pitch: { a: pitchA, b: pitchB }, volume: { a: volumeA, b: volumeB },
            pitchA, pitchB, volumeA, volumeB,
            musicScore: d[4], mute: volumeA === 3,
        };
        for (const cb of this._soundCbs.slice()) cb(req);
        this.setMuted(req.mute);
    }

    // The first display command switches the PPU to SGB output. Until the game sets palettes,
    // all four show the host's DMG colours, so the picture does not change.
    startColour() {
        if (this.colour) return;
        this.colour = true;
        const cols = (this.ppu && this.ppu.colors) || [[255, 255, 255], [170, 170, 170], [85, 85, 85], [0, 0, 0]];
        for (let p = 0; p < 4; p++) {
            for (let c = 0; c < 4; c++) {
                const [r, g, b] = cols[c];
                this.pal[p * 4 + c] = (r >> 3) | ((g >> 3) << 5) | ((b >> 3) << 10);
            }
        }
        this.updatePal32();
        this.syncOutput();
    }

    setPals(a, b, d) {
        this.startColour();
        const w = (i) => (d[i] | (d[i + 1] << 8)) & 0x7FFF;
        for (let c = 1; c < 4; c++) {
            this.pal[a * 4 + c] = w(1 + c * 2);
            this.pal[b * 4 + c] = w(7 + c * 2);
        }
        this.shareColour0(w(1));
    }

    // Colour 0 is the backdrop, shared by all palettes (the last one written wins).
    shareColour0(c0) {
        for (let p = 0; p < 4; p++) this.pal[p * 4] = c0;
        this.updatePal32();
    }

    updatePal32() {
        for (let i = 0; i < 16; i++) this.pal32[i] = rgb555(this.pal[i]);
        this.borderDirty = true; // the backdrop shows through the border
    }

    attrChanged() { this._b64.attr = null; }

    attrBlk(d) {
        const n = Math.min(d[1], 18);
        for (let k = 0; k < n; k++) {
            const o = 2 + k * 6;
            const ctrl = d[o] & 7, p = d[o + 1];
            const x1 = d[o + 2] & 0x1F, y1 = d[o + 3] & 0x1F, x2 = d[o + 4] & 0x1F, y2 = d[o + 5] & 0x1F;
            const pin = p & 3, pout = (p >> 4) & 3;
            let pline = (p >> 2) & 3, line = (ctrl & 2) !== 0;
            // Changing only the inside or only the outside also changes the surrounding line.
            if (ctrl === 1) { pline = pin; line = true; } else if (ctrl === 4) { pline = pout; line = true; }
            for (let y = 0; y < 18; y++) {
                for (let x = 0; x < 20; x++) {
                    let v = -1;
                    if (x < x1 || x > x2 || y < y1 || y > y2) { if (ctrl & 4) v = pout; }
                    else if (x > x1 && x < x2 && y > y1 && y < y2) { if (ctrl & 1) v = pin; }
                    else if (line) v = pline;
                    if (v >= 0) this.attr[y * 20 + x] = v;
                }
            }
        }
        this.attrChanged();
    }

    attrLin(d) {
        const n = Math.min(d[1], 110);
        for (let k = 0; k < n; k++) {
            const b = d[2 + k], line = b & 0x1F, p = (b >> 5) & 3;
            if (b & 0x80) { if (line < 18) this.attr.fill(p, line * 20, line * 20 + 20); }
            else if (line < 20) { for (let y = 0; y < 18; y++) this.attr[y * 20 + line] = p; }
        }
        this.attrChanged();
    }

    attrDiv(d) {
        const b = d[1], c = d[2] & 0x1F;
        const pBR = b & 3, pTL = (b >> 2) & 3, pLine = (b >> 4) & 3, horiz = (b & 0x40) !== 0;
        for (let y = 0; y < 18; y++) {
            for (let x = 0; x < 20; x++) {
                const v = horiz ? y : x;
                this.attr[y * 20 + x] = v < c ? pTL : (v === c ? pLine : pBR);
            }
        }
        this.attrChanged();
    }

    attrChr(d) {
        let x = d[1], y = d[2];
        const n = Math.min(d[3] | (d[4] << 8), 360, (d.length - 6) * 4);
        const vertical = (d[5] & 1) !== 0;
        if (x >= 20 || y >= 18) return;
        for (let i = 0; i < n; i++) {
            this.attr[y * 20 + x] = (d[6 + (i >> 2)] >> (6 - 2 * (i & 3))) & 3;
            if (vertical) { if (++y === 18) { y = 0; if (++x === 20) x = 0; } }
            else if (++x === 20) { x = 0; if (++y === 18) y = 0; }
        }
        this.attrChanged();
    }

    applyAtf(n) {
        if (n >= 45) return;
        const base = n * 90;
        for (let y = 0; y < 18; y++) {
            for (let x = 0; x < 20; x++) {
                this.attr[y * 20 + x] = (this.atf[base + y * 5 + (x >> 2)] >> (6 - 2 * (x & 3))) & 3;
            }
        }
        this.attrChanged();
    }

    // ---- VRAM transfers --------------------------------------------------------

    requestTransfer(cmd, arg) {
        this.startColour(); // the transfer is read from the SGB's copy of the picture
        this.pendCmd = cmd;
        this.pendArg = arg;
        // The transfer reads the first picture drawn completely after the command. Sent during
        // active display that is the frame after the current one (two VBlanks away); sent during
        // VBlank (this frame was already handed over) it is the next VBlank.
        this.pendWait = this.ppu && this.ppu.ly >= 144 ? 1 : TRANSFER_WAIT;
    }

    // The 4 KiB a transfer receives: the displayed tiles 0..255 (20 per row) as 2bpp data.
    readTransfer() {
        const out = new Uint8Array(4096), s = this.shades;
        for (let t = 0; t < 256; t++) {
            const cx = t % 20, cy = (t / 20) | 0;
            for (let r = 0; r < 8; r++) {
                const base = (cy * 8 + r) * 160 + cx * 8;
                let lo = 0, hi = 0;
                for (let x = 0; x < 8; x++) {
                    const v = s[base + x];
                    lo = (lo << 1) | (v & 1);
                    hi = (hi << 1) | ((v >> 1) & 1);
                }
                out[t * 16 + r * 2] = lo;
                out[t * 16 + r * 2 + 1] = hi;
            }
        }
        return out;
    }

    finishTransfer() {
        const cmd = this.pendCmd, data = this.readTransfer();
        this.pendCmd = -1;
        switch (cmd) {
            case 0x0B: this.sysPal.set(data); this._b64.sysPal = null; break;
            case 0x13:
                this.chr.set(data, (this.pendArg & 1) * 4096);
                this._b64.chr = null;
                this.borderDirty = true;
                break;
            case 0x14:
                this.pct.set(data.subarray(0, this.pct.length));
                this._b64.pct = null;
                this.hasBorder = true;
                this.borderDirty = true;
                this.updateDisplay();
                break;
            case 0x15: this.atf.set(data.subarray(0, this.atf.length)); this._b64.atf = null; break;
        }
    }

    // ---- Output --------------------------------------------------------------------

    // Called by the PPU when a frame is complete (VBlank) while attached.
    frameDone() {
        if (this.pendCmd >= 0 && --this.pendWait <= 0) this.finishTransfer();
        const mask = this.colouring ? this.ppu.sgbMask : 0;
        if (mask !== 1) this.shown.set(this.shades); // 1 = freeze: keep the old picture
        this.composeGame(mask);
    }

    composeGame(mask) {
        if (!this.out32) this.out32 = new Uint32Array(this.ppu.frameBuffer.data.buffer);
        const out = this.out32, pal32 = this.pal32;
        if (!this.colouring) { // default border only: the plain DMG colours of the host
            const cols = this.ppu.colors, pt = this._pt;
            for (let c = 0; c < 4; c++) pt[c] = pack(cols[c][0], cols[c][1], cols[c][2]);
            const sh = this.shades;
            for (let i = 0; i < 160 * 144; i++) out[i] = pt[sh[i] & 3];
            return;
        }
        if (mask === 2) { out.fill(BLACK); return; }
        if (mask === 3) { out.fill(pal32[0]); return; }
        const src = this.shown, attr = this.attr;
        let i = 0;
        for (let y = 0; y < 144; y++) {
            const row = (y >> 3) * 20;
            for (let cx = 0; cx < 20; cx++) {
                const base = attr[row + cx] << 2;
                for (let k = 0; k < 8; k++, i++) out[i] = pal32[base + (src[i] & 3)];
            }
        }
    }

    // Draws the border picture (border + game picture at 48,40) to a 2D context.
    present(ctx) {
        if (!this.borderImage) {
            this.borderImage = typeof ImageData !== 'undefined'
                ? new ImageData(SGB_BORDER_W, SGB_BORDER_H)
                : { width: SGB_BORDER_W, height: SGB_BORDER_H, data: new Uint8ClampedArray(SGB_BORDER_W * SGB_BORDER_H * 4) };
            this.border32 = new Uint32Array(this.borderImage.data.buffer);
            this.borderLayer = new Uint32Array(SGB_BORDER_W * SGB_BORDER_H);
            this.borderDirty = true;
        }
        if (this.borderDirty) this.renderBorder();
        if (!this.out32) this.out32 = new Uint32Array(this.ppu.frameBuffer.data.buffer);
        const out = this.out32, b = this.border32, layer = this.borderLayer;
        for (let y = 0; y < 144; y++) {
            let li = (y + GAME_Y) * SGB_BORDER_W + GAME_X, gi = y * 160;
            for (let x = 0; x < 160; x++, li++, gi++) {
                const l = layer[li];
                b[li] = l !== 0 ? l : out[gi];
            }
        }
        if (ctx) ctx.putImageData(this.borderImage, 0, 0);
        return this.borderImage;
    }

    // Border layer from CHR_TRN tiles and the PCT_TRN map (colour 0 transparent), and the
    // part of the picture outside the game area (backdrop where transparent).
    renderBorder() {
        this.borderDirty = false;
        const layer = this.borderLayer, pct = this.pct, chr = this.chr;
        if (!layer) return;
        if (!this.gameBorder) { // generated default frame (window area transparent)
            if (!this._defaultLayer) this._defaultLayer = buildDefaultBorder();
            layer.set(this._defaultLayer);
            this.border32.set(this._defaultLayer);
            return;
        }
        const bp = new Uint32Array(64);
        for (let i = 0; i < 64; i++) bp[i] = rgb555(pct[0x800 + i * 2] | (pct[0x801 + i * 2] << 8));
        for (let ty = 0; ty < 28; ty++) {
            for (let tx = 0; tx < 32; tx++) {
                const e = pct[(ty * 32 + tx) * 2] | (pct[(ty * 32 + tx) * 2 + 1] << 8);
                const t = (e & 0xFF) * 32, pb = ((e >> 10) & 3) * 16, hf = (e & 0x4000) !== 0, vf = (e & 0x8000) !== 0;
                for (let r = 0; r < 8; r++) {
                    const row = vf ? 7 - r : r;
                    const p0 = chr[t + row * 2], p1 = chr[t + row * 2 + 1], p2 = chr[t + 16 + row * 2], p3 = chr[t + 17 + row * 2];
                    let li = (ty * 8 + r) * SGB_BORDER_W + tx * 8;
                    for (let c = 0; c < 8; c++, li++) {
                        const bit = hf ? c : 7 - c;
                        const idx = ((p0 >> bit) & 1) | (((p1 >> bit) & 1) << 1) | (((p2 >> bit) & 1) << 2) | (((p3 >> bit) & 1) << 3);
                        layer[li] = idx ? bp[pb + idx] : 0;
                    }
                }
            }
        }
        const b = this.border32, back = this.pal32[0];
        for (let y = 0; y < SGB_BORDER_H; y++) {
            const inY = y >= GAME_Y && y < GAME_Y + 144;
            for (let x = 0; x < SGB_BORDER_W; x++) {
                if (inY && x >= GAME_X && x < GAME_X + 160) continue;
                const i = y * SGB_BORDER_W + x;
                b[i] = layer[i] !== 0 ? layer[i] : back;
            }
        }
    }

    // ---- Save states ------------------------------------------------------------

    blob(name) {
        return this._b64[name] || (this._b64[name] = Utils.bytesToBase64(this[name]));
    }

    save() {
        const out = {
            active: this.active,
            colour: this.colour,
            pal: Array.from(this.pal),
            hasBorder: this.hasBorder,
            mlt: this.mlt,
            player: this.player,
            palPri: this.palPri,
            muted: this.muted,
            iconBits: this.iconBits,
            attractDisable: this.attractDisable,
            testEn: this.testEn,
            obj: { enable: this.obj.enable, changeColour: this.obj.changeColour, palettes: this.obj.palettes.slice() },
            pendCmd: this.pendCmd,
            pendArg: this.pendArg,
            pendWait: this.pendWait,
            packet: Array.from(this.packet),
            bitIndex: this.bitIndex,
            prevState: this.prevState,
            receiving: this.receiving,
            cmdBuf: Array.from(this.cmdBuf),
            cmdPackets: this.cmdPackets,
            cmdGot: this.cmdGot,
        };
        // big tables as (cached) base64 strings: unchanged ones are shared by rewind snapshots
        for (const k of BLOBS) out[k] = this.blob(k);
        return out;
    }

    // Missing state (older savestates): SGB defaults (inactive, no colours, no border).
    load(data) {
        this.reset();
        if (!data || typeof data !== 'object') return;
        const num = (v, lo, hi, def) => (Number.isInteger(v) && v >= lo && v <= hi ? v : def);
        this.active = !!data.active;
        this.colour = !!data.colour;
        if (Array.isArray(data.pal)) this.pal.set(data.pal.slice(0, 16).map((v) => v & 0x7FFF));
        for (const k of BLOBS) {
            if (typeof data[k] !== 'string') continue;
            try {
                const bytes = Utils.base64ToBytes(data[k]);
                this[k].set(bytes.subarray(0, this[k].length));
                if (k === 'attr') for (let i = 0; i < 360; i++) this.attr[i] &= 3;
            } catch (e) { /* damaged: keep the default */ }
        }
        this._b64 = {};
        this.hasBorder = !!data.hasBorder;
        this.mlt = [0, 1, 2, 3].includes(data.mlt) ? data.mlt : 0;
        this.player = num(data.player, 0, 3, 0) & this.mlt;
        this.palPri = !!data.palPri;
        this.iconBits = num(data.iconBits, 0, 7, 0);
        this.attractDisable = !!data.attractDisable;
        this.testEn = !!data.testEn;
        if (data.obj && typeof data.obj === 'object') {
            const p = Array.isArray(data.obj.palettes) ? data.obj.palettes : [];
            this.obj = { enable: !!data.obj.enable, changeColour: !!data.obj.changeColour,
                palettes: [0, 1, 2, 3].map((i) => num(p[i], 0, 511, 0)) };
        }
        this.setMuted(!!data.muted);
        this.pendCmd = [0x0B, 0x13, 0x14, 0x15].includes(data.pendCmd) ? data.pendCmd : -1;
        this.pendArg = num(data.pendArg, 0, 255, 0);
        this.pendWait = num(data.pendWait, 0, TRANSFER_WAIT, 0);
        if (Array.isArray(data.packet)) this.packet.set(data.packet.slice(0, 16));
        this.bitIndex = num(data.bitIndex, 0, 127, 0);
        this.prevState = num(data.prevState, 0, 3, 3);
        this.receiving = !!data.receiving;
        if (Array.isArray(data.cmdBuf)) this.cmdBuf.set(data.cmdBuf.slice(0, 112));
        this.cmdPackets = num(data.cmdPackets, 0, 7, 0);
        this.cmdGot = num(data.cmdGot, 0, 6, 0);
        if (this.cmdGot >= Math.max(1, this.cmdPackets)) this.cmdGot = 0;
        this.updatePal32();
        this.syncOutput();
        this.emitPlayers();
    }
}

// ---- Super Game Boy hardware hand-over ---------------------------------------------------------
// The SGB boot ROM (not shipped, not run) sends the cartridge header $0104-$014F to the SNES
// through the same JOYP packet protocol that games use: six 16-byte packets (command $F1, $F3 ...
// $FB, checksum byte, 14 header bytes, the bytes past $014F as zero). Pan Docs "Power Up Sequence":
// the packet routine sends a set bit one M-cycle faster than a reset bit, so the time the boot ROM
// takes - and with it the divider at the hand-over to $0100 - depends on the header ("static for a
// given header"). The model: DIV counter (T-cycles, 16 bit) = base - 4 * (number of set bits sent).
// `base` is FITTED to Mooneye boot_div-S / boot_div2-S (two headers that differ in the global
// checksum only; both fit the one-M-cycle-per-bit slope exactly, as the same value for SGB and
// SGB2). The boot ROM's wait of 4 VBlanks per packet, which groups the durations on the real
// machine, is not modelled.
// FITTED: base $DD74 is not derived. Any value from $DD74 to $DD77 passes boot_div-S / boot_div2-S
// equally, so the tests leave the counter's low 2 bits unconstrained; $DD74 is the lowest of them.
export const SGB_BOOT = { base: 0xDD74 };

// The first Super Game Boy runs its CPU at the SNES master clock / 5 (NTSC: 21.477272 MHz / 5 = 4.295454 MHz), 2.41 % faster than a
// Game Boy (4.194304 MHz). The SGB2 has its own 4.194304 MHz crystal. Used by the host loop for pacing and audio rate (js/main.js);
// the emulated machine itself counts cycles only.
export const SGB_CLOCK_RATIO = 21477272.727 / 5 / 4194304;

// Set bits in the packets the SGB boot ROM sends for this ROM image (command bytes, checksums, header).
export function sgbBootBits(rom) {
    const ones = (v) => { let n = 0; for (; v; v >>= 1) n += v & 1; return n; };
    let total = 0;
    for (let k = 0; k < 6; k++) {
        let sum = 0;
        for (let i = 0; i < 14; i++) {
            const a = 0x104 + 14 * k + i;
            const v = a <= 0x14F && rom && a < rom.length ? rom[a] : 0;
            sum += v; total += ones(v);
        }
        total += ones(sum & 0xFF) + ones(0xF1 + 2 * k);
    }
    return total;
}

// Internal divider (T-cycle counter) when the SGB / SGB2 boot ROM hands over to the cartridge.
export function sgbBootDiv(rom) {
    return (SGB_BOOT.base - 4 * sgbBootBits(rom)) & 0xFFFF;
}
