use std::path::PathBuf;

fn main() {
    // Ensure pdfium.dll is copied beside the compiled binary in target/{debug,release}/
    // so running atenas.exe directly as a standalone executable finds it immediately.
    if let (Ok(manifest_dir), Ok(profile)) = (
        std::env::var("CARGO_MANIFEST_DIR"),
        std::env::var("PROFILE"),
    ) {
        let src = PathBuf::from(&manifest_dir).join("resources/pdfium.dll");
        if src.exists() {
            let target_dir = std::env::var("CARGO_TARGET_DIR")
                .map(PathBuf::from)
                .unwrap_or_else(|_| PathBuf::from(&manifest_dir).join("target"));
            let dst_dir = target_dir.join(&profile);
            let _ = std::fs::create_dir_all(&dst_dir);
            let dst = dst_dir.join("pdfium.dll");
            let should_copy = match (std::fs::metadata(&src), std::fs::metadata(&dst)) {
                (Ok(s), Ok(d)) => s.len() != d.len(),
                (Ok(_), Err(_)) => true,
                _ => false,
            };
            if should_copy {
                let _ = std::fs::copy(&src, &dst);
            }
        }
    }
    println!("cargo:rerun-if-changed=resources/pdfium.dll");
    tauri_build::build()
}
