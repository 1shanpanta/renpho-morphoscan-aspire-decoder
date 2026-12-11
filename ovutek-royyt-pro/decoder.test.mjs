import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildClockFrame,
  decodeEncodedImpedanceFrame,
  decodeRawImpedanceFrame,
  decodeTorreImpedanceWord,
  decodeWeightStateFrame,
  estimateBodyComposition,
  isOvutekDeviceName,
  OvutekSessionDecoder,
} from './index.mjs';

const u16le = (n) => [n & 0xff, (n >>> 8) & 0xff];
const u32le = (n) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];

function encodeTorreImpedanceWord(ohms, a = 0x25, b = 3) {
  const zTenths = Math.round(ohms * 10) & 0xffff;
  const c = ((zTenths ^ a) + a * b) & 0xffff;
  const n0 = c & 0xf;
  const n1 = a & 0xf;
  const n2 = (c >>> 4) & 0xf;
  const n3 = (a >>> 4) & 0xf;
  const n4 = (c >>> 8) & 0xf;
  const n5 = b & 0xf;
  const n6 = (c >>> 12) & 0xf;
  const n7 = 0x5;
  return (n0 | (n1 << 4) | (n2 << 8) | (n3 << 12) | (n4 << 16) | (n5 << 20) | (n6 << 24) | (n7 << 28)) >>> 0;
}

function makeWeightFrame({ stateA, stateB = 0, weightKg, heartRateBpm = 0 }) {
  return new Uint8Array([
    0x01,
    0x0d,
    stateA,
    stateB,
    ...u16le(Math.round(weightKg * 100)),
    0x00,
    heartRateBpm,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  ]);
}

function makeRawImpedanceFrame(freq, v) {
  return new Uint8Array([
    0x03,
    0x0c,
    0x1f,
    freq === '20kHz' ? 0x01 : 0x03,
    ...u16le(Math.round(v.rightArm * 10)),
    ...u16le(Math.round(v.leftArm * 10)),
    ...u16le(Math.round(v.trunk * 10)),
    ...u16le(Math.round(v.rightLeg * 10)),
    ...u16le(Math.round(v.leftLeg * 10)),
  ]);
}

test('matches Royyt+ Pro advertised names and builds clock frames', () => {
  assert.equal(isOvutekDeviceName('Royyt+ Pro Body Fat Scale'), true);
  assert.equal(isOvutekDeviceName('R-MSC05'), false);

  const frame = buildClockFrame(new Date('2026-12-11T14:45:17Z'));
  assert.deepEqual(Array.from(frame), [0x04, 0x06, 0x7d, 0x0c, 0x1c, 0x6b, 0x05, 0x01]);
});

test('round-trips Torre nibble-encoded impedance words', () => {
  for (const ohms of [285.4, 291.0, 31.2, 262.8, 248.5]) {
    assert.equal(decodeTorreImpedanceWord(encodeTorreImpedanceWord(ohms, 0x3b, 4)), ohms);
  }
});

test('decodes both plaintext 0x03 and nibble-encoded 0x02 impedance frames', () => {
  const seg20 = { rightArm: 301.2, leftArm: 304.8, trunk: 28.5, rightLeg: 260.0, leftLeg: 263.7 };
  const seg100 = { rightArm: 265.4, leftArm: 269.1, trunk: 25.9, rightLeg: 232.3, leftLeg: 235.1 };

  assert.deepEqual(decodeRawImpedanceFrame(makeRawImpedanceFrame('20kHz', seg20)), {
    freq: '20kHz',
    segments: seg20,
  });

  const f1 = new Uint8Array([
    0x02, 0x12, 0x03, 0x00,
    ...u32le(encodeTorreImpedanceWord(seg20.rightArm)),
    ...u32le(encodeTorreImpedanceWord(seg100.rightArm)),
    ...u32le(encodeTorreImpedanceWord(seg20.leftArm)),
    ...u32le(encodeTorreImpedanceWord(seg100.leftArm)),
  ]);
  const f2 = new Uint8Array([
    0x02, 0x12, 0x0c, 0x00,
    ...u32le(encodeTorreImpedanceWord(seg20.trunk)),
    ...u32le(encodeTorreImpedanceWord(seg100.trunk)),
    ...u32le(encodeTorreImpedanceWord(seg20.rightLeg)),
    ...u32le(encodeTorreImpedanceWord(seg100.rightLeg)),
  ]);
  const f3 = new Uint8Array([
    0x02, 0x0a, 0x10, 0x00,
    ...u32le(encodeTorreImpedanceWord(seg20.leftLeg)),
    ...u32le(encodeTorreImpedanceWord(seg100.leftLeg)),
  ]);

  assert.deepEqual(decodeEncodedImpedanceFrame(f1), {
    at20kHz: { rightArm: seg20.rightArm, leftArm: seg20.leftArm },
    at100kHz: { rightArm: seg100.rightArm, leftArm: seg100.leftArm },
  });

  const session = new OvutekSessionDecoder();
  assert.equal(session.feed(f1, 1000), null);
  assert.equal(session.feed(f2, 1010), null);
  assert.deepEqual(session.feed(f3, 1020), { type: 'impedances', at20kHz: seg20, at100kHz: seg100 });
});

test('OvutekSessionDecoder tracks full weigh-in lifecycle and estimates body composition', () => {
  const wf = decodeWeightStateFrame(makeWeightFrame({ stateA: 0xa5, stateB: 0x80, weightKg: 68.45, heartRateBpm: 74 }));
  assert.equal(wf?.complete, true);
  assert.equal(wf?.heartRateBpm, 74);

  const session = new OvutekSessionDecoder();
  assert.equal(session.feed(makeWeightFrame({ stateA: 0x01, weightKg: 68.1 }), 1000)?.type, 'live_weight');
  assert.equal(session.feed(makeWeightFrame({ stateA: 0x05, weightKg: 68.45 }), 1200)?.type, 'weight_locked');
  assert.equal(session.feed(makeWeightFrame({ stateA: 0x15, weightKg: 68.45 }), 1400)?.type, 'measuring_impedance');

  const imp20 = { rightArm: 310.0, leftArm: 312.0, trunk: 28.0, rightLeg: 262.0, leftLeg: 265.0 };
  const imp100 = { rightArm: 274.0, leftArm: 276.0, trunk: 25.0, rightLeg: 232.0, leftLeg: 235.0 };
  session.feed(makeRawImpedanceFrame('20kHz', imp20), 1600);
  session.feed(makeRawImpedanceFrame('100kHz', imp100), 1610);

  assert.equal(session.feed(makeWeightFrame({ stateA: 0x65, weightKg: 68.45 }), 1800)?.type, 'measuring_heart_rate');
  assert.equal(session.feed(makeWeightFrame({ stateA: 0xa5, weightKg: 68.45, heartRateBpm: 74 }), 2000)?.type, 'heart_rate');

  const done = session.feed(makeWeightFrame({ stateA: 0xa5, stateB: 0x80, weightKg: 68.45, heartRateBpm: 74 }), 2100);
  assert.equal(done?.type, 'complete');
  assert.equal(done?.record.weightKg, 68.45);
  assert.equal(done?.record.heartRateBpm, 74);

  // Duplicate complete frame within 2 seconds is suppressed.
  assert.equal(
    session.feed(makeWeightFrame({ stateA: 0xa5, stateB: 0x80, weightKg: 68.45, heartRateBpm: 74 }), 2500),
    null,
  );

  const est = estimateBodyComposition(done.record, { heightCm: 168, age: 62, sex: 'female' });
  assert.equal(est.bmi, 24.3);
  assert.ok(est.bodyFatPercent > 15 && est.bodyFatPercent < 55);
  assert.ok(est.bodyWaterPercent > 30 && est.bodyWaterPercent < 70);
  assert.ok(est.skeletalMusclePercent > 15 && est.skeletalMusclePercent < 60);
});
