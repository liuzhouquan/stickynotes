import { Editor, Node, getSchema, type JSONContent } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { TextStyleKit } from '@tiptap/extension-text-style'
import { invoke } from '@tauri-apps/api/core'
import { literal, plain, hits, replace, type Query } from './search'
import { $, report } from './shared'
import type { Note } from './logic'

type Asset = { id: string; name: string; mime: string; data: string }
const Attachment = Node.create({
  name: 'asset',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes: () => ({
    id: { default: null },
    name: { default: '附件' },
    mime: { default: null },
  }),
  renderHTML: ({ node }) => ['span', {}, '〔' + node.attrs.name + '〕'],
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement('span')
      dom.className = 'attachment'
      const { id, mime, name } = node.attrs
      const pdf = mime === 'application/pdf'
      const action = (openPdf: boolean) => invoke('file_action', { id, openPdf }).catch(report)
      if (pdf) {
        const open = document.createElement('button')
        open.textContent = 'PDF · ' + name
        open.onclick = () => action(true)
        dom.append(open)
      } else {
        const image = document.createElement('img')
        image.alt = name
        dom.append(image)
        invoke<Asset>('asset', { id })
          .then((a) => (image.src = 'data:' + a.mime + ';base64,' + a.data))
          .catch(report)
      }
      const save = document.createElement('button')
      save.textContent = '另存为'
      save.onclick = () => action(false)
      dom.append(save)
      return { dom, stopEvent: (e) => e.target instanceof HTMLButtonElement }
    }
  },
})
export const extensions = [
  StarterKit.configure({
    link: false,
    heading: false,
    code: false,
    codeBlock: false,
    blockquote: false,
    horizontalRule: false,
    trailingNode: false,
  }),
  TextStyleKit,
  Attachment,
]
export const schema = getSchema(extensions)
export const content = (n: Note) => (n.doc as JSONContent | null) ?? literal(n.text)
export function makeEditor(n: Note, change: () => void) {
  async function attach(files: File[]) {
    for (const f of files) {
      if (f.size > 12 * 1024 * 1024) throw Error('附件超过 12 MiB')
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result).split(',')[1])
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(f)
      })
      const a = await invoke<Asset>('attach', { name: f.name, data })
      editor.chain().focus().insertContent({ type: 'asset', attrs: a }).run()
    }
  }
  const editor: Editor = new Editor({
    element: $('main'),
    extensions,
    content: content(n),
    enableInputRules: false,
    enablePasteRules: false,
    onUpdate: change,
    editorProps: {
      attributes: {
        'aria-label': '便签正文',
        spellcheck: 'false',
        role: 'textbox',
        'aria-multiline': 'true',
      },
      handlePaste: (_, event) => {
        const d = event.clipboardData
        if (!d) return false
        if (d.files.length) attach([...d.files]).catch(report)
        else {
          const text = d.getData('text/plain')
          if (text) editor.commands.insertContent(literal(text).content)
        }
        return true
      },
      handleDrop: (_, event, _slice, moved) => {
        if (moved) return false
        const d = event.dataTransfer
        if (d?.files.length) attach([...d.files]).catch(report)
        else if (d?.getData('text/plain'))
          editor.commands.insertContent(literal(d.getData('text/plain')).content)
        return true
      },
      handleKeyDown: (_, e) => {
        if (e.key === 'Tab' && !editor.isActive('listItem') && !e.shiftKey) {
          editor.commands.insertContent({ type: 'text', text: '\t' })
          return true
        }
        return false
      },
    },
  })
  return editor
}

export function searchBar(editor: Editor) {
  const bar = $('#find')
  const input = $<HTMLInputElement>('#term'),
    replacement = $<HTMLInputElement>('#replacement'),
    exact = $<HTMLInputElement>('#exact')
  const query = () => ({ term: input.value, exact: exact.checked })
  function go(dir = 1, first = false) {
    const all = hits(editor.state.doc, query()),
      sel = editor.state.selection
    const i = first
      ? 0
      : dir > 0
        ? all.findIndex((r) => r.from >= sel.to)
        : all.map((r) => r.to <= sel.from).lastIndexOf(true)
    const index = i === -1 ? (dir > 0 ? 0 : all.length - 1) : i
    $('#count').textContent = all.length ? index + 1 + '/' + all.length : '0/0'
    if (all[index]) editor.chain().setTextSelection(all[index]).scrollIntoView().run()
  }
  function apply(all: boolean) {
    const sel = editor.state.selection
    const ranges = hits(editor.state.doc, query()).filter(
      (r) => all || (r.from === sel.from && r.to === sel.to),
    )
    if (ranges.length) editor.view.dispatch(replace(editor.state.tr, ranges, replacement.value))
    go()
  }
  input.oninput = exact.onchange = () => go(1, true)
  input.onkeydown = (e) => {
    if (e.key === 'Enter') go(e.shiftKey ? -1 : 1)
  }
  $('#prev').onclick = () => go(-1)
  $('#next').onclick = () => go()
  $('#one').onclick = () => apply(false)
  $('#every').onclick = () => apply(true)
  $('#end').onclick = () => {
    bar.hidden = true
    editor.commands.focus()
  }
  return (q?: Query) => {
    bar.hidden = false
    const { from, to } = editor.state.selection
    input.value = q?.term ?? (editor.state.doc.textBetween(from, to) || input.value)
    exact.checked = q?.exact ?? exact.checked
    input.focus()
    input.select()
    go(1, true)
    if (q) editor.commands.focus()
  }
}
export function formats(editor: Editor) {
  const chain = () => editor.chain().focus()
  const item = (text: string, action: () => unknown) => ({ text, action })
  return [
    item('撤销   Ctrl+Z', () => chain().undo().run()),
    item('重做', () => chain().redo().run()),
    item('粗体   Ctrl+B', () => chain().toggleBold().run()),
    item('斜体   Ctrl+I', () => chain().toggleItalic().run()),
    item('下划线   Ctrl+U', () => chain().toggleUnderline().run()),
    {
      text: '字体',
      items: ['system-ui', 'serif', 'monospace'].map((f, i) =>
        item(['系统', '衬线', '等宽'][i], () => chain().setFontFamily(f).run()),
      ),
    },
    {
      text: '字号',
      items: [12, 14, 16, 18, 22, 28, 36].map((s) =>
        item(s + ' px', () =>
          chain()
            .setFontSize(s + 'px')
            .run(),
        ),
      ),
    },
    {
      text: '文字颜色',
      items: ['#302f27', '#b63525', '#16599d', '#126b49'].map((c, i) =>
        item(['墨黑', '砖红', '海蓝', '松绿'][i], () => chain().setColor(c).run()),
      ),
    },
    item('项目符号', () => chain().toggleBulletList().run()),
    item('编号列表', () => chain().toggleOrderedList().run()),
    item('清除格式', () => chain().unsetAllMarks().clearNodes().run()),
  ]
}
