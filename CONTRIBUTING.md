# Contributing to Taar

Thanks for helping. Taar is small on purpose: a relay, a laptop page and one Android app.

## Before you start

- For anything bigger than a fix, open an issue first so we can agree on the approach.
- Security issues go through [`SECURITY.md`](SECURITY.md), not public issues.
- By participating, you agree to follow the [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).
- Keep pull requests focused, add tests for behavior changes, and update the relevant documentation.

## Setting up

See the [README](README.md#develop), the [relay README](relay/README.md) and the [Android README](android/README.md).
Use Node.js 22.12 or newer (`.nvmrc` selects Node 22) and JDK 17. Install the relay's locked dependencies with
`cd relay && npm ci`.

Debug builds of the app install as **Taar debug** next to a release build, talk to a relay on your machine,
and accept fake SMS from adb, so you can test without real OTPs.

## Checks to run

```sh
cd relay && npm run typecheck && npm test && npm run e2e
cd android && ./gradlew testDebugUnitTest
cd relay && node scripts/vectors.mjs --check ../android/app/build/kotlin-vectors.json
```

CI runs the same checks, plus a debug Android build, on every pull request.

## Changing the protocol

The JavaScript in `relay/public/js/crypto.js` is the reference; the Kotlin in
`android/app/src/main/java/dev/midplane/taar/core/` must produce byte-identical results. If you change
the wire format:

1. Update [`PROTOCOL.md`](PROTOCOL.md).
2. Change both implementations.
3. Regenerate the shared vectors with `node relay/scripts/vectors.mjs` and run both test suites.

## Changing OTP detection

Add the SMS you're fixing to [`fixtures/otp-sms.json`](fixtures/otp-sms.json), with codes, numbers and
names replaced by made-up ones. Both detectors (JavaScript and Kotlin) must pass every case.

## Style

- Keep dependencies few; each one runs next to people's bank codes.
- SMS text is attacker-controlled: render it as plain text, never as HTML.
- Never log codes, SMS text, keys or tokens.
- Follow `.editorconfig`; don't reformat unrelated code.

## Submitting a pull request

Fork the repository, create a branch, and fill in the pull request template. Explain the user-facing behavior,
how you tested it, and any protocol or deployment implications. Do not include real OTPs, SMS messages,
tokens, private keys, signing material, or unredacted logs in commits, issues, or pull requests.

By submitting a contribution, you agree that it is licensed under the project's
[Apache License 2.0](LICENSE).
