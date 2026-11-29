import { describe, it, expect } from 'vitest'
import { buildBacklinks, extractNoteLinks } from './backlinks'
import { buildIndex } from '../search'

// 29 · 反向链接：从 markdown-it token 流抽出指向仓库内 .md 的内链。
// 路径解析与阅读器点击同一口径（classifyLink / resolveNotePath）。

describe('extractNoteLinks', () => {
  it('相对路径、仓库根、../、.、URL 编码、查询/锚点剥离、大小写与 .markdown', () => {
    const content = [
      '[同级](b.md)',
      '[根](/top/c.md)',
      '[上级](../up.md)',
      '[当前](./same.md)',
      '[空格](my%20note.md)',
      '[中文](%E4%B8%AD%E6%96%87.md)',
      '[查询锚点](docs/x.md?raw=1#sec)',
      '[大写扩展](UP.MD)',
      '[长扩展](ref.markdown)'
    ].join('\n')

    expect(extractNoteLinks('notes/sub/a.md', content)).toEqual([
      { target: 'notes/sub/b.md', text: '同级' },
      { target: 'top/c.md', text: '根' },
      { target: 'notes/up.md', text: '上级' },
      { target: 'notes/sub/same.md', text: '当前' },
      { target: 'notes/sub/my note.md', text: '空格' },
      { target: 'notes/sub/中文.md', text: '中文' },
      { target: 'notes/sub/docs/x.md', text: '查询锚点' },
      { target: 'notes/sub/UP.MD', text: '大写扩展' },
      { target: 'notes/sub/ref.markdown', text: '长扩展' }
    ])
  })

  it('排除外部链接、资源、纯锚点、原始 HTML <a>、围栏/行内代码里的伪链接、自链', () => {
    const content = [
      '[外部](https://x.com/a.md)',
      '[邮件](mailto:a@b.c)',
      '[协议相对](//cdn.x/a.md)',
      '[资源](img/a.png)',
      '[锚点](#sec)',
      '<a href="html.md">原始 HTML</a>',
      '`[行内代码](inline.md)`',
      '',
      '```md',
      '[围栏](fence.md)',
      '```',
      '',
      '[自链](a.md)'
    ].join('\n')

    expect(extractNoteLinks('a.md', content)).toEqual([])
  })

  it('reference link 计入；链接文本取纯文本、空文本回退目标路径', () => {
    const content = [
      '[引用][r]',
      '',
      '[r]: ref.md "标题"',
      '',
      '[**粗体** 与 `代码`](b.md)',
      '',
      '[](empty.md)'
    ].join('\n')

    expect(extractNoteLinks('notes/a.md', content)).toEqual([
      { target: 'notes/ref.md', text: '引用' },
      { target: 'notes/b.md', text: '粗体 与 代码' },
      { target: 'notes/empty.md', text: 'notes/empty.md' }
    ])
  })
})

describe('buildBacklinks', () => {
  it('同来源多链接合并、文本去重保序；来源按路径升序；自链不计', () => {
    const index = buildIndex(
      [
        { path: 'z.md', content: '# Z\n[甲](b.md)\n[乙](b.md#sec)\n[甲](b.md)' },
        { path: 'a.md', content: '[唯一](b.md)' },
        { path: 'b.md', content: '[自己](b.md)' }
      ],
      'token',
      { links: true }
    )

    expect(buildBacklinks(index).get('b.md')).toEqual([
      { sourcePath: 'a.md', texts: ['唯一'] },
      { sourcePath: 'z.md', texts: ['甲', '乙'] }
    ])
  })

  it('按目标分别成组；没有来源的目标不出现', () => {
    const index = buildIndex(
      [
        { path: 'a.md', content: '[B](b.md) 与 [C](c.md)' },
        { path: 'c.md', content: '[B](b.md)' }
      ],
      'token',
      { links: true }
    )
    const backlinks = buildBacklinks(index)

    expect(backlinks.get('b.md')).toEqual([
      { sourcePath: 'a.md', texts: ['B'] },
      { sourcePath: 'c.md', texts: ['B'] }
    ])
    expect(backlinks.get('c.md')).toEqual([{ sourcePath: 'a.md', texts: ['C'] }])
    expect(backlinks.has('a.md')).toBe(false)
  })

  it('links 关闭（缺省）时不产生任何反向链接索引', () => {
    const index = buildIndex([{ path: 'a.md', content: '[B](b.md)' }])
    expect(buildBacklinks(index).size).toBe(0)
  })
})
