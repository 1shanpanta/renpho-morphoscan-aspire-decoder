# Ovutek Royyt+ Pro (VFS755 / Lefu Torre)

Clean-room, zero-dependency JavaScript/TypeScript Bluetooth Low Energy (BLE) protocol decoder, frame builder, and published BIA body-composition estimator for the **Ovutek Royyt+ Pro** (`VFS755` / Lefu `CF625_BG`, firmware `012.017`, hardware `V1.1`) 8-electrode dual-frequency smart scale.

Read live weight, settled final weight, **heart rate (bpm)**, and all **10 dual-frequency segment impedances** (right arm, left arm, trunk, right leg, left leg at 20 kHz and 100 kHz) directly over local Bluetooth, with no FitPal app, no login, and no cloud.

Works in **Node.js**, **browsers (Web Bluetooth)**, and **React Native (Hermes)** using plain `Uint8Array`.

---

## Quick Start

```js
import {
  buildClockFrame,
  CMD_IMPEDANCE_ENABLE,
  CMD_IMPEDANCE_READ,
  CMD_KEEPALIVE,
  CMD_MTU,
  CMD_START_MEASURE,
  CMD_UNIT_KG,
  estimateBodyComposition,
  OvutekSessionDecoder,
} from './index.mjs';

const decoder = new OvutekSessionDecoder();

// 1. Connect to "Royyt+ Pro Body Fat Scale" (Service 0xFFF0)
// 2. Subscribe to 0xFFF1, 0xFFF2, and 0xFFF3
// 3. Write init frames to 0xFFF1:
//    CMD_MTU, buildClockFrame(), CMD_UNIT_KG, CMD_IMPEDANCE_READ, CMD_IMPEDANCE_ENABLE, CMD_START_MEASURE
// 4. Write CMD_KEEPALIVE (0x10 0x00) to 0xFFF1 every 10 seconds while connected

// Inside your 0xFFF3 notification callback:
const event = decoder.feed(data);

if (event?.type === 'complete') {
  console.log(event.record);
  // {
  //   weightKg,
  //   heartRateBpm,
  //   impedance20kHz: { rightArm, leftArm, trunk, rightLeg, leftLeg },
  //   impedance100kHz: { rightArm, leftArm, trunk, rightLeg, leftLeg }
  // }

  const estimate = estimateBodyComposition(event.record, {
    heightCm: 168,
    age: 62,
    sex: 'female',
  });
  console.log(estimate);
}
```

---

## How the Ovutek Royyt+ Pro BLE Protocol Works

The Royyt+ Pro speaks the **Lefu Torre** protocol on service `0xFFF0`. Confirmed hardware advertising data carries flag byte `0x08` (login bit `0x20` is unset), so **no encrypted authentication handshake is needed**.

```mermaid
sequenceDiagram
    participant App as Your Client
    participant Scale as Ovutek Royyt+ Pro

    Note over App,Scale: 1. Connect to "Royyt+ Pro Body Fat Scale" (Service 0xFFF0)
    App->>Scale: Read Battery 0x180F / 0x2A19 (1B percent)
    App->>Scale: Subscribe 0xFFF1, 0xFFF2, 0xFFF3

    Note over App,Scale: 2. Session Init on 0xFFF1 (no login required)
    App->>Scale: 02 00 (MTU) + 04 06 <ts LE> 05 01 (clock)
    App->>Scale: 05 02 01 00 (kg) + 07 02 01 00 (impedance on) + 24 00 (start)
    loop Every 10 seconds
        App->>Scale: 10 00 (keepalive)
        Scale-->>App: 10 01 00
    end

    Note over App,Scale: 3. Live Measurement Stream on 0xFFF3
    Scale-->>App: 0x01 weight live (stateA=0x01) -> locked (0x05)
    Scale-->>App: 0x01 measuring impedance (0x15) -> done (0x25)
    Scale-->>App: 0x03 plaintext 20 kHz + 100 kHz impedances (14B each)
    Scale-->>App: 0x02 nibble-encoded impedances (3 frames, same 10 values)
    Scale-->>App: 0x01 measuring HR (0x65) -> HR done (0xa5)
    Scale-->>App: 0x01 complete (stateA=0xa5, stateB=0x80)
```

### GATT Layout

| Service | Characteristic | Mode | Carries |
| --- | --- | --- | --- |
| `0x180A` | `0x2A24` / `2A26` / `2A27` / `2A29` | Read | Model (`Royyt+ Pro Body Fat Scale`), firmware (`012.017`), hardware (`V1.1`), maker (`LEFU`) |
| `0x180F` | `0x2A19` | Read / Notify | Battery level (`1..100%`) |
| `0xFFF0` | `0xFFF1` | Read / Write / Notify | Session commands (`02`, `04`, `05`, `07`, `10`, `24`) and replies |
| `0xFFF0` | `0xFFF2` | Read / Write / Notify | User list and history sync (leave untouched to keep saved FitPal profiles intact) |
| `0xFFF0` | `0xFFF3` | Notify | Live measurement stream (`0x01` weight/state/HR, `0x03` raw impedances, `0x02` encoded impedances) |

---

## Stream Frame Formats (`0xFFF3`)

### 1. Weight, Status, and Heart Rate (`0x01`, 15 bytes)

| Offset | Type | Scale | Field |
| --- | --- | --- | --- |
| `0` | u8 | - | Frame type (`0x01`) |
| `1` | u8 | - | Payload length (`0x0d` = 13) |
| `2` | u8 | bitfield | `stateA`: bits 2..3 weight (`0` live, `1` stable, `2` overweight, `3` stepped off); bits 4..5 impedance (`0` idle, `1` measuring, `2` success, `3` failed); bits 6..7 heart rate (`0` idle, `1` measuring, `2` success, `3` failed) |
| `3` | u8 | bitfield | `stateB`: bit 6 (`0x40`) powering off; **bit 7 (`0x80`) measurement complete** |
| `4..5` | u16 LE | `/ 100` | **Weight** in kg |
| `6` | u8 | enum | Display unit (`0` kg, `1` lb, `2` jin, `3` st, `4` st:lb) |
| `7` | u8 | `x 1` | **Heart rate** in bpm (valid when `stateA` heart-rate bits = `2`) |

### 2. Plaintext Raw Impedances (`0x03`, 14 bytes x 2)

Firmware `012.017` emits two direct 14-byte plaintext impedance frames right after impedance measurement finishes:

| Offset | Type | Scale | Field |
| --- | --- | --- | --- |
| `0` | u8 | - | Frame type (`0x03`) |
| `1` | u8 | - | Payload length (`0x0c` = 12) |
| `2` | u8 | bitmask | Segment mask (`0x1f` = all 5 segments) |
| `3` | u8 | enum | Frequency (`0x01` = **20 kHz**, `0x03` = **100 kHz**) |
| `4..13` | 5 x u16 LE | `/ 10` | Ohms in order: **right arm, left arm, trunk, right leg, left leg** |

### 3. Nibble-Encoded Impedances (`0x02`, 3 frames)

Right after the `0x03` frames, the scale also sends the classic Torre 3-frame `0x02` sequence (`mask = 0x03`, `0x0c`, `0x10`) carrying the exact same 10 impedances as 32-bit little-endian nibble-scrambled words. Both decoders in `index.mjs` match to the exact `0.1` ohm.

---

## Body Composition Estimates

Unlike the RENPHO R-MSC05 (which calculates body fat and water inside the scale), the Ovutek Royyt+ Pro streams raw weight, heart rate, and 10 impedances. `estimateBodyComposition()` computes transparent estimates using published peer-reviewed BIA equations (Sun et al. 2003 FFM, Wang et al. 1999 TBW hydration fraction, Janssen et al. 2000 skeletal muscle mass, and Katch-McArdle BMR). Values are estimates and will differ slightly from FitPal's proprietary library.

---

## License

MIT. Clean-room implementation written from scratch based on BLE protocol observation and public MIT-licensed Torre protocol notes. Not affiliated with or endorsed by Ovutek or Lefu.
