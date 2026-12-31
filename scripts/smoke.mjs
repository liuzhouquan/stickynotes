import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { build } from 'vite'
const windows = process.platform === 'win32'
const identifier = 'io.github.liuzhouquan.foldnote.tests'
const data = windows
  ? process.env.APPDATA
  : process.env.XDG_DATA_HOME || join(process.env.HOME, '.local', 'share')
const env = {
  ...process.env,
  TAURI_CONFIG: JSON.stringify({ identifier, build: { frontendDist: '../dist-smoke' } }),
}
await build({ mode: 'smoke', build: { outDir: 'dist-smoke' } })
const opts = { stdio: 'inherit', env }
execFileSync(
  'cargo',
  ['build', '--locked', '--features', 'custom-protocol', '--manifest-path', 'src-tauri/Cargo.toml'],
  opts,
)
const target = process.env.CARGO_TARGET_DIR || 'src-tauri/target'
const started = Date.now()
execFileSync(join(target, 'debug', windows ? 'foldnote.exe' : 'foldnote'), [], {
  ...opts,
  timeout: 120000,
})
const db = new DatabaseSync(join(data, identifier, 'notes.sqlite3'), { readOnly: true })
const row = db.prepare('SELECT text,modified FROM notes ORDER BY modified DESC LIMIT 1').get()
console.log(row.text)
if (!row.text.startsWith('PASS ') || row.modified < started) process.exitCode = 1
