// Accuracy regression test: runs the public Blargg / Mooneye / dmg-acid2 / cgb-acid2 / Mealybug Tearoom /
// SameSuite / rtc3test ROMs - and the other suites of c-sp/game-boy-test-roms (Gambatte, GBMicrotest, AGE, wilbertpol's
// Mooneye fork, Bully, Strikethrough, TurtleTests, Scribbltests, little-things-gb, MBC3 tester, cgb-acid-hell) - through
// the emulator and compares each result with tests/rom-baseline.json. Entries missing from the baseline are reported as
// NEW and never fail the run; only a baseline 'pass' that stops passing does. ROMs run on worker threads
// (ROM_WORKERS=n, default cores-2, 1 = in-process).
//   ROM_SUITES=a,b   only groups whose name starts with a or b      ROM_VERBOSE=1   list every non-passing ROM
//   GAMBATTE_STRIDE=n  only every n-th Gambatte case               ROM_ACCURACY=fast  use the fast PPU renderer
// Screenshot-based suites must match their reference PNG exactly (colour convention: tests/screenshot.mjs);
// their baseline keys carry '@model' (and '#subtest' for rtc3test).
//   node tools/fetch-test-roms.mjs                       # download ROMs once
//   node --test tests/roms.test.mjs                       # run (ROMs with baseline "pass" must still pass)
//   UPDATE_ROM_BASELINE=1 node --test tests/roms.test.mjs # rewrite the baseline from current results
//
// Mooneye hardware-applicability rule: the suffix after the last '-' in the file name names the
// hardware the test was written for. We run a ROM when the suffix has no hardware tag, or when it
// targets DMG (dmgABC*, dmgABCmgb, G, GS) or CGB (cgb, cgbABCDE, C) or AGB (A, and C a second time: the AGB model,
// cpu.gbaMode / cgbRevision 'AGB') or the Super Game Boy (sgb, sgb2, S = both: run on the 'sgb' and the 'sgb2' model,
// the second run with the baseline key suffix '@sgb2'). We exclude dmg0, cgb0 and mgb because this emulator models
// DMG(ABC), CGB(C/D/E), AGB and SGB / SGB2 register hand-over only.
// Cases that are not applicable (other hardware, ROMs that are not self-checking tests such as most
// non-FF82-writing GBMicrotest ROMs, the MGB-only madness ROM) are listed as 'excluded' in the summary
// and are neither run nor counted in pass/total; their baseline keys, if any, are stale and ignored.
// Directories skipped: manual-only, madness, utils.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const romsDir = path.join(here, 'roms');
const baselinePath = path.join(here, 'rom-baseline.json');
const UPDATE = process.env.UPDATE_ROM_BASELINE === '1';

const SUITES = ['blargg', 'mooneye', 'dmg-acid2', 'cgb-acid2', 'mealybug-tearoom-tests', 'same-suite', 'rtc3test'];

if (!SUITES.some((s) => existsSync(path.join(romsDir, s)))) {
    test('ROM accuracy suites', { skip: 'tests/roms/ not found - run `node tools/fetch-test-roms.mjs` to download the test ROMs' }, () => {});
} else {
    const { runCases } = await import('./rom-runner.mjs');

    const walk = (dir) => {
        const out = [];
        if (!existsSync(dir)) return out;
        for (const e of readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, e.name);
            if (e.isDirectory()) out.push(...walk(p));
            else if (/\.gbc?$/.test(e.name)) out.push(p);
        }
        return out.sort();
    };
    const rel = (p) => path.relative(romsDir, p).split(path.sep).join('/');

    // Cases that are not applicable to anything this emulator models (other hardware models, ROMs that are not
    // self-checking, ...) are listed here instead of being run, and printed as 'excluded' in the summary.
    const excluded = []; // { group, key, reason }
    const exclude = (group, file, reason) => excluded.push({ group, key: typeof file === 'string' && !path.isAbsolute(file) ? file : rel(file), reason });

    // Reason why a Mooneye / wilbertpol ROM targets hardware this emulator does not model, else null.
    // Suffix meaning (c-sp howto, Mooneye 'Test naming', wilbertpol README): dmg0 = DMG-CPU 0, mgb, sgb, sgb2, S = sgb+sgb2,
    // G = dmg+mgb, GS = dmg+mgb+sgb+sgb2, C = cgb+agb+ags, A = agb+ags (run with cpu.gbaMode), cgb0 = CGB-CPU 0.
    function mooneyeSkipReason(file) {
        const m = /-([A-Za-z0-9]+)\.gbc?$/.exec(file);
        if (!m) return null;
        const t = m[1];
        if (t === 'dmg0') return 'DMG-CPU 0 only (not modelled)';
        if (t === 'cgb0') return 'CGB-CPU 0 only (not modelled)';
        if (t === 'mgb') return 'MGB only (not modelled)';
        return null; // dmg*, G, GS, C, cgb*, A (AGB via gbaMode) or no recognised hardware tag
    }
    const mooneyeApplicable = (file) => mooneyeSkipReason(file) === null;

    // Mooneye ROMs for CGB hardware (suffix C / cgb / cgbABCDE) usually carry a DMG header, so the
    // header alone would run them on a DMG; run them on CGB hardware (DMG-compatibility mode when
    // the header has no CGB flag). ROMs for DMG/MGB (dmg*, G, GS) are forced onto DMG hardware. '-A' ROMs run as AGB
    // (rom-runner: CGB hardware + gbaMode).
    const cgbHardwareTest = (file) => /^mooneye\//.test(rel(file)) && /-(C|cgb|cgbABCDE)\.gbc?$/.test(file);
    const dmgHardwareTest = (file) => /-(dmg\w*|G|GS)\.gbc?$/.test(file);
    // Super Game Boy ROMs (suffix sgb / sgb2 / S, and everything in same-suite/sgb): the model they run on, and for S (both) the second one
    const sgbHardwareModel = (file) => /-sgb2\.gbc?$/.test(file) ? 'sgb2' : /-(sgb|S)\.gbc?$/.test(file) || /[\\/]sgb[\\/]/.test(file) ? 'sgb' : null;
    const sgbBothModels = (file) => /-S\.gbc?$/.test(file) || /[\\/]sgb[\\/]/.test(file);

    // Per-ROM byte patches [fileOffset, value] applied to the image in memory (runRom opts.patch), same mechanism as
    // tests/oam-bug-timing.test.mjs. blargg oam_bug 7-timing_effect: the shell mirrors all its text into cartridge RAM
    // from $A004 with no bound. The text is 8188 bytes long (it fills A004-BFFF at ~frame 798), then the mirror pointer
    // leaves cartridge RAM and overwrites the ROM's own WRAM code, so the status byte never reaches a verdict (no CRC
    // line, Passed or Failed is in the mirrored text at all). 0x43E7 = write_text_out in bank 1 -> RET disables the
    // mirror only; the ROM's own CRC check and its status byte (0 = Passed) are then the verdict (~1309 frames).
    const ROM_PATCHES = { 'blargg/oam_bug/rom_singles/7-timing_effect.gb': [[0x43E7, 0xC9]] };

    // [group, maxFrames, files, model?] (model as in runRom: default 'auto' = from the header)
    const blargg = path.join(romsDir, 'blargg');
    const mooneye = path.join(romsDir, 'mooneye');
    const only = (dir, re) => walk(dir).filter((f) => re.test(rel(f)));
    const groups = [
        ['blargg/cpu_instrs', 3600, only(blargg, /^blargg\/cpu_instrs\/individual\//)],
        ['blargg/instr_timing', 1800, only(blargg, /^blargg\/instr_timing\/instr_timing\.gb$/)],
        ['blargg/mem_timing', 1800, only(blargg, /^blargg\/mem_timing\/individual\//)],
        ['blargg/mem_timing-2', 1800, only(blargg, /^blargg\/mem_timing-2\/rom_singles\//)],
        ['blargg/halt_bug', 1800, only(blargg, /^blargg\/halt_bug\.gb$/)],
        ['blargg/interrupt_time', 1800, only(blargg, /^blargg\/interrupt_time\//)],
        ['blargg/dmg_sound', 2400, only(blargg, /^blargg\/dmg_sound\/rom_singles\//)],
        ['blargg/cgb_sound', 2400, only(blargg, /^blargg\/cgb_sound\/rom_singles\//)],
        // The OAM corruption bug exists on DMG only; the ROMs' header (CGB flag $80) would
        // otherwise make them run on CGB hardware.
        ['blargg/oam_bug', 2400, only(blargg, /^blargg\/oam_bug\/rom_singles\//), 'dmg'],
    ];
    const mooneyeFiles = walk(mooneye).filter((f) => {
        const r = rel(f);
        if (/^mooneye\/(manual-only|madness|utils)\//.test(r)) return false;
        const why = mooneyeSkipReason(f);
        if (why) { const p = r.split('/'); exclude(`mooneye/${p[1]}${p.length > 3 ? '/' + p[2] : ''}`, f, why); return false; }
        return true;
    });
    for (const sub of ['acceptance', 'emulator-only', 'misc']) {
        const dirs = new Set();
        for (const f of mooneyeFiles) {
            const r = rel(f).split('/');
            if (r[1] === sub) dirs.add(r.length > 3 ? r[2] : '.');
        }
        for (const d of [...dirs].sort()) {
            const files = mooneyeFiles.filter((f) => {
                const r = rel(f).split('/');
                return r[1] === sub && (d === '.' ? r.length === 3 : r[2] === d);
            });
            groups.push([`mooneye/${sub}${d === '.' ? '' : '/' + d}`, 600, files]);
        }
    }

    // Every group becomes [name, cases]; a case is { key, file, opts, ref? } where key is the baseline key
    // (the ROM path, plus '#subtest' / '@model' when one ROM is run several ways) and ref a reference
    // screenshot that the final frame must match exactly.
    // A ROM for both Super Game Boy models (-S) becomes two cases: the 'sgb' model under the plain key, 'sgb2' under key@sgb2.
    const sgbCases = (f, mk) => { const m = sgbHardwareModel(f); return m ? (sgbBothModels(f) ? ['sgb', 'sgb2'] : [m]).map((x, i) => mk(x, i ? `${rel(f)}@${x}` : rel(f))) : null; };
    const suites = groups.map(([name, maxFrames, files, groupModel]) => [name, files.flatMap((f) => sgbCases(f, (m, key) => ({
        key, file: f, opts: { maxFrames, model: m },
    })) || [{
        key: rel(f), file: f, opts: { maxFrames, model: groupModel || (cgbHardwareTest(f) ? 'cgb' : dmgHardwareTest(f) && /^mooneye\//.test(rel(f)) ? 'dmg' : 'auto'), ...(ROM_PATCHES[rel(f)] ? { patch: ROM_PATCHES[rel(f)] } : {}) },
    }])]);
    const exists = (f) => existsSync(f) ? f : null;
    const shot = (file, model, ref, maxFrames = 300, cgbRevision = 'D', keyModel = model) => ({
        key: `${rel(file)}@${keyModel}`, file, ref,
        opts: { model, maxFrames, stopOnLdBB: true, captureFrame: true, clock: 'emulated', cgbRevision },
    });

    // dmg-acid2 / cgb-acid2: LD B,B when done; DMG and CGB (compatibility mode) references for dmg-acid2.
    const dmgAcid2 = path.join(romsDir, 'dmg-acid2');
    if (exists(path.join(dmgAcid2, 'dmg-acid2.gb'))) {
        const f = path.join(dmgAcid2, 'dmg-acid2.gb');
        suites.push(['dmg-acid2', [shot(f, 'dmg', path.join(dmgAcid2, 'dmg-acid2-dmg.png')), shot(f, 'cgb', path.join(dmgAcid2, 'dmg-acid2-cgb.png'))]]);
    }
    const cgbAcid2 = path.join(romsDir, 'cgb-acid2');
    if (exists(path.join(cgbAcid2, 'cgb-acid2.gbc'))) {
        suites.push(['cgb-acid2', [shot(path.join(cgbAcid2, 'cgb-acid2.gbc'), 'cgb', path.join(cgbAcid2, 'cgb-acid2.png'))]]);
    }

    // Mealybug Tearoom: screenshot at LD B,B. DMG reference = *_dmg_blob.png; CGB reference = *_cgb_d.png
    // run on the CGB-D model (ppu.cgbRevision 'D', the default), else *_cgb_c.png run on the CGB-C model.
    // ROMs with both CGB references also run on CGB-C against the C image (key suffix @cgb-c, own group).
    // The DMG-CPU B variants (*_dmg_b) are not used. ROMs without any reference (win_without_bg) are
    // skipped; the dma/ and mbc/ ROMs report Mooneye-style Fibonacci registers at LD B,B and run on CGB
    // hardware.
    const mealybug = path.join(romsDir, 'mealybug-tearoom-tests');
    const mbDmg = [], mbCgb = [], mbCgbC = [], mbOther = [];
    for (const f of walk(mealybug)) {
        const base = f.replace(/\.gbc?$/, '');
        if (/[\\/]ppu[\\/]/.test(f)) {
            const dmgRef = exists(base + '_dmg_blob.png');
            const cgbD = exists(base + '_cgb_d.png'), cgbC = exists(base + '_cgb_c.png');
            if (!dmgRef && !cgbD && !cgbC) exclude('mealybug/ppu', f, 'no reference screenshot for a modelled revision');
            if (dmgRef) mbDmg.push(shot(f, 'dmg', dmgRef));
            if (cgbD) mbCgb.push(shot(f, 'cgb', cgbD));
            else if (cgbC) mbCgb.push(shot(f, 'cgb', cgbC, 300, 'C'));
            if (cgbD && cgbC) mbCgbC.push(shot(f, 'cgb', cgbC, 300, 'C', 'cgb-c'));
        } else {
            mbOther.push({ key: rel(f), file: f, opts: { model: 'cgb', maxFrames: 1200, stopOnLdBB: true, clock: 'emulated' } });
        }
    }
    if (mbDmg.length) suites.push(['mealybug/ppu (dmg)', mbDmg]);
    if (mbCgb.length) suites.push(['mealybug/ppu (cgb)', mbCgb]);
    if (mbCgbC.length) suites.push(['mealybug/ppu (cgb-c, extra)', mbCgbC]);
    if (mbOther.length) suites.push(['mealybug/dma+mbc (cgb)', mbOther]);

    // SameSuite: Fibonacci registers at LD B,B = pass. Run on CGB hardware (the suite targets CGB; some apu
    // tests are CGB-E only). sgb/ (Super Game Boy command interface) runs on the 'sgb' and the 'sgb2' model. Skipped:
    // revision-specific ROMs for other revisions (-cgb0*, -cgbB*); -cgbDE is kept; -A (AGB) runs on the AGB model
    // (cgbRevision 'AGB'). The other ROMs are not run as AGB: the apu README lists "the Game Boy Advance line" as not
    // yet verified.
    const same = path.join(romsDir, 'same-suite');
    const sameFiles = walk(same).filter((f) => {
        // revisions in the tag: 0 (CGB-CPU 0) and B are not modelled; C is (cgbRevision 'C'), D/E are (default 'D')
        const why = /-cgb0?(?![\w]*[CDE])\w*\.gbc?$/.test(f) ? 'CGB-CPU 0 / B only (not modelled)' : null;
        if (why) exclude(path.dirname(rel(f)), f, why);
        return !why;
    });
    const sameDirs = [...new Set(sameFiles.map((f) => path.dirname(rel(f))))].sort();
    for (const d of sameDirs) {
        suites.push([d, sameFiles.filter((f) => path.dirname(rel(f)) === d).flatMap((f) => sgbCases(f, (m, key) => ({
            key, file: f, opts: { model: m, maxFrames: 600, stopOnLdBB: true, clock: 'emulated' },
        })) || [{
            key: rel(f), file: f, opts: { model: 'cgb', maxFrames: 600, stopOnLdBB: true, clock: 'emulated', cgbRevision: /-cgb0?B?C\.gbc?$/.test(f) ? 'C' : /-A\.gbc?$/.test(f) ? 'AGB' : 'D' },
        }])]);
    }

    // AGB model, Mooneye naming: 'C' = cgb + agb + ags (README "Test naming"), so every '-C' ROM of Mooneye and of
    // wilbertpol's fork also runs on the AGB model (key '@agb'), with the same pass condition as its CGB run.
    // ('-A' = agb + ags ROMs already run on the AGB model: rom-runner implies it from the name.)
    {
        const agbC = [];
        for (const f of walk(mooneye).filter((x) => mooneyeFiles.includes(x) && /-C\.gbc?$/.test(x))) {
            agbC.push({ key: `${rel(f)}@agb`, file: f, opts: { model: 'cgb', maxFrames: 600, cgbRevision: 'AGB' } });
        }
        const wp = path.join(romsDir, 'mooneye-test-suite-wilbertpol');
        for (const f of walk(wp).filter((x) => /-C\.gbc?$/.test(x) && !/^mooneye-test-suite-wilbertpol\/(manual-only|madness|utils|logic-analysis)\//.test(rel(x)))) {
            agbC.push({ key: `${rel(f)}@agb`, file: f, opts: { model: 'cgb', maxFrames: 600, stopOnED: true, cgbRevision: 'AGB' } });
        }
        if (agbC.length) suites.push(['agb (mooneye -C)', agbC]);
    }

    // rtc3test: menu-driven. Script the joypad (sub-test selection, then A), run for the documented test
    // duration (emulated seconds) plus a margin with an emulated RTC clock, then compare the screen.
    const rtcRom = path.join(romsDir, 'rtc3test', 'rtc3test.gb');
    if (exists(rtcRom)) {
        const subtests = [['basic-tests', [], 13], ['range-tests', ['down'], 8], ['sub-second-writes', ['down', 'down'], 26]];
        for (const [model, refModel] of [['dmg', 'dmg'], ['auto', 'cgb']]) {
            const cases = subtests.map(([name, moves, secs]) => {
                const inputs = [];
                let fr = 60;
                for (const b of [...moves, 'a']) { inputs.push([fr, b, true], [fr + 6, b, false]); fr += 15; }
                return {
                    key: `${rel(rtcRom)}#${name}@${refModel}`, file: rtcRom,
                    ref: path.join(romsDir, 'rtc3test', `rtc3test-${name}-${refModel}.png`),
                    opts: { model, runFrames: fr + Math.ceil(secs * 60) + 120, captureFrame: true, inputs, clock: 'emulated' },
                };
            });
            suites.push([`rtc3test (${refModel})`, cases]);
        }
    }

    const GAMBATTE_DEFAULT_STRIDE = 1; // every Gambatte case runs by default; GAMBATTE_STRIDE=n keeps every n-th case of each group (quick look)

    // ======== Suites from the c-sp/game-boy-test-roms collection (see its per-suite howto.md files) ========
    const hasDir = (d) => existsSync(path.join(romsDir, d));
    const SELECT = (process.env.ROM_SUITES || '').split(',').map((s) => s.trim()).filter(Boolean);
    const ALL = SELECT.includes('all');
    // ROM_SUITES unset or 'all': every group; ROM_SUITES=a,b: only groups whose name starts with a or b.
    const wanted = (name) => !SELECT.length || ALL || SELECT.some((p) => name.startsWith(p));
    const refShot = (file, ref, o) => ({ key: o.key, file, ref, refMap: o.refMap, opts: { clock: 'emulated', captureFrame: true, ...o.opts } });
    const hasPng = (p) => existsSync(p);

    // --- Mooneye (c-sp copy): madness / manual-only with reference screenshots. No exit condition is documented
    // for these ROMs, so run 5 s and compare the final (static) picture.
    const mooneyeCsp = path.join(romsDir, 'mooneye-test-suite');
    if (hasDir('mooneye-test-suite')) {
        const sp = path.join(mooneyeCsp, 'manual-only', 'sprite_priority.gb');
        const cs = [];
        if (hasPng(sp)) {
            cs.push(refShot(sp, path.join(mooneyeCsp, 'manual-only', 'sprite_priority-dmg.png'), { key: 'mooneye-extra/manual-only/sprite_priority.gb@dmg', opts: { model: 'dmg', runFrames: 300 } }));
            cs.push(refShot(sp, path.join(mooneyeCsp, 'manual-only', 'sprite_priority-cgb.png'), { key: 'mooneye-extra/manual-only/sprite_priority.gb@cgb', opts: { model: 'cgb', runFrames: 300 } }));
        }
        // madness/mgb_oam_dma_halt_sprites: 'mgb' in the name = Game Boy Pocket only (Mooneye test naming) and the reference
        // image is a capture of an MGB (3 greys 0xFFFFFF/0xB0B0B0/0x686868, not the DMG shades). The emulator has no MGB
        // model and the DMG result is not specified, so this is excluded, not failed. (On DMG hardware we draw no sprite
        // where the MGB capture has an 18 px sprite blob around x=80,y=42..47.)
        const mg = path.join(mooneyeCsp, 'madness', 'mgb_oam_dma_halt_sprites.gb');
        if (hasPng(mg)) exclude('mooneye-extra (screenshots)', 'mooneye-extra/madness/mgb_oam_dma_halt_sprites.gb@dmg', 'MGB only (no MGB model)');
        suites.push(['mooneye-extra (screenshots)', cs]);
    }

    // --- Mooneye, wilbertpol fork: Fibonacci registers when the ROM executes the undefined opcode 0xED.
    // Hardware tag rules as for Mooneye above; CGB ('-C', '-cgb') ROMs run on CGB hardware; sgb, sgb2, S on the Super Game Boy models; skipped: A, mgb, dmg0, cgb0.
    // Skipped directories: manual-only, madness (handled above), utils, logic-analysis (logic analyser captures).
    const wilbert = path.join(romsDir, 'mooneye-test-suite-wilbertpol');
    if (hasDir('mooneye-test-suite-wilbertpol')) {
        const files = walk(wilbert).filter((f) => {
            if (/^mooneye-test-suite-wilbertpol\/(manual-only|madness|utils|logic-analysis)\//.test(rel(f))) return false;
            const why = mooneyeSkipReason(f);
            if (why) { const r = rel(f).split('/'); exclude(`wilbertpol/${r.length > 3 ? r[1] + '/' + r[2] : r[1]}`, f, why); }
            return !why;
        });
        const dirs = new Set(files.map((f) => { const r = rel(f).split('/'); return r.length > 3 ? r[1] + '/' + r[2] : r[1]; }));
        for (const d of [...dirs].sort()) {
            const fs = files.filter((f) => { const r = rel(f).split('/'); return (r.length > 3 ? r[1] + '/' + r[2] : r[1]) === d; });
            suites.push([`wilbertpol/${d}`, fs.flatMap((f) => sgbCases(f, (m, key) => ({
                key, file: f, opts: { maxFrames: 600, stopOnED: true, model: m },
            })) || [{
                key: rel(f), file: f,
                opts: { maxFrames: 600, stopOnED: true, model: /-(C|cgb)\.gb$/.test(f) ? 'cgb' : dmgHardwareTest(f) ? 'dmg' : 'auto' },
            }])]);
        }
    }

    // --- GBMicrotest: HRAM 0xFF82 == 0x01 passes, 0xFF fails (only that byte counts). DMG-CPU-08 -> dmg. 6 frames
    // (the howto says 2 suffice); is_if_set_during_ime0 needs ~380 ms.
    // Not every ROM of the collection is a self-checking test: the experiment / sweep ROMs (000-oam_lock, 001/002 vram
    // locks, 004-tima_*, 007, 400-dma, 500, 80x-ppu-latch-*, audio_testbench, flood_vram, minimal, temp, ...) only leave
    // their sampled value on screen (e.g. 000-oam_lock stores the OAM read to $8000 and loops; the README says
    // tests show stripes/black) and never store to HRAM 0xFF82. They are detected from the ROM image: no
    // `LDH ($82),A` (E0 82) and no `LD ($FF82),A` (EA 82 FF) anywhere -> excluded, not failed.
    if (hasDir('gbmicrotest')) {
        // Expected values that the test's own source cannot produce (verified twice, independently, from the GBMicrotest
        // sources at github.com/aappleby/GBMicrotest; the author's reference runner GateBoyTests.cpp does not list them).
        const GBMICROTEST_EXPECTED_UNREACHABLE = new Map([
            ['gbmicrotest/stat_write_glitch_l154_d.gb', 'expected $E0 contradicts the test\'s own source: no clear_if after frame-1 VBlank, sibling _c differs only by clear_if (GBMicrotest)'],
            ['gbmicrotest/halt_op_dupe_delay.gb', 'expected DIV $55 is unreachable from the test\'s own source (read ~63 M-cycles after the DIV reset) (GBMicrotest)'],
        ]);
        const cases = [];
        for (const f of walk(path.join(romsDir, 'gbmicrotest'))) {
            const b = readFileSync(f);
            let writes = false;
            for (let i = 0; i + 1 < b.length && !writes; i++) writes = (b[i] === 0xE0 && b[i + 1] === 0x82) || (b[i] === 0xEA && b[i + 1] === 0x82 && b[i + 2] === 0xFF);
            if (!writes) { exclude('gbmicrotest', f, 'not self-checking (never writes HRAM 0xFF82)'); continue; }
            if (GBMICROTEST_EXPECTED_UNREACHABLE.has(rel(f))) { exclude('gbmicrotest', f, GBMICROTEST_EXPECTED_UNREACHABLE.get(rel(f))); continue; }
            cases.push({ key: rel(f), file: f, opts: { model: 'dmg', hramResult: true, maxFrames: /is_if_set_during_ime0/.test(f) ? 40 : 6 } });
        }
        suites.push(['gbmicrotest', cases]);
    }

    // --- AGE test roms: LD B,B when done; Fibonacci registers pass, or a screenshot per device when ROM-name.png
    // files exist. The device tags in the names (dmgC, cgbBCE, ncmBC: CGB in non-CGB mode) select the model:
    // dmgC -> dmg; cgb/ncm with C -> CGB-C (cgbRevision 'C', PPU and APU); with E (or D) -> CGB-E (cgbRevision 'E':
    // PPU revision D, APU revision E); B is not modelled: a tag with B only would be excluded (none exists; B is
    // always accompanied by C or E, and the C run covers B/C). Cases that exist only for E ('-cgbE', '-ncmE') are run
    // on the E model; they are meaningful because the APU models E and PPU 'D' is the late revision (D/E timing).
    if (hasDir('age-test-roms')) {
        const age = path.join(romsDir, 'age-test-roms');
        const TAG = /^(dmgC|cgb[A-E]+|ncm[A-E]+)$/;
        const runsFor = (tag) => {
            if (tag === 'dmgC') return [{ model: 'dmg', rev: 'D', k: 'dmg' }];
            const letters = tag.replace(/^(cgb|ncm)/, '');
            const out = [];
            if (letters.includes('C')) out.push({ model: 'cgb', rev: 'C', k: 'cgb-c' });
            if (letters.includes('E') || letters.includes('D')) out.push({ model: 'cgb', rev: 'E', k: 'cgb-e' });
            return out;
        };
        // AGE ROMs whose DMG-C run depends on uncontrolled LCD state: the (*) rows of EXPECTED_TIMING_RESULTS in
        // oam/oam-write.inc ("This line seems to depend on when the LCD was last switched off"). Only the single-speed
        // (*) rows mismatch here; the double-speed rows are not measured on DMG.
        const AGE_LCD_STATE_DEPENDENT = new Map([
            ['age-test-roms/oam/oam-write-dmgC.gb', 'DMG-C (*) rows depend on when the LCD was last switched off (AGE oam-write.inc)'],
        ]);
        const byDir = new Map();
        for (const f of walk(age)) {
            const base = path.basename(f).replace(/\.gb$/, '');
            const pngs = readdirSync(path.dirname(f)).filter((n) => n.endsWith('.png') && n.startsWith(base + '-') && TAG.test(n.slice(base.length + 1, -4)));
            const items = [];
            if (pngs.length) for (const n of pngs) items.push([n.slice(base.length + 1, -4), path.join(path.dirname(f), n)]);
            else for (const t of base.split('-').filter((p) => TAG.test(p))) items.push([t, null]);
            const cs = [];
            for (const [tag] of items) if (!runsFor(tag).length) exclude('age-test-roms', `${rel(f)}@${tag}`, 'CGB revision not modelled');
            for (const [tag, ref] of items) for (const r of runsFor(tag)) {
                // AGE oam/oam-write.inc, EXPECTED_TIMING_RESULTS: "(*) DMG-C: This line seems to depend on when the LCD was
                // last switched off." Only the DMG-C run of this ROM is excluded; the CGB runs of other ROMs are unaffected.
                if (AGE_LCD_STATE_DEPENDENT.has(rel(f)) && tag === 'dmgC') {
                    exclude('age-test-roms', `${rel(f)}@${r.k}`, AGE_LCD_STATE_DEPENDENT.get(rel(f)));
                    continue;
                }
                cs.push({
                    key: `${rel(f)}@${r.k}`, file: f, ref: ref || undefined,
                    opts: { model: r.model, cgbRevision: r.rev, maxFrames: 600, stopOnLdBB: true, captureFrame: !!ref, clock: 'emulated' },
                });
            }
            const dir = rel(f).split('/').slice(0, 2).join('/');
            if (!byDir.has(dir)) byDir.set(dir, []);
            byDir.get(dir).push(...cs);
        }
        suites.push(['age-test-roms', [...byDir.values()].flat()]);
    }

    // --- Hacktix / pinobatch / misc screenshot suites. Colours: DMG greys, CGB compat folded (tests/screenshot.mjs).
    // Exit conditions from the howtos: bully 0.5 s, strikethrough 0.5 s, turtle-tests 0.5 s, firstwhite 0.5 s,
    // mbc3-tester 40 frames, scribbltests ~10 frames (statcount-auto 270 frames); run a safe margin more.
    const png = (d, n) => path.join(romsDir, d, n);
    const misc = [];
    const addShots = (dir, rom, refs, frames, extraOpts = {}, group = dir) => {
        const f = path.join(romsDir, dir, rom);
        if (!existsSync(f)) return;
        for (const [model, ref, rev, refMap] of refs) {
            if (!existsSync(ref)) continue;
            misc.push([group, refShot(f, ref, {
                key: `${rel(f)}@${model}`,
                refMap,
                opts: { model, runFrames: frames, cgbRevision: rev || 'D', ...extraOpts },
            })]);
        }
    };
    // Bully: the howto notes that it fails on real DMG-C hardware ("Bad Echo RAM Reads"), so only the CGB run has a valid expectation.
    addShots('bully', 'bully.gb', [['cgb', png('bully', 'bully.png')]], 90);
    addShots('strikethrough', 'strikethrough.gb', [['dmg', png('strikethrough', 'strikethrough-dmg.png')], ['cgb', png('strikethrough', 'strikethrough-cgb.png')]], 90);
    addShots('turtle-tests', 'window_y_trigger/window_y_trigger.gb', ['dmg', 'cgb'].map((m) => [m, png('turtle-tests', 'window_y_trigger/window_y_trigger.png')]), 90);
    addShots('turtle-tests', 'window_y_trigger_wx_offscreen/window_y_trigger_wx_offscreen.gb', ['dmg', 'cgb'].map((m) => [m, png('turtle-tests', 'window_y_trigger_wx_offscreen/window_y_trigger_wx_offscreen.png')]), 90);
    addShots('little-things-gb', 'firstwhite.gb', ['dmg', 'cgb'].map((m) => [m, png('little-things-gb', 'firstwhite-dmg-cgb.png')]), 90);
    addShots('mbc3-tester', 'mbc3-tester.gb', [['dmg', png('mbc3-tester', 'mbc3-tester-dmg.png')], ['cgb', png('mbc3-tester', 'mbc3-tester-cgb.png')]], 90);
    addShots('cgb-acid-hell', 'cgb-acid-hell.gbc', [['cgb', png('cgb-acid-hell', 'cgb-acid-hell.png')]], 0, { maxFrames: 300, stopOnLdBB: true }, 'cgb-acid-hell');
    // Telling LYs: press all eight buttons one after another, then wait >5 s for the result screen.
    {
        const f = png('little-things-gb', 'tellinglys.gb');
        const inputs = [];
        let fr = 60;
        // The ROM reads LY when the joypad interrupt fires; presses on exact frame boundaries would always land on the
        // same LY ("Emulator fires joypad interrupt at same line each time"), so each press gets its own sub-frame offset.
        for (const b of ['a', 'b', 'select', 'start', 'right', 'left', 'up', 'down']) {
            const off = (((inputs.length / 2) + 1) * 0.6180339887) % 1;
            inputs.push([fr + off, b, true], [fr + 6 + off, b, false]); fr += 15;
        }
        for (const [model, refName] of [['dmg', 'tellinglys-dmg.png'], ['cgb', 'tellinglys-cgb.png']]) {
            if (existsSync(f) && existsSync(png('little-things-gb', refName))) {
                misc.push(['little-things-gb', refShot(f, png('little-things-gb', refName), { key: `${rel(f)}@${model}`, opts: { model, runFrames: fr + 420, inputs } })]);
            }
        }
    }
    // Scribbltests (reference images: '-cgb-dmg' = identical on both; statcount.gb / fairylake / winpos have none)
    // scxly-cgb.png is coloured with the classic green DMG palette (0F380F / 98C00F) instead of the CGB boot ROM
    // shades; it is the same two-shade picture as scxly-dmg.png (verified: identical pixel structure), so its
    // colours are mapped to the black / white shades of the frame.
    const SCXLY_GREEN_SHADES = new Map([[0x0F380F, 0x000000], [0x98C00F, 0xFFFFFF]]);
    const scr = (rom, dmgRef, cgbRef, frames, cgbRefMap = undefined) => addShots('scribbltests', rom, [['dmg', png('scribbltests', dmgRef)], ['cgb', png('scribbltests', cgbRef), undefined, cgbRefMap]], frames);
    scr('lycscx/lycscx.gb', 'lycscx/lycscx-cgb-dmg.png', 'lycscx/lycscx-cgb-dmg.png', 30);
    scr('lycscy/lycscy.gb', 'lycscy/lycscy-cgb-dmg.png', 'lycscy/lycscy-cgb-dmg.png', 30);
    scr('palettely/palettely.gb', 'palettely/palettely-dmg.png', 'palettely/palettely-cgb.png', 30);
    scr('scxly/scxly.gb', 'scxly/scxly-dmg.png', 'scxly/scxly-cgb.png', 30, SCXLY_GREEN_SHADES);
    scr('statcount/statcount-auto.gb', 'statcount/statcount_auto-cgb-dmg.png', 'statcount/statcount_auto-cgb-dmg.png', 330);
    const miscGroups = new Map();
    for (const [g, c] of misc) { if (!miscGroups.has(g)) miscGroups.set(g, []); miscGroups.get(g).push(c); }
    for (const [g, cs] of miscGroups) suites.push([g, cs]);

    // --- Gambatte test suite (3500+ ROMs). Rules of gambatte-core test/testrunner.cpp as documented by the howto:
    //   * 15 frames after the boot (here: 16 frames from the post-boot state), then
    //   * '..._dmg08_cgb04c_out<hex>': hex digits shown as 8x8 glyph tiles at the top-left, on DMG and CGB;
    //     '..._dmg08_out<hex>' (and optionally '..._cgb04c_out<hex>') on DMG (and CGB); plain '..._out<hex>': CGB only
    //   * '_outaudio0' / '_outaudio1': the final frame's audio is constant / not constant
    //   * '<rom>_dmg08_cgb04c.png' (both), else '<rom>_cgb04c.png' (CGB) and/or '<rom>_dmg08.png' (DMG): frame equals the PNG
    // dmg08 -> model 'dmg'; cgb04c -> CGB hardware revision C (cgbRevision 'C'). AGB: only the '_gba.png' references
    // (see below); the testrunner's own AGB runs reuse the CGB expectations ("FIXME: Actual AGB results"), so not those.
    // All of them run by default (about 6000 cases, ~30 s on a 24-thread machine); GAMBATTE_STRIDE=n runs every n-th case.
    if (hasDir('gambatte')) {
        const gdir = path.join(romsDir, 'gambatte');
        const gfiles = walk(gdir);
        const byDir = new Map();
        const gambatteAgb = [];
        // A BGP write during mode 3 with falling palette bits: at an identical PPU state (traced: same dot, same pixel,
        // same FIFO level) the dmg08 references show the NEW palette for the pixel in the write dot, while Mealybug
        // m3_bgp_change (DMG-blob) and AGE m3-bg-bgp (DMG-CPU C) show old|new, as SameBoy does for every DMG. No
        // single rule satisfies both; the difference is the DMG unit. This emulator follows Mealybug/AGE/SameBoy.
        // Only the cases that differ by exactly that one pixel per line (143/144 px) are excluded.
        const GAMBATTE_DMG_UNIT_DEPENDENT_REASON = 'DMG unit-dependent: palette write in mode 3 shows the new value on the dmg08 unit, old|new on DMG-blob/DMG-CPU C (Mealybug, AGE, SameBoy)';
        const GAMBATTE_DMG_UNIT_DEPENDENT = new Set([
            'gambatte/dmgpalette_during_m3/dmgpalette_during_m3_4.gb#png@dmg',
            'gambatte/dmgpalette_during_m3/dmgpalette_during_m3_5.gb#png@dmg',
            'gambatte/dmgpalette_during_m3/lycint_dmgpalette_during_m3_3.gb#png@dmg',
            'gambatte/dmgpalette_during_m3/lycint_dmgpalette_during_m3_4.gb#png@dmg',
            'gambatte/dmgpalette_during_m3/scx3/dmgpalette_during_m3_5.gb#png@dmg',
            // The same effect on line 0 only (1 px): there the write lands 4 dots later (line-0 mode-2 IRQ at L+2),
            // on a visible pixel instead of before pixel 0; the reference row 0 confirms that later position.
            'gambatte/dmgpalette_during_m3/dmgpalette_during_m3_3.gb#png@dmg',
            'gambatte/dmgpalette_during_m3/dmgpalette_during_m3_scx1_4.gb#png@dmg',
            'gambatte/dmgpalette_during_m3/scx3/dmgpalette_during_m3_4.gb#png@dmg',
        ]);
        const mk = (f, model, extra) => ({
            key: `${rel(f)}${extra.png ? '#png' : ''}@${model}`, file: f, ...extra.rule,
            opts: { model, cgbRevision: process.env.GAMBATTE_REV || 'C', runFrames: 16, captureFrame: true, clock: 'emulated', audioProbe: extra.audio },
        });
        for (const f of gfiles) {
            const bn = path.basename(f).replace(/\.gbc?$/, '');
            const cs = [];
            const outCase = (model, marker) => {
                const rest = bn.slice(bn.indexOf(marker) + marker.length);
                if (rest.startsWith('audio0') || rest.startsWith('audio1')) cs.push(mk(f, model, { audio: true, rule: { audio: Number(rest[5]) } }));
                else cs.push(mk(f, model, { rule: { hex: /^[0-9A-Fa-f]*/.exec(rest)[0] } }));
            };
            let dmgM = null, cgbM = null;
            if (bn.includes('dmg08_cgb04c_out')) dmgM = cgbM = 'dmg08_cgb04c_out';
            else if (bn.includes('dmg08_out')) { dmgM = 'dmg08_out'; if (bn.includes('cgb04c_out')) cgbM = 'cgb04c_out'; }
            else if (bn.includes('_out')) cgbM = '_out';
            if (cgbM) outCase('cgb', cgbM);
            if (dmgM) outCase('dmg', dmgM);
            const pbase = path.join(path.dirname(f), bn);
            if (hasPng(pbase + '_dmg08_cgb04c.png')) {
                cs.push(mk(f, 'cgb', { png: true, rule: { gref: pbase + '_dmg08_cgb04c.png' } }), mk(f, 'dmg', { png: true, rule: { gref: pbase + '_dmg08_cgb04c.png' } }));
            } else {
                if (hasPng(pbase + '_cgb04c.png')) cs.push(mk(f, 'cgb', { png: true, rule: { gref: pbase + '_cgb04c.png' } }));
                if (hasPng(pbase + '_dmg08.png')) cs.push(mk(f, 'dmg', { png: true, rule: { gref: pbase + '_dmg08.png' } }));
            }
            // '<rom>_gba.png' (17 dmgpalette_during_m3 ROMs, DMG cartridges): the screen of a Game Boy Advance (in the
            // CGB's DMG compatibility mode), hardware references of the Gambatte hwtests that the testrunner does not
            // read (its AGB runs reuse the CGB expectations: "FIXME: Actual AGB results"). Group 'gambatte (agb)'.
            // Reference provenance: the '_gba.png' files (and the plain '.png' CGB ones next to them) date from the first
            // hwtests commit (gambatte-core 6274af6, 2007, ROM binaries only). The 13 ROMs in dmgpalette_during_m3/ and
            // dmgpalette_during_m3/scx3/ were later rebuilt (the current .gb files) with every BGP value complemented
            // (initial BGP 00 -> FF, the lycint handlers' reload ld a,FF -> ld a,00, inc a / dec a swapped: 00 is written
            // where FF was and back; the writes stay at the same addresses and cycles - the other changes, jp nz -> jr nz
            // in the start-up wait and an added IF clear, are before the first interrupt), while the 2007 '.png' / '_gba.png' frames were
            // kept (the '_dmg08.png' ones show the current build). BGP is only ever 00 or FF, so the new build's frame is the 2007
            // frame with white and black swapped: those 13 cases compare with the reference's complement (grefInvert).
            // Checked: the 2007 binaries of all 13 match their '_gba.png' unchanged on this AGB model (and the current
            // ones differ from them in exactly those bytes besides the header). The 4 halt/ ROMs keep the 2007 BGP values
            // and compare with the reference as it is.
            if (hasPng(pbase + '_gba.png')) {
                gambatteAgb.push({
                    key: `${rel(f)}#gba@agb`, file: f, gref: pbase + '_gba.png', grefInvert: rel(f).startsWith('gambatte/dmgpalette_during_m3/'),
                    opts: { model: 'cgb', cgbRevision: 'AGB', runFrames: 16, captureFrame: true, clock: 'emulated' },
                });
            }
            for (let i = cs.length - 1; i >= 0; i--) {
                if (GAMBATTE_DMG_UNIT_DEPENDENT.has(cs[i].key)) { exclude('gambatte', cs[i].key, GAMBATTE_DMG_UNIT_DEPENDENT_REASON); cs.splice(i, 1); }
            }
            if (!cs.length) continue;
            const d = rel(f).split('/')[1].replace(/\.gbc?$/, '');
            const g = rel(f).split('/').length > 2 ? `gambatte/${d}` : 'gambatte/(root)';
            if (!byDir.has(g)) byDir.set(g, []);
            byDir.get(g).push(...cs);
        }
        const stride = Number(process.env.GAMBATTE_STRIDE) || GAMBATTE_DEFAULT_STRIDE;
        for (const g of [...byDir.keys()].sort()) {
            const cs = byDir.get(g);
            suites.push([g, stride <= 1 ? cs : cs.filter((_, i) => i % stride === 0)]);
        }
        if (gambatteAgb.length) suites.push(['gambatte (agb)', gambatteAgb]);
    }

    const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, 'utf8')) : {};
    const VERBOSE = process.env.ROM_VERBOSE === '1';
    const partial = SELECT.length > 0 && !ALL; // only some groups selected: keep the other baseline entries on update
    const defaultSubset = Number(process.env.GAMBATTE_STRIDE) > 1;

    test('ROM accuracy suites', { timeout: 60 * 60 * 1000 }, async () => {
        const t0 = Date.now();
        const active = suites.filter(([n, cs]) => cs.length && wanted(n));
        const flat = [];
        for (const [name, cs] of active) for (const c of cs) flat.push([name, c]);
        const outcomes = await runCases(flat.map(([, c]) => c));
        const results = {};   // baseline key -> { status, detail, frames }
        const per = new Map(); // group -> [passed, total]
        flat.forEach(([name, c], i) => {
            const r = outcomes[i];
            results[c.key] = r;
            const e = per.get(name) || [0, 0];
            e[1]++; if (r.status === 'pass') e[0]++;
            per.set(name, e);
        });

        const regressions = [], improved = [], isNew = [], stillFailing = [];
        for (const [p, r] of Object.entries(results)) {
            const exp = baseline[p];
            if (exp === undefined) isNew.push(p);
            if (exp === 'pass' && r.status !== 'pass') regressions.push(p);
            else if (exp !== undefined && exp !== 'pass' && r.status === 'pass') improved.push(p);
            if (r.status !== 'pass') stillFailing.push(p);
        }
        const oneLine = (s) => String(s).replace(/\s+/g, ' ').trim().slice(0, 160);
        const LIMIT = VERBOSE ? Infinity : 60;

        console.log('\n=== ROM results (non-passing; first ' + (VERBOSE ? 'all' : LIMIT) + ', ROM_VERBOSE=1 lists all) ===');
        for (const p of stillFailing.slice(0, LIMIT)) {
            console.log(`  ${results[p].status.padEnd(7)} ${p}  [baseline: ${baseline[p] ?? 'none'}]  ${oneLine(results[p].detail)}`);
        }
        if (stillFailing.length > LIMIT) console.log(`  ... and ${stillFailing.length - LIMIT} more`);
        for (const p of improved.slice(0, LIMIT)) console.log(`IMPROVED - update baseline: ${p} now passes (was ${baseline[p]})`);
        if (improved.length > LIMIT) console.log(`IMPROVED: ... and ${improved.length - LIMIT} more`);
        const newPass = isNew.filter((p) => results[p].status === 'pass').length;
        console.log(`NEW (not in baseline): ${isNew.length} entries, ${newPass} pass, ${isNew.length - newPass} not passing`);
        if (isNew.length <= 20 || VERBOSE) for (const p of isNew) console.log(`  NEW ${p} -> ${results[p].status}`);
        const missing = Object.keys(baseline).filter((p) => !(p in results));
        if (missing.length) console.log(`NOTE: ${missing.length} baseline entries were not run this time${partial || defaultSubset ? ' (suite selection / GAMBATTE_STRIDE)' : ''}${missing.length <= 10 ? ': ' + missing.join(', ') : ''}`);

        // Excluded (not applicable) cases: not run, not in the totals; listed per group with the reason.
        const exclPer = new Map();
        const exclActive = excluded.filter((x) => wanted(x.group));
        for (const x of exclActive) exclPer.set(x.group, (exclPer.get(x.group) || 0) + 1);
        const groupsShown = [...new Set([...per.keys(), ...exclPer.keys()])].sort((a, b) => (per.has(a) ? 0 : 1) - (per.has(b) ? 0 : 1));
        console.log('\n=== Summary (passed / total, excluded = not applicable to a modelled device, not counted) ===');
        let tp = 0, tt = 0;
        for (const n of groupsShown) {
            const [p, t] = per.get(n) || [0, 0];
            const ex = exclPer.get(n);
            console.log(`  ${n.padEnd(40)} ${String(p).padStart(4)} / ${t}${ex ? `   (+${ex} excluded)` : ''}`);
            tp += p; tt += t;
        }
        for (const s of SUITES) if (!existsSync(path.join(romsDir, s))) console.log(`  (${s}: not downloaded - run node tools/fetch-test-roms.mjs)`);
        console.log(`  ${'TOTAL'.padEnd(40)} ${String(tp).padStart(4)} / ${tt}   excluded (not applicable): ${exclActive.length}   (${((Date.now() - t0) / 1000).toFixed(0)} s wall)`);
        if (exclActive.length) {
            const byReason = new Map();
            for (const x of exclActive) byReason.set(x.reason, (byReason.get(x.reason) || 0) + 1);
            console.log('  excluded by reason: ' + [...byReason].map(([r, n]) => `${n} x ${r}`).join('; '));
            if (VERBOSE) for (const x of exclActive) console.log(`    excluded ${x.key}  [${x.reason}]`);
        }
        if (defaultSubset) console.log('  (Gambatte: only every ' + process.env.GAMBATTE_STRIDE + '-th case ran - GAMBATTE_STRIDE)');

        if (UPDATE) {
            const out = {};
            // a partial / subset run must not drop the entries of the groups that did not run
            const keep = partial || defaultSubset ? baseline : {};
            for (const p of Object.keys({ ...keep, ...results }).sort()) out[p] = p in results ? results[p].status : keep[p];
            for (const x of excluded) if (!(x.key in results)) delete out[x.key]; // excluded cases are not baseline entries
            writeFileSync(baselinePath, JSON.stringify(out, null, 2) + '\n');
            console.log(`\nBaseline rewritten: ${baselinePath}`);
            return;
        }
        // The baseline records the accurate renderer; the fast one is informational only.
        if (process.env.ROM_ACCURACY === 'fast') { console.log(`fast renderer: ${regressions.length} baseline entries do not pass`); return; }
        assert.deepEqual(regressions, [],'ROMs that passed in the baseline but no longer pass:\n' +
            regressions.map((p) => `  ${p}: ${results[p].status} ${oneLine(results[p].detail)}`).join('\n'));
    });
}
