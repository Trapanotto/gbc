// Downloads the public Game Boy test ROM suites into tests/roms/ (idempotent).
//   - Blargg's test ROMs: GitHub retrio/gb-test-roms  -> tests/roms/blargg
//   - Mooneye Test Suite (prebuilt): gekkio.fi          -> tests/roms/mooneye
// The files are only ever used as data for the emulator.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const romsDir = path.join(root, 'tests', 'roms');
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'], ...opts });
const curl = (url) => run('curl', ['-fsSL', '--retry', '3', url], { maxBuffer: 64 << 20 });

function fetchBlargg() {
    const dest = path.join(romsDir, 'blargg');
    if (existsSync(path.join(dest, '.complete'))) return console.log('blargg: already present, skipping');
    rmSync(dest, { recursive: true, force: true });
    console.log('blargg: git clone https://github.com/retrio/gb-test-roms');
    run('git', ['clone', '--depth', '1', 'https://github.com/retrio/gb-test-roms.git', dest]);
    rmSync(path.join(dest, '.git'), { recursive: true, force: true });
    writeFileSync(path.join(dest, '.complete'), '');
    console.log('blargg: done');
}

function fetchMooneye() {
    const dest = path.join(romsDir, 'mooneye');
    if (existsSync(path.join(dest, '.complete'))) return console.log('mooneye: already present, skipping');
    const base = 'https://gekkio.fi/files/mooneye-test-suite/';
    const listing = curl(base).toString('utf8');
    const dirs = [...listing.matchAll(/href="(mts-[^"/]+)\/"/g)].map((m) => m[1]).sort();
    if (!dirs.length) throw new Error('no mts-* directories found at ' + base);
    const newest = dirs[dirs.length - 1];
    const url = `${base}${newest}/${newest}.tar.xz`;
    console.log('mooneye: downloading ' + url);
    rmSync(dest, { recursive: true, force: true });
    mkdirSync(dest, { recursive: true });
    const archive = path.join(romsDir, newest + '.tar.xz');
    run('curl', ['-fsSL', '--retry', '3', '-o', archive, url]);
    // relative paths + cwd: GNU tar on Windows treats 'C:' as a remote host
    run('tar', ['-xJf', path.basename(archive), '-C', 'mooneye', '--strip-components=1'], { cwd: romsDir });
    rmSync(archive, { force: true });
    writeFileSync(path.join(dest, '.complete'), newest + '\n');
    console.log('mooneye: done (' + newest + ')');
}

function count(dir, ext) {
    let n = 0;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) n += count(p, ext);
        else if (ext.some((x) => e.name.endsWith(x))) n++;
    }
    return n;
}

try {
    mkdirSync(romsDir, { recursive: true });
    fetchBlargg();
    fetchMooneye();
    console.log(`ROMs: blargg ${count(path.join(romsDir, 'blargg'), ['.gb', '.gbc'])}, mooneye ${count(path.join(romsDir, 'mooneye'), ['.gb', '.gbc'])}`);
} catch (e) {
    console.error('fetch failed: ' + e.message);
    process.exit(1);
}
