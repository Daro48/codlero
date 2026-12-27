fn main() {
    // Sonst merkt der Build nicht, wenn sich nur das App-Symbol ändert.
    println!("cargo:rerun-if-changed=icons");
    tauri_build::build()
}
