// S1 · 设置存储
// 公共接口：loadSettings / saveSettings / clearSettings
// 设置（含细粒度令牌、owner/repo、同步开关、回写开关）只持久化在本应用自己的 IndexedDB。
// 隐私红线：令牌与仓库信息只应存在于设备本地，绝无任何硬编码的真实值。
// 数据库连接与事务由共享模块 src/idb.ts 集中拥有。

import { STORE_SETTINGS, withStore } from '../idb'
import type { ThemeMode } from '../theme/theme'

export interface AppSettings {
  /** 细粒度 PAT（设备本地；阅读只读即可，回写需 Contents 读写） */
  token: string
  /** GitHub owner */
  owner: string
  /** GitHub repo */
  repo: string
  /** 同步开关，默认开 */
  autoSync: boolean
  /** 回写开关，默认关；开启后允许编辑现有笔记并提交回仓库 */
  writeBackEnabled: boolean
  /** 速记开关，默认关；独立于回写开关，仍需读写令牌 */
  quickNoteEnabled: boolean
  /** 速记 · 新笔记目录（相对仓库路径；末尾 / 可用可无）；空串=未配置 */
  quickNoteNewDir: string
  /** 速记 · 追加目标文件（相对仓库路径）；空串=未配置 */
  quickNoteAppendPath: string
  /**
   * 打开笔记时自动下载图片/附件资源（默认开）；关=只显示已缓存，
   * 未缓存的不联网（点单个或「全下」才下载）
   */
  autoDownloadAssets: boolean
  /** 界面主题：深色（默认）/ 浅色 / 跟随系统 */
  theme: ThemeMode
  /** 渲染数学公式（KaTeX），默认关；关/错=静默当源码 */
  renderMath: boolean
  /** 渲染 Mermaid 图表，默认关；关/错=围栏当普通代码块 */
  renderMermaid: boolean
  /** 标题抽取用 markdown-it token 流（默认开；关=旧逐行正则）。更快但漏容器内标题 */
  betterHeadingExtract: boolean
  /** 显示反向链接（默认开；关=不抽内链、不建索引、阅读器不渲染区块） */
  backlinksEnabled: boolean
  /** 单篇 TOC 固定偏好：开=点目录条目后面板保持展开；全局存储，默认关 */
  tocPinned: boolean
  /** 最近已提示过的新版本串（Q8：同版本只提示一次；设备本地） */
  lastPromptedVersion: string
}

export const DEFAULT_SETTINGS: AppSettings = {
  token: '',
  owner: '',
  repo: '',
  autoSync: true,
  writeBackEnabled: false,
  quickNoteEnabled: false,
  quickNoteNewDir: 'quick-note/',
  quickNoteAppendPath: 'quick-note/quick-note.md',
  autoDownloadAssets: true,
  theme: 'dark',
  renderMath: false,
  renderMermaid: false,
  betterHeadingExtract: true,
  backlinksEnabled: true,
  tocPinned: false,
  lastPromptedVersion: ''
}

/** settings 表里设置记录的主键（存储统计也读它，故导出而非私有） */
export const SETTINGS_KEY = 'app'

export async function loadSettings(): Promise<AppSettings> {
  const raw = await withStore<Partial<AppSettings> | undefined>(STORE_SETTINGS, (s) =>
    s.get(SETTINGS_KEY)
  )
  return { ...DEFAULT_SETTINGS, ...(raw ?? {}) }
}

export async function saveSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  const next = { ...(await loadSettings()), ...patch }
  await withStore(STORE_SETTINGS, (s) => s.put(next, SETTINGS_KEY))
  return next
}

export async function clearSettings(): Promise<void> {
  await withStore(STORE_SETTINGS, (s) => s.delete(SETTINGS_KEY))
}

export function isConfigured(s: AppSettings): boolean {
  // owner+repo 非空即视为已配置：公开仓库可不填令牌，匿名只读
  return s.owner.length > 0 && s.repo.length > 0
}
