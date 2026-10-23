// Installs the app's launcher icons (src-tauri/icons/android) into the generated Android project,
// replacing the default Tauri icons that `tauri android init` / `tauri icon` put there.
// Usage: npm run android:icons
import fs from 'node:fs';

const SRC = new URL('../src-tauri/icons/android/', import.meta.url);
const RES = new URL('../src-tauri/gen/android/app/src/main/res/', import.meta.url);

if (!fs.existsSync(RES)) throw new Error('Android project not found — run `npx tauri android init` first');

// Remove every generated launcher resource so no stale Tauri icon survives in another density.
for (const dir of fs.readdirSync(RES)) {
  if (!/^(mipmap|drawable)/.test(dir)) continue;
  for (const file of fs.readdirSync(new URL(`${dir}/`, RES))) {
    if (file.startsWith('ic_launcher')) fs.rmSync(new URL(`${dir}/${file}`, RES));
  }
}
fs.rmSync(new URL('values/ic_launcher_background.xml', RES), { force: true });

fs.cpSync(SRC, RES, { recursive: true });
console.log('launcher icons installed');
