# renpho-morphoscan-aspire-decoder

Clean-room, zero-dependency JavaScript/TypeScript Bluetooth Low Energy (BLE) protocol decoder and frame builder for the **RENPHO R-MSC05 (MorphoScan Aspire)** 8-electrode dual-frequency body-composition scale.

<p align="center">
  <img src="https://cdn.shopify.com/s/files/1/0083/4630/4597/files/MorphoScan_2.png" alt="RENPHO MorphoScan R-MSC05" width="420" />
</p>

Read live weight, settled final weight, all **10 dual-frequency segment impedances** (trunk, left/right arm, left/right leg at 20 kHz and 100 kHz), and scale-computed **body fat %, BMI, skeletal muscle %, visceral fat, and body water %** directly over local Bluetooth, with no official app, no Wi-Fi, and no cloud.

Works in **Node.js**, **browsers (Web Bluetooth)**, and **React Native (Hermes)** using plain `Uint8Array` (no `Buffer` polyfill required).

---

## Quick Start

```js
import {
  AUTH_INIT_FRAME,
  AUTH_RESPONSE_FRAME,
  buildClockFrame,
  buildGuestProfileFrame,
  Rmsc05SessionDecoder,
} from './src/index.mjs';

const decoder = new Rmsc05SessionDecoder();

// 1. Subscribe to 0x2A12 (indicate) and 0x2A10 (notify) on service 0x1A10
// 2. Write AUTH_INIT_FRAME (0xf1) to 0x2A11

// Inside your BLE notification/indication callback:
// channel is '2a10' or '2a12', data is a Uint8Array / Buffer
const event = decoder.feed(channel, data);

if (event?.type === 'auth_challenge') {
  // Write AUTH_RESPONSE_FRAME (0xf3) to 0x2A11
}

if (event?.type === 'auth_result' && event.ok) {
  // Send guest profile (slot 0x09 leaves saved app profiles untouched) + clock
  const profileFrame = buildGuestProfileFrame(0, { heightCm: 170, sex: 'female', age: 62 });
  const clockFrame = buildClockFrame(1);
  // Write profileFrame and clockFrame to 0x2A11
}

if (event?.type === 'composition') {
  console.log(event.record);
  // {
  //   weightKg,
  //   impedance20kHz: { trunk, leftArm, rightArm, leftLeg, rightLeg },
  //   impedance100kHz: { trunk, leftArm, rightArm, leftLeg, rightLeg },
  //   fatPercent, bmi, skeletalMusclePercent, visceralFat, bodyWaterPercent
  // }
}
```

Run the included unit tests (Node 18+, zero dependencies):

```bash
npm test
```

---

## How the R-MSC05 BLE Protocol Works

```mermaid
sequenceDiagram
    participant App as Your Client
    participant Scale as RENPHO R-MSC05

    Note over App,Scale: 1. Connect to "R-MSC05" (Service 0x1A10)
    App->>Scale: Subscribe 0x2A12 (indicate) & 0x2A10 (notify)

    Note over App,Scale: 2. Unlock Handshake (required on R-MSC05)
    App->>Scale: 0x2A11: 0xf1 (start)
    Scale-->>App: 0x2A10: 0xf0 (challenge)
    App->>Scale: 0x2A11: 0xf3 (reply)
    Scale-->>App: 0x2A10: 0xf2 = 0x01 (unlocked!)

    Note over App,Scale: 3. Guest Setup (slot 0x09 + clock)
    Scale-->>App: 0x2A12: 0x20 status (measuring)
    App->>Scale: 0x2A11: 0xb2 guest profile + 0xb3 clock
    Scale-->>App: 0x2A12: 0x22 (slot 0x09) + 0x23 (ok)

    Note over App,Scale: 4. Weigh-in & Body Composition
    Scale-->>App: 0x2A10: 0x21 live weight stream
    Scale-->>App: 0x2A10: 0x24 final settled weight
    Scale-->>App: 0x2A12: 0x20 status (weight locked -> complete)
    Scale-->>App: 0x2A12: 0xAD + 0xAE + 0xAF -> 0x25 (46B composition)
```

### GATT Layout (Service `0x1A10`)

| Characteristic | Mode | Direction | Carries |
| --- | --- | --- | --- |
| `0x2A11` | Write | Client -> Scale | `0xf1`, `0xf3` (auth), `0xb2` (profile), `0xb3` (clock), `0xb6` (ack stored) |
| `0x2A10` | Notify | Scale -> Client | `0xf0`, `0xf2` (auth), `0x21` (live weight), `0x24` (final weight) |
| `0x2A12` | Indicate | Scale -> Client | `0x20` (status), `0x22`/`0x23` replies, 3-chunk `0x25` / `0x26` records |

### Framing

```
[55 AA] [cmd: 1B] [length: 2B big-endian] [payload: length bytes] [checksum: 1B]
```

`checksum = sum(all preceding bytes) & 0xff`.

### Guest Profile (`0xb2`) Encoding

Payload (9 bytes): `[seq, slot, height_hi, height_lo, weight_hi, weight_lo, age_sex, slot_mask, 0x02]`

- `slot`: `0x09` is the guest slot (leaves saved app user profiles untouched).
- `height`: `0.1 cm` big-endian (`170.0 cm` = `1700`).
- `weight`: `0.01 kg` big-endian (`70.00 kg` = `7000`).
- `age_sex` (`b2[11]`): bit 7 (`0x80`) = `1` for male, `0` for female; bits 0..6 (`0x7f`) = age in years.
- `slot_mask` (`b2[12]`): 8-bit occupied-slot bitmask (`0xff` for guest slot `0x09`).

---

## Reassembling the 46-Byte `0x25` Composition Record

Records on `0x2A12` arrive split into 3 chunks prefixed with `[marker (0xAD/0xAE/0xAF), seq, remaining]`:

```mermaid
flowchart LR
    C1["Chunk 1 (0xAD, left=2)"] --> J["Strip 3B headers & join (46 bytes)"]
    C2["Chunk 2 (0xAE, left=1)"] --> J
    C3["Chunk 3 (0xAF, left=0)"] --> J
    J --> H["Header + Weight (0..11)"]
    H --> I20["5x 20 kHz Impedances (12..21)"]
    I20 --> I100["5x 100 kHz Impedances (22..31)"]
    I100 --> BC["Fat, BMI, Muscle, Visceral, Water (32..44)"]
    BC --> CS["Checksum (45)"]
```

| Offset | Type | Scale | Field |
| --- | --- | --- | --- |
| `0..1` | 2 bytes | - | `55 AA` header |
| `2` | u8 | - | Command `0x25` |
| `3..4` | u16 BE | - | Payload length (`40`) |
| `5` | u8 | - | Sequence |
| `6` | u8 | - | Flags (`0x11`) |
| `7..10` | u32 BE | `/ 100` | **Weight** (kg, matches `0x24`) |
| `11` | u8 | - | Impedance count (`10`) |
| `12..21` | 5 x u16 BE | `/ 10` | **20 kHz impedances** (ohm): trunk, left arm, right arm, left leg, right leg |
| `22..31` | 5 x u16 BE | `/ 10` | **100 kHz impedances** (ohm): trunk, left arm, right arm, left leg, right leg |
| `32` | u8 | - | Profile slot used (`0x09` for guest) |
| `33..34` | u16 BE | `/ 10` | **Body fat** (%) |
| `35..36` | u16 BE | `/ 10` | **BMI** |
| `37..38` | u16 BE | `/ 10` | **Skeletal muscle** (%) |
| `39..40` | u16 BE | `x 1` | **Visceral fat** |
| `41..42` | u16 BE | `/ 10` | **Body water** (%) |
| `43..44` | u16 BE | `x 1` | Extra integer field (unconfirmed) |
| `45` | u8 | - | `sum8` checksum |

Stored `0x26` history records (50 bytes) have the same layout with a 4-byte age/timestamp inserted at `[7..10]`, shifting weight and all subsequent fields by `+4` bytes.

---

## Differences from R-MSC04 (Nova)

| Detail | R-MSC04 (Nova) | R-MSC05 (Aspire) |
| --- | --- | --- |
| Unlock handshake | None | Required (`0xf1` -> `0xf0` -> `0xf3` -> `0xf2`) |
| Final weight (`0x24`) | `0x2A12` | `0x2A10` |
| Status (`0x20`) acks | `0xb0` sent | Not needed |
| Live record (`0x25`) | 42 bytes | 46 bytes (+body water % and extra 2B field) |
| Stored record (`0x26`) | 46 bytes | 50 bytes (+4B) |

---

## License

MIT. Clean-room implementation written from scratch based on BLE protocol observation. Not affiliated with or endorsed by RENPHO.
