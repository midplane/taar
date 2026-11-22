# Third-party notices

Taar includes or depends on the following open-source software.

## Bundled in this repository

| Component | Where | License |
| --- | --- | --- |
| [QR Code Generator for JavaScript](https://github.com/kazuhikoarase/qrcode-generator) 2.0.4, © 2009 Kazuhiko Arase | `relay/public/vendor/qrcode.js` | MIT (see [`qrcode.LICENSE`](relay/public/vendor/qrcode.LICENSE)) |

"QR Code" is a registered trademark of DENSO WAVE INCORPORATED.

## Dependencies fetched at build time

Android app (`android/app/build.gradle.kts`):

| Component | License |
| --- | --- |
| Kotlin, kotlinx.coroutines | Apache-2.0 |
| Android Gradle Plugin, Gradle wrapper | Apache-2.0 |
| AndroidX (Compose, Activity, Lifecycle, Core, WorkManager) | Apache-2.0 |
| ZXing core | Apache-2.0 |
| OkHttp | Apache-2.0 |
| Google Play services code scanner | [Android Software Development Kit License](https://developer.android.com/studio/terms) |
| JUnit 4 (tests only) | EPL-1.0 |
| JSON-java (tests only) | Public domain |

Relay (`relay/package.json`, development only): Wrangler (MIT OR Apache-2.0), TypeScript (Apache-2.0).
