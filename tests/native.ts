import type { Editor } from '@tiptap/core'
import { invoke } from '@tauri-apps/api/core'
import { getIdentifier } from '@tauri-apps/api/app'
import { win, $ } from '../src/shared'

export async function check(
  editor: Editor,
  toggle: (fold: boolean) => Promise<void>,
  flush: () => Promise<void>,
  wayland: boolean,
) {
  if ((await getIdentifier()) !== 'io.github.liuzhouquan.foldnote.tests')
    throw Error('Use an isolated test build')
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  const size = async () => (await win.innerSize()).toLogical(await win.scaleFactor())
  const wait = async (folded: boolean) => {
    for (let i = 0; i < 80; i++) {
      const h = (await size()).height
      if (folded ? h < 40 : h >= 108) return
      await pause(25)
    }
    throw Error('window height ' + (await size()).height + ' folded=' + folded)
  }
  const platform = wayland ? 'wayland' : navigator.platform
  let result = 'PASS ' + platform
  try {
    await pause(500)
    await toggle(false)
    editor.commands.setContent({
      type: 'doc',
      content: Array.from({ length: 40 }, (_, i) => ({
        type: 'paragraph',
        content: [{ type: 'text', text: i + ' 中文 <code> & 🙂 ' + '長'.repeat(60) }],
      })),
    })
    await pause(600)
    editor.commands.setTextSelection(1)
    editor.commands.insertContent('undo')
    editor.commands.setTextSelection({ from: 2, to: 5 })
    const main = $('main')
    main.scrollTop = 42
    await pause(100)
    const scroll = main.scrollTop
    if (scroll < 1) throw Error('not scrolled')
    const title = $('#title')
    if (
      title.clientWidth >= title.scrollWidth ||
      getComputedStyle(title).textOverflow !== 'ellipsis'
    )
      throw Error('ellipsis')
    const before = await size()
    for (let i = 0; i < 50; i++) {
      await toggle(true)
      await wait(true)
      await toggle(false)
      await wait(false)
      const after = await size()
      if (Math.abs(main.scrollTop - scroll) > 1)
        throw Error('scroll at ' + i + ' ' + main.scrollTop)
      if (Math.abs(after.height - before.height) > 1 || Math.abs(after.width - before.width) > 1)
        throw Error('size at ' + i + ' ' + after.width + 'x' + after.height)
      if (editor.state.selection.from !== 2 || editor.state.selection.to !== 5)
        throw Error('selection at ' + i)
    }
    if (!editor.commands.undo() || editor.getText().startsWith('undo')) throw Error('undo')
    result += ' 50 cycles, scroll, selection, undo, ellipsis, ' + before.width + 'x' + before.height
  } catch (e) {
    result = 'FAIL ' + platform + ' ' + String(e)
  }
  editor.commands.setContent({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: result }] }],
  })
  await flush()
  await win.setTitle(result)
  await pause(500)
  await invoke('quit')
}
