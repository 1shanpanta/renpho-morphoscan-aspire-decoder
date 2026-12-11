export declare const OVUTEK_NAME_PREFIX: 'Royyt+ Pro';
export declare const OVUTEK_SERVICE_UUID: string;
export declare const OVUTEK_CHAR_CONTROL_UUID: string;
export declare const OVUTEK_CHAR_SYNC_UUID: string;
export declare const OVUTEK_CHAR_STREAM_UUID: string;
export declare const BATTERY_SERVICE_UUID: string;
export declare const BATTERY_LEVEL_UUID: string;

export declare const STREAM_TYPE: {
  readonly WEIGHT_STATE: 0x01;
  readonly WEIGHT_STATE_ALT: 0x11;
  readonly WEIGHT_STATE_SPO2: 0x19;
  readonly WEIGHT_STATE_LIGHT: 0x0d;
  readonly IMPEDANCE_ENCODED: 0x02;
  readonly IMPEDANCE_RAW: 0x03;
  readonly IMPEDANCE_ERROR: 0x16;
};

export declare const CMD_MTU: Uint8Array;
export declare const CMD_UNIT_KG: Uint8Array;
export declare const CMD_IMPEDANCE_ENABLE: Uint8Array;
export declare const CMD_IMPEDANCE_READ: Uint8Array;
export declare const CMD_KEEPALIVE: Uint8Array;
export declare const CMD_START_MEASURE: Uint8Array;

export type Sex = 'male' | 'female';
export type WeightState = 'live' | 'stable' | 'overweight' | 'stepped_off';
export type SubState = 'idle' | 'measuring' | 'success' | 'failed';

export interface SegmentImpedances {
  rightArm: number;
  leftArm: number;
  trunk: number;
  rightLeg: number;
  leftLeg: number;
}

export interface WeightStateFrame {
  weightKg: number;
  unitCode: number;
  heartRateBpm: number;
  weightState: WeightState;
  impedanceState: SubState;
  heartRateState: SubState;
  poweringOff: boolean;
  complete: boolean;
}

export interface OvutekRecord {
  weightKg: number;
  heartRateBpm: number | null;
  impedance20kHz: SegmentImpedances | null;
  impedance100kHz: SegmentImpedances | null;
}

export interface BodyCompositionEstimate {
  weightKg: number;
  heartRateBpm: number | null;
  bmi?: number;
  fatFreeMassKg?: number;
  fatMassKg?: number;
  bodyFatPercent?: number;
  totalBodyWaterKg?: number;
  bodyWaterPercent?: number;
  skeletalMuscleMassKg?: number;
  skeletalMusclePercent?: number;
  bmrKcal?: number;
}

export declare function isOvutekDeviceName(name: string | null | undefined): boolean;
export declare function buildClockFrame(now?: Date): Uint8Array;
export declare function decodeTorreImpedanceWord(rawU32LE: number): number;
export declare function decodeWeightStateFrame(buf: Uint8Array | ArrayLike<number>): WeightStateFrame | null;
export declare function decodeRawImpedanceFrame(
  buf: Uint8Array | ArrayLike<number>,
): { freq: '20kHz' | '100kHz'; segments: SegmentImpedances } | null;
export declare function decodeEncodedImpedanceFrame(
  buf: Uint8Array | ArrayLike<number>,
): { at20kHz: Partial<SegmentImpedances>; at100kHz: Partial<SegmentImpedances> } | null;
export declare function estimateWholeBodyResistance50kHz(
  at20kHz: SegmentImpedances | null,
  at100kHz: SegmentImpedances | null,
): number | null;
export declare function estimateBodyComposition(
  record: OvutekRecord,
  profile?: { heightCm?: number; age?: number; sex?: Sex },
): BodyCompositionEstimate;

export declare class OvutekSessionDecoder {
  liveWeightKg: number | null;
  lockedWeightKg: number | null;
  heartRateBpm: number | null;
  impedance20kHz: SegmentImpedances | null;
  impedance100kHz: SegmentImpedances | null;
  resetMeasurement(): void;
  feed(data: Uint8Array | ArrayLike<number>, nowMs?: number): Record<string, unknown> | null;
}
