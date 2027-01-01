//! What `TinyAsrNative.kt` calls. The app calls from one thread per engine, and the engine lives in
//! that thread, so Kotlin holds no pointer that could outlive what it points to.
//!
//! An answer is a byte array: 0 and the result, or 1 and why it failed. Text crosses as UTF-8 bytes,
//! because JNI's own strings are not quite UTF-8.

use std::cell::RefCell;
use std::ffi::{c_char, c_void};
use std::panic::{AssertUnwindSafe, catch_unwind};

use tinyasr::elsewhere::Encoder;

use crate::{Engine, event_json};

type Env = *mut *const *const c_void;
type Object = *mut c_void;

/// `jvalue`.
#[repr(C)]
union Value {
    object: Object,
    boolean: u8,
    _size: i64,
}

/// Places in `JNINativeInterface` of the NDK's `jni.h`.
const EXCEPTION_CLEAR: usize = 17;
const DELETE_LOCAL_REF: usize = 23;
const GET_OBJECT_CLASS: usize = 31;
const GET_METHOD_ID: usize = 33;
const CALL_BOOLEAN_METHOD_A: usize = 39;
const GET_ARRAY_LENGTH: usize = 171;
const NEW_BYTE_ARRAY: usize = 176;
const GET_BYTE_ARRAY_REGION: usize = 200;
const GET_FLOAT_ARRAY_REGION: usize = 205;
const SET_BYTE_ARRAY_REGION: usize = 208;
const EXCEPTION_CHECK: usize = 228;
const NEW_DIRECT_BYTE_BUFFER: usize = 229;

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

/// `TinyAsrNpu` as the engine's encoder, or nothing when Kotlin gave none.
///
/// # Safety
/// `env` is the calling thread's, `npu` is null or a live `TinyAsrNpu`, and the encoder is used only
/// on this thread and before this call returns to Java.
unsafe fn encoder(env: Env, npu: Object) -> Option<Encoder> {
    type Class = unsafe extern "system" fn(Env, Object) -> Object;
    type Method = unsafe extern "system" fn(Env, Object, *const c_char, *const c_char) -> Object;
    type Call = unsafe extern "system" fn(Env, Object, Object, *const Value) -> u8;
    type Direct = unsafe extern "system" fn(Env, *mut c_void, i64) -> Object;
    type Drop = unsafe extern "system" fn(Env, Object);
    if npu.is_null() {
        return None;
    }
    let method = unsafe {
        let class = function::<Class>(env, GET_OBJECT_CLASS)(env, npu);
        let (name, kind) = (c"encode", c"(Ljava/nio/ByteBuffer;ZLjava/nio/ByteBuffer;)Z");
        function::<Method>(env, GET_METHOD_ID)(env, class, name.as_ptr(), kind.as_ptr())
    };
    if unsafe { threw(env) } || method.is_null() {
        return None;
    }
    Some(Box::new(move |features, live, out| unsafe {
        let direct = function::<Direct>(env, NEW_DIRECT_BYTE_BUFFER);
        let given = direct(
            env,
            features.as_ptr().cast_mut().cast(),
            size_of_val(features) as i64,
        );
        // Nothing may be asked of Java while it has an exception waiting.
        if threw(env) || given.is_null() {
            return false;
        }
        let answer = direct(env, out.as_mut_ptr().cast(), size_of_val(out) as i64);
        let made = !threw(env) && !answer.is_null();
        let done = made && {
            let values = [
                Value { object: given },
                Value {
                    boolean: live.into(),
                },
                Value { object: answer },
            ];
            let said =
                function::<Call>(env, CALL_BOOLEAN_METHOD_A)(env, npu, method, values.as_ptr());
            !threw(env) && said != 0
        };
        // One long recording makes many calls inside one visit from Java, which would fill its table.
        for made in [given, answer] {
            if !made.is_null() {
                function::<Drop>(env, DELETE_LOCAL_REF)(env, made);
            }
        }
        done
    }))
}

/// Whether Java threw, which is forgotten: nothing else may be asked of it before that.
///
/// # Safety
/// `env` is the calling thread's.
unsafe fn threw(env: Env) -> bool {
    type Check = unsafe extern "system" fn(Env) -> u8;
    type Clear = unsafe extern "system" fn(Env);
    unsafe {
        let threw = function::<Check>(env, EXCEPTION_CHECK)(env) != 0;
        if threw {
            function::<Clear>(env, EXCEPTION_CLEAR)(env);
        }
        threw
    }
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
    npu: Object,
) -> Object {
    unsafe {
        answer(env, || {
            let node = text(env, node);
            let samples = copied::<f32>(env, samples, GET_FLOAT_ARRAY_REGION);
            let encoder = encoder(env, npu);
            with(|engine| engine.push(&node, &samples, encoder)).map(|events| json(&events))
        })
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "system" fn Java_com_t3tools_t3code_plus_control_sound_TinyAsrNative_finish(
    env: Env,
    _this: Object,
    node: Object,
    npu: Object,
) -> Object {
    unsafe {
        answer(env, || {
            let node = text(env, node);
            let encoder = encoder(env, npu);
            with(|engine| engine.finish(&node, encoder)).map(|events| json(&events))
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
