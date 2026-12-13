import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCheat, CheatSet } from '../js/cheats.js';

// Hand-computed Game Genie example, 6-digit "2B3-C8D":
//   A=2 B=B C=3 D=C E=8 F=D
//   value = (A<<4)|B = 0x2B
//   addr  = ((F^0xF)<<12) | (C<<8) | (D<<4) | E
//         = ((0xD^0xF)=0x2)<<12 | 0x3<<8 | 0xC<<4 | 0x8
//         = 0x2000 | 0x300 | 0xC0 | 0x8 = 0x23C8
//
// 9-digit "2B3-C8D-5E7" uses the same first six digits, plus G=5 H=E I=7:
//   t = (G<<4)|I = 0x57 (0101 0111)
//   rotate right 2 within 8 bits: low bits 11 move to the top -> 1101 0101 = 0xD5
//   compare = 0xD5 ^ 0xBA = 1101 0101 ^ 1011 1010 = 0110 1111 = 0x6F
//   (H = E is a check digit and is ignored)

// Hand-computed GameShark example "01F23BC0":
//   bank = 0x01, value = 0xF2, EF = 0x3B (low), GH = 0xC0 (high)
//   addr = (0xC0 << 8) | 0x3B = 0xC03B

test('parseCheat decodes a 6-digit Game Genie code', () => {
  assert.deepEqual(parseCheat('2B3-C8D'), {
    type: 'gg',
    code: '2B3-C8D',
    addr: 0x23C8,
    value: 0x2B,
    compare: null,
  });
});

test('parseCheat decodes a 9-digit Game Genie code including compare', () => {
  assert.deepEqual(parseCheat('2B3-C8D-5E7'), {
    type: 'gg',
    code: '2B3-C8D-5E7',
    addr: 0x23C8,
    value: 0x2B,
    compare: 0x6F,
  });
});

test('parseCheat ignores case, spaces and dash placement', () => {
  assert.equal(parseCheat('  2b3c8d5e7 ').code, '2B3-C8D-5E7');
  assert.equal(parseCheat('2B3-C8D-5E7').compare, 0x6F);
  assert.equal(parseCheat('2b3c8d').code, '2B3-C8D');
  assert.equal(parseCheat('2b3c8d').addr, 0x23C8);
});

test('parseCheat decodes a GameShark code', () => {
  assert.deepEqual(parseCheat('01f23bc0'), {
    type: 'gs',
    code: '01F23BC0',
    bank: 0x01,
    value: 0xF2,
    addr: 0xC03B,
  });
});

test('parseCheat rejects invalid input', () => {
  assert.equal(parseCheat(''), null);
  assert.equal(parseCheat(null), null);
  assert.equal(parseCheat(undefined), null);
  assert.equal(parseCheat(12345678), null);
  // wrong lengths (after removing dashes and spaces)
  assert.equal(parseCheat('12345'), null);
  assert.equal(parseCheat('1234567'), null);
  assert.equal(parseCheat('123456789A'), null);
  // non-hex characters
  assert.equal(parseCheat('2G3-C8D'), null);
  assert.equal(parseCheat('01F23BZ0'), null);
  assert.equal(parseCheat('2B3-C8D-5E!'), null);
});

test('parseCheat rejects Game Genie addresses at or above 0x8000', () => {
  // F=5 -> (5^0xF)=0xA -> addr 0xA34A
  assert.equal(parseCheat('123-4A5'), null);
  assert.equal(parseCheat('123-4A5-000'), null);
});

test('parseCheat rejects GameShark addresses outside 0xA000..0xDFFF', () => {
  // addr = 0x203B
  assert.equal(parseCheat('01F23B20'), null);
  // addr = 0x7856
  assert.equal(parseCheat('12345678'), null);
  // addr = 0xE000 (just past the range)
  assert.equal(parseCheat('000000E0'), null);
  // addr = 0x9FFF (just below the range)
  assert.equal(parseCheat('00009FFF'), null);
  // addr = 0xA000 (first valid address)
  assert.equal(parseCheat('000000A0').addr, 0xA000);
});

test('romPatch returns the patched value only when addr matches and compare is unset', () => {
  const set = new CheatSet();
  set.add('2B3-C8D', 'no compare');
  assert.equal(set.romPatch(0x23C8, 0x10), 0x2B);
  assert.equal(set.romPatch(0x23C8, 0xFF), 0x2B);
  assert.equal(set.romPatch(0x23C9, 0x10), 0x10);
});

test('romPatch honours compare values', () => {
  const set = new CheatSet();
  set.add('2B3-C8D-5E7', 'with compare');
  assert.equal(set.romPatch(0x23C8, 0x6F), 0x2B);
  assert.equal(set.romPatch(0x23C8, 0x00), 0x00);
  assert.equal(set.romPatch(0x23C8, 0x6E), 0x6E);
});

test('romPatch falls through to a later entry whose compare matches', () => {
  // "1A3-C8D-5E8": same addr 0x23C8, value 0x1A, compare: t=0x58 -> rot 0x16 -> 0x16^0xBA = 0xAC
  const set = new CheatSet();
  set.add('2B3-C8D-5E7', 'first');
  set.add('1A3-C8D-5E8', 'second');
  assert.equal(set.romPatch(0x23C8, 0x6F), 0x2B);
  assert.equal(set.romPatch(0x23C8, 0xAC), 0x1A);
  assert.equal(set.romPatch(0x23C8, 0x00), 0x00);
});

test('romPatch is unaffected by disabled entries', () => {
  const set = new CheatSet();
  set.add('2B3-C8D');
  set.toggle(0);
  assert.equal(set.romPatch(0x23C8, 0x10), 0x10);
  assert.equal(set.hasRomPatches, false);
  set.toggle(0);
  assert.equal(set.romPatch(0x23C8, 0x10), 0x2B);
  assert.equal(set.hasRomPatches, true);
});

test('hasRomPatches is false for an empty set and for GameShark-only sets', () => {
  const set = new CheatSet();
  assert.equal(set.hasRomPatches, false);
  set.add('01F23BC0');
  assert.equal(set.hasRomPatches, false);
  set.add('2B3-C8D');
  assert.equal(set.hasRomPatches, true);
});

test('add rejects duplicates and invalid codes', () => {
  const set = new CheatSet();
  const first = set.add('2B3-C8D', 'one');
  assert.equal(first.enabled, true);
  assert.equal(first.label, 'one');
  assert.equal(set.add('2b3c8d', 'dup'), null);
  assert.equal(set.add('nope'), null);
  assert.equal(set.list.length, 1);
  // same address but different code is allowed
  assert.notEqual(set.add('2B3-C8D-5E7'), null);
  assert.equal(set.list.length, 2);
});

test('remove and clear update the list and the ROM lookup', () => {
  const set = new CheatSet();
  set.add('2B3-C8D');
  set.add('01F23BC0');
  set.remove(0);
  assert.equal(set.list.length, 1);
  assert.equal(set.romPatch(0x23C8, 0x10), 0x10);
  set.clear();
  assert.equal(set.list.length, 0);
  assert.equal(set.hasRomPatches, false);
});

test('applyRam writes only enabled GameShark entries', () => {
  const set = new CheatSet();
  set.add('01F23BC0'); // addr 0xC03B, value 0xF2
  set.add('023344D5'); // bank 0x02, value 0x33, addr 0xD544
  set.add('2B3-C8D'); // Game Genie: must not be written
  const writes = [];
  set.applyRam((addr, value) => writes.push([addr, value]));
  assert.deepEqual(writes, [[0xC03B, 0xF2], [0xD544, 0x33]]);

  set.toggle(1);
  writes.length = 0;
  set.applyRam((addr, value) => writes.push([addr, value]));
  assert.deepEqual(writes, [[0xC03B, 0xF2]]);
});

test('toJSON / fromJSON round trip preserves codes, labels and enabled state', () => {
  const set = new CheatSet();
  set.add('2B3-C8D-5E7', 'gg');
  set.add('01F23BC0', 'gs');
  set.toggle(1);
  const json = JSON.parse(JSON.stringify(set.toJSON()));
  assert.deepEqual(json, [
    { code: '2B3-C8D-5E7', label: 'gg', enabled: true },
    { code: '01F23BC0', label: 'gs', enabled: false },
  ]);

  const back = CheatSet.fromJSON(json);
  assert.deepEqual(back.toJSON(), json);
  assert.equal(back.romPatch(0x23C8, 0x6F), 0x2B);
  assert.equal(back.list[1].addr, 0xC03B);
});

test('fromJSON skips invalid entries and tolerates non-arrays', () => {
  const set = CheatSet.fromJSON([
    { code: 'zzz', label: 'bad' },
    null,
    5,
    { label: 'no code' },
    { code: '2B3-C8D', label: 'ok', enabled: false },
    { code: '2b3c8d', label: 'dup' },
  ]);
  assert.deepEqual(set.toJSON(), [{ code: '2B3-C8D', label: 'ok', enabled: false }]);

  assert.equal(CheatSet.fromJSON('nope').list.length, 0);
  assert.equal(CheatSet.fromJSON(null).list.length, 0);
  assert.equal(CheatSet.fromJSON({ code: '2B3-C8D' }).list.length, 0);
});

test('constructor starts with an empty list', () => {
  assert.deepEqual(new CheatSet().list, []);
});

test('applyRam passes the bank byte as the third argument', () => {
  const set = new CheatSet();
  set.add('01F23BC0'); // bank 0x01
  set.add('023344D5'); // bank 0x02, addr 0xD544
  set.add('0A5566A1'); // bank 0x0A, addr 0xA166
  const writes = [];
  set.applyRam((addr, value, bank) => writes.push([addr, value, bank]));
  assert.deepEqual(writes, [[0xC03B, 0xF2, 0x01], [0xD544, 0x33, 0x02], [0xA166, 0x55, 0x0A]]);
});

test('applyRam with mmu.cheatWrite targets the bank without changing the game banking', async () => {
  const { MMU } = await import('../js/mmu.js');
  const mmu = new MMU();
  mmu.verbose = false;
  const rom = new Uint8Array(0x8000);
  rom[0x143] = 0x80; rom[0x147] = 0x1B; rom[0x149] = 3; // CGB, MBC5+RAM+BATTERY, 32 KiB RAM
  mmu.loadRom(rom);
  mmu.writeByte(0xFF70, 5);
  const set = new CheatSet();
  set.add('02112 3A0'); // bank 2, value 0x11, addr 0xA023
  set.add('03225 4D0'); // bank 3, value 0x22, addr 0xD054
  set.applyRam((a, v, b) => mmu.cheatWrite(a, v, b));
  assert.equal(mmu.eram[2 * 8192 + 0x23], 0x11);
  assert.equal(mmu.wram[3 * 4096 + 0x54], 0x22);
  assert.equal(mmu.ramBank, 0);
  assert.equal(mmu.wramBank, 5);
});
