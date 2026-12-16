// Default DMG look (green LCD). Swap by editing this table or calling ppu.setDmgColors().
// Index = shade 0 (lightest) .. 3 (darkest).
export const DEFAULT_DMG_COLORS = [
    [224, 248, 208],
    [136, 192, 112],
    [52, 104, 86],
    [8, 24, 32]
];

// Packed pixel format for the Uint32Array view on the RGBA framebuffer.
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
function pack(r, g, b) {
    return LITTLE_ENDIAN
        ? (((255 << 24) | (b << 16) | (g << 8) | r) >>> 0)
        : (((r << 24) | (g << 16) | (b << 8) | 255) >>> 0);
}
// 15-bit BGR555 -> packed pixel (x*255/31 scaling)
function pack555(v) {
    const r = ((v & 0x1F) * 255 / 31) | 0;
    const g = (((v >> 5) & 0x1F) * 255 / 31) | 0;
    const b = (((v >> 10) & 0x1F) * 255 / 31) | 0;
    return pack(r, g, b);
}

// ---- SGB / colour: CGB colour correction ----------------------------------
// 15-bit BGR555 -> packed pixel lookup tables, one per mode (built once, 32768 entries), so a
// palette write costs one table read. 'raw' is the plain x*255/31 scaling above (the PPU
// default; tests and the ROM runner rely on it). The others mix the channels like Gambatte
// (R = 13r+2g+b, G = 3g+b, B = 3r+2g+11b, normalised so white stays 255) and then apply a
// gamma ratio (LCD gamma / display gamma): 'cgb' is the plain Gambatte CGB LCD look
// (washed-out, slightly shifted colours). Rows sum to 1: white stays white, black black.
// 'gba': the Game Boy Advance screen as SameBoy converts colours for its AGB model (display.c
// GB_convert_rgb15, `model > GB_MODEL_CGB_E`, default mode MODERN_BALANCED): every 5-bit channel through
// the AGB curve (scale_channel_with_curve_agb), then green mixed with blue as ((g^1.6 * 5 + b^1.6) / 6)^(1/1.6)
// (gamma 1.6 of the modes below REDUCE_CONTRAST; the CGB weights are 3:1).
export const COLOR_CORRECTION_MODES = ['raw', 'cgb', 'gba'];
const CC_PARAMS = {
    cgb: { gIn: 2.2, gOut: 2.2, m: [13 / 16, 2 / 16, 1 / 16, 0, 12 / 16, 4 / 16, 3 / 16, 2 / 16, 11 / 16] },
};
const AGB_CURVE = [0, 3, 8, 14, 20, 26, 33, 40, 47, 54, 62, 70, 78, 86, 94, 103, 112, 120, 129, 138, 147, 157, 166, 176, 185, 195, 205, 215, 225, 235, 245, 255];
function agb555(v) {
    const r = AGB_CURVE[v & 0x1F], g = AGB_CURVE[(v >> 5) & 0x1F], b = AGB_CURVE[(v >> 10) & 0x1F];
    const mix = (x) => Math.pow(x / 255, 1.6);
    return pack(r, g === b ? g : Math.round(Math.pow((mix(g) * 5 + mix(b)) / 6, 1 / 1.6) * 255), b);
}
const colorLuts = {};
export function colorLut(mode) {
    if (!CC_PARAMS[mode] && mode !== 'gba') mode = 'raw';
    if (colorLuts[mode]) return colorLuts[mode];
    const lut = new Uint32Array(32768);
    const p = CC_PARAMS[mode];
    if (mode === 'gba') {
        for (let v = 0; v < 32768; v++) lut[v] = agb555(v);
    } else if (!p) {
        for (let v = 0; v < 32768; v++) lut[v] = pack555(v);
    } else {
        const m = p.m, k = p.gIn / p.gOut;
        const enc = (x) => Math.round(Math.pow(x < 0 ? 0 : (x > 1 ? 1 : x), k) * 255);
        for (let v = 0; v < 32768; v++) {
            const r = (v & 0x1F) / 31, g = ((v >> 5) & 0x1F) / 31, b = ((v >> 10) & 0x1F) / 31;
            lut[v] = pack(enc(m[0] * r + m[1] * g + m[2] * b), enc(m[3] * r + m[4] * g + m[5] * b), enc(m[6] * r + m[7] * g + m[8] * b));
        }
    }
    return (colorLuts[mode] = lut);
}
// ---- end SGB / colour ------------------------------------------------------

// CGB OBJ palette RAM at power-on: measured hardware dump (Gambatte libgambatte/src/initstate.cpp
// cgbObjpDump); see reset().
const CGB_OBJP_POWER_ON = new Uint8Array([
    0x00, 0x00, 0xF2, 0xAB, 0x61, 0xC2, 0xD9, 0xBA, 0x88, 0x6E, 0xDD, 0x63, 0x28, 0x27, 0xFB, 0x9F,
    0x35, 0x42, 0xD6, 0xD4, 0x50, 0x48, 0x57, 0x5E, 0x23, 0x3E, 0x3D, 0xCA, 0x71, 0x21, 0x37, 0xC0,
    0xC6, 0xB3, 0xFB, 0xF9, 0x08, 0x00, 0x8D, 0x29, 0xA3, 0x20, 0xDB, 0x87, 0x62, 0x05, 0x5D, 0xD4,
    0x0E, 0x08, 0xFE, 0xAF, 0x20, 0x02, 0xD7, 0xFF, 0x07, 0x6A, 0x55, 0xEC, 0x83, 0x40, 0x0B, 0x77
]);

const SGB_FREEZE_TIMEOUT_FRAMES = 300; // safety: release a never-cancelled FREEZE

// ---- Line timing (dots = T-cycles at single speed) ----------------------
// Every visible line is 456 dots: mode 2 (80) + mode 3 (variable) + mode 0 (376 - mode 3).
//
// Two renderers, selected by ppu.accuracy:
//  'accurate' (default): every visible line is produced by one dot-stepped state machine.
//    Mode 2 runs the OAM scan entry by entry (2 dots per entry, scanTo), mode 3 is the BG/window
//    fetcher + BG FIFO + object fetch model (beginSlow/runLine) from its first dot, and mode 3
//    ends when that model has pushed its last pixel (m3End): its length is emergent, not taken
//    from a formula. The machine is run lazily up to the current dot whenever the PPU is
//    stepped (the CPU steps it before every VRAM/OAM/IO access) and before every register
//    write, so the result is the same as stepping it one dot at a time.
//  'fast': the previous renderer, kept unchanged for comparison. Mode 3 length follows Pan
//    Docs "Mode 3 length": 172 + SCX%8 + 6 if the window is drawn on the line + the per-OBJ
//    penalty (6..11 dots, see computeMode3Len), capped at 289, and the line is drawn in one go
//    (renderRange). The first pixel-affecting register write during a line's pixel transfer
//    switches that line to the dot model, which replays the line from its first dot and then
//    follows the writes; LCDC/SCX/WX writes re-derive the mode-3 length from the model.
// Both agree exactly when nothing changes during a line (see tests/ppu.test.mjs).
// VARIABLE_MODE3 (fast mode only): false gives the old fixed 172/204 split (e.g. to bisect a
// timing regression).
export const VARIABLE_MODE3 = true;
const LINE_DOTS = 456;
// ---- The line timeline (SameBoy Core/display.c, mapped to this core) ----------------------
// Origin L of a line: its mode-2 interrupt (SameBoy display state 6, which also writes LY).
// SameBoy accesses the bus at the start of an M-cycle and this core at its end, so a SameBoy
// event e dots after its state 6 is the same as one here e dots after L. Relative to L:
//   0      LY = n, mode-2 STAT request (line 0: source at +1, interrupt at +2), LY=LYC compares no line (lines 1-143)
//   +1     STAT reads mode 2, LY=LYC compares n (state 7)
//   +1+2i  OAM entry i read (CGB; DMG one entry later: add_object_from_index after the sleep)
//   +81    STAT reads mode 3 (end of the 40 x 2-dot scan); the fetcher starts 5 dots later
//   end-1  STAT reads mode 0 in the dot of the last pixel (single speed; double speed: at end)
//   end    mode-0 STAT request (state 22), end + 2: HBlank DMA requested (state 33)
//   456    next line. Lines 144-153 start 3 dots earlier (V = L - 3, see vbDue).
// After LCD on (DMG; CGB one dot earlier: no display state 23) the first line shows mode 0
// until W + 79, then mode 3, and line 1's L is at W + 452.
const MODE2_DOTS = 81;
const M2_LAG = 1;              // STAT mode 2 / LY=LYC of the new line, dots after L
const SCAN_DMG = 3, SCAN_CGB = 1; // first OAM entry read, dots after L
const VB_EARLY = 3;            // lines 144-153 begin this many dots before their L
const VB_CMP_CLR = VB_EARLY;   // lines 144-152: the previous line compares with LYC until here (dots from V, see vbLine)
// LCD-on line: mode 3 starts this many dots after the write, on both models. SameBoy display.c:
// DMG 79; its CGB skips display state 23 and gives 78. Gambatte has no model difference here:
// PPU::setLcdc starts the line at the write (lyCounter.reset(0, cc), line 1's mode-2 interrupt
// at cc + 452 as here, LCD_ON_HB_ADJ) and getStat shows mode 3 once lineCycles >= 77 and
// !inactivePeriodAfterDisplayEnable(cc + 1), SpriteMapper enableDisplay: lu_ = cc + 80 + 1, the
// same on the DMG and the CGB (M3Start's cgb dot is inside the line, not in this point). So the
// CGB takes the DMG's 79 (78 breaks 250 cases: Mealybug ppu 41, gambatte enable_display 24,
// scx_during_m3 60, ...; 80 breaks 313). Open: Gambatte's STAT point itself is cc + 80, a dot
// after the SameBoy DMG value used here.
const LCD_ON_M3 = 79;
const LCD_ON_HB_ADJ = -2;      // LCD-on line: its HBlank is this much shorter (L(1) = W + 452)
// WY written: the PPU compares WY with LY at its next check point, every 8 dots on a grid that
// starts at LCD on (SameBoy GB_display_run, wy_check_scheduled: 8 - ((modulo + 2) & 7) on DMG,
// + 0 on CGB, + 6 in double speed). With L(1) = W + 452 those points are L + WY_GRID_* + 8k.
const WY_GRID_DMG = 2, WY_GRID_CGB = 4, WY_GRID_2X = 2;
// WY written in mode 3: the window can start on this line from this many dots after the write
// (wyAt; a WY write reaches the PPU at cc, phase 0). Gambatte LCD::wyChange: the WY = LY test
// of plotPixel uses wy2, a copy of WY made after update(cc + 2) on the DMG and by the oneshot
// event memevent_oneshot_updatewy2 at cc + 6 - ds on the CGB (LCD::update runs the PPU up to an
// event's time before the event, so a PPU dot due at that very time still sees the old wy2).
// First dot that sees the new WY: DMG cc + 3, CGB cc + 7; double speed (cc in half dots, PPU
// dots every 2 cc) the first dot after cc + 5 half dots, which is cc/2 + 3 dots for either
// half-dot phase of the write. The window check of the line model (runLine) sees a CGB WY write
// one dot earlier than Gambatte's plotPixel at xpos = WX: CGB 7 - 1 = 6, double speed 3 - 1 = 2.
// The DMG takes cc + 2 here plus its window check lag in runLine (wyLag = 1, see runLine), i.e.
// Gambatte's cc + 3 exactly. Gambatte window/arg/
// late_wy_FFto2_ly2_* (WX 0/7/$0F, SCX 0-5; WY2_2X 1 or 3 breaks _scx5_ds_2 / _ds_1).
const WY2_DMG = 2, WY2_CGB = 6, WY2_2X = 2;
// End-of-line window check, dots before the next L: a window enable (LCDC bit 5) that reaches
// the PPU before this point triggers the window for the next line when LY = WY (winEnableCheck).
// Gambatte ppu.cpp M2_LyNon0::f0 sets weMaster |= window enabled && LY = WY at line cycle 450
// (weMasterCheckPriorToLyIncLineCycle), 2 dots before the next line's mode-2 interrupt (line
// cycle 452 = the next L). PPU::update(cc) runs an event due at t <= cc before the write of cc
// is applied, so the write counts if it is applied at a cc' < L - 2, where LCD::lcdcChange
// applies it at cc' = cc on the DMG, cc + 2 on the CGB (setLcdc(data, cc + 2); double speed:
// 2 cc = 1 dot). Here the write reaches the PPU at cc + the LCDC write phase (writePhase: DMG
// -2 + PIPE_WP = -1, CGB 0 + PIPE_WP = 1, double speed -2 + 2 * PIPE_WP = 0 T). Before L - 2:
// DMG cc < L - 2, i.e. here < L - 3; CGB cc + 2 < L - 2, here (cc + 1) < L - 3; double speed
// cc + 1 dot < L - 2, here (cc) < L - 3. So 3 in all three cases (Gambatte window/
// late_enable_afterVblank_*: 2 or 4 break 1-2 of them). wyWrite uses the same point for WY
// written in HBlank: LCD::wyChange applies WY at cc + 1 + cgb, phase 0 here, which gives 3 on
// the DMG and in double speed as well (window/arg/late_wy_*: 4 breaks 6 of them); CGB single
// speed would give 4, see the CGB rule in wyWrite.
const WIN_EOL = 3, WIN_EOL_2X = 3;
// LY=LYC interrupt, single speed: requested this many dots after the comparison that raises the STAT line
// (SameBoy state 7 compares at L + 1; Gambatte LycIrq schedules the request at line cycle -2 of the
// line, two dots after its mode-2 interrupt at -4, i.e. at L + 2; gbmicrotest lyc1_int_if_edge_c,
// Gambatte ly0/lycint152_lyc0irq_ifw_1). The comparison itself (STAT flag, line) stays at L + 1, as in
// Gambatte an LYC write in the last cycles before the request no longer changes it. Double speed: none
// (with 1 or 2 T-cycles, Gambatte double-speed cases fail).
const LYC_IRQ_LAG = 1;
// LYC write that makes LY=LYC rise, CGB single speed: the interrupt is requested this many dots after
// the write reaches the PPU (Gambatte LCD::lycRegChange: cgb && !ds -> memevent_oneshot_statirq at
// cc + 5; the write is at cc there and at cc + 1 here, WP_CGB). DMG and double speed: at once
// (flagIrq). Gambatte lycEnable/lyc_ff45_trigger_delay_2 (DMG out0, CGB out2).
const LYC_W_IRQ_LAG = 4;
// Mode-2 interrupt of line 0 and of line 144, dots after the STAT line rises (line 0: L + 1 via
// the mode-2 source's last dot; line 144: V + 2 as LY becomes 144, SameBoy state 26). Gambatte
// video.cpp: mode2_irq_line_cycle_ly0 = 456 - 2 (line 0 at L + 2), and doMode2IrqEvent flags line
// 144 at mode2_irq_line_cycle = 456 - 4 like lines 1-143 (L = V + 3). Both models, both speeds.
// The CPU only sees the difference when the LCD is offset by a speed switch (Gambatte
// lcd_offset/offset1/3_lyc99int_m2irq_count_*: reads of IF one dot before / after these requests)
// and in lyc153int_m2irq_ifw_1, late_retrigger_ds_1, window late_enable_afterVblank_ds_lcdoffset1_2.
// The STAT line itself (and what a STAT read or write sees) is unchanged.
// CGB VRAM open at the start of mode 3 (dots; see m3Open)
const VRAM_OPEN_CGB = 2, VRAM_OPEN_CGB_2X = 1;
const M2_IRQ_LAG_LY0 = 1;
const M2_IRQ_LAG_144 = 1;
const HDMA_AFTER_IRQ = 1;     // HBlank DMA request, dots after the mode-0 request (SameBoy states 22 -> 33: 2 dots after STAT mode 0)
// Pixel-pipeline write phase: a CPU write to a register the fetcher / pixel mixer reads (LCDC
// bits other than the LCD enable, palettes, WX; SCX/SCY see SCROLL_LEAD) reaches the line model
// PIPE_WP dots (2 T-cycles in double speed) after the phase of WP_* / prePhase (SameBoy's
// conflict maps). FITTED: 0 fails 253 cases (Mealybug ppu, gambatte bgtiledata/bgtilemap/
// scx_during_m3/scy/window/dmgpalette_during_m3, AGE m3-bg-*). Measured against Gambatte instead
// of SameBoy the same writes are uniform: SCX, SCY and the LCDC fetcher bits (maps, tile data,
// window enable) reach the line model one dot before Gambatte's LCD applies them on the DMG,
// the CGB and in double speed alike (DMG LCDC -2 + 1 = -1 vs lcdcChange at cc; CGB 0 + 1 vs
// cc + 2; double speed -2 T + 2 T = 0 vs cc + 2 cc = 1 dot), i.e. the line model fetches one dot
// ahead of Gambatte's tile reads (see SCROLL_LEAD); WX, read by the window check rather than the
// fetcher, lands at Gambatte's own wxChange point (DMG 0 + 1 vs cc + 1, CGB 1 + 1 vs cc + 2,
// double speed 0 + 2 T vs cc + 2 cc). A derivation needs the dot of Gambatte's tile reads
// (Tile::f0..f5, doFullTiles) on this timeline; with that, PIPE_WP and SCROLL_LEAD would follow.
const PIPE_WP = 1;
// SCX and SCY: a write reaches the line model SCROLL_LEAD dots before Gambatte's LCD::scxChange /
// scyChange apply it (update(cc + 2 * cgb): DMG cc, CGB cc + 2 cc = 2 dots single speed, 1 dot
// double speed). FITTED (the same one dot as the LCDC fetcher bits above, see PIPE_WP). This
// replaces SameBoy's maps for them (DMG SCY READ_NEW -1 and SCX -2, CGB READ_OLD, CGB double
// speed SCY READ_OLD and SCX -2), which needed PIPE_WP on top and two exceptions: DMG SCY at -2
// instead of -1 (Mealybug m3_scy_change@dmg, scy_during_m3_spx08/0A@dmg) and no PIPE_WP for SCY in
// double speed (the 15 gambatte scy/scy_during_m3*_ds_*). Phases (T-cycles): DMG -1, CGB 1,
// double speed 0, the values those exceptions had arrived at.
const SCROLL_LEAD = 1;
const SPD_SHIFT = 1;
const C153 = 4;
const L153 = 7;
const KVB = 4;
const C153D = 4;
const LYDD = 1;
const WOFF = 2;
const WD = 2;
const M2W = 1;
const M2WD = 5;
const W0D = 5;
const W0S = 3;
// WY written just after the line-start window check (lineStart, at L, LY = WY) takes its trigger
// back if the write reaches the PPU less than this many dots after L (double speed W1D, CGB W1S,
// DMG W1S_DMG). Gambatte ppu.cpp M2_LyNon0::f1 makes that check (weMaster |= LY + 1 == WY) at
// line cycle 454 (weMasterCheckAfterLyIncLineCycle) = L + 2 dots, and LCD::wyChange applies WY
// at cc + 1 + cgb (update first, so an event due at that cc runs with the old WY): the write
// counts if cc + 1 + cgb < L + 2. A WY write reaches the PPU here at cc (writePhase0: phase 0).
// DMG: cc < L + 1, i.e. in the dot of L: 1. CGB single speed: cc < L, already before our check:
// 0. Double speed (cc in half dots, L + 2 dots = L + 4 cc): cc + 2 < L + 4, i.e. cc < L + 1 dot:
// 1. Gambatte window/arg late_wy_1toFF_2, late_wy_2toFF_2 (DMG out0, CGB out3) need the DMG take
// back (0 breaks both; 2 and 3 pass too: writes land on a 4-dot grid).
const W1D = 1;
const W1S = 0;
const W1S_DMG = 1;
const WEOLD = 1;
const WEOLS = 1;
const OAMB = 1;
// CGB palette data lock (see palBlocked), dots after STAT shows mode 3 / mode 0. Gambatte
// video.cpp cgbpAccessible: locked from line cycle 80 - double speed (STAT mode 3 from 77, so
// 3 dots, double speed 2) to m0Time + 2 CPU cycles (STAT mode 0 from m0Time - 2: 4 CPU cycles,
// i.e. 4 dots, double speed 2).
const PB3 = 3, PB3D = 2;
const PB0 = 4, PB0D = 2;
// Post-boot PPU phase (no boot ROM run): the dots the PPU has run since LCD on, at PC = $0100,
// on the timeline of this core (SameBoy event e = this core's e + 4, see above). DMG: the boot
// ROM hands over in line 153, 396 dots in (Gambatte initstate / gbmicrotest poweron_*, "57..60
// dots before line 0's OAM scan"); CGB: in line 144, 164 dots in (Gambatte initstate, CGB).
const BOOT_DOTS_DMG = 153 * 456 + 396 + 4;
const BOOT_DOTS_CGB = 144 * 456 + 164 + 4;
const MODE3_MIN = 172;
const MODE3_MAX = 289;
const FRAME_DOTS = 70224;
// ---- Mode 3 dot model (see runLine) ----------------------------------------
// A dot-accurate model of the BG/window fetcher, the BG FIFO, object fetches and the pixel
// output, run lazily up to the current dot. In 'accurate' mode it draws every line; in 'fast'
// mode only lines with a pixel-affecting register write during mode 3 (see the header above).
// Dot numbers below are in units of this.cycles during mode 3. A CPU write reaches the model
// at the T-cycle given by writePhase() (the CPU brings the PPU to exactly that T-cycle first,
// see CPU.syncPpu), so the model needs no per-register write latency of its own.
// First real BG tile enters the FIFO at this dot; a dummy tile (8 discarded pixels) at
// PX0 - 8; then SCX%8 more pixels are discarded, so pixel x is output at dot PX0 + SCX%8 + x
// plus stalls. STAT reports mode 0 from the dot in which the last (160th) pixel is pushed
// (SameBoy Core/display.c: mode 0 is entered in the same dot as position_in_line reaches
// 160, in single speed), i.e. END_LAG = 1 between that dot and `end` (the dot after it).
// With the 172-dot minimum mode 3 (Pan Docs "Mode 3 length") that fixes PX0 = 172 - 160 + 1.
// (Before the CPU wrote PPU registers at their own phase this was 15, with every write
// latency 2 dots larger to compensate.)
const END_LAG = 1;
const PX0 = MODE3_MIN - 160 + END_LAG;
// DMG window start state (Gambatte PPUPriv::winDrawState, see w166S): the line's window decision
// (M3Start::f0, line cycle 83: win_draw_start and window enabled -> window drawn from the first
// tile) is taken at dot W3_START - 1 of mode 3; an LCDC write applied up to that dot (cycles <
// W3_START) is still "before mode 3". Gambatte window/on_screen/wxA6_late_we_reenable_2/3 (writes
// at dot 2 / 6 either side) and window/late_disable_* (the WX = n window start check is
// 4 + SCX % 8 + 1 + n dots after it: DMG M3Start::f1 spin + nextCall(1)) fix it at 4.
const W3_START = 5;
// Cost of a window start (Gambatte StartWindowDraw::f0..f5): the fetcher restarts, FETCH_DOTS dots without output.
const WIN_START_DOTS = 6;
// (Lines with an object fetch no longer end early: the former measured OBJ_END_EARLY = 3 of
// single speed was the old line start's offset; with the SameBoy line timeline it is 0.)
// Accurate mode: mode 3 can only end once the model is within this many dots of its last pixel
// (bounds the look-ahead in m3End).
const END_WINDOW = END_LAG;
// The line is completed (drawn, window line counter advanced) this many dots into mode 0, so
// writes during the last pixels (up to END_LAG + 3 dots after mode 0 started) still count.
const LINE_TAIL = 8;
// BG fetcher: tile map read, tile data low and high read this many dots after the FIFO
// was (re)filled; the fetched tile can be pushed FETCH_DOTS dots after the fetch started.
const F_MAP = 0, F_LO = 2, F_HI = 4, FETCH_DOTS = 6;
const CGB_DATA_LATE = 1; // CGB: tile data reads one dot later
// Object fetch: tile data low/high read when this many stall dots are left.
const OBJ_LO_AT = 2, OBJ_HI_AT = 0;
const CGB_OBJ_LO_AT = 3; // CGB: low byte read a dot earlier (m3_lcdc_obj_size_change_scx)
// CPU write phases of the PPU registers (see writePhase): T-cycles relative to the end of the
// writing M-cycle (the CPU's T_WRITE), from SameBoy Core/sm83_cpu.c cycle_write() and its
// dmg/cgb/cgb_double conflict maps: GB_CONFLICT_READ_OLD 0, READ_NEW -1, WRITE_CPU +1,
// SCX_DMG_AND_CGB_DOUBLE -2, PALETTE_DMG -2 (old | new for one T-cycle, then new),
// PALETTE_CGB -2 on CGB-D/E and -1 on CGB-C and older, DMG_LCDC -2, WX_DMG 0 (with the
// "WX just changed" dot, see runLine), LCDC_CGB 0, LCDC_CGB_DOUBLE -2.
const WP_DMG = new Int8Array(0x30);       // indexed by addr - 0xFF40 (FF40-FF6F)
const WP_CGB = new Int8Array(0x30);
const WP_CGB_2X = new Int8Array(0x30);
WP_DMG[0x00] = -2;                                                  // LCDC (SCX, SCY: see SCROLL_LEAD)
// DMG LCDC fetcher bits at -2 (+ PIPE_WP), not SameBoy's DMG_LCDC -1: Gambatte lcdcChange applies
// them at cc, so this is Gambatte's point less one dot as for SCX/SCY (see PIPE_WP, prePhase).
WP_DMG[0x07] = WP_DMG[0x08] = WP_DMG[0x09] = -2;                    // BGP, OBP0, OBP1
WP_CGB[0x07] = WP_CGB[0x08] = WP_CGB[0x09] = -2;                    // (CGB-C: -1, see writePhase)
WP_CGB[0x0B] = 1; WP_CGB[0x05] = 1;                                 // WX, LYC
// Two-step writes (a first value at one T-cycle, the written value at a later one; see
// prePhase/preWrite, done by CPU.wr): STAT_DMG (the DMG "STAT write" bug: STAT is $FF for one
// T-cycle), DMG_LCDC (BG_EN / OBJ_EN one T-cycle after the other bits; LCDC then has phase -1),
// LCDC_CGB_DOUBLE (BG_EN and the LCD enable 2 T-cycles after the other bits). Not modelled
// from those maps: STAT_CGB(_DOUBLE) (see prePhase) and the TILE_SEL glitch windows of
// LCDC_CGB(_DOUBLE) (the CGB TILE_SEL rule in lmFetch stands in).
WP_CGB_2X[0x00] = -2;                                               // LCDC
// prePhase(): no first step.
export const NO_PRE = 99;
// Bit-reversed bytes (horizontal flip of a tile row)
const REV8 = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
    let r = 0;
    for (let b = 0; b < 8; b++) if (i & (1 << b)) r |= 0x80 >> b;
    REV8[i] = r;
}

function newLineModel() {
    return {
        slow: false,   // current line rendered by the dot model
        dot: 0,        // next dot to simulate
        lx: 0,         // X of the next pixel popped from the BG FIFO (< 0: discarded)
        fifoN: 0,      // pixels left in the BG FIFO (one tile)
        p: 0,          // dot at which the FIFO was last (re)filled / the fetcher restarted
        stage: 0,      // fetcher: 0 = map read due, 1 = low, 2 = high, 3 = tile ready
        lo: 0, hi: 0, attr: 0,                  // tile in the FIFO
        fTile: 0, fAttr: 0, fLo: 0, fHi: 0, fRow: 0, fWin: false, // tile being fetched
        stall: 0,      // dots left of an object fetch stall
        sprPend: -1,   // object being fetched
        oLo: 0, oHi: 0, // its tile data
        sprIdx: 0,     // next object in X order
        tileUsed: false, x0Used: false, drawn: false,
        outLcdc: 0,    // LCDC in the dot last run (prevLcdc of the next one)
        prevLcdc: 0,   // LCDC in the previous dot
        win: false,    // fetcher in window mode
        winX: 0, bgX: 0, winCount: 0,
        winLx: 0,      // X at which the window was last activated
        wxDot: -1,     // dot from which a WX written during this line applies
        win0: false,   // window enabled in LCDC when mode 3 started
        insZero: false, // DMG window glitch pixel pending
        // CGB: window in its first fetch, and the BG state when it started (see runLine)
        winPre: false, svLo: 0, svHi: 0, svAttr: 0, svN: 0, svStage: 0, svP: 0, svBgX: 0,
        svFLo: 0, svFHi: 0, svFAttr: 0, svFRow: 0, svFTile: 0, svUsed: false,
        end: -1,       // dot after the last pixel
        hold: 0,       // DMG: dots left of a window start that was cancelled in its first dot (output paused)
        e166: false,   // DMG WX = 166: the window start check of this line (xpos 166) has been made
        g166: -1, g166Seen: false, // early mode-0 source (CGB WX = 166, objects at X 167): its dot, taken (see step)
        scyNow: 0, scyPrev: 0, // SCY in the current / previous dot
        scxNow: 0, scxPrev: 0, // SCX in the current / previous dot
        // accurate mode: `end` / `drawn` as found by a look-ahead of m3End (-1: none). Valid
        // until the next pixel-affecting register write (m3Sync clears it).
        pEnd: -1, pDrawn: false,
        ord: new Uint8Array(10),     // objects in X order (index into spO/spX/spRow)
        oCol: new Uint8Array(176),   // object pixels by X + 8: colour 1..3 (0 = none)
        oAttr: new Uint8Array(176),  // palette base | 0x80 behind BG
        oIdx: new Uint8Array(176),   // OAM offset (CGB priority)
    };
}
// Scratch copy of the line model for timing look-ahead (m3End, predictMode3Len): runLine runs
// on it with dry = true, which only touches its scalar fields (its typed arrays are shared
// with the real model and only read). Module-level: never part of a PPU's state.
const DRY = newLineModel();
const BIG = 0x7FFFFFFF;
// DRY <- m (every scalar field; Object.assign is several times slower here)
function lmToDry(m) {
    const d = DRY;
    d.slow = m.slow; d.dot = m.dot; d.lx = m.lx; d.fifoN = m.fifoN; d.p = m.p; d.stage = m.stage;
    d.lo = m.lo; d.hi = m.hi; d.attr = m.attr;
    d.fTile = m.fTile; d.fAttr = m.fAttr; d.fLo = m.fLo; d.fHi = m.fHi; d.fRow = m.fRow; d.fWin = m.fWin;
    d.stall = m.stall; d.sprPend = m.sprPend; d.oLo = m.oLo; d.oHi = m.oHi; d.sprIdx = m.sprIdx;
    d.tileUsed = m.tileUsed; d.x0Used = m.x0Used; d.drawn = m.drawn;
    d.outLcdc = m.outLcdc; d.prevLcdc = m.prevLcdc;
    d.win = m.win; d.winX = m.winX; d.bgX = m.bgX; d.winCount = m.winCount; d.winLx = m.winLx;
    d.hold = m.hold; d.e166 = m.e166; d.wxDot = m.wxDot; d.win0 = m.win0; d.insZero = m.insZero; d.end = m.end;
    d.winPre = m.winPre; d.svLo = m.svLo; d.svHi = m.svHi; d.svAttr = m.svAttr; d.svN = m.svN;
    d.svStage = m.svStage; d.svP = m.svP; d.svBgX = m.svBgX; d.svFLo = m.svFLo; d.svFHi = m.svFHi;
    d.svFAttr = m.svFAttr; d.svFRow = m.svFRow; d.svFTile = m.svFTile; d.svUsed = m.svUsed;
    d.scyNow = m.scyNow; d.scyPrev = m.scyPrev; d.scxNow = m.scxNow; d.scxPrev = m.scxPrev; d.pEnd = m.pEnd; d.pDrawn = m.pDrawn;
    d.ord = m.ord; d.oCol = m.oCol; d.oAttr = m.oAttr; d.oIdx = m.oIdx;
    return d;
}
// OAM bug: row accessed by the OAM scan = (dots into mode 2) / 4 + this (see PPU.oamBug).
// The CPU calls in at the end of its M-cycle, so the first M-cycle of mode 2 shows
// cycles 0..3 -> row 1 (row 0 is never corrupted); blargg oam_bug 4/5 pin this down.
const OAM_BUG_ROW_OFFSET = 1;

export class PPU {
    constructor(mmu) {
        this.mmu = mmu;

        // Registers
        this.lcdc = 0;
        this.stat = 0;
        this.scy = 0;
        this.scx = 0;
        this.ly = 0;
        this.lyc = 0;
        this.bgp = 0;
        this.obp0 = 0;
        this.obp1 = 0;
        this.wy = 0;
        this.wx = 0;
        this.windowLine = 0;
        this.windowEnableLatch = false;

        // CGB Palettes (64 bytes each = 8 palettes x 4 colours x 2 bytes)
        this.cgbBgPal = new Uint8Array(64);
        this.cgbObjPal = new Uint8Array(64);
        this.bgpi = 0; // FF68
        this.obpi = 0; // FF6A

        // Framebuffer: ImageData in the browser, plain RGBA buffer elsewhere (Node tests)
        if (typeof ImageData !== 'undefined') {
            this.frameBuffer = new ImageData(160, 144);
        } else {
            this.frameBuffer = { width: 160, height: 144, data: new Uint8ClampedArray(160 * 144 * 4) };
        }
        this.pix32 = new Uint32Array(this.frameBuffer.data.buffer);
        this.canvas = (typeof document !== 'undefined') ? document.getElementById('screen') : null;
        this.ctx = this.canvas ? this.canvas.getContext('2d') : null;

        this.mode = 2;
        this.cycles = 0;
        this.halfT = 0; this.dsLast = undefined;        // CGB double speed: a CPU T-cycle (half a dot) not yet run (see tick())
        this.stallLock = 0;    // speed-switch stall: 0 none, 1 no VRAM/OAM access, 2 no OAM (see speedStall)
        this.lineBlack = false; // current line's pixels are black (stallLock 1 when its mode 3 began)
        this.frameComplete = false;
        this.statLine = false; // STAT interrupt line (for rising-edge detection)
        this.initTimeline();

        // DMG shades -> RGB (single place to change the look)
        this.colors = DEFAULT_DMG_COLORS.map(c => c.slice());

        // Precomputed packed palettes
        this.colors32 = new Uint32Array(4);
        this.dmgBg32 = new Uint32Array(4);
        this.dmgObj32 = new Uint32Array(8);   // [0..3]=OBP0, [4..7]=OBP1
        this.cgbBg32 = new Uint32Array(32);
        this.cgbObj32 = new Uint32Array(32);

        // Per-line scratch (preallocated)
        this.bgIdx = new Uint8Array(160);     // BG colour index 0..3
        this.bgPrio = new Uint8Array(160);    // CGB BG-attribute priority
        this.sprDone = new Uint8Array(160);   // pixel already claimed by a sprite
        // Sprites selected by the OAM scan of the current line (OAM index order)
        this.spCount = 0;
        this.spO = new Uint8Array(10);        // OAM byte offset (index * 4)
        this.spX = new Int16Array(10);        // screen X of leftmost pixel
        this.spRow = new Uint8Array(10);      // unflipped row within the object (0..15)
        this.spOrder = new Uint8Array(10);    // priority order, winner first
        this.spH16 = false;                   // object height at scan time
        this.penOrder = new Uint8Array(10);   // scratch for computeMode3Len
        this.penSeen = new Int16Array(11);
        this.eCnt = new Int8Array(40); this.eY = new Uint8Array(40); this.eX = new Uint8Array(40); this.eBig = new Uint8Array(40);
        this.szHist = []; this.szHist0 = 0;

        // Line state
        this.lineScx7 = 0;         // SCX & 7 latched at the start of mode 3
        this.selGlitch = 0;        // CGB TILE_SEL glitch data latch (see lmFetch)
        this.hdmaDue = false;      // CGB: this HBlank's DMA block has not been started yet
        this.lm = newLineModel();  // mode 3 dot model (lines with mid-mode-3 writes)
        // CPU-CGB hardware revision modelled by the dot model: 'D' (default, also stands for E) or
        // 'C'. Revision C re-reads SCY for each tile data fetch (see lmFetch), like the DMG.
        // A hardware property: kept across reset(), saved in states (older states: 'D').
        this.cgbRevision = 'D';
        this.linePending = false;  // mode 3 over, line not completed yet (see LINE_TAIL)
        this.mode3Len = MODE3_MIN; // length of the current line's mode 3
        this.winTriggered = false; // window drawn on the current line
        this.lyCmp = -2;           // line compared with LYC if not LY (see updateLycFlag)
        this.skipFrame = false;    // first frame after LCD on: not shown (blankFirstFrame)
        this.lcdOnLine = false;    // first line after LCD turn-on (pseudo mode 0)
        this.m3First = false;      // mode 3 of the LCD-on line (see m3Open)
        // Renderer: 'accurate' (dot-stepped state machine for every line) or 'fast' (whole-line
        // renderer, see the header). Host setting: saved in states for reference, not restored
        // by load(). Change it between frames (a switch in mid-line may leave that one line with
        // the other renderer's timing).
        this.accuracy = 'accurate';
        this.scanIdx = 0;          // accurate: next OAM entry the mode-2 scan looks at (40 = done)
        this.busY = 0; this.busX = 0; // mode-2 bus: Y/X of the last OAM entry the scan read

        // SGB State
        this.sgbMask = 0; // 0=Cancel, 1=Freeze, 2=Black, 3=Color0
        this.sgbFreezeFrames = 0;
        this.sgbPalettes = new Uint16Array(2048); // 4KB system palette memory (PAL_TRN)
        this.sgbPalettesLoaded = false;
        this.sgbPal = new Uint16Array(16);        // 4 palettes x 4 colours, BGR555
        this.sgbColorEnabled = false;
        // SGB / colour (host-side, not saved): CGB colour LUT (see colorLut) and the SGB output
        // hook. While sgbOut is set (an active SGB, see js/sgb.js) the line renderers write
        // shade indices 0..3 into sgbOut.shades instead of RGBA, and sgbOut.frameDone() turns
        // them into colours per 8x8 cell when the frame is finished.
        this.lut = colorLut('raw');
        this.sgbOut = null;

        this.rebuildAllPalettes();
    }

    // Post-boot reset. handOver: also run the PPU to where the boot ROM hands over (the machine's
    // reset; without it, unit tests start at line 0's mode 2). cold: see coldReset (the machine
    // passes it; the boot ROM path ignores handOver).
    reset(cold = false, handOver = false) {
        this.setSgbOutput(null); // an SGB game before this one; SGB.reset attaches it again if needed
        if (this.mmu.bootRomActive) { this.coldReset(); return; }
        this.lcdc = 0x91;
        this.scy = 0;
        this.scx = 0;
        this.ly = 0;
        this.lyc = 0;
        this.bgp = 0xFC; // post-boot value
        // The boot ROMs never write OBP0/OBP1: they keep their power-on value, FF on DMG/SGB and
        // 00 on CGB/AGB (wilbertpol boot_hwio-G/-C, gbmicrotest poweron_obp0/obp1_000).
        this.obp0 = this.obp1 = this.mmu.cgbHardware ? 0x00 : 0xFF;
        this.updateDmgPalette(1); this.updateDmgPalette(2);
        this.wy = 0;
        this.wx = 0;
        this.windowLine = 0;
        this.windowEnableLatch = false;
        this.frameComplete = false;

        // CGB boot ROM in DMG-compatibility mode has already loaded 8 BG and 16 OBJ palette bytes
        // (auto-increment on), leaving the index registers at 0x88 / 0x90.
        const compat = !!this.mmu.cgbHardware && !this.mmu.cgbMode;
        this.bgpi = compat ? 0x88 : 0;
        this.obpi = compat ? 0x90 : 0;
        this.mmu.opri = compat ? 1 : 0; // compat mode: DMG-style object priority

        // CGB palettes start as a grayscale fallback (compat mode)
        const grey = [0x7FFF, 0x56B5, 0x294A, 0x0000];
        for (let i = 0; i < 8; i++) {
            for (let c = 0; c < 4; c++) {
                this.cgbBgPal[i * 8 + c * 2] = grey[c] & 0xFF;
                this.cgbBgPal[i * 8 + c * 2 + 1] = grey[c] >> 8;
                this.cgbObjPal[i * 8 + c * 2] = grey[c] & 0xFF;
                this.cgbObjPal[i * 8 + c * 2 + 1] = grey[c] >> 8;
            }
        }

        // A CGB game on a CGB: the boot ROM only loads OBJ palette RAM for DMG-compatibility games, so
        // it keeps the content it powers up with: a measured hardware power-on dump (Gambatte
        // libgambatte/src/initstate.cpp cgbObjpDump, its initial CGB OBJ palette state). Visible in
        // Gambatte scx_during_m3_spx2*, scx_attrib_during_m3_spx2_ds: the only sprite pixel on screen
        // (OAM X = 2 -> x 0, colour 2 of OBJ palette 0 = $4261) is that stored value, not the grey ramp.
        if (this.mmu.cgbHardware && this.mmu.cgbMode) this.cgbObjPal.set(CGB_OBJP_POWER_ON);

        // SGB state
        this.sgbMask = 0;
        this.sgbFreezeFrames = 0;
        this.sgbPalettes.fill(0);
        this.sgbPalettesLoaded = false;
        this.sgbPal.fill(0);
        this.sgbColorEnabled = false;

        this.cycles = 0;
        this.halfT = 0; this.dsLast = undefined;
        this.stallLock = 0;
        this.lineBlack = false;
        this.mode = 2;
        this.mode3Len = MODE3_MIN;
        this.lineScx7 = 0;
        this.selGlitch = 0;
        this.hdmaDue = false;
        this.lm.slow = false;
        this.linePending = false;
        this.winTriggered = false;
        this.lyCmp = -2; this.skipFrame = false;
        this.lcdOnLine = false; this.m3First = false;
        this.spCount = 0;
        this.scanIdx = 0;
        this.stat = 0x80 | 2;       // writable bits clear, mode 2
        this.statLine = false;
        this.initTimeline();
        // Not modelled yet: the DMG boot ROM hands over in line 153 (LY already 0), 57..60 dots
        // before line 0's OAM scan (gbmicrotest poweron_*: all 61 PPU ones pass there, none at 56
        // or 61). Starting there passes ~36 more suite ROMs but fails 8 gbmicrotest
        // hblank_int_scx{1,2,5,6}_if_d/_nops_a, which then show the DMG mode-0 interrupt 2 dots
        // late for SCX = 1, 2, 5, 6 (see the report); so the PPU still starts at line 0's mode 2.
        this.updateLycFlag();
        this.updateStatLine(false);

        this.rebuildAllPalettes();
        this.bootVram();
        if (handOver) this.runBootPhase();

        // Blank screen (light shade of the DMG palette)
        this.pix32.fill(pack(0x9b, 0xbc, 0x0f));
        if (this.ctx) this.renderFrame();
    }

    // Power-on state for a run through a user-supplied boot ROM (mmu.bootRomActive): LCD off,
    // LY=0, every register 0. CGB palette RAM: BG white (7FFF), OBJ unspecified on hardware, so
    // FF here. VRAM/OAM are cleared by MMU.startBoot().
    coldReset() {
        this.lcdc = 0; this.scy = 0; this.scx = 0; this.ly = 0; this.lyc = 0;
        this.bgp = 0; this.obp0 = 0; this.obp1 = 0; this.wy = 0; this.wx = 0;
        this.windowLine = 0;
        this.windowEnableLatch = false;
        this.frameComplete = false;
        this.bgpi = 0; this.obpi = 0;
        this.mmu.opri = 0;
        for (let i = 0; i < 64; i += 2) { this.cgbBgPal[i] = 0xFF; this.cgbBgPal[i + 1] = 0x7F; }
        this.cgbObjPal.fill(0xFF);

        this.sgbMask = 0;
        this.sgbFreezeFrames = 0;
        this.sgbPalettes.fill(0);
        this.sgbPalettesLoaded = false;
        this.sgbPal.fill(0);
        this.sgbColorEnabled = false;

        // As after writing LCDC with the LCD turned off (see writeByte)
        this.cycles = 0;
        this.halfT = 0; this.dsLast = undefined;
        this.stallLock = 0;
        this.lineBlack = false;
        this.mode = 0;
        this.mode3Len = MODE3_MIN;
        this.lineScx7 = 0;
        this.selGlitch = 0;
        this.hdmaDue = false;
        this.lm.slow = false;
        this.linePending = false;
        this.winTriggered = false;
        this.lyCmp = -2; this.skipFrame = false;
        this.lcdOnLine = false; this.m3First = false;
        this.spCount = 0;
        this.scanIdx = 0;
        this.stat = 0x80;
        this.statLine = false;
        this.initTimeline();
        this.updateLycFlag();
        this.updateStatLine(false);

        this.rebuildAllPalettes();
        this.pix32.fill(pack(0x9b, 0xbc, 0x0f));
        if (this.ctx) this.renderFrame();
    }

    // VRAM as the boot ROM leaves it (the boot ROM itself is not run): the ® tile ($8190,
    // tile $19; on DMG and CGB) and, on DMG, the logo decompressed from the cartridge header
    // into tiles 1-24 plus its tile map. Only done for a cartridge that carries the logo.
    // Post-boot reset: run the PPU from LCD on to where the boot ROM hands over (BOOT_DOTS_*),
    // without interrupts reaching IF (the boot ROM leaves IF as the reset path sets it).
    runBootPhase() {
        if (this.sgbOut) return; // SGB boot ROM: hand-over phase not known
        const iff = this.mmu.io[0x0F], acc = this.accuracy;
        this.accuracy = 'fast';
        // AGB: its boot ROM hands over one M-cycle later (Gambatte initstate: videoCycles + agb * 4)
        const io = this.mmu.ioHandler, agb = this.mmu.cgbHardware && !!(io && io.cpu && io.cpu.gbaMode);
        this.step(this.mmu.cgbHardware ? BOOT_DOTS_CGB + (agb ? 4 : 0) : BOOT_DOTS_DMG);
        this.accuracy = acc;
        this.lm.slow = false;
        this.mmu.io[0x0F] = iff;
        this.frameComplete = false;
    }

    bootVram() {
        const rom = this.mmu.rom, vram = this.mmu.vram;
        if (!rom || rom.length < 0x150 || rom[0x104] !== 0xCE || rom[0x105] !== 0xED || !vram) return;
        const reg = [0x3C, 0x42, 0xB9, 0xA5, 0xB9, 0xA5, 0x42, 0x3C];
        for (let r = 0; r < 8; r++) { vram[0x190 + r * 2] = reg[r]; vram[0x191 + r * 2] = 0; }
        if (this.mmu.cgbHardware) return;
        const dbl = (n) => { let v = 0; for (let b = 0; b < 4; b++) if (n & (1 << b)) v |= 3 << (b * 2); return v; };
        let a = 0x10;
        for (let i = 0; i < 48; i++) {
            const v = rom[0x104 + i];
            for (const n of [v >> 4, v & 15]) {
                for (let k = 0; k < 2; k++) { vram[a] = dbl(n); vram[a + 1] = 0; a += 2; }
            }
        }
        for (let i = 0; i < 12; i++) { vram[0x1904 + i] = i + 1; vram[0x1924 + i] = i + 13; }
        vram[0x1910] = 0x19;
    }

    // ---- Palette caches ------------------------------------------------

    setDmgColors(colors) {
        this.colors = colors.map(c => c.slice());
        this.rebuildDmgPalettes();
    }

    // SGB / colour: CGB colour correction mode ('raw', 'cgb', 'gba'; see colorLut).
    setColorCorrection(mode) {
        this.lut = colorLut(mode);
        this.rebuildAllPalettes();
    }

    // SGB / colour: attach (out = { shades: Uint32Array(160*144), frameDone() }) or detach (null)
    // the SGB output stage. Only an active SGB attaches it; otherwise nothing changes.
    setSgbOutput(out) {
        if (out === this.sgbOut) return;
        this.sgbOut = out || null;
        this.pix32 = out ? out.shades : new Uint32Array(this.frameBuffer.data.buffer);
        this.rebuildDmgPalettes();
    }

    rebuildAllPalettes() {
        this.rebuildDmgPalettes();
        const lut = this.lut;
        for (let i = 0; i < 32; i++) {
            this.cgbBg32[i] = lut[(this.cgbBgPal[i * 2] | (this.cgbBgPal[i * 2 + 1] << 8)) & 0x7FFF];
            this.cgbObj32[i] = lut[(this.cgbObjPal[i * 2] | (this.cgbObjPal[i * 2 + 1] << 8)) & 0x7FFF];
        }
    }

    rebuildDmgPalettes() {
        for (let s = 0; s < 4; s++) {
            if (this.sgbOut) {
                this.colors32[s] = s; // SGB: shade index, coloured by sgbOut.frameDone()
            } else if (this.sgbColorEnabled) {
                this.colors32[s] = pack555(this.sgbPal[s]);
            } else {
                const c = this.colors[s];
                this.colors32[s] = pack(c[0], c[1], c[2]);
            }
        }
        this.updateDmgPalette(0);
        this.updateDmgPalette(1);
        this.updateDmgPalette(2);
    }

    // which: 0=BGP 1=OBP0 2=OBP1
    updateDmgPalette(which) {
        const reg = which === 0 ? this.bgp : (which === 1 ? this.obp0 : this.obp1);
        const dst = which === 0 ? this.dmgBg32 : this.dmgObj32;
        const off = which === 2 ? 4 : 0;
        for (let i = 0; i < 4; i++) dst[off + i] = this.colors32[(reg >> (i * 2)) & 3];
    }

    updateCgbEntry(isObj, byteIdx) {
        const pal = isObj ? this.cgbObjPal : this.cgbBgPal;
        const i = byteIdx >> 1;
        (isObj ? this.cgbObj32 : this.cgbBg32)[i] = this.lut[(pal[i * 2] | (pal[i * 2 + 1] << 8)) & 0x7FFF];
    }

    // ---- Registers ------------------------------------------------------

    readByte(addr) {
        switch (addr) {
            case 0xFF40: return this.lcdc;
            case 0xFF41:
                // First dot of a line (L): the mode bits already read 0 (state 6: STAT &= ~3),
                // mode 2 follows at L + 1; on CGB line 0 keeps mode 1 for that dot (SameBoy), except on
                // CGB-C in single speed, which reads mode 0 there like the DMG (AGE stat-mode, Gambatte
                // ly0/lycint152_ly0stat); CGB-E and double speed read mode 1.
                if (this.m2a && this.mode === 2 && (this.lcdc & 0x80))
                    return (this.stat & ~0x03) | (this.ly === 0 && this.mmu.cgbHardware && (this.cgbRevision !== 'C' || this.dsNow()) ? 0x81 : 0x80);
                return this.stat | 0x80;
            case 0xFF42: return this.scy;
            case 0xFF43: return this.scx;
            case 0xFF44: return this.lyRead();
            case 0xFF45: return this.lyc;
            case 0xFF47: return this.bgp;
            case 0xFF48: return this.obp0;
            case 0xFF49: return this.obp1;
            case 0xFF4A: return this.wy;
            case 0xFF4B: return this.wx;

            case 0xFF68: return this.bgpi;
            case 0xFF69: return this.palBlocked() ? 0xFF : this.cgbBgPal[this.bgpi & 0x3F];
            case 0xFF6A: return this.obpi;
            case 0xFF6B: return this.palBlocked() ? 0xFF : this.cgbObjPal[this.obpi & 0x3F];
        }
        return 0xFF;
    }

    // LY read. CGB: LY changes bit by bit, so a read in the dots just before the change returns the old
    // AND the new value (LY & (LY + 1)). Measured against AGE lcd-align-ly (its expected rows "glitch:
    // LY & (LY + 1)"; SameBoy has no such glitch, it changes LY with one write). On this timeline (L = the
    // start of the next line on the 456-dot grid; the LY register of lines 1-143 changes at L, that of
    // lines 144-153 at V + 2 = L - 1): the glitch covers the reads at L - 1 (CGB-D/E in single speed, all
    // models in double speed) and at L - 2 and L - 1 (CGB-B/C in single speed); L - 3 reads the old, L the
    // new value (lines 144-153: V + 3 - w .. V + 2). Not on the DMG (no data).
    lyRead() {
        const ly = this.ly;
        if (!this.mmu.cgbHardware || !(this.lcdc & 0x80)) return ly;
        const w = !this.dsNow() && this.cgbRevision === 'C' ? 2 : 1;
        if (this.inV) {
            const c = this.cycles;
            return (c >= 3 - w && c <= 2 && this.vstep <= 1) ? ((this.vline - 1) & this.vline) : ly;
        }
        if (this.mode === 0 && !this.lcdOnLine && ly < 143) {
            const rem = LINE_DOTS - MODE2_DOTS - this.mode3Len + this.hbAdj - this.cycles; // dots to L
            if (rem >= 1 && rem <= w) return ly & (ly + 1);
        }
        return ly;
    }

    // At the start of lines 1-153 (see lineStart / vbLine) the PPU compares no line with LYC (SameBoy display.c:
    // ly_for_comparison = -1 for the first dots of every line but line 0). DMG and CGB up to
    // revision C then clear the LY=LYC flag; CGB-D/E keep its last value (SameBoy
    // GB_STAT_update: the flag is only updated while ly_for_comparison != -1 or on <= CGB-C;
    // wilbertpol ly_lyc_144-C).
    // Double speed, lines 1-143: the flag of the old line stays readable through the dot of L (Gambatte getStat:
    // lycCmp.timeToNextLy > 2 with getLycCmpLy's 2 + 2 * ds offset keeps it to G - 6 T = L + 2 T, our compare;
    // single speed it ends at L). lycint_lycflag_ds_3, ly0 lycint152_lyc0flag_ds_3, enable_display
    // frame0/1_m2stat_count_ds_1.
    lycClearsEarly() {
        return (!this.mmu.cgbHardware || this.cgbRevision === 'C') && !(this.dsNow() && !this.inV);
    }

    // CPU access to OAM is blocked during the OAM scan and pixel transfer, and from the
    // moment LY changes at the end of HBlank (next line's OAM scan is about to start).
    oamBlocked() {
        if (!(this.lcdc & 0x80)) return false;
        const m = this.mode;
        if (m === 3) return true;
        const cgb = this.mmu.cgbHardware;
        // From L (SameBoy state 6: oam_read_blocked) to mode 0. Not modelled yet: SameBoy keeps it open at L on
        // CGB-B/C in double speed (!cgb_double_speed || model >= CGB_D); that fixes AGE oam-read-dmgC-cgbBC and
        // Gambatte oam_access/preread_ds_1 but fails preread_ds_lcdoffset1_2 until the speed-switch shift is in.
        if (m === 2) return !(OAMB && this.m2a && cgb && this.cgbRevision === 'C' && this.dsNow() && !this.halfT);
        // Single speed, CGB-D/E: the end of mode 3 sets oam_read_blocked = (model >= CGB_D), so OAM
        // stays blocked for the first mode-0 dot, until the HBlank request (state 22). DMG, CGB-B/C
        // and double speed (no such step) open it with STAT's mode 0.
        return m === 0 && this.m0a && cgb && this.cgbRevision !== 'C';
    }

    // CPU access to VRAM is blocked during pixel transfer, and in the last M-cycle of the
    // OAM scan (not on the first line after LCD on, which has no OAM scan).
    vramBlocked() {
        if (!(this.lcdc & 0x80)) return false;
        const m = this.mode;
        if (m === 3) return !this.m3Open();
        // SameBoy display.c, OAM entry 37 (L + 77): vram_read_blocked = !GB_is_cgb. Only the DMG
        // blocks VRAM in the last 4 dots of the OAM scan; the CGB blocks it as mode 3 starts.
        return m === 2 && !this.mmu.cgbHardware && this.cycles >= MODE2_DOTS - 4;
    }

    // LCD-on line, CGB in single speed: VRAM (read and write) stays open for the first 5 dots of
    // mode 3 (SameBoy display states 37/38: vram_*_blocked = cgb_double_speed as STAT shows mode 3,
    // true 2 + 3 dots later; the DMG and double speed block at once).
    // Other lines, CGB: VRAM (read and write) stays open for the first VRAM_OPEN_CGB dots of mode 3
    // (Gambatte vramReadable / vramWritable: lineCycles + ds < 79, i.e. up to G + 79 = L + 83 single
    // speed, L + 82 double speed). Gambatte vram_m3/preread/prewrite_lcdoffset2_1 and _ds_lcdoffset1_1,
    // dma/hdma_late_enable_lcdoffset3_1 (the CPU access lands one or two dots into mode 3 only when
    // the LCD is offset by a speed switch).
    m3Open() {
        if (!this.mmu.cgbHardware) return false;
        if (!this.m3First) return this.cycles < (this.dsNow() ? VRAM_OPEN_CGB_2X : VRAM_OPEN_CGB);
        return this.cycles < 5 && !this.dsNow();
    }

    // Writes are blocked slightly later than reads: OAM writes during the OAM scan except its
    // last M-cycle (DMG; the CGB blocks it too) and during pixel transfer; VRAM writes during pixel
    // transfer only.
    oamWriteBlocked() {
        if (!(this.lcdc & 0x80)) return false;
        const m = this.mode;
        // LCD-on line: SameBoy sets oam_write_blocked 2 dots before STAT shows mode 3 (display
        // states 2/34: MODE2_LENGTH - 4 dots after the LCD start, then a 2-dot sleep).
        if (this.lcdOnLine && m === 0) return this.cycles >= LCD_ON_M3 - 2;
        // DMG: oam_write_blocked is only set by display state 7 (L + 1); at L itself (state 6, STAT already
        // 0) a write still lands (gbmicrotest oam_write_l0_e, mooneye lcdon_write_timing-GS). The CGB blocks
        // from state 35, 2 dots before L (not changed here).
        if (m === 2 && this.m2a && !this.mmu.cgbHardware) return false;
        // The open last M-cycle of the scan is DMG only: Gambatte video.cpp oamWritable opens mode 2
        // at line cycle 76 for !cgb alone (oam_access/midwrite_2: DMG out1, CGB out0).
        return m === 3 || (m === 2 && (this.cycles < MODE2_DOTS - 4 || this.mmu.cgbHardware));
    }

    vramWriteBlocked() {
        return this.mode === 3 && (this.lcdc & 0x80) !== 0 && !this.m3Open();
    }

    // ---- DMG OAM corruption bug (Pan Docs "OAM Corruption Bug") ----------
    // Called by the CPU (at the end of the M-cycle) for an access to FE00-FEFF or a 16-bit
    // INC/DEC of a value in that range. During the OAM scan the PPU reads one 8-byte row of
    // OAM per M-cycle; a CPU access in the same M-cycle corrupts that row. OAM has a 16-bit
    // data bus, but the patterns are bitwise, so each word is handled as two bytes.
    // kind: 0 = write, 1 = read, 2 = read during increment/decrement.
    oamBug(kind) {
        if (this.mode !== 2 || !(this.lcdc & 0x80) || this.mmu.cgbMode || this.mmu.cgbHardware) return;
        // SameBoy: accessed_oam_row = (index & ~1) * 4 + 8 once entry `index` was read (L + 3 + 2i)
        if (this.cycles < SCAN_DMG) return;
        const row = ((this.cycles - SCAN_DMG) >> 2) + OAM_BUG_ROW_OFFSET;
        if (row < 1 || row > 19) return; // row 0 (objects 0 and 1) is never corrupted
        const oam = this.mmu.oam;
        const r = row << 3, p = r - 8;
        if (kind === 0) {
            for (let i = 0; i < 2; i++) { // first word: ((a ^ c) & (b ^ c)) ^ c
                const a = oam[r + i], b = oam[p + i], c = oam[p + 4 + i];
                oam[r + i] = ((a ^ c) & (b ^ c)) ^ c;
            }
            for (let i = 2; i < 8; i++) oam[r + i] = oam[p + i];
            return;
        }
        if (kind === 2 && row >= 4 && row < 19) {
            // The preceding row's first word is glitched, then that row is copied both to
            // the accessed row and to the row two before it.
            const pp = r - 16;
            for (let i = 0; i < 2; i++) { // (b & (a | c | d)) | (a & c & d)
                const a = oam[pp + i], b = oam[p + i], c = oam[r + i], d = oam[p + 4 + i];
                oam[p + i] = (b & (a | c | d)) | (a & c & d);
            }
            for (let i = 0; i < 8; i++) oam[r + i] = oam[pp + i] = oam[p + i];
        }
        // Read corruption: first word b | (a & c) (also lands in the preceding row),
        // last three words copied from the preceding row.
        for (let i = 0; i < 2; i++) {
            const a = oam[r + i], b = oam[p + i], c = oam[p + 4 + i];
            oam[r + i] = oam[p + i] = b | (a & c);
        }
        for (let i = 2; i < 8; i++) oam[r + i] = oam[p + i];
    }

    // T-cycle at which the PPU sees a CPU write to `addr`, relative to the end of the writing
    // M-cycle (the CPU's T_WRITE), in CPU T-cycles; the CPU brings the PPU to that T-cycle
    // before calling writeByte() (CPU.syncPpu).
    // LCD on/off (LCDC bit 7) is not moved: SameBoy changes the enable bit one T-cycle after
    // the -2 of DMG_LCDC and then delays a DMG LCD start by one more dot (display state 23),
    // CGB LCDC_CGB(_DOUBLE) change it at 0: in all cases the LCD switches at the end of the
    // M-cycle. Likewise BG_EN in double speed (LCDC_CGB_DOUBLE keeps it for 2 T-cycles).
    writePhase(addr, val) {
        const i = addr - 0xFF40;
        if (i < 0 || i >= 0x30) return 0;
        if (i === 1 || i === 4 || i === 5 || i === 0x0A || (i === 0 && ((val ^ this.lcdc) & 0x80))) return this.writePhase0(addr, val);
        const ds = this.dsNow();
        if (i === 2 || i === 3) return (this.mmu.cgbHardware ? 2 : 0) - (ds ? 2 : 1) * SCROLL_LEAD; // SCY, SCX
        return this.writePhase0(addr, val) + (ds ? 2 : 1) * PIPE_WP;
    }

    writePhase0(addr, val) {
        const i = addr - 0xFF40;
        const mmu = this.mmu;
        if (i === 1) return (this.mmu.cgbHardware && this.statPre(val) !== null) ? 1 : 0; // STAT: both steps at 0 (DMG: see prePhase)
        let d;
        if (!mmu.cgbHardware) d = i === 0 && ((val ^ this.lcdc) & 0x03) ? -1 : WP_DMG[i]; // LCDC: see prePhase
        else {
            const io = mmu.ioHandler;
            if (io && io.doubleSpeed) {
                d = WP_CGB_2X[i];
                if (i === 0 && ((val ^ this.lcdc) & 0x81)) d = 0;
                return d;
            }
            d = WP_CGB[i];
            if (d === -2 && this.cgbRevision === 'C') d = -1;
        }
        if (i === 0 && ((val ^ this.lcdc) & 0x80)) d = 0;
        return d;
    }

    // Two-step writes (SameBoy sm83_cpu.c cycle_write): the phase (as in writePhase) at which a
    // first value (preWrite) reaches the PPU before the written value does at writePhase(), or
    // NO_PRE. Only STAT and LCDC have one; CPU.wr asks for FF40/FF41 only.
    //  STAT, DMG (GB_CONFLICT_STAT_DMG; Pan Docs "Spurious STAT interrupts"): STAT is $FF first,
    //    so every source feeding the line now (irqSources) or LY=LYC requests an interrupt,
    //    then the written value, both at the same T-cycle (phase 0): Gambatte memory.cpp FF41 ->
    //    LCD::lcdstatChange(data, cc) runs the events due by cc, then takes the $FF effect
    //    (statChangeTriggersStatIrqDmg(old, cc): the request of a source or LY=LYC match the old
    //    value did not feed) and statReg_ = data at the one cc, so no PPU event ever sees STAT as
    //    $FF. (SameBoy keeps $FF for one T-cycle and writes the value at +1; a PPU event in that
    //    T-cycle then sees $FF: with +1, 11 Gambatte DMG cases fail, among them m0enable
    //    lycdisable_ff41_2, m2enable late_m1disable_ly0_2, lycEnable lyc0_m1disable_2.)
    //  LCDC, CGB double speed (LCDC_CGB_DOUBLE): at -2 with the old BG_EN and LCD enable bits,
    //    at 0 with the new ones (only a two-step write if both kinds of bits change).
    //  LCDC, DMG (DMG_LCDC): at -2 with the old BG_EN and OBJ_EN (see preWrite for the cases in
    //    which they switch off at once), at -1 the written value; the fetcher's bits (maps,
    //    TILE_SEL, OBJ size, window enable) change at -2. This replaces the earlier model of the
    //    same timing (all of LCDC at -2, pixel mixer one dot late) with SameBoy's two steps, with
    //    one difference: SameBoy's first step ORs in the new BG_EN (BG switched on at -2, off at
    //    -1); here BG_EN is switched on at -1 too, as Mealybug m3_lcdc_bg_en_change@dmg
    //    requires (with the OR, the first pixel of every switched-on span differs: 232 pixels).
    //    SameBoy has its fetcher bits at -1: with -1 here m3_lcdc_tile_sel_change,
    //    _bg_map_change, _win_map_change, _obj_size_change(_scx), _tile_sel_win_change and
    //    _win_en_change_multiple_wx fail on DMG. Against Gambatte (lcdcChange: DMG setLcdc at cc)
    //    -2 + PIPE_WP is its point less one dot, the same lead as SCX and SCY (see PIPE_WP,
    //    SCROLL_LEAD), so the offset is uniform there.
    // Not taken from SameBoy: STAT_CGB (old LYC-enable bit for one T-cycle, the value at +1) and
    // STAT_CGB_DOUBLE (old mode-0 enable bit for one T-cycle). With the SameBoy STAT line model
    // (irqSources) they still lose Gambatte cases: single speed 6 miscmstatirq
    // lycstatwirq_trigger_m0_*_08_40 (the one-T-cycle drop of the line when the mode-0 source
    // hands over to LY=LYC is not seen on hardware), double speed 1 m1 case; so CGB STAT is
    // written in one step at 0.
    prePhase(addr, val) {
        const mmu = this.mmu;
        if (addr === 0xFF41) {
            return mmu.cgbHardware ? (this.statPre(val) !== null ? 0 : NO_PRE) : 0;
        }
        if (addr === 0xFF40 && !mmu.cgbHardware) {
            const x = val ^ this.lcdc;
            return (x & 0x03) && !(x & 0x80) ? -2 + PIPE_WP : NO_PRE;
        }
        if (addr === 0xFF40 && mmu.cgbHardware) {
            const io = mmu.ioHandler, x = val ^ this.lcdc;
            if (io && io.doubleSpeed && (x & 0x81) && (x & 0x7E)) return -2 + 2 * PIPE_WP;
        }
        return NO_PRE;
    }

    // CGB single speed, STAT write that clears the LY=LYC enable (SameBoy GB_CONFLICT_STAT_CGB: for
    // one T-cycle STAT holds the new value with the old LYC-enable bit, the written value follows a
    // T-cycle later): the first step (returned here) at the write's phase, the second at +1, where
    // it can only lower the STAT line (see FF41). Gambatte lycEnable ff41_disable_2,
    // lyc0_ff41_disable_2, m2enable lyc0_late_m2enable_lycdisable_2 (LY=LYC compared in the T-cycle
    // after the write). Setting the bit is one step: SameBoy's first step would drop the line for a
    // T-cycle when the mode-0 source hands over to LY=LYC, which hardware does not show (Gambatte
    // miscmstatirq lycstatwirq_trigger_m0_*_08_40). Double speed (STAT_CGB_DOUBLE, old mode-0 enable
    // for a T-cycle): no Gambatte case changes either way, not modelled. Returns null: one step.
    statPre(val) {
        if (!this.mmu.cgbHardware || this.dsNow() || !(this.stat & ~val & 0x40)) return null;
        return val | 0x40;
    }

    // First step of a two-step write (see prePhase), at its phase.
    preWrite(addr, val) {
        if (addr === 0xFF41 && this.mmu.cgbHardware) { this.writeByte(0xFF41, this.statPre(val)); this.statLate = 1; return; }
        if (addr === 0xFF41) {
            // DMG: STAT reads as $FF for this T-cycle, so every source feeding the line now
            // (irqSources) and LY=LYC request an interrupt. From L to L + 1 (state 7) with the HBlank but not the OAM interrupt enabled the
            // value is ~$20 instead (SameBoy STAT_DMG: "the OAM interrupt seems to be blocked by
            // HBlank interrupts in that case").
            const hack = this.mode === 2 && this.m2a && (this.stat & 0x28) === 0x08;
            // In the dot of L (lines 1-143) with the HBlank interrupt enabled before the write, the $FF step
            // requests nothing: Gambatte statChangeTriggersStatIrqDmg, after the line's m0 event (the m2 event
            // at the write's cc is processed first): !(old & m0irqen) && ... miscmstatirq
            // lycstatwirq_trigger_m0_late_ly44_lyc44_08_40_4 (DMG: the LY=LYC source of the old line).
            const hb = this.mode === 2 && this.m2a && this.ly !== 0 && (this.stat & 0x08) !== 0;
            this.stat |= hack ? 0x58 : 0x78;
            if (!(this.lcdc & 0x80)) { this.updateStatLine(true); return; } // LCD off: frozen LY=LYC flag
            const line = (this.irqSources() & (hack ? 0x18 : 0x38)) !== 0 || this.lycLine;
            if (line && !this.statLine && !hb) this.raise(2);
            this.statLine = this.statLine || line;
        } else if (addr === 0xFF40 && !this.mmu.cgbHardware) {
            // DMG: the fetcher's bits now, BG_EN and OBJ_EN (read by the pixel mixer) a T-cycle
            // later - except that switching them off already reaches the first visible pixel
            // (m3_lcdc_bg_en_change, m3_lcdc_obj_en_change; SameBoy: OBJ_EN at position 0), and
            // OBJ_EN off during an object fetch aborts it now (SameBoy: during_object_fetch).
            let old = this.lcdc;
            const m = this.lm;
            if (this.inPx() && (old & 0x80)) {
                this.m3Sync();
                if (m.lx === 0) old &= val | ~0x03;
                if (!(val & 0x02) && m.stall > 0) old &= ~0x02;
            }
            this.writeByte(0xFF40, (val & ~0x03) | (old & 0x03));
        } else if (addr === 0xFF40) {
            this.writeByte(0xFF40, (val & ~0x81) | (this.lcdc & 0x81));
        }
    }

    // Registers that affect pixels call m3Sync() (via inPx()) BEFORE the new value is applied
    // during pixel transfer, so the dot model has drawn the line up to "now" with the old value.
    //
    // Timing: with the CPU bus attached (cpu.attachBus), the CPU advances the PPU before every
    // VRAM/OAM/IO access - for a write to one of these registers to the T-cycle writePhase()
    // gives - so `this.cycles` is the exact dot of the write. Without a bus (callers stepping
    // the PPU per instruction, or writing directly), it is wherever the caller left the PPU.
    writeByte(addr, val) {
        switch (addr) {
            case 0xFF40: {
                const m3 = this.inPx() && val !== this.lcdc && (this.lcdc & 0x80) !== 0;
                if (m3) {
                    this.m3Sync();
                    // DMG: switching objects off during an object fetch aborts it; pixel output
                    // resumes at once and the object is not drawn (m3_lcdc_obj_en_change_variant).
                    const m = this.lm;
                    if (m.stall > 0 && !this.mmu.cgbHardware && (this.lcdc & 0x02) && !(val & 0x02)) {
                        m.stall = 0;
                        m.sprPend = -1;
                    }
                }
                if (this.linePending && !(val & 0x80)) this.flushLine(); // LCD off: complete the line
                if (((val ^ this.lcdc) & 0x04) && (this.lcdc & 0x80) && this.accuracy !== 'fast' && (this.mode === 2 || (this.mode === 3 && this.cycles < 8))) this.objSizeEdge(val);
                const wasOn = (this.lcdc & 0x80) !== 0;
                const winOn = (val & ~this.lcdc & 0x20) !== 0;
                // DMG window start state (see w166S): Gambatte PPU::setLcdc.
                if (wasOn && (val & 0x80) && ((val ^ this.lcdc) & 0x20) && !this.mmu.cgbHardware) {
                    const before = this.mode === 3 && this.w166Pend && this.cycles < W3_START; // M3Start not reached
                    if (!before) this.w166Settle();
                    const on = (val & 0x20) !== 0;
                    if (!on) {
                        if (this.w166S === 2 || this.mode !== 3 || before) this.w166S &= 1;
                    } else if (this.w166S === 1) { this.w166S = 3; this.windowLine++; }
                    if (before) { // the line's window decision depends on this write: start the line over
                        const carry = (this.w166S & 1) !== 0 && on;
                        if (carry !== this.wx166) {
                            this.wx166 = carry;
                            this.beginSlow();
                            this.lm.pEnd = -1;
                            this.runLine(this.cycles, false);
                        }
                    }
                }
                this.lcdc = val;
                if (winOn && wasOn) this.winEnableCheck();
                const isOn = (val & 0x80) !== 0;
                if (m3 && isOn) this.m3Retime();
                if (wasOn && !isOn) {
                    this.lm.slow = false; // the partly drawn line stays as it is
                    if (this.skipFrame) this.blankLine(); // unless it is not shown at all
                    // LCD off: LY=0, mode 0. this.cycles now paces blank frames. The LY=LYC
                    // flag keeps its last value (no comparisons while off; mooneye
                    // stat_lyc_onoff), and so does the STAT line it drives (updateStatLine).
                    this.ly = 0;
                    this.cycles = 0;
                    this.mode = 0;
                    this.stat &= ~0x03;
                    this.windowLine = 0;
                    this.windowEnableLatch = false;
                    this.lyCmp = -2;
                    this.initTimeline();
                    this.updateStatLine(false);
                    this.skipFrame = false;
                    this.lcdOnLine = false;
                } else if (!wasOn && isOn) {
                    // LCD on: line 0 starts without OAM scan, reported as mode 0 (no mode-2 or
                    // mode-0 STAT source on this pseudo mode 0) until mode 3 (see LCD_ON_M3_*).
                    this.cycles = 0;
                    this.hdmaDue = false;
                    this.windowLine = 0;
                    this.windowEnableLatch = (this.wy === 0);
                    this.lyCmp = -2;
                    this.initTimeline();
                    this.hbAdj = LCD_ON_HB_ADJ;
                    this.lcdOnLine = true;
                    this.m3First = false;
                    this.wx166 = false;
                    this.skipFrame = true;
                    this.mode3Len = MODE3_MIN;
                    this.lm.slow = false;
                    this.enter(0, 0);
                }
                break;
            }
            case 0xFF41:
                // CGB: a write less than 2 cycles before VBlank does not count for line 144's
                // requests (see irqSources and vbStep): the OAM source keeps its old enable bit,
                // and the line as it was before the write blocks the VBlank-time OAM request.
                if (this.inV && this.vline === 144 && this.vstep <= 2 && this.mmu.cgbHardware) {
                    const io = this.mmu.ioHandler;
                    const late = this.cycles >= this.vbDue2() - (io && io.doubleSpeed ? 1 : 2);
                    this.m2v144 = !late || (this.stat & val & 0x20) !== 0;
                    if (late) this.hold144 = this.hold144 || this.statLine;
                    // ... and the HBlank enable keeps its old value for the line until VBlank (doM1Event
                    // blocks with the old statReg_; statChangeTriggersM0LycOrM1StatIrqCgb: no HBlank-enable
                    // request in that window). m1 ly143_late_m0enable_2, m1irq_m0disable_2.
                    if (late && this.k144 < 0) this.k144 = this.stat & 0x28;
                }
                // CGB: enabling the LY=LYC source just before a comparison that ends the current match
                // does not request an interrupt (Gambatte LCD::statChangeTriggersStatIrqCgb: lycperiod
                // needs lycCmp.timeToNextLy > 2).
                // Gambatte's comparison point is a dot after ours (see FF45): timeToNextLy <= 2 cc is
                // our last dot in single speed and nothing in double speed.
                if (this.mmu.cgbHardware && this.lycLine && (val & ~this.stat & 0x40) && !this.dsNow()) {
                    const n = this.nextCmp();
                    if (n !== null && n.line !== this.lyc && n.dots <= 1 - this.statLate) this.lycLine = false;
                }
                // CGB: HBlank enable cleared just before the mode-0 source rises: that rise still sees it
                // (Gambatte MStatIrqEvent::statRegChange: statReg_ is only replaced if cc + 2 * cgb < the next
                // event; doM0Event ORs both). A CGB STAT write reaches the PPU at cc (writePhase0). The m0 irq
                // is our mode-0 request, m0Lag() after toM0's point (single speed 1 dot, double speed 0),
                // so: single speed cc + 2 >= len + 1, i.e. len - now <= 1 dot; double speed cc + 2 >= len in
                // T-cycles, i.e. 2 T (m0enable disable_scx5_ds_2 needs >= 2, disable_ds_1 <= 3).
                // The same in the dot between STAT mode 0 and the mode-0 request (m0a, single speed): that
                // request is Gambatte's m0 event. m0enable disable_scx3_2, disable_scx7_2 (CGB).
                if (this.mmu.cgbHardware && (this.stat & ~val & 0x48) && (this.toM0(2 - this.statLate, 1 - this.statLate) || (this.mode === 0 && this.m0a))) {
                    if (this.stat & ~val & 0x08) this.statKeep |= 0x08;
                    // LY=LYC source switched off: it still blocks the mode-0 request (doM0Event uses statReg_)
                    if ((this.stat & ~val & 0x40) && this.lycLine) this.statHold = true;
                }
                // CGB single speed: a STAT write within 2 cc of the LY=LYC event does not replace the enables that
                // event sees (Gambatte LycIrq::regChange: statReg_ only if time_ - cc > 2); an old VBlank (lines
                // 144-153, 0) or OAM enable (lines 1-143) still blocks its request (lycIrqBlockedByM2OrM1StatIrq).
                // Our comparison is a dot before Gambatte's event: 1 dot. Double speed: the same rule leaves
                // nothing (2 T or more breaks lycEnable lyc0_m1disable_ds_1, lyc153_m1disable_ds_1).
                // lycEnable lyc0_m1disable_2, lyc153_late_m1disable_2, lyc153_late_enable_m1disable_2.
                if (this.mmu.cgbHardware && (this.lcdc & 0x80) && !this.dsNow()) {
                    const n = this.nextCmp();
                    if (n !== null && n.line === this.lyc && n.dots <= 1 &&
                        (this.stat & ((n.line === 0 || n.line >= 144) ? 0x10 : 0x20))) this.cmpBlock = true;
                }
                const newEn = val & ~this.stat & 0x38;
                // CGB: OAM enable set just after the mode-2 event requests at once (Gambatte
                // statChangeTriggersM2IrqCgb: timeToNextLy <= (456 - m2 line cycle) * (1 + ds) && > 2 cc, i.e. from
                // the event (L; line 0: L + 2 dots, mode2_irq_line_cycle_ly0) to 2 cc before the next line:
                // single speed L + 1 only (line 0: none), double speed up to L + 5 T, line 0 included).
                // m2enable late_enable_ly0_ds_1, _ds_lcdoffset1_1, late_enable_m1disable_ly0_ds_1.
                const m2late = this.mmu.cgbHardware && (val & ~this.stat & 0x20) && this.mode === 2 && !this.m2a && !this.statLine && (this.lcdc & 0x80) && !this.inV &&
                    (this.dsNow() ? 2 * this.cycles + this.halfT <= M2WD : this.ly !== 0 && this.cycles <= M2W);
                // DMG: OAM enable set in the dot of L (mode-2 source pulse, lines 1-143): the mode-2 event of
                // this line has passed (Gambatte: an event at the write's cc is processed first with the old
                // STAT, mode2IrqSchedule then picks the next line; statChangeTriggersStatIrqDmg gives nothing
                // with the HBlank enable set before) - the line follows the source, but no request. The
                // $FF step has no OAM enable here (preWrite, SameBoy STAT_DMG). m2enable late_enable_m0disable_2.
                const dm2 = !this.mmu.cgbHardware && this.mode === 2 && this.m2a && this.ly !== 0 && (val & ~this.stat & 0x20) !== 0;
                this.stat = (this.stat & 0x07) | (val & 0x78);
                // CGB single speed, from L to the comparison of the new line at L + 1 (lines 1-143: mode 2
                // before L + M2_LAG; VBlank lines: vstep 1 from V + VB_EARLY = L): the old line's LY=LYC
                // match no longer counts as a period that blocks a newly enabled source. Gambatte
                // statChangeTriggersStatIrqCgb: lycperiod = getLycCmpLy line == LYC && its timeToNextLy > 2,
                // where getLycCmpLy takes 2 + 2 * ds cc off the time to the next LY (line cycle 0 = L + 4):
                // the old line's period ends at cc >= L + 4 - 2 - 2 = L, the new line's starts at L + 2
                // (= our comparison at L + 1, which is a dot before Gambatte's), the same on every line.
                // A CGB STAT write reaches the PPU at cc. Double speed: the old period lasts while
                // L + 8 - 4 - cc > 2 cc, i.e. to L + 1 dot, so the old match still counts up to our
                // comparison: no such window. The LY=LYC source itself keeps the line afterwards (SameBoy).
                // m1 m1irq_enable_after_lyc144_2, miscmstatirq m1statwirq_trigger_ly94_lyc94_40_50_2 (and
                // _ds_1: breaks if double speed is included), m2enable late_enable_after_lycint_2, _disable_2,
                // lyc1_late_m2enable_lycdisable_1.
                const nc = this.mmu.cgbHardware && !this.statLate && this.lycLine && !this.dsNow() && newEn !== 0 && ((this.inV && this.vstep === 1 && this.cycles >= VB_EARLY) || (!this.inV && this.mode === 2 && this.m2a));
                if (nc) { this.lycLine = false; this.statLine = false; }
                if (dm2) { this.stat &= ~0x20; this.updateStatLine(true); this.stat |= 0x20; this.updateStatLine(false); }
                else if (this.statLate) { const was = this.statLine; this.updateStatLine(false); this.statLine = this.statLine && was; } else this.updateStatLine(true);
                if (nc) { this.lycLine = true; this.updateStatLine(false); }
                if (m2late && !this.statLine) this.raise(2);
                this.statLate = 0;
                break;
            case 0xFF42: if (this.inPx() && val !== this.scy) this.m3Sync(); this.scy = val; break;
            case 0xFF43:
                if (this.inPx() && val !== this.scx) {
                    this.m3Sync();
                    this.scx = val;
                    if (this.lm.lx < -8) this.m3Retime(); // fine scroll still being discarded
                }
                this.scx = val;
                break;
            case 0xFF44: break;
            case 0xFF45: {
                const oldLyc = this.lyc;
                this.lyc = val;
                if (this.lcdc & 0x80) {
                    const was = this.lycLine;
                    this.updateLycFlag();
                    // CGB: LYC changed shortly before the mode-0 event: the old match still blocks the mode-0
                    // request (Gambatte MStatIrqEvent::lycRegChange keeps the old lycReg_, which doM0Event
                    // tests, unless cc + 5 + 1 - ds < the m0 irq time). That event is our mode-0 request (see
                    // m0Lag): single speed 1 dot after STAT shows mode 0 (toM0's point len), double speed at
                    // it. An LYC write reaches the PPU at cc + 1 (single speed, WP_CGB) or cc (double speed).
                    // Single speed: cc + 6 >= m0 = len + 1 with cc = now - 1, i.e. len - now <= 4 dots; double
                    // speed: cc + 5 >= m0 = len in T-cycles, i.e. 5 T. m0enable lycdisable_ff45_2 (needs >= 4),
                    // lycdisable_ff45_scx1_1 (needs <= 4); double speed not pinned by a test (2-5 T all pass).
                    if (was && !this.lycLine && (this.stat & 0x40) && this.mmu.cgbHardware && this.toM0(5, 4)) this.statHold = true;
                    // DMG: LYC changed in the dot before the mode-0 request (m0a): the old match still blocks it
                    // (Gambatte MStatIrqEvent::lycRegChange, DMG: lycReg_ kept unless cc + 1 < the m0 event).
                    // m0enable lycdisable_ff45_scx3_3 (with the DMG m0a rule in irqSources).
                    if (was && !this.lycLine && (this.stat & 0x40) && !this.mmu.cgbHardware && this.mode === 0 && this.m0a) this.statHold = true;
                    if (was && !this.lycLine && (this.stat & 0x68) === 0x60 && this.mmu.cgbHardware && this.mode === 0 && !this.inV && !this.lcdOnLine && this.ly < 143) {
                        // CGB: LYC changed shortly before the next line's mode-2 event: the old match still blocks
                        // that line's mode-2 request. Gambatte MStatIrqEvent::lycRegChange keeps the old lycReg_
                        // (which doM2Event tests: blockedByLycIrq) unless cc + 5 * cgb + 1 - ds < min(next m0 irq,
                        // next m2 irq). The next m2 irq is the mode-2 event of the next line, at its L, only with
                        // the OAM enable set and the HBlank enable clear (mode2IrqSchedule; with the HBlank enable
                        // set only line 0's is scheduled, and this line's m0 irq has passed): otherwise there is
                        // nothing for the old match to block. An LYC write reaches the PPU at cc + 1 in single
                        // speed (WP_CGB) and at cc in double speed, r dots before L: single speed cc + 6 >= L, i.e.
                        // r <= 5; double speed cc + 5 >= L in T-cycles, i.e. 2r - halfT <= 5.
                        // m2enable lyc1_m2irq_late_lyc255_2/ds_2 (STAT $60).
                        const r = LINE_DOTS - MODE2_DOTS - this.mode3Len + this.hbAdj - this.cycles;
                        if (this.dsNow() ? 2 * r - (this.halfT ? 1 : 0) <= 5 : r <= 5) this.m2Hold = true;
                    }
                    // CGB: LYC changed from the line now matching to the next line's number shortly before the
                    // comparison: that comparison requests nothing (Gambatte LycIrq::regChange keeps the event's
                    // lycReg_ if time_ - cc <= 6 + 4 * ds, time_ = the LY=LYC event a dot after our comparison;
                    // and lycRegChangeTriggersStatIrq: "simultaneous ly/lyc inc", no trigger either). Our
                    // comparison is 1 dot before the event and an LYC write reaches the PPU 1 dot after cc in
                    // single speed (WP_CGB), so: single speed 6 - 1 - 1 = 4 dots, double speed 10 - 2 = 8 T.
                    // lycEnable ff45_enable_weirdpoint_ds_lcdoffset1_2.
                    if (was && oldLyc !== val && this.mmu.cgbHardware) {
                        const n = this.nextCmp(true), ds = this.dsNow();
                        if (n !== null && n.line === val && (ds ? 2 * n.dots - (this.halfT ? 1 : 0) <= 8 : n.dots <= 4)) this.cmpBlock = true;
                    }
                    if (this.lycLine && !was) {
                        const n = this.nextCmp(true), ds = this.dsNow();
                        // Gambatte lycRegChangeTriggersStatIrq: timeToNextLy <= 4 + 4 * ds + 2 * cgb (cc) compares the
                        // next line; that comparison point is a dot after ours (nextCmp), hence the - 1 dot.
                        const w = (4 + (ds ? 4 : 0) + (this.mmu.cgbHardware ? 2 : 0)) - (ds ? WD : (this.mmu.cgbHardware ? WOFF : 1));
                        if (n !== null && n.line !== val && (ds ? 2 * n.dots - (this.halfT ? 1 : 0) : n.dots) <= w) { this.lycLine = false; this.stat &= ~0x04; }
                    }
                    // CGB single speed: an interrupt this write raises is requested LYC_W_IRQ_LAG dots later
                    // (the STAT flag and line change now; see LYC_W_IRQ_LAG).
                    this.updateStatLine(true, false, this.mmu.cgbHardware && !this.dsNow() ? LYC_W_IRQ_LAG : 0);
                }
                break;
            }
            case 0xFF47:
                if (this.inPx() && val !== this.bgp) this.m3PalWrite(0, val);
                this.bgp = val; this.updateDmgPalette(0); break;
            case 0xFF48:
                if (this.inPx() && val !== this.obp0) this.m3PalWrite(1, val);
                this.obp0 = val; this.updateDmgPalette(1); break;
            case 0xFF49:
                if (this.inPx() && val !== this.obp1) this.m3PalWrite(2, val);
                this.obp1 = val; this.updateDmgPalette(2); break;
            case 0xFF4A: if (this.inPx() && val !== this.wy) this.m3Sync(); this.wy = val;
                if (this.wyLs && this.mode === 2 && val !== this.ly && (this.dsNow() ? this.cycles < W1D : this.cycles < (this.mmu.cgbHardware ? W1S : W1S_DMG))) { this.windowEnableLatch = false; this.wyLs = false; }
                if (this.ly === 0 && this.mode === 2 && !this.m2a && !this.inV && this.windowEnableLatch && (this.dsNow() ? this.cycles < W0D : this.cycles < W0S + (this.mmu.cgbHardware ? 1 : 0))) this.windowEnableLatch = val === 0 && (this.lcdc & 0x20) !== 0;
                this.wyWrite();
                break;
            case 0xFF4B:
                if (this.inPx() && val !== this.wx) {
                    this.m3Sync();
                    this.wx = val;
                    this.lm.wxDot = this.lm.dot;
                    this.m3Retime();
                }
                this.wx = val;
                break;

            case 0xFF68: this.bgpi = val; break;
            case 0xFF69: {
                if (this.palBlocked(true)) { if (this.bgpi & 0x80) this.bgpi = 0x80 | ((this.bgpi + 1) & 0x3F); break; }
                if (this.inPx()) this.m3Sync();
                const i = this.bgpi & 0x3F;
                this.cgbBgPal[i] = val;
                this.updateCgbEntry(false, i);
                if (this.bgpi & 0x80) this.bgpi = (this.bgpi & 0x80) | ((this.bgpi + 1) & 0x3F);
                break;
            }
            case 0xFF6A: this.obpi = val; break;
            case 0xFF6B: {
                if (this.palBlocked(true)) { if (this.obpi & 0x80) this.obpi = 0x80 | ((this.obpi + 1) & 0x3F); break; }
                if (this.inPx()) this.m3Sync();
                const i = this.obpi & 0x3F;
                this.cgbObjPal[i] = val;
                this.updateCgbEntry(true, i);
                if (this.obpi & 0x80) this.obpi = (this.obpi & 0x80) | ((this.obpi + 1) & 0x3F);
                break;
            }
        }
    }

    // ---- STAT line ------------------------------------------------------

    // LY=LYC flag. lyCmp: the line compared with LYC when it is not LY (line starts, line 153, see vbStep):
    // -2 none (LY), -1 no line (flag cleared or kept, see lycClearsEarly), else that line.
    updateLycFlag() {
        const v = this.lyCmp === -2 ? this.ly : this.lyCmp;
        // No line compared: DMG / CGB-C clear the readable flag but the LY=LYC interrupt source keeps
        // its state (SameBoy GB_STAT_update: lyc_interrupt_line only changes on a comparison).
        if (v < 0) { if (this.lycClearsEarly()) this.stat &= ~0x04; return; }
        this.lycLine = v === this.lyc;
        if (this.lycLine) this.stat |= 0x04; else this.stat &= ~0x04;
    }

    // The STAT enable bits (0x08 HBlank, 0x10 VBlank, 0x20 OAM) whose sources feed the interrupt
    // line now (SameBoy mode_for_interrupt). It is not the STAT mode:
    //  - mode 2 is a pulse from L to L + 1 (display states 6-7; line 0: at L + 1 only);
    //  - DMG line 0 keeps the VBlank source until L + 1 (SameBoy sets mode_for_interrupt = 2 at
    //    state 6 only for lines 1-143). The CGB does not: gambatte m1/m1irq_late_enable_2 (VBlank
    //    interrupt enabled at L of line 0) requests on the DMG (out2), not on the CGB (out0);
    //  - the single-speed mode-0 source starts in the dot of the last pixel (state 21), although
    //    the PPU first evaluates it a dot later (state 22, see step); on the CGB a STAT write in that
    //    dot sees it (gambatte m0enable/lycdisable_ff41_*, late_enable_*). DMG: from the request
    //    (state 22) - a STAT write in that dot (Gambatte: before the m0 event, statReg_ replaced
    //    since cc < event) decides the request with the new value and its $FF step requests nothing
    //    (statChangeTriggersStatIrqDmg: HBlank enabled before); m0enable disable_scx3_2/scx7_2,
    //    lycdisable_ff41_scx3_2 (DMG), miscmstatirq m0statwirq_scx3_1;
    //  - the LCD-on line has none (states -1 / 3);
    //  - line 144: the OAM source rises as LY changes (SameBoy state 26 requests it if the line
    //    is low) and holds the line until VBlank, alongside the HBlank source. Gambatte
    //    m1/m1irq_m2enable_lyc_1/_2 (LYC=143, OAM and VBlank sources on): no request at line
    //    144, as the OAM source bridges LY=LYC to VBlank; lcdirq_precedence/m1irq_lcdstat18:
    //    no request either, the HBlank source bridges it. CGB: a write of the OAM enable bit
    //    less than 2 cycles before VBlank (single speed 2 dots, double speed 1) does not count
    //    for it (m2v144): Gambatte mstat_irq.h statRegChange, CGB only; m1irq_m2enable_lyc_2
    //    (enabled at V + 3) requests on the CGB (out3), not on the DMG (out1), _ds_1 (V + 3,
    //    double speed) does not request.
    // Not modelled: SameBoy arms mode 2 two dots before L (state 31) without evaluating the line;
    // a STAT or LYC write there would see it. With it 5 more Gambatte m0enable/m2enable CGB
    // double-speed cases fail and none pass, so it stays out until that is understood.
    irqSources() {
        switch (this.mode) {
            case 0: if (this.lcdOnLine) return 0;
                if (this.m0a && !this.mmu.cgbHardware) return 0; // DMG: from the request (see above)
                if (this.inV && this.vline === 144 && this.vstep >= 1)
                    return this.m2v144 || !this.mmu.cgbHardware ? 0x28 : 0x08;
                return 0x08;
            case 1: return 0x10;
            case 3: return this.lm.g166Seen ? 0x08 : 0;
            case 2:
                if (this.m2a) return this.ly !== 0 ? 0x20 : (this.mmu.cgbHardware ? 0 : 0x10);
                return this.m2edge ? 0x20 : 0;
        }
        return 0;
    }

    // Single STAT interrupt line: OR of all enabled sources; IRQ on rising edge only.
    // cmp: evaluated for an LY=LYC comparison (see LYC_IRQ_LAG). wDelay: dots to delay the request by (FF45).
    updateStatLine(raise = true, cmp = false, wDelay = 0) {
        let line = false;
        if (!(this.lcdc & 0x80)) {
            // LCD off: only the frozen LY=LYC flag can hold the line, and a STAT write that enables the
            // LY=LYC source while that flag is set requests the interrupt (Gambatte Memory::nontrivial_ff_write
            // FF41: LCD off, lycflag set, LYC enable not set before -> flagIrq; on the DMG any STAT write,
            // via its $FF step, see preWrite). Gambatte lycEnable/lcdoff_lycirqen_1 (DMG, CGB), _4 (DMG).
            // A line still high when the LCD is turned back on gives no new rising edge.
            const l = (this.stat & 0x40) !== 0 && this.lycLine;
            if (l && !this.statLine && raise) this.raise(2);
            this.statLine = l;
            return;
        }
        const src = this.irqSources();
        if (this.m2Hold && this.mode === 2 && !this.m2a) this.m2Hold = false;
        if (this.statHold && ((this.mode !== 3 && !(this.m0a && !this.mmu.cgbHardware)) || (src & 0x08))) this.statHold = false;
        let s = this.stat | (this.statKeep & src);
        if (this.k144 >= 0 && this.mode === 0) s = (s & ~0x08) | (this.k144 & 0x08);
        if (this.statKeep & src) this.statKeep = 0;
        line = (s & src) !== 0;
        // CGB, line 0 from L to the mode-2 source (L + 1): the VBlank source still holds the line if
        // the mode-1 enable was set (Gambatte MStatIrqEvent::doM2Event: line 0's mode-2 interrupt is
        // blocked by statReg_ & m1irqen). Single speed: the enable as of L (statReg_ is not updated
        // by a STAT write within 2 cc of the event: a write at L counts neither way); double speed:
        // the current one. Gambatte m2enable late_m1disable_ly0_2/3, late_enable_m1disable_ly0_2,
        // m2_late_m1disable_ly0_ds_1/2, disable_by_m1enable_ly0_1, lcdirq_precedence
        // m2irq_ly00_lcdstat30, m1 m1irq_late_enable_2/ds_1, miscmstatirq lycstatwirq_trigger_ly00_10_50.
        if (this.m2a && this.ly === 0 && this.mode === 2 && this.mmu.cgbHardware &&
            (this.dsNow() ? (this.stat & 0x10) : this.l0m1)) line = true;
        if (!line && (s & 0x40) && this.lycLine) line = true;
        if (this.statHold || this.m2Hold) line = line || this.statLine;
        if (cmp && this.cmpBlock) raise = false;
        if (line && !this.statLine && raise) {
            // Single speed: a rise caused by an LY=LYC comparison alone requests the interrupt a dot
            // after the comparison (LYC_IRQ_LAG).
            // Line 0's mode-2 source (L + 1) and line 144's (V + 2) request one dot later (M2_IRQ_LAG_*).
            const k = this.m2edge && this.ly === 0 ? M2_IRQ_LAG_LY0
                : (this.inV && this.vline === 144 && this.vstep === 1 ? M2_IRQ_LAG_144 : 0);
            if (k !== 0 && !(cmp && !(s & src))) {
                const due = this.clk - this.late + k;
                if (due <= this.clk) { const l = this.late; this.late = this.clk - due; this.raise(2); this.late = l; }
                else this.lycIrqAt = due;
            } else if (cmp && !(s & src) && (!this.dsNow() || LYDD)) {
                const due = this.clk - this.late + LYC_IRQ_LAG;
                if (due <= this.clk) { const l = this.late; this.late = this.clk - due; this.raise(2); this.late = l; }
                else this.lycIrqAt = due;
            } else if (wDelay > 0) this.lycIrqAt = this.clk + wDelay; // see FF45
            else this.raise(2);
        }
        this.statLine = line;
    }

    // Request interrupts (IF bits) `this.late` dots ago (see irqAge).
    raise(bits) {
        this.mmu.io[0x0F] |= bits;
        this.irqT = this.clk - this.late;
    }

    // CPU T-cycles since the PPU last requested an interrupt (single speed; for the DMG HALT
    // wake rule, see CPU.stepSpecial).
    irqAge() {
        return this.clk - this.irqT;
    }

    // Timeline state (see the line timeline at the top).
    initTimeline() {
        this.m2a = false;   // mode 2, before L + M2_LAG (STAT mode bits 0, LYC of the old line)
        this.m0a = false;   // mode 0, before its STAT request (single speed: one dot)
        this.m2v144 = true; // CGB: OAM interrupts enabled as LY became 144 (see irqSources)
        this.line143 = false; // line 144: the STAT line before LY=LYC compared 144
        this.winEnM2 = false; // window switched on in mode 2 (see winEnableCheck)
        this.wyLs = false;    // the window was triggered by this line's start check (see writeByte FF4A)
        this.hold144 = false; // CGB line 144: the line before a late STAT write (see writeByte)
        this.cmpBlock = false; // CGB: the next LY=LYC comparison requests nothing (see writeByte FF41)
        this.k144 = -1;       // CGB line 144: HBlank/OAM enables before a late STAT write, or -1 (see writeByte)
        this.inV = false;   // cycles count from V of VBlank line vline (lines 144-153)
        this.vline = 0;
        this.vstep = 0;     // next step of the VBlank line (see vbDue)
        this.hbAdj = 0;     // HBlank length adjustment of this line (LCD-on line)
        this.hdmaAt = 0;
        this.wyAt = -1;
        this.m2edge = false; // see updateStatLine
        this.statHold = false; // CGB: the line stays as it is until the mode-0 source rises (see FF41/FF45)
        this.statLate = 0;   // CGB: second step of a two-step STAT write in progress (see statPre)
        this.statKeep = 0;   // CGB: STAT enable bits a late write cleared, still seen by the next source rise (see FF41)
        this.wx166 = false;  // DMG: this line starts in window mode (see step, mode 3 end)
        this.m2Hold = false;  // CGB: an LY=LYC line held over the next mode-2 source (see FF45)
        this.l0m1 = false;    // CGB: mode-1 enable at line 0's L (see updateStatLine)
        this.w166S = 0;       // DMG: Gambatte winDrawState (bit 0 win_draw_start, bit 1 win_draw_started), see w166Settle
        this.w166Pend = false; // DMG: this line's window decision (M3Start) is not taken yet (W3_START)
        this.vClr = -1;      // lines 144-152: dot (from V) at which LY=LYC stops comparing the previous line (see vbLine)
        this.lycIrqAt = -1;  // single speed: clk at which a delayed STAT interrupt is requested (see LYC_IRQ_LAG, LYC_W_IRQ_LAG)
        if (this.lycLine === undefined) this.lycLine = false; // LY=LYC interrupt source (see updateLycFlag)
        if (this.clk === undefined) { this.clk = 0; this.irqT = -100; this.late = 0; }
    }

    // Set LY and mode together, then evaluate the STAT line once.
    enter(ly, mode) {
        this.ly = ly;
        this.mode = mode;
        this.stat = (this.stat & 0xFC) | mode;
        this.updateLycFlag();
        this.updateStatLine(true);
    }

    setMode(mode) {
        this.mode = mode;
        this.stat = (this.stat & 0xFC) | mode;
        this.updateStatLine(true);
    }

    checkLYC(cmp = false) {
        if (!(this.lcdc & 0x80)) return;
        this.updateLycFlag();
        this.updateStatLine(true, cmp);
        if (cmp) this.cmpBlock = false;
    }

    // ---- Timing ---------------------------------------------------------

    // Advance by `t` CPU T-cycles (the CPU's clock: 4 per M-cycle in either speed). Single
    // speed: one dot per T-cycle. CGB double speed: one dot per two T-cycles; an odd T-cycle
    // is kept in halfT, so the CPU can bring the PPU to any T-cycle of an M-cycle (CPU.syncPpu).
    tick(t) {
        const io = this.mmu.ioHandler;
        if (io && io.doubleSpeed !== this.dsLast) this.speedChanged(io.doubleSpeed);
        if (io && io.doubleSpeed) {
            t += this.halfT;
            this.halfT = t & 1;
            t >>= 1;
        }
        if (t > 0) this.step(t);
    }

    speedChanged(ds) {
        const first = this.dsLast === undefined;
        this.dsLast = ds;
        if (first || ds) return;
        this.halfT = 0;
        if (SPD_SHIFT && (this.lcdc & 0x80)) this.step(SPD_SHIFT);
    }

    // CGB speed switch: the CPU is stopped for 8200 T-cycles after STOP, and the PPU's VRAM/OAM
    // access stays locked as it was when the stall began (Pan Docs FF4D "KEY1"): begun in mode 0
    // or 1, the PPU can read no video memory and lines drawn meanwhile are black; in mode 2 it
    // cannot read OAM, so no objects are found; in mode 3 nothing changes.
    speedStall(on) {
        if (!on || !(this.lcdc & 0x80)) { this.stallLock = 0; return; }
        const m = this.mode;
        this.stallLock = m === 3 ? 0 : (m === 2 ? 2 : 1);
    }

    // `this.cycles` counts dots since the start of the current mode; lines 144-153 (and the end
    // of line 143 from V(144) on: inV) count from V of the current VBlank line. With the LCD off
    // it counts dots towards the next blank frame.
    // One state machine for both renderers ('fast' takes mode 3's length from computeMode3Len
    // and has no OAM scan by entry). Accurate mode: the OAM scan and the mode-3 model are brought
    // up to the current dot on every call, and every event is taken at its own dot, so any
    // split of `cycles` into calls gives the same result. `late` is set to the dots between an
    // event and now while it is taken (see raise / irqAge).
    step(cycles) {
        this.clk += cycles;
        if (this.lycIrqAt >= 0 && this.clk >= this.lycIrqAt) { // see updateStatLine
            this.late = this.clk - this.lycIrqAt;
            this.lycIrqAt = -1;
            if (this.lcdc & 0x80) this.raise(2);
        }
        if (!(this.lcdc & 0x80)) { // LCD off: present a blank frame every 70224 dots
            this.cycles += cycles;
            while (this.cycles >= FRAME_DOTS) {
                this.cycles -= FRAME_DOTS;
                this.pix32.fill(this.mmu.cgbMode ? pack(255, 255, 255) : this.colors32[0]);
                this.frameComplete = true;
            }
            return;
        }

        this.cycles += cycles;
        const mmu = this.mmu;
        const fast = this.accuracy === 'fast';

        for (;;) {
            switch (this.mode) {
                case 2: // OAM scan (accurate: one entry every 2 dots from SCAN_*)
                    if (this.m2a) { // L + M2_LAG: STAT mode 2, LY=LYC compares the new line
                        if (this.cycles < M2_LAG) { if (!fast) this.scanTo(this.cycles - this.scanStart()); return; }
                        this.late = this.cycles - M2_LAG;
                        this.m2a = false;
                        if (this.ly === 0 && this.wy === 0 && (this.lcdc & 0x20)) this.windowEnableLatch = true; // see lineStart
                        this.lyCmp = -2;
                        this.updateLycFlag();
                        this.m2edge = true;  // the mode-2 source's last dot
                        this.updateStatLine(true, true);
                        this.m2edge = false;
                        this.updateStatLine(true, true);
                        this.cmpBlock = false;
                    }
                    if (this.cycles < MODE2_DOTS) { if (!fast) this.scanTo(this.cycles - this.scanStart()); this.late = 0; return; }
                    if (!fast) this.scanTo(MODE2_DOTS);
                    this.cycles -= MODE2_DOTS;
                    this.late = this.cycles;
                    this.startMode3();
                    break;
                case 3: { // pixel transfer: ends when the fetcher/FIFO model has drawn the line
                    let len;
                    if (fast) { len = this.mode3Len; if (this.cycles < len) { this.late = 0; return; } }
                    else {
                        len = this.m3End();
                        const g = this.lm.g166; // CGB, window started at WX = 166: mode-0 source early
                        if (g >= 0 && !this.lm.g166Seen && g <= (len < 0 ? this.cycles : Math.min(len, this.cycles))) {
                            this.lm.g166Seen = true;
                            this.late = this.cycles - g;
                            this.updateStatLine(true);
                        }
                        if (len < 0) { this.late = 0; return; }
                        this.mode3Len = len;
                    }
                    this.cycles -= len;
                    this.late = this.cycles;
                    this.finishLine();
                    this.m0a = this.m0Lag() !== 0;
                    // single speed: STAT mode 0 now, the line is evaluated at the request (state 22)
                    if (this.m0a) { this.mode = 0; this.stat &= 0xFC; }
                    else this.setMode(0);
                    if (mmu.cgbMode) { this.hdmaDue = true; this.hdmaAt = this.m0Lag() + HDMA_AFTER_IRQ; }
                    break;
                }
                case 0: { // HBlank; the model still outputs its last pixels
                    if (this.m0a) { // mode-0 STAT request one dot after STAT (single speed)
                        if (this.cycles < 1) { if (!fast) this.lmCatchUp(this.cycles); this.late = 0; return; }
                        this.late = this.cycles - 1;
                        this.m0a = false;
                        this.updateStatLine(true);
                    }
                    if (this.hdmaDue) { // CGB: HBlank DMA requested (SameBoy state 33)
                        const at = this.hdmaAt;
                        if (this.cycles < at) { if (!fast) this.lmCatchUp(this.cycles); this.late = 0; return; }
                        if (!fast) this.lmCatchUp(at);
                        this.hdmaDue = false;
                        mmu.stepHDMA();
                    }
                    if (this.linePending) {
                        if (this.cycles < LINE_TAIL) { if (!fast) this.lmCatchUp(this.cycles); this.late = 0; return; }
                        this.flushLine();
                    }
                    if (this.lcdOnLine) { // first line after LCD on: no OAM scan
                        const on = LCD_ON_M3;
                        if (this.cycles < on) { this.late = 0; return; }
                        this.cycles -= on;
                        this.late = this.cycles;
                        this.lcdOnLine = false;
                        this.m3First = true; // mode 3 of the LCD-on line (see m3Open)
                        // No OAM scan, so no objects on this line (SameBoy Core/display.c, first
                        // line 0 after LCD on: n_visible_objs = 0 and no add_object_from_index).
                        this.scanIdx = 40;
                        this.spCount = 0;
                        this.startMode3(true);
                        break;
                    }
                    const len = LINE_DOTS - MODE2_DOTS - this.mode3Len + this.hbAdj;
                    if (this.ly === 143 || this.inV) { // VBlank line 144 starts at V = L - VB_EARLY
                        if (!this.inV) {
                            if (this.cycles < len - VB_EARLY) { this.late = 0; return; }
                            this.cycles -= len - VB_EARLY;
                            this.late = this.cycles;
                            this.hbAdj = 0;
                            this.vbLine(144);
                        }
                        if (!this.vbStep()) { this.late = 0; return; }
                        break;
                    }
                    if (this.cycles < len) { this.late = 0; return; }
                    this.cycles -= len;
                    this.late = this.cycles;
                    this.hbAdj = 0;
                    this.lineStart(this.ly + 1);
                    break;
                }
                case 1: // VBlank
                    if (!this.vbStep()) { this.late = 0; return; }
                    break;
            }
        }
    }

    // First OAM entry read, dots after L (SameBoy add_object_from_index: CGB before, DMG after
    // the 2-dot sleep of each entry).
    scanStart() {
        return this.mmu.cgbHardware ? SCAN_CGB : SCAN_DMG;
    }

    // L of line ly (0-143): LY = ly, mode 2 (STAT shows it from M2_LAG).
    lineStart(ly) {
        if (ly === 0) this.l0m1 = (this.stat & 0x10) !== 0;
        this.szHist.length = 0; this.szHist0 = (this.lcdc & 0x04) ? 1 : 0;
        if (this.wyAt >= 0) { this.wyAt = -1; this.windowEnableLatch = true; }
        this.scanIdx = 0;
        this.spCount = 0;
        this.m3First = false;
        this.m2a = true;
        if (ly !== 0) this.lyCmp = -1; // no line compared for the first dot (line 0: 0 since line 153)
        this.enter(ly, 2);
        // SameBoy wy_check at the start of lines 1-143; line 0's start check is void (the frame
        // starts with wy_triggered = false after it), line 0 is first checked at L + 1 (state 7):
        // Gambatte window/late_wy_1 (WY = $FF written in the M-cycle ending at L) has no window.
        // Only with the window enabled (SameBoy wy_check, Gambatte lcdcWinEn): Gambatte
        // window/late_enable_afterVblank_* (window enabled late in line 0, WY = 0) show no window.
        this.wyLs = false;
        if (ly !== 0 && ly === this.wy && (this.lcdc & 0x20) && !this.windowEnableLatch) { this.windowEnableLatch = true; this.wyLs = true; }
    }

    // V of VBlank line v (144-153): nothing compared with LYC yet (SameBoy: ly_for_comparison
    // = -1 at the start of lines 144-153). Lines 144-152: the previous line still compares until
    // V + VB_CMP_CLR (= L, the mode-2 interrupt dot): Gambatte getLycCmpLy / getStat keep the LYC
    // flag of line n-1 while timeToNextLy > 4, i.e. up to line cycle 452 (G - 4 = V + 3).
    // Gambatte lcd_offset/offset1/2_lyc8fint_m1stat_1 read STAT at V + 2 / V + 1 (flag set),
    // offset3_..._1 at V + 4 (clear). Line 153 keeps the SameBoy clear at V (lycEnable
    // lyc153_late_ff45_enable_2 / _ds_2 break otherwise).
    vbLine(v) {
        this.inV = true;
        this.vline = v;
        this.vstep = 0;
        if (v < 153) { this.vClr = VB_CMP_CLR; return; }
        this.vClr = -1;
        this.lyCmp = -1;
        this.checkLYC();
    }

    // Dot (from V) of the next step of the current VBlank line (SameBoy display.c, lines
    // 144-152 and line 153). Line 153: DMG and CGB-C in single speed show LY = 0 from V + 6,
    // CGB-D/E and CGB-C in double speed from V + 8; it compares 153 from V + 6 (CGB-D/E: V + 4),
    // then (DMG, CGB-C single speed) no line from V + 8, and 0 from V + 12.
    vbDue() {
        const s = this.vstep;
        if (this.vline < 153) {
            if (s === 0) return 2;               // LY
            if (s === 1) return KVB;             // LY=LYC compares the line
            if (s === 2) return this.vbDue2();   // line 144: VBlank
            return LINE_DOTS;
        }
        const cgbSs = this.mmu.cgbHardware && !this.dsNow();
        if (s === 0) return 2;
        // DMG: compares 153 at V + 4 too, its LY=LYC interrupt then at V + 5 (LYC_IRQ_LAG) = Gambatte's LycIrq
        // schedule 153 * 456 - 2 (SameBoy compares at V + 6). ly0/lycint152_lyc153irq_late_retrigger_2@dmg.
        if (s === 1) return this.mmu.cgbHardware && this.cgbRevision !== 'C' ? 4 : (cgbSs ? C153 : (this.mmu.cgbHardware ? C153D : 4));
        if (s === 2) return this.l153Late() ? 8 : (cgbSs ? L153 : 6);
        if (s === 3) return 8;
        // Line 0 compared with LYC from V + 12, both models and speeds: SameBoy display.c (line 153,
        // LY=LYC of line 0 12 dots after state 6's counterpart V). Gambatte lyc_irq.cpp schedule()
        // requests the LYC = 0 interrupt at frame cycle 153 * 456 + 6 = V + 13 (V = 153 * 456 - 7:
        // L = Gambatte's mode-2 interrupt at line cycle 452, V = L - 3), the others at n * 456 - 2 =
        // L + 2. Single speed: the request follows the comparison by LYC_IRQ_LAG = 1 dot (lines 1-143:
        // compare L + 1, request L + 2), so V + 12. Double speed: the request comes with the
        // comparison, 1 dot before Gambatte's on lines 1-143 (L + 1 vs L + 2); the same relation on
        // line 0 gives V + 12 again.
        // (V + 13 in double speed breaks ly0 lycint152_lyc0irq_ds_2, lyc0int_m0irq_ds_1, lycEnable
        // lyc153_late_ff41/ff45_enable_ds_lcdoffset1_2, m2enable lyc0_late_m2enable_lycdisable_ds_1.)
        if (s === 4) return 12;
        return LINE_DOTS + VB_EARLY;             // line 0's L
    }

    // Dot (from V) of the next VBlank-line event: vbDue or the compare clear (vbLine).
    vbNext() {
        const d = this.vbDue();
        return this.vClr >= 0 && this.vClr < d ? this.vClr : d;
    }

    // CGB palette data (BCPD/OCPD) blocked: reads $FF, writes ignored (the index still advances).
    // From PB3/PB3D dots after STAT shows mode 3 to PB0/PB0D dots after it shows mode 0 (see there;
    // Gambatte cgbpal_m3 m3start/m3end, SCX 0-5, single and double speed, lcdoffset1).
    // Gambatte video.cpp cgbpAccessible checks reads and writes at the same CPU cycle; a write
    // reaches the PPU PIPE_WP dots after the point of a read in the same M-cycle (writePhase:
    // that correction is for the pixel pipeline), so a write is tested as of that point (w).
    palBlocked(w = false) {
        if (!(this.lcdc & 0x80) || !this.mmu.cgbHardware || this.lcdOnLine) return false;
        const c = w ? this.cycles - PIPE_WP : this.cycles;
        const ds = this.dsNow();
        if (this.mode === 3) return c >= (ds ? PB3D : PB3);
        if (this.mode === 0 && !this.inV) return c < (ds ? PB0D : PB0);
        return false;
    }

    // The next LY=LYC comparison that changes the compared line: { line, dots until it } or null.
    nextCmp(m0 = false) {
        if (!(this.lcdc & 0x80)) return null;
        if (!this.inV) {
            if (this.mode === 2 && this.m2a) return { line: this.ly, dots: M2_LAG - this.cycles };
            if (m0 && this.mode === 0 && !this.lcdOnLine) {
                const r = LINE_DOTS - MODE2_DOTS - this.mode3Len + this.hbAdj - this.cycles;
                return this.ly === 143 ? { line: 144, dots: r - VB_EARLY + KVB } : { line: this.ly + 1, dots: r + M2_LAG };
            }
            return null;
        }
        const s = this.vstep, v = this.vline;
        if (v < 153) return s <= 1 ? { line: v, dots: KVB - this.cycles } : null;
        if (s <= 1) return { line: 153, dots: this.vbDueAt(1) - this.cycles };
        return { line: 0, dots: this.vbDueAt(4) - this.cycles };
    }

    vbDueAt(st) { const s = this.vstep; this.vstep = st; const d = this.vbDue(); this.vstep = s; return d; }

    // CGB: true if the mode-0 STAT source rises within ds T-cycles (double speed) / ss dots (single speed).
    toM0(ds, ss) {
        if (this.mode !== 3 || !(this.lcdc & 0x80)) return false;
        let len = this.accuracy === 'fast' ? this.mode3Len : this.m3End();
        if (len < 0) len = this.predictMode3Len();
        if (len < 0) return false;
        const d = len - this.cycles;
        return this.dsNow() ? 2 * d - (this.halfT ? 1 : 0) <= ds : d <= ss;
    }

    dsNow() { const io = this.mmu.ioHandler; return !!(io && io.doubleSpeed); }

    // Line 144: dot of VBlank (vbDue step 2).
    vbDue2() { return 5; }

    // CGB-D/E, or CGB-C in double speed: LY reads 153 until V + 8.
    l153Late() {
        if (!this.mmu.cgbHardware) return false;
        const io = this.mmu.ioHandler;
        return this.cgbRevision !== 'C' || !!(io && io.doubleSpeed);
    }

    // Take the VBlank-line steps due by now; false when nothing more happens before now.
    vbStep() {
        for (;;) {
            const due = this.vbDue();
            if (this.vClr >= 0 && this.vClr <= due) { // see vbLine
                if (this.cycles < this.vClr) return false;
                this.late = this.cycles - this.vClr;
                this.vClr = -1;
                this.lyCmp = -1;
                this.checkLYC();
                continue;
            }
            if (this.cycles < due) return false;
            this.late = this.cycles - due;
            const s = this.vstep++;
            const v = this.vline;
            if (v < 153) {
                if (s === 0) {
                    this.ly = v;
                    // Line 144: the mode-2 STAT source fires as LY changes (SameBoy state 26)
                    if (v === 144) { this.m2v144 = true; this.hold144 = false; this.k144 = -1; this.updateStatLine(true); }
                } else if (s === 1) {
                    this.lyCmp = -2;
                    this.line143 = this.statLine;
                    this.checkLYC(true);
                } else if (s === 2) {
                    if (v !== 144) continue;
                    // VBlank (SameBoy state 24): mode 1, VBlank request, and the mode-2 source again,
                    // unless the line was high before line 144 was compared: Gambatte
                    // m1/lyc143_late_m2enable_lycdisable_2 (CGB: LY=LYC on 143, OAM enable written
                    // too late to count, see irqSources) gives no request; Gambatte doM2Event blocks
                    // it the same way when LY=LYC matched the line before.
                    // CGB, after a late STAT write (k144): the OAM request uses the old OAM enable, and an
                    // old HBlank or OAM enable blocks the VBlank request (Gambatte doM1Event with the old
                    // statReg_). m1 ly143_late_m2enable_2, m1irq_m2disable_lycdisable_2.
                    if (!this.statLine && !this.line143 && !this.hold144 && (this.k144 >= 0 ? this.k144 : this.stat) & 0x20) this.raise(2);
                    this.raise(1);
                    if (this.k144 > 0) this.statLine = true;
                    this.setMode(1);
                    this.frameComplete = true;
                    if (this.skipFrame) this.blankFirstFrame();
                    if (this.sgbMask === 1 && ++this.sgbFreezeFrames >= SGB_FREEZE_TIMEOUT_FRAMES) {
                        this.sgbMask = 0;
                        this.sgbFreezeFrames = 0;
                    }
                    if (this.sgbOut) this.sgbOut.frameDone(); // SGB / colour: colour the frame
                    return true;
                } else {
                    this.cycles -= LINE_DOTS;
                    this.vbLine(v + 1);
                }
                continue;
            }
            // line 153
            const late = this.l153Late();
            if (s === 0) { this.ly = 153; continue; }
            if (s === 1) { this.lyCmp = 153; }
            else if (s === 2) { this.ly = 0; continue; }
            else if (s === 3) { if (!late) this.lyCmp = -1; else continue; }
            else if (s === 4) { this.lyCmp = -2; }
            else {
                this.cycles -= LINE_DOTS + VB_EARLY;
                this.late = this.cycles;
                this.inV = false;
                this.windowLine = 0;
                this.windowEnableLatch = false; // line 0: see lineStart
                this.lineStart(0);
                return true;
            }
            this.checkLYC(true);
        }
    }

    // The first frame after the LCD is switched on is not shown: the screen stays blank until the
    // next one (SameBoy display.c: GB_FRAMESKIP_LCD_TURNED_ON; little-things-gb firstwhite).
    // Its lines are blanked as they are completed (flushLine) or cut off by LCD off (writeByte).
    blankFirstFrame() {
        this.skipFrame = false;
        this.pix32.fill(this.mmu.cgbMode ? pack(255, 255, 255) : this.colors32[0]);
    }

    blankLine() {
        if (this.ly < 144) this.pix32.fill(this.mmu.cgbMode ? pack(255, 255, 255) : this.colors32[0], this.ly * 160, this.ly * 160 + 160);
    }

    // Dots from the dot of the last pixel to the mode-0 STAT request; also the dots between it and
    // the STAT mode change (single speed: STAT reads mode 0 in the dot of the last pixel and the
    // request follows a dot later, SameBoy states 21/22; double speed: both a dot after the last
    // pixel). The request is Gambatte's m0 irq event: Gambatte video.cpp getStat reads mode 0 from
    // cc + 2 >= m0TimeOfCurrentLine (NextM0Time: xpos 167), and the m0 irq is scheduled at xpos 166
    // (predictedNextXposTime(lcd_hres + 6)), 1 dot earlier, i.e. 1 cc after STAT mode 0 in single
    // speed and 0 cc in double speed (where a dot is 2 cc). STAT is read at the same point here
    // as Gambatte's cc, so the m0 irq is 1 dot after STAT mode 0 in single speed, 0 in double
    // speed: this lag. The FF41/FF45 rules that compare a write with Gambatte's m0 irq use it.
    m0Lag() {
        const io = this.mmu.ioHandler;
        return io && io.doubleSpeed ? 0 : 1;
    }

    // Accurate mode, mode 3: run the line model up to the current dot and return the mode 3
    // length if mode 3 is over by now (STAT has shown mode 0 since dot len - CGB early), else -1.
    // Mode 3 ends END_LAG dots before the model pushes its last pixel; when
    // that pixel is less than END_WINDOW dots ahead, a dry copy of the model is run that far
    // to see where it lands. Nothing else is predicted: a register write changes the outcome
    // at the next call.
    m3End() {
        const m = this.lmEnsure();
        const c = this.cycles;
        if (m.dot < c) this.runLine(c, false);
        const lim = c;
        let end = m.end, drawn = m.drawn;
        if (m.lx < 160) {
            if (m.pEnd >= 0) { // found by an earlier look-ahead, no write since
                end = m.pEnd; drawn = m.pDrawn;
            } else {
                const until = lim + END_WINDOW;
                if (m.dot + 160 - (m.lx < -8 ? -8 : m.lx) > until) return lim >= MODE3_MAX ? MODE3_MAX : -1; // >= 1 dot per pixel
                this.lm = lmToDry(m);
                this.runLine(until, true);
                this.lm = m;
                end = DRY.end; drawn = DRY.drawn;
                if (end >= 0) { m.pEnd = end; m.pDrawn = drawn; }
            }
        }
        let len = end < 0 ? MODE3_MAX : end - this.m0Lag();
        if (len > MODE3_MAX) len = MODE3_MAX;
        return len <= lim ? len : -1;
    }

    // Accurate mode, mode 3: the mode 3 length if no register changes from now on (a dry run of
    // the model to its last pixel). For cyclesUntilNextEvent and savestates only.
    predictMode3Len() {
        const m = this.lmEnsure();
        let end = m.end, drawn = m.drawn;
        if (m.lx < 160) {
            this.lm = lmToDry(m);
            if (DRY.dot < this.cycles) this.runLine(this.cycles, true);
            this.runLine(BIG, true);
            this.lm = m;
            end = DRY.end; drawn = DRY.drawn;
        }
        let len = end < 0 ? MODE3_MAX : end - this.m0Lag();
        return len > MODE3_MAX ? MODE3_MAX : len;
    }

    // The line model of the current line (started now from dot 0 if this line was begun by the
    // fast renderer, i.e. after a switch of `accuracy` or loading a state without one).
    lmEnsure() {
        const m = this.lm;
        if (!m.slow) this.beginSlow();
        return m;
    }

    // Accurate mode, start of mode 0: the model outputs its last pixels up to mode-0 dot c.
    lmCatchUp(c) {
        if (this.linePending && this.lm.slow) this.runLine(this.mode3Len + c, false);
    }

    // Accurate mode, mode 2: OAM scan up to `dot` dots into mode 2 (entry i is read at dot 2i;
    // first 10 matches in OAM order, with the object height as of that dot).
    scanTo(dot) {
        let i = this.scanIdx;
        const n = dot >= MODE2_DOTS ? 40 : (dot + 1) >> 1;
        if (i >= n) return;
        // OAM DMA in progress: every entry read now is off-screen (Pan Docs "OAM DMA Transfer").
        // The CPU clocks the PPU M-cycle by M-cycle while a DMA runs, so it applies per entry.
        // Likewise while a speed-switch stall keeps OAM locked (speedStall).
        if (this.stallLock !== 0) { this.scanIdx = n; return; }
        const oam = this.mmu.oam, y = this.ly;
        const spO = this.spO, spX = this.spX, spRow = this.spRow;
        let count = this.spCount;
        // OAM DMA running (CPU not halted): the scan does not fetch the entry's Y and X bytes
        // (SameBoy add_object_from_index: mode2_y_bus / mode2_x_bus are only reloaded when no DMA
        // is active), it keeps testing the pair the bus held last - the last entry read before
        // the DMA (or, for the first lines, entry 39 of the previous scan). A halted CPU stops the
        // DMA and the scan adds nothing (CGB before E, see above).
        // The DMA takes the bus from 2 T-cycles into the M-cycle after the one that wrote FF46
        // (its setup M-cycle, dmaStart 1; the CPU clocks the PPU M-cycle by M-cycle then, so
        // that M-cycle ends now), for the OAM read of an entry at SCAN_CGB + 2i on both models
        // (the DMG tests it 2 dots later, SCAN_DMG). Gambatte oamdma/late_sp{00,01,02,39}{x,y}_*
        // (single and double speed, DMG and CGB) pin it: read 1 T after the write's M-cycle: not
        // taken, 3 T after: taken (double speed: 2 T after: taken).
        const mmu = this.mmu;
        const ds = !!(mmu.ioHandler && mmu.ioHandler.doubleSpeed);
        const dmaFrom = (mmu.dmaActive && mmu.dmaOamWord() >= 0) ? -999
            : (mmu.dmaStart === 1 ? this.cycles - (ds ? 1 : 2) : 999);
        // The DMA also owns OAM through its end step, the M-cycle after the one that wrote byte 159
        // (Gambatte updateOamDma pos 160 -> endOamDma; SameBoy GB_is_dma_active: dest != 0xA1), from the
        // same point in the M-cycle as the start rule. A HALT entered with the end step pending completes it
        // before the DMA freezes (CPU.freezeDma), so a halted CPU never holds it pending here.
        const dmaTo = mmu.dmaActive && mmu.dmaIndex === 160
            ? this.cycles - (ds ? 1 : 2) : -999;
        const dma0 = dmaFrom < 999 || dmaTo > -999;
        const cpu = dma0 ? mmu.ioHandler && mmu.ioHandler.cpu : null;
        const halted = !!(cpu && cpu.halted);
        for (; i < n; i++) {
            let by, bx;
            const dma = dma0 && (dmaTo > -999 ? SCAN_CGB + 2 * i < dmaTo : SCAN_CGB + 2 * i >= dmaFrom);
            this.eCnt[i] = -1;
            if (dma && !halted) { by = this.busY; bx = this.busX; } else {
                by = this.busY = oam[i << 2]; bx = this.busX = oam[(i << 2) + 1];
                if (dma) continue;
            }
            this.eCnt[i] = count; this.eY[i] = by; this.eX[i] = bx;
            const big = this.eBig[i] = this.szHist.length ? this.objBig(i) : this.szHist0;
            if (count >= 10) continue; // the entries are still read: they load the bus
            const sy = by - 16;
            if (y < sy || y >= sy + (big ? 16 : 8)) continue;
            spO[count] = i << 2;
            spX[count] = bx - 8;
            spRow[count] = y - sy;
            count++;
        }
        this.scanIdx = i;
        this.spCount = count;
    }

    // OBJ height of OAM entry i during the OAM scan. szHist holds the LCDC.2 writes of this line's
    // scan (dot from L at which the write reached the PPU, value), szHist0 the value at L; a write
    // is seen by a sample at dot s if it reached the PPU before s (dot < s).
    // Gambatte SpriteMapper::OamReader::update reads OAM position p (entry p >> 1) at line cycle p
    // (toPosCycles = lineCycles + 1 > p: processed with the size in force before that cycle); the
    // CGB latches the size at both positions of an entry and ORs them, the DMG takes the odd one
    // only. Line cycle 0 is L + 4 (L = line cycle 452 of the line before). LCD::lcdcChange applies
    // the OBJ size at cc + 2 (DMG: second setLcdc; CGB: setLcdc(data, cc + 2); double speed 2 cc =
    // 1 dot); position p sees it if lineCycles(cc + delay) + 1 <= p, i.e. cc < L + 4 + p - delay. The write reaches the PPU here at cc + w, w its phase as writePhase gives it for an
    // OBJ-size write (DMG WP_DMG -2 + PIPE_WP = -1; CGB WP_CGB 0 + PIPE_WP = 1; double speed
    // WP_CGB_2X -2 T + 2 PIPE_WP T = 0): s = p + 4 - delay + w. DMG p = 2i + 1: 2i + 2; CGB p = 2i,
    // 2i + 1: single speed 2i + 3, 2i + 4, double speed 2i + 3, 2i + 4. Gambatte
    // sprites/late_sizechange* (38 cases; DMG 2i + 3 breaks 5, CGB single speed +-1 breaks 2-3).
    objBig(i) {
        const h = this.szHist;
        if (!this.mmu.cgbHardware) {
            const s = (2 * i + 1) + 4 - 2 + (WP_DMG[0] + PIPE_WP);
            let v = this.szHist0;
            for (let k = 0; k < h.length && h[k] < s; k += 2) v = h[k + 1];
            return v;
        }
        const s1 = 2 * i + (this.dsNow() ? 4 - 1 + (WP_CGB_2X[0] + 2 * PIPE_WP) / 2 : 4 - 2 + WP_CGB[0] + PIPE_WP);
        let v1 = this.szHist0, v2 = this.szHist0;
        for (let k = 0; k < h.length; k += 2) {
            if (h[k] < s1) v1 = h[k + 1];
            if (h[k] < s1 + 1) v2 = h[k + 1];
        }
        return v1 | v2;
    }

    // LCDC.2 written during the OAM scan (or in the first dots of mode 3, still within the last
    // entry's samples): record it and redo the entries already scanned whose height changes.
    objSizeEdge(val) {
        const c = this.mode === 3 ? MODE2_DOTS + this.cycles : this.cycles + (this.halfT ? 0.5 : 0);
        this.szHist.push(c, (val & 4) ? 1 : 0);
        let count = -1;
        const y = this.ly;
        for (let i = 0; i < this.scanIdx; i++) {
            if (this.eCnt[i] < 0) continue;
            const b = this.objBig(i);
            if (count < 0) {
                if (b === this.eBig[i]) continue;
                count = this.eCnt[i];
            }
            this.eCnt[i] = count;
            this.eBig[i] = b;
            if (count >= 10) continue;
            const sy = this.eY[i] - 16;
            if (y < sy || y >= sy + (b ? 16 : 8)) continue;
            this.spO[count] = i << 2; this.spX[count] = this.eX[i] - 8; this.spRow[count] = y - sy; count++;
        }
        if (count >= 0) this.spCount = count;
    }

    // Accurate mode: end of the OAM scan. Priority order and height as the fast renderer keeps
    // them (only used if the line is handed to it; the model needs neither).
    scanFinish() {
        const count = this.spCount, spX = this.spX, order = this.spOrder;
        this.spH16 = (this.lcdc & 0x04) !== 0;
        for (let i = 0; i < count; i++) order[i] = i;
        if (count > 1 && (!this.mmu.cgbMode || (this.mmu.opri & 1))) {
            for (let i = 1; i < count; i++) {
                const v = order[i], vx = spX[v];
                let j = i - 1;
                while (j >= 0 && spX[order[j]] > vx) { order[j + 1] = order[j]; j--; }
                order[j + 1] = v;
            }
        }
    }

    // Dots until the next mode change, LY change, STAT/VBlank request, frameComplete or
    // HDMA step; step(n) with n <= this value triggers nothing before its final cycle, and
    // exactly this value triggers the transition. LCD off: <= 456 (next blank-frame tick).
    cyclesUntilNextEvent() {
        let r;
        if (!(this.lcdc & 0x80)) {
            r = FRAME_DOTS - this.cycles;
            return r >= LINE_DOTS ? LINE_DOTS : (r > 0 ? r : 1);
        }
        switch (this.mode) {
            case 2: r = (this.m2a ? M2_LAG : MODE2_DOTS) - this.cycles; break;
            case 3: r = (this.accuracy === 'fast' ? this.mode3Len : this.predictMode3Len()) - this.cycles; break;
            case 0:
                if (this.m0a) { r = 1 - this.cycles; break; }
                if (this.hdmaDue) { r = this.hdmaAt - this.cycles; break; }
                if (this.inV) { r = this.vbNext() - this.cycles; break; }
                if (this.lcdOnLine) { r = LCD_ON_M3 - this.cycles; break; }
                r = LINE_DOTS - MODE2_DOTS - this.mode3Len + this.hbAdj - (this.ly === 143 ? VB_EARLY : 0) - this.cycles;
                break;
            default: r = this.vbNext() - this.cycles; break;
        }
        if (this.lycIrqAt >= 0 && this.lycIrqAt - this.clk < r) r = this.lycIrqAt - this.clk;
        return r > 0 ? r : 1;
    }

    // Mode 2 -> 3: latch per-line state, select sprites, size mode 3.
    // Accurate mode: the OAM scan is already done (scanTo) and the line model starts at dot 0;
    // mode3Len is only known when mode 3 ends (m3End).
    // noScan: first line after LCD on, which has no OAM scan (no objects).
    startMode3(noScan = false) {
        this.lm.g166 = -1; this.lm.g166Seen = false;
        // DMG: the line starts in window mode when a window start is pending (w166S) and the window
        // is enabled; the decision is final at W3_START (w166Settle).
        this.wx166 = !this.mmu.cgbHardware && (this.w166S & 1) !== 0 && (this.lcdc & 0x20) !== 0;
        this.w166Pend = !this.mmu.cgbHardware;
        if (this.winEnM2) { // see winEnableCheck
            this.winEnM2 = false;
            if (this.wy === this.ly && (this.lcdc & 0x20)) this.windowEnableLatch = true;
        }
        this.setMode(3);
        this.lm.slow = false;
        this.lineScx7 = this.scx & 7;
        this.winTriggered = false;
        this.lineBlack = this.stallLock === 1;
        if (this.accuracy !== 'fast') {
            this.scanFinish();
            this.mode3Len = MODE3_MIN; // placeholder until m3End
            this.beginSlow();
            return;
        }
        if (noScan || this.stallLock !== 0) { this.spCount = 0; this.spH16 = (this.lcdc & 0x04) !== 0; } else this.scanSprites();
        this.mode3Len = VARIABLE_MODE3 ? this.computeMode3Len() : MODE3_MIN;
        if (this.wx166) { this.beginSlow(); this.m3Retime(); } // only the dot model starts in window mode
    }



    // End of mode 3: the line is completed LINE_TAIL dots later (flushLine).
    finishLine() {
        this.linePending = true;
    }

    // Draw the line (fast path) or the rest of it (dot model), advance the window line counter.
    flushLine() {
        this.linePending = false;
        const m = this.lm;
        if (m.slow) {
            this.runLine(0x7FFFFFFF, false);
            m.slow = false;
            if (m.winCount) this.windowLine++;
        } else {
            this.renderRange(0, 160);
            if (this.winTriggered) this.windowLine++;
            this.w166Static();
        }
        // first frame after LCD on: not shown (see blankFirstFrame)
        if (this.skipFrame) this.blankLine();
        // drawn during a speed-switch stall without access to video memory (speedStall)
        if (this.lineBlack) {
            this.lineBlack = false;
            if (this.ly < 144) this.pix32.fill(pack(0, 0, 0), this.ly * 160, this.ly * 160 + 160);
        }
    }

    // ---- Mode 3 dot model -------------------------------------------------

    // Pixel transfer in progress: mode 3, or the start of mode 0 before the line is completed.
    // WY written while the LCD is on (lines 0-143): if it matches LY at the next check point
    // (see WY_GRID_*), the window is triggered from there (SameBoy wy_check; within mode 3 from
    // that dot of the line model, wyAt). In mode 3: from a fixed delay after the write instead
    // (see WY2_*). Not modelled: CGB wy_just_checked (state 21).
    // Window switched on (LCDC bit 5) while the LCD is on, lines 0-143, WY = LY: the window is
    // triggered (Gambatte plotPixel starts it at WX when wy2 = LY and the window is enabled, and
    // sets weMaster at the end of the line, M2_LyNon0::f0; SameBoy schedules a WY check on LCDC
    // writes). In HBlank only before that end-of-line check (WIN_EOL_*); in mode 2 if WY = LY
    // still holds as mode 3 starts.
    winEnableCheck() {
        if (this.windowEnableLatch || this.mode === 1 || this.inV || this.lcdOnLine || this.wy !== this.ly) return;
        if (this.mode === 0) {
            const io = this.mmu.ioHandler;
            const eol = LINE_DOTS - (io && io.doubleSpeed ? WIN_EOL_2X : WIN_EOL);
            if (MODE2_DOTS + this.mode3Len + this.cycles < eol) this.windowEnableLatch = true;
            return;
        }
        if (this.mode === 2) { this.winEnM2 = true; return; } // checked as mode 3 starts
        this.windowEnableLatch = true;
        if (this.inPx()) this.m3Retime();
    }

    wyWrite() {
        if (!(this.lcdc & 0x80) || this.windowEnableLatch || this.mode === 1 || this.lcdOnLine) return;
        const io = this.mmu.ioHandler, ds = io && io.doubleSpeed;
        const off = ds ? WY_GRID_2X : this.mmu.cgbHardware ? WY_GRID_CGB : WY_GRID_DMG;
        const dl = this.mode === 2 ? this.cycles : this.mode === 3 ? MODE2_DOTS + this.cycles : MODE2_DOTS + this.mode3Len + this.cycles;
        const at = dl + ((off - dl - 1) & 7) + 1; // the next check point (1-8 dots on)
        if (this.wy !== this.ly) return;
        if (!(this.lcdc & 0x20)) return; // SameBoy wy_check: only with the window enabled
        if (this.mode === 3) { // see WY2_*
            this.wyAt = this.cycles + (ds ? WY2_2X : this.mmu.cgbHardware ? WY2_CGB : WY2_DMG);
            this.m3Retime();
            return;
        }
        if ((this.mode === 3 || this.mode === 2) && at >= MODE2_DOTS && (this.mode === 2 || at < MODE2_DOTS + this.mode3Len)) {
            this.wyAt = at - MODE2_DOTS;
            if (this.mode === 3) this.m3Retime();
        } else if (at < MODE2_DOTS || this.mode !== 2) {
            if (this.mode === 0 && (ds ? WEOLD : WEOLS) && MODE2_DOTS + this.mode3Len + this.cycles >= LINE_DOTS - (ds ? WIN_EOL_2X : WIN_EOL)) return;
            // CGB single speed: the end-of-line cutoff applies to the check point that sees the write, not
            // to the write (window/arg late_wy_FFto0_ly2_2, FFto1_ly2_2, 10to0_ly1_2; double speed:
            // breaks late_wy_FFto0_ly2_ds_1).
            if (this.mode === 0 && this.mmu.cgbHardware && !ds && at >= LINE_DOTS - WIN_EOL) return;
            this.windowEnableLatch = true;
            if (this.inPx()) this.m3Retime();
        }
    }

    inPx() {
        return this.mode === 3 || this.linePending;
    }

    // DMG window start state, w166S = Gambatte PPUPriv::winDrawState (bit 0 win_draw_start, bit 1
    // win_draw_started), tracked for the WX = 166 window (the only start the DMG carries to the next line).
    //  - plotPixel at xpos 166 (runLine, lx 159) with the window triggered (WY): enabled and nothing
    //    started -> start + started, window line + 1; otherwise win_draw_start is set.
    //  - M3Start::f0 (w166Settle, W3_START): start set and window enabled -> the line begins in window
    //    mode (wx166, started); otherwise the state is cleared.
    //  - PPU::setLcdc (writeByte FF40): WE cleared drops win_draw_started if it is the only bit or the
    //    line's pixel transfer has ended (xpos = 168, also before M3Start); WE set with only
    //    win_draw_start pending sets started again and advances the window line.
    // windowLine here runs a line behind Gambatte's winYPos (it is advanced after a window line),
    // so only the setLcdc increment is applied at once: M3Start's is the one the previous line's
    // end of window already made, plotPixel's is the end-of-line one.
    w166Settle() {
        if (!this.w166Pend) return;
        this.w166Pend = false;
        this.w166S = this.wx166 ? 2 : 0;
    }

    // Fast renderer, a line without dot model (no register changed during it): the same plotPixel step.
    w166Static() {
        if (this.mmu.cgbHardware || this.wx !== 166 || !this.windowEnableLatch) return;
        this.w166Settle();
        if (this.w166S === 0 && (this.lcdc & 0x20)) this.w166S = 3; else this.w166S |= 1;
    }

    // A pixel-affecting register is about to change during pixel transfer: switch the line to
    // the dot model (the registers have not changed since mode 3 started, so it can start
    // from dot 0) and run it up to now: the CPU has brought the PPU to the T-cycle at which
    // this register is written (writePhase), so the new value is used from this dot on.
    m3Sync() {
        if (!(this.lcdc & 0x80)) return;
        if (!this.lm.slow) this.beginSlow();
        this.lm.pEnd = -1; // a register changes: m3End's look-ahead is void
        this.runLine(this.mode === 3 ? this.cycles : this.mode3Len + this.cycles, false);
    }

    // BGP/OBP0/OBP1 write in mode 3. DMG: for the pixel output in the dot of the write the
    // palette reads as old | new (SameBoy GB_CONFLICT_PALETTE_DMG).
    m3PalWrite(which, val) {
        this.m3Sync();
        // No OR before pixel 0 is output: the line's first pixel takes the new value at once.
        // Empirical, measured against AGE m3-bg-bgp (DMG-C rows 9 and 21, write at lx 0).
        if (this.mmu.cgbHardware || !(this.lcdc & 0x80) || this.lm.lx <= 0) return;
        const old = which === 0 ? this.bgp : (which === 1 ? this.obp0 : this.obp1);
        if (which === 0) this.bgp = old | val; else if (which === 1) this.obp0 = old | val; else this.obp1 = old | val;
        this.updateDmgPalette(which);
        this.runLine(this.lm.dot + 1, false);
    }

    // Fast mode, after an LCDC/WX change in mode 3: re-derive the mode 3 length from the model.
    // (Accurate mode needs no prediction: m3End decides at every step.)
    m3Retime() {
        if (this.accuracy !== 'fast' || !this.lm.slow || this.mode !== 3) return;
        const m = this.lm;
        const snap = Object.assign({}, m);
        this.runLine(0x7FFFFFFF, true);
        const end = m.end, drawn = m.drawn;
        Object.assign(m, snap);
        let len = end - this.m0Lag();
        if (len > MODE3_MAX) len = MODE3_MAX;
        this.mode3Len = len;
    }

    beginSlow() {
        const m = this.lm;
        m.slow = true;
        m.dot = 0;
        m.lx = -16;
        m.fifoN = 0;
        m.p = PX0 - 8 - FETCH_DOTS; // dummy tile is pushed at PX0 - 8
        m.stage = 3;
        m.lo = m.hi = m.attr = 0;
        m.fTile = m.fAttr = m.fLo = m.fHi = m.fRow = 0;
        m.fWin = false;
        m.stall = 0;
        m.sprPend = -1;
        m.sprIdx = 0;
        m.tileUsed = m.x0Used = m.drawn = false;
        m.outLcdc = m.prevLcdc = this.lcdc;
        m.win = false;
        m.winX = m.bgX = m.winCount = 0;
        m.wxDot = -1;
        m.win0 = (this.lcdc & 0x20) !== 0;
        m.g166 = -1; m.g166Seen = false;
        m.e166 = false; m.hold = 0;
        if (this.wx166) { // DMG: window carried over from WX = 166 on the line before, from tile 1
            m.win = true; m.winX = 1; m.winCount = 1; m.winLx = -99;
        }
        m.insZero = false;
        m.winPre = false;
        m.end = -1;
        m.pEnd = -1;
        m.pDrawn = false;
        m.scyNow = m.scyPrev = this.scy;
        m.scxNow = m.scxPrev = this.scx;
        m.oCol.fill(0);
        // objects in X order, ties by OAM index (spO is in OAM order)
        const ord = m.ord, spX = this.spX, n = this.spCount;
        for (let i = 0; i < n; i++) {
            let j = i - 1;
            while (j >= 0 && spX[ord[j]] > spX[i]) { ord[j + 1] = ord[j]; j--; }
            ord[j + 1] = i;
        }
    }

    // Run the dot model of the current line for dots [m.dot, until). dry: timing only (no
    // VRAM reads, no output, windowLine untouched); the caller restores the state.
    runLine(until, dry) {
        const m = this.lm;
        const spX = this.spX, ord = m.ord, count = this.spCount;
        const dmg = !this.mmu.cgbHardware;
        const objLoAt = dmg ? OBJ_LO_AT : CGB_OBJ_LO_AT;
        // A WY write made in mode 3 counts for the window start check at dot d if d >= wyAt + wyLag. FITTED: wyLag = 1 on
        // the DMG, 0 on the CGB. Gambatte (see WY2_*) has the new WY seen from cc + 3 (DMG) / cc + 7 (CGB), so relative to
        // Gambatte's plotPixel at xpos = WX this check sees a DMG write at Gambatte's own dot and a CGB write one dot early;
        // Gambatte's xpos timeline is the same on both models (M3Start at line cycle 83 + cgb, its spin ends with
        // nextCall(1 - cgb); xpos 167 at line cycle 251 + SCX % 8 on both), so no Gambatte rule gives a model difference
        // here, and the trigger below (lx = WX - 7, enable bit as of the dot before) is the same on both models too.
        // wyLag 0 breaks window/arg/late_wy_FFto2_ly2_scx3_3@dmg, 2 breaks late_wy_10to1_ly1_2, FFto0_ly0_2,
        // FFto2_ly2_2, FFto2_ly2_wx0f_2 (@dmg). A derivation needs the dot of Gambatte's plotPixel(xpos = WX) on this
        // timeline per model.
        const wyLag = dmg ? 1 : 0;
        const late = dmg ? 0 : CGB_DATA_LATE; // (lmFetch is only called when a step is due)
        // pixel output (registers and palettes cannot change during one call)
        const cgb = !!this.mmu.cgbMode, bg32 = cgb ? this.cgbBg32 : this.dmgBg32;
        const plain = (this.sgbOut ? 0 : this.sgbMask) === 0;
        const pix = this.pix32, pixBase = this.ly * 160, oCol = m.oCol;
        let d = m.dot;
        for (; d < until && m.lx < 160; d++) {
            m.scyPrev = m.scyNow; m.scyNow = this.scy; // SCY in the previous dot (CGB-C, see lmFetch)
            m.scxPrev = m.scxNow; m.scxNow = this.scx; // SCX in the previous dot (DMG fine scroll)
            const lcdc = this.lcdc;
            m.prevLcdc = m.outLcdc; // LCDC in the previous dot
            m.outLcdc = lcdc;
            if (m.stall > 0) { // object fetch: pixel output stalls, the BG fetch goes on
                if (m.stage < 3 && d - m.p >= (m.stage === 0 ? F_MAP : (m.stage === 1 ? F_LO : F_HI) + late)) this.lmFetch(d, dry);
                const st = --m.stall;
                if (!dry) {
                    if (st === objLoAt) m.oLo = this.lmObjByte(m.sprPend, 0);
                    else if (st === OBJ_HI_AT) this.selGlitch = m.oHi = this.lmObjByte(m.sprPend, 1);
                    if (st === 0) this.lmObject(m.sprPend);
                }
                continue;
            }
            // Window: starts when the next pixel is at WX - 7; the fetcher restarts. The enable bit
            // must already have been set a dot earlier (both models: Gambatte plotPixel samples it at
            // xpos = WX, one dot before this check: window/late_reenable_scx3_2, _ds_2,
            // late_enable_ly0_ds_2 on the CGB), and on the DMG a window switched on
            // just after that point still starts one pixel late (m3_lcdc_win_en_change_multiple_wx),
            // except in the dot in which WX changes (m3_wx_6_change).
            if (m.hold > 0) { m.hold--; m.p++; continue; } // cancelled window start: fetcher and output paused
            if (dmg && this.w166Pend && d >= W3_START && !dry) this.w166Settle();
            if (dmg && this.wx === 166 && m.lx === 159 && !m.e166) {
                // DMG, WX = 166: no window is drawn on this line, but the window start is noted for the
                // next one (Gambatte plotPixel at xpos 166: with the window enabled and nothing started it
                // starts and advances the window line, otherwise win_draw_start is set; see w166S).
                m.e166 = true;
                if (this.windowEnableLatch || (this.wyAt >= 0 && d >= this.wyAt + wyLag)) {
                    if (this.w166S === 0 && (lcdc & m.prevLcdc & 0x20)) {
                        if (!dry) this.w166S = 3;
                        if (m.winCount++ > 0 && !dry) this.windowLine++;
                    } else if (!dry) this.w166S |= 1;
                }
            }
            // DMG: the window start is decided from the enable bit as of the dot before (Gambatte plotPixel
            // at xpos = WX); when it is cleared in the very next dot the start sequence (6 dots, no window
            // pixels) still runs: the mode 3 of window/late_disable_* stays long (out3), the pixels stay
            // as they are (mealybug m3_lcdc_win_en_change_multiple_wx).
            if (dmg && !m.win && (m.prevLcdc & ~lcdc & 0x20) && m.lx === this.wx - 7 && this.wx !== 166 &&
                (this.windowEnableLatch || (this.wyAt >= 0 && d >= this.wyAt + wyLag))) {
                m.hold = WIN_START_DOTS - 1; m.p++; continue;
            }
            if (!m.win && (lcdc & m.prevLcdc & 0x20) && (this.windowEnableLatch || (this.wyAt >= 0 && d >= this.wyAt + wyLag)) &&
                (m.lx === this.wx - 7 || (dmg && m.lx === this.wx - 6 && d !== m.wxDot))) {
              if (dmg && this.wx === 166) {
                // (handled above)
              } else {
                // CGB: the BG state, restored if the window is switched off during its first fetch
                if (!dmg) {
                    m.winPre = true; m.svLo = m.lo; m.svHi = m.hi; m.svAttr = m.attr; m.svN = m.fifoN;
                    m.svStage = m.stage; m.svP = m.p; m.svBgX = m.bgX; m.svFLo = m.fLo; m.svFHi = m.fHi;
                    m.svFAttr = m.fAttr; m.svFRow = m.fRow; m.svFTile = m.fTile; m.svUsed = m.tileUsed;
                }
                m.win = true;
                // CGB, WX = 166: the mode-0 interrupt source rises a dot later, still in mode 3
                // (SameBoy display.c wx_166_interrupt_glitch: mode_for_interrupt = 0 after the next dot)
                if (!dmg && !dry && this.wx === 166 && m.g166 < 0) m.g166 = d + 1;
                if (m.winCount++ > 0 && !dry) this.windowLine++; // re-activated: next window row
                m.winLx = m.lx;
                m.winX = 0;
                m.fifoN = 0;
                // WX = 0 with SCX % 8 != 0: the window starts a dot later (m3_window_timing_wx_0)
                m.p = (this.wx === 0 && (this.scx & 7)) ? d + 1 : d;
                m.stage = 0;
              }
            }
            // CGB: window switched off before its first tile is pushed: the window start is abandoned,
            // pixels resume from the BG FIFO and the BG fetch goes on where it was (Gambatte
            // StartWindowDraw::inc and handleWinDrawStartReq, CGB only: it keeps plotting pixels when
            // the window is disabled during the window-start fetch). Gambatte window/late_disable_*:
            // the DMG keeps the longer mode 3 (out3), the CGB does not (out0).
            if (m.winPre && !(lcdc & 0x20)) {
                m.winPre = false; m.win = false; m.fWin = false;
                m.lo = m.svLo; m.hi = m.svHi; m.attr = m.svAttr; m.fifoN = m.svN;
                m.stage = m.svStage; m.p = m.svP; m.bgX = m.svBgX; m.fLo = m.svFLo; m.fHi = m.svFHi;
                m.fAttr = m.svFAttr; m.fRow = m.svFRow; m.fTile = m.svFTile; m.tileUsed = m.svUsed;
            }
            if (m.fifoN === 0 && m.stage === 3 && d >= m.p + FETCH_DOTS) {
                if (m.win) m.winPre = false;
                let ins = false;
                if (d === PX0 - 8 && (!m.win || m.winLx === -99)) { // dummy tile: SCX % 8 pixels more will be dropped
                    m.lx = -16;
                    if (!dry) this.lineScx7 = this.scx & 7;
                } else if (dmg && m.win0 && !m.win && !(lcdc & 0x20) && this.windowEnableLatch &&
                    this.wx === (m.lx < -7 ? 0 : m.lx + 7)) {
                    // DMG: window enabled at the start of the line but switched off before WX
                    // matched; when it would have started at a BG tile, one pixel of colour 0
                    // goes out ahead of that tile (Pan Docs "Window"; m3_lcdc_win_en_change_multiple_wx).
                    ins = true;
                }
                m.lo = m.fLo; m.hi = m.fHi; m.attr = m.fAttr;
                m.fifoN = 8;
                m.p = ins ? d + 1 : d;
                m.stage = 0;
                m.tileUsed = false;
                m.insZero = ins;
            }
            if (m.stage < 3 && d - m.p >= (m.stage === 0 ? F_MAP : (m.stage === 1 ? F_LO : F_HI) + late)) this.lmFetch(d, dry);
            if (m.fifoN === 0) continue; // waiting for the fetcher
            // WX matching again while the window is shown, at the start of a window tile:
            // one pixel of colour 0 is inserted.
            if (m.win && m.fifoN === 8 && m.lx === this.wx - 7 && m.lx !== m.winLx && (lcdc & 0x20)) {
                const x = m.lx++;
                if (!dry) this.lmPixel(x, -1, lcdc);
                if (m.lx === 160) m.end = d + 1;
                continue;
            }
            // Objects starting at this pixel (while the fine scroll is discarded: OAM X = 0 matches
            // at the pixel that ends the discard). CGB: fetched whether or not OBJ_EN is set
            // (SameBoy display.c: OBJ_EN || GB_is_cgb; the mixer hides them, see lmPixel).
            const ox = m.lx < -8 ? m.lx + 8 - (this.scx & 7) : m.lx;
            while (m.sprIdx < count && spX[ord[m.sprIdx]] < ox) m.sprIdx++;
            if (m.sprIdx < count && spX[ord[m.sprIdx]] === ox) {
                const s = ord[m.sprIdx++];
                if ((lcdc & 0x02) || !dmg) {
                    let st;
                    if (ox === -8) { // OAM X = 0
                        st = m.x0Used ? 6 : 11;
                        m.x0Used = true;
                        // The object fetch leaves the BG fetcher past its tile-data step (SameBoy display.c: the
                        // fetch waits until fetcher_state >= GET_TILE_DATA_HIGH_T2), so a later object on this
                        // tile (X = 1..7 after X = 0) pays only the 6 dots, like a second object on any tile.
                        m.tileUsed = true;
                    } else {
                        const j = 8 - m.fifoN;
                        st = (m.tileUsed || j >= 5) ? 6 : 11 - j;
                        m.tileUsed = true;
                    }
                    // Objects at the last pixel (OAM X = 167): the mode-0 interrupt source rises when that
                    // pixel would have been pushed without them (the request a dot later, as at a line's
                    // end), while STAT still reads mode 3 through their fetches (Gambatte: the mode-0
                    // interrupt is scheduled at xpos 166 (predictedNextXposTime(lcd_hres + 6)), before
                    // the object fetches of xpos 167; sprites/10spritesPrLine_10xposA7_m0irq_2 and
                    // _m3stat_1/2, window/m2int_wxA6_spxA7_m0irq_2, DMG and CGB). OAM X = 166 is
                    // fetched before it (10xposA6_m0irq_*).
                    if (ox === 159 && !dry && m.g166 < 0) m.g166 = d + 1;
                    m.stall = st - 1;
                    m.sprPend = s;
                    m.drawn = true;
                    continue;
                }
            }
            if (m.insZero) { // glitch pixel (see the tile push above)
                m.insZero = false;
                const x = m.lx++;
                if (!dry) this.lmPixel(x, -1, lcdc);
                if (m.lx === 160) m.end = d + 1;
                continue;
            }
            // Fine scroll (SameBoy render_pixel_if_possible): from the dummy tile on, pixels are
            // dropped until the position's low 3 bits equal SCX's, compared with SCX live at every
            // pop; no match by position -9: the count restarts (8 pixels more, mode 3 longer).
            // The DMG compares SCX as of the previous dot, the CGB SCX as of this dot: Gambatte
            // ppu.cpp M3Start::f1 tests xpos % 8 == scx % 8 at line cycle m3StartLineCycle(cgb) +
            // xpos = 83 + cgb + xpos, a dot earlier on the DMG than on the CGB, and then realigns
            // both models' tile loops (nextCall(1 - cgb): xpos 167 at the same line cycle). The
            // line model compares at the same dot on both models and SCX writes reach it at the
            // same distance from Gambatte's scxChange on both (SCROLL_LEAD), so the DMG compare
            // sees SCX one dot earlier. Gambatte enable_display/ly0_late_scx7_m3stat_scx3_2 (DMG
            // out84 vs CGB, same write cycle), scx_during_m3/scx_0761c0_2/3, scx_m3_extend_1
            // (DMG; live SCX on the DMG breaks these 4).
            if (m.lx < -8) {
                if ((m.lx & 7) === ((dmg ? m.scxPrev : this.scx) & 7)) {
                    m.lx = -8;
                    if (!dry) this.lineScx7 = this.scx & 7;
                } else if (m.lx === -9) {
                    m.fifoN--;
                    m.lx = -16;
                    continue;
                }
            }
            // Pop one pixel (DMG: BG_EN / OBJ_EN reach the mixer a T-cycle after the other
            // LCDC bits, see preWrite).
            const i = 8 - m.fifoN--;
            const x = m.lx++;
            if (!dry) {
                if (plain && x >= 0 && oCol[x + 8] === 0) { // common case of lmPixel, inlined
                    const bit = 7 - i;
                    const col = ((m.lo >> bit) & 1) | (((m.hi >> bit) & 1) << 1);
                    pix[pixBase + x] = cgb ? bg32[((m.attr & 7) << 2) + col]
                        : ((lcdc & 0x01) ? bg32[col] : this.colors32[0]);
                } else this.lmPixel(x, i, lcdc);
            }
            if (m.lx === 160) m.end = d + 1;
        }
        m.dot = d;
    }

    // BG/window fetcher steps due at dot d.
    lmFetch(d, dry) {
        const m = this.lm;
        const j = d - m.p;
        const lcdc = this.lcdc;
        const mmu = this.mmu;
        const vram = mmu.vram;
        if (m.stage === 0) {
            if (j < F_MAP) return;
            m.stage = 1;
            if (m.win && !(lcdc & 0x20)) m.win = false; // window switched off: back to BG
            m.fWin = m.win;
            if (dry) return;
            let a;
            if (m.win) {
                const wl = this.windowLine;
                a = ((lcdc & 0x40) ? 0x1C00 : 0x1800) + (((wl >> 3) & 0x1F) << 5) + (m.winX++ & 0x1F);
                m.fRow = wl & 7;
            } else {
                const y = (this.ly + this.scy) & 0xFF;
                // Tile column from the whole SCX and the pixel position (SameBoy fetcher, GET_TILE_T1:
                // (SCX + position_in_line + 8 - (CGB && no object fetch)) / 8; position < -8, i.e. the
                // first tile: SCX / 8). Its T1 is a dot after the push here, so one pixel more has been
                // popped, unless an object starts at this pixel. So an SCX write whose low bits differ
                // from the latched fine scroll can move the next tile by one column (Gambatte
                // scx_during_m3, AGE m3-bg-scx); with SCX unchanged this is SCX / 8 + tile number.
                let k = m.sprIdx;
                const spX = this.spX, ord = m.ord, cnt = this.spCount;
                const ox = m.lx < -8 ? m.lx + 8 - (this.scx & 7) : m.lx;
                while (k < cnt && spX[ord[k]] < ox) k++;
                const obj = ((lcdc & 0x02) || mmu.cgbHardware) && k < cnt && spX[ord[k]] === ox && m.fifoN > 0;
                const pos = m.lx + (obj || m.fifoN === 0 ? 0 : 1);
                const tx = pos < -8 ? (this.scx >> 3) : ((this.scx + pos + 8 - (!obj && mmu.cgbHardware ? 1 : 0)) >> 3);
                m.bgX++;
                a = ((lcdc & 0x08) ? 0x1C00 : 0x1800) + ((y >> 3) << 5) + (tx & 0x1F);
                m.fRow = y & 7;
            }
            m.fTile = vram[a];
            m.fAttr = mmu.cgbMode ? vram[a + 0x2000] : 0;
        }
        if (m.stage === 1 || m.stage === 2) {
            const hiStep = m.stage === 2;
            if (j < (hiStep ? F_HI : F_LO) + (mmu.cgbHardware ? CGB_DATA_LATE : 0)) return;
            m.stage++;
            if (dry) return;
            let row = m.fRow;
            // DMG and CGB-C: SCY is read again for each bitplane; CGB-D/E use the row latched at the
            // tile map read (SameBoy: fetcher_y for models > CGB_C). CGB-C takes SCY as of the dot
            // before the data read, i.e. at the DMG read dot (mealybug m3_scy_change2 and
            // m3_scy_change both match their cgb_c images with this rule).
            if (!m.fWin) {
                if (!mmu.cgbHardware) row = (this.ly + this.scy) & 7;
                else if (this.cgbRevision === 'C') row = (this.ly + m.scyPrev) & 7;
            }
            const attr = m.fAttr;
            if (attr & 0x40) row = 7 - row;
            const t = m.fTile;
            // CGB: TILE_SEL reaches the fetcher a dot after the other LCDC bits (m3_lcdc_tile_sel_change)
            const sel = mmu.cgbHardware ? m.prevLcdc : lcdc;
            let a = (sel & 0x10) ? (t << 4) : (0x1000 + (((t ^ 0x80) - 0x80) << 4));
            a += (row << 1) + (hiStep ? 1 : 0) + ((attr & 0x08) ? 0x2000 : 0);
            // CGB, TILE_SEL changed in the dot of the read (Mealybug PPU documentation, "TILE_SEL"):
            // set: the byte last read through $8000 addressing (object or BG tile data) is used;
            // cleared: the tile index is read as data, and the $8000-addressed byte is latched.
            // (Only lines drawn by this model update the latch.)
            let v;
            if (!mmu.cgbHardware) v = vram[a];
            else if (!((sel ^ lcdc) & 0x10)) {
                v = vram[a];
                if (sel & 0x10) this.selGlitch = v;
            } else if (lcdc & 0x10) v = this.selGlitch;
            else {
                v = t;
                this.selGlitch = vram[(t << 4) + (row << 1) + (hiStep ? 1 : 0) + ((attr & 0x08) ? 0x2000 : 0)];
            }
            if (attr & 0x20) v = REV8[v];
            if (hiStep) m.fHi = v; else m.fLo = v;
            if (hiStep) return;
            if (j >= F_HI) this.lmFetch(d, dry);
        }
    }

    // Object tile data read (hi: 0 = low bitplane, 1 = high), with the OBJ size as of now.
    // OAM DMA in progress: tile number and attributes come from the 16-bit word the DMA is
    // writing (Pan Docs "OAM DMA Transfer"; lmObjOam gives the offset to read them from).
    lmObjOam(s) {
        const mmu = this.mmu;
        if (mmu.dmaActive) { const w = mmu.dmaOamWord(); if (w >= 0) return w - 2; }
        return this.spO[s];
    }

    lmObjByte(s, hi) {
        const mmu = this.mmu;
        const o = this.lmObjOam(s);
        const attr = mmu.oam[o + 3];
        const h16 = (this.lcdc & 0x04) !== 0;
        let t = mmu.oam[o + 2];
        if (!hi) this.busY = t; // the tile byte travels over the scan's Y bus (SameBoy display.c, object fetch: mode2_y_bus)
        let py = this.spRow[s] & (h16 ? 15 : 7);
        if (attr & 0x40) py ^= h16 ? 15 : 7;
        if (h16) t &= 0xFE;
        const v = mmu.vram[((mmu.cgbMode && (attr & 0x08)) ? 0x2000 : 0) + (t << 4) + (py << 1) + hi];
        return (attr & 0x20) ? REV8[v] : v;
    }

    // Object fetch done: merge its row into the object pixels ahead of the beam.
    lmObject(s) {
        const m = this.lm;
        const mmu = this.mmu;
        const cgb = !!mmu.cgbMode;
        const o = this.spO[s];
        const attr = mmu.oam[this.lmObjOam(s) + 3];
        const b1 = m.oLo, b2 = m.oHi;
        const a = (cgb ? ((attr & 7) << 2) : ((attr & 0x10) ? 4 : 0)) | (attr & 0x80);
        const cgbPrio = cgb && !(mmu.opri & 1);
        const oCol = m.oCol, oAttr = m.oAttr, oIdx = m.oIdx;
        const min = m.lx + 8;
        let pos = this.spX[s] + 8;
        for (let bit = 7; bit >= 0; bit--, pos++) {
            if (pos < min) continue;
            const col = ((b1 >> bit) & 1) | (((b2 >> bit) & 1) << 1);
            if (col === 0) continue;
            if (oCol[pos] === 0 || (cgbPrio && o < oIdx[pos])) {
                oCol[pos] = col; oAttr[pos] = a; oIdx[pos] = o;
            }
        }
    }

    // Output pixel x (< 0: discarded) from FIFO position i (-1: colour 0), mixing in the
    // object pixel.
    lmPixel(x, i, lcdc) {
        const m = this.lm;
        const oc = x >= -8 ? m.oCol[x + 8] : 0;
        if (x < 0) { if (oc) m.oCol[x + 8] = 0; return; }
        const cgb = !!this.mmu.cgbMode;
        const bit = 7 - i;
        let col = i < 0 ? 0 : ((m.lo >> bit) & 1) | (((m.hi >> bit) & 1) << 1);
        let color;
        if (cgb) color = this.cgbBg32[((m.attr & 7) << 2) + col];
        else if (lcdc & 0x01) color = this.dmgBg32[col];
        else { col = 0; color = this.colors32[0]; }
        if (oc) {
            m.oCol[x + 8] = 0;
            const oa = m.oAttr[x + 8];
            if (!(lcdc & 0x02)) { /* objects switched off: fetched pixels are not shown */ }
            else if ((cgb && !(lcdc & 0x01)) || col === 0 || !((cgb && (m.attr & 0x80)) || (oa & 0x80))) {
                color = (cgb ? this.cgbObj32 : this.dmgObj32)[(oa & 0x7F) + oc];
            }
        }
        const mask = this.sgbOut ? 0 : this.sgbMask; // SGB output: masked when the frame is coloured
        if (mask === 1) return;
        if (mask === 2 || mask === 3) color = mask === 2 ? pack(0, 0, 0) : pack(255, 255, 255);
        this.pix32[this.ly * 160 + x] = color;
    }

    // OAM scan: first 10 objects on this line in OAM order, plus priority order.
    scanSprites() {
        const oam = this.mmu.oam;
        const y = this.ly;
        const h16 = (this.lcdc & 0x04) !== 0;
        const height = h16 ? 16 : 8;
        const spO = this.spO, spX = this.spX, spRow = this.spRow, order = this.spOrder;
        let count = 0;
        for (let i = 0; i < 40 && count < 10; i++) {
            const o = i << 2;
            const sy = oam[o] - 16;
            if (y < sy || y >= sy + height) continue;
            spO[count] = o;
            spX[count] = oam[o + 1] - 8;
            spRow[count] = y - sy;
            order[count] = count;
            count++;
        }
        this.spCount = count;
        this.spH16 = h16;
        if (count === 0) return;
        this.sprDone.fill(0);

        // Priority order, winner first. Entries are already in OAM index order.
        // CGB (OPRI bit0 = 0): OAM index. DMG / OPRI=1: smaller X, then OAM index.
        if (!this.mmu.cgbMode || (this.mmu.opri & 1)) {
            for (let i = 1; i < count; i++) {
                const v = order[i];
                const vx = spX[v];
                let j = i - 1;
                while (j >= 0 && spX[order[j]] > vx) { order[j + 1] = order[j]; j--; }
                order[j + 1] = v;
            }
        }
    }

    // Pan Docs "Mode 3 length" approximation (registers as at the start of mode 3).
    computeMode3Len() {
        let len = MODE3_MIN + this.lineScx7;
        const lcdc = this.lcdc;
        const wx = this.wx;
        let winStart = 999;
        if ((lcdc & 0x20) && this.windowEnableLatch && wx <= 166) {
            len += 6;
            if (wx === 0 && this.lineScx7) len++; // see runLine
            winStart = wx - 7; // < 0 for WX < 7: objects left of the screen see window tiles too
        }
        const count = this.spCount;
        if (count && ((lcdc & 0x02) || this.mmu.cgbHardware)) { // CGB: fetched with OBJ_EN clear too (runLine)
            // objects in X order (insertion sort of <= 10 entries)
            const spX = this.spX, ord = this.penOrder, seen = this.penSeen;
            for (let i = 0; i < count; i++) {
                let j = i - 1;
                while (j >= 0 && spX[ord[j]] > spX[i]) { ord[j + 1] = ord[j]; j--; }
                ord[j + 1] = i;
            }
            let nSeen = 0, drawn = false;
            const scx = this.scx;
            for (let k = 0; k < count; k++) {
                const x = spX[ord[k]];       // screen X of the leftmost pixel (-8..247)
                if (x >= 160) continue;      // OAM X >= 168: not drawn, no penalty
                let key, rem;
                if (x === -8) {
                    // OAM X = 0: 11 dots regardless of SCX for the first such object; further
                    // objects at X = 0 share its fetch like objects on the same tile (6 dots).
                    key = 0x200;
                    rem = 7;
                } else if (x >= winStart) {
                    const c = x - wx + 7;    // window coordinate
                    key = 0x100 | ((c >> 3) & 0xFF);
                    rem = 7 - (c & 7);
                } else {
                    const c = x + scx;       // background coordinate (may be < 0 near x=0)
                    key = (c >> 3) & 0xFF;
                    rem = 7 - (c & 7);
                }
                let dup = false;
                for (let s = 0; s < nSeen; s++) if (seen[s] === key) { dup = true; break; }
                if (!dup) {
                    seen[nSeen++] = key;
                    if (rem > 2) len += rem - 2;
                    // OAM X = 0: its fetch leaves the tile then in the FIFO (BG X SCX - 8 .. SCX - 1)
                    // fetched (see runLine); objects at X 1-7 still on it pay 6 dots
                    if (x === -8) seen[nSeen++] = -8 >= winStart ? 0x100 | (((-1 - wx) >> 3) & 0xFF) : ((scx - 8) >> 3) & 0xFF;
                }
                len += 6;
                drawn = true;
            }
        }
        len += 1 - this.m0Lag(); // double speed: STAT mode 0 a dot after the last pixel
        return len > MODE3_MAX ? MODE3_MAX : len;
    }

    // ---- SGB hooks ------------------------------------------------------

    setSgbMask(mode) {
        this.sgbMask = mode & 3;
        this.sgbFreezeFrames = 0;
    }

    // PAL_TRN: capture 4KB of tile data currently in VRAM as system palette memory.
    sgbPaletteTransfer() {
        const vram = this.mmu.vram;
        const base = (this.lcdc & 0x10) ? 0x0000 : 0x0800;
        for (let i = 0; i < 2048; i++) {
            this.sgbPalettes[i] = vram[base + i * 2] | (vram[base + i * 2 + 1] << 8);
        }
        this.sgbPalettesLoaded = true;
    }

    // Set SGB palette idx (0..3) to four BGR555 colours. Only palette 0 is used for display
    // (no attribute files), applied to the whole DMG screen.
    setSgbPalette(idx, colors) {
        if (!colors || idx < 0 || idx > 3) return;
        for (let i = 0; i < 4; i++) this.sgbPal[idx * 4 + i] = colors[i] & 0x7FFF;
        this.sgbColorEnabled = true;
        this.rebuildDmgPalettes();
    }

    // PAL_SET: pick four palettes out of the system palette memory
    sgbPaletteSet(ids) {
        if (!this.sgbPalettesLoaded) return;
        for (let p = 0; p < 4; p++) {
            const base = (ids[p] & 0x1FF) * 4;
            this.setSgbPalette(p, [this.sgbPalettes[base], this.sgbPalettes[base + 1],
                this.sgbPalettes[base + 2], this.sgbPalettes[base + 3]]);
        }
    }

    // ---- Rendering ------------------------------------------------------

    // Draw pixels [x0, x1) of the current line with the current register values.
    renderRange(x0, x1) {
        // Window state must advance even when the SGB mask hides the picture.
        const winStart = this.windowStartIn(x0, x1);
        const mask = this.sgbOut ? 0 : this.sgbMask; // SGB output: masked when the frame is coloured
        if (mask === 1) return; // Freeze: keep previous frame
        if (mask === 2 || mask === 3) {
            const base = this.ly * 160;
            this.pix32.fill(mask === 2 ? pack(0, 0, 0) : pack(255, 255, 255), base + x0, base + x1);
            return;
        }
        this.renderBackground(x0, x1, winStart);
        this.renderSprites(x0, x1);
    }

    // First pixel in [x0, x1) that shows the window (x1 if none). The window starts when the
    // beam reaches WX-7 while it is enabled; once started on a line it may be switched off
    // and on again (LCDC bit 5) and resumes at the same window coordinates.
    windowStartIn(x0, x1) {
        const wx = this.wx;
        if (!(this.lcdc & 0x20) || wx > 166 || !this.windowEnableLatch) return x1;
        const start = wx < 7 ? 0 : wx - 7;
        if (start >= x1) return x1;
        if (start < x0) {
            if (!this.winTriggered) return x1; // enabled after WX was passed: not this line
            return x0;
        }
        this.winTriggered = true;
        return start;
    }

    renderBackground(x0 = 0, x1 = 160, winStart = this.windowStartIn(x0, x1)) {
        const mmu = this.mmu;
        const vram = mmu.vram;
        const cgb = !!mmu.cgbMode;
        const lcdc = this.lcdc;
        const y = this.ly;
        const out = this.pix32;
        const lineBase = y * 160;
        const bgIdx = this.bgIdx;
        const bgPrio = this.bgPrio;
        const wx = this.wx;
        const winY = this.windowLine;

        // DMG with BG/window disabled: blank of shade 0
        if (!cgb && !(lcdc & 0x01)) {
            out.fill(this.colors32[0], lineBase + x0, lineBase + x1);
            bgIdx.fill(0, x0, x1);
            bgPrio.fill(0, x0, x1);
            return;
        }

        const pal32 = cgb ? this.cgbBg32 : this.dmgBg32;
        const signed = !(lcdc & 0x10);

        // Segment 1: background [x0, winStart); Segment 2: window [winStart, x1)
        for (let seg = 0; seg < 2; seg++) {
            let x, xe, coordX0, mapBase, rowOff, fineY;
            if (seg === 0) {
                x = x0; xe = winStart;
                coordX0 = this.scx;
                mapBase = (lcdc & 0x08) ? 0x1C00 : 0x1800;
                const yy = y + this.scy;
                rowOff = ((yy >> 3) & 0x1F) << 5;
                fineY = yy & 7;
            } else {
                x = winStart; xe = x1;
                coordX0 = 7 - wx;
                mapBase = (lcdc & 0x40) ? 0x1C00 : 0x1800;
                rowOff = ((winY >> 3) & 0x1F) << 5;
                fineY = winY & 7;
            }

            while (x < xe) {
                const cx = coordX0 + x;
                const fx = cx & 7;
                let n = 8 - fx;
                if (n > xe - x) n = xe - x;
                const mapOff = mapBase + rowOff + ((cx >> 3) & 0x1F);
                let tileId = vram[mapOff];
                let ty = fineY, bankOff = 0, palBase = 0, xFlip = false, prio = 0;
                if (cgb) {
                    const attr = vram[mapOff + 0x2000];
                    palBase = (attr & 7) << 2;
                    bankOff = (attr & 0x08) ? 0x2000 : 0;
                    xFlip = (attr & 0x20) !== 0;
                    if (attr & 0x40) ty = 7 - ty;
                    prio = (attr & 0x80) ? 1 : 0;
                }
                if (signed && tileId > 127) tileId -= 256;
                const tOff = (signed ? 0x1000 : 0) + tileId * 16 + ty * 2 + bankOff;
                const b1 = vram[tOff];
                const b2 = vram[tOff + 1];
                for (let i = 0; i < n; i++) {
                    const bit = xFlip ? (fx + i) : (7 - fx - i);
                    const col = ((b1 >> bit) & 1) | (((b2 >> bit) & 1) << 1);
                    bgIdx[x] = col;
                    bgPrio[x] = prio;
                    out[lineBase + x] = pal32[palBase + col];
                    x++;
                }
            }
        }
    }

    // Objects selected by scanSprites(), clipped to pixels [x0, x1). Tile number, attributes
    // and tile data are read now (current OAM/VRAM/palettes); LCDC bit 1 is checked per range.
    renderSprites(x0 = 0, x1 = 160) {
        const lcdc = this.lcdc;
        const count = this.spCount;
        if (!(lcdc & 0x02) || count === 0) return;

        const mmu = this.mmu;
        const oam = mmu.oam;
        const vram = mmu.vram;
        const cgb = !!mmu.cgbMode;
        const h16 = this.spH16;
        const height = h16 ? 16 : 8;
        const spO = this.spO, spX = this.spX, spRow = this.spRow, order = this.spOrder;

        // Resolve per pixel: first sprite in priority order with an opaque pixel wins,
        // then BG priority is applied to that winner only. sprDone is cleared per line.
        const out = this.pix32;
        const lineBase = this.ly * 160;
        const bgIdx = this.bgIdx, bgPrio = this.bgPrio, done = this.sprDone;
        const masterPrio = cgb && !(lcdc & 0x01); // CGB: BG loses all priority
        const obj32 = cgb ? this.cgbObj32 : this.dmgObj32;

        for (let k = 0; k < count; k++) {
            const s = order[k];
            const sx0 = spX[s];
            if (sx0 >= x1 || sx0 + 8 <= x0) continue;
            const o = spO[s];
            const attr = oam[o + 3];
            let py = spRow[s];
            if (attr & 0x40) py = height - 1 - py;
            let t = oam[o + 2];
            if (h16) t &= 0xFE;
            if (py >= 8) { py -= 8; t += 1; }
            const addr = ((cgb && (attr & 0x08)) ? 0x2000 : 0) + t * 16 + py * 2;
            const b1 = vram[addr], b2 = vram[addr + 1];
            const xFlip = (attr & 0x20) !== 0;
            const behind = (attr & 0x80) !== 0;
            const palBase = cgb ? ((attr & 7) << 2) : ((attr & 0x10) ? 4 : 0);
            const pe = x1 - sx0 < 8 ? x1 - sx0 : 8;
            for (let px = x0 > sx0 ? x0 - sx0 : 0; px < pe; px++) {
                const sx = sx0 + px;
                if (done[sx]) continue;
                const bit = xFlip ? px : (7 - px);
                const col = ((b1 >> bit) & 1) | (((b2 >> bit) & 1) << 1);
                if (col === 0) continue;
                done[sx] = 1;
                if (!masterPrio && bgIdx[sx] !== 0 && (bgPrio[sx] || behind)) continue;
                out[lineBase + sx] = obj32[palBase + col];
            }
        }
    }

    renderFrame() {
        if (!this.ctx) return;
        // SGB / colour: with an SGB border the SGB draws the 256x224 picture itself
        if (this.sgbOut && this.sgbOut.borderShown) this.sgbOut.present(this.ctx);
        else this.ctx.putImageData(this.frameBuffer, 0, 0);
    }

    // ---- Save states ----------------------------------------------------

    save() {
        return {
            lcdc: this.lcdc,
            stat: this.stat,
            scy: this.scy,
            scx: this.scx,
            ly: this.ly,
            lyc: this.lyc,
            bgp: this.bgp,
            obp0: this.obp0,
            obp1: this.obp1,
            wy: this.wy,
            wx: this.wx,
            cgbBgPal: Array.from(this.cgbBgPal),
            cgbObjPal: Array.from(this.cgbObjPal),
            bgpi: this.bgpi,
            obpi: this.obpi,
            mode: this.mode,
            cycles: this.cycles,
            frameComplete: this.frameComplete,
            statLine: this.statLine,
            tl: 2, tl2: 3, // timeline version (see the line timeline; absent: the earlier one); tl2 3: line 153 steps
            m2a: this.m2a, m0a: this.m0a, m2v144: this.m2v144, line143: this.line143, hold144: this.hold144, k144: this.k144, cmpBlock: this.cmpBlock, winEnM2: this.winEnM2, inV: this.inV, vline: this.vline, vstep: this.vstep,
            hbAdj: this.hbAdj, hdmaAt: this.hdmaAt, lycLine: this.lycLine, wyAt: this.wyAt,
            irqAge: Math.min(1000, this.irqAge()),
            windowLine: this.windowLine,
            windowEnableLatch: this.windowEnableLatch,
            sgbMask: this.sgbMask,
            sgbFreezeFrames: this.sgbFreezeFrames,
            sgbColorEnabled: this.sgbColorEnabled,
            sgbPal: Array.from(this.sgbPal),
            sgbPalettesLoaded: this.sgbPalettesLoaded,
            sgbPalettes: this.sgbPalettesLoaded ? Array.from(this.sgbPalettes) : null,
            // incremental line state (absent in older states). Accurate mode in mode 3: the
            // length the line will have if nothing changes, so a 'fast' PPU can resume it.
            mode3Len: (this.accuracy !== 'fast' && this.mode === 3 && (this.lcdc & 0x80) && this.lm.slow)
                ? this.predictMode3Len() : this.mode3Len,
            accuracy: this.accuracy,
            scanIdx: this.scanIdx,
            // OAM scan entries read so far and this line's OBJ size writes (objSizeEdge)
            eCnt: Array.from(this.eCnt), eY: Array.from(this.eY), eX: Array.from(this.eX), eBig: Array.from(this.eBig),
            szHist: this.szHist.slice(), szHist0: this.szHist0,
            busY: this.busY, busX: this.busX,
            lineScx7: this.lineScx7,
            selGlitch: this.selGlitch,
            hdmaDue: this.hdmaDue,
            lm: this.lm.slow ? this.saveLineModel() : null,
            linePending: this.linePending,
            winTriggered: this.winTriggered,
            wx166: this.wx166, w166S: this.w166S, w166Pend: this.w166Pend, l0m1: this.l0m1, m2Hold: this.m2Hold, statKeep: this.statKeep, statHold: this.statHold, statLate: this.statLate,
            lycIrqAt: this.lycIrqAt >= 0 ? this.lycIrqAt - this.clk : -1, // dots from now
            vClr: this.vClr,
            wyLs: this.wyLs,
            dsLast: this.dsLast,
            skipFrame: this.skipFrame,
            lyCmp: this.lyCmp,
            lcdOnLine: this.lcdOnLine,
            m3First: this.m3First,
            cgbRevision: this.cgbRevision,
            halfT: this.halfT,
            stallLock: this.stallLock,
            lineBlack: this.lineBlack,
            spH16: this.spH16,
            spO: Array.from(this.spO.subarray(0, this.spCount)),
            spX: Array.from(this.spX.subarray(0, this.spCount)),
            spRow: Array.from(this.spRow.subarray(0, this.spCount)),
            spOrder: Array.from(this.spOrder.subarray(0, this.spCount)),
            // pixels of a partly drawn line (not otherwise part of the state)
            linePixels: (this.lm.slow && this.lm.lx > 0 && this.ly < 144)
                ? Array.from(this.pix32.subarray(this.ly * 160, this.ly * 160 + Math.min(160, this.lm.lx))) : null
        };
    }

    saveLineModel() {
        const out = {};
        for (const [k, v] of Object.entries(this.lm)) out[k] = ArrayBuffer.isView(v) ? Array.from(v) : v;
        return out;
    }

    loadLineModel(data) {
        const m = this.lm;
        m.slow = false;
        m.oCol.fill(0);
        if (!data || typeof data !== 'object' || !this.inPx()) return;
        for (const [k, v] of Object.entries(m)) {
            if (!(k in data)) continue;
            if (ArrayBuffer.isView(v)) { if (Array.isArray(data[k])) v.set(data[k].slice(0, v.length)); }
            else if (typeof data[k] === typeof v) m[k] = data[k];
        }
    }

    load(data) {
        if (!data) return;
        this.lcdc = data.lcdc ?? 0;
        this.stat = data.stat ?? 0;
        this.scy = data.scy ?? 0;
        this.scx = data.scx ?? 0;
        this.ly = data.ly ?? 0;
        this.lyc = data.lyc ?? 0;
        this.bgp = data.bgp ?? 0;
        this.obp0 = data.obp0 ?? 0;
        this.obp1 = data.obp1 ?? 0;
        this.wy = data.wy ?? 0;
        this.wx = data.wx ?? 0;
        if (data.cgbBgPal) this.cgbBgPal.set(data.cgbBgPal.slice(0, 64));
        if (data.cgbObjPal) this.cgbObjPal.set(data.cgbObjPal.slice(0, 64));
        this.bgpi = data.bgpi ?? 0;
        this.obpi = data.obpi ?? 0;
        this.mode = data.mode ?? 2;
        this.cycles = data.cycles ?? 0;
        this.frameComplete = !!data.frameComplete;
        this.windowLine = data.windowLine || 0;
        this.windowEnableLatch = !!data.windowEnableLatch;
        this.sgbMask = data.sgbMask || 0;
        this.sgbFreezeFrames = data.sgbFreezeFrames || 0;
        this.sgbColorEnabled = !!data.sgbColorEnabled;
        this.sgbPal.fill(0);
        if (data.sgbPal) this.sgbPal.set(data.sgbPal.slice(0, 16));
        this.sgbPalettes.fill(0);
        this.sgbPalettesLoaded = !!(data.sgbPalettesLoaded && data.sgbPalettes);
        if (this.sgbPalettesLoaded) this.sgbPalettes.set(data.sgbPalettes.slice(0, 2048));

        this.rebuildAllPalettes();

        this.skipFrame = !!data.skipFrame;
        this.initTimeline();
        this.lycLine = (this.stat & 0x04) !== 0;
        if (data.tl === 2) {
            this.m2a = !!data.m2a && this.mode === 2;
            this.m0a = !!data.m0a && this.mode === 0;
            this.m2v144 = data.m2v144 !== false;
            this.line143 = !!data.line143;
            this.hold144 = !!data.hold144;
            this.cmpBlock = !!data.cmpBlock;
            this.k144 = typeof data.k144 === 'number' ? data.k144 : -1;
            this.winEnM2 = !!data.winEnM2 && this.mode === 2;
        this.wyLs = !!data.wyLs && this.mode === 2;
            this.inV = !!data.inV && (this.mode === 1 || this.mode === 0);
            this.vline = this.inV ? Math.min(153, Math.max(144, data.vline | 0)) : 0;
            this.vstep = Math.min(5, Math.max(0, data.vstep | 0));
            if (this.inV && this.vline === 153 && !(data.tl2 >= 3) && this.vstep >= 2 && !(this.vstep === 2 && this.ly === 153)) this.vstep++;
            this.hbAdj = data.hbAdj === LCD_ON_HB_ADJ ? LCD_ON_HB_ADJ : 0;
            this.hdmaAt = Math.min(8, Math.max(0, data.hdmaAt | 0));
            this.irqT = this.clk - Math.min(1000, Math.max(0, data.irqAge === undefined ? 1000 : data.irqAge | 0));
            this.wyAt = typeof data.wyAt === 'number' ? Math.min(456, Math.max(-1, data.wyAt | 0)) : -1;
            this.lycLine = !!data.lycLine;
        } else if (this.mode === 1) {
            // Older states counted VBlank lines from L (and wrapped LY in line 153 at once):
            // continue from the same point of the line in this timeline (V = L - 3).
            this.inV = true;
            this.vline = data.lyWrapped ? 153 : Math.min(153, Math.max(144, this.ly));
            this.cycles += VB_EARLY;
            this.vstep = this.vline === 144 ? 3 : 0;
        }
        this.lyCmp = Number.isInteger(data.lyCmp) && data.lyCmp >= -2 && data.lyCmp <= 153 ? data.lyCmp : -2;
        this.lcdOnLine = !!data.lcdOnLine;
        this.m3First = !!data.m3First && this.mode === 3; // absent in older states
        this.cgbRevision = data.cgbRevision === 'C' ? 'C' : 'D'; // absent in older states
        this.halfT = data.halfT === 1 ? 1 : 0; // absent in older states
        this.dsLast = typeof data.dsLast === 'boolean' ? data.dsLast : undefined; // speed seen at the last tick (see speedChanged)
        this.stallLock = data.stallLock === 1 || data.stallLock === 2 ? data.stallLock : 0;
        this.lineBlack = !!data.lineBlack;
        // absent in older states: their lines were completed when mode 3 ended
        this.linePending = !!data.linePending && this.mode === 0 && (this.lcdc & 0x80) !== 0;
        this.selGlitch = 0;
        this.hdmaDue = !!data.hdmaDue && this.mode === 0;
        this.wx166 = !!data.wx166; // absent in older states
        this.w166S = typeof data.w166S === 'number' ? data.w166S & 3 : (this.wx166 ? 1 : 0); // older states: the pending start only
        this.w166Pend = !!data.w166Pend && this.mode === 3 && !this.mmu.cgbHardware;
        this.m2Hold = !!data.m2Hold;
        this.l0m1 = typeof data.l0m1 === 'boolean' ? data.l0m1 : (this.stat & 0x10) !== 0;
        this.statKeep = (data.statKeep | 0) & 0x08;
        this.statLate = data.statLate ? 1 : 0;
        this.statHold = !!data.statHold;
        const li = data.lycIrqAt | 0; // absent in older states
        this.lycIrqAt = li > 0 && li <= LYC_W_IRQ_LAG ? this.clk + li : -1;
        this.vClr = this.inV && typeof data.vClr === 'number' && data.vClr >= 0 && data.vClr <= VB_CMP_CLR ? data.vClr : -1; // absent in older states
        if (typeof data.mode3Len === 'number') {
            this.mode3Len = data.mode3Len;
            this.lineScx7 = data.lineScx7 || 0;
            this.selGlitch = (data.selGlitch || 0) & 0xFF;
            this.winTriggered = !!data.winTriggered;
            this.spH16 = !!data.spH16;
            const n = Math.min(10, (data.spO && data.spO.length) || 0);
            this.spCount = n;
            if (n) {
                this.spO.set(data.spO.slice(0, n));
                this.spX.set(data.spX.slice(0, n));
                this.spRow.set(data.spRow.slice(0, n));
                this.spOrder.set(data.spOrder.slice(0, n));
            }
            this.sprDone.fill(0);
            // Line model of a line with mid-mode-3 writes (states without it - including
            // older ones split by the previous renderer - redraw the line when mode 3 ends).
            this.loadLineModel(data.lm);
            const drawn = this.lm.slow ? Math.min(160, Math.max(0, this.lm.lx)) : 0;
            if (drawn > 0 && Array.isArray(data.linePixels) && this.ly < 144) {
                this.pix32.set(data.linePixels.slice(0, drawn), this.ly * 160);
            }
        } else {
            // Old state: it was timed with the fixed 172/204 split; finish this line that way.
            this.mode3Len = MODE3_MIN;
            this.lm.slow = false;
            this.lineScx7 = this.scx & 7;
            this.winTriggered = false;
            this.spCount = 0;
            if (this.mode === 3 && this.ly < 144) this.scanSprites();
        }
        // Accurate mode's OAM scan position (absent in older and in fast-mode states: a scan
        // in progress starts over; spO.. then hold the previous line's objects).
        this.busY = (data.busY | 0) & 0xFF; this.busX = (data.busX | 0) & 0xFF; // absent in older states: 0 (nothing on the bus)
        // absent in older states: no size write seen, entries as read with the current height
        const arr = (a, dst) => { dst.fill(0); if (Array.isArray(a)) dst.set(a.slice(0, 40)); };
        arr(data.eCnt, this.eCnt); arr(data.eY, this.eY); arr(data.eX, this.eX); arr(data.eBig, this.eBig);
        if (!Array.isArray(data.eCnt)) this.eCnt.fill(-1);
        this.szHist = Array.isArray(data.szHist) ? data.szHist.slice(0, 80).map(Number) : [];
        this.szHist0 = typeof data.szHist0 === 'number' ? (data.szHist0 ? 1 : 0) : ((this.lcdc & 0x04) ? 1 : 0);
        if (typeof data.scanIdx === 'number' && (data.accuracy !== 'fast' || this.accuracy === 'fast' || this.mode !== 2)) {
            this.scanIdx = Math.max(0, Math.min(40, data.scanIdx | 0));
        } else if (this.mode === 2) {
            this.scanIdx = 0;
            this.spCount = 0;
        } else {
            this.scanIdx = 40;
        }
        // Accurate mode: a line in pixel transfer without a line model (state made by the fast
        // renderer) is replayed by the model from its first dot.
        if (this.accuracy !== 'fast' && (this.lcdc & 0x80) && this.inPx() && !this.lm.slow && this.ly < 144) {
            this.beginSlow();
            this.runLine(this.mode === 3 ? this.cycles : this.mode3Len + this.cycles, false);
        }

        // Restore STAT line state without raising a spurious interrupt
        if (typeof data.statLine === 'boolean') this.statLine = data.statLine;
        else this.updateStatLine(false);
    }
}
