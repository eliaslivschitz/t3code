//! Not part of tinyasr: T3Code's addition, see `vendor/ORIGIN.md`. Lets the host compute the Zapformer encoder on
//! another processor of the phone.

use std::boxed::Box;
use std::cell::RefCell;
use std::vec;
use std::vec::Vec;

/// Given the features (frames x 80), whether this is the live pass, and where the answer goes (frames x 512). `false`:
/// it has no answer, and the library computes this one itself.
pub type Encoder = Box<dyn FnMut(&[f32], bool, &mut [f32]) -> bool>;

std::thread_local! {
    static ENCODER: RefCell<Option<Encoder>> = const { RefCell::new(None) };
}

/// Runs `work` with `encoder` in place of the library's own, on this thread.
pub fn with_encoder<T>(encoder: Encoder, work: impl FnOnce() -> T) -> T {
    struct Leave;
    impl Drop for Leave {
        fn drop(&mut self) {
            ENCODER.with_borrow_mut(Option::take);
        }
    }
    ENCODER.with_borrow_mut(|e| *e = Some(encoder));
    let _leave = Leave;
    work()
}

/// The encoder is stateless, so the host can stop answering at any call.
pub(crate) fn encode(feats: &[f32], t: usize, chunk: usize, left: usize, d0: usize, out_ds: usize) -> Option<(Vec<f32>, usize)> {
    let live = match (chunk, left) {
        (0, _) => false,
        (16, 128) => true, // the one streaming window that the host's model is made for
        _ => return None,
    };
    if t < 9 || (d0, out_ds) != (256, 2) {
        return None;
    }
    ENCODER.with_borrow_mut(|encoder| {
        let te = ((t - 7) / 2).div_ceil(out_ds);
        let mut out = vec![0.0; te * d0 * out_ds];
        encoder.as_mut()?(&feats[..t * 80], live, &mut out).then_some((out, te))
    })
}
