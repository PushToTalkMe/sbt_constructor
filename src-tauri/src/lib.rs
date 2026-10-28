mod hardware;
mod video;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    // Model servers are called from Rust, so browser CORS rules do not apply (src/platform/http.ts).
    .plugin(tauri_plugin_http::init())
    // "Save as" / "Choose folder" and writing the chosen files (src/platform/files.ts).
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_fs::init())
    // Processor, memory and graphics cards for the model advice (src/platform/hardware.ts);
    // FFmpeg: install, read films, burn subtitles, loudness for timing by sound (src/platform/videoTools.ts).
    .invoke_handler(tauri::generate_handler![
      hardware::hardware_info,
      video::video_tools,
      video::video_tools_install,
      video::video_tools_install_cancel,
      video::video_tools_remove,
      video::video_probe,
      video::video_run,
      video::video_sample,
      video::video_cancel,
      video::video_audio_levels,
      video::video_free_space,
      video::video_reveal,
      video::video_file_size
    ])
    .setup(|app| {
      // Unfinished films of jobs cut short last time (the app was killed mid-way).
      video::clean_stale_jobs(app.handle());
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .build(tauri::generate_context!())
    .expect("error while building tauri application")
    .run(|_app, event| {
      // A film being written must not go on in the background after the window is closed.
      if let tauri::RunEvent::Exit = event {
        video::stop_all();
      }
    });
}
