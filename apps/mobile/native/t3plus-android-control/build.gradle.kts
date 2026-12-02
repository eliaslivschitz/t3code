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

    defaultConfig {
        minSdk = intExtra("minSdkVersion", 29)
        consumerProguardFiles("consumer-rules.pro")
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

dependencies {
    implementation("com.facebook.react:react-android")
    implementation("androidx.core:core-ktx:1.18.0")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.10.0")
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.health.connect:connect-client:1.1.0")
    implementation("androidx.window:window:1.5.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
