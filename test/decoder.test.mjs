import assert from 'node:assert/strict';
import test from 'node:test';

import {
  AUTH_INIT_FRAME,
  AUTH_RESPONSE_FRAME,
  build55aaFrame,
  buildClockFrame,
  buildGuestProfileFrame,
  CMD,
  decodeCompositionRecord,
  encodeProfileByte,
  Rmsc05SessionDecoder,
  validate55aaFrame,
} from '../src/index.mjs';

const u16 = (n) => [(n >> 8) & 0xff, n & 0xff];
const u32 = (n) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];

function makeSynthetic0x25(weightKg = 68.5) {
  return build55aaFrame(CMD.COMPOSITION, [
    0x06,
    0x11,
    ...u32(Math.round(weightKg * 100)),
    0x0a,
    ...u16(245), ...u16(3100), ...u16(3050), ...u16(2600), ...u16(2580),
    ...u16(160), ...u16(2700), ...u16(2650), ...u16(2200), ...u16(2180),
    0x09,
    ...u16(215),
    ...u16(237),
    ...u16(442),
    ...u16(7),
    ...u16(575),
    ...u16(82),
  ]);
}

test('auth handshake frames have valid checksums', () => {
  assert.equal(validate55aaFrame(AUTH_INIT_FRAME)?.cmd, CMD.AUTH_INIT);
  assert.equal(validate55aaFrame(AUTH_RESPONSE_FRAME)?.cmd, CMD.AUTH_RESPONSE);
});

test('encodeProfileByte packs sex in bit 7 and age in bits 0..6', () => {
  assert.equal(encodeProfileByte('male', 35), 0xa3);
  assert.equal(encodeProfileByte('female', 35), 0x23);
  assert.equal(encodeProfileByte('male', 61), 0xbd);
});

test('buildGuestProfileFrame and buildClockFrame produce valid 55AA frames', () => {
  const b2 = buildGuestProfileFrame(0, { heightCm: 170, lastWeightKg: 68.5, sex: 'female', age: 62 });
  const v2 = validate55aaFrame(b2);
  assert.equal(v2?.cmd, CMD.PROFILE_WRITE);
  assert.equal(v2?.payload[1], 0x09);
  assert.equal(v2?.payload[6], encodeProfileByte('female', 62));

  const b3 = buildClockFrame(1, new Date('2026-12-10T12:00:00Z'));
  const v3 = validate55aaFrame(b3);
  assert.equal(v3?.cmd, CMD.CLOCK_WRITE);
  assert.equal(v3?.len, 11);
});

test('Rmsc05SessionDecoder reassembles 3-chunk 0x25 composition record', () => {
  const session = new Rmsc05SessionDecoder();
  assert.equal(session.feed('2a10', build55aaFrame(CMD.AUTH_RESULT, [0x01]))?.ok, true);

  const frame = makeSynthetic0x25(68.5);
  assert.equal(frame.length, 46);
  const parts = [
    new Uint8Array([0xad, 2, 2, ...frame.slice(0, 17)]),
    new Uint8Array([0xae, 2, 1, ...frame.slice(17, 34)]),
    new Uint8Array([0xaf, 2, 0, ...frame.slice(34)]),
  ];

  assert.equal(session.feed('2a12', parts[0]), null);
  assert.equal(session.feed('2a12', parts[1]), null);
  const ev = session.feed('2a12', parts[2]);
  assert.equal(ev?.type, 'composition');

  const rec = decodeCompositionRecord(frame);
  assert.deepEqual(session.liveComposition, rec);
  assert.equal(rec?.weightKg, 68.5);
  assert.equal(rec?.bmi, 23.7);
  assert.equal(rec?.bodyWaterPercent, 57.5);
  assert.equal(rec?.impedance20kHz.leftArm, 310);
  assert.equal(rec?.impedance100kHz.leftArm, 270);
});
