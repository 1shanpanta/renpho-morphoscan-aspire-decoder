# open-smart-scales

Clean-room, zero-dependency JavaScript/TypeScript Bluetooth Low Energy (BLE) protocol decoders, frame builders, and protocol guides for **8-electrode dual-frequency body-composition scales**.

Read weight, heart rate, and all 10 dual-frequency segment impedances (20 kHz and 100 kHz) directly over local Bluetooth with no vendor app, no Wi-Fi, and no cloud. Works in **Node.js**, **browsers (Web Bluetooth)**, and **React Native (Hermes)** using plain `Uint8Array`.

---

## Supported Scales

| Folder | Scale | Protocol | Auth | On-scale outputs |
| --- | --- | --- | --- | --- |
| [`renpho-rmsc05/`](./renpho-rmsc05/) | **RENPHO R-MSC05** (MorphoScan Aspire) | `0x1A10` (`55 AA` framed) | `0xf1`/`0xf3` handshake | Weight, 10 impedances (20/100 kHz), fat %, BMI, skeletal muscle %, visceral fat, body water % |
| [`ovutek-royyt-pro/`](./ovutek-royyt-pro/) | **Ovutek Royyt+ Pro** (`VFS755` / Lefu `CF625_BG`) | `0xFFF0` (Lefu Torre) | None required | Weight, heart rate (bpm), 10 impedances (20/100 kHz, raw `0x03` + encoded `0x02`) + published BIA estimates |

---

## Usage

Import each scale directly by subpath, or import both namespaces from the root entry:

```js
import { Rmsc05SessionDecoder } from 'open-smart-scales/renpho-rmsc05';
import { OvutekSessionDecoder, estimateBodyComposition } from 'open-smart-scales/ovutek-royyt-pro';
```

Or from the root entry:

```js
import { renpho, ovutek } from 'open-smart-scales';
```

Run all unit tests (Node 18+, zero dependencies):

```bash
npm test
```

---

## License

MIT. Clean-room implementations written from scratch based on BLE protocol observation and public MIT-licensed documentation. Not affiliated with or endorsed by RENPHO, Ovutek, or Lefu.
