use crate::store::{all, err, insert, Note, Result, Store};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs,
    io::{Read, Write},
    path::PathBuf,
};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;
const MAX_FILE: usize = 12 * 1024 * 1024;
const MAX_ARCHIVE: usize = 128 * 1024 * 1024;
#[derive(Serialize, Deserialize)]
pub struct Asset {
    id: String,
    name: String,
    mime: String,
    data: String,
}
fn classify(bytes: &[u8]) -> Result<&'static str> {
    if bytes.len() > MAX_FILE {
        return Err("附件超过 12 MiB".into());
    }
    if bytes.starts_with(b"%PDF-") && bytes.windows(5).rev().take(2048).any(|b| b == b"%%EOF") {
        return Ok("application/pdf");
    }
    let fmt = image::guess_format(bytes).map_err(err)?;
    let mime = match fmt {
        image::ImageFormat::Png => "image/png",
        image::ImageFormat::Jpeg => "image/jpeg",
        image::ImageFormat::WebP => "image/webp",
        _ => return Err("仅支持 PNG、JPEG、WebP 和 PDF".into()),
    };
    let mut reader = image::ImageReader::with_format(std::io::Cursor::new(bytes), fmt);
    let (w, h) = image::ImageReader::with_format(std::io::Cursor::new(bytes), fmt)
        .into_dimensions()
        .map_err(err)?;
    if u64::from(w) * u64::from(h) > 16_000_000 {
        return Err("图片超过 1600 万像素".into());
    }
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(96 * 1024 * 1024);
    reader.limits(limits);
    reader.decode().map_err(err)?;
    Ok(mime)
}
fn add(c: &Connection, a: &mut Asset) -> Result<()> {
    if Uuid::parse_str(&a.id).is_err()
        || a.name.is_empty()
        || a.name.len() > 255
        || a.name.contains(['/', '\\', ':'])
        || a.name.chars().any(char::is_control)
        || a.data.len() > MAX_FILE * 4 / 3
    {
        return Err("附件名称、大小或编号无效".into());
    }
    let bytes = STANDARD.decode(&a.data).map_err(err)?;
    let mime = classify(&bytes)?;
    if !a.mime.is_empty() && a.mime != mime {
        return Err("附件格式不匹配".into());
    }
    a.mime = mime.into();
    c.execute(
        "INSERT INTO assets VALUES(?,?,?,?)",
        params![a.id, a.name, a.mime, bytes],
    )
    .map_err(err)?;
    Ok(())
}
#[tauri::command]
pub async fn attach(db: State<'_, Store>, name: String, data: String) -> Result<Asset> {
    let mut a = Asset {
        id: Uuid::new_v4().to_string(),
        name,
        mime: String::new(),
        data,
    };
    add(&*db.lock()?, &mut a)?;
    a.data.clear();
    Ok(a)
}
fn asset_row(row: &rusqlite::Row) -> rusqlite::Result<Asset> {
    Ok(Asset {
        id: row.get(0)?,
        name: row.get(1)?,
        mime: row.get(2)?,
        data: STANDARD.encode(row.get::<_, Vec<u8>>(3)?),
    })
}
#[tauri::command]
pub async fn asset(db: State<'_, Store>, id: String) -> Result<Asset> {
    db.lock()?
        .query_row("SELECT * FROM assets WHERE id=?", [id], asset_row)
        .map_err(err)
}
fn write_new(app: &AppHandle, name: &str, bytes: &[u8]) -> Result<()> {
    let Some(path) = app.dialog().file().set_file_name(name).blocking_save_file() else {
        return Ok(());
    };
    let p = path.into_path().map_err(err)?;
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(p)
        .map_err(|e| format!("请使用新文件名，未覆盖原文件。{e}"))?;
    file.write_all(bytes)
        .and_then(|_| file.sync_all())
        .map_err(err)
}
#[tauri::command]
pub async fn file_action(
    app: AppHandle,
    db: State<'_, Store>,
    id: String,
    open_pdf: bool,
) -> Result<()> {
    let a = asset(db, id).await?;
    let bytes = STANDARD.decode(a.data).map_err(err)?;
    if open_pdf {
        if a.mime != "application/pdf" {
            return Err("仅可打开 PDF".into());
        }
        let dir = app.path().app_cache_dir().map_err(err)?;
        fs::create_dir_all(&dir).map_err(err)?;
        let path = dir.join(format!("{}.pdf", Uuid::new_v4()));
        fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&path)
            .map_err(err)?
            .write_all(&bytes)
            .map_err(err)?;
        open::that(path).map_err(err)?;
    } else {
        let ext = match a.mime.as_str() {
            "image/png" => "png",
            "image/jpeg" => "jpg",
            "image/webp" => "webp",
            _ => "pdf",
        };
        let name = PathBuf::from(a.name).with_extension(ext);
        write_new(&app, &name.to_string_lossy(), &bytes)?;
    }
    Ok(())
}
#[derive(Serialize, Deserialize)]
struct Bundle {
    version: u32,
    notes: Vec<Note>,
    assets: Vec<Asset>,
}
#[derive(Serialize, Deserialize)]
struct Archive {
    sha256: String,
    payload: String,
}
fn archive(c: &Connection) -> Result<Vec<u8>> {
    let total: i64 = c
        .query_row(
            "SELECT coalesce(sum(length(bytes)),0) FROM assets",
            [],
            |r| r.get(0),
        )
        .map_err(err)?;
    if total > MAX_ARCHIVE as i64 * 3 / 4 {
        return Err("附件总量超过备份上限".into());
    }
    let mut q = c.prepare("SELECT * FROM assets").map_err(err)?;
    let assets = q
        .query_map([], asset_row)
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    let payload = serde_json::to_string(&Bundle {
        version: 1,
        notes: all(c)?,
        assets,
    })
    .map_err(err)?;
    let bytes = serde_json::to_vec(&Archive {
        sha256: format!("{:x}", Sha256::digest(&payload)),
        payload,
    })
    .map_err(err)?;
    if bytes.len() > MAX_ARCHIVE {
        return Err("备份超过 128 MiB".into());
    }
    Ok(bytes)
}
fn validate_node(v: &Value, assets: &HashSet<&str>) -> Result<()> {
    match v["type"].as_str().ok_or("缺少文档类型")? {
        "asset" => {
            if !assets.contains(v["attrs"]["id"].as_str().ok_or("附件编号缺失")?) {
                return Err("附件缺失".into());
            }
        }
        "text" => {
            if v["text"].as_str().unwrap_or("").is_empty() {
                return Err("无效文字节点".into());
            }
        }
        "doc" | "paragraph" | "bulletList" | "orderedList" | "listItem" | "hardBreak" => (),
        _ => return Err("不支持的文档节点".into()),
    }
    if let Some(children) = v.get("content") {
        for child in children.as_array().ok_or("文档结构无效")? {
            validate_node(child, assets)?
        }
    }
    if let Some(marks) = v.get("marks") {
        for m in marks.as_array().ok_or("格式无效")? {
            if !matches!(
                m["type"].as_str(),
                Some("bold" | "italic" | "underline" | "strike" | "textStyle")
            ) {
                return Err("未知文字格式".into());
            }
        }
    }
    Ok(())
}
fn restore(c: &mut Connection, bytes: &[u8]) -> Result<usize> {
    let a: Archive = serde_json::from_slice(bytes).map_err(err)?;
    if format!("{:x}", Sha256::digest(&a.payload)) != a.sha256 {
        return Err("备份校验失败".into());
    }
    let mut b: Bundle = serde_json::from_str(&a.payload).map_err(err)?;
    if b.version != 1 {
        return Err("不支持的备份版本".into());
    }
    let tx = c.transaction().map_err(err)?;
    for item in &mut b.assets {
        add(&tx, item)?
    }
    let ids: HashSet<_> = b.assets.iter().map(|a| a.id.as_str()).collect();
    let count = b.notes.len();
    for mut n in b.notes {
        if Uuid::parse_str(&n.id).is_err() {
            return Err("便签编号错误".into());
        }
        n.view.validate()?;
        if let Some(doc) = &n.doc {
            if doc["type"] != "doc" {
                return Err("无效的富文本".into());
            }
            validate_node(doc, &ids)?;
        }
        if n.status == "visible" {
            n.status = "hidden".into()
        }
        insert(&tx, &n)?
    }
    tx.commit().map_err(err)?;
    Ok(count)
}
#[tauri::command]
pub async fn transfer(
    app: AppHandle,
    db: State<'_, Store>,
    action: String,
    text: Option<String>,
) -> Result<Option<String>> {
    match action.as_str() {
        "export" => {
            write_new(&app, "便签.txt", text.ok_or("没有正文")?.as_bytes())?;
            Ok(None)
        }
        "backup" => {
            let data = archive(&*db.lock()?)?;
            write_new(&app, "FoldNote.foldnote", &data)?;
            Ok(None)
        }
        "import" | "restore" => {
            let is_text = action == "import";
            let ext = if is_text { "txt" } else { "foldnote" };
            let Some(file) = app
                .dialog()
                .file()
                .add_filter(ext, &[ext])
                .blocking_pick_file()
            else {
                return Ok(None);
            };
            let size = if is_text {
                2 * 1024 * 1024
            } else {
                MAX_ARCHIVE
            };
            let mut bytes = Vec::new();
            fs::File::open(file.into_path().map_err(err)?)
                .map_err(err)?
                .take((size + 1) as u64)
                .read_to_end(&mut bytes)
                .map_err(err)?;
            if bytes.len() > size {
                return Err("导入文件过大".into());
            }
            if is_text {
                return String::from_utf8(bytes).map(Some).map_err(err);
            }
            let count = restore(&mut *db.lock()?, &bytes)?;
            Ok(Some(format!(
                "已恢复 {count} 张，请从显示便签或回收区打开。"
            )))
        }
        _ => Err("未知文件操作".into()),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn integrity_and_collision() {
        let d = tempfile::tempdir().unwrap();
        let a = Store::open(&d.path().join("a")).unwrap();
        let b = Store::open(&d.path().join("b")).unwrap();
        let mut item = Asset {
            id: Uuid::new_v4().to_string(),
            data: STANDARD.encode(include_bytes!("../icons/icon.png")),
            mime: "image/png".into(),
            name: "便签.png".into(),
        };
        add(&*a.lock().unwrap(), &mut item).unwrap();
        let mut bytes = archive(&*a.lock().unwrap()).unwrap();
        let mut c = b.lock().unwrap();
        assert_eq!(restore(&mut c, &bytes).unwrap(), 1);
        assert!(restore(&mut c, &bytes).is_err());
        bytes[15] ^= 1;
        assert!(restore(&mut c, &bytes).is_err());
        assert_eq!(all(&c).unwrap().len(), 2);
        assert!(classify(b"fake").is_err());
    }
}
