import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { ask } from '@tauri-apps/plugin-dialog'
import { currentMonitor } from '@tauri-apps/api/window'
import { EditorState } from '@tiptap/pm/state'
import { win, $, list, create, caps, send, sync, info, report } from './shared'
import { arrange, preview, type Note } from './logic'
import { schema, content } from './editor'
import { hits, plain, replace } from './search'
export async function start() {
  const platform = await caps()
  document.body.className = 'library'
  document.body.innerHTML = `
 <nav><button id="list">显示便签</button><button id="trash">回收区</button><button id="new">＋ 新建</button></nav>
 <div class="tools"><input type="search" id="filter" placeholder="查找所有便签" aria-label="查找"><label><input id="case" type="checkbox">Aa</label>
 <select id="sort" aria-label="排序"><option value="modified">最近修改</option><option value="created">最近创建</option><option value="color">颜色</option><option value="title">首行</option></select></div>
 <div id="bulk" hidden><div class="tools"><input id="replacement" placeholder="替换为"><button id="replace">预览全部替换</button></div></div>
 <main></main>
 <footer><button id="show">全部显示</button><button id="arrange">收起并排列</button><button id="quit">退出</button></footer>
 <div id="error" role="alert" hidden></div>`
  const filter = $<HTMLInputElement>('#filter'),
    exact = $<HTMLInputElement>('#case'),
    sort = $<HTMLSelectElement>('#sort')
  let trash = false,
    notes: Note[] = []
  const query = () => ({ term: filter.value, exact: exact.checked })
  const sorted = () =>
    notes
      .filter((n) => (trash ? n.status === 'trash' : n.status !== 'trash'))
      .sort((a, b) => {
        switch (sort.value) {
          case 'color':
            return a.view.style.color.localeCompare(b.view.style.color)
          case 'title':
            return preview(a.text).localeCompare(preview(b.text), 'zh')
          case 'created':
            return b.created - a.created
          default:
            return b.modified - a.modified
        }
      })
  async function refresh() {
    notes = await list()
    render()
  }
  async function reveal(n: Note, recover = false) {
    const q = query()
    await invoke('reveal', { id: n.id })
    if (recover || q.term) {
      if (n.status !== 'visible') await waitReady(n.id)
      if (recover) await send(n.id, 'recover')
      if (q.term) await send(n.id, 'find', { query: q })
    }
    await refresh()
  }
  function render() {
    const main = $('main')
    main.replaceChildren()
    const q = query()
    $('#bulk').hidden = !q.term || trash
    for (const n of sorted()) {
      const index = q.term
        ? q.exact
          ? n.text.indexOf(q.term)
          : n.text.toLocaleLowerCase().indexOf(q.term.toLocaleLowerCase())
        : 0
      if (index < 0) continue
      const row = document.createElement('article')
      row.dataset.color = n.view.style.color
      const open = document.createElement('button')
      const label = document.createElement('strong'),
        meta = document.createElement('small')
      label.textContent = preview(n.text)
      meta.textContent = q.term
        ? n.text.slice(Math.max(index - 16, 0), index + q.term.length + 24)
        : [
            trash
              ? '已删除'
              : n.status === 'hidden'
                ? '已隐藏'
                : n.view.folded
                  ? '已收起'
                  : '已展开',
            new Date(n.modified).toLocaleString(),
          ].join(' · ')
      open.append(label, meta)
      open.onclick = () => reveal(n)
      row.append(open)
      const recover = document.createElement('button')
      recover.textContent = trash ? '恢复' : '找回'
      recover.onclick = () => reveal(n, true)
      row.append(recover)
      main.append(row)
    }
    if (!main.children.length)
      main.textContent = q.term ? '没有匹配的便签' : trash ? '回收区为空' : '还没有便签'
  }
  async function page(name: string) {
    trash = name === 'trash'
    filter.value = ''
    filter.placeholder = trash ? '查找已删除便签' : '查找所有便签'
    $('#list').classList.toggle('active', !trash)
    $('#trash').classList.toggle('active', trash)
    if (name === 'search') {
      filter.value = await invoke<string>('search_term')
      filter.focus()
      filter.select()
    }
    await refresh()
  }
  async function batch() {
    await sync()
    await refresh()
    const q = query(),
      replacement = $<HTMLInputElement>('#replacement').value
    if (!q.term || trash) return
    const changes = sorted()
      .map((n) => {
        const state = EditorState.create({ schema, doc: schema.nodeFromJSON(content(n)) })
        const ranges = hits(state.doc, q)
        return { n, count: ranges.length, doc: replace(state.tr, ranges, replacement).doc }
      })
      .filter((c) => c.count)
    if (!changes.length) return info('没有可替换的正文。')
    const summary = changes
      .slice(0, 8)
      .map((c) => preview(c.n.text).slice(0, 30) + ' · ' + c.count + ' 处')
      .join('\n')
    if (
      !(await ask(
        '把「' +
          q.term +
          '」替换为「' +
          replacement +
          '」？\n共 ' +
          changes.length +
          ' 张，' +
          changes.reduce((t, c) => t + c.count, 0) +
          ' 处（含隐藏便签）。\n' +
          summary,
        { title: '确认全部替换' },
      ))
    )
      return
    for (const { n, doc } of changes) {
      if (n.status === 'visible') await send(n.id, 'replace', { query: q, replacement })
      else
        await invoke('replace_hidden', {
          id: n.id,
          stamp: n.modified,
          text: plain(doc),
          doc: doc.toJSON(),
        })
    }
    await sync()
    await refresh()
  }
  $('#replace').onclick = batch
  $('#list').onclick = () => page('list')
  $('#trash').onclick = () => page('trash')
  $('#new').onclick = () => create()
  $('#quit').onclick = () => invoke('quit')
  $('#show').onclick = async () => {
    for (const n of await list()) if (n.status === 'hidden') await invoke('reveal', { id: n.id })
    await refresh()
  }
  if (platform.wayland) {
    $('#arrange').textContent = '无法定位'
    $('#arrange').title = 'Wayland 下可手动拖放或逐张找回'
    $<HTMLButtonElement>('#arrange').disabled = true
  }
  $('#arrange').onclick = async () => {
    const m = await currentMonitor()
    if (!m || platform.wayland) return
    await sync()
    await refresh()
    const visible = sorted().filter((n) => n.status === 'visible')
    if (!visible.length) return
    const { size, position } = m.workArea
    const coords = arrange(
      visible.map((n) => Math.ceil(n.view.style.width * m.scaleFactor)),
      size.width,
      size.height,
      Math.ceil(28 * m.scaleFactor),
    )
    if (
      !(await ask('按当前排序收起并排列全部 ' + visible.length + ' 张可见便签？隐藏便签保持不变。'))
    )
      return
    for (const [i, n] of visible.entries())
      await send(n.id, 'move', { pos: [position.x + coords[i][0], position.y + coords[i][1]] })
  }
  filter.oninput = exact.onchange = sort.onchange = render
  $('#error').onclick = () => {
    $('#error').hidden = true
    refresh()
  }
  await listen<string>('page', (e) => page(e.payload))
  await listen('refresh', refresh)
  await win.onFocusChanged((e) => {
    if (e.payload) refresh()
  })
  document.onkeydown = (e) => {
    if (!e.ctrlKey) return
    if (e.key === 'n') create()
    if (e.key === 'q') invoke('quit')
    if (e.key.toLowerCase() === 'f') {
      e.preventDefault()
      filter.focus()
    }
  }
  await page(location.hash.slice(1))
  await win.show()
}
async function waitReady(id: string) {
  const started = Date.now()
  while (Date.now() - started < 8000) {
    const { getAllWindows } = await import('@tauri-apps/api/window')
    const w = (await getAllWindows()).find((w) => w.label === 'note-' + id)
    if (w && (await w.isVisible())) return
    await new Promise((resolve) => setTimeout(resolve, 80))
  }
  throw Error('打开便签超时')
}
