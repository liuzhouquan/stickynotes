import {
  currentMonitor,
  availableMonitors,
  primaryMonitor,
  LogicalSize,
  PhysicalPosition,
} from '@tauri-apps/api/window'
import { clamp, type View } from './logic'
import { win, $ } from './shared'
export const strip = () => $('header').offsetHeight + 2
export async function locate(v: View, index: number, recover = false) {
  const screens = await availableMonitors()
  const m =
    (!recover &&
      v.pos &&
      screens.find(
        (m) =>
          m.name === v.screen &&
          v.pos![0] >= m.position.x &&
          v.pos![0] < m.position.x + m.size.width &&
          v.pos![1] >= m.position.y &&
          v.pos![1] < m.position.y + m.size.height,
      )) ||
    (await primaryMonitor()) ||
    screens[0]
  if (!m) return
  const { position: p, size: s } = m.workArea
  const offset = (index % 12) * 36 + 64
  const [x, y] = (!recover && v.pos) || [p.x + offset, p.y + offset]
  await win.setPosition(
    new PhysicalPosition(
      Math.round(clamp(x, p.x, s.width, v.style.width * m.scaleFactor)),
      Math.round(clamp(y, p.y, s.height, (v.folded ? strip() : v.style.height) * m.scaleFactor)),
    ),
  )
}
export async function measure(v: View, wayland: boolean) {
  if ((await win.isMinimized()) || (await win.isMaximized())) return
  const size = (await win.innerSize()).toLogical(await win.scaleFactor())
  if (size.width >= 164 && !v.maximized) v.style.width = size.width
  if (!v.folded && !v.maximized && size.height >= 108) v.style.height = size.height
  if (!wayland) {
    const p = await win.outerPosition()
    v.pos = [p.x, p.y]
    v.screen = (await currentMonitor())?.name ?? null
  }
}
export async function sizeWindow(v: View) {
  const h = strip()
  if (!v.folded) await win.setMaxSize(null)
  await win.setMinSize(new LogicalSize(164, v.folded ? h : 108))
  if (v.folded) await win.setMaxSize(new LogicalSize(16384, h))
  const target = v.folded ? h : v.style.height
  await win.setSize(new LogicalSize(v.style.width, target))
  // Compositors can acknowledge the intermediate minimum before the final height.
  const scale = await win.scaleFactor()
  for (let i = 0; i < 24; i++) {
    if (Math.abs((await win.innerSize()).height / scale - target) < 1) break
    await new Promise((resolve) => setTimeout(resolve, 12))
  }
}
export function installDrag(toggle: () => void) {
  const title = $('#title')
  let origin: MouseEvent | undefined
  title.ondblclick = (e) => {
    e.preventDefault()
    toggle()
  }
  title.onmousedown = (e) => {
    if (e.button === 0) origin = e
  }
  window.onmouseup = () => {
    origin = undefined
  }
  window.onmousemove = (e) => {
    if (
      origin &&
      e.buttons === 1 &&
      Math.hypot(e.screenX - origin.screenX, e.screenY - origin.screenY) >= 4
    ) {
      origin = undefined
      win.startDragging()
    }
  }
}
export function edges() {
  for (const dir of [
    'North',
    'South',
    'East',
    'West',
    'NorthEast',
    'NorthWest',
    'SouthEast',
    'SouthWest',
  ] as const) {
    const el = document.createElement('div')
    const x = dir.includes('West') ? 'left' : dir.includes('East') ? 'right' : ''
    const y = dir.includes('North') ? 'top' : dir.includes('South') ? 'bottom' : ''
    el.className = y ? 'edge vertical' : 'edge'
    el.style.cssText =
      (x ? x + ':0;width:' + (y ? 7 : 4) + 'px' : 'left:7px;right:7px') +
      ';' +
      (y ? y + ':0;height:' + (x ? 7 : 3) + 'px' : 'top:7px;bottom:7px') +
      ';cursor:' +
      dir.replace(/[a-z]/g, '').toLowerCase() +
      '-resize'
    el.onmousedown = (e) => {
      if (e.button === 0) win.startResizeDragging(dir)
    }
    document.body.append(el)
  }
}
