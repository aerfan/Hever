// Pitwall desktop app (Tauri, 2026-11-28). A window and a tray icon around the panel page served
// by ../server.mjs on 127.0.0.1. The server stays the one source (the phone uses it too); this app never
// writes config. Actions go through the server's /api/do, which only runs whitelisted ap.mjs verbs.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde_json::Value;
use std::collections::HashSet;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;

#[cfg(windows)]
const NO_WINDOW: u32 = 0x0800_0000;
const PAGES: [(&str, &str); 9] = [("overview", "Overview"), ("reviews", "Reviews"), ("builder", "Builder"), ("accounts", "Accounts and limits"), ("activity", "Activity"), ("follow-up", "PR follow-up"), ("settings", "Settings"), ("help", "How it works"), ("setup", "Setup")];
// Links that open a new tab go through a normal navigation, which on_navigation sends to the browser.
const INIT: &str = r#"document.addEventListener('click',function(e){var a=e.target&&e.target.closest&&e.target.closest('a[target=_blank]');if(a&&/^https?:/.test(a.href)){e.preventDefault();location.href=a.href;}},true);"#;

struct St { seen: Option<HashSet<String>>, notify: bool, level: &'static str, node_missing: bool }
static STATE: Mutex<St> = Mutex::new(St { seen: None, notify: true, level: "off", node_missing: false });

// Home folder: USERPROFILE on Windows, HOME elsewhere.
fn home_dir() -> PathBuf {
    let key = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    PathBuf::from(std::env::var(key).unwrap_or_default())
}
// The data folder the server uses: PITWALL_DATA (same name the server reads), else ~/.claude/control-panel.
fn panel_dir() -> PathBuf {
    match std::env::var("PITWALL_DATA") {
        Ok(d) if !d.trim().is_empty() => PathBuf::from(d),
        _ => home_dir().join(".claude").join("control-panel"),
    }
}
fn base() -> String {
    let p = std::fs::read_to_string(panel_dir().join("port.txt")).ok().and_then(|s| s.trim().parse::<u16>().ok()).unwrap_or(47800);
    format!("http://127.0.0.1:{p}")
}
fn get(path: &str) -> Result<Value, String> {
    ureq::get(&format!("{}{}", base(), path)).config().timeout_global(Some(Duration::from_secs(10))).build().call().map_err(|e| e.to_string())?.body_mut().read_json::<Value>().map_err(|e| e.to_string())
}
fn post(verb: &str, args: &[&str]) -> String {
    let body = serde_json::json!({ "verb": verb, "args": args }).to_string();
    match ureq::post(&format!("{}/api/do", base())).header("origin", &base()).header("content-type", "application/json").config().timeout_global(Some(Duration::from_secs(340))).build().send(&body) {
        Ok(mut r) => match r.body_mut().read_json::<Value>() {
            Ok(v) if v["ok"] == true && !outdated(&v["state"]) && v["state"]["control"].is_object() => {
                let expected = if verb == "pause" { "paused" } else { "on" };
                let parts = &v["state"]["control"];
                let mismatches = ["reviews","builder","base","docker"].iter().any(|k| parts[*k].is_object() && parts[*k]["state"] != expected);
                if mismatches { "Some switches did not change. Check Pitwall for details.".into() }
                else { format!("Switches confirmed: {expected}.") }
            }
            Ok(v) if v["ok"] == false => format!("Action failed: {}", s(&v["output"])),
            _ => "Could not confirm the change. Check Pitwall.".into(),
        },
        Err(e) => format!("Failed: {e}"),
    }
}
// A Command that never flashes a console window on Windows.
fn quiet(program: &std::ffi::OsStr) -> std::process::Command {
    #[allow(unused_mut)]
    let mut c = std::process::Command::new(program);
    #[cfg(windows)]
    c.creation_flags(NO_WINDOW);
    c
}
// Node 20.11+ is needed. A tray app started at login has a short PATH on macOS (no Homebrew), so also try the usual places.
fn find_node() -> Option<PathBuf> {
    let mut cands: Vec<PathBuf> = vec![PathBuf::from("node")];
    if cfg!(target_os = "macos") { cands.extend(["/opt/homebrew/bin/node", "/usr/local/bin/node"].map(PathBuf::from)); }
    if cfg!(target_os = "linux") { cands.extend(["/usr/bin/node", "/usr/local/bin/node"].map(PathBuf::from)); }
    if cfg!(windows) { cands.push(PathBuf::from(r"C:\Program Files\nodejs\node.exe")); }
    for c in cands {
        let Ok(out) = quiet(c.as_os_str()).arg("--version").output() else { continue };
        let v = String::from_utf8_lossy(&out.stdout);
        let mut it = v.trim().trim_start_matches('v').split('.').map(|x| x.parse::<u32>().unwrap_or(0));
        let (maj, min) = (it.next().unwrap_or(0), it.next().unwrap_or(0));
        if maj > 20 || (maj == 20 && min >= 11) { return Some(c); }
    }
    None
}
// Where server.mjs lives: PITWALL_SERVER (a file, or a folder holding server.mjs), then server-path.txt in the
// data folder (same content), then the copy bundled in the app's resources.
fn find_server(app: &AppHandle) -> Option<PathBuf> {
    let norm = |p: PathBuf| if p.is_dir() { p.join("server.mjs") } else { p };
    let mut cands: Vec<PathBuf> = vec![];
    if let Ok(v) = std::env::var("PITWALL_SERVER") { if !v.trim().is_empty() { cands.push(norm(PathBuf::from(v.trim()))); } }
    if let Ok(t) = std::fs::read_to_string(panel_dir().join("server-path.txt")) { let t = t.trim(); if !t.is_empty() { cands.push(norm(PathBuf::from(t))); } }
    if let Ok(r) = app.path().resource_dir() {
        let r = PathBuf::from(r.to_string_lossy().trim_start_matches(r"\\?\").to_string());
        cands.push(r.join("server").join("server.mjs"));
        cands.push(r.join("resources").join("server").join("server.mjs"));
    }
    cands.into_iter().find(|p| p.is_file())
}
// True when something accepts a connection on the panel's port. A busy server can be slow to answer a request but still
// takes the connection, and that must not count as "not running" (2026-12-08: slow answers made the app start spare copies).
fn port_open() -> bool {
    use std::net::{SocketAddr, TcpStream};
    let port: u16 = base().rsplit(':').next().and_then(|p| p.parse().ok()).unwrap_or(47800);
    TcpStream::connect_timeout(&SocketAddr::from(([127, 0, 0, 1], port)), Duration::from_secs(2)).is_ok()
}
fn ensure_server(app: &AppHandle) {
    if port_open() || get("/api/ping").is_ok() { return; }
    let Some(node) = find_node() else { STATE.lock().unwrap().node_missing = true; return };
    STATE.lock().unwrap().node_missing = false;
    let Some(script) = find_server(app) else { return };
    // server.mjs exits on its own if another copy already answers, so a spare start is harmless.
    let _ = quiet(node.as_os_str()).arg(&script).current_dir(script.parent().unwrap_or(&panel_dir())).env("PITWALL_DATA", panel_dir()).spawn();
    for _ in 0..20 { std::thread::sleep(Duration::from_secs(1)); if get("/api/ping").is_ok() { return; } }
}

// Tray: the app icon, plus a status dot in the corner when something is not fine.
fn tray_img(level: &str) -> Image<'static> {
    let base = Image::from_bytes(include_bytes!("../icons/32x32.png")).expect("tray icon");
    let (w, h) = (base.width(), base.height());
    let mut px = base.rgba().to_vec();
    if level != "ok" {
        let rgb = color(level); let (cx, cy) = (w as f32 - 8.0, h as f32 - 8.0);
        for y in 0..h { for x in 0..w {
            let d = ((x as f32 + 0.5 - cx).powi(2) + (y as f32 + 0.5 - cy).powi(2)).sqrt();
            let i = ((y * w + x) * 4) as usize;
            if d <= 8.5 { let (c, a) = if d <= 6.5 { (rgb, (7.0 - d).clamp(0.0, 1.0)) } else { ([13, 16, 20], (9.0 - d).clamp(0.0, 1.0)) };
                for k in 0..3 { px[i + k] = (px[i + k] as f32 * (1.0 - a) + c[k] as f32 * a) as u8; } px[i + 3] = px[i + 3].max((a * 255.0) as u8); }
        } }
    }
    Image::new_owned(px, w, h)
}
fn color(level: &str) -> [u8; 3] { match level { "ok" => [63, 178, 127], "warn" => [227, 163, 59], "bad" => [239, 95, 95], _ => [120, 130, 142] } }

// ---- window ----
// Windows rule: never build a WebView2 window inside a tray, menu or single-instance handler (they run on
// the event loop and the build waits on it, so the app freezes). Always open from a worker thread.
fn open_async(app: &AppHandle, page: Option<&str>) {
    let (app, page) = (app.clone(), page.map(String::from));
    std::thread::spawn(move || open(&app, page.as_deref()));
}
fn open(app: &AppHandle, page: Option<&str>) {
    if let Some(w) = app.get_webview_window("main") {
        if let Some(p) = page { let _ = w.eval(&format!("location.hash={:?}", p)); }
        let _ = w.unminimize(); let _ = w.show(); let _ = w.set_focus(); return;
    }
    let url = format!("{}/{}", base(), page.map(|p| format!("#{p}")).unwrap_or_default());
    let app2 = app.clone();
    let built = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url.parse().unwrap()))
        .title("Pitwall").inner_size(1440.0, 960.0).min_inner_size(420.0, 500.0)
        .initialization_script(INIT)
        // Tauri's file-drop handler swallows the page's own drag and drop on Windows (Up next reordering, 2.9.0).
        .disable_drag_drop_handler()
        .on_navigation(move |u| {
            let s = u.as_str();
            if s.starts_with(&format!("{}/", base())) || s == "about:blank" { return true; }
            if matches!(u.scheme(), "http" | "https") { let _ = app2.opener().open_url(s, None::<&str>); }
            false
        })
        .build();
    if let Ok(w) = built { let _ = w.set_focus(); }
}

// ---- status: tray colour, menu, toasts ----
fn s(v: &Value) -> String { v.as_str().unwrap_or("").to_string() }
fn need_key(n: &Value) -> String { [&n["link"], &n["fix"], &n["text"]].iter().map(|v| s(v)).find(|x| !x.is_empty()).unwrap_or_default() }
fn short(t: &str, n: usize) -> String { if t.chars().count() > n { format!("{}…", t.chars().take(n - 1).collect::<String>()) } else { t.to_string() } }

fn outdated(v: &Value) -> bool {
    !(v["stale"].is_null() || v["stale"] == false) || v["setup"].is_object() || v["setup"].is_string()
}

fn status_lines(v: &Value) -> (Vec<String>, Vec<String>) {
    let needs: Vec<String> = v["needsYou"].as_array().map(|a| a.iter().map(|n| s(&n["text"])).collect()).unwrap_or_default();
    if outdated(v) {
        return (needs, vec!["Status unavailable".into(), "Open Pitwall to reconnect".into()]);
    }
    let ctl = |p: &str| v["control"][p]["state"].as_str().unwrap_or("unavailable");
    let prs: Vec<String> = v["watcher"]["prs"].as_array().map(|a| a.iter().filter(|p| p["status"] == "active").map(|p| p["n"].to_string()).collect()).unwrap_or_default();
    let rev = if !prs.is_empty() { format!("Reviewing PR {}", prs.join(", ")) } else { format!("Reviews {}", ctl("reviews")) };
    let j = &v["builderDetail"]["job"];
    let local = &v["builderDetail"]["localWork"];
    let work = v["prFollowUp"]["rows"].as_array().into_iter().flatten();
    let pending = work.clone().filter(|p| p["progress"]["stage"] == "tested").count();
    let mut bld = format!("Builder {}", ctl("builder"));
    if v["control"]["builder"]["quotaLimited"] == true { bld.push_str(" · limited"); }
    if j.is_object() {
        bld.push_str(&format!(" · {} {}", s(&j["kind"]), j["target"].as_str().map(String::from).unwrap_or_else(|| j["target"].to_string())));
    } else if local["state"] == "running" {
        bld.push_str(" · local work");
    } else if let Some(row) = work.into_iter().find(|p| matches!(p["progress"]["stage"].as_str(), Some("repair" | "analysis"))) {
        bld.push_str(&format!(" · PR #{} follow-up", row["n"]));
    } else if pending > 0 || local["state"] == "review-patch-ready" {
        bld.push_str(" · local work awaiting review");
    }
    let top = v["accounts"].as_array().into_iter().flatten().filter_map(|x| x["week"].as_f64()).reduce(f64::max);
    let usage = top.map(|x| format!("Highest reported weekly usage: {:.0}%", x * 100.0)).unwrap_or_else(|| "Weekly usage unavailable".into());
    (needs, vec![rev, bld, usage])
}

fn build_menu(app: &AppHandle, v: Option<&Value>) -> tauri::Result<Menu<tauri::Wry>> {
    let m = Menu::new(app)?;
    match v {
        None => {
            let nm = STATE.lock().unwrap().node_missing;
            let t = if nm { "Node.js not found: install Node 20.11+" } else { "Panel server not answering" };
            m.append(&MenuItem::with_id(app, "x0", t, false, None::<&str>)?)?;
        }
        Some(v) => {
            let (needs, lines) = status_lines(v);
            let head = if outdated(v) { "Check the connection or setup".to_string() } else { format!("Needs your attention: {}", needs.len()) };
            m.append(&MenuItem::with_id(app, "x0", head, false, None::<&str>)?)?;
            for (i, n) in needs.iter().take(4).enumerate() { m.append(&MenuItem::with_id(app, format!("n{i}"), format!("   {}", short(n, 70)), true, None::<&str>)?)?; }
            m.append(&PredefinedMenuItem::separator(app)?)?;
            for (i, l) in lines.iter().enumerate() { m.append(&MenuItem::with_id(app, format!("l{i}"), l, false, None::<&str>)?)?; }
        }
    }
    m.append(&PredefinedMenuItem::separator(app)?)?;
    m.append(&MenuItem::with_id(app, "open", "Open Pitwall", true, None::<&str>)?)?;
    let go = Submenu::with_id(app, "go", "Go to", true)?;
    for (p, l) in PAGES { go.append(&MenuItem::with_id(app, format!("p:{p}"), l, true, None::<&str>)?)?; }
    m.append(&go)?;
    m.append(&PredefinedMenuItem::separator(app)?)?;
    let can_change = |resume: bool| v.is_some_and(|state| {
        !outdated(state) && state["control"].as_object().is_some_and(|parts| {
            ["builder", "reviews", "base", "docker"].iter().filter_map(|key| parts.get(*key)).any(|c| {
                if resume { c["state"] == "stopped" || (c["state"] == "paused" && c["by"] != "meter") }
                else { c["state"] == "on" }
            })
        })
    });
    m.append(&MenuItem::with_id(app, "pause", "Pause all", can_change(false), None::<&str>)?)?;
    m.append(&MenuItem::with_id(app, "resume", "Resume all", can_change(true), None::<&str>)?)?;
    m.append(&PredefinedMenuItem::separator(app)?)?;
    let notify = STATE.lock().unwrap().notify;
    m.append(&CheckMenuItem::with_id(app, "notify", "Notifications", true, notify, None::<&str>)?)?;
    m.append(&MenuItem::with_id(app, "test", "Send a test notification", true, None::<&str>)?)?;
    let auto = app.autolaunch().is_enabled().unwrap_or(false);
    m.append(&CheckMenuItem::with_id(app, "autostart", "Start at login", true, auto, None::<&str>)?)?;
    m.append(&MenuItem::with_id(app, "quit", "Quit (jobs keep running)", true, None::<&str>)?)?;
    Ok(m)
}

fn toast(app: &AppHandle, title: &str, body: &str, force: bool) {
    if !force && !STATE.lock().unwrap().notify { return; }
    let _ = app.notification().builder().title(title).body(body).show();
}

fn poll(app: &AppHandle) {
    let res = get("/api/state");
    let tray = match app.tray_by_id("main") { Some(t) => t, None => return };
    match &res {
        Ok(v) => {
            let needs = v["needsYou"].as_array().cloned().unwrap_or_default();
            let level = if needs.iter().any(|n| n["severity"] == "high") { "bad" } else if outdated(v) || !needs.is_empty() { "warn" } else { "ok" };
            let keys: HashSet<String> = needs.iter().map(need_key).collect();
            let fresh: Vec<&Value> = { let st = STATE.lock().unwrap(); match &st.seen { Some(seen) => needs.iter().filter(|n| !seen.contains(&need_key(n))).collect(), None => vec![] } };
            for n in fresh { toast(app, if n["severity"] == "high" { "Pitwall: something broke" } else { "Pitwall: needs you" }, &short(&s(&n["text"]), 240), false); }
            { let mut st = STATE.lock().unwrap(); st.seen = Some(keys); st.level = level; }
            let _ = tray.set_icon(Some(tray_img(level)));
            let (nl, lines) = status_lines(v);
            let tip = format!("Pitwall\n{}\n{}\n{}", if outdated(v) { "Check connection or setup".to_string() } else if nl.is_empty() { "No alerts".to_string() } else { format!("{} need you", nl.len()) }, lines[0], lines[1]);
            let _ = tray.set_tooltip(Some(short(&tip, 127)));
            if let Some(w) = app.get_webview_window("main") { let _ = w.set_title(&if nl.is_empty() { "Pitwall".to_string() } else { format!("Pitwall ({} need you)", nl.len()) }); }
        }
        Err(_) => {
            STATE.lock().unwrap().level = "off";
            let _ = tray.set_icon(Some(tray_img("off")));
            let _ = tray.set_tooltip(Some("Pitwall: server not answering"));
            ensure_server(app);
        }
    }
    if let Ok(m) = build_menu(app, res.as_ref().ok()) { let _ = tray.set_menu(Some(m)); }
}

fn on_menu(app: &AppHandle, id: &str) {
    match id {
        "open" => open_async(app, None),
        "test" => toast(app, "Pitwall", "Test notification: toasts work. You get one whenever something new needs you.", true),
        "quit" => app.exit(0),
        "notify" => { let mut st = STATE.lock().unwrap(); st.notify = !st.notify; save_prefs(app, st.notify); }
        "autostart" => { let a = app.autolaunch(); let _ = if a.is_enabled().unwrap_or(false) { a.disable() } else { a.enable() }; }
        "pause" | "resume" => {
            let (app, verb) = (app.clone(), id.to_string());
            std::thread::spawn(move || { let out = post(&verb, &["all"]); toast(&app, &format!("{} all", if verb == "pause" { "Pause" } else { "Resume" }), &short(&out, 200), true); poll(&app); });
        }
        x if x.starts_with("p:") => open_async(app, Some(&x[2..])),
        x if x.starts_with('n') => open_async(app, Some("overview")),
        _ => {}
    }
}

// ---- prefs: notifications on/off, and whether start-at-logon was set up once ----
fn prefs_file(app: &AppHandle) -> Option<PathBuf> { app.path().app_config_dir().ok().map(|d| { let _ = std::fs::create_dir_all(&d); d.join("prefs.json") }) }
fn load_prefs(app: &AppHandle) -> Value { prefs_file(app).and_then(|f| std::fs::read_to_string(f).ok()).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(Value::Null) }
fn save_prefs(app: &AppHandle, notify: bool) { if let Some(f) = prefs_file(app) { let _ = std::fs::write(f, serde_json::json!({ "notify": notify, "autostartSet": true }).to_string()); } }

fn main() {
    let hidden = std::env::args().any(|a| a == "--hidden");
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| open_async(app, None)))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec!["--hidden"])))
        // Closing the window really closes it (frees the web engine's memory); the tray keeps running and
        // Open builds a fresh window, which the window-state plugin puts back at its last size and place.
        .on_window_event(|_w, e| { if let WindowEvent::Destroyed = e { /* tray stays */ } })
        .setup(move |app| {
            let h = app.handle().clone();
            let p = load_prefs(&h);
            STATE.lock().unwrap().notify = p["notify"].as_bool().unwrap_or(true);
            if p["autostartSet"].as_bool() != Some(true) { let _ = h.autolaunch().enable(); save_prefs(&h, STATE.lock().unwrap().notify); }
            TrayIconBuilder::with_id("main")
                .icon(tray_img("off")).tooltip("Pitwall")
                .menu(&build_menu(&h, None)?).show_menu_on_left_click(false)
                .on_menu_event(|app, ev| on_menu(app, ev.id().as_ref()))
                .on_tray_icon_event(|tray, ev| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev {
                        let app = tray.app_handle();
                        match app.get_webview_window("main") {
                            Some(w) if w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false) => { let _ = w.hide(); }
                            _ => open_async(app, None),
                        }
                    }
                })
                .build(app)?;
            std::thread::spawn(move || {
                ensure_server(&h);
                if !hidden { open(&h, None); } // already on a worker thread
                loop { poll(&h); std::thread::sleep(Duration::from_secs(15)); }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("could not start Pitwall")
        .run(|_app, ev| { if let tauri::RunEvent::ExitRequested { api, code, .. } = ev { if code.is_none() { api.prevent_exit(); } } });
}
