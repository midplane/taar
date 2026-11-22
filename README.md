<p align="center">
  <img src="relay/public/mark.svg" alt="Taar logo" width="80">
</p>

<h1 align="center">Taar</h1>

<p align="center"><strong>A private line for your home.</strong></p>

<p align="center">
  <a href="https://github.com/midplane/taar/actions/workflows/ci.yml"><img src="https://github.com/midplane/taar/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-blue.svg" alt="Apache-2.0 license"></a>
</p>

<p align="center">
  <img src="docs/images/taar-hero.webp" alt="Taar sharing fictional bank, delivery, and ride codes from an Android phone to a laptop" width="1200">
</p>

Taar (तार, Hindi for *wire*, and the old word for a telegram) moves
one-time codes from your Android phone's SMS to the devices you choose: a browser tab on your work
laptop, or another phone at home. Every code is end-to-end encrypted. The relay in the middle is a
small Cloudflare Worker you run yourself, and it can't read anything it carries.

It was built for a country where banks, cards, UPI, deliveries and rides all text a code, usually to
the one phone that isn't in your hand.

- **Bank and card OTPs, delivery codes and ride PINs** are detected on the phone. Other messages never leave it.
- **The laptop needs nothing installed:** open the relay's page, scan its QR code with your phone, done.
- **Two phones, both ways:** each phone sends its codes to the devices you switch on, and can share
  any code from the last two days by hand. *Get OTP* shows what was shared with you in the last few minutes
  and stays live for a few more.
- **A shared to-do list.** Anyone in the household can add, tick, edit or delete items, on either phone
  or the laptop. Edits made offline are sent when the device is back online.
- **No accounts.** Devices pair by QR code and a 6-digit confirmation code, like Bluetooth.

> Status: working and in daily use by its authors, not yet on any store. Android only (iOS doesn't let
> apps read SMS). The app is installed over USB with `adb`, because Google Play restricts SMS permissions.

## How it works

```
  Phone (Android app)                Relay (your Cloudflare Worker)           Laptop (browser tab)
  ───────────────────                ──────────────────────────────           ────────────────────
  SMS arrives → OTP detected
  encrypt to each recipient ───────▶ one Durable Object per household ──────▶ decrypt, show code
  sign with this device's key        stores encrypted items ~15 minutes        verify the sender
                                     pushes them over WebSockets
```

| Part | Path | What |
| --- | --- | --- |
| Relay and laptop page | [`relay/`](relay/) | Cloudflare Worker + Durable Objects (SQLite). Serves the laptop page and the API. |
| Android app | [`android/`](android/) | Kotlin + Jetpack Compose. Reads SMS, detects codes, pairs devices, sends and receives. |
| Protocol | [`PROTOCOL.md`](PROTOCOL.md) | Wire format, crypto and API, shared by every client. |
| Test data | [`fixtures/`](fixtures/) | SMS samples for the OTP detector, and crypto vectors both implementations must pass. |

## Security model

Each device makes two P-256 key pairs on first run (one to receive, one to sign) and never shares the
private halves. A code is encrypted on the sending phone, separately for each recipient (ECDH → HKDF-SHA256
→ AES-256-GCM), and signed by the sender. Recipients check the signature against the household's
**signed roster**: every device entry is signed by a phone that was already trusted, back to the phone
that started the household.

**The relay can see:** household and device IDs, device names, when items were sent and how big they
are, which device sent to which, whether an item is a code or a to-do list change, and IP addresses.

**The relay can't:** read codes, SMS text or to-do items, see which bank or app sent them, add a device that others
would trust, or forge an item from a household device.

**Who can use your relay:** creating a household needs your `FOUNDING_SECRET` (a Worker secret), and
answering a pairing code needs a phone already in the household. The routes that need no device token
are rate-limited. The laptop page itself is public and holds no secrets.

**What it doesn't protect:** a code shown on screen can be read by anything that can see that screen,
for example monitoring software on a work laptop. Sharing a card's OTP may also break your bank's terms;
an add-on card for a family member is often the cleaner fix.

On the phone, keys, tokens and recent codes are stored encrypted with an Android Keystore key and
excluded from backups. Browser keys are non-extractable WebCrypto keys in IndexedDB. Found a security
problem? See [`SECURITY.md`](SECURITY.md). What the app collects is in [`PRIVACY.md`](PRIVACY.md).

## Run your own

You need a Cloudflare account (the free plan is enough), Node 22.12+ (`.nvmrc` selects Node 22), JDK 17,
the Android SDK, and an Android phone with USB debugging on.

**1. Deploy the relay**

```sh
cd relay
npm ci
npx wrangler login
npm run deploy                                # prints https://taar.<your-subdomain>.workers.dev
openssl rand -base64 18                       # a founding code; keep it in your password manager
npx wrangler secret put FOUNDING_SECRET       # paste it
```

**2. Build and install the app**

```sh
cd android
./scripts/make-release-key.sh                 # once; back up ~/.taar, it's the app's identity
echo "taar.relay=https://taar.<your-subdomain>.workers.dev" >> local.properties
./gradlew assembleRelease
adb install -r app/build/outputs/apk/release/app-release.apk
```

**3. Set up**

1. On the phone: enter the founding code and tap **Start household**. Allow SMS access.
2. On the laptop: open your relay's URL. On the phone: **Devices → Pair a device → Scan QR code**,
   check that both screens show the same code, and tap **They match**.
3. A second phone installs the same app, taps **Join a household**, and the first phone scans its code.

Some company networks block `*.workers.dev`; a custom domain on the Worker avoids that.

## Develop

```sh
cd relay && npm test && npm run e2e          # OTP detector, then the whole flow against a local relay
cd android && ./gradlew testDebugUnitTest    # detector + crypto vectors shared with the JavaScript code
```

The [relay README](relay/README.md) covers the local relay and command-line stand-ins for a phone and a
laptop. The [Android README](android/README.md) covers debug builds, fake SMS over adb, and testing two
phones with an emulator.

Releasing a new version (relay deploy, signed APK, checks to run first) is in [`RELEASING.md`](RELEASING.md).

## Contributing

Issues and pull requests are welcome; see [`CONTRIBUTING.md`](CONTRIBUTING.md). By participating, you agree
to follow the [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md). Changes to the wire format need to land in
`PROTOCOL.md`, the JavaScript reference (`relay/public/js/crypto.js`) and the Kotlin port together, with the
shared test vectors regenerated.

## License

Copyright 2026 Nikhil Bafna. Licensed under the [Apache License, Version 2.0](LICENSE); see also
[`NOTICE`](NOTICE). Third-party code is listed in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
