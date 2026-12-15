// Memory management unit: cartridge mappers (none/MBC1/MBC2/MBC3(+MBC30)/MBC5(+rumble) in the
// MMU; MBC6, MBC7, TAMA5, HuC1, HuC-3, Pocket Camera and MMM01 as mapper objects at the end of
// this file), VRAM/WRAM banking, IO dispatch, OAM DMA, CGB HDMA, boot ROM overlay, infrared
// port (FF56 + cartridge IR), battery saves (own and common .sav layouts), savestates.
//
// Host-facing API (all DOM-free; hooks are non-enumerable so they are not savestate fields):
//   loadBootRom(bytes) / startBoot() / bootRomActive / hasBootRom / bootRomKind   boot ROM
//   irOut(cb) / irIn(lightOn)                                                     infrared
//   onRumble(cb)                                                                  MBC5 rumble
//   exportSave() / importSave(bytes) -> {ok, reason}                              common .sav
//   exportBatteryRam() / importBatteryRam(bytes)                                  own persistence
//   cheatWrite(addr, value, bank)                                                 GameShark
//   setTilt(x, y), cameraSource                                                   MBC7 / camera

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
// An HBlank DMA request is lost while a block is copied (Gambatte Memory::dma acknowledges the
// request after its last byte): up to this many CPU T-cycles after the copy time, counted from the
// stall start, i.e. for the whole stall including its setup M-cycle (HDMA_SETUP_CPU_T). Gambatte
// hdma_transition_halt_late_unhalt_scx1_1, hdma_transition_ei_halt_late_unhalt_scx1_2.
const HDMA_ACK_T = HDMA_SETUP_CPU_T;
// HBlank DMA line level latched by HALT (see MMU.haltHdma)
const HDMA_HALT_LOW = 0;
const HDMA_HALT_HIGH = 1;
const HDMA_HALT_REQ = 2;  // a block was requested but not copied yet
// Requests up to hdmaEarlyT() after HALT are still copied before it; later ones up to 4 T-cycles
// more are withdrawn (HDMA_HALT_REQ). Gambatte: requests up to HALT's opcode fetch / up to
// its prefetch of the next opcode one M-cycle later (the PPU's request is at SameBoy state 33, as Gambatte's).
// In CPU T-cycles: HDMA_HALT_EARLY_DOTS dot(s), i.e. 2 T-cycles in double speed, + 4 for the late end.
const HDMA_HALT_EARLY_DOTS = 0;
// The OAM DMA's tick, CPU T-cycles before the end of the CPU M-cycle in which this core steps it:
// SameBoy GB_write_memory GB_IO_DMA sets dma_cycles_modulo = 2 (see hdmaOamStep).
const OAM_DMA_PHASE = 2;
// Mirrors of ppu.js constants (not exported there) for predicting the PPU's timing (see
// MMU.hdmaPeriodAt, MMU.hdmaReqDueT); keep them equal:
const PPU_HDMA_AFTER_IRQ = 1; // HDMA_AFTER_IRQ: the HBlank DMA request, dots after the mode-0 request
const PPU_LINE_DOTS = 456;    // LINE_DOTS: dots per line
const PPU_MODE2_DOTS = 81;    // MODE2_DOTS: from L to mode 3 in this PPU model
// Leaving HALT: Gambatte's unhalt time (the cc of the next opcode fetch, accessed at the start of
// its M-cycle there, at the end here) is one M-cycle after MMU.unhaltHdma runs (see there).
const WAKE_SAMPLE_T = 4;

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

// 0x20 (MBC6: SRAM + flash) and 0xFD (TAMA5: RAM + clock) have no battery flag in the header
// but always keep their data.
const BATTERY_TYPES = new Set([0x03, 0x06, 0x09, 0x0D, 0x0F, 0x10, 0x13, 0x1B, 0x1E, 0x20, 0x22, 0xFC, 0xFD, 0xFE, 0xFF]);
const RAM_SIZES = [0, 2048, 8192, 32768, 131072, 65536];
const RTC_TRAILER = 13; // 5 RTC registers + 8 byte ms timestamp (own persistence format)
const RTC_STD_44 = 44;   // common .sav trailer: 10 x u32 (live S M H DL DH, latched S M H DL DH) + u32 unix time
const RTC_STD_48 = 48;   // same with a u64 unix time (BGB / SameBoy / mGBA / VBA-M)

/** Define a non-enumerable field: host-side hooks and derived values are not savestate state. */
function hidden(o, key, value) {
    Object.defineProperty(o, key, { value, writable: true, enumerable: false, configurable: true });
}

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
        // Boot ROM (see loadBootRom): bytes or null, 'dmg' | 'cgb' | null. The overlay is on while
        // bootRomActive (saved) is true; a write of a non-zero value to FF50 turns it off.
        hidden(this, 'bootRom', null);
        hidden(this, 'bootRomKind', null);
        this.bootRomActive = false;
        // Infrared (see irOut/irIn): host callback, light seen by the sensor, last emitted LED state.
        hidden(this, 'irCb', null);
        hidden(this, 'irLight', false);
        hidden(this, 'irLedOut', false);
        // MBC5 rumble (see onRumble) and MBC30 (MBC3 with 8 RAM banks / 256 ROM banks): from the header.
        hidden(this, 'rumbleCb', null);
        hidden(this, 'rumbleOn', false);
        hidden(this, 'hasRumble', false);
        hidden(this, 'mbc30', false);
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
        this.extraOam = new Uint8Array(0x48); // CGB-C RAM in the unusable area FEA0-FEFF (extraOamIndex)

        this.opri = 0; // FF6C Object Priority Mode
        this.ie = 0;

        this.ppu = null;
        this.ppuBlocks = false;
        this.ioHandler = null;
        this.apu = null;

        this.cgbMode = false;     // cartridge uses CGB features (header flag 0x80/0xC0)
        this.cgbHardware = false; // running on CGB hardware (superset of cgbMode; DMG carts run in compatibility mode)
        this.sgbModel = '';       // 'sgb' | 'sgb2': the SNES cartridge's Super Game Boy CPU (a DMG-class machine, never in CGB mode)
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
        this.hdmaHalt = 0;      // HDMA line level when the CPU halted (HDMA_HALT_*, see haltHdma)
        this.hdmaHaltT = 0;     // ppuT() when HALT executed
        this.hdmaDropLy = -1;   // line whose coming HBlank DMA request is ignored (see hdmaDropBefore)
        this.hdmaStall = 0;     // CPU T-cycles of the running VRAM DMA still to come (see CPU.stepDmaPpu)
        this.hdmaOam = null;    // the running copy's bytes while an OAM DMA runs too (see hdmaOamStep)
        this.hdmaBusy = false;  // the PPU is being clocked through a VRAM DMA transfer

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

    // The console: '' (a Game Boy / Color, as the cartridge header says) or 'sgb' / 'sgb2' (never in CGB mode).
    setSgbModel(model) {
        this.sgbModel = model === 'sgb' || model === 'sgb2' ? model : '';
        if (!this.rom) return;
        const flag = this.rom[mmm01HeaderBase(this.rom) + 0x143];
        this.cgbMode = !this.sgbModel && (flag === 0x80 || flag === 0xC0);
        this.cgbHardware = this.cgbMode;
    }
    attachAPU(apu) { this.apu = apu; apu.mmu = this; }

    // ------------------------------------------------------------------
    // ROM loading
    // ------------------------------------------------------------------
    loadRom(romData) {
        this.rom = romData;
        // MMM01 multicarts boot the menu in the last 32 KiB, which carries the real header
        const hdr = mmm01HeaderBase(romData);
        this.cgbMode = !this.sgbModel && (this.rom[hdr + 0x143] === 0x80 || this.rom[hdr + 0x143] === 0xC0);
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
        this.hasRumble = type >= 0x1C && type <= 0x1E; // MBC5+RUMBLE: bit 3 of the RAM bank register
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
        // MBC30 (Pocket Monsters Crystal): MBC3 wired for 256 ROM banks and 8 RAM banks
        this.mbc30 = this.mbcType === 3 && (this.romBankCount > 128 || ramSize > 32768);
        if (this.mapper) this.mapper.reset();

        this.rtc.fill(0);
        this.rtcLatched.fill(0);
        this.rtcLast = this.now();
        this.rtcSub = 0;
        this.ramDirty = false;
        this.powerOnState();
        // Without a boot ROM the machine starts at 0100 in the state the boot ROM leaves behind:
        // IF reads E1 (VBlank request pending). With one, everything is power-on (startBoot()).
        this.bootRomActive = this.bootRom !== null;
        this.io[0x0F] = this.bootRomActive ? 0x00 : 0x01;

        if (this.verbose) {
            console.log(`Loading ROM size: ${romData.length} bytes, CGB: ${this.cgbMode}, MBC: ${this.mbcType} (Type 0x${type.toString(16)}), RAM: ${ramSize}, battery: ${this.hasBattery}`);
        }
    }

    /**
     * CGB work RAM has no defined power-on contents: the chips come up with noise (BullyGB's InitRAMTest
     * fails an emulator whose WRAM holds nothing but $00 / $FF; SameBoy reset_ram fills it with random
     * bytes). A fixed-seed xorshift32 keeps runs repeatable. DMG work RAM: see dmgWram.
     */
    randomizeWram() {
        let x = 0x2545F491;
        const w = this.wram;
        for (let i = 0; i < w.length; i++) {
            x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
            w[i] = (x >>> 11) & 0xFF;
        }
    }

    /**
     * DMG work RAM powers up biased by address bit 8: mostly set bits where it is 0, mostly clear
     * bits where it is 1 (SameBoy reset_ram, DMG-B: random | random / random & random). Taken at its
     * limit, $FF / $00: Gambatte oamdma_srcFE00_busyread* and _readFE00 (OAM DMA from $FE00/$FF00 reads
     * $DE00/$DF00 through the echo; Gambatte's DMG WRAM dump, setInitialDmgWram, has $FF / $00 there).
     */
    dmgWram() {
        const w = this.wram;
        for (let i = 0; i < w.length; i++) w[i] = i & 0x100 ? 0x00 : 0xFF;
    }

    /** Power-on values of the mapper registers and all memory except ROM, cartridge RAM and the RTC. */
    powerOnState() {
        this.ramEnabled = false;
        this.ramBank = 0;
        this.bankingMode = 0;
        this.mbc1Low = 1;
        this.mbc1High = 0;
        this.mbc2Bank = 1;
        this.romBank = 1;
        this.rtcReg = -1;
        this.rtcLatchState = 0xFF;
        if (this.mapper) this.mapper.load(undefined);
        this.setRumble(false);

        // Clear memory to prevent artifacts from previous games
        this.vram.fill(0);
        this.oam.fill(0);
        this.extraOam.fill(0);
        this.wram.fill(0);
        this.wramPristine = true; // CPU.reset() fills it with noise on CGB hardware (randomizeWram)
        this.hram.fill(0);
        this.io.fill(0);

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
        this.hdmaHalt = 0;      // HDMA line level when the CPU halted (HDMA_HALT_*, see haltHdma)
        this.hdmaHaltT = 0;     // ppuT() when HALT executed
        this.hdmaDropLy = -1;   // line whose coming HBlank DMA request is ignored (see hdmaDropBefore)
        this.hdmaStall = 0;     // CPU T-cycles of the running VRAM DMA still to come (see CPU.stepDmaPpu)
        this.hdmaOam = null;    // the running copy's bytes while an OAM DMA runs too (see hdmaOamStep)
        this.hdmaBusy = false;  // the PPU is being clocked through a VRAM DMA transfer
        this.resetDma();

        this.updateBanks();
        this.irLedRecompute();
    }

    // ------------------------------------------------------------------
    // Boot ROM
    // ------------------------------------------------------------------
    // The boot ROM is mapped over the cartridge until a non-zero write to FF50: a 256 byte DMG
    // image covers 0000-00FF; a 2304 byte CGB image covers 0000-00FF and 0200-08FF (the
    // cartridge header at 0100-01FF stays visible, the boot ROM reads it). No boot ROM is
    // shipped; the host loads one the user supplies.

    get hasBootRom() { return this.bootRom !== null; }

    /**
     * Install a boot ROM image (Uint8Array / ArrayBuffer / array), or null to remove it.
     * 256 bytes = DMG/MGB/SGB, 2304 bytes = CGB/AGB. Returns { ok, kind?, reason? }.
     * Takes effect at the next loadRom() or startBoot() (it does not touch a running game).
     */
    loadBootRom(bytes) {
        if (bytes === null || bytes === undefined) {
            this.bootRom = null; this.bootRomKind = null; this.bootRomActive = false;
            return { ok: true, kind: null };
        }
        const u8 = bytes instanceof Uint8Array ? bytes : (bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : Uint8Array.from(bytes));
        if (u8.length !== 256 && u8.length !== 2304) {
            return { ok: false, reason: 'Boot ROM must be 256 bytes (DMG) or 2304 bytes (CGB), got ' + u8.length };
        }
        this.bootRom = u8.slice();
        this.bootRomKind = u8.length === 256 ? 'dmg' : 'cgb';
        return { ok: true, kind: this.bootRomKind };
    }

    /**
     * Cold start for the reset path: when a boot ROM is installed, map it over the cartridge and
     * put the MMU in power-on state (mapper registers, WRAM/VRAM/OAM/HRAM, all IO and IF = 0,
     * HDMA/DMA idle; cartridge RAM and the RTC are kept). Returns true when the machine must
     * now start at PC=0 in power-on state (see bootRomActive); false = classic post-boot start.
     */
    startBoot() {
        if (this.bootRom === null) { this.bootRomActive = false; return false; }
        this.powerOnState();
        this.bootRomActive = true;
        return true;
    }

    /** Byte of the boot ROM visible at addr (< 0x4000), or -1 when the cartridge shows through. */
    bootByte(addr) {
        const b = this.bootRom;
        return (addr < 0x100 || (addr >= 0x200 && addr < b.length)) ? b[addr] : -1;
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
        // mappers whose 4000-7FFF windows are not one 16 KiB bank (MBC6) supply the offset of
        // the contiguous case, or one that points outside the ROM so reads take readRom()
        if (this.mapper !== null && this.mapper.romOffset !== undefined) this.romBankOffset = this.mapper.romOffset();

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
            const rb = this.hasRumble ? this.ramBank & 7 : this.ramBank; // bit 3 drives the motor
            this.ramOffset = ramBanks > 0 ? (rb % ramBanks) * 8192 : 0;
        }

        this.vramOffset = this.vramBank * 8192 - 0x8000;
        this.wramOffset = (this.wramBank === 0 ? 1 : this.wramBank) * 4096 - 0xD000;
    }

    // ------------------------------------------------------------------
    // Reads
    // ------------------------------------------------------------------
    readByte(addr) {
        if (addr < 0x4000) {
            if (this.bootRomActive) { const b = this.bootByte(addr); if (b >= 0) return b; }
            const v = this.rom[this.romBank0Offset + addr];
            if (this.cheats !== null && this.cheats.hasRomPatches) return this.cheats.romPatch(addr, v === undefined ? 0xFF : v);
            return v === undefined ? 0xFF : v;
        }
        if (addr < 0x8000) {
            const v = this.rom[this.romBankOffset + addr];
            if (v === undefined) return this.romMiss(addr);
            if (this.cheats !== null && this.cheats.hasRomPatches) return this.cheats.romPatch(addr, v);
            return v;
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
        if (addr < 0xFF00) {
            // OAM and the unusable area FEA0-FEFF answer like OAM: FF while an OAM DMA owns it
            // or the PPU blocks it (Gambatte Memory::nontrivial_read; SameBoy read_high_memory;
            // Gambatte oamdma_src*_busypopFE9F / busypopFEFF on DMG-08 and CGB-04C).
            if (this.dmaActive || (this.ppuBlocks && this.ppu.oamBlocked())) return 0xFF;
            if (addr < 0xFEA0) return this.oam[addr - 0xFE00];
            return this.readUnusable(addr);
        }
        if (addr < 0xFF80) return this.readIO(addr);
        if (addr < 0xFFFF) return this.hram[addr - 0xFF80];
        if (addr === 0xFFFF) return this.ie;
        return 0;
    }

    // Unusable area FEA0-FEFF (when OAM is accessible). DMG: reads 00, writes do nothing. CGB
    // revision C (and older): 24 bytes of RAM, address bits 3-4 ignored (Gambatte ioamhram_[p & 0xE7]
    // on its CGB-04C; SameBoy GB_read_oam / write_oam for CGB 0-C). Later revisions (D/E, modelled
    // as E here): no storage, reads give the high nibble twice (SameBoy CGB_E / AGB).
    extraOamIndex(addr) {
        return this.cgbHardware && this.ppu !== null && this.ppu.cgbRevision === 'C' ? (addr & 0xE7) - 0xA0 : -1;
    }

    readUnusable(addr) {
        if (!this.cgbHardware) return 0;
        const i = this.extraOamIndex(addr);
        return i >= 0 ? this.extraOam[i] : (addr & 0xF0) | ((addr >> 4) & 0x0F);
    }

    /** 4000-7FFF read that fell outside the ROM image: open bus, or a mapper window (MBC6 flash). */
    romMiss(addr) {
        const m = this.mapper;
        const v = m !== null && m.readRom !== undefined ? m.readRom(addr) : 0xFF;
        return this.cheats !== null && this.cheats.hasRomPatches ? this.cheats.romPatch(addr, v) : v;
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
            case 0xFF56: { // RP: bit 1 = 0 while the sensor sees light (needs read enable 3 in bits 6-7)
                if (!this.cgbMode) return 0xFF;
                const v = this.io[0x56];
                // AGB: no IR port, bit 1 never reports light (SameBoy GB_IO_RP read `model <= GB_MODEL_CGB_E`, ir_run;
                // Gambatte memory.cpp FF56 !agbFlag_; Pan Docs "FF56 - RP": "the GBA does not include an infra-red port")
                const seen = (v & 0xC0) === 0xC0 && (this.irLight || (v & 1) !== 0) && !this.agbHardware(); // own LED is seen too
                return (v & 0xC1) | (seen ? 0x3C : 0x3E);
            }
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
        if (addr < 0xFF00) {
            if (this.dmaActive || (this.ppuBlocks && this.ppu.oamWriteBlocked())) return;
            if (addr < 0xFEA0) this.oam[addr - 0xFE00] = val;
            else if (this.extraOamIndex(addr) >= 0) this.extraOam[this.extraOamIndex(addr)] = val;
            return;
        }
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
        if (addr === 0xFF50) { if (val !== 0 && this.bootRomActive) { this.bootRomActive = false; if (this.ioHandler) this.ioHandler.bootLocked(this.io[0x4C]); } this.io[0x50] = val; return; }
        if (addr === 0xFF56) { // RP infrared port (CGB mode only)
            if (this.cgbMode) { this.io[0x56] = val & 0xC1; this.irLedRecompute(); }
            return;
        }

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
                    this.romBank = (val & (this.mbc30 ? 0xFF : 0x7F)) || 1;
                    this.updateBanks();
                } else if (addr < 0x6000) {
                    if (val <= (this.mbc30 ? 0x07 : 0x03) || (val >= 0x08 && val <= 0x0C)) {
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
                    if (this.hasRumble) this.setRumble((val & 8) !== 0);
                }
                break;

            default: // ROM only: ignore; mapper objects handle their own registers
                if (this.mapper !== null) this.mapper.writeRom(addr, val);
                break;
        }
    }

    // ------------------------------------------------------------------
    // Rumble (MBC5+RUMBLE carts, header types 1C-1E): bit 3 of the 4000-5FFF register drives the
    // motor (the RAM bank then only has 3 bits). Host API: onRumble(cb), cb(motorOn: boolean)
    // is called whenever the motor state changes (and with false at power-on/loadRom if it was on).
    // ------------------------------------------------------------------
    onRumble(cb) { this.rumbleCb = typeof cb === 'function' ? cb : null; }

    setRumble(on) {
        if (on === this.rumbleOn) return;
        this.rumbleOn = on;
        if (this.rumbleCb !== null) this.rumbleCb(on);
    }

    // ------------------------------------------------------------------
    // Infrared. Two sources: the CGB port RP (FF56: bit 0 LED, bits 6-7 read enable, bit 1 = 0
    // while light is seen) and the IR LED of HuC1 / HuC-3 carts (mapper.irLed). Host API:
    //   irOut(cb)      cb(ledOn: boolean) is called whenever the emitted light changes
    //                  (LED of the port or of the cartridge, whichever is on).
    //   irIn(lightOn)  set whether the sensor sees light from outside (another emulator's
    //                  LED, a remote); read by FF56 bit 1 and by the HuC1 / HuC-3 IR registers.
    // Two linked emulators: a.irOut(on => b.irIn(on)); b.irOut(on => a.irIn(on)).
    // Not modelled: the sensor's signal fade and its "dark/ambient/bright" read-enable quirk.
    // ------------------------------------------------------------------
    irOut(cb) { this.irCb = typeof cb === 'function' ? cb : null; }

    irIn(lightOn) { this.irLight = !!lightOn; }

    /** CGB hardware that is a Game Boy Advance (the AGB switch cpu.gbaMode). */
    agbHardware() {
        const io = this.ioHandler;
        return this.cgbHardware && !!(io && io.cpu && io.cpu.gbaMode);
    }

    /** Re-evaluate the emitted light after FF56 / mapper / state changes and notify the host. */
    irLedRecompute() {
        // AGB: FF56 drives no LED (Gambatte memory.cpp FF56 write: setIrSignal only if !agbFlag_)
        const on = (this.cgbMode && (this.io[0x56] & 1) !== 0 && !this.agbHardware()) || (this.mapper !== null && this.mapper.irLed === 1);
        if (on === this.irLedOut) return;
        this.irLedOut = on;
        if (this.irCb !== null) this.irCb(on);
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
        const extra = u8.length - size;
        if (this.hasRtc && (extra === RTC_STD_44 || extra === RTC_STD_48)) {
            this.importRtcStd(u8, size, extra);
        } else if (this.hasRtc && u8.length >= size + RTC_TRAILER) {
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

    /**
     * Battery RAM in the layout other emulators share (BGB, SameBoy, mGBA, VBA-M): the RAM, then
     * for MBC3+TIMER carts a 48 byte clock trailer = 10 little-endian u32 (live S, M, H, DL, DH,
     * latched S, M, H, DL, DH) and a u64 unix time of the save. Mapper data (HuC-3 clock, TAMA5
     * RTC in the mGBA layout, MBC6 flash after the SRAM) follows the RAM. null when the game keeps
     * nothing. (exportBatteryRam() is the compact own format used for browser persistence.)
     */
    exportSave() {
        if (!this.hasBattery) return null;
        const size = this.eram.length;
        const extra = this.mapper !== null && this.mapper.exportExtra ? this.mapper.exportExtra(true) : null;
        if (size === 0 && !this.hasRtc && !extra) return null;
        const xl = extra ? extra.length : 0;
        const out = new Uint8Array(size + xl + (this.hasRtc ? RTC_STD_48 : 0));
        out.set(this.eram);
        if (extra) out.set(extra, size);
        if (this.hasRtc) {
            this.rtcSync();
            const dv = new DataView(out.buffer);
            const o = size + xl;
            for (let i = 0; i < 5; i++) {
                dv.setUint32(o + i * 4, this.rtc[i], true);
                dv.setUint32(o + 20 + i * 4, this.rtcLatched[i], true);
            }
            const ts = Math.max(0, Math.floor((this.rtcLast - this.rtcSub) / 1000)); // when the current second began
            dv.setUint32(o + 40, ts % 0x100000000, true);
            dv.setUint32(o + 44, Math.floor(ts / 0x100000000), true);
        }
        return out;
    }

    /**
     * Load a .sav: exactly the RAM, or RAM + clock trailer of 44 / 48 bytes (MBC3+TIMER; our own
     * 13 byte trailer is accepted too), or RAM + the mapper data exportSave() writes.
     * Returns { ok: true, rtc: boolean } or { ok: false, reason }. A rejected file changes nothing.
     * On success the battery RAM is marked dirty; the host should persist it and reset the game.
     */
    importSave(bytes) {
        if (!this.hasBattery) return { ok: false, reason: 'This game has no battery save' };
        if (!bytes || bytes.length === undefined) return { ok: false, reason: 'No data' };
        const u8 = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
        const size = this.eram.length;
        const extra = u8.length - size;
        const mapperLens = this.mapper !== null && this.mapper.extraSizes ? this.mapper.extraSizes : [];
        const rtcLens = this.hasRtc ? [RTC_TRAILER, RTC_STD_44, RTC_STD_48] : [];
        if (!(extra === 0 || mapperLens.includes(extra) || rtcLens.includes(extra))) {
            const want = [size, ...mapperLens.map((n) => size + n), ...rtcLens.map((n) => size + n)];
            return { ok: false, reason: 'Wrong save size: ' + u8.length + ' bytes, expected ' + want.join(' / ') };
        }
        if (u8.length === 0) return { ok: true, rtc: false };
        this.importBatteryRam(u8);
        this.ramDirty = true;
        return { ok: true, rtc: rtcLens.includes(extra) };
    }

    /** Clock of a common-layout save (see exportSave): live and latched registers, unix time. */
    importRtcStd(u8, size, extra) {
        const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
        const mask = [63, 63, 31, 0xFF, 0xC1];
        for (let i = 0; i < 5; i++) {
            this.rtc[i] = dv.getUint32(size + i * 4, true) & mask[i];
            this.rtcLatched[i] = dv.getUint32(size + 20 + i * 4, true) & mask[i];
        }
        let ts = dv.getUint32(size + 40, true);
        if (extra === RTC_STD_48) ts += dv.getUint32(size + 44, true) * 0x100000000;
        const now = this.now();
        this.rtcLast = Number.isFinite(ts) && ts > 0 && ts * 1000 <= now ? ts * 1000 : now;
        this.rtcSub = 0;
        this.rtcSync();
    }

    // ------------------------------------------------------------------
    // GameShark RAM writes
    // ------------------------------------------------------------------
    /**
     * Write for a GameShark code (01 BB LL HH style: value, address, bank byte): the bank byte
     * selects the target without touching the game's own banking state.
     *  - A000-BFFF: external RAM bank `bank` (cartridge RAM is written even while disabled)
     *  - D000-DFFF: CGB WRAM bank `bank & 7` (0 = 1); DMG: always bank 1
     *  - everything else, or `bank` undefined: a normal bus write (current banks)
     * Mapper cartridges without a plain RAM window (MBC7, TAMA5, MBC6) fall back to a bus write.
     */
    cheatWrite(addr, value, bank) {
        addr &= 0xFFFF; value &= 0xFF;
        if (bank === undefined || bank === null) { this.writeByte(addr, value); return; }
        if (addr >= 0xA000 && addr < 0xC000) {
            const m = this.mapper;
            if (m !== null) {
                if (m.cheatRam !== undefined) m.cheatRam(addr, value, bank);
                else this.writeByte(addr, value);
                return;
            }
            const size = this.eram.length;
            if (size === 0) return;
            let idx;
            if (size < 8192) idx = addr & this.ramAddrMask;
            else idx = ((bank & 0xFF) % (size >> 13)) * 8192 + (addr & 0x1FFF);
            if (idx < size) { this.eram[idx] = value & this.ramWriteMask; this.ramDirty = true; }
            return;
        }
        if (addr >= 0xD000 && addr < 0xE000) {
            const b = this.cgbMode ? ((bank & 7) || 1) : 1;
            this.wram[b * 4096 + addr - 0xD000] = value;
            return;
        }
        this.writeByte(addr, value);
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
        if (!this.dmaActive || addr >= 0xFE00) return addr;
        // A new request while a transfer runs (its setup M-cycles): the old transfer goes on, but the
        // bus it occupies is already the new source's (Gambatte FF46 write: oamDmaInitSetup sets the
        // conflict area at once; reads give the byte of the running transfer).
        const src = this.dmaStart !== 0 ? this.dmaPendingSrc : (this.dmaSrc + this.dmaIndex) & 0xFFFF;
        if (src === addr || (src >= 0xE000 && (src & ~0x2000) === addr)) return addr;
        const cgb = this.cgbHardware;
        const busA = dmaBus(addr, cgb), busS = dmaBus(src, cgb);
        let conflict;
        if (cgb && addr >= 0xC000) conflict = busS !== BUS_VRAM;
        else if (cgb && src >= 0xE000) conflict = busA !== BUS_VRAM;
        else conflict = busA === busS;
        if (!conflict) return addr;
        if (cgb && busA === BUS_MAIN && src >= 0xE000) return -1;
        const last = (this.dmaSrc + this.dmaIndex - 1) & 0xFFFF;
        if (cgb && addr >= 0xC000 && (busS !== BUS_RAM || src >= 0xE000)) return (last & 0x1000) | (addr & 0x0FFF) | 0xC000;
        return last >= 0xE000 ? last - 0x2000 : last;
    }

    // CPU write during an OAM DMA. A write that conflicts with the DMA (dmaBusAddr) never
    // reaches its address: the CPU drives its data onto the bus the DMA is copying from, so the
    // byte the DMA writes to OAM in this M-cycle becomes the CPU's (Gambatte memory.cpp
    // nontrivial_write, verified by its oamdma_src*_busypush* hardware tests on DMG-08 / CGB-04C):
    //  - DMG: OAM gets the CPU's byte; with a WRAM source (C0-FF) the two drivers AND.
    //  - CGB, write below C000: OAM gets the CPU's byte, 00 with a VRAM source.
    //  - CGB, write to C000-FDFF while the DMA reads the cartridge, VRAM or E0-FF: the WRAM bus is
    //    free, but the address bits come from the DMA: the byte lands in WRAM at the DMA source's
    //    bit 12 (bank 0 or the switchable bank) | the CPU address's low 12 bits. With a WRAM
    //    source the write is lost.
    //  - CGB, cartridge-bus write while the DMA reads E000+ (dmaBusAddr -1): OAM gets the byte.
    dmaConflictWrite(addr, val) {
        const a = this.dmaBusAddr(addr);
        if (a === addr) { this.writeByte(addr, val); return; }
        if (a < 0) { this.oam[this.dmaIndex - 1] = val; return; } // CGB, cartridge bus while the DMA reads E000+
        const pos = this.dmaIndex - 1;
        const srcHi = this.dmaSrc >> 8;
        if (this.cgbHardware) {
            if (addr < 0xC000) this.oam[pos] = (srcHi >= 0x80 && srcHi < 0xA0) ? 0 : val;
            else if (!(srcHi >= 0xC0 && srcHi < 0xE0)) this.writeByte(a, val);
        } else {
            this.oam[pos] = srcHi >= 0xC0 ? this.oam[pos] & val : val;
        }
    }

    // CPU read during an OAM DMA: dmaBusAddr's address. On CGB a conflicting read of the VRAM bus
    // also clears the byte the DMA writes to OAM in this M-cycle (Gambatte memory.cpp
    // nontrivial_read; oamdma_src8000_busypop9FFF / busyread8000 on CGB-04C).
    dmaConflictRead(addr) {
        const a = this.dmaBusAddr(addr);
        if (a === addr) return this.readByte(addr);
        if (a < 0) return this.oam[this.dmaIndex - 1]; // CGB, cartridge bus while the DMA reads E000+: its FF
        const v = this.readByte(a);
        if (this.cgbHardware && addr >= 0x8000 && addr < 0xA000) this.oam[this.dmaIndex - 1] = 0;
        return v;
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
            if (this.dmaStart === 0 && !this.dmaActive) { this.dmaState = this.hdmaRun || this.hdmaStall > 0 ? 1 : 0; return; }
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
            if (i < 160 && this.hdmaOam !== null && this.hdmaOamStep()) continue;
            if (i < 160) {
                let src = this.dmaSrc + i;
                if (src >= 0xE000) src -= 0x2000;
                // E000-FFFF: the echo of WRAM on DMG; on CGB nothing answers and the DMA copies FF
                // (Gambatte oam_dma_src_invalid, oamdma_srcE000..FF00_* on CGB-04C).
                this.oam[i] = this.cgbHardware && this.dmaSrc >= 0xE000 ? 0xFF : this.readByte(src);
                this.dmaIndex = i + 1;
            } else {
                this.dmaActive = false; // released one M-cycle after the last byte
            }
        }
        if (this.dmaStart === 0 && !this.dmaActive && !this.hdmaRun && this.hdmaStall === 0) this.dmaState = 0;
    }

    // An OAM DMA M-cycle during a VRAM DMA copy (MMU.runHdma): the OAM DMA advances, but the byte
    // OAM receives is the VRAM DMA's, at the VRAM DMA source's low address byte (Gambatte
    // Memory::dma: ioamhram_[src & 0xFF] = data, 'p & 0xE7' for FEA0+ except on the AGB; SameBoy
    // GB_hdma_run: write_oam(hdma_current_src, byte)). Gambatte dma/hdma_transition_oamdma_1,
    // oamdma/oamdmasrcC000_hdmasrc0000. Returns false outside the copy.
    // Which byte (SameBoy): GB_hdma_run advances one byte time (`cycles` = 2 CPU T-cycles, 4 in double
    // speed) before the first byte, so byte i is read (i + 1) byte times after the stall start; in single
    // speed it goes to OAM only with dma_cycles_modulo == 2, i.e. when read 2 T-cycles after an OAM DMA
    // tick, in double speed every byte. The OAM DMA ticks OAM_DMA_PHASE T-cycles off the CPU's M-cycle
    // grid (GB_IO_DMA write: dma_cycles_modulo = 2, kept by the whole M-cycles that follow), so in the
    // M-cycle ending `e` T-cycles into the stall its tick is at t = e - OAM_DMA_PHASE, and the byte that
    // reaches OAM is the first one read after t: j = floor(t / bt) (single speed: the read at t itself
    // comes at modulo 0, the one at t + 2 is written - the second of the M-cycle's two bytes). The
    // index is stall-relative with and without the setup M-cycle (GB_hdma_run is the same after a HALT
    // wake): Gambatte hdma_transition_oamdma_1 (copy at wake), oamdmasrcC000_hdmasrc0000 (with setup).
    hdmaOamStep() {
        const h = this.hdmaOam;
        const e = h.total - this.hdmaStall; // CPU T-cycles of the stall through this M-cycle
        const j = Math.floor((e - OAM_DMA_PHASE) / h.bt);
        if (this.hdmaStall === 0 || j >= h.log.length >> 1) { this.hdmaOam = null; return false; }
        if (e <= 0 || j < 0) return false; // not in the stall yet
        const p = h.log[2 * j], v = h.log[2 * j + 1];
        if (p < 0xA0) this.oam[p] = v;
        else if (!(this.ioHandler && this.ioHandler.cpu && this.ioHandler.cpu.gbaMode)) this.oam[p & 0xE7] = v;
        this.dmaIndex++;
        return true;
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
            // A block already requested for this HBlank is still copied (SameBoy GB_IO_HDMA5:
            // only hdma_on_hblank is cleared; Gambatte dma/hdma_late_disable_2: the disable
            // written in the M-cycle of the request does not stop that block).
            this.hdmaActive = false;
            this.updateHdma5();
            return;
        }
        this.hdmaActive = (val & 0x80) !== 0;
        // Enabled in the HBlank DMA period one block is requested at once: Gambatte LCD::enableHdma,
        // isHdmaPeriod(cc + 4) with cc the write (= this core's write instant), i.e. one M-cycle on
        // (hdmaPeriodAt); with the LCD off always. Gambatte dma/hdma_late_enable_*_lcdoffset*_2.
        if (!this.hdmaActive || this.lcdOff() || this.hdmaPeriodAt(4)) this.hdmaRequest();
        else this.hdmaRun = false;
        this.updateHdma5();
    }

    /** The LCD is off (an HBlank transfer then copies a block at once). */
    lcdOff() {
        const p = this.ppu;
        return p !== null && typeof p.mode === 'number' && !(p.lcdc & 0x80);
    }

    /** The PPU calls this when an HBlank (mode 0) begins on lines 0-143. */
    stepHDMA() {
        // a request made while the CPU was still halted, before its wake (hdmaDropBefore), is ignored;
        // the marker is for this request only
        const drop = this.hdmaDropLy >= 0 && this.ppu !== null && this.hdmaDropLy === this.ppu.ly;
        this.hdmaDropLy = -1;
        // a request raised while a block is being copied is lost (Gambatte Memory::dma acknowledges
        // the request after the copy, SameBoy GB_hdma_run clears hdma_on)
        if (!this.hdmaActive || this.hdmaBusy || drop) return;
        const cpu = this.ioHandler && this.ioHandler.cpu;
        if (cpu && cpu.halted) {
            // no transfer for an HBlank that starts during HALT; up to the latch (see haltHdma) a
            // request just after HALT is withdrawn, one with HALT is still copied before it
            if (!cpu.hdmaLatch) return;
            if (this.hdmaReqT() - this.hdmaHaltT > this.hdmaEarlyT()) { this.hdmaHalt = HDMA_HALT_REQ; return; }
        }
        this.hdmaRequest();
    }

    // HBlank DMA across HALT (Gambatte Memory::halt, Memory::event intevent_interrupts /
    // intevent_unhalt / intevent_dma, haltHdmaState): HALT latches the line 'HBlank DMA enabled and
    // in the HBlank DMA period of lines 0-143' (Gambatte isHdmaPeriod, see hdmaPeriodAt); a halted
    // CPU ignores HBlank starts; when it wakes, a block is copied if the line is high then and was
    // low at HALT. A block requested but not copied yet when HALT latches is withdrawn and copied
    // when the CPU wakes, without the setup M-cycle (intevent_dma: cc -= 4).
    /** HBlank DMA enabled and the PPU in STAT mode 0 of lines 0-143. */
    hdmaLine() {
        const p = this.ppu;
        return this.hdmaActive && p !== null && typeof p.mode === 'number' && (p.lcdc & 0x80) !== 0 && p.mode === 0 && p.ly < 144;
    }

    // PPU time in CPU T-cycles (CGB double speed: 2 per dot)
    ppuT() {
        const p = this.ppu;
        return this.ioHandler && this.ioHandler.doubleSpeed ? p.clk * 2 + (p.halfT | 0) : p.clk;
    }

    // ppuT() time of this mode 0's HBlank DMA request (PPU hdmaAt): the current one (from stepHDMA) or
    // the one still due (hdmaDue)
    hdmaReqT() {
        const p = this.ppu;
        const ds = this.ioHandler && this.ioHandler.doubleSpeed ? 1 : 0;
        return (p.clk + p.hdmaAt - p.cycles) << ds;
    }

    hdmaEarlyT() {
        return this.ioHandler && this.ioHandler.doubleSpeed ? HDMA_HALT_EARLY_DOTS * 2 : HDMA_HALT_EARLY_DOTS;
    }

    /** HALT executes (CPU.halt): its time for haltHdma. */
    haltMark() {
        if (this.ppu && typeof this.ppu.clk === 'number') this.hdmaHaltT = this.ppuT();
    }

    // For a savestate: [CPU T-cycles since HALT, double speed, PPU half dot] while HALT's latch is still
    // to come, else -1. The speed and half dot are those of the save, so load() can place HALT on the
    // PPU clock without the PPU or IO being loaded yet (ppu.clk itself is kept across a load).
    hdmaHaltAgoNow() {
        const cpu = this.ioHandler && this.ioHandler.cpu;
        const p = this.ppu;
        if (!cpu || !cpu.hdmaLatch || !p || typeof p.clk !== 'number') return -1;
        const ds = this.ioHandler.doubleSpeed ? 1 : 0;
        return [this.ppuT() - this.hdmaHaltT, ds, ds ? (p.halfT | 0) : 0];
    }

    /** The CPU enters HALT (CPU.latchHdma): latch the HBlank DMA line. */
    haltHdma() {
        if (!this.cgbHardware) return;
        if (this.hdmaRun) { // requested, not copied yet
            this.hdmaRun = false;
            if (this.dmaStart === 0 && !this.dmaActive && this.hdmaStall === 0) this.dmaState = 0;
            this.hdmaHalt = HDMA_HALT_REQ;
        } else if (this.hdmaHalt !== HDMA_HALT_REQ) {
            // the PPU's request for this HBlank comes in the next M-cycle: requested, withdrawn
            const p = this.ppu;
            if (this.hdmaLine() && p.hdmaDue && this.hdmaReqT() - this.hdmaHaltT <= this.hdmaEarlyT() + 4) this.hdmaHalt = HDMA_HALT_REQ;
            // else the line at the latch (Gambatte Memory::halt(cc): isHdmaPeriod(cc), through L, see
            // hdmaPeriodAt; Gambatte dma/hdma_late_m0halt_*_lcdoffset*_2, hdma_late_m0halt_1)
            else this.hdmaHalt = this.hdmaPeriodAt(0) ? HDMA_HALT_HIGH : HDMA_HALT_LOW;
        }
        // a withdrawn request: the opcode after HALT is latched now (CPU.prefetch)
        const cpu = this.ioHandler && this.ioHandler.cpu;
        if (this.hdmaHalt === HDMA_HALT_REQ && cpu && cpu.bus && typeof cpu.prefetch === 'function') cpu.prefetch(true);
    }

    // CGB speed switch (CPU.speedSwitch), after haltHdma at the operand read: a block requested in
    // STOP's last M-cycle (HDMA_HALT_REQ) is, when switching to double speed, copied during the pause
    // and ends the transfer with HDMA5 bit 7 set and its length unchanged (Gambatte Memory::stop
    // leaves the request pending into HALT, Memory::dma sets bit 7 when halted); to normal speed it
    // is withdrawn like HALT's. Returns whether there was one (the operand becomes the next opcode).
    stopHdma(up) {
        if (this.hdmaHalt !== HDMA_HALT_REQ) return false;
        if (up) {
            this.hdmaHalt = HDMA_HALT_LOW;
            const len = this.hdmaLength;
            this.hdmaRun = true;
            this.runHdma(true);
            this.hdmaActive = false;
            this.hdmaLength = len;
            this.updateHdma5();
        }
        return true;
    }

    // The CPU leaves HALT (or the pause of a speed switch): copy a block now if the HBlank DMA line
    // rose meanwhile (see haltHdma). Returns whether a withdrawn request was copied (no setup
    // M-cycle; the CPU then runs the opcode HALT latched with PC not advanced, also before an
    // interrupt dispatch, see CPU.wakeHdma). Called at the start of the M-cycle of the next opcode
    // fetch (or dispatch). Gambatte samples the line at its unhalt time, the cc of that fetch
    // (Memory::event intevent_interrupts: cc += 4 then isHdmaPeriod(cc); intevent_unhalt at
    // stop's cc + 0x20000 + 4), i.e. at the end of that M-cycle here, WAKE_SAMPLE_T from now:
    //  - LOW at HALT and the line high then (hdmaPeriodAt: from the PPU's request, hdmaAt, to L):
    //    the block is requested now, also when the PPU has yet to make its request;
    //  - a request the PPU makes up to then is made while still halted and ignored (Gambatte LCD
    //    flagHdmaReq: if (!intreq_.halted())), so HIGH copies nothing for this HBlank.
    // With an interrupt to dispatch the copy comes first (there: if (cc >= eventTime(intevent_dma))
    // break; before interrupt()). Gambatte irq_precedence/hdma_vs_m0_scx2_halt,
    // late_hdma_vs_tima_scx1/scx2_halt_1, dma/hdma_m0halt_late_m3unhalt_scx1_2,
    // hdma_late_m3speedchange_*_ds_1/2, hdma_m0speedchange_late_m3wakeup_scx2_2.
    unhaltHdma() {
        const h = this.hdmaHalt;
        this.hdmaHalt = HDMA_HALT_LOW;
        const p = this.ppu;
        if (p === null || typeof p.mode !== 'number') return false;
        const copy = h === HDMA_HALT_REQ || (h === HDMA_HALT_LOW && this.hdmaPeriodAt(WAKE_SAMPLE_T));
        if (this.hdmaActive) this.hdmaDropBefore(this.ppuT() + WAKE_SAMPLE_T);
        if (copy) {
            p.hdmaDue = false; // this HBlank's request is served by this copy
            this.hdmaRun = true;
            this.runHdma(h === HDMA_HALT_REQ);
        }
        return h === HDMA_HALT_REQ;
    }

    // Gambatte's HBlank DMA period (video.cpp isHdmaPeriod: ly < 144, cc >= m0 time of the line,
    // cc + 3 (double speed: + 6) < the next LY time) at the instant `dt` CPU T-cycles from now.
    // Mapped onto this timeline: the m0 time is the PPU's HBlank DMA request (hdmaAt; Gambatte raises
    // its request at the m0 time too); the next LY time is L + 4 dots (Gambatte's mode-2 interrupt at
    // line cycle 452 = L here), so cc + 3 < L + 4 ends the period at L inclusive (double speed, CPU
    // T-cycles: cc + 6 < 2L + 8, i.e. through 2L + 1). The alignment of the two timelines is the
    // PPU's; Gambatte dma/hdma_late_m0halt_*_lcdoffset*_2 confirm it to the T-cycle (L: high, L + 1: low).
    hdmaPeriodAt(dt) {
        const p = this.ppu;
        if (!this.hdmaActive || p === null || typeof p.mode !== 'number') return false;
        if (typeof p.predictMode3Len !== 'function') return (p.lcdc & 0x80) !== 0 && p.mode === 0 && !(p.ly >= 144); // no PPU timing (unit-test buses)
        const req = this.hdmaReqDueT();
        const t = this.ppuT() + dt;
        if (req >= 0) return t >= req;
        const ds = this.ioHandler && this.ioHandler.doubleSpeed ? 1 : 0;
        // at L itself (double speed: and its first T-cycle) the previous line's period still holds
        if (p.mode === 2 && p.m2a && p.ly >= 1 && p.ly < 144 && (p.lcdc & 0x80)) return t <= ((p.clk - p.cycles) << ds) + ds;
        if (p.mode !== 0 || !(p.lcdc & 0x80) || p.ly >= 144 || p.inV || p.lcdOnLine) return false;
        return t <= ((p.clk + this.ppuDotsToL(p)) << ds) + ds;
    }

    // Line timing from the PPU's own line state, not PPU.cyclesUntilNextEvent(): that one is also cut
    // short by the PPU's intermediate events (a delayed STAT request after an LYC write, lycIrqAt; the
    // first mode-0 dot, m0a; the HBlank DMA request), which are not ends of the mode.
    // Mode 0 (not the LCD-on line, not VBlank): dots to L. `cycles` counts from the end of mode 3 and
    // mode 0 lasts LINE_DOTS - MODE2_DOTS - mode3Len + hbAdj dots (ppu.js mode-0 case; line 143's mode
    // 0 ends VB_EARLY dots before L, but the period still lasts through L).
    ppuDotsToL(p) {
        const r = PPU_LINE_DOTS - PPU_MODE2_DOTS - p.mode3Len + p.hbAdj - p.cycles;
        return r > 0 ? r : 1;
    }

    // Mode 3: dots to its end, the length the PPU predicts (ppu.js cyclesUntilNextEvent, mode 3).
    ppuDotsToM3End(p) {
        const r = (p.accuracy === 'fast' ? p.mode3Len : p.predictMode3Len()) - p.cycles;
        return r > 0 ? r : 1;
    }

    // ppuT() time of this line's HBlank DMA request (MMU.stepHDMA) while the PPU has yet to make it
    // (mode 3, or mode 0 before hdmaAt), else -1. The request comes m0Lag() + HDMA_AFTER_IRQ dots
    // after STAT mode 0 (PPU mode 3 -> 0: hdmaAt, ppu.js).
    hdmaReqDueT() {
        const p = this.ppu;
        if (!(p.lcdc & 0x80) || p.ly >= 144 || p.inV || p.lcdOnLine) return -1;
        if (p.mode === 0) return p.hdmaDue ? this.hdmaReqT() : -1;
        if (p.mode !== 3 || typeof p.predictMode3Len !== 'function') return -1; // (unit-test buses: no PPU timing)
        const ds = this.ioHandler && this.ioHandler.doubleSpeed ? 1 : 0;
        return (p.clk + this.ppuDotsToM3End(p) + p.m0Lag() + PPU_HDMA_AFTER_IRQ) << ds;
    }

    // A request the PPU makes before the instant `t` (ppuT) is made while the CPU is still halted
    // and is ignored (Gambatte video.h flagHdmaReq: if (!intreq_.halted())).
    hdmaDropBefore(t) {
        const req = this.hdmaReqDueT();
        if (req < 0 || req > t) return;
        if (this.ppu.mode === 0) this.ppu.hdmaDue = false;
        else this.hdmaDropLy = this.ppu.ly;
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
    runHdma(noSetup = false) {
        if (!this.hdmaRun) return;
        this.hdmaRun = false;
        const cpu0 = this.ioHandler && this.ioHandler.cpu;
        if (cpu0 && cpu0.bus && typeof cpu0.prefetch === 'function') cpu0.prefetch(); // opcode first (CPU.prefetch)
        const base = this.vramBank * 8192;
        let blocks = 0;
        const log = this.dmaStart > 0 || this.dmaActive ? [] : null; // OAM DMA running: see hdmaOamStep
        do {
            for (let i = 0; i < 16; i++) {
                const s = this.hdmaSource;
                // only ROM, cartridge RAM and WRAM are readable by the DMA
                const v = (s < 0x8000 || (s >= 0xA000 && s < 0xE000)) ? this.readByte(s) : 0xFF;
                if (log !== null) log.push(s & 0xFF, v);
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
            const copy = (HDMA_BLOCK_SYS_T * blocks) << ds;
            cpu.pend += (noSetup ? 0 : HDMA_SETUP_CPU_T) + copy;
            // the PPU's HBlank DMA requests are lost until the copy has been acknowledged (stepHDMA)
            this.hdmaStall += copy + HDMA_ACK_T;
            this.dmaState = 1;
            this.hdmaOam = log !== null && this.hdmaStall === copy + HDMA_ACK_T
                ? { log, total: this.hdmaStall, bt: 2 << ds } : null;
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
            extraOam: u8ToB64(this.extraOam),
            ie: this.ie,
            bootRomActive: this.bootRomActive,
            opri: this.opri,
            cgbMode: this.cgbMode,
            cgbHardware: this.cgbHardware,
            sgbModel: this.sgbModel,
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
            hdmaHalt: this.hdmaHalt,
            // HALT's time while its HBlank DMA latch is still to come (CPU.hdmaLatch), relative to now:
            // ppuT() runs on the PPU's clock, which is not saved (see load)
            hdmaHaltAgo: this.hdmaHaltAgoNow(),
            hdmaDropLy: this.hdmaDropLy,
            hdmaStall: this.hdmaStall,
            hdmaOam: this.hdmaOam,
            dmaStart: this.dmaStart,
            dmaPendingSrc: this.dmaPendingSrc,
            dmaActive: this.dmaActive,
            wramPristine: this.wramPristine,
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
        copyInto(this.extraOam, decodeBytes(data.extraOam));

        this.ie = d(data.ie, 0);
        this.bootRomActive = !!data.bootRomActive && this.bootRom !== null;
        this.opri = d(data.opri, 0);
        this.cgbMode = !!data.cgbMode;
        this.cgbHardware = data.cgbHardware !== undefined ? !!data.cgbHardware : this.cgbMode;
        this.sgbModel = data.sgbModel === 'sgb' || data.sgbModel === 'sgb2' ? data.sgbModel : ''; // absent in older states: none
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
        this.hdmaHalt = Math.min(2, Math.max(0, d(data.hdmaHalt, 0) | 0));
        // HALT's time on the PPU clock (see hdmaHaltAgoNow): ppuT() as it will be once the PPU (half dot)
        // and IO (speed) are loaded. Absent in older states: no latch pending (CPU.load drops it too).
        const ha = data.hdmaHaltAgo;
        if (Array.isArray(ha) && this.ppu && typeof this.ppu.clk === 'number') {
            const ago = Math.min(64, Math.max(0, ha[0] | 0));
            this.hdmaHaltT = (ha[1] ? this.ppu.clk * 2 + ((ha[2] | 0) & 1) : this.ppu.clk) - ago;
        }
        this.hdmaDropLy = typeof data.hdmaDropLy === 'number' ? data.hdmaDropLy | 0 : -1;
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
        this.wramPristine = !!data.wramPristine; // absent in older states: the memory was in use
        this.dmaSrc = d(data.dmaSrc, 0) & 0xFF00;
        this.dmaIndex = Math.min(160, Math.max(0, d(data.dmaIndex, 0) | 0));
        this.hdmaStall = Math.min(4096, Math.max(0, d(data.hdmaStall, 0) | 0));
        const ho = data.hdmaOam; // absent in older states: none
        this.hdmaOam = ho && Array.isArray(ho.log) && this.hdmaStall > 0
            ? { log: ho.log.slice(0, 4096).map((x) => x & 0xFF), total: Math.min(4096, ho.total | 0), bt: ho.bt === 4 ? 4 : 2 } : null;
        this.dmaState = (this.dmaStart > 0 || this.dmaActive || this.hdmaRun || this.hdmaStall > 0) ? 1 : 0;

        this.updateBanks();
        this.setRumble(this.hasRumble && (this.ramBank & 8) !== 0);
        this.irLedRecompute();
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

/** GameShark write into RAM bank `bank` of a mapper's eram, whatever the game has selected. */
function cheatRamAt(mmu, bank, addr, val) {
    const i = ramIndex(mmu.eram, bank, addr);
    if (i >= 0) { mmu.eram[i] = val; mmu.ramDirty = true; }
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
        if (this.irMode) return 0xC0 | (this.mmu.irLight ? 1 : 0); // C1: saw light, C0: dark
        const i = ramIndex(this.mmu.eram, this.ramBank, addr);
        return i < 0 ? 0xFF : this.mmu.eram[i];
    }

    writeRam(addr, val) {
        if (this.irMode) { this.irLed = val & 1; this.mmu.irLedRecompute(); return; }
        const i = ramIndex(this.mmu.eram, this.ramBank, addr);
        if (i >= 0) { this.mmu.eram[i] = val; this.mmu.ramDirty = true; }
    }

    cheatRam(addr, val, bank) { cheatRamAt(this.mmu, bank & 7, addr, val); }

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
    get extraSizes() { return [HUC3_EXTRA]; }
    reset() { this.load(undefined); }
    bank0() { return 0; }
    romBank() { return this.bank; }
    cheatRam(addr, val, bank) { cheatRamAt(this.mmu, bank & 0x0F, addr, val); }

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
            case 0xE: return 0xC0 | (this.mmu.irLight ? 1 : 0);     // IR: bit 0 = light seen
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
            case 0xE: this.irLed = val & 1; this.mmu.irLedRecompute(); break;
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
    cheatRam(addr, val, bank) { cheatRamAt(this.mmu, bank & 0x0F, addr, val); }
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
    cheatRam(addr, val, bank) { cheatRamAt(this.mmu, bank & 0x0F, addr, val); }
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

// ----------------------------------------------------------------------------
// MBC6 (Net de Get: Minigame @ 100). Sources: Pan Docs "MBC6" (registers, flash commands and
// status bytes, from endrift's GBDev forum thread) and mGBA src/gb/mbc/mbc.c (_GBMBC6: register
// decoding, ROM/flash window selection, SRAM halves). mGBA does not emulate the flash commands;
// those follow Pan Docs and the MX29F008 data sheet behaviour it describes.
//  0000-03FF RAM enable (0A)    0400 RAM bank A (A000-AFFF, 4 KiB banks)   0800 RAM bank B (B000-BFFF)
//  0C00 flash enable (bit 0)    1000 flash write enable (bit 0)
//  2000 bank A (4000-5FFF, 8 KiB)  2800 A: 00 = ROM, 08 = flash     3000 bank B (6000-7FFF)  3800 B select
// The flash (1 MiB, 8 sectors of 128 KiB, plus a hidden 256 byte region) is a command chip at
// 4000-7FFF: AA@5555, 55@2AAA (chip addresses = bank*8K + offset), then 90 ID, A0 program, 80+AA 55+30/10
// erase sector / chip, 60+AA 55+04/E0/40/20 hidden erase / hidden program / unprotect / protect sector 0,
// 77+AA 55+77 read hidden region, F0 exit. Erase and program complete instantly (status reads 80;
// bit 1 = sector 0 protected). Programming ANDs a 128 byte page that is committed when all 128 bytes
// were written or when an address is written twice (the "write the last byte again" of Pan Docs).
// Sector 0 and the hidden region are only writable with flash write enable set (and, for sector 0,
// not protected by command). Battery data: RAM (default 32 KiB) + the flash (mGBA layout), our own
// save also keeps the hidden region and the protect flag.
// ----------------------------------------------------------------------------
const MBC6_FLASH = 0x100000;
const MBC6_MISS = -0x40000000; // romBankOffset that is never inside the ROM: reads go to readRom()
const F_ARRAY = 0, F_ID = 1, F_PROGRAM = 2, F_STATUS = 3, F_HIDDEN = 4, F_PROGRAM_HIDDEN = 5;

export class MBC6 {
    constructor(mmu) {
        this.mmu = mmu;
        this.flash = new Uint8Array(MBC6_FLASH).fill(0xFF);
        this.hiddenRegion = new Uint8Array(256).fill(0xFF);
        this.page = new Uint8Array(128);
        this.pageWritten = new Uint8Array(128);
        this.flashVersion = 0;      // bumped by every flash change (savestate string cache)
        this.flashCache = null;     // { version, text }
        this.load(undefined);
    }

    get extraSizes() { return [MBC6_FLASH, MBC6_FLASH + 257]; }
    ramSize(header) { return header > 0 ? header : 32768; }
    reset() { this.load(undefined); }
    bank0() { return 0; }
    romBank() { return this.bankA >> 1; } // 16 KiB view for display

    n8() { return Math.max(1, Math.ceil(this.mmu.rom.length / 8192)); }

    /** Offset for the MMU's fast path when both windows show consecutive ROM banks, else a miss. */
    romOffset() {
        if (this.flashA || this.flashB) return MBC6_MISS;
        const n = this.n8();
        const a = this.bankA % n, b = this.bankB % n;
        return b === a + 1 ? a * 8192 - 0x4000 : MBC6_MISS;
    }

    readRom(addr) {
        if (addr < 0x4000 || addr >= 0x8000) return 0xFF;
        const a = addr < 0x6000;
        const off = addr & 0x1FFF;
        if (a ? this.flashA : this.flashB) {
            if (!this.flashEn) return 0xFF;
            return this.flashRead((a ? this.bankA : this.bankB) * 8192 + off);
        }
        const v = this.mmu.rom[(a ? this.bankA : this.bankB) % this.n8() * 8192 + off];
        return v === undefined ? 0xFF : v;
    }

    writeRom(addr, val) {
        if (addr < 0x4000) {
            switch (addr >> 10) {
                case 0: this.ramEn = (val & 0x0F) === 0x0A; return;
                case 1: this.ramBankA = val & 7; return;
                case 2: this.ramBankB = val & 7; return;
                case 3: this.flashEn = (val & 1) !== 0; return;
                case 4: this.flashWe = (val & 1) !== 0; return;
                case 8: case 9: this.bankA = val & 0x7F; break;
                case 10: case 11: this.flashA = (val & 0x08) !== 0; break;
                case 12: case 13: this.bankB = val & 0x7F; break;
                case 14: case 15: this.flashB = (val & 0x08) !== 0; break;
                default: return;
            }
            this.mmu.updateBanks();
            return;
        }
        if (addr >= 0x8000 || !this.flashEn) return;
        const a = addr < 0x6000;
        if (!(a ? this.flashA : this.flashB)) return; // ROM window: writes ignored
        this.flashWrite((a ? this.bankA : this.bankB) * 8192 + (addr & 0x1FFF), val);
    }

    ramIdx(half, addr) {
        const e = this.mmu.eram, size = e.length;
        if (size === 0) return -1;
        if (size < 4096) return addr & (size - 1);
        return ((half ? this.ramBankB : this.ramBankA) % (size >> 12)) * 4096 + (addr & 0xFFF);
    }

    readRam(addr) {
        if (!this.ramEn) return 0xFF;
        const i = this.ramIdx(addr >= 0xB000, addr);
        return i < 0 ? 0xFF : this.mmu.eram[i];
    }

    writeRam(addr, val) {
        if (!this.ramEn) return;
        const i = this.ramIdx(addr >= 0xB000, addr);
        if (i >= 0) { this.mmu.eram[i] = val; this.mmu.ramDirty = true; }
    }

    cheatRam(addr, val, bank) {
        const e = this.mmu.eram;
        if (e.length < 4096) return;
        e[(bank % (e.length >> 12)) * 4096 + (addr & 0xFFF)] = val;
        this.mmu.ramDirty = true;
    }

    // ---- flash chip ----
    sector0Open() { return this.flashWe && !this.prot0; }

    flashRead(chip) {
        chip &= 0xFFFFF;
        switch (this.fmode) {
            case F_ID: return (chip & 1) ? 0x81 : 0xC2;
            case F_STATUS: case F_PROGRAM: case F_PROGRAM_HIDDEN: return 0x80 | (this.prot0 ? 0x02 : 0);
            case F_HIDDEN: return this.hiddenRegion[chip & 0xFF];
            default: return this.flash[chip];
        }
    }

    touch() { this.flashVersion++; this.mmu.ramDirty = true; }

    flashWrite(chip, val) {
        chip &= 0xFFFFF;
        // in program mode every byte is data (F0 included); the page is committed by a repeated address
        if (this.fmode === F_PROGRAM || this.fmode === F_PROGRAM_HIDDEN) { this.programByte(chip, val); return; }
        if (val === 0xF0) { this.fmode = F_ARRAY; this.fstate = 0; this.fprefix = 0; this.pageCount = 0; return; }
        const lo = chip & 0x7FFF;
        switch (this.fstate) {
            case 0:
                this.fstate = (lo === 0x5555 && val === 0xAA) ? 1 : 0;
                return;
            case 1:
                this.fstate = (lo === 0x2AAA && val === 0x55) ? 2 : 0;
                return;
        }
        // third cycle: the command
        this.fstate = 0;
        const prefix = this.fprefix;
        if (prefix === 0) {
            if (lo !== 0x5555) return;
            switch (val) {
                case 0x90: this.fmode = F_ID; break;
                case 0xA0: this.fmode = F_PROGRAM; this.pageCount = 0; break;
                case 0x80: case 0x60: case 0x77: this.fprefix = val; break;
            }
            return;
        }
        this.fprefix = 0;
        if (prefix === 0x77) { if (val === 0x77 && lo === 0x5555) this.fmode = F_HIDDEN; return; }
        if (prefix === 0x80) {
            if (val === 0x30) this.eraseSector(chip >> 17);
            else if (val === 0x10 && lo === 0x5555) for (let s = 0; s < 8; s++) this.eraseSector(s);
            else return;
            this.fmode = F_STATUS;
            return;
        }
        // prefix 0x60: hidden region and sector 0 protection (need flash write enable)
        if (lo !== 0x5555 || !this.flashWe) return;
        switch (val) {
            case 0x04: this.hiddenRegion.fill(0xFF); this.touch(); this.fmode = F_STATUS; break;
            case 0xE0: this.fmode = F_PROGRAM_HIDDEN; this.pageCount = 0; break;
            case 0x40: this.prot0 = false; this.touch(); this.fmode = F_STATUS; break;
            case 0x20: this.prot0 = true; this.touch(); this.fmode = F_STATUS; break;
        }
    }

    eraseSector(s) {
        if (s === 0 && !this.sector0Open()) return;
        this.flash.fill(0xFF, s * 0x20000, (s + 1) * 0x20000);
        this.touch();
    }

    programByte(chip, val) {
        const base = chip & ~0x7F, idx = chip & 0x7F;
        if (this.pageCount === 0) this.pageBase = base;
        else if (base !== this.pageBase) { this.commitPage(); this.pageBase = base; }
        if (this.pageWritten[idx]) { this.commitPage(); this.fmode = F_STATUS; return; } // the "write again" commit
        this.page[idx] = val;
        this.pageWritten[idx] = 1;
        if (++this.pageCount === 128) { this.commitPage(); this.fmode = F_STATUS; }
    }

    commitPage() {
        const hiddenMode = this.fmode === F_PROGRAM_HIDDEN;
        const base = this.pageBase;
        const writable = hiddenMode ? this.flashWe : (base >= 0x20000 || this.sector0Open());
        if (writable) {
            const dst = hiddenMode ? this.hiddenRegion : this.flash;
            const o = hiddenMode ? base & 0x80 : base;
            for (let i = 0; i < 128; i++) if (this.pageWritten[i]) dst[o + i] &= this.page[i];
            this.touch();
        }
        this.pageWritten.fill(0);
        this.pageCount = 0;
    }

    exportExtra(std) {
        const out = new Uint8Array(std ? MBC6_FLASH : MBC6_FLASH + 257);
        out.set(this.flash);
        if (!std) { out.set(this.hiddenRegion, MBC6_FLASH); out[MBC6_FLASH + 256] = this.prot0 ? 1 : 0; }
        return out;
    }

    importExtra(u8) {
        if (!u8 || u8.length < MBC6_FLASH) return;
        this.flash.set(u8.subarray(0, MBC6_FLASH));
        if (u8.length >= MBC6_FLASH + 257) {
            this.hiddenRegion.set(u8.subarray(MBC6_FLASH, MBC6_FLASH + 256));
            this.prot0 = u8[MBC6_FLASH + 256] === 1;
        }
        this.flashVersion++;
    }

    save() {
        if (this.flashCache === null || this.flashCache.version !== this.flashVersion) {
            this.flashCache = { version: this.flashVersion, text: u8ToB64(this.flash) };
        }
        return {
            ramEn: this.ramEn, ramBankA: this.ramBankA, ramBankB: this.ramBankB,
            flashEn: this.flashEn, flashWe: this.flashWe, bankA: this.bankA, bankB: this.bankB,
            flashA: this.flashA, flashB: this.flashB, prot0: this.prot0,
            fmode: this.fmode, fstate: this.fstate, fprefix: this.fprefix, pageBase: this.pageBase,
            page: Array.from(this.page), pageWritten: Array.from(this.pageWritten), pageCount: this.pageCount,
            hiddenRegion: Array.from(this.hiddenRegion), flash: this.flashCache.text,
        };
    }

    load(d) {
        const fresh = d === undefined;
        d = d || {};
        this.ramEn = !!d.ramEn;
        this.ramBankA = num(d.ramBankA, 0) & 7;
        this.ramBankB = num(d.ramBankB, 0) & 7;
        this.flashEn = !!d.flashEn;
        this.flashWe = !!d.flashWe;
        this.bankA = num(d.bankA, 2) & 0x7F;
        this.bankB = num(d.bankB, 3) & 0x7F;
        this.flashA = !!d.flashA;
        this.flashB = !!d.flashB;
        this.fmode = clamp(0, num(d.fmode, F_ARRAY) | 0, F_PROGRAM_HIDDEN);
        this.fstate = clamp(0, num(d.fstate, 0) | 0, 2);
        this.fprefix = num(d.fprefix, 0) & 0xFF;
        this.pageBase = num(d.pageBase, 0) & 0xFFF80;
        this.pageCount = clamp(0, num(d.pageCount, 0) | 0, 128);
        this.page.fill(0); this.pageWritten.fill(0);
        if (Array.isArray(d.page)) for (let i = 0; i < 128 && i < d.page.length; i++) this.page[i] = d.page[i];
        if (Array.isArray(d.pageWritten)) for (let i = 0; i < 128 && i < d.pageWritten.length; i++) this.pageWritten[i] = d.pageWritten[i] ? 1 : 0;
        if (!fresh) {
            // the flash is persistent: power-on keeps it, a savestate replaces it
            if (typeof d.flash === 'string') { this.flash.set(b64ToU8(d.flash).subarray(0, MBC6_FLASH)); this.flashVersion++; }
            if (Array.isArray(d.hiddenRegion)) for (let i = 0; i < 256 && i < d.hiddenRegion.length; i++) this.hiddenRegion[i] = d.hiddenRegion[i];
            this.prot0 = !!d.prot0;
        } else if (this.prot0 === undefined) this.prot0 = false;
    }
}

// ----------------------------------------------------------------------------
// TAMA5 (Bandai, Tamagotchi 3). Source: mGBA src/gb/mbc/tama5.c (register protocol, RTC pages,
// save layout) and its headers; Pan Docs only lists the cartridge type. The cartridge exposes
// two bytes at A000-BFFF: A001 selects a register number (written byte), A000 writes the low
// nybble of its value to the selected register (0-7) or, read back, returns data depending on
// the register selected (A = 0xF1 "ready", C/D = low/high nybble of the result, others F1).
//   regs 0,1  ROM bank low/high nybble (16 KiB bank = lo | hi << 4 at 4000-7FFF)
//   regs 4,5  write data low/high nybble       regs 6,7  address high/low (a 5-bit address with reg6 bit 0)
// Writing reg 7 runs the command selected by reg6 >> 1: 0 write the data byte to the 32 byte RAM,
// 1 (read RAM, done on the C/D read), 2 clock/alarm commands by address (0 timer off, 1 timer on,
// 4 minutes, 5 hours written from data; 6 / 7 read minutes / hours; 10 / 11 alarm off / on), 4 RTC
// page access (reg4 = location, reg5 = data nybble, reg7 = 0/2/4/6 write timer/alarm/free0/free1,
// 1/3/5/7 read them). Each RTC page is 16 nybbles (secs, mins, hours, week, day, month, year,
// 12/24h and leap-year counter in the alarm page, flags in location D). The clock follows
// mmu.now(); its state is saved after the RAM in mGBA's 40 byte layout (4 pages of 8 packed bytes
// and a u64 unix time).
// ----------------------------------------------------------------------------
const TAMA_MASK_TIMER = [0xF, 0x7, 0xF, 0x7, 0xF, 0x3, 0x7, 0xF, 0x3, 0xF, 0x1, 0xF, 0xF, 0, 0, 0];
const TAMA_MASK_ALARM = [0, 0, 0xF, 0x7, 0xF, 0x3, 0x7, 0xF, 0x3, 0, 0x1, 0x3, 0, 0, 0, 0];
const TAMA_EXTRA = 40;
const DAYS_IN_MONTH = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export class TAMA5 {
    constructor(mmu) {
        this.mmu = mmu;
        this.regs = new Uint8Array(8);
        this.timer = new Uint8Array(16);
        this.alarm = new Uint8Array(16);
        this.free0 = new Uint8Array(16);
        this.free1 = new Uint8Array(16);
        this.load(undefined);
    }

    get extraSizes() { return [TAMA_EXTRA]; }
    ramSize() { return 32; }
    reset() { this.load(undefined); }
    bank0() { return 0; }
    romBank() { return this.regs[0] | (this.regs[1] << 4); }
    writeRom() {}

    addr5() { return ((this.regs[6] << 4) & 0x10) | this.regs[7]; }
    page(i) { return i === 0 ? this.timer : i === 1 ? this.alarm : i === 2 ? this.free0 : this.free1; }

    writeRam(addr, val) {
        if (addr & 1) { this.reg = val & 0xFF; return; }
        if (this.reg >= 8) return;
        val &= 0xF;
        const r = this.regs;
        r[this.reg] = val;
        if (this.reg < 2) { this.mmu.updateBanks(); return; }
        if (this.reg !== 7) return;
        const address = this.addr5();
        const out = r[4] | (r[5] << 4);
        switch (r[6] >> 1) {
            case 0: // RAM write
                if (address < this.mmu.eram.length) { this.mmu.eram[address] = out; this.mmu.ramDirty = true; }
                break;
            case 2: this.command(address, out); break;
            case 4: { // RTC page access
                const loc = r[4];
                if (loc >= 0xD) break;
                const data = r[5];
                switch (r[7]) {
                    case 0: this.timer[loc] = data & TAMA_MASK_TIMER[loc]; break;
                    case 2: this.alarm[loc] = data & TAMA_MASK_ALARM[loc]; break;
                    case 4: this.free0[loc] = data; break;
                    case 6: this.free1[loc] = data; break;
                }
                this.mmu.ramDirty = true;
                break;
            }
        }
    }

    command(address, out) {
        const pages = [this.timer, this.alarm, this.free0, this.free1];
        const flagAnd = (m) => { for (const p of pages) p[0xD] &= m; };
        const flagOr = (m) => { for (const p of pages) p[0xD] |= m; };
        switch (address) {
            case 0x00: this.latch(); this.disabled = true; flagAnd(0x7); break;       // timer off
            case 0x01: this.latch(); this.disabled = false; this.timer[0] = 0; this.timer[1] = 0; flagOr(0x8); break; // timer on, seconds reset
            case 0x04: this.timer[2] = out & 0xF; this.timer[3] = out >> 4; break;     // set minutes
            case 0x05: this.timer[4] = out & 0xF; this.timer[5] = out >> 4; break;     // set hours
            case 0x10: flagAnd(0xB); break;                                            // alarm off
            case 0x11: flagOr(0x4); break;                                             // alarm on
            default: return;
        }
        this.mmu.ramDirty = true;
    }

    readRam(addr) {
        if (addr & 1) return 0xFF;
        const r = this.regs;
        if (this.reg === 0x0A) return 0xF1;
        if (this.reg !== 0x0C && this.reg !== 0x0D) return 0xF1;
        let value = 0xF0;
        const address = this.addr5();
        switch (r[6] >> 1) {
            case 1: value = address < this.mmu.eram.length ? this.mmu.eram[address] : 0xFF; break;
            case 2:
                this.latch();
                if (address === 6) value = (this.timer[3] << 4) | this.timer[2];
                else if (address === 7) value = (this.timer[5] << 4) | this.timer[4];
                else value = address;
                break;
            case 4:
                if (this.reg === 0x0D) break; // the high nybble of an RTC read is not defined
                this.latch();
                if (r[4] > 0xD) { value = 0; break; }
                if (r[7] & 1) value = this.page(r[7] >> 1)[r[4]];
                break;
        }
        if (this.reg === 0x0D) value >>= 4;
        return value | 0xF0;
    }

    cheatRam(addr, val) { // 32 byte RAM, no banks
        const e = this.mmu.eram;
        if (e.length) { e[addr & 0x1F] = val; this.mmu.ramDirty = true; }
    }

    /** Advance the clock to mmu.now() (whole seconds; nothing counts while the timer is off). */
    latch() {
        const nowS = Math.floor(this.mmu.now() / 1000);
        const t = nowS - this.last;
        this.last = nowS;
        if (!(t > 0) || this.disabled) return;
        const T = this.timer;
        const is24 = this.alarm[0xA] !== 0;
        let h;
        if (is24) h = T[4] + T[5] * 10;
        else h = T[4] + (T[5] & 1) * 10 + ((T[5] & 2) ? 12 : 0);
        const total = T[0] + T[1] * 10 + 60 * (T[2] + T[3] * 10 + 60 * h) + t;
        const days = Math.floor(total / 86400);
        const rem = total - days * 86400;
        const sec = rem % 60, min = Math.floor(rem / 60) % 60, hour = Math.floor(rem / 3600);
        T[0] = sec % 10; T[1] = Math.floor(sec / 10);
        T[2] = min % 10; T[3] = Math.floor(min / 10);
        if (is24) { T[4] = hour % 10; T[5] = Math.floor(hour / 10); }
        else { const h12 = hour % 12; T[4] = h12 % 10; T[5] = Math.floor(h12 / 10) | (hour >= 12 ? 2 : 0); }
        if (days > 0) this.advanceDays(days);
        this.mmu.ramDirty = true;
    }

    advanceDays(days) {
        const T = this.timer;
        T[6] = (T[6] + days) % 7;
        let day = T[7] + T[8] * 10, month = T[9] + T[10] * 10, year = T[11] + T[12] * 10;
        let leap = this.alarm[0xB] & 3;
        if (month >= 1 && month <= 12 && day >= 1) {
            for (let n = days % 36525; n > 0; n--) { // 100 years: the 2 digit year and the leap counter both repeat
                const dim = DAYS_IN_MONTH[month] + (month === 2 && leap === 0 ? 1 : 0);
                if (++day > dim) {
                    day = 1;
                    if (++month > 12) { month = 1; year = (year + 1) % 100; leap = (leap + 1) & 3; }
                }
            }
        }
        T[7] = day % 10; T[8] = Math.floor(day / 10);
        T[9] = month % 10; T[10] = Math.floor(month / 10);
        T[11] = year % 10; T[12] = Math.floor(year / 10);
        this.alarm[0xB] = leap;
    }

    exportExtra() {
        this.latch();
        const out = new Uint8Array(TAMA_EXTRA);
        const pages = [this.timer, this.alarm, this.free0, this.free1];
        for (let p = 0; p < 4; p++) for (let i = 0; i < 8; i++) out[p * 8 + i] = pages[p][i * 2] | (pages[p][i * 2 + 1] << 4);
        const dv = new DataView(out.buffer);
        dv.setUint32(32, this.last % 0x100000000, true);
        dv.setUint32(36, Math.floor(this.last / 0x100000000), true);
        return out;
    }

    importExtra(u8) {
        if (!u8 || u8.length < TAMA_EXTRA) return;
        const pages = [this.timer, this.alarm, this.free0, this.free1];
        for (let p = 0; p < 4; p++) for (let i = 0; i < 8; i++) { pages[p][i * 2] = u8[p * 8 + i] & 0xF; pages[p][i * 2 + 1] = u8[p * 8 + i] >> 4; }
        const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
        const ts = dv.getUint32(32, true) + dv.getUint32(36, true) * 0x100000000;
        const nowS = Math.floor(this.mmu.now() / 1000);
        this.last = Number.isFinite(ts) && ts > 0 && ts <= nowS ? ts : nowS;
        this.disabled = !(this.timer[0xD] & 8);
        this.timer[0xD] &= 0xC;
        this.alarm[0xD] = (this.alarm[0xD] & 0xC) | 1;
        this.free0[0xD] = (this.free0[0xD] & 0xC) | 2;
        this.free1[0xD] = (this.free1[0xD] & 0xC) | 3;
    }

    save() {
        this.latch();
        return {
            reg: this.reg, regs: Array.from(this.regs), disabled: this.disabled, last: this.last,
            timer: Array.from(this.timer), alarm: Array.from(this.alarm),
            free0: Array.from(this.free0), free1: Array.from(this.free1),
        };
    }

    load(d) {
        d = d || {};
        this.reg = num(d.reg, 0) & 0xFF;
        this.regs.fill(0);
        if (Array.isArray(d.regs)) for (let i = 0; i < 8 && i < d.regs.length; i++) this.regs[i] = d.regs[i] & 0xF;
        else this.regs.fill(0);
        this.disabled = !!d.disabled;
        this.last = num(d.last, Math.floor(this.mmu.now() / 1000)); // unix seconds of the last latch
        const fill = (a, src, id) => {
            a.fill(0);
            if (Array.isArray(src)) for (let i = 0; i < 16 && i < src.length; i++) a[i] = src[i] & 0xF;
            else a[0xD] = id;
        };
        fill(this.timer, d.timer, 0); fill(this.alarm, d.alarm, 1);
        fill(this.free0, d.free0, 2); fill(this.free1, d.free1, 3);
    }
}

/** Mapper object for cartridge type byte `type`, or null (handled by the MMU itself). */
export function createMapper(type, mmu) {
    switch (type) {
        case 0x20: return new MBC6(mmu);
        case 0x22: return new MBC7(mmu);
        case 0xFD: return new TAMA5(mmu);
        case 0xFF: return new HuC1(mmu);
        case 0xFE: return new HuC3(mmu);
        case 0xFC: return new PocketCamera(mmu);
        case 0x0B: case 0x0C: case 0x0D: return new MMM01(mmu);
        default: return null;
    }
}

/** mmu.mbcType values for the mappers above (for logs and savestates). */
export const MAPPER_MBC_TYPE = { 0x20: 6, 0xFD: 0xC5, 0x22: 7, 0xFF: 0xC1, 0xFE: 0xC3, 0xFC: 0xCA, 0x0B: 0x0B, 0x0C: 0x0B, 0x0D: 0x0B };
