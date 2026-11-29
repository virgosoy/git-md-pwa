// 29 · 反向链接（纯函数）
// 从每篇笔记的内链（markdown-it token 流，由 search/buildIndex 共用同一次 parse 产出）
// 解析出仓库内目标路径，按目标分组：目标 path → 来源笔记[]。
// 路径判定与阅读器点击同一口径（classifyLink / resolveNotePath）；大小写敏感、精确匹配。
// 只做「被引用」：来源笔记与目标笔记都必须在镜像内（目标不在镜像时没有可打开的页面，
// 阅读器自然不会展示）。

import { extractRawLinks } from '../search'
import type { InlineLink } from '../search'
import { classifyLink, resolveNotePath } from '../reader/links'

/** 一条已解析的内链：目标为仓库内相对路径；text 为空时回退为目标路径 */
export interface NoteLink {
  target: string
  text: string
}

/** 反向链接索引里的一个来源：同一来源的多条链接合并，文本去重保序 */
export interface BacklinkSource {
  sourcePath: string
  texts: string[]
}

/** 目标 path → 按来源路径升序排列的来源条目 */
export type BacklinkIndex = Map<string, BacklinkSource[]>

/** 把原始内链解析成仓库内目标；排除外部/资源/纯锚点、自链与无法解析出路径的链接 */
export function resolveNoteLinks(
  sourcePath: string,
  raw: ReadonlyArray<InlineLink>
): NoteLink[] {
  const out: NoteLink[] = []
  for (const link of raw) {
    if (classifyLink(link.href) !== 'note') continue
    const target = resolveNotePath(sourcePath, link.href)
    if (target === '' || target === sourcePath) continue
    out.push({ target, text: link.text.trim() || target })
  }
  return out
}

/** 独立入口：抽一篇文章里指向仓库内笔记的内链（与 buildIndex links:true 同口径） */
export function extractNoteLinks(sourcePath: string, content: string): NoteLink[] {
  return resolveNoteLinks(sourcePath, extractRawLinks(content))
}

/**
 * 由全库索引建立反向链接索引：每条内链按目标归组，同来源合并、文本去重保序；
 * 来源按路径 localeCompare 升序（与「全部笔记」列表一致）。
 */
export function buildBacklinks(
  entries: ReadonlyArray<{ path: string; links?: ReadonlyArray<InlineLink> }>
): BacklinkIndex {
  const grouped = new Map<string, Map<string, string[]>>()

  for (const entry of entries) {
    if (!entry.links || entry.links.length === 0) continue
    for (const link of resolveNoteLinks(entry.path, entry.links)) {
      let sources = grouped.get(link.target)
      if (!sources) {
        sources = new Map()
        grouped.set(link.target, sources)
      }
      const texts = sources.get(entry.path)
      if (!texts) sources.set(entry.path, [link.text])
      else if (!texts.includes(link.text)) texts.push(link.text)
    }
  }

  const index: BacklinkIndex = new Map()
  for (const [target, sources] of grouped) {
    index.set(
      target,
      [...sources]
        .map(([sourcePath, texts]) => ({ sourcePath, texts }))
        .sort((a, b) => a.sourcePath.localeCompare(b.sourcePath))
    )
  }
  return index
}
