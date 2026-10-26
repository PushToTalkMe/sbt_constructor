//! FFmpeg in the desktop app: finding it (the app's own copy or one installed in the system), installing it from
//! inside the app, reading a film's streams, running a conversion with progress and cancel, and the voice-band
//! loudness that timing by sound needs. Films never leave the device; the only download is FFmpeg itself.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager};

const USER_AGENT: &str = "SubConstructor/0.1 (offline subtitle translator)";
const EXE: &str = std::env::consts::EXE_SUFFIX;

/// Where FFmpeg can be downloaded from: a release build with a published checksum first, a GitHub mirror second.
const SOURCES: &[(&str, Option<&str>)] = &[
  (
    "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip",
    Some("https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip.sha256"),
  ),
  ("https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl-shared.zip", None),
];

// ---------------------------------------------------------------- processes

/// No console window flashes up for each FFmpeg run.
fn command(program: &Path, background: bool) -> Command {
  let mut cmd = Command::new(program);
  #[cfg(windows)]
  {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
    // A long conversion yields to whatever the user is doing meanwhile.
    cmd.creation_flags(CREATE_NO_WINDOW | if background { BELOW_NORMAL_PRIORITY_CLASS } else { 0 });
  }
  #[cfg(not(windows))]
  let _ = background;
  cmd.stdin(Stdio::null());
  cmd
}

/// A Windows job object that ends FFmpeg together with the app, even when the app is killed or crashes
/// (children otherwise go on running on their own). The handle stays open for the app's lifetime.
#[cfg(windows)]
fn app_job() -> Option<isize> {
  static JOB: OnceLock<Option<isize>> = OnceLock::new();
  *JOB.get_or_init(|| unsafe {
    use windows::Win32::System::JobObjects::{
      CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
      SetInformationJobObject,
    };
    let job = CreateJobObjectW(None, windows::core::PCWSTR::null()).ok()?;
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    SetInformationJobObject(
      job,
      JobObjectExtendedLimitInformation,
      &limits as *const _ as *const std::ffi::c_void,
      std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
    )
    .ok()?;
    Some(job.0 as isize)
  })
}

fn bind_to_app(child: &Child) {
  #[cfg(windows)]
  unsafe {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{Foundation::HANDLE, System::JobObjects::AssignProcessToJobObject};
    if let Some(job) = app_job() {
      let _ = AssignProcessToJobObject(HANDLE(job as *mut std::ffi::c_void), HANDLE(child.as_raw_handle()));
    }
  }
  #[cfg(not(windows))]
  let _ = child;
}

/// Leftovers of jobs cut short last time (the app was killed): their unfinished films and helper folders.
pub fn clean_stale_jobs(app: &AppHandle) {
  let Ok(cache) = app.path().app_cache_dir() else { return };
  let Ok(entries) = std::fs::read_dir(cache.join("jobs")) else { return };
  for entry in entries.flatten() {
    if let Ok(part) = std::fs::read_to_string(entry.path().join("part.txt")) {
      let _ = std::fs::remove_file(part.trim());
    }
    let _ = std::fs::remove_dir_all(entry.path());
  }
}

/// Children by the id the page gave them, so "Отменить" can stop them.
fn children() -> &'static Mutex<HashMap<u32, Arc<Mutex<Child>>>> {
  static MAP: OnceLock<Mutex<HashMap<u32, Arc<Mutex<Child>>>>> = OnceLock::new();
  MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

fn cancelled() -> &'static Mutex<std::collections::HashSet<u32>> {
  static SET: OnceLock<Mutex<std::collections::HashSet<u32>>> = OnceLock::new();
  SET.get_or_init(|| Mutex::new(Default::default()))
}

#[tauri::command]
pub fn video_cancel(id: u32) {
  cancelled().lock().unwrap().insert(id);
  if let Some(child) = children().lock().unwrap().get(&id) {
    let _ = child.lock().unwrap().kill();
  }
}

fn is_cancelled(id: u32) -> bool {
  cancelled().lock().unwrap().contains(&id)
}

/// Unfinished output files by job, removed if the app closes mid-job.
fn parts() -> &'static Mutex<HashMap<u32, String>> {
  static MAP: OnceLock<Mutex<HashMap<u32, String>>> = OnceLock::new();
  MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

/// The app is closing: FFmpeg must not keep running on its own, and half-written films go.
pub fn stop_all() {
  let running: Vec<(u32, Arc<Mutex<Child>>)> = children().lock().unwrap().iter().map(|(k, v)| (*k, v.clone())).collect();
  for (id, child) in running {
    cancelled().lock().unwrap().insert(id);
    let mut child = child.lock().unwrap();
    let _ = child.kill();
    let _ = child.wait();
  }
  for part in parts().lock().unwrap().drain().map(|(_, p)| p) {
    let _ = std::fs::remove_file(part);
  }
}

// ---------------------------------------------------------------- finding FFmpeg

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct ToolsStatus {
  found: bool,
  /// "app" — installed by this app; "system" — found on PATH.
  source: Option<String>,
  ffmpeg: Option<String>,
  ffprobe: Option<String>,
  version: Option<String>,
  /// Text subtitles can be drawn into the picture (libass).
  subtitles: bool,
  /// HDR films can be turned into ordinary colours (zscale + tonemap).
  tonemap: bool,
  /// Video encoders that really work on this device: "nvenc", "qsv", "amf", "x264".
  encoders: Vec<String>,
  /// The app can download and install FFmpeg here (64-bit Windows).
  can_install: bool,
  install_dir: String,
}

fn status_cache() -> &'static Mutex<Option<ToolsStatus>> {
  static CACHE: OnceLock<Mutex<Option<ToolsStatus>>> = OnceLock::new();
  CACHE.get_or_init(|| Mutex::new(None))
}

fn install_dir(app: &AppHandle) -> Result<PathBuf, String> {
  Ok(app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("ffmpeg"))
}

fn on_path(name: &str) -> Option<PathBuf> {
  let paths = std::env::var_os("PATH")?;
  std::env::split_paths(&paths).map(|dir| dir.join(format!("{name}{EXE}"))).find(|p| p.is_file())
}

/// The app's own copy first (known to have everything), then one installed in the system.
fn locate(app: &AppHandle) -> Option<(String, PathBuf, PathBuf)> {
  if let Ok(dir) = install_dir(app) {
    let bin = dir.join("bin");
    let (ffmpeg, ffprobe) = (bin.join(format!("ffmpeg{EXE}")), bin.join(format!("ffprobe{EXE}")));
    if ffmpeg.is_file() && ffprobe.is_file() {
      return Some(("app".into(), ffmpeg, ffprobe));
    }
  }
  let ffmpeg = on_path("ffmpeg")?;
  let beside = ffmpeg.with_file_name(format!("ffprobe{EXE}"));
  let ffprobe = if beside.is_file() { beside } else { on_path("ffprobe")? };
  Some(("system".into(), ffmpeg, ffprobe))
}

fn output_text(program: &Path, args: &[&str]) -> Option<String> {
  let out = command(program, false).args(args).stderr(Stdio::null()).output().ok()?;
  out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// Encodes half a second of a black picture: the list of encoders says what was built in, not what the
/// graphics card and its driver can actually do.
fn encoder_works(ffmpeg: &Path, encoder: &str) -> bool {
  command(ffmpeg, false)
    .args(["-hide_banner", "-v", "error", "-f", "lavfi", "-i", "color=c=black:s=640x360:r=24:d=0.5", "-c:v", encoder, "-f", "null", "-"])
    .stdout(Stdio::null())
    .stderr(Stdio::null())
    .status()
    .map(|s| s.success())
    .unwrap_or(false)
}

fn check(app: &AppHandle) -> ToolsStatus {
  let mut status = ToolsStatus {
    can_install: cfg!(all(windows, target_arch = "x86_64")),
    install_dir: install_dir(app).map(|d| d.display().to_string()).unwrap_or_default(),
    ..Default::default()
  };
  let Some((source, ffmpeg, ffprobe)) = locate(app) else { return status };
  let Some(version) = output_text(&ffmpeg, &["-hide_banner", "-version"]) else { return status };
  let filters = output_text(&ffmpeg, &["-hide_banner", "-filters"]).unwrap_or_default();
  let has_filter = |name: &str| filters.lines().any(|l| l.split_whitespace().nth(1) == Some(name));
  let listed = output_text(&ffmpeg, &["-hide_banner", "-encoders"]).unwrap_or_default();
  let candidates: Vec<(&str, &str)> = [("nvenc", "h264_nvenc"), ("qsv", "h264_qsv"), ("amf", "h264_amf"), ("x264", "libx264")]
    .into_iter()
    .filter(|(_, enc)| listed.lines().any(|l| l.split_whitespace().nth(1) == Some(*enc)))
    .collect();
  let encoders: Vec<String> = std::thread::scope(|scope| {
    let handles: Vec<_> = candidates
      .iter()
      .map(|(key, enc)| {
        let ffmpeg = &ffmpeg;
        scope.spawn(move || encoder_works(ffmpeg, enc).then(|| key.to_string()))
      })
      .collect();
    handles.into_iter().filter_map(|h| h.join().ok().flatten()).collect()
  });
  status.found = true;
  status.source = Some(source);
  status.version = version.lines().next().and_then(|l| l.split_whitespace().nth(2)).map(str::to_string);
  status.subtitles = has_filter("subtitles");
  status.tonemap = has_filter("zscale") && has_filter("tonemap");
  status.encoders = encoders;
  status.ffmpeg = Some(ffmpeg.display().to_string());
  status.ffprobe = Some(ffprobe.display().to_string());
  status
}

/// What FFmpeg this device has. Checked once; `refresh` checks again (after an install, or on request).
#[tauri::command]
pub async fn video_tools(app: AppHandle, refresh: bool) -> Result<ToolsStatus, String> {
  if !refresh {
    if let Some(s) = status_cache().lock().unwrap().clone() {
      return Ok(s);
    }
  }
  let app2 = app.clone();
  let status = tauri::async_runtime::spawn_blocking(move || check(&app2)).await.map_err(|e| e.to_string())?;
  *status_cache().lock().unwrap() = Some(status.clone());
  Ok(status)
}

fn tools(app: &AppHandle) -> Result<(PathBuf, PathBuf), String> {
  let cached = status_cache().lock().unwrap().clone();
  let status = match cached {
    Some(s) => s,
    None => {
      let s = check(app);
      *status_cache().lock().unwrap() = Some(s.clone());
      s
    }
  };
  match (status.ffmpeg, status.ffprobe) {
    (Some(a), Some(b)) => Ok((PathBuf::from(a), PathBuf::from(b))),
    _ => Err("ffmpeg-missing".into()),
  }
}

// ---------------------------------------------------------------- installing FFmpeg

#[derive(Serialize, Clone)]
struct InstallProgress {
  stage: &'static str,
  done: u64,
  total: u64,
}

static INSTALL_CANCEL: AtomicBool = AtomicBool::new(false);

#[tauri::command]
pub fn video_tools_install_cancel() {
  INSTALL_CANCEL.store(true, Ordering::SeqCst);
}

/// A GET that tries again a couple of times when the server is briefly unavailable (5xx) or the connection drops.
async fn get(client: &tauri_plugin_http::reqwest::Client, url: &str) -> Result<tauri_plugin_http::reqwest::Response, String> {
  let mut attempt = 0;
  loop {
    attempt += 1;
    let result = client.get(url).send().await.and_then(|r| r.error_for_status());
    match result {
      Ok(r) => return Ok(r),
      Err(e) if attempt < 3 && (e.is_connect() || e.is_timeout() || e.status().is_some_and(|s| s.is_server_error())) => {
        log::warn!("{url}: {e} — trying again");
        tokio::time::sleep(std::time::Duration::from_secs(2 * attempt)).await;
      }
      Err(e) => return Err(e.to_string()),
    }
  }
}

async fn download(app: &AppHandle, url: &str, sha_url: Option<&str>, to: &Path) -> Result<(), String> {
  let client = tauri_plugin_http::reqwest::Client::builder().user_agent(USER_AGENT).build().map_err(|e| e.to_string())?;
  let expected = match sha_url {
    Some(u) => {
      let text = get(&client, u).await?.text().await.map_err(|e| e.to_string())?;
      let hex: String = text.chars().take_while(|c| c.is_ascii_hexdigit()).collect();
      (hex.len() == 64).then(|| hex.to_ascii_lowercase())
    }
    None => None,
  };
  let mut response = get(&client, url).await?;
  let total = response.content_length().unwrap_or(0);
  let mut file = std::fs::File::create(to).map_err(|e| e.to_string())?;
  let mut hasher = Sha256::new();
  let (mut done, mut reported) = (0u64, 0u64);
  while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
    if INSTALL_CANCEL.load(Ordering::SeqCst) {
      return Err("cancelled".into());
    }
    file.write_all(&chunk).map_err(|e| e.to_string())?;
    hasher.update(&chunk);
    done += chunk.len() as u64;
    if done - reported >= 512 * 1024 || done == total {
      reported = done;
      let _ = app.emit("video-tools-install", InstallProgress { stage: "download", done, total });
    }
  }
  file.flush().map_err(|e| e.to_string())?;
  if let Some(want) = expected {
    let got = format!("{:x}", hasher.finalize());
    if got != want {
      return Err("checksum".into());
    }
  }
  Ok(())
}

/// Takes the programs and their libraries out of the archive's "bin" folder (the viewer, ffplay, is not needed).
fn unpack(app: &AppHandle, archive: &Path, to: &Path) -> Result<(), String> {
  let file = std::fs::File::open(archive).map_err(|e| e.to_string())?;
  let mut zip = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
  std::fs::create_dir_all(to).map_err(|e| e.to_string())?;
  let total = zip.len() as u64;
  let mut found = false;
  for i in 0..zip.len() {
    if INSTALL_CANCEL.load(Ordering::SeqCst) {
      return Err("cancelled".into());
    }
    let mut entry = zip.by_index(i).map_err(|e| e.to_string())?;
    let Some(path) = entry.enclosed_name() else { continue };
    let in_bin = path.parent().and_then(|p| p.file_name()).is_some_and(|n| n == "bin");
    let name = path.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    let wanted = name.ends_with(".exe") || name.ends_with(".dll");
    if !entry.is_file() || !in_bin || !wanted || name.starts_with("ffplay") {
      continue;
    }
    found |= name == format!("ffmpeg{EXE}");
    let mut out = std::fs::File::create(to.join(&name)).map_err(|e| e.to_string())?;
    std::io::copy(&mut entry, &mut out).map_err(|e| e.to_string())?;
    let _ = app.emit("video-tools-install", InstallProgress { stage: "unpack", done: i as u64 + 1, total });
  }
  if found { Ok(()) } else { Err("archive".into()) }
}

/// Downloads FFmpeg into the app's own folder (nothing else in the system changes) and checks that it runs.
#[tauri::command]
pub async fn video_tools_install(app: AppHandle) -> Result<ToolsStatus, String> {
  if !cfg!(all(windows, target_arch = "x86_64")) {
    return Err("unsupported".into());
  }
  INSTALL_CANCEL.store(false, Ordering::SeqCst);
  let dir = install_dir(&app)?;
  std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
  let archive = dir.join("download.zip");
  let mut last_error = String::new();
  for (url, sha) in SOURCES {
    match download(&app, url, *sha, &archive).await {
      Ok(()) => {
        last_error.clear();
        break;
      }
      Err(e) if e == "cancelled" => {
        let _ = std::fs::remove_file(&archive);
        return Err(e);
      }
      Err(e) => {
        log::warn!("FFmpeg download from {url} failed: {e}");
        last_error = format!("{url}: {e}");
      }
    }
  }
  if !last_error.is_empty() {
    let _ = std::fs::remove_file(&archive);
    return Err(format!("download: {last_error}"));
  }
  let (staging, bin) = (dir.join("bin.new"), dir.join("bin"));
  let _ = std::fs::remove_dir_all(&staging);
  let app2 = app.clone();
  let (archive2, staging2) = (archive.clone(), staging.clone());
  let unpacked = tauri::async_runtime::spawn_blocking(move || unpack(&app2, &archive2, &staging2)).await.map_err(|e| e.to_string())?;
  let _ = std::fs::remove_file(&archive);
  if let Err(e) = unpacked {
    let _ = std::fs::remove_dir_all(&staging);
    return Err(e);
  }
  let _ = app.emit("video-tools-install", InstallProgress { stage: "check", done: 0, total: 0 });
  if bin.exists() {
    std::fs::remove_dir_all(&bin).map_err(|e| format!("busy: {e}"))?;
  }
  std::fs::rename(&staging, &bin).map_err(|e| e.to_string())?;
  let status = video_tools(app, true).await?;
  if status.source.as_deref() != Some("app") {
    return Err("broken".into());
  }
  Ok(status)
}

/// Removes the app's own copy of FFmpeg.
#[tauri::command]
pub async fn video_tools_remove(app: AppHandle) -> Result<ToolsStatus, String> {
  let dir = install_dir(&app)?;
  if dir.exists() {
    std::fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
  }
  video_tools(app, true).await
}

// ---------------------------------------------------------------- reading a film

/// The film's streams as ffprobe describes them (JSON); the page picks what it needs.
#[tauri::command]
pub async fn video_probe(app: AppHandle, path: String) -> Result<String, String> {
  let (_, ffprobe) = tools(&app)?;
  tauri::async_runtime::spawn_blocking(move || {
    let out = command(&ffprobe, false)
      .args(["-v", "error", "-print_format", "json", "-show_format", "-show_streams"])
      .arg(&path)
      .output()
      .map_err(|e| e.to_string())?;
    if out.status.success() {
      Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
      Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
  })
  .await
  .map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------- converting

#[derive(Deserialize)]
pub struct JobFile {
  name: String,
  text: String,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct JobEvent {
  id: u32,
  /// "progress" or "done".
  kind: &'static str,
  /// Seconds of the film written so far.
  time: f64,
  fps: f64,
  speed: f64,
  size: u64,
  ok: bool,
  error: Option<String>,
}

/// Runs FFmpeg with `args` (input, filters, encoders, "-f mp4") writing into `output`. Helper files (the subtitles)
/// are written into a fresh folder that is FFmpeg's working folder, so filters refer to them by bare names.
/// The film is written as "<output>.part" and renamed when complete: a stopped job leaves no half file behind.
#[tauri::command]
pub async fn video_run(app: AppHandle, id: u32, args: Vec<String>, files: Vec<JobFile>, output: String) -> Result<(), String> {
  let (ffmpeg, _) = tools(&app)?;
  let work = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("jobs").join(id.to_string());
  let _ = std::fs::remove_dir_all(&work);
  std::fs::create_dir_all(&work).map_err(|e| e.to_string())?;
  for f in &files {
    if f.name.contains(['/', '\\']) || f.name.starts_with('.') {
      return Err("bad file name".into());
    }
    std::fs::write(work.join(&f.name), f.text.as_bytes()).map_err(|e| e.to_string())?;
  }
  let part = format!("{output}.part");
  // Remembered on disk: if the app is killed mid-job, the next start removes the unfinished film.
  std::fs::write(work.join("part.txt"), &part).map_err(|e| e.to_string())?;
  cancelled().lock().unwrap().remove(&id);
  let mut child = command(&ffmpeg, true)
    .current_dir(&work)
    .args(["-hide_banner", "-nostdin", "-y", "-nostats", "-loglevel", "error", "-progress", "pipe:1"])
    .args(&args)
    .arg(&part)
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .spawn()
    .map_err(|e| e.to_string())?;
  bind_to_app(&child);
  let stdout = child.stdout.take().unwrap();
  let stderr = child.stderr.take().unwrap();
  let child = Arc::new(Mutex::new(child));
  children().lock().unwrap().insert(id, child.clone());
  parts().lock().unwrap().insert(id, part.clone());

  // Errors: the last lines are enough to say what went wrong.
  let errors = std::thread::spawn(move || {
    let mut tail: Vec<String> = Vec::new();
    for line in BufReader::new(stderr).lines().map_while(Result::ok) {
      if !line.trim().is_empty() {
        tail.push(line);
        if tail.len() > 12 {
          tail.remove(0);
        }
      }
    }
    tail.join("\n")
  });

  std::thread::spawn(move || {
    let mut ev = JobEvent { id, kind: "progress", ..Default::default() };
    for line in BufReader::new(stdout).lines().map_while(Result::ok) {
      let Some((key, value)) = line.split_once('=') else { continue };
      let value = value.trim();
      match key {
        "out_time_us" => ev.time = value.parse::<f64>().map(|us| us / 1e6).unwrap_or(ev.time),
        "fps" => ev.fps = value.parse().unwrap_or(ev.fps),
        "speed" => ev.speed = value.trim_end_matches('x').parse().unwrap_or(ev.speed),
        "total_size" => ev.size = value.parse().unwrap_or(ev.size),
        "progress" => {
          let _ = app.emit("video-job", ev.clone());
        }
        _ => {}
      }
    }
    let status = child.lock().unwrap().wait();
    children().lock().unwrap().remove(&id);
    parts().lock().unwrap().remove(&id);
    let stopped = is_cancelled(id);
    cancelled().lock().unwrap().remove(&id);
    let error_text = errors.join().unwrap_or_default();
    let ok = !stopped && status.map(|s| s.success()).unwrap_or(false);
    let error = if ok {
      std::fs::rename(&part, &output).err().map(|e| e.to_string())
    } else {
      let _ = std::fs::remove_file(&part);
      Some(if stopped { "cancelled".to_string() } else if error_text.is_empty() { "ffmpeg failed".to_string() } else { error_text })
    };
    let _ = std::fs::remove_dir_all(&work);
    let _ = app.emit("video-job", JobEvent { id, kind: "done", ok: error.is_none(), error, ..ev });
  });
  Ok(())
}

// ---------------------------------------------------------------- loudness of speech, for timing by sound

#[derive(Serialize, Clone)]
struct LevelsProgress {
  id: u32,
  done: f64,
  total: f64,
}

/// Mean square of the voice band (300–3000 Hz, the same filters as in the page) per 20 ms, for each requested
/// part of one sound track. FFmpeg decodes any codec (E-AC-3, DTS, TrueHD…) — the browser cannot.
/// The answer is binary: for each part a u32 count, then that many f32 values.
#[tauri::command]
pub async fn video_audio_levels(
  app: AppHandle,
  id: u32,
  path: String,
  stream: u32,
  ranges: Vec<(f64, f64)>,
  centre: bool,
) -> Result<tauri::ipc::Response, String> {
  let (ffmpeg, _) = tools(&app)?;
  cancelled().lock().unwrap().remove(&id);
  let result = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
    let total: f64 = ranges.iter().map(|r| r.1).sum();
    let mut done = 0.0;
    let mut out: Vec<u8> = Vec::new();
    let filter = format!("{}aresample=8000,highpass=f=300,lowpass=f=3000", if centre { "pan=mono|c0=FC," } else { "" });
    for &(start, length) in &ranges {
      let mut cmd = command(&ffmpeg, false);
      cmd.args(["-hide_banner", "-nostdin", "-v", "error"]);
      if start > 0.0 {
        cmd.args(["-ss", &format!("{start:.3}")]);
      }
      cmd.args(["-t", &format!("{length:.3}"), "-i"]).arg(&path);
      cmd.args(["-map", &format!("0:a:{stream}"), "-vn", "-sn", "-dn", "-af", &filter, "-ac", "1", "-ar", "8000", "-f", "f32le", "-"]);
      let mut child = cmd.stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| e.to_string())?;
      bind_to_app(&child);
      let mut stdout = child.stdout.take().unwrap();
      let mut stderr = child.stderr.take().unwrap();
      let errors = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = stderr.read_to_string(&mut s);
        s
      });
      let child = Arc::new(Mutex::new(child));
      children().lock().unwrap().insert(id, child.clone());

      const PER_FRAME: usize = 160; // 20 ms at 8 kHz
      let mut energies: Vec<f32> = Vec::with_capacity((length * 50.0) as usize + 2);
      let (mut acc, mut n) = (0f64, 0usize);
      let mut buf = vec![0u8; 64 * 1024];
      let mut carry: Vec<u8> = Vec::new();
      let mut samples = 0usize;
      loop {
        let got = stdout.read(&mut buf).map_err(|e| e.to_string())?;
        if got == 0 {
          break;
        }
        carry.extend_from_slice(&buf[..got]);
        let whole = carry.len() / 4 * 4;
        for chunk in carry[..whole].chunks_exact(4) {
          let x = f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]) as f64;
          acc += x * x;
          n += 1;
          if n == PER_FRAME {
            energies.push((acc / n as f64) as f32);
            acc = 0.0;
            n = 0;
          }
        }
        carry.drain(..whole);
        samples += whole / 4;
        let now = done + samples as f64 / 8000.0;
        if samples % (8000 * 30) < whole / 4 {
          let _ = app.emit("video-levels", LevelsProgress { id, done: now.min(total), total });
        }
      }
      if n > 0 {
        energies.push((acc / n as f64) as f32);
      }
      let status = child.lock().unwrap().wait();
      children().lock().unwrap().remove(&id);
      let error_text = errors.join().unwrap_or_default();
      if is_cancelled(id) {
        cancelled().lock().unwrap().remove(&id);
        return Err("cancelled".into());
      }
      if !status.map(|s| s.success()).unwrap_or(false) {
        return Err(if error_text.trim().is_empty() { "ffmpeg failed".into() } else { error_text.trim().to_string() });
      }
      out.extend_from_slice(&(energies.len() as u32).to_le_bytes());
      for e in energies {
        out.extend_from_slice(&e.to_le_bytes());
      }
      done += length;
      let _ = app.emit("video-levels", LevelsProgress { id, done: done.min(total), total });
    }
    Ok(out)
  })
  .await
  .map_err(|e| e.to_string())??;
  Ok(tauri::ipc::Response::new(result))
}

// ---------------------------------------------------------------- around the output file

/// Free bytes on the disk that holds `path` (or its folder).
#[tauri::command]
pub fn video_free_space(path: String) -> Option<u64> {
  #[cfg(windows)]
  {
    use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    use windows::core::HSTRING;
    let dir = Path::new(&path).parent().map(Path::to_path_buf).unwrap_or_else(|| PathBuf::from(&path));
    let mut free = 0u64;
    unsafe { GetDiskFreeSpaceExW(&HSTRING::from(dir.as_os_str()), Some(&mut free as *mut u64), None, None) }.ok()?;
    Some(free)
  }
  #[cfg(not(windows))]
  {
    let _ = path;
    None
  }
}

/// Opens the folder with the file selected.
#[tauri::command]
pub fn video_reveal(path: String) -> Result<(), String> {
  #[cfg(windows)]
  {
    use std::os::windows::process::CommandExt;
    // Explorer reads its own command line: the path must be quoted after "/select,", not the whole argument.
    Command::new("explorer").raw_arg(format!("/select,\"{path}\"")).spawn().map_err(|e| e.to_string())?;
    Ok(())
  }
  #[cfg(not(windows))]
  {
    let dir = Path::new(&path).parent().unwrap_or(Path::new("/")).to_path_buf();
    Command::new(if cfg!(target_os = "macos") { "open" } else { "xdg-open" }).arg(dir).spawn().map_err(|e| e.to_string())?;
    Ok(())
  }
}

/// Size of a file, to compare the film chosen for a job with the one being watched.
#[tauri::command]
pub fn video_file_size(path: String) -> Option<u64> {
  std::fs::metadata(path).ok().map(|m| m.len())
}
