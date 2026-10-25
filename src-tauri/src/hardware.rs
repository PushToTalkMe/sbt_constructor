//! What this device has for running a local model: processor, memory, graphics cards and their own memory.
//! Used only to suggest a model on the "Перевод" screen; nothing leaves the device.

use serde::Serialize;

#[derive(Serialize)]
pub struct Gpu {
  name: String,
  /// The card's own memory, bytes (integrated graphics report little or none).
  vram: u64,
  /// System memory the card may borrow, bytes.
  shared: u64,
}

#[derive(Serialize)]
pub struct Hardware {
  cpu: Option<String>,
  cores: usize,
  /// Installed memory, bytes.
  ram: Option<u64>,
  gpus: Vec<Gpu>,
  os: &'static str,
}

#[tauri::command]
pub fn hardware_info() -> Hardware {
  Hardware {
    cpu: cpu_name(),
    cores: std::thread::available_parallelism().map(|n| n.get()).unwrap_or(0),
    ram: total_memory(),
    gpus: graphics(),
    os: std::env::consts::OS,
  }
}

/// The processor's name from CPUID (x86), or from /proc/cpuinfo (Android, Linux).
fn cpu_name() -> Option<String> {
  #[cfg(target_arch = "x86_64")]
  {
    use std::arch::x86_64::__cpuid;
    // CPUID is available on every x86_64 processor; the brand leaves are checked first.
    if __cpuid(0x8000_0000).eax >= 0x8000_0004 {
      let mut bytes = Vec::with_capacity(48);
      for leaf in 0x8000_0002u32..=0x8000_0004 {
        let r = __cpuid(leaf);
        for v in [r.eax, r.ebx, r.ecx, r.edx] {
          bytes.extend_from_slice(&v.to_le_bytes());
        }
      }
      let name = String::from_utf8_lossy(&bytes).trim_matches(char::from(0)).trim().to_string();
      if !name.is_empty() {
        return Some(name);
      }
    }
  }
  let info = std::fs::read_to_string("/proc/cpuinfo").ok()?;
  info
    .lines()
    .find(|l| l.starts_with("model name") || l.starts_with("Hardware"))
    .and_then(|l| l.split(':').nth(1))
    .map(|s| s.trim().to_string())
}

#[cfg(windows)]
fn total_memory() -> Option<u64> {
  use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
  let mut status = MEMORYSTATUSEX { dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32, ..Default::default() };
  // SAFETY: the structure is initialised with its own size, as the function requires.
  unsafe { GlobalMemoryStatusEx(&mut status).ok()? };
  Some(status.ullTotalPhys)
}

#[cfg(not(windows))]
fn total_memory() -> Option<u64> {
  let info = std::fs::read_to_string("/proc/meminfo").ok()?;
  let kb: u64 = info.lines().find(|l| l.starts_with("MemTotal:"))?.split_whitespace().nth(1)?.parse().ok()?;
  Some(kb * 1024)
}

/// Graphics adapters with their memory, from DXGI (exact, unlike WMI which stops at 4 GB).
#[cfg(windows)]
fn graphics() -> Vec<Gpu> {
  use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, DXGI_ADAPTER_FLAG_SOFTWARE, IDXGIFactory1};
  let mut out: Vec<Gpu> = Vec::new();
  // SAFETY: plain DXGI enumeration; every call's result is checked.
  unsafe {
    let Ok(factory) = CreateDXGIFactory1::<IDXGIFactory1>() else { return out };
    let mut i = 0;
    while let Ok(adapter) = factory.EnumAdapters1(i) {
      i += 1;
      let Ok(desc) = adapter.GetDesc1() else { continue };
      if desc.Flags & (DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32) != 0 {
        continue; // "Microsoft Basic Render Driver"
      }
      let len = desc.Description.iter().position(|&c| c == 0).unwrap_or(desc.Description.len());
      let name = String::from_utf16_lossy(&desc.Description[..len]).trim().to_string();
      let vram = desc.DedicatedVideoMemory as u64;
      if out.iter().any(|g| g.name == name && g.vram == vram) {
        continue;
      }
      out.push(Gpu { name, vram, shared: desc.SharedSystemMemory as u64 });
    }
  }
  out
}

/// Elsewhere the page finds the card's name itself (WebGL); its memory comes from the list of known cards.
#[cfg(not(windows))]
fn graphics() -> Vec<Gpu> {
  Vec::new()
}
