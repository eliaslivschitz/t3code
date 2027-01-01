//! Telegram's TinyASR for T3Code+: one engine, reached from the app over JNI and from `bench`.

mod engine;
#[cfg(not(test))]
mod jni;

pub use engine::{Engine, event_json};
