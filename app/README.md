# Hever desktop app

A small Tauri 2 app (Rust) for Windows, macOS and Linux. It puts a tray icon and a window around the Hever panel, a local web page served by `server/server.mjs` on `127.0.0.1`.

## What it does

- Tray icon with a status dot (green fine, amber needs you, red broke, grey server not answering), a tooltip and a menu: what needs you, reviews, builder, Claude weekly use, Open, Go to, Pause all, Resume all.
- Window with the panel page (closing it keeps the tray running; "Quit" leaves background jobs running).
- Desktop notifications when something new needs you (switch off from the menu).
- "Start at login" (Windows registry, macOS LaunchAgent, Linux autostart entry). It is switched on once on first run; toggle it in the menu.
- It never writes config. Pause and Resume go through the server's `/api/do`, which only runs whitelisted verbs.

## How it finds the server

On start, and whenever the panel stops answering, the app calls `/api/ping` on the saved port (`port.txt` in the data folder, default 47800). If nothing answers it starts `node server.mjs` using the first of these:

1. `PITWALL_SERVER` environment variable: a path to `server.mjs`, or to a folder that holds it.
2. `server-path.txt` in the data folder: the same kind of path on one line.
3. The copy bundled in the app (`server/*.mjs` and `server/index.html`, shipped as Tauri resources).

The data folder is `PITWALL_DATA` if set, otherwise `~/.claude/control-panel` (`%USERPROFILE%` on Windows). Node.js 20.11 or newer must be installed; without it the tray menu says "Node.js not found: install Node 20.11+". On macOS the app also looks in `/opt/homebrew/bin` and `/usr/local/bin`, because apps started at login get a short PATH.

## Build

Needs Rust (stable), Node 20+ and the platform libraries below. From this folder:

```bash
npm ci
npx tauri build          # installers land in target/release/bundle/
npx tauri dev            # run it without bundling
```

- Windows: Microsoft C++ Build Tools and WebView2 (already on Windows 11). Output: NSIS installer (`.exe`).
- macOS: Xcode command line tools. Output: `.app` and `.dmg`. For a universal binary: `rustup target add aarch64-apple-darwin x86_64-apple-darwin` then `npx tauri build --target universal-apple-darwin`.
- Linux (Debian/Ubuntu): `sudo apt install libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev patchelf build-essential libssl-dev`. Output: `.deb` and `.AppImage`.
  The tray icon needs `libayatana-appindicator3` at run time (the `.deb` depends on it). On GNOME, install the "AppIndicator and KStatusNotifierItem Support" extension, or the tray icon will not show.

## Releases

Pushing a tag like `v2.2.0` (or running the Release workflow by hand) builds all three platforms with `tauri-action` and creates a draft GitHub release. The tag version should match `version` in `tauri.conf.json`, `Cargo.toml` and `package.json`. Publish the draft when the files look right.

## Unsigned builds

The builds are not code signed.

- Windows: SmartScreen warns "Windows protected your PC". Click "More info", then "Run anyway".
- macOS: Gatekeeper blocks the first launch. Right-click the app, choose Open, then Open again. If macOS says the app is damaged, run `xattr -dr com.apple.quarantine /Applications/Hever.app`.
- Linux: `chmod +x Pitwall_*.AppImage`, then run it, or `sudo apt install ./Pitwall_*.deb`.

## Icons

`icons/icon.png` is the source. Regenerate the rest (including `icon.icns` and `icon.ico`) with `npx tauri icon icons/icon.png`, then delete the extra Android, iOS and Square* files it writes.
