//! `bench <asr.tzf> <vad.onnx> <audio.f32> <lang> <live|whole> [known words]`: pushes a recording
//! (raw float32, mono, 16 kHz) through the engine that the app uses and prints what it says.

use std::process::ExitCode;
use std::time::{Duration, Instant};

use t3tinyasr::{Engine, event_json};

const RATE: usize = 16_000;
/// 320 ms of sound.
const BLOCK: usize = 5_120;

fn main() -> ExitCode {
    match run(&std::env::args().skip(1).collect::<Vec<_>>()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(why) => {
            eprintln!("{why}");
            ExitCode::FAILURE
        }
    }
}

fn run(args: &[String]) -> Result<(), String> {
    let [asr, vad, audio, lang, mode, known @ ..] = args else {
        return Err(
            "bench <asr.tzf> <vad.onnx> <audio.f32> <lang> <live|whole> [known words]".to_owned(),
        );
    };
    let live = match mode.as_str() {
        "live" => true,
        "whole" => false,
        _ => return Err(format!("{mode}: use live or whole")),
    };
    let samples: Vec<f32> = std::fs::read(audio)
        .map_err(|e| format!("{audio}: {e}"))?
        .as_chunks::<4>()
        .0
        .iter()
        .map(|b| f32::from_le_bytes(*b))
        .collect();

    let mut engine = Engine::new();
    let began = Instant::now();
    engine.open("bench", asr, vad, lang, &known.join(" "))?;
    let load = began.elapsed();

    let (mut work, mut worst) = (Duration::ZERO, Duration::ZERO);
    let start = Instant::now();
    for (i, block) in samples.chunks(BLOCK).enumerate() {
        if live {
            // A block can be given only once all of it was said.
            let said = Duration::from_secs_f64((i * BLOCK + block.len()) as f64 / RATE as f64);
            std::thread::sleep(said.saturating_sub(start.elapsed()));
        }
        let began = Instant::now();
        let events = engine.push("bench", block, None)?;
        let took = began.elapsed();
        work += took;
        worst = worst.max(took);
        events.iter().for_each(|e| println!("{}", event_json(e)));
    }
    let began = Instant::now();
    let events = engine.finish("bench", None)?;
    work += began.elapsed();
    events.iter().for_each(|e| println!("{}", event_json(e)));

    println!(
        r#"{{"loadMs":{:.0},"audioMs":{:.0},"workMs":{:.0},"worstPushMs":{:.0},"threads":{}}}"#,
        load.as_secs_f64() * 1000.0,
        samples.len() as f64 * 1000.0 / RATE as f64,
        work.as_secs_f64() * 1000.0,
        worst.as_secs_f64() * 1000.0,
        engine.threads(),
    );
    Ok(())
}
