// S4 · 阅读器组件
// 每篇笔记渲染进独立 Shadow DOM（ADR-0002 的定位：笔记自带 <style> 与高亮主题
// 只作用域于本篇，不外漏污染 App UI；innerHTML 注入的 <script> 天然不执行）。
// 点击由宿主委托：md 内链 → onOpenNote(解析路径)；外链 → 系统浏览器；
// 锚点保留默认滚动；资源留给票 05。

import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { renderNote, mayHaveMath, mayHaveMermaid, createMd } from './render'
import type { MathEngine } from './render'
import { wireMermaid } from './mermaid'
import { assignHeadingIds, headingScrollTarget, currentHeadingIndex, filterHeadings, isHeadingRendered, type TocHeading } from './toc'
import { findAnchorIndex } from '../search'
import type { HeadingAnchor } from '../search'
import { classifyLink, resolveNotePath } from './links'
import { wireAssets } from '../assets/wire'
import type { AssetLoader } from '../assets/wire'
import type { BacklinkSource } from '../notes/backlinks'
import { applyFind, setCurrentMark, clearMarks } from './find'
import type { ResolvedTheme } from '../theme/theme'
import highlightDarkCss from 'highlight.js/styles/github-dark.css?raw'
import highlightLightCss from 'highlight.js/styles/github.css?raw'

// 注入 shadow 的笔记基础排版（浏览器 UA 样式在 shadow 里很简陋）
const baseNoteCss = `
.md-body {
  padding: 0 1rem 3rem;
  line-height: 1.7;
  font-size: 1rem;
  overflow-wrap: break-word;
}
.md-body pre { background: var(--code-bg, #0b0b0e); padding: 0.9rem; border-radius: 0.5rem; overflow-x: auto; }
.md-body code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.md-body a { color: var(--accent, #3f83f8); }
.md-body a.is-missing { color: var(--muted, #a1a1aa); text-decoration: none; }
.md-body a.is-missing::after { content: "（未镜像）"; color: var(--muted, #a1a1aa); font-size: 0.8em; }
.md-body a.is-not-downloaded { color: var(--muted, #a1a1aa); text-decoration: none; cursor: pointer; }
.md-body a.is-not-downloaded::after { content: "（未下载）"; color: var(--muted, #a1a1aa); font-size: 0.8em; }
.md-body img { max-width: 100%; }
.md-body table { border-collapse: collapse; }
.md-body th, .md-body td { border: 1px solid var(--border, #3f3f46); padding: 0.35rem 0.6rem; }
.md-body blockquote { border-left: 3px solid var(--border, #3f3f46); margin: 0; padding-left: 0.8rem; color: var(--muted, #a1a1aa); }
.md-body .katex-error {
  /* 07a：公式语法错误的降级红块（katex CSS 未定义 .katex-error 颜色，行内/块公式都要可见） */
  color: var(--error, #cc0000);
  background: var(--error-bg, rgba(204, 0, 0, 0.06));
  padding: 0.2em 0.4em;
  border-radius: 0.25em;
}
.md-body .md-mermaid { margin: 1rem 0; overflow-x: auto; }
.md-body .md-mermaid svg { max-width: 100%; height: auto; }
.md-body .md-mermaid-error { color: var(--error, #cc0000); font-size: 0.85em; margin: 0.25rem 0 0; }
/* 08：单篇 TOC 浮动按钮 + 面板（shadow 内作用域；fixed 视口定位，.reader 无 transform 祖先） */
.reader-toc { position: fixed; right: 1rem; bottom: 4.75rem; z-index: 20; }
.reader-toc__toggle {
  appearance: none; border: 1px solid var(--border, #3f3f46); background: var(--surface, #27272a); color: var(--fg, #e4e4e7);
  border-radius: 999px; padding: 0.45rem 0.9rem; font-size: 0.85rem; cursor: pointer;
  box-shadow: 0 2px 8px var(--shadow, rgba(0, 0, 0, 0.35));
}
.reader-toc__toggle.is-active, .reader-toc__toggle:active { background: var(--accent, #3f83f8); border-color: var(--accent, #3f83f8); color: var(--on-accent, #fff); }
/* 11：面板头部（目录 + 固定）固定在面板顶，只有条目列表滚动 */
.reader-toc__panel {
  display: none; position: absolute; right: 0; bottom: calc(100% + 0.5rem); width: 15rem;
  background: var(--panel-bg, #1f1f23); border: 1px solid var(--border, #3f3f46);
  border-radius: 0.5rem; padding: 0.5rem;
}
.reader-toc__panel.is-open { display: block; }
.reader-toc__list {
  max-height: 40vh; overflow-y: auto; margin-top: 0.5rem;
}
.reader-toc__item {
  display: block; width: 100%; text-align: left; border: 0; background: none; color: var(--fg, #d4d4d8);
  font-size: 0.85rem; line-height: 1.4; padding: 0.25rem 0; cursor: pointer;
}
.reader-toc__item.is-current { color: var(--accent, #3f83f8); font-weight: 600; }
.reader-toc__head {
  display: flex; align-items: center; justify-content: space-between;
  border-bottom: 1px solid var(--border, #3f3f46); padding-bottom: 0.35rem;
}
.reader-toc__title { font-size: 0.8rem; color: var(--muted, #a1a1aa); }
.reader-toc__pin {
  appearance: none; border: 1px solid var(--border, #3f3f46); background: none; color: var(--muted, #a1a1aa);
  border-radius: 999px; font-size: 0.75rem; padding: 0.1rem 0.55rem; cursor: pointer;
}
.reader-toc__pin.is-active { color: var(--on-accent, #fff); background: var(--accent, #3f83f8); border-color: var(--accent, #3f83f8); }
/* 13：目录搜索框（仅筛选标题）——头部下窄输入 + ✕ 清空 + 无匹配提示 */
.reader-toc__filter { display: flex; gap: 0.3rem; margin-top: 0.5rem; }
.reader-toc__search {
  flex: 1; min-width: 0; appearance: none; background: var(--bg, #18181b); color: var(--fg, #e4e4e7);
  border: 1px solid var(--border, #3f3f46); border-radius: 0.375rem; padding: 0.25rem 0.5rem;
  font-size: 0.8rem;
}
.reader-toc__search:focus { outline: none; border-color: var(--accent, #3f83f8); }
.reader-toc__search::-webkit-search-cancel-button { display: none; }
.reader-toc__clear {
  appearance: none; border: 1px solid var(--border, #3f3f46); background: none; color: var(--muted, #a1a1aa);
  border-radius: 0.375rem; font-size: 0.75rem; line-height: 1; padding: 0 0.45rem;
  cursor: pointer; flex-shrink: 0;
}
.reader-toc__clear[hidden] { display: none; }
.reader-toc__empty { font-size: 0.8rem; color: var(--muted, #a1a1aa); text-align: center; margin: 0.25rem 0 0; }
/* 09：单篇查找高亮（mark 在 shadow 内；配色随 :root token，跨 shadow 边界继承） */
.md-body mark.find-hit {
  background: var(--find-hit, rgba(63, 131, 248, 0.35));
  color: inherit;
  border-radius: 2px;
}
.md-body mark.find-hit.is-current {
  background: var(--find-hit-current, var(--accent, #3f83f8));
  color: var(--on-accent, #fff);
}
/* 29：反向链接区块（.md-body 之外，随阅读器一起滚动；不参与 TOC/查找/标题锚点） */
.backlinks {
  border-top: 1px solid var(--border, #3f3f46);
  margin: 0 1rem 2rem;
  padding-top: 0.75rem;
}
.backlinks__title {
  font-size: 0.9rem;
  color: var(--muted, #a1a1aa);
  margin: 0 0 0.35rem;
}
.backlinks__list { list-style: none; margin: 0; padding: 0; }
.backlinks__item {
  display: block; width: 100%; text-align: left; background: none; border: 0;
  color: var(--fg, #e4e4e7); font: inherit; font-size: 0.9rem;
  padding: 0.4rem 0; cursor: pointer;
}
.backlinks__path { display: block; color: var(--accent, #3f83f8); overflow-wrap: break-word; }
.backlinks__texts {
  display: block; color: var(--muted, #a1a1aa); font-size: 0.8rem;
  margin-top: 0.1rem; overflow-wrap: break-word;
}
`

/**
 * 29 · 装配反向链接区块到 shadow 宿主内、正文之后。
 * 路径/文本一律 textContent 写入（笔记内容按不可信处理），点击打开来源笔记。
 */
function appendBacklinksSection(
  shadowEl: ShadowRoot,
  backlinks: ReadonlyArray<BacklinkSource>,
  onOpen: (path: string) => void
): void {
  if (backlinks.length === 0) return
  const section = document.createElement('section')
  section.className = 'backlinks'
  const title = document.createElement('h2')
  title.className = 'backlinks__title'
  title.textContent = `反向链接（${backlinks.length}）`
  const list = document.createElement('ul')
  list.className = 'backlinks__list'
  for (const source of backlinks) {
    const li = document.createElement('li')
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'backlinks__item'
    const pathEl = document.createElement('span')
    pathEl.className = 'backlinks__path'
    pathEl.textContent = source.sourcePath
    btn.appendChild(pathEl)
    if (source.texts.length > 0) {
      const textsEl = document.createElement('span')
      textsEl.className = 'backlinks__texts'
      textsEl.textContent = source.texts.join('｜')
      btn.appendChild(textsEl)
    }
    btn.addEventListener('click', () => onOpen(source.sourcePath))
    li.appendChild(btn)
    list.appendChild(li)
  }
  section.appendChild(title)
  section.appendChild(list)
  shadowEl.appendChild(section)
}

/**
 * 08 · 装配浮动 TOC（按钮 + 层级面板）到 shadow（宿主内）。
 * 点击条目 → host.scrollTop 定位到标题；固定开关控制点条目后是否收起
 *（固定=保持展开，默认不固定=收起）；滚动 → 高亮当前章节。
 * 返回用于卸载（移除 scroll 监听）的函数；chrome DOM 随 shadow 内 HTML 重设自然清除。
 */
function attachTocChrome(
  shadowEl: ShadowRoot,
  hostEl: HTMLElement,
  headings: TocHeading[],
  initialPinned: boolean,
  onPinChange: (next: boolean) => void
): () => void {
  let pinned = initialPinned

  const nav = document.createElement('nav')
  nav.className = 'reader-toc__panel'
  // 面板头部：标题 + 固定开关（固定状态随设置存储，全局偏好）
  const head = document.createElement('div')
  head.className = 'reader-toc__head'
  const headTitle = document.createElement('span')
  headTitle.className = 'reader-toc__title'
  headTitle.textContent = '目录'
  const pin = document.createElement('button')
  pin.type = 'button'
  pin.className = 'reader-toc__pin'
  pin.textContent = '固定'
  const syncPin = (): void => {
    pin.classList.toggle('is-active', pinned)
    pin.setAttribute('aria-pressed', String(pinned))
  }
  syncPin()
  pin.addEventListener('click', () => {
    pinned = !pinned
    syncPin()
    onPinChange(pinned)
  })
  head.appendChild(headTitle)
  head.appendChild(pin)
  nav.appendChild(head)

  // 13：目录搜索框（仅筛选标题）——头部下、列表上；输入即过滤、✕ 清空恢复
  const filter = document.createElement('div')
  filter.className = 'reader-toc__filter'
  const searchInput = document.createElement('input')
  searchInput.type = 'search'
  searchInput.className = 'reader-toc__search'
  searchInput.placeholder = '筛选标题'
  searchInput.setAttribute('aria-label', '筛选目录标题')
  const clearBtn = document.createElement('button')
  clearBtn.type = 'button'
  clearBtn.className = 'reader-toc__clear'
  clearBtn.textContent = '✕'
  clearBtn.setAttribute('aria-label', '清空目录筛选')
  clearBtn.hidden = true
  filter.appendChild(searchInput)
  filter.appendChild(clearBtn)

  // 11：条目收进可滚动 list，头部（目录 + 固定 + 筛选）留在面板顶部不随列表滚走
  const list = document.createElement('div')
  list.className = 'reader-toc__list'
  // 13：可见条目与其原标题下标成对（单数组保序，滚动高亮按 srcIndex 映射回原标题）
  let entries: Array<{ btn: HTMLButtonElement; srcIndex: number }> = []

  /** 按当前查询重建条目列表（13 · 扁平过滤，父命中不连带子）；空结果给「无匹配」提示。 */
  function renderList(): void {
    const query = searchInput.value.trim()
    const visible = filterHeadings(headings, query)
    entries = []
    list.textContent = ''
    clearBtn.hidden = query === ''
    for (const h of visible) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'reader-toc__item'
      btn.style.paddingLeft = `${0.5 + (h.level - 1) * 0.9}rem` // 层级缩进
      btn.textContent = h.text
      btn.addEventListener('click', () => {
        hostEl.scrollTop = headingScrollTarget(hostEl, h.el)
        if (!pinned) collapse()
      })
      list.appendChild(btn)
      entries.push({ btn, srcIndex: headings.indexOf(h) })
    }
    if (entries.length === 0 && query) {
      const empty = document.createElement('p')
      empty.className = 'reader-toc__empty'
      empty.textContent = '无匹配'
      list.appendChild(empty)
    }
    updateCurrent()
  }
  searchInput.addEventListener('input', renderList)
  clearBtn.addEventListener('click', () => {
    searchInput.value = ''
    renderList()
    searchInput.focus()
  })
  nav.appendChild(filter)
  nav.appendChild(list)

  const wrap = document.createElement('div')
  wrap.className = 'reader-toc'
  const toggle = document.createElement('button')
  toggle.type = 'button'
  toggle.className = 'reader-toc__toggle'
  toggle.textContent = '目录'
  toggle.addEventListener('click', () => {
    const open = nav.classList.toggle('is-open')
    toggle.classList.toggle('is-active', open)
  })
  wrap.appendChild(toggle)
  wrap.appendChild(nav)
  shadowEl.appendChild(wrap)

  function collapse(): void {
    nav.classList.remove('is-open')
    toggle.classList.remove('is-active')
  }

  // 滚动高亮：实时按各标题目标位置定位当前章节（票 08 决策：rAF 节流，避免每帧几何重排）。
  // 13 过滤态：可见条目按 entries.srcIndex 映射回原标题，当前章节隐藏时无条目高亮。
  let raf = 0
  function updateCurrent(): void {
    const targets = headings.map((h) => headingScrollTarget(hostEl, h.el))
    const idx = currentHeadingIndex(targets, hostEl.scrollTop)
    entries.forEach((e) => e.btn.classList.toggle('is-current', e.srcIndex === idx))
  }
  const onScroll = (): void => {
    if (raf) return
    raf = requestAnimationFrame(() => {
      raf = 0
      updateCurrent()
    })
  }
  hostEl.addEventListener('scroll', onScroll)

  renderList() // 初始全量；此后由输入/✕ 重建
  return () => {
    hostEl.removeEventListener('scroll', onScroll)
    if (raf) cancelAnimationFrame(raf)
  }
}

export interface ReaderViewProps {
  path: string
  content: string
  /** 29 · 反向链接：引用当前笔记的来源（按来源路径升序；空数组/缺省不渲染区块） */
  backlinks?: BacklinkSource[]
  /** 装配时还原的阅读位置（打开时从阅读存储读取） */
  initialScrollTop?: number
  /**
   * 21 · 打开后跳到的标题锚点（主页搜索结果点标题行）；命中优先于 initialScrollTop。
   * 只在切换新笔记时应用一次。
   */
  initialAnchor?: HeadingAnchor
  /** 21 · 锚点在渲染后的标题里找不到时回调（App 据此提示；阅读位置保持 initialScrollTop） */
  onAnchorMiss?: (anchor: HeadingAnchor) => void
  /** 资源加载器（图/PDF 懒加载）；不传则跳过资源装配 */
  assetLoader?: AssetLoader | null
  /** 变化时触发重新装配（如「本篇资源全下」后让已缓存资源回填） */
  refreshToken?: number
  /** 23 · 打开笔记时自动下载图片/附件；false=只显示已缓存，未缓存的点单个下载 */
  autoDownloadAssets?: boolean
  /** 渲染数学公式（KaTeX，07a）；关/无公式正文→零依赖按需加载 */
  renderMath?: boolean
  /** 渲染 Mermaid 图表（07b）；关/无围栏→```mermaid 当普通代码块 */
  renderMermaid?: boolean
  /** 25 · 实际应用的主题：浅色时换用 github 浅色代码高亮（默认深色） */
  theme?: ResolvedTheme
  /** 单篇 TOC 固定偏好（08 增强）：true=点目录条目后面板保持展开；随设置全局存储 */
  tocPinned?: boolean
  /** 固定开关变化回调（由 App 持久化到 settings）；UI 即时生效 */
  onTocPinChange?: (next: boolean) => void
  /** 是否装配浮动 TOC（编辑器预览用 false，不出现目录按钮；正文标题 id 仍会赋值） */
  showToc?: boolean
  /** 09 单篇查找：find 打开态由 App 顶栏🔍控制（开/关两向），本组件关（✕/Esc）时调 onFindClose */
  findOpen?: boolean
  onFindClose?: () => void
  onOpenNote: (targetPath: string) => void
  onScroll?: (scrollTop: number) => void
}

/** 稳定的空引用（避免每次渲染生成新数组触发 shadow 重建） */
const NO_BACKLINKS: BacklinkSource[] = []

export function ReaderView({
  path,
  content,
  backlinks = NO_BACKLINKS,
  initialScrollTop = 0,
  initialAnchor,
  onAnchorMiss,
  assetLoader,
  refreshToken = 0,
  autoDownloadAssets = true,
  renderMath = false,
  renderMermaid = false,
  theme = 'dark',
  tocPinned = false,
  onTocPinChange,
  showToc = true,
  findOpen = false,
  onFindClose,
  onOpenNote,
  onScroll
}: ReaderViewProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const rootRef = useRef<ShadowRoot | null>(null)
  const pathRef = useRef(path)
  const openRef = useRef(onOpenNote)
  const prevPathRef = useRef<string | null>(null)
  const tocPinnedRef = useRef(tocPinned)
  const onTocPinChangeRef = useRef(onTocPinChange)
  const anchorRef = useRef(initialAnchor)
  const onAnchorMissRef = useRef(onAnchorMiss)
  pathRef.current = path
  openRef.current = onOpenNote
  tocPinnedRef.current = tocPinned
  onTocPinChangeRef.current = onTocPinChange
  anchorRef.current = initialAnchor
  onAnchorMissRef.current = onAnchorMiss
  // 09 查找：query/count/current 放 state；同步 refs 供异步 fill() 重建后重放
  const [query, setQuery] = useState('')
  const [count, setCount] = useState(0)
  const [current, setCurrent] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const findStartScrollRef = useRef<number | null>(null)
  const findOpenRef = useRef(findOpen)
  const queryRef = useRef('')
  const currentRef = useRef(0)
  findOpenRef.current = findOpen
  queryRef.current = query
  currentRef.current = current

  function mdBodyEl(): HTMLDivElement | null {
    return rootRef.current?.querySelector('.md-body') ?? null
  }

  /** 把第 index 个命中滚到 host 顶下（复用 TOC 的跨 shadow 几何差，offset 12）。 */
  function scrollToMark(index: number): void {
    const host = hostRef.current
    const body = mdBodyEl()
    if (!host || !body) return
    const mark = body.querySelectorAll('mark[data-find]')[index]
    if (!mark) return
    host.scrollTop = headingScrollTarget(host, mark)
  }

  function runFind(next: string): void {
    const body = mdBodyEl()
    setQuery(next)
    if (!body) return
    const n = applyFind(body, next)
    setCount(n)
    setCurrent(0)
    if (n > 0) scrollToMark(0)
  }

  function step(dir: 1 | -1): void {
    const body = mdBodyEl()
    if (!body || count === 0) return
    const next = (current + dir + count) % count // 循环
    setCurrent(next)
    setCurrentMark(body, next)
    scrollToMark(next)
  }

  /** fill() 重建 shadow（全下/内容刷新）后按当前 query 重放高亮并恢复 current。 */
  function reapplyFind(): void {
    const body = mdBodyEl()
    if (!body) return
    if (!findOpenRef.current || !queryRef.current) {
      clearMarks(body)
      return
    }
    const n = applyFind(body, queryRef.current)
    const idx = Math.min(currentRef.current, Math.max(0, n - 1))
    setCurrentMark(body, idx)
    setCount(n)
    setCurrent(idx)
  }

  // 09 位置保护（Q4）：开查找记录 pre-find scrollTop；关查找还原 + 清 searching 残态。
  useLayoutEffect(() => {
    const host = hostRef.current
    if (findOpen) {
      findStartScrollRef.current = host?.scrollTop ?? null
      inputRef.current?.focus()
    } else {
      const restore = findStartScrollRef.current
      findStartScrollRef.current = null
      if (host && restore != null) host.scrollTop = restore
      setQuery('')
      setCount(0)
      setCurrent(0)
      const body = mdBodyEl()
      if (body) clearMarks(body)
    }
  }, [findOpen])

  // useLayoutEffect：装配 Shadow DOM 是挂载时就要完成的 DOM 操作，不同步会闪空。
  useLayoutEffect(() => {
    const host = hostRef.current
    if (!host) return
    const hostEl = host
    let root = rootRef.current
    if (!root) {
      root = hostEl.attachShadow({ mode: 'open' })
      rootRef.current = root
      root.addEventListener('click', (e) => {
        const a = (e.target as Element | null)?.closest?.('a')
        if (!a) return
        const href = a.getAttribute('href')
        if (!href) return
        const kind = classifyLink(href)
        if (kind === 'note') {
          e.preventDefault()
          openRef.current(resolveNotePath(pathRef.current, href))
        } else if (kind === 'external') {
          e.preventDefault()
          if (typeof window !== 'undefined' && window.open) {
            window.open(href, a.getAttribute('target') ?? '_blank', 'noopener')
          }
        }
        // anchor：默认滚动；asset：票 05 懒加载
      })
    }
    const shadowEl = root
    const isNewNote = prevPathRef.current !== path
    prevPathRef.current = path
    // 骨架（基础排版 + 高亮 + 容器）先同步落位；正文内容由 fill 填充。
    // 07a：开公式时才动态 import('./math') 拿引擎与 KaTeX CSS，避免主包常驻 katex。
    shadowEl.innerHTML = `<style>${baseNoteCss}</style><style data-highlight>${
      theme === 'light' ? highlightLightCss : highlightDarkCss
    }</style><div class="md-body"></div>`
    shadowEl.querySelectorAll('style[data-katex]').forEach((s) => s.remove())
    const mdBody = shadowEl.querySelector('.md-body') as HTMLDivElement

    let alive = true
    let detachToc = (): void => {}
    async function fill(): Promise<void> {
      // 07a：开公式才动态 import math（引擎 + KaTeX CSS），失败则 engine 保持空转无公式。
      let engine: MathEngine | undefined
      try {
        if (renderMath && mayHaveMath(content)) {
          const mod = await import('./math')
          if (!alive || pathRef.current !== path) return
          engine = await mod.loadMathEngine()
          if (!alive || pathRef.current !== path) return
          // KaTeX CSS 注入 shadow（字体 URL 已由 Vite 重写为产物资产路径）
          const katexStyle = document.createElement('style')
          katexStyle.setAttribute('data-katex', '')
          katexStyle.textContent = mod.KATEX_CSS
          shadowEl.appendChild(katexStyle)
        }
      } catch {
        // 数学按需分块加载失败：本次退化为无公式渲染（不白屏不崩）
      }
      let html: string
      try {
        html = createMd({ math: engine, mermaid: renderMermaid })(content)
      } catch {
        html = renderNote(content)
      }
      if (!alive || pathRef.current !== path) return
      mdBody.innerHTML = html
      appendBacklinksSection(shadowEl, backlinks, (p) => openRef.current(p))
      if (assetLoader)
        void wireAssets(shadowEl, path, assetLoader, { autoDownload: autoDownloadAssets })
      // 07b：Mermaid 装配（异步按需加载；alive+pathRef 守卫，切走不写回旧图）
      if (renderMermaid && mayHaveMermaid(content)) {
        void wireMermaid(mdBody, { alive: () => alive && pathRef.current === path })
      }
      // 08：单篇 TOC（默认开；≥2 个标题才装配 chrome）。id 赋值对正文所有标题生效，
      // 让 `#slug` 内链可直达；pre/code 内标题被 assignHeadingIds 跳过。
      // 无条件 detach：同路径刷新（refreshToken/content）后标题数跌到 <2 也要卸掉
      // 旧 scroll 监听，否则会一直指向已断开的节点。
      detachToc()
      const toc = assignHeadingIds(mdBody)
      if (showToc && toc.length >= 2) {
        detachToc = attachTocChrome(
          shadowEl,
          hostEl,
          toc,
          tocPinnedRef.current,
          (next) => onTocPinChangeRef.current?.(next)
        )
      }
      // 只在切换新笔记时还原阅读位置；同路径内容原地更新不清滚动（防中途丢位置）。
      // 21：带锚点时优先滚到该标题（按 level+text+nth 与渲染后标题对齐）；
      // 找不到则保留还原的阅读位置并回调 miss（App 提示「未找到该标题」）。
      if (isNewNote) {
        hostEl.scrollTop = initialScrollTop
        const anchor = anchorRef.current
        if (anchor) {
          const idx = findAnchorIndex(toc, anchor)
          // 21 追加：找到文本但标题没参与布局（如被未闭合 <dialog> 吞进 display:none）→
          // 按未命中降级；否则 headingScrollTarget 会拿零几何算出一个随阅读位置变化的假落点。
          if (idx >= 0 && isHeadingRendered(toc[idx].el)) {
            hostEl.scrollTop = headingScrollTarget(hostEl, toc[idx].el)
          } else onAnchorMissRef.current?.(anchor)
        }
      }
      // 09：shadow 重建后按当前 query 重放高亮（find 状态下 全下/刷新 不丢查找）
      reapplyFind()
    }
    void fill()
    return () => {
      alive = false
      detachToc()
    }
  }, [path, content, backlinks, initialScrollTop, assetLoader, refreshToken, autoDownloadAssets, renderMath, renderMermaid, showToc])

  // 25 · 主题切换只换代码高亮样式表，不重渲染正文（避免重新装配资源 / TOC）。
  useLayoutEffect(() => {
    const style = rootRef.current?.querySelector<HTMLStyleElement>('style[data-highlight]')
    if (style) style.textContent = theme === 'light' ? highlightLightCss : highlightDarkCss
  }, [theme])

  return (
    <>
      {findOpen && (
        <div class="find-bar" role="search">
          <input
            ref={inputRef}
            class="find-input"
            type="search"
            placeholder="在笔记内查找"
            value={query}
            onInput={(e) => runFind((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                step(e.shiftKey ? -1 : 1)
              } else if (e.key === 'Escape') {
                e.preventDefault()
                onFindClose?.()
              }
            }}
          />
          <span class="find-count" aria-live="polite">
            {count > 0 ? `${current + 1}/${count}` : query ? '无结果' : ''}
          </span>
          <button
            class="find-btn"
            type="button"
            disabled={count === 0}
            aria-label="上一个"
            onClick={() => step(-1)}
          >
            ↑
          </button>
          <button
            class="find-btn"
            type="button"
            disabled={count === 0}
            aria-label="下一个"
            onClick={() => step(1)}
          >
            ↓
          </button>
          <button class="find-btn" type="button" aria-label="关闭查找" onClick={() => onFindClose?.()}>
            ✕
          </button>
        </div>
      )}
      <div
        class="reader"
        ref={hostRef}
        onScroll={
          // 09：查找期间不把滚动冒泡给 App 的防抖保存（Q4：阅读位置不被临时查找污染）
          onScroll && !findOpen
            ? (e) => onScroll((e.currentTarget as HTMLElement).scrollTop)
            : undefined
        }
      ></div>
    </>
  )
}
