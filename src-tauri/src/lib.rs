mod hardware;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    // Model servers are called from Rust, so browser CORS rules do not apply (src/platform/http.ts).
    .plugin(tauri_plugin_http::init())
    // "Save as" / "Choose folder" and writing the chosen files (src/platform/files.ts).
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_fs::init())
    // Processor, memory and graphics cards for the model advice (src/platform/hardware.ts).
    .invoke_handler(tauri::generate_handler![hardware::hardware_info])
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}
