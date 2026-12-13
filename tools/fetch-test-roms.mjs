// Downloads the public Game Boy test ROM suites into tests/roms/ (idempotent).
//   - Blargg's test ROMs: GitHub retrio/gb-test-roms  -> tests/roms/blargg
//   - Mooneye Test Suite (prebuilt): gekkio.fi          -> tests/roms/mooneye
//   - dmg-acid2, cgb-acid2, Mealybug Tearoom, SameSuite, rtc3test, AGE, Bully, cgb-acid-hell, Gambatte,
//     GBMicrotest, little-things-gb, MBC3 tester, Mooneye (c-sp copy: madness / manual-only references and
//     the wilbertpol fork), Scribbltests, Strikethrough, TurtleTests (prebuilt, with reference
//     screenshots): GitHub release zip of c-sp/game-boy-test-roms -> tests/roms/<suite>
// The files are only ever used as data for the emulator.
import { execFileSync } from 'node:child_process';
import { inflateRawSync } from 'node:zlib';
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

// c-sp/game-boy-test-roms release zip: prebuilt ROMs + reference screenshots of many suites. Pinned so
// the baseline stays reproducible. Only the suites below are extracted (Blargg/Mooneye come from above).
const CSP_VERSION = 'v7.0';
const CSP_URL = `https://github.com/c-sp/game-boy-test-roms/releases/download/${CSP_VERSION}/game-boy-test-roms-${CSP_VERSION}.zip`;
const CSP_SUITES = ['dmg-acid2', 'cgb-acid2', 'mealybug-tearoom-tests', 'same-suite', 'rtc3test',
    'age-test-roms', 'bully', 'cgb-acid-hell', 'gambatte', 'gbmicrotest', 'little-things-gb', 'mbc3-tester',
    'mooneye-test-suite', 'mooneye-test-suite-wilbertpol', 'scribbltests', 'strikethrough', 'turtle-tests'];

// Minimal zip reader (stored / deflate entries) so extraction does not depend on tar/unzip flavours.
function extractZip(zip, wanted, outDir) {
    const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    let eocd = -1;
    for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65557); i--) {
        if (dv.getUint32(i, true) === 0x06054B50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('zip: end of central directory not found');
    const entries = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    let n = 0;
    for (let k = 0; k < entries; k++) {
        if (dv.getUint32(p, true) !== 0x02014B50) throw new Error('zip: bad central directory entry');
        const method = dv.getUint16(p + 10, true);
        const csize = dv.getUint32(p + 20, true);
        const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true);
        const local = dv.getUint32(p + 42, true);
        const name = zip.subarray(p + 46, p + 46 + nameLen).toString('utf8');
        p += 46 + nameLen + extraLen + commentLen;
        const parts = name.split('/');
        if (name.endsWith('/') || !wanted.includes(parts[0])) continue;
        if (parts.some((s) => s === '..' || s === '') || path.isAbsolute(name) || name.includes('\\')) throw new Error('zip: unsafe path ' + name);
        const dataAt = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
        const raw = zip.subarray(dataAt, dataAt + csize);
        const data = method === 0 ? raw : method === 8 ? inflateRawSync(raw) : null;
        if (!data) throw new Error(`zip: unsupported method ${method} for ${name}`);
        const dest = path.join(outDir, ...parts);
        mkdirSync(path.dirname(dest), { recursive: true });
        writeFileSync(dest, data);
        n++;
    }
    return n;
}

function fetchCsp() {
    const missing = CSP_SUITES.filter((s) => !existsSync(path.join(romsDir, s, '.complete')));
    if (!missing.length) return console.log('c-sp suites: already present, skipping');
    console.log(`c-sp: downloading ${CSP_URL} (for ${missing.join(', ')})`);
    const zip = run('curl', ['-fsSL', '--retry', '3', CSP_URL], { maxBuffer: 64 << 20 });
    for (const s of missing) rmSync(path.join(romsDir, s), { recursive: true, force: true });
    const n = extractZip(zip, missing, romsDir);
    for (const s of missing) {
        if (!existsSync(path.join(romsDir, s))) throw new Error(`c-sp: suite ${s} not found in the zip`);
        writeFileSync(path.join(romsDir, s, '.complete'), CSP_VERSION + '\n');
    }
    console.log(`c-sp: done (${n} files)`);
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
    fetchCsp();
    const counts = ['blargg', 'mooneye', ...CSP_SUITES].map((s) => `${s} ${count(path.join(romsDir, s), ['.gb', '.gbc'])}`);
    console.log('ROMs: ' + counts.join(', '));
} catch (e) {
    console.error('fetch failed: ' + e.message);
    process.exit(1);
}
