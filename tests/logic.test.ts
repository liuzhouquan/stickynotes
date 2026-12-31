import { describe, it, expect, vi } from 'vitest'
import { arrange, clamp, preview } from '../src/logic'
import { matches, literal, plain, hits, replace } from '../src/search'
import { Saver } from '../src/save'
import { Schema } from '@tiptap/pm/model'
import { EditorState } from '@tiptap/pm/state'
const schema = new Schema({
  nodes: {
    doc: { content: 'paragraph+' },
    paragraph: { content: 'inline*' },
    text: { group: 'inline' },
    asset: { inline: true, group: 'inline', attrs: { name: {} } },
  },
  marks: { bold: {} },
})

describe('预览与屏幕几何', () => {
  it('使用完整的第一逻辑行', () => {
    const line = '便签🙂'.repeat(500)
    expect(preview(line + '\r\nsecond')).toBe(line)
    expect(preview(' \nnext')).toBe('空白便签')
    expect(preview('')).toBe('空白便签')
  })
  it('保留负坐标，拔屏后限制到工作区', () => {
    expect(clamp(-1900, -1920, 1920, 320)).toBe(-1900)
    expect(clamp(-1900, 30, 1920, 320)).toBe(30)
    expect(clamp(1910, 0, 1920, 320)).toBe(1600)
  })
  it('换列，空间不够时阻止越界', () => {
    expect(arrange([180, 200, 170], 500, 64, 28)).toEqual([
      [0, 0],
      [0, 33],
      [208, 0],
    ])
    expect(() => arrange([300, 300], 500, 40, 28)).toThrow()
  })
})
describe('富文本', () => {
  it('旧内容不能解释为 HTML', () => {
    const text = '  <b>&\t🙂\n\n  int x = 1;\n'
    expect(plain(schema.nodeFromJSON(literal(text)))).toBe(text)
  })
  it('字面匹配及大小写', () => {
    expect(matches('a.b A.B axb', { term: 'a.b', exact: false })).toEqual([0, 4])
    expect(matches('a.b A.B axb', { term: 'a.b', exact: true })).toEqual([0])
  })
  it('跨格式查找并保持附件与相邻格式', () => {
    const doc = schema.nodeFromJSON({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: '🙂AB', marks: [{ type: 'bold' }] },
            { type: 'text', text: 'CD' },
            { type: 'asset', attrs: { name: 'pic' } },
            { type: 'text', text: 'BCD' },
          ],
        },
      ],
    })
    const ranges = hits(doc, { term: 'BCD', exact: true })
    const state = EditorState.create({ schema, doc })
    const result = replace(state.tr, ranges, '中').doc
    expect(plain(result)).toBe('🙂A中〔pic〕中')
    expect(result.firstChild!.firstChild!.marks[0].type.name).toBe('bold')
    expect(hits(result, { term: 'pic', exact: false })).toEqual([])
  })
})
describe('保存', () => {
  it('失败后可重试，持续修改最多等待 1600ms', async () => {
    vi.stubGlobal('window', globalThis)
    vi.useFakeTimers()
    const write = vi.fn().mockRejectedValueOnce(Error('full')).mockResolvedValue(undefined)
    const error = vi.fn()
    const saver = new Saver(write, error)
    for (let i = 0; i < 8; i++) {
      saver.change()
      await vi.advanceTimersByTimeAsync(200)
    }
    expect(error).toHaveBeenCalledOnce()
    await saver.flush()
    expect(write).toHaveBeenCalledTimes(2)
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  it('写入期间变更不能被吞掉', async () => {
    vi.stubGlobal('window', globalThis)
    const write = vi
      .fn()
      .mockImplementationOnce(async () => saver.change())
      .mockResolvedValue(undefined)
    const saver = new Saver(write, () => {})
    saver.change()
    await saver.flush()
    expect(write).toHaveBeenCalledTimes(2)
    await saver.flush()
    vi.unstubAllGlobals()
  })
})
