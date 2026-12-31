import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { emitTo, listen } from '@tauri-apps/api/event'
import { message } from '@tauri-apps/plugin-dialog'
import type { Note } from './logic'
export const win = getCurrentWindow()
export const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!
export const list = () => invoke<Note[]>('list')
export const create = () => invoke<void>('create')
export const caps = () => invoke<{ wayland: boolean; opacity: boolean }>('capabilities')
export const library = (page = 'list') => invoke<void>('library', { page })
export function report(error: unknown) {
  const el = $('#error')
  el.hidden = false
  el.textContent = '操作失败，点此重试保存 · ' + String(error)
  console.error(error)
}
export const info = (text: string) => message(text, { title: 'FoldNote' })
export const send = (id: string, action: string, data?: unknown) =>
  emitTo('note-' + id, 'action', { action, data })
export async function sync() {
  const pending = new Set((await list()).filter((n) => n.status === 'visible').map((n) => n.id))
  if (!pending.size) return
  const token = 'sync-' + crypto.randomUUID()
  let done!: () => void, fail!: (e: unknown) => void
  const ready = new Promise<void>((res, rej) => {
    done = res
    fail = rej
  })
  const unlisten = await listen<{ id: string; error?: string }>(token, (event) => {
    if (event.payload.error) fail(event.payload.error)
    pending.delete(event.payload.id)
    if (!pending.size) done()
  })
  const timeout = setTimeout(() => fail(Error('有便签未响应，请稍后重试。')), 8000)
  try {
    for (const id of pending) await send(id, 'sync', { token, to: win.label })
    await ready
  } finally {
    clearTimeout(timeout)
    unlisten()
  }
}
