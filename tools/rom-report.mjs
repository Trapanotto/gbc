// Summary of the non-passing ROM cases of the accuracy suite (tests/roms.test.mjs), grouped by directory.
//   node tools/rom-report.mjs                 run the suite with ROM_VERBOSE=1 and summarise its output
//   node tools/rom-report.mjs out.txt         summarise a saved run (output of ROM_VERBOSE=1 node --test tests/roms.test.mjs)
//   node tools/rom-report.mjs --list <prefix> [out.txt]   list the failing cases whose key starts with <prefix> (e.g. gambatte/dma)
// Result lines look like: "  fail    gambatte/dma/xyz.gbc@cgb  [baseline: fail]  message"
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LINE = /^[#\s]*(\S+)\s+(\S+)\s+\[baseline: ([^\]]*)\]\s?(.*)$/;

function parseArgs(argv) {
    const opts = { list: null, file: null };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--list') opts.list = argv[++i] ?? '';
        else if (argv[i] === '-h' || argv[i] === '--help') { opts.help = true; }
        else opts.file = argv[i];
    }
    return opts;
}

function runSuite() {
    const r = spawnSync(process.execPath, ['--test', 'tests/roms.test.mjs'], {
        cwd: root,
        env: { ...process.env, ROM_VERBOSE: '1' },
        encoding: 'utf8',
        maxBuffer: 1 << 28,
    });
    if (r.error) throw r.error;
    return (r.stdout || '') + (r.stderr || '');
}

// Non-passing cases: { status, key, baseline, message, group }
function parse(text) {
    const cases = [];
    for (const line of text.split(/\r?\n/)) {
        const m = LINE.exec(line);
        if (!m || m[1] === 'pass') continue;
        const key = m[2];
        const slash = key.lastIndexOf('/');
        cases.push({ status: m[1], key, baseline: m[3], message: m[4], group: slash < 0 ? '.' : key.slice(0, slash) });
    }
    return cases;
}

function summarise(cases) {
    const groups = new Map();
    for (const c of cases) {
        let g = groups.get(c.group);
        if (!g) groups.set(c.group, g = { count: 0, statuses: new Map(), regress: 0 });
        g.count++;
        g.statuses.set(c.status, (g.statuses.get(c.status) || 0) + 1);
        if (c.baseline === 'pass') g.regress++;
    }
    const rows = [...groups].sort((a, b) => b[1].count - a[1].count || (a[0] < b[0] ? -1 : 1));
    const width = Math.max(5, ...rows.map(([name]) => name.length));
    console.log(`${'group'.padEnd(width)}  count  status breakdown  (baseline pass now failing)`);
    for (const [name, g] of rows) {
        const st = [...g.statuses].map(([s, n]) => `${s} ${n}`).join(', ');
        console.log(`${name.padEnd(width)}  ${String(g.count).padStart(5)}  ${st}${g.regress ? `  (${g.regress} REGRESSED)` : ''}`);
    }
    const total = cases.length;
    const regressed = cases.filter((c) => c.baseline === 'pass').length;
    console.log(`${'TOTAL'.padEnd(width)}  ${String(total).padStart(5)}  in ${groups.size} groups${regressed ? `  (${regressed} REGRESSED)` : ''}`);
}

function list(cases, prefix) {
    const hits = cases.filter((c) => c.key.startsWith(prefix));
    if (!hits.length) { console.log(`no non-passing cases under "${prefix}"`); return; }
    for (const c of hits) console.log(`  ${c.status.padEnd(7)} ${c.key}  [baseline: ${c.baseline}]  ${c.message}`);
    console.log(`${hits.length} case(s) under "${prefix}"`);
}

const opts = parseArgs(process.argv.slice(2));
if (opts.help) {
    console.log('usage: node tools/rom-report.mjs [--list <prefix>] [output-file]');
    process.exit(0);
}
const text = opts.file ? readFileSync(opts.file, 'utf8') : runSuite();
const cases = parse(text);
if (!cases.length && !opts.file && !/ROM results/.test(text)) {
    console.error(text.slice(-2000));
    console.error('no ROM results found in the suite output');
    process.exit(1);
}
if (opts.list !== null) list(cases, opts.list);
else summarise(cases);
