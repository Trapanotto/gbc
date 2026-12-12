// Memory management unit: cartridge mappers (none/MBC1/MBC2/MBC3/MBC5 in the MMU; MBC7, HuC1,
// HuC-3, Pocket Camera and MMM01 as mapper objects at the end of this file), VRAM/WRAM
// banking, IO dispatch, OAM DMA, CGB HDMA, battery saves, savestates.

// ---- OAM DMA buses (see MMU.dmaBusAddr) ----
const BUS_MAIN = 0; // DMG: cartridge and WRAM; CGB: cartridge only
const BUS_RAM = 1;  // CGB: WRAM
const BUS_VRAM = 2;
function dmaBus(addr, cgb) {
    if (addr < 0x8000) return BUS_MAIN;
    if (addr < 0xA000) return BUS_VRAM;
    if (addr < 0xC000) return BUS_MAIN;
    return cgb ? BUS_RAM : BUS_MAIN;
}

// ---- CGB VRAM DMA (HDMA/GDMA) cycle stealing (see MMU.runHdma) ----
const HDMA_SETUP_CPU_T = 4;  // one CPU M-cycle before the first byte
const HDMA_BLOCK_SYS_T = 32; // 16 bytes at 2 bytes per 4 system T-cycles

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

const BATTERY_TYPES = new Set([0x03, 0x06, 0x09, 0x0D, 0x0F, 0x10, 0x13, 0x1B, 0x1E, 0x22, 0xFC, 0xFE, 0xFF]);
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
        // Cheats (js/cheats.js CheatSet) or null. Only the CPU-visible ROM reads are patched:
        // the ROM image, header parsing and savestates never see it. Non-enumerable so the
        // "every field is saved" guard in tests/savestate.test.mjs does not count it as state.
        Object.defineProperty(this, 'cheats', { value: null, writable: true, enumerable: false, configurable: true });
        this.romBankCount = 1;
        this.romBankMask = 0;      // bankCount-1 when power of two, else -1
        this.romBank = 1;          // effective switchable ROM bank number (unwrapped)
        this.romBank0Offset = 0;   // byte offset into rom for 0x0000-0x3FFF
        this.romBankOffset = -0x4000; // byte offset for 0x4000-0x7FFF, minus 0x4000

        // MBC state
        this.mbcType = 0; // 0=None, 1=MBC1, 2=MBC2, 3=MBC3, 5=MBC5, others: see MAPPER_MBC_TYPE
        this.mapper = null; // mapper object for MBC7 / HuC1 / HuC-3 / Pocket Camera / MMM01 (below)
        // Host input for the Pocket Camera: a function returning a 128x112 greyscale
        // Uint8Array (0 = black .. 255 = white, row-major), or such an array; null = test pattern.
        this.cameraSource = null;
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
        this.rtcSub = 0;                     // ms elapsed in the current RTC second (prescaler)
        this.now = () => Date.now();         // injectable clock (ms; fractions are honoured)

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
        this.hdmaRun = false;   // a VRAM DMA transfer is due at the end of the current instruction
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
        // MMM01 multicarts boot the menu in the last 32 KiB, which carries the real header
        const hdr = mmm01HeaderBase(romData);
        this.cgbMode = this.rom[hdr + 0x143] === 0x80 || this.rom[hdr + 0x143] === 0xC0;
        this.cgbHardware = this.cgbMode;

        const type = this.rom[hdr + 0x147] | 0;
        this.mapper = createMapper(type, this);
        if (type >= 0x01 && type <= 0x03) this.mbcType = 1;
        else if (type === 0x05 || type === 0x06) this.mbcType = 2;
        else if (type >= 0x0F && type <= 0x13) this.mbcType = 3;
        else if (type >= 0x19 && type <= 0x1E) this.mbcType = 5;
        else if (this.mapper) this.mbcType = MAPPER_MBC_TYPE[type];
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
            const code = this.rom[hdr + 0x149] | 0;
            ramSize = code < RAM_SIZES.length ? RAM_SIZES[code] : 32768;
        }
        if (this.mapper) ramSize = this.mapper.ramSize(ramSize);
        this.ramSizeExpected = ramSize;
        this.eram = new Uint8Array(ramSize);
        if (this.mapper) this.mapper.reset();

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
        this.rtcSub = 0;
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
        this.hdmaRun = false;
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
            case 3: case 5: break; // MBC3/MBC5: romBank set directly by register writes
            default:
                if (this.mapper !== null) { bank0 = this.mapper.bank0(); this.romBank = this.mapper.romBank(); }
                break;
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
            if (this.cheats !== null && this.cheats.hasRomPatches) return this.cheats.romPatch(addr, v === undefined ? 0xFF : v);
            return v === undefined ? 0xFF : v;
        }
        if (addr < 0x8000) {
            const v = this.rom[this.romBankOffset + addr];
            if (this.cheats !== null && this.cheats.hasRomPatches) return this.cheats.romPatch(addr, v === undefined ? 0xFF : v);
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
        if (this.mapper !== null) return this.mapper.readRam(addr);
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
            case 0xFF76: case 0xFF77: // PCM12/PCM34: channel digital outputs (read-only, CGB hardware)
                if (!this.cgbHardware) return 0xFF;
                return this.apu ? this.apu.readPcm(addr) : 0x00;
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
        if (this.mapper !== null) { this.mapper.writeRam(addr, val); return; }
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
                case 0xFF51: case 0xFF52: case 0xFF53: case 0xFF54: this.writeHdmaReg(addr, val); return;
                case 0xFF55: this.startHDMA(val); return;
                case 0xFF6C: this.opri = val & 1; return;
            }
        }

        if (addr === 0xFF0F) { this.io[0x0F] = val; return; }

        if ((addr >= 0xFF40 && addr <= 0xFF4B) || (addr >= 0xFF68 && addr <= 0xFF6B)) {
            if (addr === 0xFF40 && !(val & 0x80) && this.hdmaActive) this.hdmaLcdOff();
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

            default: // ROM only: ignore; mapper objects handle their own registers
                if (this.mapper !== null) this.mapper.writeRom(addr, val);
                break;
        }
    }

    /**
     * MBC7 accelerometer input (host side, not saved): x -1 (tilted left) .. +1 (right),
     * y -1 (tilted up / away) .. +1 (down / towards the player), in units of 1 g.
     * Ignored for other cartridges. The game sees the value at its next latch.
     */
    setTilt(x, y) {
        if (this.mapper !== null && typeof this.mapper.setTilt === 'function') this.mapper.setTilt(x, y);
    }

    // ------------------------------------------------------------------
    // MBC3 real time clock
    // ------------------------------------------------------------------
    // The registers are plain counters of their bit width (S/M 6 bits, H 5 bits, day 9 bits):
    // values written out of the normal range are kept and count on; a register carries into
    // the next one only when it reaches 60/60/24, and wraps to 0 without a carry when it
    // overflows its bit width. `rtcSub` is the sub-second prescaler (ms into the current
    // second): it is cleared by writes to the seconds register and frozen while halted.

    /** Advance the live RTC registers to the current time. */
    rtcSync() {
        const now = this.now();
        const dt = now - this.rtcLast;
        this.rtcLast = now;
        if (!(dt > 0) || (this.rtc[4] & 0x40)) return; // clock went back / halted: nothing counts
        const sub = this.rtcSub + dt;
        if (sub < 1000) { this.rtcSub = sub; return; }
        const ticks = Math.floor(sub / 1000);
        this.rtcSub = sub - ticks * 1000;
        this.rtcAdvance(ticks);
    }

    /** One RTC tick (one second). */
    rtcTick() {
        const r = this.rtc;
        r[0] = (r[0] + 1) & 63; if (r[0] !== 60) return; r[0] = 0;
        r[1] = (r[1] + 1) & 63; if (r[1] !== 60) return; r[1] = 0;
        r[2] = (r[2] + 1) & 31; if (r[2] !== 24) return; r[2] = 0;
        let day = (r[3] | ((r[4] & 1) << 8)) + 1;
        if (day > 511) { day = 0; r[4] |= 0x80; }
        r[3] = day & 0xFF;
        r[4] = (r[4] & 0xFE) | (day >> 8);
    }

    /** Advance by `n` seconds (tick by tick while a register is out of range, then arithmetic). */
    rtcAdvance(n) {
        const r = this.rtc;
        while (n > 0 && (r[0] >= 60 || r[1] >= 60 || r[2] >= 24)) { this.rtcTick(); n--; }
        if (n <= 0) return;
        const day = r[3] | ((r[4] & 1) << 8);
        let total = r[0] + r[1] * 60 + r[2] * 3600 + day * 86400 + n;
        const s = total % 60; total = (total - s) / 60;
        const m = total % 60; total = (total - m) / 60;
        const h = total % 24; total = (total - h) / 24;
        let carry = r[4] & 0x80;
        let d = total;
        if (d > 511) { carry = 0x80; d %= 512; }
        r[0] = s; r[1] = m; r[2] = h; r[3] = d & 0xFF;
        r[4] = (r[4] & 0x40) | carry | ((d >> 8) & 1);
    }

    latchRtc() {
        this.rtcSync();
        this.rtcLatched.set(this.rtc);
    }

    // Writes go to the live counters only; the game sees them after the next latch.
    writeRtc(reg, val) {
        this.rtcSync();
        switch (reg) {
            case 0: this.rtc[0] = val & 63; this.rtcSub = 0; break;
            case 1: this.rtc[1] = val & 63; break;
            case 2: this.rtc[2] = val & 31; break;
            case 3: this.rtc[3] = val & 0xFF; break;
            case 4: this.rtc[4] = val & 0xC1; break;
        }
    }

    // ------------------------------------------------------------------
    // Battery save API
    // ------------------------------------------------------------------
    exportBatteryRam() {
        if (!this.hasBattery) return null;
        const size = this.eram.length;
        // mapper data kept after the RAM (HuC-3 clock), like the MBC3 RTC trailer
        const extra = this.mapper !== null && this.mapper.exportExtra ? this.mapper.exportExtra() : null;
        if (size === 0 && !this.hasRtc && !extra) return null;
        const out = new Uint8Array(size + (this.hasRtc ? RTC_TRAILER : 0) + (extra ? extra.length : 0));
        out.set(this.eram);
        if (extra) out.set(extra, size);
        if (this.hasRtc) {
            this.rtcSync();
            out.set(this.rtc, size);
            const dv = new DataView(out.buffer);
            // the time the current second began, so the prescaler survives (same 13-byte format)
            dv.setFloat64(size + 5, this.rtcLast - this.rtcSub, true);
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
        if (this.mapper !== null && this.mapper.importExtra && u8.length > size) this.mapper.importExtra(u8.subarray(size));
        if (this.hasRtc && u8.length >= size + RTC_TRAILER) {
            this.rtc.set(u8.subarray(size, size + 5));
            this.rtc[0] &= 63; this.rtc[1] &= 63; this.rtc[2] &= 31; this.rtc[4] &= 0xC1;
            const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
            const ts = dv.getFloat64(size + 5, true);
            this.rtcLast = Number.isFinite(ts) && ts > 0 && ts <= this.now() ? ts : this.now();
            this.rtcSub = 0;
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

    // OAM DMA bus conflicts (SameBoy memory.c is_addr_in_dma_use / GB_read_memory /
    // GB_write_memory; Pan Docs "OAM DMA Transfer": only HRAM is safe during a transfer).
    // Once the transfer copies bytes (not during its setup M-cycle), the DMA drives the
    // address bus it reads from: a CPU access below FE00 that goes over the same bus reaches
    // the address of the byte the DMA read in this M-cycle instead. Buses: DMG - VRAM
    // (8000-9FFF) and everything else; CGB - VRAM, cartridge (0000-7FFF, A000-BFFF) and
    // WRAM (C000-FDFF). Returns the address the CPU access really reaches, or -1 (CGB,
    // cartridge-bus access while the DMA reads E000+: reads give FF, writes are lost).
    // Called by the CPU, after it has synced the DMA to the access's T-cycle.
    dmaBusAddr(addr) {
        if (!this.dmaActive || this.dmaStart !== 0 || addr >= 0xFE00) return addr;
        const src = (this.dmaSrc + this.dmaIndex) & 0xFFFF; // next byte the DMA reads
        if (src === addr || (src >= 0xE000 && (src & ~0x2000) === addr)) return addr;
        const cgb = this.cgbHardware;
        const busA = dmaBus(addr, cgb), busS = dmaBus(src, cgb);
        let conflict;
        if (cgb && addr >= 0xC000) conflict = busS !== BUS_VRAM;
        else if (cgb && src >= 0xE000) conflict = busA !== BUS_VRAM;
        else conflict = busA === busS;
        if (!conflict) return addr;
        if (cgb && busA === BUS_MAIN && src >= 0xE000) return -1;
        const last = (src - 1) & 0xFFFF;
        if (cgb && addr >= 0xC000 && (busS !== BUS_RAM || src >= 0xE000)) return (last & 0x1000) | (addr & 0x0FFF) | 0xC000;
        return last >= 0xE000 ? last - 0x2000 : last;
    }

    resetDma() {
        this.dmaState = 0;
        this.dmaStart = 0;
        this.dmaPendingSrc = 0;
        this.dmaActive = false;
        this.dmaSrc = 0;
        this.dmaIndex = 0;
    }

    /** Advance OAM DMA by `mcycles` M-cycles (CPU clock). Also runs a pending VRAM DMA. */
    stepDma(mcycles) {
        if (this.hdmaRun) {
            // A VRAM DMA waits for the end of the current instruction (see hdmaRequest()).
            const cpu = this.ioHandler && this.ioHandler.cpu;
            if (!cpu || cpu.pend < 0) this.runHdma();
            if (this.dmaStart === 0 && !this.dmaActive) { this.dmaState = this.hdmaRun ? 1 : 0; return; }
        }
        this.stepOamDma(mcycles);
    }

    /** OAM DMA only: advance it by `mcycles` M-cycles (one byte at the end of each). */
    stepOamDma(mcycles) {
        while (mcycles-- > 0 && (this.dmaStart > 0 || this.dmaActive)) {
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
            }
        }
        if (this.dmaStart === 0 && !this.dmaActive && !this.hdmaRun) this.dmaState = 0;
    }

    /** The PPU's view of OAM while an OAM DMA writes it (Pan Docs "OAM DMA Transfer"):
     *  -1 = no DMA, else the OAM offset of the 16-bit word the DMA is writing. */
    dmaOamWord() {
        return (this.dmaActive && this.dmaIndex < 160) ? (this.dmaIndex & 0xFE) : -1;
    }

    // ------------------------------------------------------------------
    // CGB HDMA
    // ------------------------------------------------------------------
    // Model (after SameBoy / SameSuite): HDMA1-4 write straight into the running source and
    // destination counters, which keep counting across transfers (a new transfer continues
    // where the last one stopped unless they are rewritten). The low 4 bits are ignored.
    // `hdmaLength` = blocks left; FF55 reads bit 7 = idle, bits 0-6 = blocks left - 1.
    // `hdmaActive` = HBlank mode armed; `hdmaRun` = a transfer is due at the end of the
    // current CPU instruction (GDMA: all blocks; HBlank: one block). Writing FF55 always
    // loads the length; with bit 7 clear during an HBlank transfer it only stops it.
    // An HBlank transfer started in mode 0 (or with the LCD off) copies one block at once,
    // turning the LCD off during one copies a block too, and no block is copied for an
    // HBlank that starts while the CPU is halted. The CPU is stalled while bytes move.

    writeHdmaReg(addr, val) {
        switch (addr) {
            case 0xFF51:
                this.hdma1 = val;
                this.hdmaSource = (this.hdmaSource & 0xF0) | (val << 8);
                if (this.hdmaSource >= 0xE000) this.hdmaSource |= 0xF000;
                break;
            case 0xFF52: this.hdma2 = val; this.hdmaSource = (this.hdmaSource & 0xFF00) | (val & 0xF0); break;
            case 0xFF53: this.hdma3 = val; this.hdmaDest = (this.hdmaDest & 0xF0) | (val << 8); break;
            case 0xFF54: this.hdma4 = val; this.hdmaDest = (this.hdmaDest & 0xFF00) | (val & 0xF0); break;
        }
    }

    updateHdma5() {
        this.hdma5 = (this.hdmaActive || this.hdmaRun ? 0 : 0x80) | ((this.hdmaLength - 1) & 0x7F);
    }

    startHDMA(val) {
        this.hdmaLength = (val & 0x7F) + 1;
        if (!(val & 0x80) && this.hdmaActive) { // stop the HBlank transfer
            this.hdmaActive = false;
            this.hdmaRun = false;
            this.updateHdma5();
            return;
        }
        this.hdmaActive = (val & 0x80) !== 0;
        if (!this.hdmaActive || this.ppuInMode0()) this.hdmaRequest();
        else this.hdmaRun = false;
        this.updateHdma5();
    }

    /** STAT mode 0 (HBlank) or LCD off, as far as starting an HBlank transfer is concerned. */
    ppuInMode0() {
        const p = this.ppu;
        if (!p || typeof p.mode !== 'number') return false;
        return !(p.lcdc & 0x80) || p.mode === 0;
    }

    /** The PPU calls this when an HBlank (mode 0) begins on lines 0-143. */
    stepHDMA() {
        if (!this.hdmaActive) return;
        const cpu = this.ioHandler && this.ioHandler.cpu;
        if (cpu && cpu.halted) return; // no transfer for an HBlank that starts during HALT
        this.hdmaRequest();
    }

    /** LCDC write hook: turning the LCD off outside mode 0 copies one pending HBlank block. */
    hdmaLcdOff() {
        if (this.hdmaActive && !this.hdmaRun && this.ppu && (this.ppu.lcdc & 0x80) && this.ppu.mode !== 0) this.hdmaRequest();
    }

    // Schedule the transfer: it runs at the end of the current CPU instruction, when the
    // CPU (between instructions: pend < 0) steps OAM DMA - or right now without a CPU.
    // This is SameBoy's model too (sm83_cpu.c: GB_hdma_run() right after the opcode fetch of
    // the next instruction). Stealing from the M-cycle in which HBlank starts instead (mid-
    // instruction) fails Mealybug hdma_timing-C, so the CPU yields only at instruction edges.
    hdmaRequest() {
        this.hdmaRun = true;
        const cpu = this.ioHandler && this.ioHandler.cpu;
        if (!cpu || typeof cpu.pend !== 'number' || !cpu.bus) { this.runHdma(); return; }
        if (cpu.pend < 0) { this.runHdma(); return; }
        this.dmaState = 1; // makes the CPU call stepDma() on its next advance
    }

    /** Perform the due transfer and stall the CPU for its duration. */
    runHdma() {
        if (!this.hdmaRun) return;
        this.hdmaRun = false;
        const base = this.vramBank * 8192;
        let blocks = 0;
        do {
            for (let i = 0; i < 16; i++) {
                const s = this.hdmaSource;
                // only ROM, cartridge RAM and WRAM are readable by the DMA
                const v = (s < 0x8000 || (s >= 0xA000 && s < 0xE000)) ? this.readByte(s) : 0xFF;
                this.vram[base + (this.hdmaDest & 0x1FFF)] = v;
                this.hdmaSource = (s + 1) & 0xFFFF;
                this.hdmaDest = (this.hdmaDest + 1) & 0xFFFF;
            }
            blocks++;
            if (--this.hdmaLength === 0 || this.hdmaDest === 0) {
                this.hdmaActive = false;
                break;
            }
        } while (!this.hdmaActive);
        this.updateHdma5();
        const cpu = this.ioHandler && this.ioHandler.cpu;
        if (cpu && typeof cpu.pend === 'number' && cpu.bus) {
            // Cycle stealing: the CPU is stalled for one CPU M-cycle of setup plus
            // HDMA_BLOCK_SYS_T system T-cycles per 16-byte block (the VRAM DMA runs on the
            // system clock: 2 bytes per single-speed M-cycle in either speed, so a block
            // costs twice as many CPU T-cycles in double speed). Pan Docs "LCD VRAM DMA".
            const ds = this.ioHandler.doubleSpeed ? 1 : 0;
            cpu.pend += HDMA_SETUP_CPU_T + ((HDMA_BLOCK_SYS_T * blocks) << ds);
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
            mapper: this.mapper !== null ? this.mapper.save() : null,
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
            rtcSub: this.rtcSub,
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
            hdmaRun: this.hdmaRun,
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
        // mapper object registers (absent in older states: power-on values)
        if (this.mapper !== null) this.mapper.load(data.mapper || undefined);

        // RTC
        this.rtcLatchState = d(data.rtcLatchState, 0xFF);
        if (data.rtc) this.rtc.set(data.rtc.slice(0, 5));
        if (data.rtcLatched) this.rtcLatched.set(data.rtcLatched.slice(0, 5));
        this.rtcLast = d(data.rtcLast, this.now());
        // older states kept the prescaler implicitly in now - rtcLast: 0 resumes them exactly
        this.rtcSub = Math.min(999.999, Math.max(0, +d(data.rtcSub, 0) || 0));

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
        this.hdmaRun = !!data.hdmaRun;
        this.hdmaSource = d(data.hdmaSource, 0) & 0xFFFF;
        this.hdmaDest = d(data.hdmaDest, 0x8000) & 0xFFFF;
        this.hdmaLength = d(data.hdmaLength, 0);
        if (data.hdmaRun === undefined && !this.hdmaActive) {
            // older states latched HDMA1-4 only when a transfer started: rebuild the counters
            this.hdmaSource = ((this.hdma1 << 8) | (this.hdma2 & 0xF0)) & 0xFFFF;
            if (this.hdmaSource >= 0xE000) this.hdmaSource |= 0xF000;
            this.hdmaDest = 0x8000 | ((this.hdma3 & 0x1F) << 8) | (this.hdma4 & 0xF0);
        }

        // OAM DMA in flight (absent in older states: none)
        this.dmaStart = d(data.dmaStart, 0) & 3;
        this.dmaPendingSrc = d(data.dmaPendingSrc, 0) & 0xFF00;
        this.dmaActive = !!data.dmaActive;
        this.dmaSrc = d(data.dmaSrc, 0) & 0xFF00;
        this.dmaIndex = Math.min(160, Math.max(0, d(data.dmaIndex, 0) | 0));
        this.dmaState = (this.dmaStart > 0 || this.dmaActive || this.hdmaRun) ? 1 : 0;

        this.updateBanks();
    }
}

// ============================================================================
// Additional cartridge mappers: MBC7 (accelerometer + 93LC56 EEPROM), HuC1 (IR), HuC-3
// (RTC MCU, IR), Pocket Camera (M64282FP sensor) and MMM01 (multicart).
//
// A mapper object is owned by the MMU (mmu.mapper) and implements:
//   ramSize(headerSize)  bytes of mmu.eram to allocate (persisted as battery RAM)
//   reset()              power-on state (mmu.eram is already allocated)
//   bank0() / romBank()  ROM banks mapped at 0000-3FFF / 4000-7FFF (the MMU wraps them)
//   writeRom(addr, val)  register writes to 0000-7FFF
//   readRam(addr) / writeRam(addr, val)   accesses to A000-BFFF
//   save() / load(obj)   savestate (plain JSON); load(undefined) = power-on defaults
//   exportExtra() / importExtra(u8)   optional battery data stored after eram (HuC-3 clock)
// Battery data and dirtiness go through the MMU (mmu.eram, mmu.ramDirty).
// ============================================================================

const clamp = (lo, v, hi) => (v < lo ? lo : v > hi ? hi : v);
const num = (v, def) => (typeof v === 'number' && Number.isFinite(v) ? v : def);

/** Banked access helper: offset of `addr` (A000-BFFF) in eram for `bank`, or -1. */
function ramIndex(eram, bank, addr) {
    const size = eram.length;
    if (size === 0) return -1;
    if (size < 8192) return addr & (size - 1);
    const banks = size >> 13;
    return (bank % banks) * 8192 + (addr & 0x1FFF);
}

// ----------------------------------------------------------------------------
// MBC7: ROM banking like MBC5 (8 bit), two RAM enables, registers at A000-AFFF
// addressed by address bits 4-7: accelerometer latch (A00x/A01x), X (A02x/A03x),
// Y (A04x/A05x), A06x = 00, A07x = FF, EEPROM pins (A08x: DO bit 0, DI bit 1, CLK bit 6,
// CS bit 7). The 256-byte EEPROM lives in mmu.eram as 128 little-endian 16-bit words.
// ----------------------------------------------------------------------------
export class MBC7 {
    constructor(mmu) {
        this.mmu = mmu;
        this.tiltX = 0; // host input (not saved): -1..1 = -1g..+1g
        this.tiltY = 0;
        this.load(undefined);
    }

    ramSize() { return 256; }
    reset() { this.mmu.eram.fill(0xFF); this.load(undefined); } // blank EEPROM reads FFFF

    bank0() { return 0; }
    romBank() { return this.bank; }

    /** x: -1 (left) .. +1 (right), y: -1 (up) .. +1 (down), in units of 1 g. */
    setTilt(x, y) {
        this.tiltX = clamp(-1, num(x, 0), 1);
        this.tiltY = clamp(-1, num(y, 0), 1);
    }

    writeRom(addr, val) {
        if (addr < 0x2000) this.ramEn1 = val === 0x0A;
        else if (addr < 0x4000) { this.bank = val; this.mmu.updateBanks(); }
        else if (addr < 0x6000) this.ramEn2 = val === 0x40;
    }

    readRam(addr) {
        if (!this.ramEn1 || !this.ramEn2 || addr >= 0xB000) return 0xFF;
        switch ((addr >> 4) & 0xF) {
            case 2: return this.xLatch & 0xFF;
            case 3: return this.xLatch >> 8;
            case 4: return this.yLatch & 0xFF;
            case 5: return this.yLatch >> 8;
            case 6: return 0x00;
            case 8: return this.eDo | (this.eDi << 1) | (this.eClk << 6) | (this.eCs << 7);
            default: return 0xFF;
        }
    }

    writeRam(addr, val) {
        if (!this.ramEn1 || !this.ramEn2 || addr >= 0xB000) return;
        switch ((addr >> 4) & 0xF) {
            case 0: // erase the latch
                if (val === 0x55) { this.latchReady = true; this.xLatch = this.yLatch = 0x8000; }
                break;
            case 1: // latch the accelerometer (only after an erase)
                if (val === 0xAA && this.latchReady) {
                    this.latchReady = false;
                    // Pan Docs: lower X towards the right, lower Y towards the bottom; 1 g ~ 0x70
                    this.xLatch = (0x81D0 - Math.round(0x70 * this.tiltX)) & 0xFFFF;
                    this.yLatch = (0x81D0 - Math.round(0x70 * this.tiltY)) & 0xFFFF;
                }
                break;
            case 8: this.eepromPins(val); break;
        }
    }

    word(i) { const e = this.mmu.eram; return e[2 * i] | (e[2 * i + 1] << 8); }
    setWord(i, v) { const e = this.mmu.eram; e[2 * i] = v & 0xFF; e[2 * i + 1] = (v >> 8) & 0xFF; this.mmu.ramDirty = true; }

    // 93LC56 in x16 organisation. Commands (after a start bit 1, MSB first, 10 bits):
    // READ 10xAAAAAAA, WRITE 01xAAAAAAA + 16 bits, ERASE 11xAAAAAAA, EWEN 0011xxxxxx,
    // EWDS 0000xxxxxx, ERAL 0010xxxxxx, WRAL 0001xxxxxx + 16 bits. DI is sampled and DO
    // updated on each rising CLK edge while CS is high. After a programming command DO
    // reads 0 (busy) for two clocks, then 1 (ready).
    eepromPins(val) {
        const cs = (val >> 7) & 1, clk = (val >> 6) & 1;
        this.eDi = (val >> 1) & 1;
        if (!cs && this.eCs) { this.eCmd = 0; this.eArgBits = 0; } // deselect aborts a command
        this.eCs = cs;
        if (cs && clk && !this.eClk) this.eepromClock();
        this.eClk = clk;
    }

    eepromClock() {
        this.eDo = (this.eRead >> 15) & 1;
        this.eRead = ((this.eRead << 1) | 1) & 0xFFFF;
        if (this.eArgBits === 0) {
            this.eCmd = ((this.eCmd << 1) | this.eDi) & 0x7FF;
            if (!(this.eCmd & 0x400)) return; // start bit not yet at the top: still shifting in
            const a = this.eCmd & 0x7F;
            switch ((this.eCmd >> 6) & 0xF) {
                case 0x8: case 0x9: case 0xA: case 0xB: // READ
                    this.eRead = this.word(a);
                    this.eCmd = 0;
                    break;
                case 0x3: this.eWrite = true; this.eCmd = 0; break;  // EWEN
                case 0x0: this.eWrite = false; this.eCmd = 0; break; // EWDS
                case 0x4: case 0x5: case 0x6: case 0x7: // WRITE: 16 data bits follow
                    this.eArg = 0;
                    this.eArgBits = 16;
                    break;
                case 0xC: case 0xD: case 0xE: case 0xF: // ERASE
                    if (this.eWrite) { this.setWord(a, 0xFFFF); this.eRead = 0x3FFF; }
                    this.eCmd = 0;
                    break;
                case 0x2: // ERAL
                    if (this.eWrite) { for (let i = 0; i < 128; i++) this.setWord(i, 0xFFFF); this.eRead = 0x3FFF; }
                    this.eCmd = 0;
                    break;
                case 0x1: // WRAL: 16 data bits follow
                    this.eArg = 0;
                    this.eArgBits = 16;
                    break;
            }
            return;
        }
        // shifting in the data of WRITE / WRAL
        this.eDo = 1;
        this.eArg = ((this.eArg << 1) | this.eDi) & 0xFFFF;
        if (--this.eArgBits > 0) return;
        if (this.eWrite) {
            if (this.eCmd & 0x100) this.setWord(this.eCmd & 0x7F, this.eArg); // WRITE
            else for (let i = 0; i < 128; i++) this.setWord(i, this.eArg);      // WRAL
            this.eRead = 0x3FFF;
        }
        this.eCmd = 0;
    }

    save() {
        return {
            ramEn1: this.ramEn1, ramEn2: this.ramEn2, bank: this.bank,
            latchReady: this.latchReady, xLatch: this.xLatch, yLatch: this.yLatch,
            eCs: this.eCs, eClk: this.eClk, eDi: this.eDi, eDo: this.eDo,
            eCmd: this.eCmd, eArg: this.eArg, eArgBits: this.eArgBits, eRead: this.eRead, eWrite: this.eWrite,
        };
    }

    load(d) {
        d = d || {};
        this.ramEn1 = !!d.ramEn1;
        this.ramEn2 = !!d.ramEn2;
        this.bank = num(d.bank, 1) & 0xFF;
        this.latchReady = d.latchReady === undefined ? true : !!d.latchReady;
        this.xLatch = num(d.xLatch, 0x8000) & 0xFFFF;
        this.yLatch = num(d.yLatch, 0x8000) & 0xFFFF;
        this.eCs = num(d.eCs, 0) & 1;
        this.eClk = num(d.eClk, 0) & 1;
        this.eDi = num(d.eDi, 0) & 1;
        this.eDo = num(d.eDo, 1) & 1;
        this.eCmd = num(d.eCmd, 0) & 0x7FF;
        this.eArg = num(d.eArg, 0) & 0xFFFF;
        this.eArgBits = clamp(0, num(d.eArgBits, 0) | 0, 16);
        this.eRead = num(d.eRead, 0xFFFF) & 0xFFFF;
        this.eWrite = !!d.eWrite;
    }
}

// ----------------------------------------------------------------------------
// HuC1: 0000-1FFF selects IR mode ($0E) or RAM mode (anything else; RAM is always
// accessible, there is no enable). 2000: ROM bank (6 bits, bank 0 allowed),
// 4000: RAM bank. In IR mode A000-BFFF reads C0 (no light seen); writes drive the LED.
// ----------------------------------------------------------------------------
export class HuC1 {
    constructor(mmu) { this.mmu = mmu; this.load(undefined); }
    ramSize(header) { return header; }
    reset() { this.load(undefined); }
    bank0() { return 0; }
    romBank() { return this.bank; }

    writeRom(addr, val) {
        if (addr < 0x2000) this.irMode = (val & 0x0F) === 0x0E;
        else if (addr < 0x4000) { this.bank = val & 0x3F; this.mmu.updateBanks(); }
        else if (addr < 0x6000) this.ramBank = val & 0x07;
    }

    readRam(addr) {
        if (this.irMode) return 0xC0;
        const i = ramIndex(this.mmu.eram, this.ramBank, addr);
        return i < 0 ? 0xFF : this.mmu.eram[i];
    }

    writeRam(addr, val) {
        if (this.irMode) { this.irLed = val & 1; return; }
        const i = ramIndex(this.mmu.eram, this.ramBank, addr);
        if (i >= 0) { this.mmu.eram[i] = val; this.mmu.ramDirty = true; }
    }

    save() { return { irMode: this.irMode, irLed: this.irLed, bank: this.bank, ramBank: this.ramBank }; }
    load(d) {
        d = d || {};
        this.irMode = !!d.irMode;
        this.irLed = num(d.irLed, 0) & 1;
        this.bank = num(d.bank, 1) & 0x3F;
        this.ramBank = num(d.ramBank, 0) & 0x07;
    }
}

// ----------------------------------------------------------------------------
// HuC-3: 0000-1FFF selects what A000-BFFF accesses: $0 RAM (read only), $A RAM,
// $B RTC command/argument (write), $C command/result (read), $D semaphore, $E IR.
// The RTC MCU exposes 256 nybbles; commands: 1 read+inc, 3 write+inc, 4/5 set address
// low/high nybble, 6 extended (0: copy time to 00-06, 1: set time from 00-06 and move the
// event time along, 2: status = 1, E: tone). Commands run when the semaphore is written
// with bit 0 clear; the MCU is always ready again by the next read.
// Time: locations 10-12 minute of day (0-1439), 13-15 day counter (12 bit), follow
// mmu.now() (wall time in the browser) and persist with the battery RAM.
// ----------------------------------------------------------------------------
const HUC3_EXTRA = 140; // 128 bytes of nybbles + minutes (2) + days (2) + timestamp (8)

export class HuC3 {
    constructor(mmu) { this.mmu = mmu; this.mem = new Uint8Array(256); this.load(undefined); }
    ramSize(header) { return header; }
    reset() { this.load(undefined); }
    bank0() { return 0; }
    romBank() { return this.bank; }

    writeRom(addr, val) {
        if (addr < 0x2000) this.mode = val & 0x0F;
        else if (addr < 0x4000) { this.bank = val & 0x7F; this.mmu.updateBanks(); }
        else if (addr < 0x6000) this.ramBank = val & 0x0F;
    }

    readRam(addr) {
        switch (this.mode) {
            case 0x0: case 0xA: {
                const i = ramIndex(this.mmu.eram, this.ramBank, addr);
                return i < 0 ? 0xFF : this.mmu.eram[i];
            }
            case 0xC: return 0x80 | (this.cmd << 4) | this.result; // D7 is not connected (reads high)
            case 0xD: return 0xFF;                                  // bit 0: ready
            case 0xE: return 0xC0;                                  // IR: no light
            default: return 0xFF;
        }
    }

    writeRam(addr, val) {
        switch (this.mode) {
            case 0xA: {
                const i = ramIndex(this.mmu.eram, this.ramBank, addr);
                if (i >= 0) { this.mmu.eram[i] = val; this.mmu.ramDirty = true; }
                break;
            }
            case 0xB: this.cmd = (val >> 4) & 7; this.arg = val & 0x0F; break;
            case 0xD: if (!(val & 1)) this.execute(); break;
            case 0xE: this.irLed = val & 1; break;
        }
    }

    sync() {
        const now = this.mmu.now();
        const dt = now - this.last;
        this.last = now;
        if (!(dt > 0)) return;
        const sub = this.sub + dt;
        const mins = Math.floor(sub / 60000);
        this.sub = sub - mins * 60000;
        if (mins > 0) {
            const total = this.minutes + mins;
            this.days = (this.days + Math.floor(total / 1440)) & 0xFFF;
            this.minutes = total % 1440;
        }
    }

    readNybble(a) {
        if (a >= 0x10 && a <= 0x15) {
            this.sync();
            return a < 0x13 ? (this.minutes >> ((a - 0x10) * 4)) & 0xF : (this.days >> ((a - 0x13) * 4)) & 0xF;
        }
        return this.mem[a];
    }

    writeNybble(a, v) {
        v &= 0xF;
        if (a >= 0x10 && a <= 0x15) {
            this.sync();
            if (a < 0x13) {
                const sh = (a - 0x10) * 4;
                this.minutes = ((this.minutes & ~(0xF << sh)) | (v << sh)) & 0xFFF;
            } else {
                const sh = (a - 0x13) * 4;
                this.days = ((this.days & ~(0xF << sh)) | (v << sh)) & 0xFFF;
            }
        } else {
            this.mem[a] = v;
        }
        if (a >= 0x07) this.mmu.ramDirty = true;
    }

    nybbles(base, n) { let v = 0; for (let i = n - 1; i >= 0; i--) v = (v << 4) | this.mem[(base + i) & 0xFF]; return v; }
    setNybbles(base, n, v) { for (let i = 0; i < n; i++) this.mem[(base + i) & 0xFF] = (v >> (4 * i)) & 0xF; }

    execute() {
        switch (this.cmd) {
            case 1: this.result = this.readNybble(this.addr); this.addr = (this.addr + 1) & 0xFF; break;
            case 3: this.writeNybble(this.addr, this.arg); this.addr = (this.addr + 1) & 0xFF; break;
            case 4: this.addr = (this.addr & 0xF0) | this.arg; break;
            case 5: this.addr = (this.addr & 0x0F) | (this.arg << 4); break;
            case 6:
                switch (this.arg) {
                    case 0x0: // current time -> 00-06
                        this.sync();
                        this.setNybbles(0x00, 3, this.minutes);
                        this.setNybbles(0x03, 3, this.days);
                        this.mem[0x06] = 0;
                        break;
                    case 0x1: { // 00-06 -> current time; the event keeps its remaining duration
                        this.sync();
                        const old = this.days * 1440 + this.minutes;
                        this.minutes = this.nybbles(0x00, 3) % 1440;
                        this.days = this.nybbles(0x03, 3) & 0xFFF;
                        this.sub = 0;
                        const delta = this.days * 1440 + this.minutes - old;
                        let ev = this.nybbles(0x5B, 3) * 1440 + this.nybbles(0x58, 3) + delta;
                        ev = ((ev % (4096 * 1440)) + 4096 * 1440) % (4096 * 1440);
                        this.setNybbles(0x58, 3, ev % 1440);
                        this.setNybbles(0x5B, 3, Math.floor(ev / 1440));
                        this.mmu.ramDirty = true;
                        break;
                    }
                    case 0x2: this.result = 1; break; // status: ready
                    default: break;                   // tone generator etc.: not emulated
                }
                break;
            default: break;
        }
    }

    exportExtra() {
        this.sync();
        const out = new Uint8Array(HUC3_EXTRA);
        for (let i = 0; i < 128; i++) out[i] = (this.mem[2 * i] & 0xF) | ((this.mem[2 * i + 1] & 0xF) << 4);
        const dv = new DataView(out.buffer);
        dv.setUint16(128, this.minutes, true);
        dv.setUint16(130, this.days, true);
        dv.setFloat64(132, this.last - this.sub, true); // when the current minute began
        return out;
    }

    importExtra(u8) {
        if (!u8 || u8.length < HUC3_EXTRA) return;
        for (let i = 0; i < 128; i++) { this.mem[2 * i] = u8[i] & 0xF; this.mem[2 * i + 1] = u8[i] >> 4; }
        const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
        this.minutes = dv.getUint16(128, true) % 1440;
        this.days = dv.getUint16(130, true) & 0xFFF;
        const ts = dv.getFloat64(132, true);
        const now = this.mmu.now();
        this.last = Number.isFinite(ts) && ts > 0 && ts <= now ? ts : now;
        this.sub = 0;
        this.sync();
    }

    save() {
        this.sync();
        return {
            mode: this.mode, bank: this.bank, ramBank: this.ramBank, cmd: this.cmd, arg: this.arg,
            result: this.result, addr: this.addr, irLed: this.irLed, mem: Array.from(this.mem),
            minutes: this.minutes, days: this.days, last: this.last, sub: this.sub,
        };
    }

    load(d) {
        d = d || {};
        this.mode = num(d.mode, 0) & 0x0F;
        this.bank = num(d.bank, 1) & 0x7F;
        this.ramBank = num(d.ramBank, 0) & 0x0F;
        this.cmd = num(d.cmd, 0) & 7;
        this.arg = num(d.arg, 0) & 0x0F;
        this.result = num(d.result, 0) & 0x0F;
        this.addr = num(d.addr, 0) & 0xFF;
        this.irLed = num(d.irLed, 0) & 1;
        this.mem.fill(0);
        if (Array.isArray(d.mem)) for (let i = 0; i < 256 && i < d.mem.length; i++) this.mem[i] = d.mem[i] & 0xF;
        this.minutes = clamp(0, num(d.minutes, 0) | 0, 1439);
        this.days = num(d.days, 0) & 0xFFF;
        this.last = num(d.last, this.mmu.now());
        this.sub = clamp(0, num(d.sub, 0), 59999);
    }
}

// ----------------------------------------------------------------------------
// Pocket Camera: MBC3-like banking (ROM 6 bit incl. bank 0, RAM 16 x 8 KiB; RAM bank
// values with bit 4 set map the camera registers instead, mirrored every $80 bytes).
// RAM is always readable (00 while a capture runs) and writable when enabled ($0A).
// Registers: A000 trigger/status (bits 0-2; bit 0 = busy), A001-A005 sensor settings,
// A006-A035 4x4 dither/contrast matrix (3 thresholds per cell); the others read 00.
// A capture takes 32446 + (N ? 0 : 512) + 16 * exposure M-cycles (half the time in
// double speed); then the 128x112 2-bit image is written as 14x16 tiles to RAM bank 0
// at A100-AEFF. Image source: mmu.cameraSource (see captureSource()).
// ----------------------------------------------------------------------------
export const CAMERA_W = 128;
export const CAMERA_H = 112;

/** Deterministic stand-in for the sensor when no image source is set. */
export function cameraTestPattern() {
    const img = new Uint8Array(CAMERA_W * CAMERA_H);
    for (let y = 0; y < CAMERA_H; y++) {
        for (let x = 0; x < CAMERA_W; x++) {
            let v = Math.floor((x + y) * 255 / (CAMERA_W + CAMERA_H - 2)); // diagonal ramp
            if (((x >> 4) + (y >> 4)) % 4 === 0) v = 255 - v;                // checker accents
            img[y * CAMERA_W + x] = v;
        }
    }
    return img;
}

const EDGE_RATIO = [0.5, 0.75, 1, 1.25, 2, 3, 4, 5];

/**
 * Process a greyscale image (128x112, 0 = black .. 255 = white) the way the M64282FP
 * and the cartridge controller do (after the Pan Docs reference implementation) and
 * return the 0xE00 bytes of tile data the camera writes at A100.
 */
export function cameraProcess(src, regs) {
    const W = CAMERA_W, H = CAMERA_H + 8; // the sensor has 4 extra lines above and below
    let buf = new Int32Array(W * H);
    const exposure = (regs[2] << 8) | regs[3];
    const pm = (regs[0] >> 1) & 3;
    const P = pm === 0 ? 0 : 1;
    const M = pm === 0 ? 1 : pm === 1 ? 0 : 2;
    const N = (regs[1] >> 7) & 1, VH = (regs[1] >> 5) & 3;
    const alpha = EDGE_RATIO[(regs[4] >> 4) & 7];
    const E3 = (regs[4] >> 7) & 1, I = (regs[4] >> 3) & 1;

    for (let j = 0; j < H; j++) {
        const sy = clamp(0, j - 4, CAMERA_H - 1);
        for (let i = 0; i < W; i++) {
            let v = src[sy * W + i] | 0;
            v = Math.trunc((v * exposure) / 0x300);
            v = 128 + Math.trunc((v - 128) / 8);
            v = clamp(0, v, 255);
            if (I) v = 255 - v;
            buf[j * W + i] = v - 128;
        }
    }
    const at = (b, i, j) => b[clamp(0, j, H - 1) * W + clamp(0, i, W - 1)];
    const combine = (t) => {
        const out = new Int32Array(W * H);
        for (let j = 0; j < H; j++) {
            for (let i = 0; i < W; i++) {
                const px = at(t, i, j), ms = at(t, i, j + 1);
                let v = 0;
                if (P & 1) v += px;
                if (P & 2) v += ms;
                if (M & 1) v -= px;
                if (M & 2) v -= ms;
                out[j * W + i] = clamp(-128, v, 127);
            }
        }
        return out;
    };
    switch ((N << 3) | (VH << 1) | E3) {
        case 0x0: buf = combine(buf); break; // 1-D filtering
        case 0x2: { // 1-D filtering + horizontal enhancement
            const t = new Int32Array(W * H);
            for (let j = 0; j < H; j++) {
                for (let i = 0; i < W; i++) {
                    const px = at(buf, i, j);
                    t[j * W + i] = clamp(0, Math.trunc(px + (2 * px - at(buf, i - 1, j) - at(buf, i + 1, j)) * alpha), 255);
                }
            }
            buf = combine(t);
            break;
        }
        case 0xE: { // 2-D enhancement
            const t = new Int32Array(W * H);
            for (let j = 0; j < H; j++) {
                for (let i = 0; i < W; i++) {
                    const px = at(buf, i, j);
                    const e = 4 * px - at(buf, i - 1, j) - at(buf, i + 1, j) - at(buf, i, j - 1) - at(buf, i, j + 1);
                    t[j * W + i] = clamp(-128, Math.trunc(px + e * alpha), 127);
                }
            }
            buf = t;
            break;
        }
        case 0x1: buf.fill(0); break;
        default: break; // other modes: no filtering
    }

    const out = new Uint8Array(0xE00);
    for (let y = 0; y < CAMERA_H; y++) {
        for (let x = 0; x < W; x++) {
            const v = buf[(y + 4) * W + x] + 128;
            const base = 6 + ((y & 3) * 4 + (x & 3)) * 3;
            const c = v < regs[base] ? 0 : v < regs[base + 1] ? 1 : v < regs[base + 2] ? 2 : 3;
            const color = 3 - c; // brighter = lower colour number
            const o = ((y >> 3) * 16 + (x >> 3)) * 16 + (y & 7) * 2;
            const bit = 0x80 >> (x & 7);
            if (color & 1) out[o] |= bit;
            if (color & 2) out[o + 1] |= bit;
        }
    }
    return out;
}

export class PocketCamera {
    constructor(mmu) { this.mmu = mmu; this.regs = new Uint8Array(0x36); this.capRegs = new Uint8Array(0x36); this.load(undefined); }
    ramSize(header) { return header || 131072; }
    reset() { this.load(undefined); }
    bank0() { return 0; }
    romBank() { return this.bank; }

    writeRom(addr, val) {
        if (addr < 0x2000) this.ramEnabled = (val & 0x0F) === 0x0A;
        else if (addr < 0x4000) { this.bank = val & 0x3F; this.mmu.updateBanks(); }
        else if (addr < 0x6000) {
            this.regsMapped = (val & 0x10) !== 0;
            if (!this.regsMapped) this.ramBank = val & 0x0F;
        }
    }

    busy() { this.poll(); return (this.regs[0] & 1) !== 0; }

    readRam(addr) {
        if (this.regsMapped) {
            if ((addr & 0x7F) !== 0) return 0x00; // write-only registers
            this.poll();
            return this.regs[0];
        }
        if (this.busy()) return 0x00;
        const i = ramIndex(this.mmu.eram, this.ramBank, addr);
        return i < 0 ? 0xFF : this.mmu.eram[i];
    }

    writeRam(addr, val) {
        if (this.regsMapped) {
            const r = addr & 0x7F;
            if (r === 0) this.writeTrigger(val & 7);
            else if (r < 0x36) this.regs[r] = val;
            return;
        }
        if (!this.ramEnabled || this.busy()) return;
        const i = ramIndex(this.mmu.eram, this.ramBank, addr);
        if (i >= 0) { this.mmu.eram[i] = val; this.mmu.ramDirty = true; }
    }

    writeTrigger(v) {
        const wasBusy = this.busy();
        if ((v & 1) && !wasBusy) {
            this.capRegs.set(this.regs);
            this.capRegs[0] = v;
            const exposure = (this.regs[2] << 8) | this.regs[3];
            const mcycles = 32446 + ((this.regs[1] & 0x80) ? 0 : 512) + 16 * exposure;
            const ds = this.mmu.ioHandler && this.mmu.ioHandler.doubleSpeed;
            this.busyUntil = this.mmu.now() + mcycles * 1000 / 1048576 / (ds ? 2 : 1);
        }
        // writing 0 to bit 0 stops a running capture (the image is not written)
        this.regs[0] = v;
    }

    /** Finish a capture whose time is up: write the picture to RAM bank 0. */
    poll() {
        if (!(this.regs[0] & 1) || this.mmu.now() < this.busyUntil) return;
        const img = cameraProcess(this.captureSource(), this.capRegs);
        const e = this.mmu.eram;
        if (e.length >= 0x100 + img.length) { e.set(img, 0x100); this.mmu.ramDirty = true; }
        this.regs[0] &= ~1;
    }

    /**
     * mmu.cameraSource: a function returning a 128x112 greyscale Uint8Array (row-major,
     * 0 = black .. 255 = white), or such an array itself. Missing/invalid: test pattern.
     */
    captureSource() {
        let s = this.mmu.cameraSource;
        try { if (typeof s === 'function') s = s(); } catch (e) { s = null; }
        if (s && s.length >= CAMERA_W * CAMERA_H) return s;
        return cameraTestPattern();
    }

    save() {
        const left = (this.regs[0] & 1) ? Math.max(0, this.busyUntil - this.mmu.now()) : 0;
        return {
            ramEnabled: this.ramEnabled, bank: this.bank, ramBank: this.ramBank, regsMapped: this.regsMapped,
            regs: Array.from(this.regs), capRegs: Array.from(this.capRegs), busyLeft: left,
        };
    }

    load(d) {
        d = d || {};
        this.ramEnabled = !!d.ramEnabled;
        this.bank = num(d.bank, 1) & 0x3F;
        this.ramBank = num(d.ramBank, 0) & 0x0F;
        this.regsMapped = !!d.regsMapped;
        this.regs.fill(0); this.capRegs.fill(0);
        if (Array.isArray(d.regs)) for (let i = 0; i < 0x36 && i < d.regs.length; i++) this.regs[i] = d.regs[i];
        if (Array.isArray(d.capRegs)) for (let i = 0; i < 0x36 && i < d.capRegs.length; i++) this.capRegs[i] = d.capRegs[i];
        this.regs[0] &= 7;
        this.busyUntil = this.mmu.now() + Math.max(0, num(d.busyLeft, 0));
    }
}

// ----------------------------------------------------------------------------
// MMM01 (Pan Docs): starts "unmapped" with the last 32 KiB of the ROM (the menu) at
// 0000-7FFF. Registers extend the MBC1 ones; the extra bits can only be written until
// bit 6 of 0000 ("mapping enable") is set, after which the selected game sees an MBC1.
//  0000: RAM enable (0-3), RAM bank mask (4-5), map (6)
//  2000: ROM bank low (0-4, bits set in the ROM bank mask are write-protected; bit 0 never),
//        ROM bank mid (5-6)
//  4000: RAM bank low (0-1, protected by the RAM bank mask), RAM bank high (2-3),
//        ROM bank high (4-5), MBC1 mode write disable (6)
//  6000: MBC1 mode (0), ROM bank mask (2-5 = mask of bank bits 1-4), multiplex (6)
// ----------------------------------------------------------------------------
export class MMM01 {
    constructor(mmu) { this.mmu = mmu; this.load(undefined); }
    ramSize(header) { return header; }
    reset() { this.load(undefined); }

    lowEff() { // bank 0 of the game (unmasked bits all 0) maps bank 1, like MBC1
        return (this.romLow & ~this.romMask & 0x1F) === 0 ? this.romLow | 1 : this.romLow;
    }

    bank0() {
        if (!this.mapped) return Math.max(0, this.mmu.romBankCount - 2);
        const mid = this.multiplex ? (this.mode ? this.ramLow : this.ramLow & this.ramMask) : this.romMid;
        return (this.romLow & this.romMask) | (mid << 5) | (this.romHigh << 7);
    }

    romBank() {
        if (!this.mapped) return this.mmu.romBankCount - 1;
        const mid = this.multiplex ? this.ramLow : this.romMid;
        return this.lowEff() | (mid << 5) | (this.romHigh << 7);
    }

    ramBankNum() {
        if (this.multiplex) return this.romMid | (this.ramHigh << 2);
        const low = this.mode ? this.ramLow : this.ramLow & this.ramMask;
        return low | (this.ramHigh << 2);
    }

    writeRom(addr, val) {
        if (addr < 0x2000) {
            this.ramEnabled = (val & 0x0F) === 0x0A;
            if (!this.mapped) {
                this.ramMask = (val >> 4) & 3;
                this.mapped = (val & 0x40) !== 0;
            }
        } else if (addr < 0x4000) {
            this.romLow = (this.romLow & this.romMask) | (val & 0x1F & ~this.romMask);
            if (!this.mapped) this.romMid = (val >> 5) & 3;
        } else if (addr < 0x6000) {
            this.ramLow = (this.ramLow & this.ramMask) | (val & 3 & ~this.ramMask);
            if (!this.mapped) {
                this.ramHigh = (val >> 2) & 3;
                this.romHigh = (val >> 4) & 3;
                this.modeLock = (val & 0x40) !== 0;
            }
        } else {
            if (!this.modeLock) this.mode = val & 1;
            if (!this.mapped) {
                this.romMask = ((val >> 2) & 0x0F) << 1;
                this.multiplex = (val & 0x40) !== 0;
            }
        }
        this.mmu.updateBanks();
    }

    readRam(addr) {
        if (!this.ramEnabled) return 0xFF;
        const i = ramIndex(this.mmu.eram, this.ramBankNum(), addr);
        return i < 0 ? 0xFF : this.mmu.eram[i];
    }

    writeRam(addr, val) {
        if (!this.ramEnabled) return;
        const i = ramIndex(this.mmu.eram, this.ramBankNum(), addr);
        if (i >= 0) { this.mmu.eram[i] = val; this.mmu.ramDirty = true; }
    }

    save() {
        return {
            mapped: this.mapped, ramEnabled: this.ramEnabled, romLow: this.romLow, romMid: this.romMid,
            romHigh: this.romHigh, romMask: this.romMask, ramLow: this.ramLow, ramHigh: this.ramHigh,
            ramMask: this.ramMask, mode: this.mode, modeLock: this.modeLock, multiplex: this.multiplex,
        };
    }

    load(d) {
        d = d || {};
        this.mapped = !!d.mapped;
        this.ramEnabled = !!d.ramEnabled;
        this.romLow = num(d.romLow, 0) & 0x1F;
        this.romMid = num(d.romMid, 0) & 3;
        this.romHigh = num(d.romHigh, 0) & 3;
        this.romMask = num(d.romMask, 0) & 0x1E;
        this.ramLow = num(d.ramLow, 0) & 3;
        this.ramHigh = num(d.ramHigh, 0) & 3;
        this.ramMask = num(d.ramMask, 0) & 3;
        this.mode = num(d.mode, 0) & 1;
        this.modeLock = !!d.modeLock;
        this.multiplex = !!d.multiplex;
    }
}

/** MMM01 ROMs carry the real header in the last 32 KiB: its offset, or 0. */
export function mmm01HeaderBase(rom) {
    const n = rom.length;
    if (n <= 0x8000) return 0;
    const base = n - 0x8000;
    const t = rom[base + 0x147];
    if (t < 0x0B || t > 0x0D) return 0;
    for (let i = 0x104; i < 0x134; i++) if (rom[base + i] !== rom[i]) return 0; // same logo
    return base;
}

/** Mapper object for cartridge type byte `type`, or null (handled by the MMU itself). */
export function createMapper(type, mmu) {
    switch (type) {
        case 0x22: return new MBC7(mmu);
        case 0xFF: return new HuC1(mmu);
        case 0xFE: return new HuC3(mmu);
        case 0xFC: return new PocketCamera(mmu);
        case 0x0B: case 0x0C: case 0x0D: return new MMM01(mmu);
        default: return null;
    }
}

/** mmu.mbcType values for the mappers above (for logs and savestates). */
export const MAPPER_MBC_TYPE = { 0x22: 7, 0xFF: 0xC1, 0xFE: 0xC3, 0xFC: 0xCA, 0x0B: 0x0B, 0x0C: 0x0B, 0x0D: 0x0B };
