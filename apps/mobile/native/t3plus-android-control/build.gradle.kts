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

    defaultConfig {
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
            jniLibs.srcDir(layout.buildDirectory.dir("generated/tailnet").get().asFile)
            assets.srcDir(layout.buildDirectory.dir("generated/pages").get().asFile)
        }
    }
}

// The personal Plus APK targets arm64. Keep the toolchain and its outputs out of Lite.
val buildTailnet by tasks.registering(Exec::class) {
    val source = file("src/main/tailnet")
    val library = layout.buildDirectory.file("generated/tailnet/arm64-v8a/libt3tailnet.so").get().asFile
    val os = System.getProperty("os.name")
    val host = when {
        os.startsWith("Windows") -> "windows-x86_64"
        os.startsWith("Mac") -> "darwin-x86_64"
        else -> "linux-x86_64"
    }
    val compiler = "aarch64-linux-android29-clang" + if (host.startsWith("windows")) ".cmd" else ""
    val ndk = androidComponents.sdkComponents.ndkDirectory.get().asFile
    inputs.files(fileTree(source) { exclude("*_test.go") })
    inputs.property("ndk", android.ndkVersion!!)
    outputs.file(library)
    workingDir(source)
    environment("GOOS", "android")
    environment("GOARCH", "arm64")
    environment("CGO_ENABLED", "1")
    environment("CC", ndk.resolve("toolchains/llvm/prebuilt/$host/bin/$compiler").absolutePath)
    commandLine("go", "build", "-p=4", "-mod=readonly", "-trimpath", "-buildmode=c-shared",
        "-tags=ts_omit_logtail,ts_omit_serve,ts_omit_webclient",
        "-ldflags=-s -w -extldflags=-Wl,-z,max-page-size=16384", "-o", library.absolutePath, ".")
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

tasks.named("preBuild").configure { dependsOn(buildTailnet, copySoundStudio) }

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
    implementation("com.facebook.react:react-android")
    implementation("androidx.core:core-ktx:1.18.0")
    implementation("androidx.activity:activity-ktx:1.10.1")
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
