fn main() {
    println!("cargo::rerun-if-changed=build.rs");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android") {
        // Phones with 16 KB memory pages load nothing aligned to less.
        println!("cargo::rustc-link-arg=-Wl,-z,max-page-size=16384");
    }
}
