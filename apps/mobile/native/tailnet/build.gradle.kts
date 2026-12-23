plugins {
  id("com.android.library")
  id("org.jetbrains.kotlin.android")
}

fun intExtra(name: String, fallback: Int): Int = rootProject.extensions.extraProperties
  .takeIf { it.has(name) }
  ?.get(name)
  ?.toString()
  ?.toIntOrNull()
  ?: fallback

android {
  namespace = "com.t3tools.tailnet"
  compileSdk = intExtra("compileSdkVersion", 37)
  ndkVersion =
    rootProject.extensions.extraProperties.properties["ndkVersion"]?.toString() ?: "27.1.12297006"

  defaultConfig {
    minSdk = intExtra("minSdkVersion", 29)
    consumerProguardFiles("consumer-rules.pro")
  }

  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }

  sourceSets {
    getByName("main").jniLibs.srcDir(layout.buildDirectory.dir("generated/jniLibs").get().asFile)
  }
}

// Both personal APKs target arm64 only.
val buildTailnet by tasks.registering(Exec::class) {
  val source = file("src/main/go")
  val library =
    layout.buildDirectory.file("generated/jniLibs/arm64-v8a/libt3tailnet.so").get().asFile
  val os = System.getProperty("os.name")
  val host = when {
    os.startsWith("Windows") -> "windows-x86_64"
    os.startsWith("Mac") -> "darwin-x86_64"
    else -> "linux-x86_64"
  }
  val compiler =
    "aarch64-linux-android29-clang" + if (host.startsWith("windows")) ".cmd" else ""
  val ndk = androidComponents.sdkComponents.ndkDirectory.get().asFile
  inputs.files(fileTree(source) { exclude("*_test.go") })
  inputs.property("ndk", android.ndkVersion!!)
  outputs.file(library)
  workingDir(source)
  environment("GOOS", "android")
  environment("GOARCH", "arm64")
  environment("CGO_ENABLED", "1")
  environment(
    "CC",
    ndk.resolve("toolchains/llvm/prebuilt/$host/bin/$compiler").absolutePath
  )
  commandLine(
    "go",
    "build",
    "-p=4",
    "-mod=readonly",
    "-trimpath",
    "-buildmode=c-shared",
    "-tags=ts_omit_logtail,ts_omit_serve,ts_omit_webclient",
    "-ldflags=-s -w -extldflags=-Wl,-z,max-page-size=16384",
    "-o",
    library.absolutePath,
    "."
  )
}

tasks.named("preBuild").configure { dependsOn(buildTailnet) }

kotlin {
  compilerOptions {
    jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
  }
}

dependencies {
  implementation(project(":t3-preview-tunnel"))
  implementation("com.facebook.react:react-android")
  implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")

  testImplementation("junit:junit:4.13.2")
}
