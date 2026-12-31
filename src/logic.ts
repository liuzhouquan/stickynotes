export type Style = {
  color: string
  width: number
  height: number
  size: number
  font: string
  opacity: number
  pinned: boolean
}
export type View = {
  style: Style
  pos: [number, number] | null
  screen: string | null
  folded: boolean
  maximized: boolean
}
export type Note = {
  id: string
  text: string
  doc: unknown
  created: number
  modified: number
  status: 'visible' | 'hidden' | 'trash'
  view: View
}
export const colors = {
  yellow: '浅黄',
  blue: '天蓝',
  rose: '樱粉',
  green: '薄荷',
  lilac: '浅紫',
  white: '灰白',
}
export function preview(text: string) {
  return text.split(/\r\n?|\n/, 1)[0].trim() || '空白便签'
}
export function clamp(pos: number, base: number, extent: number, size: number) {
  return Math.max(base, Math.min(pos, base + extent - size))
}
export function arrange(widths: number[], width: number, height: number, row: number) {
  let x = 0,
    y = 0,
    col = 0
  return widths.map((w) => {
    if (y + row > height) {
      x += col + 8
      y = 0
      col = 0
    }
    if (x + w > width || y + row > height)
      throw Error('当前屏幕空间不足，请先缩窄便签或减少可见张数。')
    const p = [x, y]
    col = Math.max(col, w)
    y += row + 5
    return p
  })
}
