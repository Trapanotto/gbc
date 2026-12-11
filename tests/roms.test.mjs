// Accuracy regression test: runs the public Blargg / Mooneye ROMs through the emulator and
// compares each result with tests/rom-baseline.json.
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

if (!existsSync(path.join(romsDir, 'blargg')) && !existsSync(path.join(romsDir, 'mooneye'))) {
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

    const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, 'utf8')) : {};

    test('ROM accuracy suites', { timeout: 30 * 60 * 1000 }, async () => {
        const results = {};   // rel path -> { status, detail, frames }
        const summary = [];   // [group, passed, total]
        const t0 = Date.now();
        for (const [name, maxFrames, files, groupModel] of groups) {
            let passed = 0;
            for (const f of files) {
                const r = await runRom(f, { maxFrames, model: groupModel || (cgbHardwareTest(f) ? 'cgb' : 'auto') });
                results[rel(f)] = r;
                if (r.status === 'pass') passed++;
            }
            summary.push([name, passed, files.length]);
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
        for (const [n, p, t] of summary) { console.log(`  ${n.padEnd(34)} ${String(p).padStart(3)} / ${t}`); tp += p; tt += t; }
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
