/**
 * Clean-room Bluetooth Low Energy (BLE) protocol decoder, frame builder, and
 * published BIA estimator for the Ovutek Royyt+ Pro (VFS755 / Lefu CF625_BG)
 * 8-electrode dual-frequency body-composition scale (Lefu Torre protocol).
 *
 * Uses Uint8Array only so it runs in Node.js, browsers (Web Bluetooth),
 * and React Native (Hermes) with zero dependencies.
 */

export const OVUTEK_NAME_PREFIX = 'Royyt+ Pro';

export const OVUTEK_SERVICE_UUID = '0000fff0-0000-1000-8000-00805f9b34fb';
export const OVUTEK_CHAR_CONTROL_UUID = '0000fff1-0000-1000-8000-00805f9b34fb';
export const OVUTEK_CHAR_SYNC_UUID = '0000fff2-0000-1000-8000-00805f9b34fb';
export const OVUTEK_CHAR_STREAM_UUID = '0000fff3-0000-1000-8000-00805f9b34fb';

export const BATTERY_SERVICE_UUID = '0000180f-0000-1000-8000-00805f9b34fb';
export const BATTERY_LEVEL_UUID = '00002a19-0000-1000-8000-00805f9b34fb';

export const STREAM_TYPE = {
  WEIGHT_STATE: 0x01,
  WEIGHT_STATE_ALT: 0x11,
  WEIGHT_STATE_SPO2: 0x19,
  WEIGHT_STATE_LIGHT: 0x0d,
  IMPEDANCE_ENCODED: 0x02,
  IMPEDANCE_RAW: 0x03,
  IMPEDANCE_ERROR: 0x16,
};

/** FFF1 control frames confirmed against Royyt+ Pro firmware 012.017. */
export const CMD_MTU = new Uint8Array([0x02, 0x00]);
export const CMD_UNIT_KG = new Uint8Array([0x05, 0x02, 0x01, 0x00]);
export const CMD_IMPEDANCE_ENABLE = new Uint8Array([0x07, 0x02, 0x01, 0x00]);
export const CMD_IMPEDANCE_READ = new Uint8Array([0x07, 0x02, 0x02, 0x00]);
export const CMD_KEEPALIVE = new Uint8Array([0x10, 0x00]);
export const CMD_START_MEASURE = new Uint8Array([0x24, 0x00]);

const WEIGHT_STATES = ['live', 'stable', 'overweight', 'stepped_off'];
const SUB_STATES = ['idle', 'measuring', 'success', 'failed'];

const DUPLICATE_COMPLETE_MS = 2000;
const MIN_IMPEDANCE_OHM = 5;
const MAX_IMPEDANCE_OHM = 1500;

const readU16LE = (buf, off) => (buf[off] | (buf[off + 1] << 8)) >>> 0;
const readU32LE = (buf, off) =>
  (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0;
const round1 = (n) => Math.round(n * 10) / 10;

export function isOvutekDeviceName(name) {
  if (typeof name !== 'string') return false;
  return name.trim().toLowerCase().startsWith(OVUTEK_NAME_PREFIX.toLowerCase());
}

/** Builds the Torre clock sync command (`04 06 <unix_ts u32 LE> 05 01`) for FFF1. */
export function buildClockFrame(now = new Date()) {
  const seconds = Math.floor(now.getTime() / 1000) >>> 0;
  return new Uint8Array([
    0x04,
    0x06,
    seconds & 0xff,
    (seconds >>> 8) & 0xff,
    (seconds >>> 16) & 0xff,
    (seconds >>> 24) & 0xff,
    0x05,
    0x01,
  ]);
}

/** Decodes a 32-bit little-endian Lefu Torre nibble-encoded impedance word into ohms. */
export function decodeTorreImpedanceWord(rawU32LE) {
  const n0 = rawU32LE & 0xf;
  const n1 = (rawU32LE >>> 4) & 0xf;
  const n2 = (rawU32LE >>> 8) & 0xf;
  const n3 = (rawU32LE >>> 12) & 0xf;
  const n4 = (rawU32LE >>> 16) & 0xf;
  const n5 = (rawU32LE >>> 20) & 0xf;
  const n6 = (rawU32LE >>> 24) & 0xf;

  const a = (n3 << 4) | n1;
  const b = n5;
  const c = (n6 << 12) | (n4 << 8) | (n2 << 4) | n0;
  const zTenths = ((c - a * b) ^ a) & 0xffff;
  return zTenths / 10;
}

/** Parses a Torre FFF3 weight and state notification (`0x01`, `0x11`, `0x19`, or `0x0d`). */
export function decodeWeightStateFrame(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (b.length < 8) return null;
  const type = b[0];
  if (
    type !== STREAM_TYPE.WEIGHT_STATE &&
    type !== STREAM_TYPE.WEIGHT_STATE_ALT &&
    type !== STREAM_TYPE.WEIGHT_STATE_SPO2 &&
    type !== STREAM_TYPE.WEIGHT_STATE_LIGHT
  ) {
    return null;
  }

  const stateA = b[2];
  const stateB = b[3];
  const weightState = WEIGHT_STATES[(stateA >>> 2) & 0x03];
  const impedanceState = SUB_STATES[(stateA >>> 4) & 0x03];
  const heartRateState = SUB_STATES[(stateA >>> 6) & 0x03];

  const weightKg = weightState === 'overweight' ? 0 : readU16LE(b, 4) / 100;
  const unitCode = b[6];
  const heartRateBpm = heartRateState === 'success' ? b[7] : 0;

  return {
    weightKg,
    unitCode,
    heartRateBpm,
    weightState,
    impedanceState,
    heartRateState,
    poweringOff: (stateB & 0x40) !== 0,
    complete: (stateB & 0x80) !== 0,
  };
}

/**
 * Parses a Torre FFF3 plaintext raw impedance frame (`0x03`):
 *   byte 2: segment bitmask (`0x1f` = all 5 segments)
 *   byte 3: frequency tag (`0x01` = 20 kHz, `0x03` = 100 kHz)
 *   bytes 4..13: 5 x u16 LE in 0.1 ohm (rightArm, leftArm, trunk, rightLeg, leftLeg)
 */
export function decodeRawImpedanceFrame(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (b.length < 14 || b[0] !== STREAM_TYPE.IMPEDANCE_RAW) return null;
  const freq = b[3] === 0x01 ? '20kHz' : b[3] === 0x03 ? '100kHz' : null;
  if (!freq) return null;

  return {
    freq,
    segments: {
      rightArm: readU16LE(b, 4) / 10,
      leftArm: readU16LE(b, 6) / 10,
      trunk: readU16LE(b, 8) / 10,
      rightLeg: readU16LE(b, 10) / 10,
      leftLeg: readU16LE(b, 12) / 10,
    },
  };
}

/** Parses a Torre FFF3 nibble-encoded 8-electrode impedance frame (`0x02`). */
export function decodeEncodedImpedanceFrame(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (b.length < 12 || b[0] !== STREAM_TYPE.IMPEDANCE_ENCODED) return null;
  if (b[3] === 0x01 || b[3] === 0x02) return null;

  const mask = b[2];
  const at20kHz = {};
  const at100kHz = {};

  if ((mask & 0x01) !== 0 && b.length >= 12) {
    at20kHz.rightArm = decodeTorreImpedanceWord(readU32LE(b, 4));
    at100kHz.rightArm = decodeTorreImpedanceWord(readU32LE(b, 8));
  }
  if ((mask & 0x02) !== 0 && b.length >= 20) {
    at20kHz.leftArm = decodeTorreImpedanceWord(readU32LE(b, 12));
    at100kHz.leftArm = decodeTorreImpedanceWord(readU32LE(b, 16));
  }
  if ((mask & 0x04) !== 0 && b.length >= 12) {
    at20kHz.trunk = decodeTorreImpedanceWord(readU32LE(b, 4));
    at100kHz.trunk = decodeTorreImpedanceWord(readU32LE(b, 8));
  }
  if ((mask & 0x08) !== 0 && b.length >= 20) {
    at20kHz.rightLeg = decodeTorreImpedanceWord(readU32LE(b, 12));
    at100kHz.rightLeg = decodeTorreImpedanceWord(readU32LE(b, 16));
  }
  if ((mask & 0x10) !== 0 && b.length >= 12) {
    at20kHz.leftLeg = decodeTorreImpedanceWord(readU32LE(b, 4));
    at100kHz.leftLeg = decodeTorreImpedanceWord(readU32LE(b, 8));
  }

  return Object.keys(at20kHz).length > 0 ? { at20kHz, at100kHz } : null;
}

function isCompleteMap(m) {
  return (
    typeof m.rightArm === 'number' &&
    typeof m.leftArm === 'number' &&
    typeof m.trunk === 'number' &&
    typeof m.rightLeg === 'number' &&
    typeof m.leftLeg === 'number'
  );
}

function isValidImpedanceMap(m) {
  if (!m) return false;
  return [m.rightArm, m.leftArm, m.trunk, m.rightLeg, m.leftLeg].every(
    (v) => Number.isFinite(v) && v >= MIN_IMPEDANCE_OHM && v <= MAX_IMPEDANCE_OHM,
  );
}

export class OvutekSessionDecoder {
  constructor() {
    this.liveWeightKg = null;
    this.lockedWeightKg = null;
    this.heartRateBpm = null;
    this.partial20 = {};
    this.partial100 = {};
    this.impedance20kHz = null;
    this.impedance100kHz = null;
    this.emittedImpedances = false;
    this.lastCompleteMs = -Infinity;
  }

  resetMeasurement() {
    this.lockedWeightKg = null;
    this.heartRateBpm = null;
    this.partial20 = {};
    this.partial100 = {};
    this.impedance20kHz = null;
    this.impedance100kHz = null;
    this.emittedImpedances = false;
  }

  feed(data, nowMs = Date.now()) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (bytes.length < 2) return null;
    const type = bytes[0];

    if (type === STREAM_TYPE.IMPEDANCE_ERROR && bytes.length >= 5) {
      return { type: 'impedance_error', code: bytes[4] };
    }

    if (type === STREAM_TYPE.IMPEDANCE_RAW) {
      const raw = decodeRawImpedanceFrame(bytes);
      if (!raw) return null;
      if (raw.freq === '20kHz') {
        this.impedance20kHz = raw.segments;
        this.partial20 = { ...raw.segments };
      } else {
        this.impedance100kHz = raw.segments;
        this.partial100 = { ...raw.segments };
      }
      if (!this.emittedImpedances && this.impedance20kHz && this.impedance100kHz) {
        this.emittedImpedances = true;
        return { type: 'impedances', at20kHz: this.impedance20kHz, at100kHz: this.impedance100kHz };
      }
      return null;
    }

    if (type === STREAM_TYPE.IMPEDANCE_ENCODED) {
      const enc = decodeEncodedImpedanceFrame(bytes);
      if (!enc) return null;
      Object.assign(this.partial20, enc.at20kHz);
      Object.assign(this.partial100, enc.at100kHz);
      if (isCompleteMap(this.partial20)) this.impedance20kHz = { ...this.partial20 };
      if (isCompleteMap(this.partial100)) this.impedance100kHz = { ...this.partial100 };
      if (!this.emittedImpedances && this.impedance20kHz && this.impedance100kHz) {
        this.emittedImpedances = true;
        return { type: 'impedances', at20kHz: this.impedance20kHz, at100kHz: this.impedance100kHz };
      }
      return null;
    }

    const frame = decodeWeightStateFrame(bytes);
    if (!frame) return null;

    if (frame.weightState === 'stepped_off') {
      this.liveWeightKg = null;
      return { type: 'step_off' };
    }

    if (frame.weightKg > 0) this.liveWeightKg = frame.weightKg;
    if (frame.weightState === 'stable' && frame.weightKg > 0) this.lockedWeightKg = frame.weightKg;
    if (frame.heartRateState === 'success' && frame.heartRateBpm >= 30 && frame.heartRateBpm <= 220) {
      this.heartRateBpm = frame.heartRateBpm;
    }

    if (frame.complete && frame.weightKg > 0) {
      if (nowMs - this.lastCompleteMs <= DUPLICATE_COMPLETE_MS) return null;
      this.lastCompleteMs = nowMs;
      return {
        type: 'complete',
        record: {
          weightKg: frame.weightKg,
          heartRateBpm: this.heartRateBpm,
          impedance20kHz: isValidImpedanceMap(this.impedance20kHz) ? { ...this.impedance20kHz } : null,
          impedance100kHz: isValidImpedanceMap(this.impedance100kHz) ? { ...this.impedance100kHz } : null,
        },
      };
    }

    if (frame.heartRateState === 'success' && this.heartRateBpm !== null) {
      return { type: 'heart_rate', heartRateBpm: this.heartRateBpm, weightKg: frame.weightKg };
    }
    if (frame.heartRateState === 'measuring') {
      return { type: 'measuring_heart_rate', weightKg: frame.weightKg };
    }
    if (frame.impedanceState === 'measuring') {
      return { type: 'measuring_impedance', weightKg: frame.weightKg };
    }
    if (frame.weightState === 'stable' && frame.weightKg > 0) {
      return { type: 'weight_locked', weightKg: frame.weightKg };
    }
    if (frame.weightKg > 0) {
      return { type: 'live_weight', weightKg: frame.weightKg };
    }

    return null;
  }
}

/**
 * Estimates whole-body 50 kHz equivalent resistance via log-frequency interpolation
 * between 20 kHz and 100 kHz segmental paths.
 */
export function estimateWholeBodyResistance50kHz(at20kHz, at100kHz) {
  const wholePath = (m) => (m.rightArm + m.leftArm) / 2 + m.trunk + (m.rightLeg + m.leftLeg) / 2;
  if (isValidImpedanceMap(at20kHz) && isValidImpedanceMap(at100kHz)) {
    const r20 = wholePath(at20kHz);
    const r100 = wholePath(at100kHz);
    const alpha = Math.log(50 / 20) / Math.log(100 / 20);
    return r20 * (1 - alpha) + r100 * alpha;
  }
  if (isValidImpedanceMap(at20kHz)) return wholePath(at20kHz) * 0.94;
  if (isValidImpedanceMap(at100kHz)) return wholePath(at100kHz) * 1.05;
  return null;
}

/**
 * Computes transparent body-composition estimates from a decoded Ovutek record
 * using published peer-reviewed BIA equations (Sun 2003 FFM, Wang 1999 TBW,
 * Janssen 2000 skeletal muscle, Katch-McArdle BMR).
 */
export function estimateBodyComposition(record, profile = {}) {
  const out = {
    weightKg: record.weightKg,
    heartRateBpm: record.heartRateBpm,
  };

  const heightCm =
    typeof profile.heightCm === 'number' && Number.isFinite(profile.heightCm) && profile.heightCm >= 90 && profile.heightCm <= 250
      ? profile.heightCm
      : undefined;
  const age =
    typeof profile.age === 'number' && Number.isFinite(profile.age) && profile.age >= 6 && profile.age <= 99
      ? Math.round(profile.age)
      : undefined;

  if (heightCm !== undefined) {
    const hM = heightCm / 100;
    out.bmi = round1(record.weightKg / (hM * hM));
  }

  const r50 = estimateWholeBodyResistance50kHz(record.impedance20kHz, record.impedance100kHz);
  if (r50 !== null && heightCm !== undefined && (profile.sex === 'male' || profile.sex === 'female')) {
    const ri = (heightCm * heightCm) / r50;
    const rawFfm =
      profile.sex === 'male'
        ? -10.678 + 0.262 * record.weightKg + 0.652 * ri + 0.015 * r50
        : -9.529 + 0.168 * record.weightKg + 0.696 * ri + 0.016 * r50;
    const ffm = round1(Math.max(15, Math.min(record.weightKg * 0.95, rawFfm)));
    const fatMassKg = round1(record.weightKg - ffm);
    const tbwKg = round1(ffm * 0.732);

    out.fatFreeMassKg = ffm;
    out.fatMassKg = fatMassKg;
    out.bodyFatPercent = round1((fatMassKg / record.weightKg) * 100);
    out.totalBodyWaterKg = tbwKg;
    out.bodyWaterPercent = round1((tbwKg / record.weightKg) * 100);
    out.bmrKcal = Math.round(370 + 21.6 * ffm);

    if (age !== undefined) {
      const sexNum = profile.sex === 'male' ? 1 : 0;
      const smmKg = round1(0.401 * ri + 3.825 * sexNum - 0.071 * age + 5.102);
      out.skeletalMuscleMassKg = smmKg;
      out.skeletalMusclePercent = round1((smmKg / record.weightKg) * 100);
    }
  }

  return out;
}
