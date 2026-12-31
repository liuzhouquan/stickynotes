import './style.css'
import { invoke } from '@tauri-apps/api/core'
import { emitTo, listen } from '@tauri-apps/api/event'
import { PhysicalPosition } from '@tauri-apps/api/window'
import { Menu } from '@tauri-apps/api/menu'
import { ask } from '@tauri-apps/plugin-dialog'
import { win, $, create, list, send, sync, caps, library, report, info } from './shared'
import { makeEditor, searchBar, formats } from './editor'
import { hits, plain, replace, literal, type Query } from './search'
import { colors, preview, type Note } from './logic'
import { Saver } from './save'
import { sizeWindow, measure, locate, edges, installDrag } from './geometry'

window.onunhandledrejection = (e) => report(e.reason)
async function note() {
  const id = win.label.slice(5)
  const [platform, [n, index]] = await Promise.all([caps(), invoke<[Note, number]>('current')])
  const v = n.view,
    s = v.style
  const fold = $('#fold'),
    title = $('#title'),
    main = $('main')
  let savedScroll = 0,
    changing = false,
    closing = false
  const paint = () => {
    document.body.dataset.color = s.color
    document.body.classList.toggle('folded', v.folded)
    main.style.fontFamily = s.font
    main.style.fontSize = s.size + 'px'
    fold.title = (v.folded ? '展开' : '收起') + '   Ctrl+M'
    fold.setAttribute('aria-label', fold.title)
  }
  const timestamps = () =>
    ($('header').title =
      '创建于 ' +
      new Date(n.created).toLocaleString() +
      '\n修改于 ' +
      new Date(n.modified).toLocaleString())
  function update() {
    const line = preview(n.text)
    if (title.textContent !== line) {
      title.textContent = line
      win.setTitle('FoldNote · ' + line.slice(0, 70))
    }
  }
  const editor = makeEditor(n, () => {
    n.text = plain(editor.state.doc)
    update()
    bodySave.change()
  })
  const find = searchBar(editor)
  const bodySave = new Saver(async () => {
    n.modified = await invoke<number>('edit', { text: n.text, doc: editor.getJSON() })
    timestamps()
  }, report)
  const viewSave = new Saver(async () => {
    await invoke('geometry', { view: v })
  }, report)
  async function flush() {
    await bodySave.flush()
    await viewSave.flush()
    $('#error').hidden = true
  }
  $('#error').onclick = () => flush().catch(report)
  let resizeTimer: number | undefined
  async function capture() {
    if (changing || closing) return
    await measure(v, platform.wayland)
    viewSave.change()
  }
  const moved = () => {
    clearTimeout(resizeTimer)
    if (!changing && !closing) resizeTimer = window.setTimeout(() => capture().catch(report), 180)
  }
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 70))
  async function toggle(target = !v.folded, focus = true) {
    if (changing || target === v.folded) return
    changing = true
    clearTimeout(resizeTimer)
    try {
      if (!target && !v.maximized) await measure(v, platform.wayland)
      if (target) {
        savedScroll = main.scrollTop
        await measure(v, platform.wayland)
        if (await win.isMaximized()) {
          v.maximized = true
          await win.unmaximize()
          await settle()
        }
      }
      v.folded = target
      if (target) paint()
      await sizeWindow(v)
      if (!target && v.maximized) await win.maximize()
      paint()
      if (!target) {
        if (focus) editor.view.focus()
        main.scrollTop = savedScroll
      }
      viewSave.change()
    } finally {
      changing = false
    }
  }
  async function maximize() {
    if (v.folded) await toggle(false)
    if (await win.isMaximized()) {
      await win.unmaximize()
      v.maximized = false
    } else {
      await capture()
      await win.maximize()
      v.maximized = true
    }
    viewSave.change()
  }
  async function dismiss(trash = false) {
    if (closing) return
    if (trash && !(await ask('将这张便签移入回收区？可在菜单中恢复。', { title: '删除便签' })))
      return
    await capture()
    closing = true
    editor.setEditable(false, false)
    try {
      await flush()
      await invoke('dismiss', { trash })
    } catch (e) {
      closing = false
      editor.setEditable(true, false)
      report(e)
    }
  }
  await win.onCloseRequested((e) => {
    e.preventDefault()
    dismiss()
  })
  await listen('flush-exit', async () => {
    editor.setEditable(false, false)
    try {
      await capture()
      await flush()
      await invoke('flushed', { ok: true })
    } catch (e) {
      report(e)
      await invoke('flushed', { ok: false })
    }
  })
  await listen('cancel-exit', () => editor.setEditable(true, false))
  type Payload = {
    action: string
    data: { token: string; to: string; pos: number[]; query: Query; replacement: string }
  }
  await listen<Payload>('action', async ({ payload: { action, data } }) => {
    switch (action) {
      case 'sync':
        try {
          await capture()
          await flush()
          await emitTo(data.to, data.token, { id })
        } catch (e) {
          report(e)
          await emitTo(data.to, data.token, { id, error: String(e) })
        }
        break
      case 'fold':
        await toggle(true, false)
        break
      case 'expand':
        await toggle(false, false)
        break
      case 'hide':
        await dismiss()
        break
      case 'move':
        await toggle(true, false)
        if (!platform.wayland) await win.setPosition(new PhysicalPosition(data.pos[0], data.pos[1]))
        break
      case 'recover':
        await toggle(false)
        if (!platform.wayland) await locate(v, 0, true)
        await win.setFocus()
        break
      case 'find':
        await toggle(false)
        find(data.query)
        break
      case 'replace':
        editor.view.dispatch(
          replace(editor.state.tr, hits(editor.state.doc, data.query), data.replacement),
        )
        await bodySave.flush()
        break
    }
  })
  async function batch(action: string) {
    for (const n of await list()) if (n.status === 'visible') await send(n.id, action)
  }
  function style(fn: () => void) {
    fn()
    paint()
    viewSave.change()
  }
  async function pin() {
    await win.setAlwaysOnTop(!s.pinned)
    style(() => (s.pinned = !s.pinned))
  }
  async function opacity(percent: number) {
    await invoke('opacity', { percent })
    style(() => (s.opacity = percent))
  }
  async function globalFind() {
    const { from, to } = editor.state.selection
    const term = editor.state.doc.textBetween(from, to)
    await flush()
    await invoke('library', { page: 'search', term })
  }
  async function findHere() {
    await toggle(false)
    find()
  }
  async function files(action: string) {
    if (action === 'export' && !(await ask('仅导出 UTF-8 纯文本，格式与附件文件不会导出。继续？')))
      return
    if (action === 'backup') await sync()
    if (
      action === 'restore' &&
      !(await ask('恢复到隐藏列表，回收区内容保留原状态。遇到重复编号将取消整批恢复。继续？'))
    )
      return
    const result = await invoke<string | null>('transfer', { action, text: n.text })
    if (result === null) return
    if (action === 'import') {
      await toggle(false)
      editor.chain().focus().insertContent(literal(result).content).run()
    }
    if (action === 'restore') {
      await info(result)
      await library()
    }
  }

  let popup: Menu | undefined
  async function menu(body = false) {
    const item = (text: string, action: () => unknown) => ({ text, action })
    const styles = [
      {
        text: '纸张颜色',
        items: Object.entries(colors).map(([k, label]) =>
          item((s.color === k ? '✓  ' : '') + label, () => style(() => (s.color = k))),
        ),
      },
      {
        text: '默认字体',
        items: ['system-ui', 'serif', 'monospace'].map((f, i) =>
          item(['系统', '衬线', '等宽'][i], () => style(() => (s.font = f))),
        ),
      },
      {
        text: '默认字号',
        items: [14, 16, 18, 22].map((size) =>
          item(size + ' px', () => style(() => (s.size = size))),
        ),
      },
      item('用作新便签默认样式', () => invoke('defaults', { view: v })),
      item('重置新便签样式', () => invoke('defaults')),
    ]
    const items = [
      item('新建便签   Ctrl+N', create),
      item(v.folded ? '展开   Ctrl+M' : '收起   Ctrl+M', () => toggle()),
      item(v.maximized ? '还原' : '最大化', maximize),
      ...(platform.wayland
        ? [{ text: '当前后端不支持置顶和排列', enabled: false }]
        : [item(s.pinned ? '✓  浮动在最前面' : '浮动在最前面', pin)]),
      ...(platform.opacity
        ? [
            {
              text: '不透明度',
              items: [100, 85, 70, 50].map((p) =>
                item(p === 100 ? '恢复不透明' : p + '%', () => opacity(p)),
              ),
            },
          ]
        : []),
      { text: '外观', items: styles },
      { text: '编辑与格式', items: formats(editor) },
      item('查找与替换   Ctrl+F', findHere),
      {
        text: '文件',
        items: [
          item('在光标处插入文本文件', () => files('import')),
          item('导出纯文本', () => files('export')),
          item('备份全部便签', () => files('backup')),
          item('恢复备份', () => files('restore')),
        ],
      },
      item('显示便签与排列', () => library()),
      {
        text: '所有便签',
        items: [
          item('全部收起', () => batch('fold')),
          item('全部展开', () => batch('expand')),
          item('全部隐藏', () => batch('hide')),
          item('全部显示', async () => {
            for (const n of await list())
              if (n.status === 'hidden') await invoke('reveal', { id: n.id })
          }),
          item('查找全部   Ctrl+Shift+F', globalFind),
        ],
      },
      item('回收区', () => library('trash')),
      item('删除本张…', () => dismiss(true)),
      item('关闭并隐藏   Ctrl+W', () => dismiss()),
      item('退出程序   Ctrl+Q', () => invoke('quit')),
    ]
    await popup?.close()
    popup = await Menu.new({ items: body ? formats(editor) : items })
    await popup.popup()
  }
  fold.onclick = () => toggle()
  fold.onmousedown = (e) => e.preventDefault()
  installDrag(() => toggle())
  edges()
  $('#more').onclick = () => menu()
  $('header').oncontextmenu = (e) => {
    e.preventDefault()
    menu()
  }
  main.oncontextmenu = (e) => {
    e.preventDefault()
    menu(true)
  }
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.isComposing) return
      if (e.key === 'Escape') $('#end').click()
      if (!e.ctrlKey || e.altKey) return
      const commands: Record<string, () => unknown> = {
        n: create,
        m: () => toggle(),
        w: () => dismiss(),
        q: () => invoke('quit'),
        f: () => (e.shiftKey ? globalFind() : findHere()),
      }
      const command = commands[e.key.toLowerCase()]
      if (command) {
        e.preventDefault()
        e.stopPropagation()
        command()
      }
    },
    true,
  )
  paint()
  update()
  timestamps()
  if (!platform.wayland) {
    await locate(v, index)
    if (s.pinned) await win.setAlwaysOnTop(true)
  }
  if (platform.opacity && s.opacity !== 100) await opacity(s.opacity)
  await sizeWindow(v)
  await win.show()
  if (v.maximized && !v.folded) await win.maximize()
  if (!v.folded) editor.view.focus()
  await win.onMoved(moved)
  await win.onResized(moved)
  moved()
  if (import.meta.env.MODE === 'smoke')
    await (await import('../tests/native')).check(editor, toggle, flush, platform.wayland)
}
async function boot() {
  if (win.label === 'library') await (await import('./library')).start()
  else await note()
}
boot().catch(async (e) => {
  await win.show()
  report(e)
})
