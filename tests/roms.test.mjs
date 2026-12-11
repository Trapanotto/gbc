// Accuracy regression test: runs the public Blargg / Mooneye / dmg-acid2 / cgb-acid2 / Mealybug Tearoom /
// SameSuite / rtc3test ROMs through the emulator and compares each result with tests/rom-baseline.json.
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
    const { runRom } = await import('./rom-runner.mjs');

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

    const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, 'utf8')) : {};

    test('ROM accuracy suites', { timeout: 30 * 60 * 1000 }, async () => {
        const { compareFrame } = await import('./screenshot.mjs');
        const results = {};   // baseline key -> { status, detail, frames }
        const summary = [];   // [group, passed, total, seconds]
        const t0 = Date.now();
        for (const [name, cases] of suites) {
            if (!cases.length) continue;
            let passed = 0;
            const tg = Date.now();
            for (const c of cases) {
                let r = await runRom(c.file, c.opts);
                if (c.ref && r.frame) {
                    // Screenshot tests: the frame decides, whatever the registers say.
                    const { diff, total } = compareFrame(r.frame, r.cgbMode, c.ref);
                    const where = r.status === 'timeout' ? `no LD B,B within ${c.opts.maxFrames} frames, ` : '';
                    r = diff === 0
                        ? { ...r, status: 'pass', detail: `${where}screenshot matches` }
                        : { ...r, status: r.status === 'timeout' ? 'timeout' : 'fail', detail: `${where}${diff} of ${total} pixels differ from ${path.basename(c.ref)}` };
                }
                delete r.frame;
                results[c.key] = r;
                if (r.status === 'pass') passed++;
            }
            summary.push([name, passed, cases.length, (Date.now() - tg) / 1000]);
        }

        const regressions = [], improved = [], isNew = [], stillFailing = [];
        for (const [p, r] of Object.entries(results)) {
            const exp = baseline[p];
            if (exp === undefined) isNew.push(p);
            if (exp === 'pass' && r.status !== 'pass') regressions.push(p);
            else if (exp !== undefined && exp !== 'pass' && r.status === 'pass') improved.push(p);
            if (r.status !== 'pass') stillFailing.push(p);
        }
        const oneLine = (s) => String(s).replace(/\s+/g, ' ').trim().slice(0, 160);

        console.log('\n=== ROM results (non-passing) ===');
        for (const p of stillFailing) {
            console.log(`  ${results[p].status.padEnd(7)} ${p}  [baseline: ${baseline[p] ?? 'none'}]  ${oneLine(results[p].detail)}`);
        }
        for (const p of improved) console.log(`IMPROVED - update baseline: ${p} now passes (was ${baseline[p]})`);
        for (const p of isNew) console.log(`NEW (not in baseline): ${p} -> ${results[p].status}`);
        const missing = Object.keys(baseline).filter((p) => !(p in results));
        for (const p of missing) console.log(`NOTE: baseline entry has no ROM this run: ${p}`);

        console.log('\n=== Summary (passed / total) ===');
        let tp = 0, tt = 0;
        for (const [n, p, t, s] of summary) {
            console.log(`  ${n.padEnd(34)} ${String(p).padStart(3)} / ${String(t).padEnd(4)} ${s >= 0.5 ? `(${s.toFixed(1)} s)` : ''}`.trimEnd());
            tp += p; tt += t;
        }
        for (const s of SUITES) if (!existsSync(path.join(romsDir, s))) console.log(`  (${s}: not downloaded - run node tools/fetch-test-roms.mjs)`);
        console.log(`  ${'TOTAL'.padEnd(34)} ${String(tp).padStart(3)} / ${tt}   (${((Date.now() - t0) / 1000).toFixed(0)} s)`);

        if (UPDATE) {
            const out = {};
            for (const p of Object.keys(results).sort()) out[p] = results[p].status;
            writeFileSync(baselinePath, JSON.stringify(out, null, 2) + '\n');
            console.log(`\nBaseline rewritten: ${baselinePath}`);
            return;
        }
        assert.deepEqual(regressions, [], 'ROMs that passed in the baseline but no longer pass:\n' +
            regressions.map((p) => `  ${p}: ${results[p].status} ${oneLine(results[p].detail)}`).join('\n'));
    });
}
