export declare const RMSC05_NAME: 'R-MSC05';
export declare const RMSC05_SERVICE_UUID: string;
export declare const RMSC05_CHAR_NOTIFY_UUID: string;
export declare const RMSC05_CHAR_WRITE_UUID: string;
export declare const RMSC05_CHAR_INDICATE_UUID: string;

export declare const CMD: {
  readonly STATUS: 0x20;
  readonly LIVE_WEIGHT: 0x21;
  readonly PROFILE_REPLY: 0x22;
  readonly CLOCK_REPLY: 0x23;
  readonly FINAL_WEIGHT: 0x24;
  readonly COMPOSITION: 0x25;
  readonly STORED_RECORD: 0x26;
  readonly PROFILE_WRITE: 0xb2;
  readonly CLOCK_WRITE: 0xb3;
  readonly STORED_ACK: 0xb6;
  readonly AUTH_CHALLENGE: 0xf0;
  readonly AUTH_INIT: 0xf1;
  readonly AUTH_RESULT: 0xf2;
  readonly AUTH_RESPONSE: 0xf3;
};

export declare const AUTH_INIT_FRAME: Uint8Array;
export declare const AUTH_RESPONSE_FRAME: Uint8Array;

export type Sex = 'male' | 'female';
export type Channel = '2a10' | '2a12';

export interface SegmentImpedances {
  trunk: number;
  leftArm: number;
  rightArm: number;
  leftLeg: number;
  rightLeg: number;
}

export interface CompositionRecord {
  kind: 'live' | 'stored';
  seq: number;
  flags: number;
  ageSeconds: number | null;
  weightKg: number;
  impedanceCount: number;
  impedance20kHz: SegmentImpedances;
  impedance100kHz: SegmentImpedances;
  slot: number;
  fatPercent: number;
  bmi: number;
  skeletalMusclePercent: number;
  visceralFat: number;
  bodyWaterPercent: number;
  extraField: number;
}

export interface ValidatedFrame {
  cmd: number;
  len: number;
  frameLen: number;
  payload: Uint8Array;
  raw: Uint8Array;
}

export declare function sum8(buf: Uint8Array, end?: number): number;
export declare function build55aaFrame(cmd: number, payload: readonly number[] | Uint8Array): Uint8Array;
export declare function validate55aaFrame(buf: Uint8Array): ValidatedFrame | null;
export declare function encodeProfileByte(sex: Sex, age: number): number;
export declare function buildGuestProfileFrame(
  seq: number,
  opts?: { heightCm?: number; lastWeightKg?: number; sex?: Sex; age?: number; profileByte?: number },
): Uint8Array;
export declare function buildClockFrame(seq: number, now?: Date): Uint8Array;
export declare function decodeCompositionRecord(raw: Uint8Array): CompositionRecord | null;

export declare class FragmentReassembler {
  reset(): void;
  push(data: Uint8Array): Uint8Array | null;
}

export declare class Rmsc05SessionDecoder {
  authChallenge: Uint8Array | null;
  authenticated: boolean;
  statuses: Array<{ seq: number; state: number; label: string; storedCount: number; batteryPercent: number }>;
  liveWeights: number[];
  finalWeightKg: number | null;
  liveComposition: CompositionRecord | null;
  storedRecords: CompositionRecord[];
  feed(channel: Channel, data: Uint8Array | ArrayLike<number>): Record<string, unknown> | null;
}
