//! What `TinyAsrNative.kt` calls. The app calls from one thread per engine, and the engine lives in
//! that thread, so Kotlin holds no pointer that could outlive what it points to.
//!
//! An answer is a byte array: 0 and the result, or 1 and why it failed. Text crosses as UTF-8 bytes,
//! because JNI's own strings are not quite UTF-8.

use std::cell::RefCell;
use std::ffi::c_void;
use std::panic::{AssertUnwindSafe, catch_unwind};

use crate::{Engine, event_json};

type Env = *mut *const *const c_void;
type Object = *mut c_void;

/// Places in `JNINativeInterface` of the NDK's `jni.h`.
const GET_ARRAY_LENGTH: usize = 171;
const NEW_BYTE_ARRAY: usize = 176;
const GET_BYTE_ARRAY_REGION: usize = 200;
const GET_FLOAT_ARRAY_REGION: usize = 205;
const SET_BYTE_ARRAY_REGION: usize = 208;

thread_local! {
    static ENGINE: RefCell<Option<Engine>> = const { RefCell::new(None) };
}

/// # Safety
/// `env` is the calling thread's, and `T` is the type of the function at `place`.
unsafe fn function<T: Copy>(env: Env, place: usize) -> T {
    unsafe { std::mem::transmute_copy(&*(*env).add(place)) }
}

/// # Safety
/// `env` is the calling thread's, and `array` is a live array.
unsafe fn length(env: Env, array: Object) -> usize {
    type Length = unsafe extern "system" fn(Env, Object) -> i32;
    unsafe { function::<Length>(env, GET_ARRAY_LENGTH)(env, array) }.max(0) as usize
}

/// # Safety
/// `env` is the calling thread's, and `array` is a live array of the type that `place` reads.
unsafe fn copied<T: Copy + Default>(env: Env, array: Object, place: usize) -> Vec<T> {
    type Region<T> = unsafe extern "system" fn(Env, Object, i32, i32, *mut T);
    unsafe {
        let mut out = vec![T::default(); length(env, array)];
        function::<Region<T>>(env, place)(env, array, 0, out.len() as i32, out.as_mut_ptr());
        out
    }
}

/// # Safety
/// `env` is the calling thread's, and `array` is a live `byte[]`.
unsafe fn text(env: Env, array: Object) -> String {
    let bytes = unsafe { copied::<u8>(env, array, GET_BYTE_ARRAY_REGION) };
    String::from_utf8_lossy(&bytes).into_owned()
}

/// Runs `work`, which also reads what Kotlin gave, and answers Kotlin. Nothing unwinds into Java.
///
/// # Safety
/// `env` is the calling thread's.
unsafe fn answer(env: Env, work: impl FnOnce() -> Result<String, String>) -> Object {
    let result = catch_unwind(AssertUnwindSafe(work))
        .unwrap_or_else(|_| Err("the engine stopped".to_owned()));
    let (status, text) = match result {
        Ok(text) => (0u8, text),
        Err(why) => (1u8, why),
    };
    let bytes = [&[status], text.as_bytes()].concat();
    type New = unsafe extern "system" fn(Env, i32) -> Object;
    type Set = unsafe extern "system" fn(Env, Object, i32, i32, *const u8);
    unsafe {
        let array = function::<New>(env, NEW_BYTE_ARRAY)(env, bytes.len() as i32);
        // Null means that Java already holds an OutOfMemoryError for the caller.
        if !array.is_null() {
            function::<Set>(env, SET_BYTE_ARRAY_REGION)(
                env,
                array,
                0,
                bytes.len() as i32,
                bytes.as_ptr(),
            );
        }
        array
    }
}

fn with<T>(work: impl FnOnce(&mut Engine) -> Result<T, String>) -> Result<T, String> {
    ENGINE.with_borrow_mut(|engine| work(engine.get_or_insert_with(Engine::new)))
}

fn json(events: &[tinyasr::Event]) -> String {
    let events: Vec<String> = events.iter().map(event_json).collect();
    format!("[{}]", events.join(","))
}

#[unsafe(no_mangle)]
pub unsafe extern "system" fn Java_com_t3tools_t3code_plus_control_sound_TinyAsrNative_open(
    env: Env,
    _this: Object,
    node: Object,
    asr: Object,
    vad: Object,
    lang: Object,
    known: Object,
) -> Object {
    unsafe {
        answer(env, || {
            let [node, asr, vad, lang, known] = [node, asr, vad, lang, known].map(|a| text(env, a));
            with(|engine| {
                let load = engine.open(&node, &asr, &vad, &lang, &known)?;
                let threads = engine.threads();
                Ok(format!(r#"{{"loadMs":{load:.0},"threads":{threads}}}"#))
            })
        })
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "system" fn Java_com_t3tools_t3code_plus_control_sound_TinyAsrNative_push(
    env: Env,
    _this: Object,
    node: Object,
    samples: Object,
) -> Object {
    unsafe {
        answer(env, || {
            let node = text(env, node);
            let samples = copied::<f32>(env, samples, GET_FLOAT_ARRAY_REGION);
            with(|engine| engine.push(&node, &samples)).map(|events| json(&events))
        })
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "system" fn Java_com_t3tools_t3code_plus_control_sound_TinyAsrNative_finish(
    env: Env,
    _this: Object,
    node: Object,
) -> Object {
    unsafe {
        answer(env, || {
            let node = text(env, node);
            with(|engine| engine.finish(&node)).map(|events| json(&events))
        })
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "system" fn Java_com_t3tools_t3code_plus_control_sound_TinyAsrNative_close(
    env: Env,
    _this: Object,
    node: Object,
) -> Object {
    unsafe {
        answer(env, || {
            let node = text(env, node);
            with(|engine| {
                engine.close(&node);
                Ok(String::new())
            })
        })
    }
}

/// `asr`: the recognizers to keep, one path a line.
#[unsafe(no_mangle)]
pub unsafe extern "system" fn Java_com_t3tools_t3code_plus_control_sound_TinyAsrNative_keep(
    env: Env,
    _this: Object,
    asr: Object,
) -> Object {
    unsafe {
        answer(env, || {
            let asr = text(env, asr);
            with(|engine| {
                engine.keep(&asr.lines().collect::<Vec<_>>());
                Ok(String::new())
            })
        })
    }
}

/// Frees everything this thread holds, and stops the library's threads.
#[unsafe(no_mangle)]
pub unsafe extern "system" fn Java_com_t3tools_t3code_plus_control_sound_TinyAsrNative_release(
    env: Env,
    _this: Object,
) -> Object {
    unsafe {
        answer(env, || {
            ENGINE.with_borrow_mut(Option::take);
            Ok(String::new())
        })
    }
}
