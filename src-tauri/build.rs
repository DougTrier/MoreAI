fn main() {
    // Increase the main thread stack size on Windows to 16 MB.
    // The default MSVC stack (1 MB) can overflow with a large Tauri invoke_handler
    // dispatch function in debug builds.
    #[cfg(target_os = "windows")]
    {
        println!("cargo:rustc-link-arg=/STACK:16777216");
    }

    tauri_build::build()
}
