use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    path::Path,
    sync::{Mutex, MutexGuard},
    time::{SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

pub type Result<T> = std::result::Result<T, String>;
pub fn err(e: impl ToString) -> String {
    e.to_string()
}
pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(default)]
pub struct Style {
    pub color: String,
    pub width: f64,
    pub height: f64,
    pub font: String,
    pub size: u8,
    pub opacity: u8,
    pub pinned: bool,
}
impl Default for Style {
    fn default() -> Self {
        Self {
            color: "yellow".into(),
            width: 320.,
            height: 220.,
            font: "system-ui".into(),
            size: 16,
            opacity: 100,
            pinned: false,
        }
    }
}
#[derive(Clone, Serialize, Deserialize, Debug, Default)]
#[serde(default)]
pub struct View {
    pub style: Style,
    pub pos: Option<[i32; 2]>,
    pub screen: Option<String>,
    pub folded: bool,
    pub maximized: bool,
}
impl View {
    pub fn validate(&self) -> Result<()> {
        let s = &self.style;
        if !matches!(
            s.color.as_str(),
            "yellow" | "blue" | "rose" | "green" | "lilac" | "white"
        ) || !matches!(s.font.as_str(), "system-ui" | "serif" | "monospace")
            || !(164.0..=16384.).contains(&s.width)
            || !(108.0..=16384.).contains(&s.height)
            || !(40..=100).contains(&s.opacity)
            || !(10..=72).contains(&s.size)
        {
            return Err("窗口参数超出范围".into());
        }
        Ok(())
    }
}
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Note {
    pub id: String,
    pub text: String,
    #[serde(default)]
    pub doc: Option<Value>,
    pub created: u64,
    pub modified: u64,
    pub status: String,
    pub view: View,
}
impl Note {
    pub fn new(style: Style) -> Self {
        let time = now();
        Self {
            id: Uuid::new_v4().to_string(),
            text: String::new(),
            doc: None,
            created: time,
            modified: time,
            status: "visible".into(),
            view: View {
                style,
                ..Default::default()
            },
        }
    }
}
pub struct Store(Mutex<Connection>);
pub fn insert(c: &Connection, n: &Note) -> Result<()> {
    c.execute(
        "INSERT INTO notes(id,text,created,modified,status,view,doc) VALUES(?,?,?,?,?,?,?)",
        params![
            n.id,
            n.text,
            n.created,
            n.modified,
            n.status,
            serde_json::to_string(&n.view).map_err(err)?,
            n.doc.as_ref().map(Value::to_string)
        ],
    )
    .map_err(err)?;
    Ok(())
}
pub fn all(c: &Connection) -> Result<Vec<Note>> {
    load(c, None)
}
fn load(c: &Connection, id: Option<&str>) -> Result<Vec<Note>> {
    let mut q = c
        .prepare("SELECT id,text,created,modified,status,view,doc FROM notes WHERE ?1 IS NULL OR id=?1 ORDER BY created,id")
        .map_err(err)?;
    let mut notes = Vec::new();
    let mut rows = q.query([id]).map_err(err)?;
    while let Some(row) = rows.next().map_err(err)? {
        notes.push(Note {
            id: row.get(0).map_err(err)?,
            text: row.get(1).map_err(err)?,
            created: row.get(2).map_err(err)?,
            modified: row.get(3).map_err(err)?,
            status: row.get(4).map_err(err)?,
            view: serde_json::from_str(&row.get::<_, String>(5).map_err(err)?).map_err(err)?,
            doc: row
                .get::<_, Option<String>>(6)
                .map_err(err)?
                .map(|s| serde_json::from_str(&s))
                .transpose()
                .map_err(err)?,
        });
    }
    Ok(notes)
}
impl Store {
    pub fn lock(&self) -> Result<MutexGuard<'_, Connection>> {
        self.0.lock().map_err(err)
    }
    pub fn open(path: &Path) -> Result<Self> {
        let mut c = Connection::open(path).map_err(err)?;
        let version: u32 = c
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .map_err(err)?;
        if version > 2 {
            return Err("数据库版本过新，请更新应用".into());
        }
        if version < 2 {
            if version > 0 {
                c.backup(
                    "main",
                    path.with_extension(format!("v{version}-{}.bak", now())),
                    None,
                )
                .map_err(err)?
            }
            let tx = c.transaction().map_err(err)?;
            if version == 0 {
                tx.execute_batch("CREATE TABLE notes(id TEXT PRIMARY KEY,text TEXT NOT NULL,created INTEGER NOT NULL,modified INTEGER NOT NULL,status TEXT NOT NULL CHECK(status IN ('visible','hidden','trash')),view TEXT NOT NULL);
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);").map_err(err)?;
            }
            tx.execute_batch(
                "ALTER TABLE notes ADD COLUMN doc TEXT;
 CREATE TABLE assets(id TEXT PRIMARY KEY,name TEXT NOT NULL,mime TEXT NOT NULL,bytes BLOB NOT NULL);
 PRAGMA user_version=2;",
            )
            .map_err(err)?;
            if version == 0 {
                insert(&tx, &Note::new(Style::default()))?
            }
            tx.commit().map_err(err)?;
        }
        Ok(Self(Mutex::new(c)))
    }
    pub fn list(&self) -> Result<Vec<Note>> {
        all(&*self.lock()?)
    }
    pub fn current(&self, id: &str) -> Result<(Note, usize)> {
        let c = self.lock()?;
        let n = load(&c, Some(id))?.pop().ok_or("便签不存在")?;
        let index = c
            .query_row(
                "SELECT count(*) FROM notes WHERE status='visible' AND (created,id)<(?,?)",
                params![n.created, n.id],
                |r| r.get(0),
            )
            .map_err(err)?;
        Ok((n, index))
    }
    pub fn create(&self) -> Result<Note> {
        let c = self.lock()?;
        let json: Option<String> = c
            .query_row("SELECT value FROM settings WHERE key='style'", [], |r| {
                r.get(0)
            })
            .optional()
            .map_err(err)?;
        let n = Note::new(
            json.map(|s| serde_json::from_str(&s))
                .transpose()
                .map_err(err)?
                .unwrap_or_default(),
        );
        insert(&c, &n)?;
        Ok(n)
    }
    pub fn status(&self, id: &str, status: &str) -> Result<()> {
        updated(
            self.lock()?
                .execute("UPDATE notes SET status=? WHERE id=?", [status, id])
                .map_err(err)?,
        )
    }
    pub fn view(&self, id: &str, view: &View) -> Result<()> {
        view.validate()?;
        updated(
            self.lock()?
                .execute(
                    "UPDATE notes SET view=? WHERE id=? AND status='visible'",
                    params![serde_json::to_string(view).map_err(err)?, id],
                )
                .map_err(err)?,
        )
    }
    pub fn content(&self, id: &str, text: &str, doc: Option<Value>) -> Result<u64> {
        let t = now();
        updated(
            self.lock()?
                .execute(
                    "UPDATE notes SET text=?,doc=?,modified=? WHERE id=? AND status='visible'",
                    params![text, doc.map(|d| d.to_string()), t, id],
                )
                .map_err(err)?,
        )?;
        Ok(t)
    }
}
fn updated(rows: usize) -> Result<()> {
    if rows == 1 {
        Ok(())
    } else {
        Err("便签已关闭或不存在，内容仍在编辑器中".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restart_and_tombstone() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("db");
        let db = Store::open(&p).unwrap();
        let first = db.list().unwrap().remove(0);
        let second = db.create().unwrap();
        let stamp = db.content(&first.id, "  <code> & 中文🙂\n", None).unwrap();
        let mut v = first.view.clone();
        v.folded = true;
        v.pos = Some([-600, 120]);
        v.style.height = 387.;
        db.view(&first.id, &v).unwrap();
        db.status(&second.id, "trash").unwrap();
        assert!(db.content(&second.id, "stale", None).is_err());
        drop(db);
        let notes = Store::open(&p).unwrap().list().unwrap();
        assert_eq!(notes.len(), 2);
        let n = notes.iter().find(|n| n.id == first.id).unwrap();
        assert_eq!(n.modified, stamp);
        assert_eq!(n.text, "  <code> & 中文🙂\n");
        assert!(n.view.folded);
        assert_eq!(n.view.style.height, 387.);
        assert_eq!(n.view.pos, Some([-600, 120]));
    }
    #[test]
    fn migration_keeps_literal_text() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("db");
        let c = Connection::open(&p).unwrap();
        c.execute_batch("CREATE TABLE notes(id TEXT PRIMARY KEY,text TEXT,created INTEGER,modified INTEGER,status TEXT,view TEXT);
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
 INSERT INTO notes VALUES('a','<b>&',1,2,'hidden','{}');PRAGMA user_version=1;").unwrap();
        drop(c);
        let db = Store::open(&p).unwrap();
        let n = db.list().unwrap().remove(0);
        assert_eq!(n.text, "<b>&");
        assert!(n.doc.is_none());
        assert_eq!(n.status, "hidden");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2);
        db.lock()
            .unwrap()
            .execute_batch("PRAGMA query_only=ON;")
            .unwrap();
        assert!(db.status("a", "visible").is_err());
    }
}
