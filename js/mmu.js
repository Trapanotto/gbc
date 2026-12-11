// Memory management unit: cartridge mappers (none/MBC1/MBC2/MBC3/MBC5),
// VRAM/WRAM banking, IO dispatch, OAM DMA, CGB HDMA, battery saves, savestates.

// ---- base64 helpers (work in browsers and Node, no Buffer) ----
function u8ToB64(u8) {
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) {
        s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    }
    return btoa(s);
}

function b64ToU8(str) {
    const s = atob(str);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
}

// Accepts base64 string (new format) or plain array / typed array (old format).
function decodeBytes(v) {
    if (v == null) return null;
    if (typeof v === 'string') return b64ToU8(v);
    return Uint8Array.from(v);
}

function copyInto(dst, src) {
    if (!src) return;
    dst.fill(0);
    dst.set(src.length > dst.length ? src.subarray(0, dst.length) : src);
}

const BATTERY_TYPES = new Set([0x03, 0x06, 0x09, 0x0D, 0x0F, 0x10, 0x13, 0x1B, 0x1E, 0xFF]);
const RAM_SIZES = [0, 2048, 8192, 32768, 131072, 65536];
const RTC_TRAILER = 13; // 5 RTC registers + 8 byte ms timestamp

// MBC1M multicart detection: 1 MiB ROM whose bank 0x10 carries its own header logo.
function isMbc1Multicart(rom) {
    if (rom.length !== 0x100000) return false;
    // the logo starts CE ED 66 66; blank headers do not count
    if (rom[0x104] !== 0xCE || rom[0x105] !== 0xED || rom[0x106] !== 0x66 || rom[0x107] !== 0x66) return false;
    for (let i = 0x104; i < 0x134; i++) if (rom[0x40000 + i] !== rom[i]) return false;
    return true;
}

export class MMU {
    constructor() {
        this.verbose = true;

        this.rom = new Uint8Array(0);
        this.romBankCount = 1;
        this.romBankMask = 0;      // bankCount-1 when power of two, else -1
        this.romBank = 1;          // effective switchable ROM bank number (unwrapped)
        this.romBank0Offset = 0;   // byte offset into rom for 0x0000-0x3FFF
        this.romBankOffset = -0x4000; // byte offset for 0x4000-0x7FFF, minus 0x4000

        // MBC state
        this.mbcType = 0; // 0=None, 1=MBC1, 2=MBC2, 3=MBC3, 5=MBC5
        this.mbc1Shift = 5; // 4 on MBC1M multicart boards
        this.hasBattery = false;
        this.hasRtc = false;
        this.ramDirty = false;
        this.ramEnabled = false;
        this.ramBank = 0;     // effective RAM bank (MBC3: raw 0-3 / 8-C select)
        this.bankingMode = 0; // MBC1 mode
        this.mbc1Low = 1;     // MBC1 5-bit register
        this.mbc1High = 0;    // MBC1 2-bit register

        // External RAM
        this.eram = new Uint8Array(0);
        this.ramOffset = 0;
        this.ramAddrMask = 0x1FFF;
        this.ramOr = 0;
        this.ramWriteMask = 0xFF;
        this.rtcReg = -1;     // selected RTC register (0-4) or -1 for RAM

        // MBC3 RTC
        this.rtc = new Uint8Array(5);        // S, M, H, DL, DH (live, as of rtcLast)
        this.rtcLatched = new Uint8Array(5);
        this.rtcLatchState = 0xFF;
        this.rtcLast = 0;                    // ms timestamp the live registers correspond to
        this.now = () => Date.now();         // injectable clock

        // VRAM / WRAM
        this.vram = new Uint8Array(16384);
        this.vramBank = 0;
        this.vramOffset = -0x8000;
        this.wram = new Uint8Array(32768);
        this.wramBank = 1;
        this.wramOffset = 4096 - 0xD000;

        this.hram = new Uint8Array(127);
        this.io = new Uint8Array(128);
        this.oam = new Uint8Array(160);

        this.opri = 0; // FF6C Object Priority Mode
        this.ie = 0;

        this.ppu = null;
        this.ppuBlocks = false;
        this.ioHandler = null;
        this.apu = null;

        this.cgbMode = false;     // cartridge uses CGB features (header flag 0x80/0xC0)
        this.cgbHardware = false; // running on CGB hardware (superset of cgbMode; DMG carts run in compatibility mode)
        this.vbk = 0;
        this.svbk = 0;

        this.hdma1 = 0; this.hdma2 = 0;
        this.hdma3 = 0; this.hdma4 = 0;
        this.hdma5 = 0xFF;
        this.hdmaActive = false;
        this.hdmaSource = 0;
        this.hdmaDest = 0x8000;
        this.hdmaLength = 0;

        // OAM DMA (FF46), stepped per M-cycle by stepDma()
        this.dmaState = 0;      // 0 = idle (fast check for the CPU), 1 = starting and/or transferring
        this.dmaStart = 0;      // M-cycles until a requested transfer starts (0 = none requested)
        this.dmaPendingSrc = 0; // source of the requested transfer
        this.dmaActive = false; // a transfer owns OAM: CPU reads FF, writes are ignored
        this.dmaSrc = 0;        // source base of the running transfer
        this.dmaIndex = 0;      // bytes copied by the running transfer (0..160)
    }

    attachPPU(ppu) {
        this.ppu = ppu;
        // PPU-mode VRAM/OAM access blocking (absent on simple test doubles)
        this.ppuBlocks = !!ppu && typeof ppu.vramBlocked === 'function';
    }
    attachIO(io) { this.ioHandler = io; }
    attachAPU(apu) { this.apu = apu; apu.mmu = this; }

    // ------------------------------------------------------------------
    // ROM loading
    // ------------------------------------------------------------------
    loadRom(romData) {
        this.rom = romData;
        this.cgbMode = this.rom[0x143] === 0x80 || this.rom[0x143] === 0xC0;
        this.cgbHardware = this.cgbMode;

        const type = this.rom[0x147] | 0;
        if (type >= 0x01 && type <= 0x03) this.mbcType = 1;
        else if (type === 0x05 || type === 0x06) this.mbcType = 2;
        else if (type >= 0x0F && type <= 0x13) this.mbcType = 3;
        else if (type >= 0x19 && type <= 0x1E) this.mbcType = 5;
        else this.mbcType = 0;

        this.hasBattery = BATTERY_TYPES.has(type);
        this.hasRtc = type === 0x0F || type === 0x10;
        // MBC1M multicart (1 MiB, a second Nintendo logo at the start of bank 0x10): the
        // board wires only 4 bits of the low bank register, and the 2-bit register is bits 4-5.
        this.mbc1Shift = (this.mbcType === 1 && isMbc1Multicart(this.rom)) ? 4 : 5;

        // ROM geometry
        this.romBankCount = Math.max(1, Math.ceil(romData.length / 16384));
        const n = this.romBankCount;
        this.romBankMask = (n & (n - 1)) === 0 ? n - 1 : -1;

        // External RAM size from header
        let ramSize;
        if (this.mbcType === 2) ramSize = 512;
        else {
            const code = this.rom[0x149] | 0;
            ramSize = code < RAM_SIZES.length ? RAM_SIZES[code] : 32768;
        }
        this.ramSizeExpected = ramSize;
        this.eram = new Uint8Array(ramSize);

        // Banking state
        this.ramEnabled = false;
        this.ramBank = 0;
        this.bankingMode = 0;
        this.mbc1Low = 1;
        this.mbc1High = 0;
        this.mbc2Bank = 1;
        this.romBank = 1;
        this.rtcReg = -1;
        this.rtc.fill(0);
        this.rtcLatched.fill(0);
        this.rtcLatchState = 0xFF;
        this.rtcLast = this.now();
        this.ramDirty = false;

        // Clear memory to prevent artifacts from previous games
        this.vram.fill(0);
        this.oam.fill(0);
        this.wram.fill(0);
        this.hram.fill(0);
        this.io.fill(0);
        this.io[0x0F] = 0x01; // the boot ROM leaves the VBlank request pending (IF reads E1)

        this.vramBank = 0;
        this.vbk = 0;
        this.wramBank = 1;
        this.svbk = 0;
        this.ie = 0;
        this.opri = 0;

        // HDMA
        this.hdma1 = 0; this.hdma2 = 0;
        this.hdma3 = 0; this.hdma4 = 0;
        this.hdma5 = 0xFF;
        this.hdmaActive = false;
        this.hdmaSource = 0;
        this.hdmaDest = 0x8000;
        this.hdmaLength = 0;
        this.resetDma();

        this.updateBanks();

        if (this.verbose) {
            console.log(`Loading ROM size: ${romData.length} bytes, CGB: ${this.cgbMode}, MBC: ${this.mbcType} (Type 0x${type.toString(16)}), RAM: ${ramSize}, battery: ${this.hasBattery}`);
        }
    }

    // ------------------------------------------------------------------
    // Bank offset caches
    // ------------------------------------------------------------------
    wrapRomBank(bank) {
        return this.romBankMask >= 0 ? (bank & this.romBankMask) : (bank % this.romBankCount);
    }

    /** Recompute every cached offset from the banking registers. */
    updateBanks() {
        let bank0 = 0;
        switch (this.mbcType) {
            case 1: {
                if (this.mbc1Low === 0) this.mbc1Low = 1;
                const sh = this.mbc1Shift;
                this.romBank = (this.mbc1High << sh) | (this.mbc1Low & ((1 << sh) - 1));
                if (this.bankingMode) {
                    bank0 = this.mbc1High << sh;
                    this.ramBank = this.mbc1High;
                } else {
                    this.ramBank = 0;
                }
                break;
            }
            case 2: this.romBank = this.mbc2Bank || 1; break;
            case 0: this.romBank = 1; break;
            default: break; // MBC3/MBC5: romBank set directly by register writes
        }
        this.romBank0Offset = this.wrapRomBank(bank0) * 16384;
        this.romBankOffset = this.wrapRomBank(this.romBank) * 16384 - 0x4000;

        // External RAM geometry
        const size = this.eram.length;
        if (this.mbcType === 2) {
            this.ramAddrMask = 0x1FF; this.ramOr = 0xF0; this.ramWriteMask = 0x0F;
        } else {
            this.ramAddrMask = size > 0 && size < 8192 ? size - 1 : 0x1FFF;
            this.ramOr = 0; this.ramWriteMask = 0xFF;
        }
        const ramBanks = Math.ceil(size / 8192);
        if (this.mbcType === 3 && this.ramBank >= 8) {
            this.rtcReg = this.ramBank <= 0x0C ? this.ramBank - 8 : -1;
            this.ramOffset = 0;
        } else {
            this.rtcReg = -1;
            this.ramOffset = ramBanks > 0 ? (this.ramBank % ramBanks) * 8192 : 0;
        }

        this.vramOffset = this.vramBank * 8192 - 0x8000;
        this.wramOffset = (this.wramBank === 0 ? 1 : this.wramBank) * 4096 - 0xD000;
    }

    // ------------------------------------------------------------------
    // Reads
    // ------------------------------------------------------------------
    readByte(addr) {
        if (addr < 0x4000) {
            const v = this.rom[this.romBank0Offset + addr];
            return v === undefined ? 0xFF : v;
        }
        if (addr < 0x8000) {
            const v = this.rom[this.romBankOffset + addr];
            return v === undefined ? 0xFF : v;
        }
        if (addr < 0xA000) {
            if (this.ppuBlocks && this.ppu.vramBlocked()) return 0xFF;
            return this.vram[this.vramOffset + addr];
        }
        if (addr < 0xC000) return this.readExtRam(addr);
        if (addr < 0xD000) return this.wram[addr - 0xC000];
        if (addr < 0xE000) return this.wram[this.wramOffset + addr];
        if (addr < 0xFE00) { // Echo RAM
            if (addr < 0xF000) return this.wram[addr - 0xE000];
            return this.wram[this.wramOffset + addr - 0x2000];
        }
        if (addr < 0xFEA0) {
            if (this.dmaActive || (this.ppuBlocks && this.ppu.oamBlocked())) return 0xFF;
            return this.oam[addr - 0xFE00];
        }
        if (addr < 0xFF00) {
            // Unusable area: 0 on DMG, repeating high-nibble pattern on CGB
            return this.cgbHardware ? (addr & 0xF0) | ((addr >> 4) & 0x0F) : 0;
        }
        if (addr < 0xFF80) return this.readIO(addr);
        if (addr < 0xFFFF) return this.hram[addr - 0xFF80];
        if (addr === 0xFFFF) return this.ie;
        return 0;
    }

    readExtRam(addr) {
        if (!this.ramEnabled) return 0xFF;
        if (this.rtcReg >= 0) return this.rtcLatched[this.rtcReg];
        const v = this.eram[this.ramOffset + (addr & this.ramAddrMask)];
        return v === undefined ? 0xFF : (v | this.ramOr);
    }

    readIO(addr) {
        if (addr === 0xFF0F) return this.io[0x0F] | 0xE0;
        if (addr === 0xFF46) return this.io[0x46]; // last value written to OAM DMA
        if ((addr >= 0xFF40 && addr <= 0xFF4B) || (addr >= 0xFF68 && addr <= 0xFF6B)) {
            if (addr >= 0xFF68 && !this.cgbHardware) return 0xFF; // CGB palettes
            // Palette data is not readable while the console is in DMG compatibility mode.
            if ((addr === 0xFF69 || addr === 0xFF6B) && !this.cgbMode) return 0xFF;
            // BCPS/OCPS: bit 6 is unused and reads 1.
            if ((addr === 0xFF68 || addr === 0xFF6A) && this.ppu) return this.ppu.readByte(addr) | 0x40;
            if (this.ppu) return this.ppu.readByte(addr);
            return this.io[addr & 0x7F];
        }
        if (addr >= 0xFF10 && addr <= 0xFF3F) {
            if (this.apu) return this.apu.readByte(addr);
            return this.io[addr & 0x7F];
        }
        if (addr === 0xFF4D) { // KEY1 exists on CGB only
            if (!this.cgbMode) return 0xFF; // KEY1 is locked out in DMG compatibility mode
            if (this.ioHandler) return this.ioHandler.readByte(addr);
            return this.io[0x4D];
        }
        if (addr <= 0xFF07) { // joypad, serial (FF01/FF02), DIV/TIMA/TMA/TAC
            if (this.ioHandler) return this.ioHandler.readByte(addr);
            return this.io[addr & 0x7F];
        }
        switch (addr) {
            case 0xFF4F: return this.cgbHardware ? (this.vbk | 0xFE) : 0xFF;
            case 0xFF70: return this.cgbMode ? (this.svbk | 0xF8) : 0xFF;
            case 0xFF55: return this.cgbHardware ? this.hdma5 : 0xFF;
            case 0xFF6C: return this.cgbHardware ? (this.opri | 0xFE) : 0xFF;
            case 0xFF51: case 0xFF52: case 0xFF53: case 0xFF54: return 0xFF; // write-only
            case 0xFF4C: case 0xFF4E: case 0xFF50: case 0xFF71:
                return 0xFF;
            // CGB-only registers (all read FF on DMG)
            case 0xFF56: return this.cgbMode ? ((this.io[0x56] & 0xC1) | 0x3E) : 0xFF; // RP: no IR light
            case 0xFF72: case 0xFF73: return this.cgbHardware ? this.io[addr & 0x7F] : 0xFF;
            case 0xFF74: return this.cgbMode ? this.io[0x74] : 0xFF; // only accessible in CGB mode
            case 0xFF75: return this.cgbHardware ? (this.io[0x75] | 0x8F) : 0xFF;
            case 0xFF76: case 0xFF77: return this.cgbHardware ? 0x00 : 0xFF; // PCM amplitudes: silent
        }
        if ((addr >= 0xFF08 && addr <= 0xFF0E) ||
            (addr >= 0xFF57 && addr <= 0xFF67) ||
            (addr >= 0xFF6D && addr <= 0xFF6F) ||
            addr >= 0xFF78) return 0xFF;
        return this.io[addr & 0x7F];
    }

    // ------------------------------------------------------------------
    // Writes
    // ------------------------------------------------------------------
    writeByte(addr, val) {
        if (addr < 0x8000) { this.handleMBC(addr, val); return; }
        if (addr < 0xA000) {
            if (this.ppuBlocks && this.ppu.vramWriteBlocked()) return;
            this.vram[this.vramOffset + addr] = val;
            return;
        }
        if (addr < 0xC000) { this.writeExtRam(addr, val); return; }
        if (addr < 0xD000) { this.wram[addr - 0xC000] = val; return; }
        if (addr < 0xE000) { this.wram[this.wramOffset + addr] = val; return; }
        if (addr < 0xFE00) { // Echo RAM
            if (addr < 0xF000) this.wram[addr - 0xE000] = val;
            else this.wram[this.wramOffset + addr - 0x2000] = val;
            return;
        }
        if (addr < 0xFEA0) {
            if (this.dmaActive || (this.ppuBlocks && this.ppu.oamWriteBlocked())) return;
            this.oam[addr - 0xFE00] = val;
            return;
        }
        if (addr < 0xFF00) return;
        if (addr < 0xFF80) { this.writeIO(addr, val); return; }
        if (addr < 0xFFFF) { this.hram[addr - 0xFF80] = val; return; }
        if (addr === 0xFFFF) this.ie = val;
    }

    writeExtRam(addr, val) {
        if (!this.ramEnabled) return;
        if (this.rtcReg >= 0) {
            this.writeRtc(this.rtcReg, val);
            this.ramDirty = true;
            return;
        }
        const idx = this.ramOffset + (addr & this.ramAddrMask);
        if (idx < this.eram.length) {
            this.eram[idx] = val & this.ramWriteMask;
            this.ramDirty = true;
        }
    }

    writeIO(addr, val) {
        if (addr === 0xFF46) { this.startOamDma(val); return; }

        if (this.cgbHardware) {
            switch (addr) {
                case 0xFF4F: this.vbk = val & 1; this.vramBank = this.vbk; this.vramOffset = this.vramBank * 8192 - 0x8000; return;
                case 0xFF70: {
                    if (!this.cgbMode) return; // WRAM banking is locked in DMG compatibility mode
                    this.svbk = val & 7;
                    this.wramBank = this.svbk === 0 ? 1 : this.svbk;
                    this.wramOffset = this.wramBank * 4096 - 0xD000;
                    return;
                }
                case 0xFF51: case 0xFF52: case 0xFF53: case 0xFF54: case 0xFF55:
                    if (!this.cgbMode) return; // VRAM DMA is locked in DMG compatibility mode
                    break;
                case 0xFF6C: if (!this.cgbMode) return; break; // OPRI is locked in compatibility mode
            }
            switch (addr) {
                case 0xFF51: this.hdma1 = val; return;
                case 0xFF52: this.hdma2 = val; return;
                case 0xFF53: this.hdma3 = val; return;
                case 0xFF54: this.hdma4 = val; return;
                case 0xFF55: this.startHDMA(val); return;
                case 0xFF6C: this.opri = val & 1; return;
            }
        }

        if (addr === 0xFF0F) { this.io[0x0F] = val; return; }

        if ((addr >= 0xFF40 && addr <= 0xFF4B) || (addr >= 0xFF68 && addr <= 0xFF6B)) {
            if (this.ppu) { this.ppu.writeByte(addr, val); return; }
        } else if (addr >= 0xFF10 && addr <= 0xFF3F) {
            if (this.apu) { this.apu.writeByte(addr, val); return; }
        } else if (addr <= 0xFF07 || addr === 0xFF4D) {
            if (addr === 0xFF4D && !this.cgbMode) return; // KEY1 exists on CGB only
            if (this.ioHandler) { this.ioHandler.writeByte(addr, val); return; }
        }

        this.io[addr & 0x7F] = val;
    }

    // ------------------------------------------------------------------
    // Mappers
    // ------------------------------------------------------------------
    handleMBC(addr, val) {
        switch (this.mbcType) {
            case 1: // MBC1
                if (addr < 0x2000) {
                    this.ramEnabled = (val & 0x0F) === 0x0A;
                } else if (addr < 0x4000) {
                    this.mbc1Low = (val & 0x1F) || 1;
                    this.updateBanks();
                } else if (addr < 0x6000) {
                    this.mbc1High = val & 0x03;
                    this.updateBanks();
                } else {
                    this.bankingMode = val & 1;
                    this.updateBanks();
                }
                break;

            case 2: // MBC2: bit 8 of the address selects the register
                if (addr >= 0x4000) break;
                if (addr & 0x100) {
                    this.mbc2Bank = (val & 0x0F) || 1;
                    this.updateBanks();
                } else {
                    this.ramEnabled = (val & 0x0F) === 0x0A;
                }
                break;

            case 3: // MBC3
                if (addr < 0x2000) {
                    this.ramEnabled = (val & 0x0F) === 0x0A;
                } else if (addr < 0x4000) {
                    this.romBank = (val & 0x7F) || 1;
                    this.updateBanks();
                } else if (addr < 0x6000) {
                    if (val <= 0x03 || (val >= 0x08 && val <= 0x0C)) {
                        this.ramBank = val;
                        this.updateBanks();
                    }
                } else {
                    // Latch: write 0 then 1
                    if (this.rtcLatchState === 0 && val === 1) this.latchRtc();
                    this.rtcLatchState = val;
                }
                break;

            case 5: // MBC5
                if (addr < 0x2000) {
                    this.ramEnabled = (val & 0x0F) === 0x0A;
                } else if (addr < 0x3000) {
                    this.romBank = (this.romBank & 0x100) | (val & 0xFF);
                    this.updateBanks();
                } else if (addr < 0x4000) {
                    this.romBank = (this.romBank & 0xFF) | ((val & 1) << 8);
                    this.updateBanks();
                } else if (addr < 0x6000) {
                    this.ramBank = val & 0x0F;
                    this.updateBanks();
                }
                break;

            default: break; // ROM only: ignore
        }
    }

    // ------------------------------------------------------------------
    // MBC3 real time clock
    // ------------------------------------------------------------------
    /** Advance the live RTC registers to the current time. */
    rtcSync() {
        const now = this.now();
        const rtc = this.rtc;
        if (rtc[4] & 0x40) { this.rtcLast = now; return; } // halted
        let elapsed = Math.floor((now - this.rtcLast) / 1000);
        if (elapsed <= 0) return;
        this.rtcLast += elapsed * 1000;
        const day = rtc[3] | ((rtc[4] & 1) << 8);
        let total = rtc[0] + rtc[1] * 60 + rtc[2] * 3600 + day * 86400 + elapsed;
        const s = total % 60; total = (total - s) / 60;
        const m = total % 60; total = (total - m) / 60;
        const h = total % 24; total = (total - h) / 24;
        let carry = rtc[4] & 0x80;
        let d = total;
        if (d > 511) { carry = 0x80; d &= 511; }
        rtc[0] = s; rtc[1] = m; rtc[2] = h; rtc[3] = d & 0xFF;
        rtc[4] = (rtc[4] & 0x40) | carry | ((d >> 8) & 1);
    }

    latchRtc() {
        this.rtcSync();
        this.rtcLatched.set(this.rtc);
    }

    writeRtc(reg, val) {
        this.rtcSync();
        switch (reg) {
            case 0: this.rtc[0] = val & 63; this.rtcLast = this.now(); break;
            case 1: this.rtc[1] = val & 63; break;
            case 2: this.rtc[2] = val & 31; break;
            case 3: this.rtc[3] = val & 0xFF; break;
            case 4: this.rtc[4] = val & 0xC1; break;
        }
        // Writes take effect on the latched view too (what the game reads back)
        this.rtcLatched[reg] = this.rtc[reg];
    }

    // ------------------------------------------------------------------
    // Battery save API
    // ------------------------------------------------------------------
    exportBatteryRam() {
        if (!this.hasBattery) return null;
        const size = this.eram.length;
        if (size === 0 && !this.hasRtc) return null;
        const out = new Uint8Array(size + (this.hasRtc ? RTC_TRAILER : 0));
        out.set(this.eram);
        if (this.hasRtc) {
            this.rtcSync();
            out.set(this.rtc, size);
            const dv = new DataView(out.buffer);
            dv.setFloat64(size + 5, this.rtcLast, true);
        }
        return out;
    }

    importBatteryRam(data) {
        if (!data || !data.length) return;
        const u8 = data instanceof Uint8Array ? data : Uint8Array.from(data);
        const size = this.eram.length;
        const n = Math.min(size, u8.length);
        this.eram.fill(0);
        this.eram.set(u8.subarray(0, n));
        if (this.hasRtc && u8.length >= size + RTC_TRAILER) {
            this.rtc.set(u8.subarray(size, size + 5));
            this.rtc[0] &= 63; this.rtc[1] &= 63; this.rtc[2] &= 31; this.rtc[4] &= 0xC1;
            const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
            const ts = dv.getFloat64(size + 5, true);
            this.rtcLast = Number.isFinite(ts) && ts > 0 && ts <= this.now() ? ts : this.now();
            this.rtcSync();
            this.rtcLatched.set(this.rtc);
        }
        this.updateBanks();
    }

    // ------------------------------------------------------------------
    readWord(addr) { return this.readByte(addr & 0xFFFF) | (this.readByte((addr + 1) & 0xFFFF) << 8); }
    writeWord(addr, val) { this.writeByte(addr & 0xFFFF, val & 0xFF); this.writeByte((addr + 1) & 0xFFFF, (val >> 8) & 0xFF); }

    // OAM DMA. The write requests a transfer; after one M-cycle of setup it
    // copies one byte per M-cycle for 160 M-cycles, during which OAM belongs
    // to the DMA (CPU reads FF, writes are ignored). OAM is released one
    // M-cycle after the last byte. A new request while a transfer runs lets
    // the old one continue through the setup cycle of the new one. Sources
    // E0-FF read the echo of WRAM (C0-DF).
    startOamDma(value) {
        this.io[0x46] = value & 0xFF;
        this.dmaPendingSrc = (value & 0xFF) << 8;
        this.dmaStart = 2;
        this.dmaState = 1;
    }

    resetDma() {
        this.dmaState = 0;
        this.dmaStart = 0;
        this.dmaPendingSrc = 0;
        this.dmaActive = false;
        this.dmaSrc = 0;
        this.dmaIndex = 0;
    }

    /** Advance OAM DMA by `mcycles` M-cycles (CPU clock). */
    stepDma(mcycles) {
        while (mcycles-- > 0 && this.dmaState !== 0) {
            if (this.dmaStart > 0 && --this.dmaStart === 0) {
                this.dmaSrc = this.dmaPendingSrc;
                this.dmaIndex = 0;
                this.dmaActive = true;
            }
            if (!this.dmaActive) continue;
            const i = this.dmaIndex;
            if (i < 160) {
                let src = this.dmaSrc + i;
                if (src >= 0xE000) src -= 0x2000;
                this.oam[i] = this.readByte(src);
                this.dmaIndex = i + 1;
            } else {
                this.dmaActive = false; // released one M-cycle after the last byte
                if (this.dmaStart === 0) this.dmaState = 0;
            }
        }
    }

    // ------------------------------------------------------------------
    // CGB HDMA
    // ------------------------------------------------------------------
    startHDMA(val) {
        // Bit7=0 while an HBlank transfer is running: cancel it.
        if (this.hdmaActive && !(val & 0x80)) {
            this.hdmaActive = false;
            this.hdma5 = 0x80 | ((this.hdmaLength - 1) & 0x7F);
            return;
        }

        const src = ((this.hdma1 << 8) | (this.hdma2 & 0xF0)) & 0xFFF0;
        const dest = 0x8000 | (((this.hdma3 & 0x1F) << 8) | (this.hdma4 & 0xF0));
        const blocks = (val & 0x7F) + 1;

        if (!(val & 0x80)) {
            // General purpose DMA: copy everything now.
            const base = this.vramBank * 8192;
            const off = dest & 0x1FFF;
            const len = blocks * 16;
            for (let i = 0; i < len; i++) {
                this.vram[base + ((off + i) & 0x1FFF)] = this.readByte((src + i) & 0xFFFF);
            }
            this.hdmaActive = false;
            this.hdmaLength = 0;
            this.hdma5 = 0xFF;
        } else {
            this.hdmaSource = src;
            this.hdmaDest = dest;
            this.hdmaLength = blocks;
            this.hdmaActive = true;
            this.hdma5 = (blocks - 1) & 0x7F;
        }
    }

    /** Copy one 16-byte block; the PPU calls this once per HBlank. */
    stepHDMA() {
        if (!this.hdmaActive) return;
        const base = this.vramBank * 8192;
        const off = this.hdmaDest & 0x1FFF;
        for (let i = 0; i < 16; i++) {
            this.vram[base + ((off + i) & 0x1FFF)] = this.readByte((this.hdmaSource + i) & 0xFFFF);
        }
        this.hdmaDest = 0x8000 | ((off + 16) & 0x1FFF);
        this.hdmaSource = (this.hdmaSource + 16) & 0xFFFF;
        this.hdmaLength--;
        if (this.hdmaLength <= 0) {
            this.hdmaActive = false;
            this.hdmaLength = 0;
            this.hdma5 = 0xFF;
        } else {
            this.hdma5 = (this.hdmaLength - 1) & 0x7F;
        }
    }

    // ------------------------------------------------------------------
    // Savestates
    // ------------------------------------------------------------------
    save() {
        this.rtcSync();
        return {
            version: 2,
            romBank: this.romBank,
            mbcType: this.mbcType,
            ramEnabled: this.ramEnabled,
            ramBank: this.ramBank,
            bankingMode: this.bankingMode,
            mbc1Low: this.mbc1Low,
            mbc1High: this.mbc1High,
            mbc2Bank: this.mbc2Bank,
            rtcLatchState: this.rtcLatchState,
            rtc: Array.from(this.rtc),
            rtcLatched: Array.from(this.rtcLatched),
            rtcLast: this.rtcLast,
            eram: u8ToB64(this.eram),
            vram: u8ToB64(this.vram),
            vramBank: this.vramBank,
            wram: u8ToB64(this.wram),
            wramBank: this.wramBank,
            hram: u8ToB64(this.hram),
            io: u8ToB64(this.io),
            oam: u8ToB64(this.oam),
            ie: this.ie,
            opri: this.opri,
            cgbMode: this.cgbMode,
            cgbHardware: this.cgbHardware,
            vbk: this.vbk,
            svbk: this.svbk,
            hdma1: this.hdma1,
            hdma2: this.hdma2,
            hdma3: this.hdma3,
            hdma4: this.hdma4,
            hdma5: this.hdma5,
            hdmaActive: this.hdmaActive,
            hdmaSource: this.hdmaSource,
            hdmaDest: this.hdmaDest,
            hdmaLength: this.hdmaLength,
            dmaStart: this.dmaStart,
            dmaPendingSrc: this.dmaPendingSrc,
            dmaActive: this.dmaActive,
            dmaSrc: this.dmaSrc,
            dmaIndex: this.dmaIndex
        };
    }

    load(data) {
        if (!data) return;
        const d = (v, def) => (v === undefined || v === null ? def : v);

        this.romBank = d(data.romBank, 1);
        this.ramEnabled = !!data.ramEnabled;
        this.ramBank = d(data.ramBank, 0);
        this.bankingMode = d(data.bankingMode, 0);

        // MBC1 registers (derive from old-format romBank/ramBank when absent)
        if (data.mbc1Low !== undefined) {
            this.mbc1Low = data.mbc1Low || 1;
            this.mbc1High = d(data.mbc1High, 0) & 3;
        } else {
            this.mbc1Low = (this.romBank & 0x1F) || 1;
            this.mbc1High = this.bankingMode ? (this.ramBank & 3) : ((this.romBank >> 5) & 3);
        }
        this.mbc2Bank = d(data.mbc2Bank, this.romBank & 0x0F) || 1;

        // RTC
        this.rtcLatchState = d(data.rtcLatchState, 0xFF);
        if (data.rtc) this.rtc.set(data.rtc.slice(0, 5));
        if (data.rtcLatched) this.rtcLatched.set(data.rtcLatched.slice(0, 5));
        this.rtcLast = d(data.rtcLast, this.now());

        // External RAM (new name `eram`, old name `erom`)
        let eram = decodeBytes(data.eram !== undefined ? data.eram : data.erom);
        if (eram) {
            if (this.rom.length > 0 && this.ramSizeExpected !== undefined && eram.length > this.ramSizeExpected) {
                eram = eram.subarray(0, this.ramSizeExpected);
            }
            this.eram = eram;
        }

        this.vramBank = d(data.vramBank, 0);
        this.wramBank = d(data.wramBank, 1);
        copyInto(this.vram, decodeBytes(data.vram));
        copyInto(this.wram, decodeBytes(data.wram));
        copyInto(this.hram, decodeBytes(data.hram));
        copyInto(this.io, decodeBytes(data.io));
        copyInto(this.oam, decodeBytes(data.oam));

        this.ie = d(data.ie, 0);
        this.opri = d(data.opri, 0);
        this.cgbMode = !!data.cgbMode;
        this.cgbHardware = data.cgbHardware !== undefined ? !!data.cgbHardware : this.cgbMode;
        this.vbk = d(data.vbk, 0);
        this.svbk = d(data.svbk, 0);

        this.hdma1 = d(data.hdma1, 0);
        this.hdma2 = d(data.hdma2, 0);
        this.hdma3 = d(data.hdma3, 0);
        this.hdma4 = d(data.hdma4, 0);
        this.hdma5 = d(data.hdma5, 0xFF);
        this.hdmaActive = !!data.hdmaActive;
        this.hdmaSource = d(data.hdmaSource, 0);
        this.hdmaDest = 0x8000 | (d(data.hdmaDest, 0x8000) & 0x1FFF);
        this.hdmaLength = d(data.hdmaLength, 0);

        // OAM DMA in flight (absent in older states: none)
        this.dmaStart = d(data.dmaStart, 0) & 3;
        this.dmaPendingSrc = d(data.dmaPendingSrc, 0) & 0xFF00;
        this.dmaActive = !!data.dmaActive;
        this.dmaSrc = d(data.dmaSrc, 0) & 0xFF00;
        this.dmaIndex = Math.min(160, Math.max(0, d(data.dmaIndex, 0) | 0));
        this.dmaState = (this.dmaStart > 0 || this.dmaActive) ? 1 : 0;

        this.updateBanks();
    }
}
