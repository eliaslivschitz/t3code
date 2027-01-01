# TinyASR for T3Code+

The native build of the studio's `tinyasr` card. Gradle builds it with the app
(`../build.gradle.kts`). It needs Rust with the phone's target:
`rustup target add aarch64-linux-android`.

`bench` runs the same engine from a command line:

```
cargo run --release --bin bench -- <asr.tzf> <vad.onnx> <audio.f32> <lang> <live|whole> [known words]
```

For a phone, build with the NDK's linker:

```
CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER=<ndk>/toolchains/llvm/prebuilt/<host>/bin/aarch64-linux-android29-clang \
  cargo build --release --target aarch64-linux-android
```

On Windows the linker's name ends in `.cmd`.
