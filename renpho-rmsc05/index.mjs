/**
 * Clean-room Bluetooth Low Energy (BLE) protocol decoder and frame builder
 * for the RENPHO R-MSC05 (MorphoScan Aspire) 8-electrode body-composition scale.
 *
 * Uses Uint8Array only so it runs in Node.js, browsers (Web Bluetooth),
 * and React Native (Hermes) with zero dependencies.
 */

export const RMSC05_NAME = 'R-MSC05';

export const RMSC05_SERVICE_UUID = '00001a10-0000-1000-8000-00805f9b34fb';
export const RMSC05_CHAR_NOTIFY_UUID = '00002a10-0000-1000-8000-00805f9b34fb';
export const RMSC05_CHAR_WRITE_UUID = '00002a11-0000-1000-8000-00805f9b34fb';
export const RMSC05_CHAR_INDICATE_UUID = '00002a12-0000-1000-8000-00805f9b34fb';

export const CMD = {
  STATUS: 0x20,
  LIVE_WEIGHT: 0x21,
  PROFILE_REPLY: 0x22,
  CLOCK_REPLY: 0x23,
  FINAL_WEIGHT: 0x24,
  COMPOSITION: 0x25,
  STORED_RECORD: 0x26,
  PROFILE_WRITE: 0xb2,
  CLOCK_WRITE: 0xb3,
  STORED_ACK: 0xb6,
  AUTH_CHALLENGE: 0xf0,
  AUTH_INIT: 0xf1,
  AUTH_RESULT: 0xf2,
  AUTH_RESPONSE: 0xf3,
};

export const STATUS_LABELS = {
  0x01: 'measuring',
  0x04: 'ending_session',
  0x05: 'not_measuring',
  0x09: 'weight_locked',
  0x11: 'measurement_complete',
  0x14: 'idle',
};

export const AUTH_INIT_FRAME = new Uint8Array([
  0x55, 0xaa, 0xf1, 0x00, 0x06, 0x6a, 0xc8, 0xbf, 0xfb, 0x76, 0xfd, 0x55,
]);

export const AUTH_RESPONSE_FRAME = new Uint8Array([
  0x55, 0xaa, 0xf3, 0x00, 0x06, 0xa0, 0xcc, 0xa4, 0x60, 0x80, 0xc7, 0xaf,
]);

const GUEST_SLOT = 0x09;
const DEFAULT_PROFILE_BYTE = 0xa9;
const MAX_REASSEMBLED_BYTES = 128;

const readU16BE = (buf, off) => ((buf[off] << 8) | buf[off + 1]) >>> 0;
const readU32BE = (buf, off) =>
  ((buf[off] << 24) | (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3]) >>> 0;

export function sum8(buf, end = buf.length) {
  let s = 0;
  for (let i = 0; i < end; i++) s = (s + buf[i]) & 0xff;
  return s;
}

export function build55aaFrame(cmd, payload) {
  const out = new Uint8Array(6 + payload.length);
  out[0] = 0x55;
  out[1] = 0xaa;
  out[2] = cmd & 0xff;
  out[3] = (payload.length >> 8) & 0xff;
  out[4] = payload.length & 0xff;
  out.set(payload, 5);
  out[out.length - 1] = sum8(out, out.length - 1);
  return out;
}

export function validate55aaFrame(buf) {
  if (!(buf instanceof Uint8Array) || buf.length < 6) return null;
  if (buf[0] !== 0x55 || buf[1] !== 0xaa) return null;
  const len = readU16BE(buf, 3);
  const frameLen = len + 6;
  if (buf.length < frameLen) return null;
  if (sum8(buf, frameLen - 1) !== buf[frameLen - 1]) return null;
  return {
    cmd: buf[2],
    len,
    frameLen,
    payload: buf.subarray(5, 5 + len),
    raw: buf.subarray(0, frameLen),
  };
}

/**
 * Encodes sex and age into b2[11] (payload[6]):
 *   bit 7 (0x80) = 1 for male, 0 for female
 *   bits 0..6    = age in years
 */
export function encodeProfileByte(sex, age) {
  const clamped = Math.max(6, Math.min(99, Math.round(age)));
  return (sex === 'male' ? 0x80 : 0x00) | (clamped & 0x7f);
}

export function buildGuestProfileFrame(seq, opts = {}) {
  const hCm =
    typeof opts.heightCm === 'number' && Number.isFinite(opts.heightCm) && opts.heightCm >= 50 && opts.heightCm <= 250
      ? opts.heightCm
      : 170;
  const wKg =
    typeof opts.lastWeightKg === 'number' &&
    Number.isFinite(opts.lastWeightKg) &&
    opts.lastWeightKg >= 1 &&
    opts.lastWeightKg <= 300
      ? opts.lastWeightKg
      : 70;
  const heightTenths = Math.round(hCm * 10);
  const weightCg = Math.round(wKg * 100);
  const profileByte =
    opts.profileByte !== undefined
      ? opts.profileByte & 0xff
      : opts.sex && typeof opts.age === 'number' && Number.isFinite(opts.age)
        ? encodeProfileByte(opts.sex, opts.age)
        : DEFAULT_PROFILE_BYTE;

  return build55aaFrame(CMD.PROFILE_WRITE, [
    seq & 0xff,
    GUEST_SLOT,
    (heightTenths >> 8) & 0xff,
    heightTenths & 0xff,
    (weightCg >> 8) & 0xff,
    weightCg & 0xff,
    profileByte,
    0xff,
    0x02,
  ]);
}

export function buildClockFrame(seq, now = new Date()) {
  const seconds = Math.floor(now.getTime() / 1000) >>> 0;
  const offsetMin = now.getTimezoneOffset();
  const zone = offsetMin <= 0 ? Math.min(840, -offsetMin) : 0x8000 | Math.min(720, offsetMin);

  return build55aaFrame(CMD.CLOCK_WRITE, [
    seq & 0xff,
    0x07,
    0x01,
    0x01,
    (seconds >>> 24) & 0xff,
    (seconds >>> 16) & 0xff,
    (seconds >>> 8) & 0xff,
    seconds & 0xff,
    (zone >> 8) & 0xff,
    zone & 0xff,
    0x00,
  ]);
}

export class FragmentReassembler {
  constructor() {
    this.reset();
  }

  reset() {
    this.chunks = [];
    this.size = 0;
    this.seq = -1;
    this.marker = -1;
    this.remaining = -1;
  }

  push(data) {
    if (data.length <= 3) return null;
    const marker = data[0];
    const seq = data[1];
    const remaining = data[2];
    const chunk = data.slice(3);

    const continues =
      this.remaining > 0 &&
      seq === this.seq &&
      remaining === this.remaining - 1 &&
      marker === ((this.marker + 1) & 0xff);

    if (!continues) {
      this.reset();
      if (chunk.length < 2 || chunk[0] !== 0x55 || chunk[1] !== 0xaa) return null;
      this.seq = seq;
    }

    this.marker = marker;
    this.remaining = remaining;
    this.chunks.push(chunk);
    this.size += chunk.length;
    if (this.size > MAX_REASSEMBLED_BYTES) {
      this.reset();
      return null;
    }
    if (remaining !== 0) return null;

    const joined = new Uint8Array(this.size);
    let off = 0;
    for (const part of this.chunks) {
      joined.set(part, off);
      off += part.length;
    }
    this.reset();
    return joined;
  }
}

export function decodeCompositionRecord(raw) {
  const frame = validate55aaFrame(raw);
  if (!frame) return null;
  if (frame.cmd !== CMD.COMPOSITION && frame.cmd !== CMD.STORED_RECORD) return null;

  const isStored = frame.cmd === CMD.STORED_RECORD;
  if (frame.frameLen !== (isStored ? 50 : 46)) return null;

  const f = frame.raw;
  const shift = isStored ? 4 : 0;
  const tenths = (start) => ({
    trunk: readU16BE(f, start) / 10,
    leftArm: readU16BE(f, start + 2) / 10,
    rightArm: readU16BE(f, start + 4) / 10,
    leftLeg: readU16BE(f, start + 6) / 10,
    rightLeg: readU16BE(f, start + 8) / 10,
  });

  return {
    kind: isStored ? 'stored' : 'live',
    seq: f[5],
    flags: f[6],
    ageSeconds: isStored ? readU32BE(f, 7) : null,
    weightKg: readU32BE(f, 7 + shift) / 100,
    impedanceCount: f[11 + shift],
    impedance20kHz: tenths(12 + shift),
    impedance100kHz: tenths(22 + shift),
    slot: f[32 + shift],
    fatPercent: readU16BE(f, 33 + shift) / 10,
    bmi: readU16BE(f, 35 + shift) / 10,
    skeletalMusclePercent: readU16BE(f, 37 + shift) / 10,
    visceralFat: readU16BE(f, 39 + shift),
    bodyWaterPercent: readU16BE(f, 41 + shift) / 10,
    extraField: readU16BE(f, 43 + shift),
  };
}

export class Rmsc05SessionDecoder {
  constructor() {
    this.reassembler = new FragmentReassembler();
    this.authChallenge = null;
    this.authenticated = false;
    this.statuses = [];
    this.liveWeights = [];
    this.finalWeightKg = null;
    this.liveComposition = null;
    this.storedRecords = [];
  }

  feed(channel, data) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    let frameBuf = bytes;

    if (channel === '2a12' && !(bytes.length >= 2 && bytes[0] === 0x55 && bytes[1] === 0xaa)) {
      const joined = this.reassembler.push(bytes);
      if (!joined) return null;
      frameBuf = joined;
    }

    const frame = validate55aaFrame(frameBuf);
    if (!frame) return null;

    switch (frame.cmd) {
      case CMD.AUTH_CHALLENGE:
        this.authChallenge = frame.payload.slice();
        return { type: 'auth_challenge', challenge: this.authChallenge };
      case CMD.AUTH_RESULT:
        this.authenticated = frame.payload.length >= 1 && frame.payload[0] === 0x01;
        return { type: 'auth_result', ok: this.authenticated };
      case CMD.STATUS: {
        const state = frame.payload[1];
        const status = {
          seq: frame.payload[0],
          state,
          label: STATUS_LABELS[state] ?? `unknown_0x${state.toString(16)}`,
          storedCount: frame.payload[3] ?? 0,
          batteryPercent: frame.payload[4] ?? 0,
        };
        this.statuses.push(status);
        return { type: 'status', status };
      }
      case CMD.LIVE_WEIGHT: {
        const weightKg = readU16BE(frame.raw, frame.frameLen - 3) / 100;
        this.liveWeights.push(weightKg);
        return { type: 'live_weight', weightKg };
      }
      case CMD.FINAL_WEIGHT: {
        const weightKg = readU32BE(frame.raw, 7) / 100;
        this.finalWeightKg = weightKg;
        return { type: 'final_weight', weightKg };
      }
      case CMD.PROFILE_REPLY:
        return { type: 'profile_reply', seq: frame.payload[0], slot: frame.payload[1] };
      case CMD.CLOCK_REPLY:
        return { type: 'clock_reply', seq: frame.payload[0], ok: frame.payload[2] === 0x01 };
      case CMD.COMPOSITION: {
        const record = decodeCompositionRecord(frame.raw);
        if (!record) return null;
        this.liveComposition = record;
        return { type: 'composition', record };
      }
      case CMD.STORED_RECORD: {
        const record = decodeCompositionRecord(frame.raw);
        if (!record) return null;
        this.storedRecords.push(record);
        return { type: 'stored_record', record };
      }
      default:
        return { type: 'unknown', cmd: frame.cmd, len: frame.len };
    }
  }
}
