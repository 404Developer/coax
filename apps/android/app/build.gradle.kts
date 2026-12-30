import java.util.Properties

plugins {
    id("com.android.application")
}

// Read through a provider, so that a new version is noticed by the configuration cache.
val packageJson = providers.fileContents(rootProject.layout.projectDirectory.file("../../package.json")).asText
val appVersion = Regex("\"version\": \"([^\"]+)\"").find(packageJson.get())!!.groupValues[1]
val numbers = appVersion.split(".").map { it.toInt() }

// Release signing lives outside the repository. Without it, release builds are
// signed with the debug key so they can still be installed for testing.
val signing = Properties().apply {
    val file = file(System.getenv("COAX_SIGNING") ?: "${System.getProperty("user.home")}/.coax/signing.properties")
    if (file.exists()) file.inputStream().use(::load)
}

android {
    buildFeatures { buildConfig = true }
    namespace = "app.coaxtv.player"
    compileSdk = 36

    defaultConfig {
        applicationId = "app.coaxtv.player"
        minSdk = 24
        targetSdk = 36
        versionCode = numbers[0] * 10000 + numbers[1] * 100 + numbers[2]
        versionName = appVersion
    }
    signingConfigs {
        if (signing.containsKey("storeFile")) create("release") {
            storeFile = file(signing.getProperty("storeFile"))
            storePassword = signing.getProperty("storePassword")
            keyAlias = signing.getProperty("keyAlias")
            keyPassword = signing.getProperty("keyPassword")
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    androidResources {
        // The web app is served as is; videos inside must stay seekable.
        noCompress += listOf("mp4", "woff2")
    }
    lint { abortOnError = true }
}

dependencies {
    val media3 = "1.11.2"
    implementation("androidx.media3:media3-exoplayer:$media3")
    implementation("androidx.media3:media3-exoplayer-hls:$media3")
    implementation("androidx.media3:media3-ui:$media3")
    implementation("androidx.webkit:webkit:1.18.0")
    testImplementation("junit:junit:4.13.2")
}
