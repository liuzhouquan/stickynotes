#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod files;
mod store;
use serde::Serialize;
use std::sync::Mutex;
use store::{err, Note, Result, Store, View};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

#[derive(Clone, Copy, Serialize)]
struct Platform {
    wayland: bool,
    opacity: bool,
}
#[cfg(target_os = "linux")]
fn platform() -> Platform {
    use gtk::prelude::*;
    let display = gtk::gdk::Display::default().expect("GDK display");
    let wayland = display.type_().name().contains("Wayland");
    Platform {
        wayland,
        opacity: display.default_screen().is_composited(),
    }
}
#[cfg(not(target_os = "linux"))]
fn platform() -> Platform {
    Platform {
        wayland: false,
        opacity: cfg!(windows),
    }
}
#[tauri::command]
fn capabilities(p: State<Platform>) -> Platform {
    *p
}
#[tauri::command]
fn opacity(window: WebviewWindow, percent: u8) -> Result<()> {
    if !(40..=100).contains(&percent) {
        return Err("透明度无效".into());
    }
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::*;
        window
            .gtk_window()
            .map_err(err)?
            .set_opacity(percent as f64 / 100.);
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::*;
        let hwnd = window.hwnd().map_err(err)?.0;
        // The handle belongs to the calling WebviewWindow and is only used synchronously.
        unsafe {
            let style = GetWindowLongW(hwnd, GWL_EXSTYLE);
            SetWindowLongW(hwnd, GWL_EXSTYLE, style | WS_EX_LAYERED as i32);
            if SetLayeredWindowAttributes(hwnd, 0, (percent as f32 * 2.55).round() as u8, LWA_ALPHA)
                == 0
            {
                return Err(std::io::Error::last_os_error().to_string());
            }
        }
    }
    Ok(())
}

fn library_window(app: &AppHandle, page: &str) -> Result<()> {
    if let Some(w) = app.get_webview_window("library") {
        w.unminimize().map_err(err)?;
        w.set_focus().map_err(err)?;
        return w.emit("page", page).map_err(err);
    }
    WebviewWindowBuilder::new(
        app,
        "library",
        WebviewUrl::App(format!("index.html#{page}").into()),
    )
    .title("FoldNote · 显示便签")
    .visible(false)
    .inner_size(390., 440.)
    .min_inner_size(310., 260.)
    .build()
    .map_err(err)?;
    Ok(())
}
#[tauri::command]
async fn library(app: AppHandle, page: String, term: Option<String>) -> Result<()> {
    *app.state::<SearchTerm>().0.lock().map_err(err)? = term.unwrap_or_default();
    match page.as_str() {
        "trash" | "list" | "search" => library_window(&app, &page),
        _ => Err("未知视图".into()),
    }
}

fn display(app: &AppHandle, n: &Note) -> Result<()> {
    let label = format!("note-{}", n.id);
    if let Some(w) = app.get_webview_window(&label) {
        w.unminimize().map_err(err)?;
        return w.set_focus().map_err(err);
    }
    let s = &n.view.style;
    let h = if n.view.folded { 28. } else { s.height };
    WebviewWindowBuilder::new(app, label, WebviewUrl::default())
        .title("FoldNote")
        .decorations(false)
        .disable_drag_drop_handler()
        .visible(false)
        .inner_size(s.width, h)
        .min_inner_size(164., if n.view.folded { 28. } else { 108. })
        .build()
        .map_err(err)?;
    Ok(())
}
#[tauri::command]
async fn create(app: AppHandle, db: State<'_, Store>) -> Result<()> {
    let n = db.create()?;
    display(&app, &n)
}
#[tauri::command]
fn current(window: WebviewWindow, db: State<Store>) -> Result<(Note, usize)> {
    db.current(id_of(&window)?)
}
#[tauri::command]
fn list(db: State<Store>) -> Result<Vec<Note>> {
    db.list()
}
fn id_of(w: &WebviewWindow) -> Result<&str> {
    w.label().strip_prefix("note-").ok_or("仅限便签窗口".into())
}
#[tauri::command]
fn edit(
    window: WebviewWindow,
    db: State<Store>,
    text: String,
    doc: Option<serde_json::Value>,
) -> Result<u64> {
    db.content(id_of(&window)?, &text, doc)
}
#[tauri::command]
fn geometry(window: WebviewWindow, db: State<Store>, view: View) -> Result<()> {
    db.view(id_of(&window)?, &view)
}
#[tauri::command]
fn defaults(db: State<Store>, view: Option<View>) -> Result<()> {
    let view = view.unwrap_or_default();
    view.validate()?;
    db.lock()?
        .execute(
            "INSERT OR REPLACE INTO settings VALUES('style',?)",
            [serde_json::to_string(&view.style).map_err(err)?],
        )
        .map_err(err)?;
    Ok(())
}
#[tauri::command]
async fn reveal(app: AppHandle, db: State<'_, Store>, id: String) -> Result<()> {
    let (n, _) = db.current(&id)?;
    db.status(&id, "visible")?;
    if let Err(e) = display(&app, &n) {
        db.status(&id, &n.status)?;
        return Err(e);
    }
    Ok(())
}
#[tauri::command]
async fn dismiss(
    app: AppHandle,
    window: WebviewWindow,
    db: State<'_, Store>,
    trash: bool,
) -> Result<()> {
    let id = id_of(&window)?;
    db.status(id, if trash { "trash" } else { "hidden" })?;
    let result = (|| {
        let last: bool = db
            .lock()?
            .query_row(
                "SELECT NOT EXISTS(SELECT 1 FROM notes WHERE status='visible')",
                [],
                |row| row.get(0),
            )
            .map_err(err)?;
        if last {
            library_window(&app, "list")?;
        }
        window.destroy().map_err(err)
    })();
    if result.is_err() {
        db.status(id, "visible")?
    }
    if let Some(w) = app.get_webview_window("library") {
        let _ = w.emit("refresh", ());
    }
    result
}

#[derive(Default)]
struct SearchTerm(Mutex<String>);
#[tauri::command]
fn search_term(term: State<SearchTerm>) -> Result<String> {
    Ok(std::mem::take(&mut *term.0.lock().map_err(err)?))
}
#[derive(Default)]
struct Shutdown(Mutex<Vec<String>>);
#[tauri::command]
fn quit(app: AppHandle, state: State<Shutdown>) -> Result<()> {
    let labels: Vec<_> = app
        .webview_windows()
        .into_keys()
        .filter(|l| l.starts_with("note-"))
        .collect();
    if labels.is_empty() {
        app.exit(0);
        return Ok(());
    }
    *state.0.lock().map_err(err)? = labels;
    app.emit("flush-exit", ()).map_err(err)
}
#[tauri::command]
fn flushed(app: AppHandle, window: WebviewWindow, state: State<Shutdown>, ok: bool) -> Result<()> {
    let mut pending = state.0.lock().map_err(err)?;
    if !pending.iter().any(|id| id == window.label()) {
        return Ok(());
    }
    if !ok {
        pending.clear();
        app.emit("cancel-exit", ()).map_err(err)?;
        return Ok(());
    }
    pending.retain(|id| id != window.label());
    if pending.is_empty() {
        app.exit(0)
    }
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(e) = library_window(&app, "list") {
                    eprintln!("{e}")
                }
            });
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(Shutdown::default())
        .manage(SearchTerm::default())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let db = Store::open(&dir.join("notes.sqlite3"))?;
            let notes = db.list()?;
            let caps = platform();
            eprintln!(
                "FoldNote backend={} opacity={}",
                if caps.wayland {
                    "wayland"
                } else {
                    std::env::consts::OS
                },
                caps.opacity
            );
            app.manage(caps);
            app.manage(db);
            for n in notes.iter().filter(|n| n.status == "visible") {
                display(app.handle(), n)?
            }
            if app.webview_windows().is_empty() {
                library_window(app.handle(), "list")?
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            replace_hidden,
            files::asset,
            files::attach,
            files::file_action,
            files::transfer,
            create,
            capabilities,
            opacity,
            current,
            list,
            search_term,
            edit,
            geometry,
            defaults,
            library,
            reveal,
            dismiss,
            quit,
            flushed
        ])
        .run(tauri::generate_context!())
        .expect("FoldNote 启动失败")
}
#[tauri::command]
fn replace_hidden(
    db: State<Store>,
    id: String,
    stamp: u64,
    text: String,
    doc: serde_json::Value,
) -> Result<()> {
    let changed=db.lock()?.execute("UPDATE notes SET text=?,doc=?,modified=? WHERE id=? AND status='hidden' AND modified=?",rusqlite::params![text,doc.to_string(),store::now(),id,stamp]).map_err(err)?;
    if changed != 1 {
        return Err("便签已变更，请刷新后重试".into());
    }
    Ok(())
}
