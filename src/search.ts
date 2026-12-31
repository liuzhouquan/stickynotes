import type { Node as Doc } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'
export interface Query {
  term: string
  exact: boolean
}
export function matches(text: string, { term, exact }: Query) {
  if (!term) return []
  return [
    ...text.matchAll(new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), exact ? 'gu' : 'giu')),
  ].map((m) => m.index!)
}
export function hits(doc: Doc, q: Query) {
  const ranges: { from: number; to: number }[] = []
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true
    const block = node.textBetween(0, node.content.size, '', '\uFFFC')
    for (const i of matches(block, q)) {
      if (block.slice(i, i + q.term.length).includes('\uFFFC')) continue
      const from = pos + 1 + i
      ranges.push({ from, to: from + q.term.length })
    }
    return false
  })
  return ranges
}
export function replace(tr: Transaction, ranges: { from: number; to: number }[], value: string) {
  for (const { from, to } of [...ranges].reverse()) {
    if (!value) tr.delete(from, to)
    else
      tr.replaceWith(
        from,
        to,
        tr.doc.type.schema.text(value, tr.doc.resolve(from).marksAcross(tr.doc.resolve(to)) ?? []),
      )
  }
  return tr
}
export function literal(text: string) {
  return {
    type: 'doc',
    content: text
      .split(/\r\n?|\n/)
      .map((line) =>
        line
          ? { type: 'paragraph', content: [{ type: 'text', text: line }] }
          : { type: 'paragraph' },
      ),
  }
}
export function plain(doc: Doc) {
  const lines: string[] = []
  doc.descendants((node) => {
    if (node.isTextblock) {
      lines.push(
        node.textBetween(0, node.content.size, '', (leaf) =>
          leaf.type.name === 'hardBreak' ? '\n' : '〔' + leaf.attrs.name + '〕',
        ),
      )
      return false
    }
    return true
  })
  return lines.join('\n')
}
