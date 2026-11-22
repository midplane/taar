import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

// Release signing comes from ~/.taar/keystore.properties (made by scripts/make-release-key.sh),
// or the file named by $TAAR_SIGNING. Without it, release builds come out unsigned.
val releaseSigning = Properties().apply {
    val f = file(System.getenv("TAAR_SIGNING") ?: "${System.getProperty("user.home")}/.taar/keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}

// Your relay's URL, baked in as the default on the setup screen. Set it per machine in
// local.properties (taar.relay=https://taar.<you>.workers.dev) or $TAAR_RELAY_URL. Empty = ask on setup.
val defaultRelay: String = (System.getenv("TAAR_RELAY_URL")
    ?: Properties().apply {
        rootProject.file("local.properties").takeIf { it.exists() }?.inputStream()?.use { load(it) }
    }.getProperty("taar.relay") ?: "").trim()

android {
    namespace = "dev.midplane.taar"
    compileSdk = 36

    defaultConfig {
        applicationId = "dev.midplane.taar"
        minSdk = 31
        // Stay on 36: Android 17 holds OTP SMS back for three hours from apps targeting 37+.
        targetSdk = 36
        versionCode = 3
        versionName = "0.3.0"
        buildConfigField("String", "DEFAULT_RELAY", "\"$defaultRelay\"")
    }

    signingConfigs {
        if (!releaseSigning.isEmpty) {
            create("release") {
                storeFile = file(releaseSigning.getProperty("storeFile"))
                storePassword = releaseSigning.getProperty("storePassword")
                keyAlias = releaseSigning.getProperty("keyAlias")
                keyPassword = releaseSigning.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release")
            resValue("string", "app_name", "Taar")
        }
        debug {
            // Debug builds install alongside the real app and can talk to a local development relay.
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
            resValue("string", "app_name", "Taar debug")
        }
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    testOptions { unitTests.all { it.systemProperty("taar.root", rootDir.parentFile.absolutePath) } }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2025.04.01")
    implementation(composeBom)
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material:material-icons-core")
    implementation("androidx.activity:activity-compose:1.10.1")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.7")
    implementation("androidx.core:core-ktx:1.16.0")
    implementation("androidx.work:work-runtime-ktx:2.10.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    implementation("com.google.android.gms:play-services-code-scanner:16.1.0")
    implementation("com.google.zxing:core:3.4.1") // draws the join QR code
    implementation("com.squareup.okhttp3:okhttp:4.12.0") // WebSocket for Get OTP

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
