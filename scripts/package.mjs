import { execFileSync } from 'node:child_process'
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  copyFileSync,
  readdirSync,
  existsSync,
  mkdtempSync,
} from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { createHash } from 'node:crypto'

const cross = process.argv.includes('--mingw')
const windows = cross || process.platform === 'win32'
const platform = windows ? 'windows-x64' : 'linux-x86_64'
const target = cross
  ? 'x86_64-pc-windows-gnu'
  : windows
    ? 'x86_64-pc-windows-msvc'
    : 'x86_64-unknown-linux-gnu'
const name = 'FoldNote-' + platform
const archive = name + (windows ? '.zip' : '.tar.gz')
function run(bin, args, opts = {}) {
  return execFileSync(bin, args, { stdio: 'inherit', ...opts })
}
const cargo = ['--manifest-path', 'src-tauri/Cargo.toml', '--locked']
if (cross) process.env.CARGO_TARGET_DIR = resolve('src-tauri/target/cross')
run('cargo', [
  'build',
  ...cargo,
  '--release',
  '--features',
  'custom-protocol',
  ...(cross ? ['--target', target] : []),
])
const from = join(
  process.env.CARGO_TARGET_DIR || 'src-tauri/target',
  cross ? target : '',
  'release',
)
mkdirSync('release', { recursive: true })
const staging = mkdtempSync('release/staging-')
const dir = join(staging, name)
mkdirSync(dir)
const binary = 'foldnote' + (windows ? '.exe' : '')
for (const file of [binary, 'WebView2Loader.dll']) {
  if (file === binary || (windows && existsSync(join(from, file))))
    copyFileSync(join(from, file), join(dir, file))
}
copyFileSync('README.md', join(dir, 'README.md'))
if (!windows) {
  copyFileSync('src-tauri/icons/icon.png', join(dir, 'foldnote.png'))
  copyFileSync('scripts/foldnote.desktop', join(dir, 'foldnote.desktop'))
}
const metadata = JSON.parse(
  run('cargo', ['metadata', ...cargo, '--format-version', '1', '--filter-platform', target], {
    stdio: 'pipe',
    maxBuffer: 32 * 1024 * 1024,
  }),
)
let notes = 'FoldNote third-party software\n\n'
const licenses = new Map()
function notice(name, license, root) {
  notes += name + '  ' + (license || 'see package') + '\n'
  for (const file of readdirSync(root).filter((x) =>
    /^(licen[cs]e|copying|notice)([.-]|$)/i.test(x),
  )) {
    try {
      const text = readFileSync(join(root, file), 'utf8').trim()
      if (!text || text.includes('\0')) continue
      const key = createHash('sha256').update(text).digest('hex')
      if (!licenses.has(key)) licenses.set(key, { text, users: [] })
      licenses.get(key).users.push(name)
    } catch (e) {
      if (e.code !== 'EISDIR') throw e
    }
  }
}
for (const p of metadata.packages)
  if (p.source) notice(p.name + ' ' + p.version, p.license, dirname(p.manifest_path))
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'))
for (const [path, p] of Object.entries(lock.packages))
  if (path && !p.dev && existsSync(path))
    notice(path.replace(/^node_modules\//, '') + ' ' + p.version, p.license, path)
for (const { text, users } of licenses.values())
  notes += '\n----- ' + users.join(', ') + ' -----\n' + text + '\n'
writeFileSync(join(dir, 'THIRD-PARTY.txt'), notes)
if (windows && !cross)
  run('powershell.exe', [
    '-NoProfile',
    '-Command',
    "Compress-Archive -Path '" + dir + "' -DestinationPath 'release/" + archive + "' -Force",
  ])
else if (windows) run('zip', ['-qr', resolve('release', archive), name], { cwd: staging })
else run('tar', ['-czf', 'release/' + archive, '-C', staging, name])
console.log('release/' + archive)
