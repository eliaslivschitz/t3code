//! The models and sessions of one thread. Everything here runs on the thread that made the engine,
//! which the engine pins to the phone's big cores.

use std::collections::HashMap;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::rc::Rc;
use std::time::Instant;

use tinyasr::elsewhere::{Encoder, with_encoder};
use tinyasr::{Event, Models, Options, Session, Word};

struct Loaded {
    models: Models,
    load_ms: f64,
}

struct Node {
    // It borrows from `_loaded`, so it is declared, and therefore dropped, before it.
    session: Session<'static>,
    _loaded: Rc<Loaded>,
}

pub struct Engine {
    threads: usize,
    /// By the recognizer's path. They stay between sessions until `keep` leaves them out.
    models: HashMap<String, Rc<Loaded>>,
    nodes: HashMap<String, Node>,
}

impl Engine {
    /// Pins the calling thread; the library's own threads inherit that from it.
    #[allow(clippy::new_without_default)]
    pub fn new() -> Engine {
        Engine {
            threads: pin_to_big_cores().max(1),
            models: HashMap::new(),
            nodes: HashMap::new(),
        }
    }

    pub fn threads(&self) -> usize {
        self.threads
    }

    /// A new session for `node`, which replaces one it had. Returns how long its models took to load.
    pub fn open(
        &mut self,
        node: &str,
        asr: &str,
        vad: &str,
        lang: &str,
        known: &str,
    ) -> Result<f64, String> {
        self.nodes.remove(node);
        let loaded = match self.models.get(asr) {
            Some(loaded) => loaded.clone(),
            None => {
                let began = Instant::now();
                let mut models =
                    reported(|| Models::load_file(asr, vad))?.map_err(str::to_owned)?;
                models.set_threads(self.threads);
                let loaded = Rc::new(Loaded {
                    models,
                    load_ms: millis(began),
                });
                self.models.insert(asr.to_owned(), loaded.clone());
                loaded
            }
        };
        // SAFETY: the models are behind an `Rc` that the node holds for as long as its session,
        // nothing changes them once they are shared, and neither leaves this thread.
        let models: &'static Models = unsafe { &*std::ptr::from_ref(&loaded.models) };
        let session = reported(|| {
            let mut session = Session::new(models, lang, Options::default())?;
            if !known.trim().is_empty() {
                // The weights and score of the C API, which the WebAssembly build goes through.
                session.set_context(&[(known.trim(), 2.0), ("", 1.3), ("", 1.0)], 0.0);
            }
            Ok::<_, String>(session)
        })??;
        let load_ms = loaded.load_ms;
        self.nodes.insert(
            node.to_owned(),
            Node {
                session,
                _loaded: loaded,
            },
        );
        Ok(load_ms)
    }

    /// With an `encoder`, that one is asked first and the engine's own answers what it does not.
    pub fn push(
        &mut self,
        node: &str,
        samples: &[f32],
        encoder: Option<Encoder>,
    ) -> Result<Vec<Event>, String> {
        let open = self.nodes.get_mut(node).ok_or("no session for this node")?;
        let events = reported(|| through(encoder, || open.session.push(samples)));
        // What a panic left half done cannot be trusted with more sound.
        if events.is_err() {
            self.nodes.remove(node);
        }
        events
    }

    /// The last events, after which the session is gone.
    pub fn finish(&mut self, node: &str, encoder: Option<Encoder>) -> Result<Vec<Event>, String> {
        let mut open = self.nodes.remove(node).ok_or("no session for this node")?;
        reported(|| through(encoder, || open.session.finish()))
    }

    pub fn close(&mut self, node: &str) {
        self.nodes.remove(node);
    }

    /// Frees the models whose recognizer is not among `asr`; an open session holds on to its own.
    pub fn keep(&mut self, asr: &[&str]) {
        self.models.retain(|path, _| asr.contains(&path.as_str()));
    }
}

fn through<T>(encoder: Option<Encoder>, work: impl FnOnce() -> T) -> T {
    match encoder {
        Some(encoder) => with_encoder(encoder, work),
        None => work(),
    }
}

/// A panic of the library as an error, with what it said.
fn reported<T>(work: impl FnOnce() -> T) -> Result<T, String> {
    catch_unwind(AssertUnwindSafe(work)).map_err(|panic| {
        let said = panic
            .downcast_ref::<&str>()
            .copied()
            .or_else(|| panic.downcast_ref::<String>().map(String::as_str));
        format!("tinyasr stopped: {}", said.unwrap_or("unknown reason"))
    })
}

fn millis(since: Instant) -> f64 {
    since.elapsed().as_secs_f64() * 1000.0
}

/// As `tinyasr.h` advises: the cores whose capacity is at least nine tenths of the largest. Returns
/// how many there are, and 0 where nothing was pinned.
#[cfg(any(target_os = "linux", target_os = "android"))]
fn pin_to_big_cores() -> usize {
    const WORDS: usize = 16;
    unsafe extern "C" {
        fn sched_setaffinity(pid: i32, bytes: usize, mask: *const u64) -> i32;
    }
    let capacities: Vec<u32> = (0..WORDS * 64)
        .map_while(|cpu| {
            std::fs::read_to_string(format!("/sys/devices/system/cpu/cpu{cpu}/cpu_capacity")).ok()
        })
        .map(|text| text.trim().parse().unwrap_or(0))
        .collect();
    let largest = capacities.iter().copied().max().unwrap_or(0);
    let mut mask = [0u64; WORDS];
    let mut big = 0;
    for (cpu, &capacity) in capacities.iter().enumerate() {
        if largest > 0 && u64::from(capacity) * 10 >= u64::from(largest) * 9 {
            mask[cpu / 64] |= 1 << (cpu % 64);
            big += 1;
        }
    }
    // SAFETY: the mask is as long as the size given.
    let pinned = big > 0 && unsafe { sched_setaffinity(0, size_of_val(&mask), mask.as_ptr()) } == 0;
    // Android can refuse. Steps that several threads share would then wait for a little core.
    if pinned { big } else { 0 }
}

#[cfg(not(any(target_os = "linux", target_os = "android")))]
fn pin_to_big_cores() -> usize {
    0
}

/// One event as the library's C API writes it, which is what the studio reads.
pub fn event_json(event: &Event) -> String {
    match event {
        Event::Commit(words) => format!(r#"{{"type":"commit","words":{}}}"#, list(words)),
        Event::Replace(words) => format!(r#"{{"type":"replace","words":{}}}"#, list(words)),
        Event::Partial { open, tail } => format!(
            r#"{{"type":"partial","open":{},"tail":{}}}"#,
            list(open),
            list(tail)
        ),
        Event::Eou { at, p } => format!(
            r#"{{"type":"eou","at":{:.2},"p":{:.3}}}"#,
            finite(*at),
            finite(*p)
        ),
    }
}

fn list(words: &[Word]) -> String {
    let words: Vec<String> = words
        .iter()
        .map(|w| {
            format!(
                r#"{{"text":{},"start":{:.2},"end":{:.2}{}}}"#,
                quoted(&w.text),
                finite(w.start),
                finite(w.end),
                if w.join { r#","join":true"# } else { "" }
            )
        })
        .collect();
    format!("[{}]", words.join(","))
}

fn finite(v: f32) -> f32 {
    if v.is_finite() { v } else { 0.0 }
}

fn quoted(text: &str) -> String {
    let mut out = String::from('"');
    for c in text.chars() {
        match c {
            '"' | '\\' => out.extend(['\\', c]),
            c if c < ' ' => out.push_str(&format!("\\u{:04x}", u32::from(c))),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}
