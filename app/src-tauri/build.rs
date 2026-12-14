fn main() {
    // Rerun the embedding step even when only UI assets or runtime extensions changed.
    println!("cargo:rerun-if-changed=../ui/dist");
    println!("cargo:rerun-if-changed=../pi-host");
    tauri_build::build()
}
