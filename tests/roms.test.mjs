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
// targets DMG (dmgABC*, dmgABCmgb, GS) or CGB (cgb, cgbABCDE, C). We skip dmg0, cgb0, mgb, sgb,
// sgb2, agb, ags, S (SGB) and A (AGB) because this emulator models DMG(ABC) and CGB(ABCDE) only.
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

    function mooneyeApplicable(file) {
        const m = /-([A-Za-z0-9]+)\.gbc?$/.exec(file);
        if (!m) return true;
        const t = m[1];
        if (/^(dmg0|cgb0|mgb|sgb2?|agb|ags|S|A)$/.test(t)) return false;
        if (/^dmgABC/.test(t) || t === 'GS' || /^cgb(ABCDE.*)?$/.test(t) || t === 'C') return true;
        return true; // no recognised hardware tag
    }

    // Mooneye ROMs for CGB hardware (suffix C / cgb / cgbABCDE) usually carry a DMG header, so the
    // header alone would run them on a DMG; run them on CGB hardware (DMG-compatibility mode when
    // the header has no CGB flag).
    const cgbHardwareTest = (file) => /^mooneye\//.test(rel(file)) && /-(C|cgb|cgbABCDE)\.gbc?$/.test(file);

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
        return mooneyeApplicable(f);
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
    const suites = groups.map(([name, maxFrames, files, groupModel]) => [name, files.map((f) => ({
        key: rel(f), file: f, opts: { maxFrames, model: groupModel || (cgbHardwareTest(f) ? 'cgb' : 'auto') },
    }))]);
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
    // tests are CGB-E only). Skipped: sgb/ (SGB-only) and revision-specific ROMs for other revisions
    // (-A, -cgb0*, -cgbB*); -cgbDE is kept.
    const same = path.join(romsDir, 'same-suite');
    const sameFiles = walk(same).filter((f) => !/[\\/]sgb[\\/]/.test(f) && !/-(A|cgb0\w*|cgbB\w*)\.gbc?$/.test(f));
    const sameDirs = [...new Set(sameFiles.map((f) => path.dirname(rel(f))))].sort();
    for (const d of sameDirs) {
        suites.push([d, sameFiles.filter((f) => path.dirname(rel(f)) === d).map((f) => ({
            key: rel(f), file: f, opts: { model: 'cgb', maxFrames: 600, stopOnLdBB: true, clock: 'emulated' },
        }))]);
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
        // mgb_oam_dma_halt_sprites: reference is a 3-grey image of an MGB; DMG shades 0xAA/0x55 map to its 0xB0/0x68.
        const mg = path.join(mooneyeCsp, 'madness', 'mgb_oam_dma_halt_sprites.gb');
        if (hasPng(mg)) cs.push(refShot(mg, path.join(mooneyeCsp, 'madness', 'mgb_oam_dma_halt_sprites_expected.png'),
            { key: 'mooneye-extra/madness/mgb_oam_dma_halt_sprites.gb@dmg', refMap: [[0xB0B0B0, 0xAAAAAA], [0x686868, 0x555555]], opts: { model: 'dmg', runFrames: 300 } }));
        suites.push(['mooneye-extra (screenshots)', cs]);
    }

    // --- Mooneye, wilbertpol fork: Fibonacci registers when the ROM executes the undefined opcode 0xED.
    // Hardware tag rules as for Mooneye above; CGB ('-C', '-cgb') ROMs run on CGB hardware; skipped: A, mgb, S, sgb, sgb2, dmg0, cgb0.
    // Skipped directories: manual-only, madness (handled above), utils, logic-analysis (logic analyser captures).
    const wilbert = path.join(romsDir, 'mooneye-test-suite-wilbertpol');
    if (hasDir('mooneye-test-suite-wilbertpol')) {
        const files = walk(wilbert).filter((f) => !/^mooneye-test-suite-wilbertpol\/(manual-only|madness|utils|logic-analysis)\//.test(rel(f)) && mooneyeApplicable(f));
        const dirs = new Set(files.map((f) => { const r = rel(f).split('/'); return r.length > 3 ? r[1] + '/' + r[2] : r[1]; }));
        for (const d of [...dirs].sort()) {
            const fs = files.filter((f) => { const r = rel(f).split('/'); return (r.length > 3 ? r[1] + '/' + r[2] : r[1]) === d; });
            suites.push([`wilbertpol/${d}`, fs.map((f) => ({
                key: rel(f), file: f,
                opts: { maxFrames: 600, stopOnED: true, model: /-(C|cgb)\.gb$/.test(f) ? 'cgb' : 'auto' },
            }))]);
        }
    }

    // --- GBMicrotest: HRAM 0xFF82 == 0x01 passes, 0xFF fails (only that byte counts). DMG-CPU-08 -> dmg. 6 frames
    // (the howto says 2 suffice); is_if_set_during_ime0 needs ~380 ms.
    if (hasDir('gbmicrotest')) {
        const files = walk(path.join(romsDir, 'gbmicrotest'));
        suites.push(['gbmicrotest', files.map((f) => ({
            key: rel(f), file: f, opts: { model: 'dmg', hramResult: true, maxFrames: /is_if_set_during_ime0/.test(f) ? 40 : 6 },
        }))]);
    }

    // --- AGE test roms: LD B,B when done; Fibonacci registers pass, or a screenshot per device when ROM-name.png
    // files exist. The device tags in the names (dmgC, cgbBCE, ncmBC: CGB in non-CGB mode) select the model:
    // dmgC -> dmg; cgb/ncm with C -> CGB-C (cgbRevision 'C'); with E -> CGB-D (the emulator's other revision;
    // CGB E is not modelled separately); B alone is not modelled and is skipped.
    if (hasDir('age-test-roms')) {
        const age = path.join(romsDir, 'age-test-roms');
        const TAG = /^(dmgC|cgb[A-E]+|ncm[A-E]+)$/;
        const runsFor = (tag) => {
            if (tag === 'dmgC') return [{ model: 'dmg', rev: 'D', k: 'dmg' }];
            const letters = tag.replace(/^(cgb|ncm)/, '');
            const out = [];
            if (letters.includes('C')) out.push({ model: 'cgb', rev: 'C', k: 'cgb-c' });
            if (letters.includes('E') || letters.includes('D')) out.push({ model: 'cgb', rev: 'D', k: 'cgb-e' });
            return out;
        };
        const byDir = new Map();
        for (const f of walk(age)) {
            const base = path.basename(f).replace(/\.gb$/, '');
            const pngs = readdirSync(path.dirname(f)).filter((n) => n.endsWith('.png') && n.startsWith(base + '-') && TAG.test(n.slice(base.length + 1, -4)));
            const items = [];
            if (pngs.length) for (const n of pngs) items.push([n.slice(base.length + 1, -4), path.join(path.dirname(f), n)]);
            else for (const t of base.split('-').filter((p) => TAG.test(p))) items.push([t, null]);
            const cs = [];
            for (const [tag, ref] of items) for (const r of runsFor(tag)) {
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
        for (const [model, ref, rev] of refs) {
            if (!existsSync(ref)) continue;
            misc.push([group, refShot(f, ref, {
                key: `${rel(f)}@${model}`,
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
        for (const b of ['a', 'b', 'select', 'start', 'right', 'left', 'up', 'down']) { inputs.push([fr, b, true], [fr + 6, b, false]); fr += 15; }
        for (const [model, refName] of [['dmg', 'tellinglys-dmg.png'], ['cgb', 'tellinglys-cgb.png']]) {
            if (existsSync(f) && existsSync(png('little-things-gb', refName))) {
                misc.push(['little-things-gb', refShot(f, png('little-things-gb', refName), { key: `${rel(f)}@${model}`, opts: { model, runFrames: fr + 420, inputs } })]);
            }
        }
    }
    // Scribbltests (reference images: '-cgb-dmg' = identical on both; statcount.gb / fairylake / winpos have none)
    const scr = (rom, dmgRef, cgbRef, frames) => addShots('scribbltests', rom, [['dmg', png('scribbltests', dmgRef)], ['cgb', png('scribbltests', cgbRef)]], frames);
    scr('lycscx/lycscx.gb', 'lycscx/lycscx-cgb-dmg.png', 'lycscx/lycscx-cgb-dmg.png', 30);
    scr('lycscy/lycscy.gb', 'lycscy/lycscy-cgb-dmg.png', 'lycscy/lycscy-cgb-dmg.png', 30);
    scr('palettely/palettely.gb', 'palettely/palettely-dmg.png', 'palettely/palettely-cgb.png', 30);
    scr('scxly/scxly.gb', 'scxly/scxly-dmg.png', 'scxly/scxly-cgb.png', 30);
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
    // dmg08 -> model 'dmg'; cgb04c -> CGB hardware revision C (cgbRevision 'C'). AGB expectations are not modelled.
    // All of them run by default (about 6000 cases, ~30 s on a 24-thread machine); GAMBATTE_STRIDE=n runs every n-th case.
    if (hasDir('gambatte')) {
        const gdir = path.join(romsDir, 'gambatte');
        const gfiles = walk(gdir);
        const byDir = new Map();
        const mk = (f, model, extra) => ({
            key: `${rel(f)}${extra.png ? '#png' : ''}@${model}`, file: f, ...extra.rule,
            opts: { model, cgbRevision: 'C', runFrames: 16, captureFrame: true, clock: 'emulated', audioProbe: extra.audio },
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

        console.log('\n=== Summary (passed / total) ===');
        let tp = 0, tt = 0;
        for (const [n, [p, t]] of per) {
            console.log(`  ${n.padEnd(40)} ${String(p).padStart(4)} / ${t}`);
            tp += p; tt += t;
        }
        for (const s of SUITES) if (!existsSync(path.join(romsDir, s))) console.log(`  (${s}: not downloaded - run node tools/fetch-test-roms.mjs)`);
        console.log(`  ${'TOTAL'.padEnd(40)} ${String(tp).padStart(4)} / ${tt}   (${((Date.now() - t0) / 1000).toFixed(0)} s wall)`);
        if (defaultSubset) console.log('  (Gambatte: only every ' + process.env.GAMBATTE_STRIDE + '-th case ran - GAMBATTE_STRIDE)');

        if (UPDATE) {
            const out = {};
            // a partial / subset run must not drop the entries of the groups that did not run
            const keep = partial || defaultSubset ? baseline : {};
            for (const p of Object.keys({ ...keep, ...results }).sort()) out[p] = p in results ? results[p].status : keep[p];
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
