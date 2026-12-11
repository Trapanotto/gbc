// blargg oam_bug/7-timing_effect cannot report "Passed" as shipped: the ROM mirrors everything it
// prints into cartridge RAM from $A004 with no upper bound (common/shell.s, write_text_out). The
// correct output is 20 OAM dumps (~10.5 KB), so the mirror runs past the 8 KB of cartridge RAM into
// $C000+, where the ROM keeps its own code, and the test destroys itself. In tests/rom-baseline.json
// it is therefore recorded as "timeout".
//
// This test checks the actual OAM-corruption behaviour instead: with the text mirror disabled
// (write_text_out patched to RET, in a temporary copy only) the ROM runs all 116 timings and its
// own CRC check over the printed dumps must pass. Screen output and CRC are untouched by the patch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const romPath = path.join(here, 'roms', 'blargg', 'oam_bug', 'rom_singles', '7-timing_effect.gb');
const WRITE_TEXT_OUT = 0x43E7; // ROM bank 1, file offset == address

test('oam_bug 7-timing_effect passes its CRC check once the cartridge-RAM text mirror is disabled',
    { skip: existsSync(romPath) ? false : 'tests/roms/ not found - run `node tools/fetch-test-roms.mjs`' },
    async () => {
        const { runRom } = await import('./rom-runner.mjs');
        const rom = new Uint8Array(readFileSync(romPath));
        rom[WRITE_TEXT_OUT] = 0xC9; // RET
        const dir = mkdtempSync(path.join(os.tmpdir(), 'gbc-oam7-'));
        try {
            const patched = path.join(dir, '7-timing_effect-nomirror.gb');
            writeFileSync(patched, rom);
            const r = await runRom(patched, { maxFrames: 2400, model: 'dmg' });
            assert.equal(r.status, 'pass', r.detail);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
