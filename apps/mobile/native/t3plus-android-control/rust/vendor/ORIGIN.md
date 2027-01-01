# tinyasr

`tinyasr/` is copied from https://github.com/dkaraush/tinyasr at commit
`caecfc07cc1ebc5cc13337642ae7641c56455a6d`: `Cargo.toml`, `LICENSE` (Apache 2.0), `include/` and
`src/`. The version on crates.io is older and under another license, and the repository is over
1.3 GB, so neither is used.

One thing is added, so that the phone's NPU can compute the encoder: `src/elsewhere.rs`, its line in
`src/lib.rs`, and the call at the start of `ZapEncoder::encode` in `src/zapformer.rs`. Put them back
after an update. The NPU's files (`TINYASR_NPU` in `packages/sound-studio/src/models.ts`) hold the
weights of one Hebrew recognizer, so another one needs them compiled again.

To update it, copy those paths from a newer commit, change the commit here, and keep the
WebAssembly build pinned in `packages/sound-studio/src/models.ts` at the same one.
