use std::path::PathBuf;
use std::sync::Mutex;

use tauri::ipc::{InvokeBody, Request, Response};
use tauri::menu::{AboutMetadataBuilder, MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};
use tauri_plugin_dialog::DialogExt;

/// Bestanden die via Finder (dubbelklik / "Open met") zijn aangeboden en nog
/// niet door de webweergave zijn opgehaald.
#[derive(Default)]
struct PendingFiles(Mutex<Vec<String>>);

fn queue_files(app: &AppHandle, paths: Vec<PathBuf>) {
    let paths: Vec<String> = paths
        .into_iter()
        .filter_map(|p| p.to_str().map(|s| s.to_string()))
        .collect();
    if paths.is_empty() {
        return;
    }
    if let Some(state) = app.try_state::<PendingFiles>() {
        state.0.lock().unwrap().extend(paths);
    }
    // seintje aan de webweergave; die haalt de lijst op met take_pending_files
    let _ = app.emit("open-files", ());
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.set_focus();
    }
}

#[tauri::command]
fn take_pending_files(state: State<'_, PendingFiles>) -> Vec<String> {
    std::mem::take(&mut *state.0.lock().unwrap())
}

/// Leest een bestand en geeft de bytes terug als ArrayBuffer.
#[tauri::command]
fn read_file(path: String) -> Result<Response, String> {
    std::fs::read(&path)
        .map(Response::new)
        .map_err(|e| format!("Kan {path} niet lezen: {e}"))
}

/// Native macOS-openvenster voor 3D-modellen.
#[tauri::command]
async fn pick_files(app: AppHandle) -> Vec<String> {
    app.dialog()
        .file()
        .add_filter("3D-modellen", &["stl", "obj", "3mf"])
        .blocking_pick_files()
        .map(|list| {
            list.into_iter()
                .filter_map(|f| f.into_path().ok())
                .map(|p| p.to_string_lossy().into_owned())
                .collect()
        })
        .unwrap_or_default()
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 3 <= bytes.len() {
            if let Some(v) = std::str::from_utf8(&bytes[i + 1..i + 3])
                .ok()
                .and_then(|h| u8::from_str_radix(h, 16).ok())
            {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Toont het macOS-bewaarvenster en schrijft de meegestuurde bytes weg.
/// Geeft het gekozen pad terug, of null als er geannuleerd is.
#[tauri::command]
async fn save_file(app: AppHandle, request: Request<'_>) -> Result<Option<String>, String> {
    let name = request
        .headers()
        .get("x-file-name")
        .and_then(|v| v.to_str().ok())
        .map(percent_decode)
        .unwrap_or_else(|| "model.stl".to_string());
    let data = match request.body() {
        InvokeBody::Raw(bytes) => bytes.clone(),
        _ => return Err("Geen bestandsgegevens ontvangen".into()),
    };
    let ext = name.rsplit('.').next().unwrap_or("stl").to_lowercase();
    let label = match ext.as_str() {
        "obj" => "OBJ-model",
        _ => "STL-model",
    };
    let chosen = app
        .dialog()
        .file()
        .set_file_name(&name)
        .add_filter(label, &[ext.as_str()])
        .blocking_save_file();
    let Some(fp) = chosen else { return Ok(None) };
    let path = fp.into_path().map_err(|e| e.to_string())?;
    std::fs::write(&path, data).map_err(|e| format!("Opslaan mislukt: {e}"))?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

fn build_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    let about = AboutMetadataBuilder::new()
        .name(Some("MeshTool"))
        .version(Some(env!("CARGO_PKG_VERSION")))
        .comments(Some("Mesh-editor voor 3D-printen"))
        .build();

    let app_menu = SubmenuBuilder::new(app, "MeshTool")
        .about(Some(about))
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()?;

    let file_menu = SubmenuBuilder::new(app, "Bestand")
        .item(&MenuItemBuilder::with_id("open", "Openen…").accelerator("CmdOrCtrl+O").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("export-stl", "Exporteren als STL…").accelerator("CmdOrCtrl+S").build(app)?)
        .item(&MenuItemBuilder::with_id("export-stl-all", "Alles exporteren als STL…").accelerator("CmdOrCtrl+Shift+S").build(app)?)
        .item(&MenuItemBuilder::with_id("export-obj", "Exporteren als OBJ…").build(app)?)
        .separator()
        .close_window()
        .build()?;

    let edit_menu = SubmenuBuilder::new(app, "Wijzig")
        .item(&MenuItemBuilder::with_id("undo", "Ongedaan maken").accelerator("CmdOrCtrl+Z").build(app)?)
        .item(&MenuItemBuilder::with_id("redo", "Opnieuw").accelerator("CmdOrCtrl+Shift+Z").build(app)?)
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .separator()
        .item(&MenuItemBuilder::with_id("duplicate", "Dupliceren").accelerator("CmdOrCtrl+D").build(app)?)
        .item(&MenuItemBuilder::with_id("delete", "Verwijderen").build(app)?)
        .build()?;

    let view_menu = SubmenuBuilder::new(app, "Weergave")
        .item(&MenuItemBuilder::with_id("view-fit", "Alles in beeld").build(app)?)
        .item(&MenuItemBuilder::with_id("view-top", "Bovenaanzicht").build(app)?)
        .item(&MenuItemBuilder::with_id("view-front", "Vooraanzicht").build(app)?)
        .item(&MenuItemBuilder::with_id("view-iso", "3D-aanzicht").build(app)?)
        .separator()
        .fullscreen()
        .build()?;

    let window_menu = SubmenuBuilder::new(app, "Venster")
        .minimize()
        .maximize()
        .build()?;

    let help_menu = SubmenuBuilder::new(app, "Help")
        .item(&MenuItemBuilder::with_id("help", "Sneltoetsen").build(app)?)
        .build()?;

    MenuBuilder::new(app)
        .items(&[&app_menu, &file_menu, &edit_menu, &view_menu, &window_menu, &help_menu])
        .build()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(PendingFiles::default())
        .invoke_handler(tauri::generate_handler![take_pending_files, read_file, save_file, pick_files])
        .setup(|app| {
            let handle = app.handle().clone();
            let menu = build_menu(&handle)?;
            app.set_menu(menu)?;
            app.on_menu_event(|app, event| {
                let _ = app.emit("menu", event.id().0.clone());
            });
            // Windows/Linux: bestanden als argument meegegeven
            let args: Vec<PathBuf> = std::env::args()
                .skip(1)
                .map(PathBuf::from)
                .filter(|p| p.is_file())
                .collect();
            if !args.is_empty() {
                queue_files(&handle, args);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("MeshTool kon niet starten");

    app.run(|app, event| {
        // macOS: dubbelklik in Finder, "Open met" of slepen op het Dock-icoon
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        if let RunEvent::Opened { urls } = &event {
            let paths = urls.iter().filter_map(|u| u.to_file_path().ok()).collect();
            queue_files(app, paths);
        }
        let _ = (app, &event);
    });
}
