plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
}

fun intExtra(name: String, fallback: Int): Int =
    rootProject.extensions.extraProperties
        .takeIf { it.has(name) }
        ?.get(name)
        ?.toString()
        ?.toIntOrNull()
        ?: fallback

android {
    namespace = "com.t3tools.t3code.plus.control"
    compileSdk = intExtra("compileSdkVersion", 37)
    ndkVersion = rootProject.extensions.extraProperties.properties["ndkVersion"]?.toString() ?: "27.1.12297006"

    buildFeatures { buildConfig = true }

    defaultConfig {
        // The personal release can supply a private mirror. Other builds leave the trial disabled.
        val mirror = providers.gradleProperty("t3WhisperTrialFolder").orNull.orEmpty().trimEnd('/')
        require(mirror.isEmpty() || mirror.matches(Regex("https://[A-Za-z0-9.-]+(:[0-9]+)?(/[A-Za-z0-9._-]+)*")))
        buildConfigField("String", "WHISPER_TRIAL_FOLDER", "\"$mirror\"")
        minSdk = intExtra("minSdkVersion", 29)
        consumerProguardFiles("consumer-rules.pro")
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    testOptions.unitTests.isIncludeAndroidResources = true

    sourceSets {
        getByName("test").java.srcDir("../lite-update")
        getByName("main") {
            java.srcDir("../update-archive")
            assets.srcDir(layout.buildDirectory.dir("generated/pages").get().asFile)
            jniLibs.srcDir(layout.buildDirectory.dir("generated/jniLibs").get().asFile)
        }
    }
}

// The same page that the web app serves, so the phone can open it with no connection.
val copySoundStudio by tasks.registering(Copy::class) {
    val page = file("../../../../packages/shared/assets/sound-studio.html")
    from(page)
    // A copy of nothing succeeds, and the app would ship without the page.
    doFirst { check(page.isFile) { "Missing $page" } }
    rename { "index.html" }
    into(layout.buildDirectory.dir("generated/pages/sound-studio"))
}

tasks.named("preBuild").configure { dependsOn(copySoundStudio) }

// TinyASR for the studio's card; rust/README.md. Both personal APKs target arm64 only.
val buildTinyAsr by tasks.registering(Exec::class) {
    val crate = file("rust")
    val target = layout.buildDirectory.dir("cargo").get().asFile
    val library =
        layout.buildDirectory.file("generated/jniLibs/arm64-v8a/libt3tinyasr.so").get().asFile
    val windows = System.getProperty("os.name").startsWith("Windows")
    val suffix = if (windows) ".exe" else ""
    // A scheduled build can start without the user's PATH, so the usual places are asked first.
    val cargo = (
        listOfNotNull(
            System.getenv("CARGO"),
            System.getenv("CARGO_HOME")?.let { "$it/bin/cargo$suffix" },
            "${System.getProperty("user.home")}/.cargo/bin/cargo$suffix",
        ) + System.getenv("PATH").orEmpty().split(File.pathSeparator).map { "$it/cargo$suffix" }
    ).map(::File).firstOrNull(File::isFile)
    val rustc = cargo?.resolveSibling("rustc$suffix")?.takeIf(File::isFile)?.absolutePath ?: "rustc"
    val host = when {
        windows -> "windows-x86_64"
        System.getProperty("os.name").startsWith("Mac") -> "darwin-x86_64"
        else -> "linux-x86_64"
    }
    val ndk = androidComponents.sdkComponents.ndkDirectory.get().asFile
    val linker = ndk.resolve(
        "toolchains/llvm/prebuilt/$host/bin/aarch64-linux-android29-clang" + if (windows) ".cmd" else "",
    )
    inputs.files(fileTree(crate) { exclude("target/**") })
    inputs.property("ndk", android.ndkVersion!!)
    outputs.file(library)
    workingDir(crate)
    environment("RUSTC", rustc)
    environment("CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER", linker.absolutePath)
    commandLine(
        cargo?.absolutePath ?: "cargo",
        "build",
        "--release",
        "--locked",
        "--offline",
        "--lib",
        "--target",
        "aarch64-linux-android",
        "--target-dir",
        target.absolutePath,
    )
    doFirst {
        checkNotNull(cargo) {
            "T3Code+ needs Rust to build TinyASR. Install it from https://rustup.rs, " +
                "then run: rustup target add aarch64-linux-android"
        }
        val asked = ProcessBuilder(rustc, "--print", "target-libdir", "--target", "aarch64-linux-android").start()
        val libraries = asked.inputStream.bufferedReader().readText().trim()
        check(asked.waitFor() == 0 && File(libraries).isDirectory) {
            "Rust has no Android target. Run: rustup target add aarch64-linux-android"
        }
    }
    doLast {
        target.resolve("aarch64-linux-android/release/libt3tinyasr.so").copyTo(library, overwrite = true)
    }
}

tasks.named("preBuild").configure { dependsOn(buildTinyAsr) }

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

dependencies {
    implementation("com.microsoft.onnxruntime:onnxruntime-android:1.32.0")
    runtimeOnly("com.qualcomm.qti:onnxruntime-android-qnn:2.9.0")
    runtimeOnly("com.qualcomm.qti:qnn-runtime:2.53.0")
    implementation(platform("ai.desertant:bom:7.0.2"))
    implementation("ai.desertant:clear")
    implementation("ai.desertant:who")
    implementation("ai.desertant:ear")
    implementation("ai.desertant:uhm")
    implementation(project(":expo-updates"))
    implementation(project(":t3-voice-transcription"))
    implementation("com.facebook.react:react-android")
    implementation("androidx.core:core-ktx:1.18.0")
    implementation("androidx.activity:activity-ktx:1.10.1")
    // Only the types, to read a screen's Compose views; the app brings Compose itself.
    compileOnly("androidx.compose.ui:ui-android:1.10.6")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.10.0")
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.health.connect:connect-client:1.1.0")
    implementation("androidx.window:window:1.5.1")
    implementation("androidx.work:work-runtime-ktx:2.10.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")

    testRuntimeOnly(project(":expo-modules-core"))
    testImplementation("androidx.work:work-testing:2.10.0")
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
    testImplementation("org.robolectric:robolectric:4.16.1")
    testImplementation("org.bouncycastle:bcpkix-jdk18on:1.79")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
