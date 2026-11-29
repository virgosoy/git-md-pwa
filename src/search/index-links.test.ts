import { describe, it, expect } from 'vitest'
import { buildIndex } from './index'

// 29 · 反向链接与标题共用一次 parse：buildIndex 可选同时产出内链。

describe('buildIndex 内链（票 29）', () => {
  const FILES = [
    {
      path: 'docs/a.md',
      content: '# 标题\n\n> ## 引用内标题\n\n[目标](../b.md#sec) 与 [外链](https://x.com)'
    }
  ]

  it('links:true 时条目带内链（原样 href + 纯文本），标题照常', () => {
    const [entry] = buildIndex(FILES, 'token', { links: true })
    expect(entry.headings).toEqual([
      { level: 1, text: '标题', nth: 1 },
      { level: 2, text: '引用内标题', nth: 1 }
    ])
    expect(entry.links).toEqual([
      { href: '../b.md#sec', text: '目标' },
      { href: 'https://x.com', text: '外链' }
    ])
  })

  it('links 缺省：不产出 links 字段（反向链接关闭时零解析）', () => {
    const [entry] = buildIndex(FILES)
    expect(entry).not.toHaveProperty('links')
  })

  it('betterHeadingExtract=false（regex）：标题仍走旧口径，内链仍可抽', () => {
    const [entry] = buildIndex(FILES, 'regex', { links: true })
    // 旧正则不抽容器内标题（与票 15 回退语义一致）
    expect(entry.headings).toEqual([{ level: 1, text: '标题', nth: 1 }])
    expect(entry.links).toEqual([
      { href: '../b.md#sec', text: '目标' },
      { href: 'https://x.com', text: '外链' }
    ])
  })

  it('links:true 且无内链：links 为空数组', () => {
    const [entry] = buildIndex([{ path: 'a.md', content: '# 无链接' }], 'token', {
      links: true
    })
    expect(entry.links).toEqual([])
  })
})
