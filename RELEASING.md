# Releasing

Taar has two deployable parts. The relay and the app speak the protocol in [`PROTOCOL.md`](PROTOCOL.md);
deploy the relay first when a change touches both.

## Before a release

```sh
cd relay && npm run typecheck && npm test && npm run e2e
cd android && TAAR_RELAY=http://127.0.0.1:8787 ./gradlew clean testDebugUnitTest lintRelease   # with `npm run dev` running
cd relay && node scripts/vectors.mjs --check ../android/app/build/kotlin-vectors.json
```

Then run the real flows on the **qa** build (the shrunk release code with test hooks) against a local
relay: start a household, pair a laptop, receive an SMS (`adb emu sms send` on an emulator), send while
offline and reconnect, Get OTP, share from history, and join from a second device. See the
[Android README](android/README.md) for the commands.

## Relay

```sh
cd relay
npm run deploy
curl -sI https://<your-relay>/ | grep -i content-security-policy     # headers are live
```

`FOUNDING_SECRET` persists across deploys. Durable Object data (households, items) is kept.

## App

```sh
cd android
./gradlew assembleRelease
$ANDROID_HOME/build-tools/<version>/apksigner verify --print-certs app/build/outputs/apk/release/app-release.apk
adb install -r app/build/outputs/apk/release/app-release.apk
```

Check the certificate's SHA-256 matches your release key before installing. `adb install -r` keeps the
household on the phone; an APK signed with a different key can't update it. The version comes from the
latest commit's time, so commit before building.
