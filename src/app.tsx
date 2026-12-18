import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { SettingsView } from './settings/SettingsView'
import type { AppSettings } from './settings/store'
import { isConfigured, loadSettings, saveSettings } from './settings/store'
import { getFile, loadFiles } from './mirror/store'
import type { StoredFile } from './mirror/store'
import { EditorView } from './editor/EditorView'
import { ConflictPanel } from './write/ConflictPanel'
import { NewNotePanel } from './write/NewNotePanel'
import type { NewNoteInput } from './write/NewNotePanel'
import { githubTarget, quickNoteTarget, writeTarget } from './write/access'
import type { WriteTarget } from './write/access'
import { QuickNotePanel } from './quickNote/QuickNotePanel'
import { useQuickNote } from './quickNote/useQuickNote'
import {
  normalizeQuickNoteAppendPath,
  normalizeQuickNoteNewDir
} from './quickNote/quickNote'
import { quickNoteErrorText, quickNoteSavedText } from './quickNote/messages'
import type { QuickNoteOutcome } from './quickNote/session'
import { deriveDirectories, resolveNoteTarget } from './write/newNote'
import { listDraftPaths, loadDraft } from './write/draft'
import type { DraftRecord } from './write/draft'
import { useWriteSession } from './write/useWriteSession'
import type { SaveOutcome, SavedOutcome } from './write/session'
import {
  acceptText,
  closeText,
  conflictErrorText,
  createText,
  discardText,
  openText,
  saveText
} from './write/messages'
import { NotesList } from './notes/NotesList'
import { buildBacklinks } from './notes/backlinks'
import type { BacklinkSource } from './notes/backlinks'
import { buildIndex, searchNotes } from './search'
import type { HeadingAnchor } from './search'
import { SearchResults } from './search/SearchResults'
import { ensureAsset, cachedAsset } from './assets/pipeline'
import type { AssetLoader } from './assets/wire'
import { assetRefsFromHtml } from './assets/extract'
import { renderNote } from './reader/render'
import { loadReading, listRecent, recordOpen, saveScroll } from './reader/reading'
import type { ReadingRecord } from './reader/reading'
import { ReaderView } from './reader/ReaderView'
import { loadMirrorMeta } from './mirror/store'
import { runSync } from './sync/sync'
import type { SyncFailKind } from './sync/sync'
import { SyncBanner } from './sync/SyncBanner'
import { UpdateBanner } from './updates/UpdateBanner'
import { useUpdate } from './updates/useUpdate'
import { applyThemeToDocument, rememberThemeMode, resolveTheme } from './theme/theme'
import type { ResolvedTheme } from './theme/theme'

interface OpenNote {
  path: string
  content: string
  scrollTop: number
  /** 21 · 打开后跳到的标题锚点（主页搜索结果点标题行） */
  anchor?: HeadingAnchor
  /** 镜像 blob sha（回写提交的前置条件） */
  sha: string
}

/** 滚动位置写入的 trailing debounce，避免每个滚动 tick 都写 IDB */
const SCROLL_SAVE_DELAY = 300

/** notice 自动消失时长（票 21：阅读器里也会出现，不再常驻） */
const NOTICE_AUTO_DISMISS_MS = 4000

/** 「全下」逐项回填的防抖间隔（票 24：多个资源同时落地只重建一次 shadow） */
const ASSET_REFRESH_DEBOUNCE_MS = 300

/** 稳定的空反向链接（避免每次渲染生成新数组触发阅读器 shadow 重建） */
const NO_BACKLINKS: BacklinkSource[] = []

export function App() {
  const updates = useUpdate()
  const [settings, setSettings] = useState<AppSettings | null>(null)
  // 25 · 解析后的主题：根节点属性给全局 CSS，传给阅读器换代码高亮配色
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>('dark')
  const [showSettings, setShowSettings] = useState(false)
  const [recent, setRecent] = useState<ReadingRecord[]>([])
  const [current, setCurrent] = useState<OpenNote | null>(null)
  const [findOpen, setFindOpen] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [draftPaths, setDraftPaths] = useState<ReadonlySet<string>>(new Set())
  const [currentDraft, setCurrentDraft] = useState<DraftRecord | null>(null)
  // 27 · 新建笔记弹层（入口只在本页顶栏；失败保留弹层与输入）
  const [newNoteOpen, setNewNoteOpen] = useState(false)
  const [newNoteError, setNewNoteError] = useState<string | null>(null)
  // 31 · 速记弹层：输入文字/链接，一键存为新笔记或追加到固定笔记
  const [quickNoteOpen, setQuickNoteOpen] = useState(false)
  const [quickNoteError, setQuickNoteError] = useState<string | null>(null)
  const settingsRef = useRef<AppSettings | null>(null)
  settingsRef.current = settings
  // 30 · 回写会话：写权限门控（writeTarget != null）同时用于 UI 与写命令；
  // hook 暴露会话快照与命令，草稿防抖/重入守卫/冲突状态都归核心
  const writeAccess = writeTarget(settings)
  const writeAccessRef = useRef<WriteTarget | null>(null)
  writeAccessRef.current = writeAccess
  const write = useWriteSession({
    target: () => writeAccessRef.current,
    onDraftSaved: () => {
      void refreshDraftPaths()
    },
    onDraftError: () => setNotice('草稿保存失败，请勿离开页面')
  })
  const { flush: flushDraft } = write
  // 31 · 速记：独立于回写开关，需要读写令牌 + owner/repo
  const quickNoteAccess = quickNoteTarget(settings)
  const quickNoteAccessRef = useRef<WriteTarget | null>(null)
  quickNoteAccessRef.current = quickNoteAccess
  const quickNote = useQuickNote({
    target: () => quickNoteAccessRef.current,
    config: () => ({
      newDir: settingsRef.current?.quickNoteNewDir ?? '',
      appendPath: settingsRef.current?.quickNoteAppendPath ?? ''
    })
  })
  const readerScrollRef = useRef(0)
  // 「本次会话记住上次目录」（不写入设置）
  const lastNewNoteDir = useRef('/')
  const scrollTimer = useRef<number | undefined>(undefined)
  const mainRef = useRef<HTMLElement>(null)
  // 主页搜索的滚动位置管理（列表与结果共用 .app__main 这一个滚动容器）：
  // - 空 → 有查询：结果从头看（回顶），同时记住进搜索前的列表位置；
  // - 有查询 → 空：清空/× 后回到那个列表位置；
  // - 非空 → 非空（结果里增删字）：保持不动。
  const prevQueryEmpty = useRef(true)
  // 进搜索前的列表 scrollTop；必须在渲染切换前于 onInput 里捕获（结果列表更短，切换后会被夹小）
  const listScrollTop = useRef(0)
  // 22 · 离开首页进阅读器时的 .app__main 滚动位置：
  // 首页列表与阅读器共用这一个滚动容器，阅读器 flush 布局会把主容器夹到 0；
  // 返回首页时按此值像素级还原（阅读中内链切篇不覆盖，保住最初离开首页的位置）。
  const homeScrollTop = useRef(0)
  const prevCurrent = useRef<OpenNote | null>(null)
  useLayoutEffect(() => {
    const wasReading = prevCurrent.current != null
    prevCurrent.current = current
    if (wasReading && current == null && mainRef.current) {
      mainRef.current.scrollTop = homeScrollTop.current
    }
  }, [current])

  // 26 · 切后台/页面关闭前立即落草稿：核心拥有防抖与 flush，App 只把事件接过去
  useEffect(() => {
    function flushDraftNow(): void {
      void flushDraft()
    }
    function onVisibility(): void {
      if (document.visibilityState === 'hidden') flushDraftNow()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', flushDraftNow)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', flushDraftNow)
    }
  }, [flushDraft])

  // 同步状态（票 04）
  const [syncStatus, setSyncStatus] = useState<'syncing' | 'synced' | 'failed'>('synced')
  const [syncFail, setSyncFail] = useState<{ kind: SyncFailKind; message: string } | null>(
    null
  )
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null)
  const [files, setFiles] = useState<StoredFile[]>([])
  const [query, setQuery] = useState('')
  // 新建弹层的目录只从既有镜像推导（根目录固定首项）
  const newNoteDirs = useMemo(() => deriveDirectories(files), [files])

  // 标题+正文索引：内容或标题抽取模式（票 15 开关）变化才重算（591 篇×正文解析，不同步不重复跑）
  // 29：反向链接开关打开时，同一次 parse 顺带抽内链；关闭时零额外解析。
  const backlinksEnabled = settings?.backlinksEnabled ?? true
  const index = useMemo(
    () =>
      buildIndex(files, settings?.betterHeadingExtract === false ? 'regex' : 'token', {
        links: backlinksEnabled
      }),
    [files, settings?.betterHeadingExtract, backlinksEnabled]
  )
  const hits = useMemo(() => searchNotes(index, query), [index, query])
  // 29：目标 path → 来源条目；随 files 变化自动重算（同步/保存/新建/清空镜像）
  const backlinks = useMemo(() => buildBacklinks(index), [index])
  const [readerTick, setReaderTick] = useState(0)
  // 24 · 「全下」进行中：按钮置灰并显示「下载中…」。状态带笔记路径 + 批次序号：
  // 切走笔记后旧批次不再影响新笔记（不能用会与点击竞速的 path effect 来重置）。
  const [downloadingAssets, setDownloadingAssets] = useState<{
    path: string
    seq: number
  } | null>(null)
  const downloadSeq = useRef(0)
  const assetRefreshTimer = useRef<number | null>(null)
  const currentPathRef = useRef<string | null>(null)
  currentPathRef.current = current?.path ?? null

  useEffect(() => {
    return () => {
      if (assetRefreshTimer.current != null) {
        window.clearTimeout(assetRefreshTimer.current)
        assetRefreshTimer.current = null
      }
    }
  }, [])

  useEffect(() => {
    const nowEmpty = query.trim() === ''
    const main = mainRef.current
    if (!nowEmpty && prevQueryEmpty.current) {
      // 空 → 有查询：结果从头看
      if (main) main.scrollTop = 0
    } else if (nowEmpty && !prevQueryEmpty.current) {
      // 有查询 → 空：回到进入搜索前的列表位置
      if (main) main.scrollTop = listScrollTop.current
    }
    // 非空 → 非空（结果里增删字）：保持位置不动
    prevQueryEmpty.current = nowEmpty
  }, [query])

  // 21：notice 在阅读器里也会显示（不再只在首页），统一自动消失，避免常驻遮挡正文
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), NOTICE_AUTO_DISMISS_MS)
    return () => clearTimeout(timer)
  }, [notice])

  /** 搜索框输入：进搜索前先记住列表位置（渲染切换后再读会被浏览器夹小） */
  function handleQueryInput(e: Event): void {
    const next = (e.target as HTMLInputElement).value
    if (query.trim() === '' && next.trim() !== '') {
      listScrollTop.current = mainRef.current?.scrollTop ?? 0
    }
    setQuery(next)
  }
  // 资源加载器：图/PDF 按需拉取（先查缓存再网络，缓存为 dataURL）。
  // 依赖只收敛到 token/owner/repo：这三者变化才重建 reader（开关类设置改了不应重装资源/重建 shadow）。
  const { token: assetToken, owner: assetOwner, repo: assetRepo } = settings ?? {}
  const assetLoader = useMemo<AssetLoader | null>(() => {
    // 未配置（owner/repo 空）→ 无加载器；token 可为空串（公开库匿名只读）
    const target = githubTarget({ token: assetToken, owner: assetOwner, repo: assetRepo })
    if (!target) return null
    return {
      load: (p) => ensureAsset(target.client, target.repo, p),
      cached: (p) => cachedAsset(p)
    }
  }, [assetToken, assetOwner, assetRepo])

  /** 24 · 下载中按防抖触发回填：多个资源同时落地时只重建一次 shadow。 */
  function scheduleAssetRefresh(path: string, seq: number): void {
    if (assetRefreshTimer.current != null) return
    assetRefreshTimer.current = window.setTimeout(() => {
      assetRefreshTimer.current = null
      // 切走笔记 / 又点了一次「全下」：旧批次不再驱动当前笔记重建
      if (seq === downloadSeq.current && currentPathRef.current === path) {
        setReaderTick((t) => t + 1)
      }
    }, ASSET_REFRESH_DEBOUNCE_MS)
  }

  async function downloadNoteAssets(): Promise<void> {
    if (!current || !assetLoader) return
    const { path, content } = current
    const refs = assetRefsFromHtml(renderNote(content), path)
    if (refs.length === 0) return
    const seq = ++downloadSeq.current
    setDownloadingAssets({ path, seq })
    try {
      // 24：每个资源独立落地就回填，不等最慢的；失败项保持「未下载」可重试
      await Promise.all(
        refs.map(async (r) => {
          await assetLoader!.load(r.path).catch(() => null)
          if (seq === downloadSeq.current) scheduleAssetRefresh(path, seq)
        })
      )
    } finally {
      if (seq === downloadSeq.current) {
        // 最后一批可能还在防抖窗口内：清掉并立刻刷一次，保证按钮复原时已回填
        if (assetRefreshTimer.current != null) {
          window.clearTimeout(assetRefreshTimer.current)
          assetRefreshTimer.current = null
        }
        setDownloadingAssets((s) => (s?.seq === seq ? null : s))
        if (currentPathRef.current === path) setReaderTick((t) => t + 1)
      }
    }
  }

  useEffect(() => {
    loadSettings()
      .then((s) => {
        setSettings(s)
        settingsRef.current = s
        void refreshDraftPaths()
        if (isConfigured(s)) {
          void refreshRecent()
          void loadMirrorMeta()
            .then((m) => {
              if (m) setLastSyncedAt(m.syncedAt)
            })
            .catch(() => {})
          void refreshFiles()
          void runSyncTask(s, false)
        }
      })
      .catch(() => {})
  }, [])

  // 主题：设置模式（含跟随系统）→ <html data-theme> + meta theme-color。
  // system 时监听系统偏好变化实时切换；light/dark 固定，不依赖系统。
  useEffect(() => {
    const mode = settings?.theme
    if (!mode) return
    // 同步镜像给 index.html 内联脚本，冷启动首屏就能用对主题
    rememberThemeMode(mode)
    const mql =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: light)')
        : null
    const apply = (): void => {
      const next = resolveTheme(mode, mql?.matches ?? false)
      setResolvedTheme(next)
      applyThemeToDocument(next)
    }
    apply()
    if (mode !== 'system' || !mql) return
    mql.addEventListener('change', apply)
    return () => mql.removeEventListener('change', apply)
  }, [settings?.theme])

  async function refreshFiles(): Promise<void> {
    try {
      setFiles(await loadFiles())
    } catch {
      // 忽略列表加载失败
    }
  }

  /** 执行一次同步（force 会无视同步开关） */
  async function runSyncTask(s: AppSettings | null, force: boolean): Promise<void> {
    if (!s || !isConfigured(s)) return
    // 开关守门：非强制且 autoSync 关闭则完全不请求网络
    if (!force && !s.autoSync) return
    setSyncStatus('syncing')
    const target = githubTarget(s)
    if (!target) return
    const outcome = await runSync(target.client, target.repo)
    if (outcome.status === 'synced') {
      setSyncFail(null)
      setLastSyncedAt(Date.now())
      setSyncStatus('synced')
      try {
        await refreshRecent()
        await refreshFiles()
      } catch {
        // 列表刷新失败不影响同步结果
      }
    } else {
      setSyncFail({ kind: outcome.kind, message: outcome.message })
      setSyncStatus('failed')
      // 失败沿用旧镜像（02 已保证不破坏），保留上次同步时间
    }
  }

  async function doSync(force: boolean): Promise<void> {
    await runSyncTask(settingsRef.current, force)
  }

  async function handleSettingsSaved(): Promise<void> {
    const s = await loadSettings()
    setSettings(s)
    settingsRef.current = s
    void refreshDraftPaths()
    void refreshCurrentDraft(currentPathRef.current)
    if (isConfigured(s)) {
      void refreshFiles()
      // 首次配置保存后立即同步，让首页立刻有内容
      void runSyncTask(s, false)
    }
  }

  async function handleTocPinChange(pinned: boolean): Promise<void> {
    // TOC 固定偏好随设置持久化（全局，跨笔记/会话）
    const s = await saveSettings({ tocPinned: pinned })
    setSettings(s)
    settingsRef.current = s
  }

  /** 笔记镜像被清空：复位同步横幅与首页列表 / 最近 / 搜索（票 19）。 */
  async function handleMirrorCleared(): Promise<void> {
    setLastSyncedAt(null)
    setSyncFail(null)
    setQuery('')
    await refreshFiles()
    try {
      await refreshRecent()
    } catch {
      // 最近列表刷新失败不影响清空结果
    }
    await refreshDraftPaths()
    setCurrentDraft(null)
  }

  async function refreshRecent(): Promise<void> {
    setRecent(await listRecent(20))
  }

  // ── 26 · 回写：草稿、编辑器、提交与冲突 ───────────────────────────────

  async function refreshDraftPaths(): Promise<void> {
    try {
      setDraftPaths(new Set(await listDraftPaths()))
    } catch {
      // 草稿表读取失败不影响阅读
    }
  }

  async function refreshCurrentDraft(path: string | null): Promise<void> {
    if (!path) {
      setCurrentDraft(null)
      return
    }
    try {
      setCurrentDraft((await loadDraft(path)) ?? null)
    } catch {
      setCurrentDraft(null)
    }
  }

  // ── 27 · 新建笔记 ─────────────────────────────────────────────────────

  function openNewNote(): void {
    setNewNoteError(null)
    setNewNoteOpen(true)
  }

  function closeNewNote(): void {
    if (write.creating) return
    setNewNoteOpen(false)
    setNewNoteError(null)
  }

  async function handleCreateNote(input: NewNoteInput): Promise<void> {
    // 与弹层预览共用同一个解析函数；新目录的中间层由同一个 commit 带出
    // （Git 不存空目录，ADR-0005）。
    const target = resolveNoteTarget(input.baseDir, input.rawDir, input.rawName)
    if (target.error != null) {
      setNewNoteError(target.error)
      return
    }
    if (target.path === '') {
      setNewNoteError('请填写文件名与新目录')
      return
    }
    const path = target.path
    setNewNoteError(null)
    // 只记住父目录：新建出的目录要等 refreshFiles 后才进入下拉，
    // 若记成新目录，快速再开弹层时 select 会指向不存在的 option。
    lastNewNoteDir.current = input.baseDir
    const outcome = await write.createNote(path)
    if (outcome.kind === 'busy') return
    if (outcome.kind === 'created') {
      const opened = await write.open({ path, content: '', sha: outcome.sha })
      if (opened.kind !== 'opened') return
      // 与 openNote 一致：离开首页时记住列表滚动位置
      homeScrollTop.current = mainRef.current?.scrollTop ?? 0
      setNewNoteOpen(false)
      setNewNoteError(null)
      setQuery('')
      setNotice(null)
      setFindOpen(false)
      setCurrent({ path, content: '', scrollTop: 0, sha: outcome.sha })
      // 最近打开/列表/草稿状态都属于本地附属信息：失败不影响已创建的结果
      await Promise.all([
        refreshFiles(),
        recordOpen(path).then(refreshRecent).catch(() => {}),
        refreshCurrentDraft(path)
      ])
      return
    }
    const text = createText(outcome)
    if (text) setNewNoteError(text)
  }

  // ── 31 · 速记：输入文字/链接，一键存为新笔记或追加到固定笔记 ─────────

  function openQuickNote(): void {
    setQuickNoteError(null)
    setQuickNoteOpen(true)
  }

  function closeQuickNote(): void {
    if (quickNote.busy) return
    setQuickNoteOpen(false)
    setQuickNoteError(null)
  }

  async function settleQuickNote(outcome: QuickNoteOutcome): Promise<void> {
    if (outcome.kind === 'busy') return
    if (outcome.kind === 'saved') {
      setQuickNoteOpen(false)
      setQuickNoteError(null)
      setNotice(quickNoteSavedText(outcome))
      await refreshFiles()
      return
    }
    const text = quickNoteErrorText(outcome)
    if (text) setQuickNoteError(text)
  }

  async function handleQuickSaveNew(text: string): Promise<void> {
    setQuickNoteError(null)
    await settleQuickNote(await quickNote.saveNew(text))
  }

  async function handleQuickAppend(text: string): Promise<void> {
    setQuickNoteError(null)
    await settleQuickNote(await quickNote.append(text))
  }

  // ── 26 · 回写：编辑器、提交与冲突 ─────────────────────────────────────

  async function openEditor(): Promise<void> {
    const cur = current
    if (!cur || writeTarget(settings) == null) return
    const file = await getFile(cur.path)
    if (!file || file.status !== 'ok') {
      setNotice('这篇笔记尚未镜像，暂时无法编辑')
      return
    }
    let outcome
    try {
      outcome = await write.open({
        path: file.path,
        content: file.content,
        sha: file.sha,
        size: file.size
      })
    } catch {
      return
    }
    if (outcome.kind === 'too-large') {
      setNotice(openText(outcome))
      return
    }
    setFindOpen(false)
    // 阅读器即将卸载：把当前滚动位置带进 current，返回时按它还原
    setCurrent((c) =>
      c && c.path === file.path ? { ...c, scrollTop: readerScrollRef.current } : c
    )
  }

  async function closeEditor(): Promise<void> {
    const path = write.session?.path ?? null
    const outcome = await write.close()
    if (outcome.kind === 'closed') {
      await refreshDraftPaths()
      if (path) await refreshCurrentDraft(path)
      return
    }
    const text = closeText(outcome)
    if (text) setNotice(text)
  }

  async function discardEditor(): Promise<void> {
    const path = write.session?.path ?? null
    const outcome = await write.discard()
    if (outcome.kind === 'discarded') {
      await refreshDraftPaths()
      if (path) await refreshCurrentDraft(path)
      setNotice(discardText(outcome, false))
      return
    }
    const text = discardText(outcome, false)
    if (text) setNotice(text)
  }

  /** 把已确认的本地版本同步到当前阅读内容（镜像回填由核心完成）。 */
  function syncCurrentVersion(path: string, content: string, sha: string): void {
    setCurrent((c) => (c && c.path === path ? { ...c, content, sha } : c))
  }

  /** 提交成功后：回填当前阅读内容、刷新列表/草稿标记。 */
  async function applySaved(outcome: SavedOutcome): Promise<void> {
    syncCurrentVersion(outcome.path, outcome.content, outcome.sha)
    await refreshFiles()
    await refreshDraftPaths()
    setCurrentDraft(null)
    setNotice(saveText(outcome))
  }

  /** save / overwrite 共用的 outcome 处理：已保存回填；冲突/重入静默；失败提示。 */
  async function settleSaveOutcome(outcome: SaveOutcome): Promise<void> {
    if (outcome.kind === 'saved') {
      await applySaved(outcome)
      return
    }
    if (
      outcome.kind === 'conflict' ||
      outcome.kind === 'busy' ||
      outcome.kind === 'unchanged'
    ) {
      return
    }
    // 冲突已关闭的非冲突失败（如 409 但远端 sha 未变 / 复核读取失败）
    setNotice(saveText(outcome))
    void refreshDraftPaths()
  }

  async function saveEditor(): Promise<void> {
    await settleSaveOutcome(await write.save())
  }

  async function overwriteConflict(): Promise<void> {
    await settleSaveOutcome(await write.overwrite())
  }

  async function acceptRemoteVersion(): Promise<void> {
    const outcome = await write.acceptRemote()
    if (outcome.kind !== 'accepted') return
    syncCurrentVersion(outcome.path, outcome.content, outcome.sha)
    setCurrentDraft(null)
    await refreshFiles()
    await refreshDraftPaths()
    setNotice(acceptText(outcome))
  }

  async function discardConflict(): Promise<void> {
    const conflict = write.session?.conflict
    if (!conflict) return
    if (conflict.kind === 'changed') {
      await acceptRemoteVersion()
      return
    }
    const outcome = await write.discard()
    if (outcome.kind === 'discarded') {
      setCurrentDraft(null)
      await refreshDraftPaths()
      setNotice(discardText(outcome, true))
    }
  }

  async function openNote(path: string, anchor?: HeadingAnchor): Promise<void> {
    // 22：记录离开首页时的位置；阅读中内链切篇（current 非空）不覆盖
    if (!current) homeScrollTop.current = mainRef.current?.scrollTop ?? 0
    const file = await getFile(path)
    if (!file || file.status !== 'ok') {
      setNotice(`「${path}」尚未镜像（超过 10MB 或尚未同步），暂时打不开。`)
      return
    }
    setNotice(null)
    setFindOpen(false) // 切入新笔记默认关闭查找（find 状态不跨篇）
    const reading = await loadReading(path)
    readerScrollRef.current = reading?.scrollTop ?? 0
    setCurrent({
      path,
      content: file.content,
      scrollTop: reading?.scrollTop ?? 0,
      anchor,
      sha: file.sha
    })
    await recordOpen(path)
    await refreshRecent()
    await refreshCurrentDraft(path)
  }

  function handleScroll(scrollTop: number): void {
    if (!current) return
    readerScrollRef.current = scrollTop
    if (scrollTimer.current !== undefined) clearTimeout(scrollTimer.current)
    scrollTimer.current = (setTimeout(() => {
      void saveScroll(current.path, scrollTop)
    }, SCROLL_SAVE_DELAY) as unknown) as number
  }

  const configured = settings != null && isConfigured(settings)
  const downloadingThisNote =
    downloadingAssets != null && current != null && downloadingAssets.path === current.path
  // 回写开关 + 令牌 + owner/repo 齐全才露出编辑能力；与写命令门控同源（writeTarget），
  // 缺仓库信息时不显示「＋」/✏️（否则点开才在弹层里报错）。>1MB 的笔记点 ✏️ 时提示只读
  const writeUi = writeAccess != null
  // 31 · 速记：开关开启即露出入口；缺令牌/仓库时弹层提示并禁用保存
  const quickNoteEnabled = settings?.quickNoteEnabled ?? false
  const quickNewCheck = normalizeQuickNoteNewDir(settings?.quickNoteNewDir ?? '')
  const quickAppendCheck = normalizeQuickNoteAppendPath(settings?.quickNoteAppendPath ?? '')
  const quickNewDir =
    quickNewCheck.error == null && quickNewCheck.dir !== '' ? quickNewCheck.dir : null
  const quickAppendPath =
    quickAppendCheck.error == null && quickAppendCheck.path !== '' ? quickAppendCheck.path : null
  const quickNoteDisabledReason =
    quickNoteAccess == null
      ? '请先在设置里填写读写令牌与仓库（速记需要 Contents: Read and write）'
      : null
  const session = write.session
  const conflict = session?.conflict ?? null
  const canEditCurrent = writeUi && current != null
  const showDraftBanner = writeUi && current != null && currentDraft?.path === current.path
  // 29：只取当前笔记的条目；无条目传稳定空数组（阅读器不渲染区块）
  const currentBacklinks = current ? backlinks.get(current.path) ?? NO_BACKLINKS : NO_BACKLINKS

  return (
    <div class="app">
      <header class="app__header">
        {session ? (
          <>
            <button class="btn" onClick={() => void closeEditor()} disabled={session.saving}>
              ‹ 返回
            </button>
            <h1 class="app__title app__title--trunc">{session.path}</h1>
            <div class="app__actions">
              <button
                class="btn"
                onClick={() => void saveEditor()}
                disabled={session.saving || !session.dirty}
              >
                {session.saving ? '保存中…' : '保存'}
              </button>
            </div>
          </>
        ) : current ? (
          <>
            <button class="btn" onClick={() => setCurrent(null)}>
              ‹ 返回
            </button>
            <h1 class="app__title app__title--trunc">{current.path}</h1>
            <div class="app__actions">
              {canEditCurrent && (
                <button class="btn" aria-label="编辑笔记" onClick={() => void openEditor()}>
                  ✏️
                </button>
              )}
              <button
                class="btn"
                onClick={() => void downloadNoteAssets()}
                disabled={downloadingThisNote}
              >
                {downloadingThisNote ? '下载中…' : '全下'}
              </button>
              {/* 09 单篇查找入口：PWA 独立模式无 Safari 原生 find，查找在应用内 */}
              <button
                class="btn"
                aria-pressed={findOpen}
                aria-label={findOpen ? '关闭笔记内查找' : '在笔记内查找'}
                onClick={() => setFindOpen((o) => !o)}
              >
                🔍
              </button>
            </div>
          </>
        ) : (
          <>
            <h1 class="app__title">MD 镜像</h1>
            <div class="app__actions">
              {quickNoteEnabled && (
                <button class="btn" aria-label="速记" onClick={openQuickNote}>
                  📝
                </button>
              )}
              {writeUi && (
                <button class="btn" aria-label="新建笔记" onClick={openNewNote}>
                  ＋
                </button>
              )}
              <button class="btn" onClick={() => void doSync(true)}>
                刷新
              </button>
              <button class="btn" onClick={() => setShowSettings((s) => !s)}>
                {showSettings ? '收起' : '设置'}
              </button>
            </div>
          </>
        )}
      </header>

      {updates.banner && (
        <UpdateBanner
          live={updates.banner.live}
          onApply={() => void updates.applyUpdate()}
          onIgnore={() => void updates.dismissUpdate()}
        />
      )}
      {updates.offlineReady && (
        <div class="update-banner" role="status">
          <span class="update-banner__text">📦 已可离线阅读</span>
          <button class="update-banner__btn" onClick={updates.dismissOfflineReady}>
            知道了
          </button>
        </div>
      )}

      <SyncBanner status={syncStatus} fail={syncFail} lastSyncedAt={lastSyncedAt} />

      <main
        ref={mainRef}
        class={current || session ? 'app__main app__main--flush' : 'app__main'}
      >
        {session ? (
          <EditorView
            path={session.path}
            value={session.content}
            saving={session.saving}
            onInput={write.setContent}
            onDiscard={() => void discardEditor()}
            assetLoader={assetLoader}
            autoDownloadAssets={settings?.autoDownloadAssets ?? true}
            renderMath={settings?.renderMath ?? false}
            renderMermaid={settings?.renderMermaid ?? false}
            theme={resolvedTheme}
          />
        ) : current ? (
          <>
            {showDraftBanner && (
              <div class="draft-banner" role="status">
                <span class="draft-banner__text">本机有未提交草稿</span>
                <button class="btn" onClick={() => void openEditor()}>
                  继续编辑
                </button>
              </div>
            )}
            <ReaderView
              key={current.path}
              path={current.path}
              content={current.content}
              backlinks={currentBacklinks}
              initialScrollTop={current.scrollTop}
              initialAnchor={current.anchor}
              onAnchorMiss={() => setNotice('未找到该标题，已从上次阅读位置打开')}
              assetLoader={assetLoader}
              refreshToken={readerTick}
              autoDownloadAssets={settings?.autoDownloadAssets ?? true}
              renderMath={settings?.renderMath ?? false}
              renderMermaid={settings?.renderMermaid ?? false}
              theme={resolvedTheme}
              tocPinned={settings?.tocPinned ?? false}
              onTocPinChange={(next) => void handleTocPinChange(next)}
              findOpen={findOpen}
              onFindClose={() => setFindOpen(false)}
              onOpenNote={(p) => void openNote(p)}
              onScroll={handleScroll}
            />
          </>
        ) : settings == null ? (
          <p class="app__hint">载入中…</p>
        ) : showSettings || !configured ? (
          <SettingsView
            onClose={() => setShowSettings(false)}
            onSaved={() => void handleSettingsSaved()}
            appVersion={updates.appVersion}
            lastCheckedAt={updates.lastCheckedAt}
            checking={updates.checking}
            latestNote={updates.latestNote}
            onCheckUpdates={() => void updates.checkForUpdates()}
            syncing={syncStatus === 'syncing'}
            onMirrorCleared={() => void handleMirrorCleared()}
            draftCount={draftPaths.size}
          />
        ) : recent.length === 0 && files.length === 0 ? (
          <div class="welcome">
            <p class="app__hint">
              还没有笔记。右上「刷新」同步你的私有仓库（需在设置里填好令牌）。
            </p>
          </div>
        ) : (
          <div class="home">
            <input
              class="search-input"
              type="search"
              placeholder="搜索标题 / 文件名 / 正文"
              value={query}
              onInput={handleQueryInput}
            />
            {query.trim() ? (
              <SearchResults
                hits={hits}
                query={query}
                onOpen={(p) => void openNote(p)}
                onOpenHeading={(p, anchor) => void openNote(p, anchor)}
              />
            ) : (
              <>
                {recent.length > 0 && (
                  <nav class="recent">
                    <h2 class="recent__title">最近打开</h2>
                    <ul class="recent__list">
                      {recent.map((r) => (
                        <li key={r.path}>
                          <button class="recent__item" onClick={() => void openNote(r.path)}>
                            {r.path}
                            {writeUi && draftPaths.has(r.path) && (
                              <span class="draft-mark">草稿</span>
                            )}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </nav>
                )}
                {files.length > 0 && (
                  <>
                    <h2 class="recent__title">全部笔记（{files.length}）</h2>
                    <NotesList
                      files={files}
                      onOpen={(p) => void openNote(p)}
                      draftPaths={writeUi ? draftPaths : undefined}
                    />
                  </>
                )}
              </>
            )}
          </div>
        )}
      </main>

      {conflict && (
        <ConflictPanel
          kind={conflict.kind}
          remoteContent={conflict.remoteContent}
          busy={conflict.busy}
          error={
            conflict.error ? conflictErrorText(conflict.error, conflict.kind) : null
          }
          onOverwrite={() => void overwriteConflict()}
          onDiscard={() => void discardConflict()}
          onCancel={write.cancelConflict}
        />
      )}

      {newNoteOpen && (
        <NewNotePanel
          directories={newNoteDirs}
          initialDir={lastNewNoteDir.current}
          busy={write.creating}
          error={newNoteError}
          onDirChange={(dir) => {
            lastNewNoteDir.current = dir
          }}
          onFieldChange={() => setNewNoteError(null)}
          onCancel={closeNewNote}
          onCreate={(input) => void handleCreateNote(input)}
        />
      )}

      {quickNoteOpen && (
        <QuickNotePanel
          busy={quickNote.busy}
          disabledReason={quickNoteDisabledReason}
          newDir={quickNewDir}
          appendPath={quickAppendPath}
          error={quickNoteError}
          onFieldChange={() => setQuickNoteError(null)}
          onCancel={closeQuickNote}
          onSaveNew={(text) => void handleQuickSaveNew(text)}
          onAppend={(text) => void handleQuickAppend(text)}
        />
      )}

      {notice && (
        <div class="notice" role="status">
          {notice}
        </div>
      )}
    </div>
  )
}
