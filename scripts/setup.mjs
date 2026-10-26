// Prepares a fresh copy of the source code for building: Rust (Tauri builds the app's native part with it),
// the C++ build tools Rust needs on Windows, the npm packages; with --android also Rust's Android targets.
// Safe to run again: whatever is installed already is left alone.
//
// Usage:
//   npm run setup                    — the web version and the desktop app
//   npm run setup -- --android       — also Rust's targets for Android (JDK, SDK, NDK are only checked)
//   npm run setup -- --yes           — answer "yes" to questions (e.g. the C++ build tools)
//   npm run setup -- --check         — only report, install nothing
//   npm run setup -- --no-modify-path — install Rust without adding it to the user's PATH
//
// The Tauri commands (npm run tauri, windows:build, android:*) call ensure() from here first, so building from a
// fresh clone installs Rust on its own.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WIN = process.platform === 'win32';
/** Vite 8 needs Node 20.19+ or 22.12+. */
const NODE_MIN = [[20, 19], [22, 12]];
const RUST_MIN = /rust-version\s*=\s*"([\d.]+)"/.exec(fs.readFileSync(path.join(ROOT, 'src-tauri', 'Cargo.toml'), 'utf8'))?.[1] ?? '1.80';
const ANDROID_TARGETS = ['aarch64-linux-android', 'armv7-linux-androideabi', 'i686-linux-android', 'x86_64-linux-android'];
const USER_AGENT = 'SubConstructor-setup/0.1';

const ok = (m) => console.log(`  ✔ ${m}`);
const info = (m) => console.log(`  • ${m}`);
const warn = (m) => console.log(`  ! ${m}`);
const bad = (m) => console.log(`  ✖ ${m}`);

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, ...opts });
  return { ok: res.status === 0, out: `${res.stdout ?? ''}${res.stderr ?? ''}`.trim(), status: res.status };
}
const loud = (cmd, args, opts = {}) => spawnSync(cmd, args, { stdio: 'inherit', windowsHide: true, ...opts }).status === 0;

const newer = (a, b) => {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return true;
};

async function askYes(question, o) {
  if (o.yes) return true;
  if (!process.stdin.isTTY) return false;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`  ? ${question} [y/N] `);
  rl.close();
  return /^(y|yes|д|да)$/i.test(answer.trim());
}

async function download(url, to) {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, redirect: 'follow' });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, bytes);
  return bytes;
}

// ---------------------------------------------------------------- Node

function checkNode() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  // 20.19+ within 20, 22.12+ within 22, anything newer (21 is not supported).
  const fine = major > NODE_MIN[1][0] || NODE_MIN.some(([M, m]) => major === M && minor >= m);
  if (fine) ok(`Node.js ${process.versions.node}`);
  else bad(`Node.js ${process.versions.node} is too old: 20.19+ or 22.12+ is needed (https://nodejs.org)`);
  return fine;
}

// ---------------------------------------------------------------- Rust

const cargoHome = () => process.env.CARGO_HOME || path.join(os.homedir(), '.cargo');

/** A Rust installed a moment ago is not on this process's PATH yet. */
function cargoOnPath() {
  const bin = path.join(cargoHome(), 'bin');
  const parts = (process.env.PATH ?? '').split(path.delimiter);
  if (fs.existsSync(bin) && !parts.some((p) => path.resolve(p) === path.resolve(bin))) process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
}

function rustVersion() {
  cargoOnPath();
  const rustc = run('rustc', ['--version']);
  const cargo = run('cargo', ['--version']);
  if (!rustc.ok || !cargo.ok) return null;
  return /rustc (\d+\.\d+\.\d+)/.exec(rustc.out)?.[1] ?? null;
}

async function installRust(o) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'subconstructor-rustup-'));
  try {
    const flags = ['-y', '--default-toolchain', 'stable', '--profile', 'minimal', ...(o.noModifyPath ? ['--no-modify-path'] : [])];
    if (WIN) {
      const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
      const url = `https://static.rust-lang.org/rustup/dist/${arch}-pc-windows-msvc/rustup-init.exe`;
      info(`downloading ${url}`);
      const exe = path.join(tmp, 'rustup-init.exe');
      const bytes = await download(url, exe);
      // The checksum published beside the installer: a damaged download is not run.
      const want = (await (await fetch(`${url}.sha256`, { headers: { 'User-Agent': USER_AGENT } })).text()).trim().split(/\s+/)[0].toLowerCase();
      const got = crypto.createHash('sha256').update(bytes).digest('hex');
      if (want && want !== got) throw new Error('rustup-init.exe checksum mismatch');
      info('installing Rust (stable, minimal profile)…');
      if (!loud(exe, flags)) throw new Error('rustup-init failed');
    } else {
      info('downloading https://sh.rustup.rs');
      const script = path.join(tmp, 'rustup-init.sh');
      await download('https://sh.rustup.rs', script);
      info('installing Rust (stable, minimal profile)…');
      if (!loud('sh', [script, ...flags])) throw new Error('rustup-init failed');
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function ensureRust(o) {
  let version = rustVersion();
  if (version && newer(version, RUST_MIN)) {
    ok(`Rust ${version}`);
    return true;
  }
  if (o.check) {
    bad(version ? `Rust ${version} is older than ${RUST_MIN}` : 'Rust is not installed (Tauri needs it): run npm run setup');
    return false;
  }
  if (version) {
    info(`Rust ${version} is older than ${RUST_MIN} — updating`);
    if (!loud('rustup', ['update', 'stable'])) { bad('rustup update failed — update Rust by hand: https://rustup.rs'); return false; }
  } else {
    info('Rust is not installed — Tauri needs it to build the app; installing it for this user (no admin rights needed)');
    try {
      await installRust(o);
    } catch (e) {
      bad(`could not install Rust: ${e.message}. Install it from https://rustup.rs and run this again.`);
      return false;
    }
  }
  version = rustVersion();
  if (!version) { bad('Rust was installed but cannot be started — open a new terminal and run this again'); return false; }
  ok(`Rust ${version} installed`);
  if (!o.noModifyPath) info('new terminals will find cargo and rustc on their own');
  return true;
}

// ---------------------------------------------------------------- Windows: C++ build tools, WebView2

function vswhere() {
  const exe = path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  if (!fs.existsSync(exe)) return null;
  const r = run(exe, ['-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'displayName']);
  return r.ok && r.out ? r.out.split(/\r?\n/)[0] : null;
}

async function ensureBuildTools(o) {
  const found = vswhere();
  if (found) { ok(`C++ build tools (${found})`); return true; }
  const how = 'https://visualstudio.microsoft.com/visual-cpp-build-tools/ → "Desktop development with C++"';
  if (o.check) { bad(`C++ build tools are missing (Rust on Windows links with them): ${how}`); return false; }
  const winget = run('winget', ['--version']).ok;
  if (!winget) { bad(`C++ build tools are missing: install them from ${how}, then run this again`); return false; }
  const yes = await askYes('Rust on Windows needs the Visual Studio C++ build tools (2–6 GB, asks for admin rights). Install them now with winget?', o);
  if (!yes) { bad(`C++ build tools are missing: ${how}`); return false; }
  const okay = loud('winget', ['install', '--id', 'Microsoft.VisualStudio.2022.BuildTools', '-e', '--accept-package-agreements', '--accept-source-agreements',
    '--override', '--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended']);
  if (okay && vswhere()) { ok('C++ build tools installed'); return true; }
  bad(`the build tools installer did not finish — install them from ${how}`);
  return false;
}

function checkWebView2() {
  const key = 'Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  const found = [`HKLM\\SOFTWARE\\WOW6432Node\\${key}`, `HKLM\\SOFTWARE\\${key}`, `HKCU\\SOFTWARE\\${key}`]
    .map((k) => run('reg', ['query', k, '/v', 'pv'])).find((r) => r.ok);
  const version = found && /pv\s+REG_SZ\s+([\d.]+)/.exec(found.out)?.[1];
  if (version && version !== '0.0.0.0') ok(`WebView2 ${version}`);
  else warn('WebView2 runtime not found (Windows 10 without updates?): https://developer.microsoft.com/microsoft-edge/webview2/');
}

// ---------------------------------------------------------------- other systems

function checkUnixDeps() {
  if (process.platform === 'darwin') {
    if (run('xcode-select', ['-p']).ok) ok('Xcode command line tools');
    else warn('Xcode command line tools are missing: xcode-select --install');
    return;
  }
  if (run('pkg-config', ['--exists', 'webkit2gtk-4.1']).ok) ok('webkit2gtk-4.1');
  else warn('Tauri needs system libraries, e.g. on Debian/Ubuntu: sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev');
}

// ---------------------------------------------------------------- Android

function ensureAndroid(o) {
  let fine = true;
  const installed = run('rustup', ['target', 'list', '--installed']).out.split(/\r?\n/);
  const missing = ANDROID_TARGETS.filter((t) => !installed.includes(t));
  if (!missing.length) ok('Rust targets for Android');
  else if (o.check) { bad(`Rust targets missing: ${missing.join(', ')}`); fine = false; }
  else if (loud('rustup', ['target', 'add', ...missing])) ok(`Rust targets added: ${missing.join(', ')}`);
  else { bad('rustup target add failed'); fine = false; }
  for (const [name, hint] of [['JAVA_HOME', 'JDK 17+ (e.g. the one inside Android Studio)'], ['ANDROID_HOME', 'Android SDK'], ['NDK_HOME', 'Android NDK (SDK Manager → NDK)']]) {
    if (process.env[name] && fs.existsSync(process.env[name])) ok(`${name} = ${process.env[name]}`);
    else { warn(`${name} is not set: ${hint}`); fine = false; }
  }
  return fine;
}

// ---------------------------------------------------------------- npm packages

function ensurePackages(o) {
  if (fs.existsSync(path.join(ROOT, 'node_modules', '@tauri-apps', 'cli'))) { ok('npm packages'); return true; }
  if (o.check) { bad('npm packages are missing: npm install'); return false; }
  info('installing npm packages…');
  const lock = fs.existsSync(path.join(ROOT, 'package-lock.json'));
  if (loud(WIN ? 'npm.cmd' : 'npm', [lock ? 'ci' : 'install'], { cwd: ROOT, shell: WIN })) { ok('npm packages installed'); return true; }
  bad('npm install failed');
  return false;
}

// ---------------------------------------------------------------- entry points

/**
 * Everything the Tauri commands need; installs what is missing unless `check`.
 * `quiet` prints only problems and installs (used before every Tauri command).
 */
export async function ensure(o = {}) {
  const log = console.log;
  if (o.quiet) console.log = (m) => { if (!/^\s+✔/.test(String(m))) log(m); };
  try {
    let fine = checkNode();
    if (WIN) fine = (await ensureBuildTools(o)) && fine;
    if (fine) fine = (await ensureRust(o)) && fine;
    if (o.android && fine) fine = ensureAndroid(o) && fine;
    return fine;
  } finally {
    console.log = log;
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const o = {
    android: argv.includes('--android'),
    yes: argv.includes('--yes') || argv.includes('-y'),
    check: argv.includes('--check'),
    noModifyPath: argv.includes('--no-modify-path'),
  };
  console.log(`SubConstructor — preparing to build${o.check ? ' (check only)' : ''}\n`);
  let fine = checkNode();
  fine = ensurePackages(o) && fine;
  if (WIN) {
    fine = (await ensureBuildTools(o)) && fine;
    checkWebView2();
  } else {
    checkUnixDeps();
  }
  fine = (await ensureRust(o)) && fine;
  if (o.android) fine = ensureAndroid(o) && fine;
  console.log(fine
    ? '\nReady. Next:\n  npm run dev            — web version at http://localhost:5173\n  npm run tauri dev      — the desktop app with live reload\n  npm run windows:build  — Windows installers (src-tauri/target/release/bundle)'
    : '\nSomething is missing — see the ✖ lines above.');
  process.exit(fine ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main();
