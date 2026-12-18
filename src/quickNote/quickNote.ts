// 速记纯逻辑：目的地路径规范化/校验、首行文件名、重名候选、追加正文拼装、上限与提交说明。
// 不含网络与 IDB；「输入 → 写入正文」独立成纯函数，后续「一键总结再保存」可作为转换步骤插入。

import { applyEol, detectEol, stripBom, toLf } from '../lib/eol'
import { MAX_EDIT_BYTES } from '../write/draft'

/** 速记单次写入上限（沿用回写 1MB 上限） */
export const QUICK_NOTE_MAX_BYTES = MAX_EDIT_BYTES

const CONTROL_CHARS = /[\u0000-\u001F\u007F]/
const MAX_STEM_CHARS = 50
const ILLEGAL_FILENAME_CHARS = /[/\\:*?"<>|]/g
const MARKER_PREFIX = /^(?:#{1,6}\s*|>\s*|[-*+]\s+|\d+[.)]\s+)/

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** 链接回退/无首行内容时的时间戳文件名：YYYY-MM-DD-HHmmss（本地时间） */
export function formatFallbackStamp(date: Date): string {
  return (
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}` +
    `-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`
  )
}

/** 重名后缀时间戳：YYYYMMDD-HHmmss（本地时间） */
export function formatDuplicateStamp(date: Date): string {
  return (
    `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}` +
    `-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`
  )
}

export interface NormalizedNewDir {
  /** 规范化后的相对目录（无首尾 /）；空串表示未配置 */
  dir: string
  /** 非法原因；空串或合法时为 null */
  error: string | null
}

/** 新笔记目录：可带末尾 /，使用前去掉；空串=未配置。 */
export function normalizeQuickNoteNewDir(raw: string): NormalizedNewDir {
  const trimmed = raw.trim()
  if (trimmed === '') return { dir: '', error: null }
  if (trimmed.includes('\\')) return { dir: '', error: '目录路径不能包含 \\' }
  if (CONTROL_CHARS.test(trimmed)) return { dir: '', error: '目录路径不能包含控制字符' }
  if (trimmed.startsWith('/')) return { dir: '', error: '目录路径不能以 / 开头' }
  const stripped = trimmed.replace(/\/+$/, '')
  if (stripped === '') return { dir: '', error: '目录路径不能只有 /' }
  const segments = stripped.split('/').map((s) => s.trim())
  if (segments.some((s) => s === '')) {
    return { dir: '', error: '目录路径不能出现空目录名（如 //）' }
  }
  if (segments.some((s) => s === '.' || s === '..')) {
    return { dir: '', error: '目录名不能是 . 或 ..' }
  }
  return { dir: segments.join('/'), error: null }
}

export interface NormalizedAppendPath {
  /** 规范化后的相对文件路径（自动补 .md）；空串表示未配置 */
  path: string
  /** 非法原因；空串或合法时为 null */
  error: string | null
}

/** 追加目标文件：空串=未配置；自动补 .md；拒绝绝对路径/空段/./..。 */
export function normalizeQuickNoteAppendPath(raw: string): NormalizedAppendPath {
  const trimmed = raw.trim()
  if (trimmed === '') return { path: '', error: null }
  if (trimmed.includes('\\')) return { path: '', error: '文件路径不能包含 \\' }
  if (CONTROL_CHARS.test(trimmed)) return { path: '', error: '文件路径不能包含控制字符' }
  if (trimmed.startsWith('/')) return { path: '', error: '文件路径不能以 / 开头' }
  const segments = trimmed.split('/').map((s) => s.trim())
  if (segments.some((s) => s === '')) {
    return { path: '', error: '文件路径不能出现空目录名（不能以 / 结尾或出现 //）' }
  }
  if (segments.some((s) => s === '.' || s === '..')) {
    return { path: '', error: '目录名不能是 . 或 ..' }
  }
  const last = segments.length - 1
  if (!/\.md$/i.test(segments[last])) segments[last] = `${segments[last]}.md`
  return { path: segments.join('/'), error: null }
}

function firstNonEmptyLine(text: string): string {
  const lines = stripBom(text).split(/\r\n|\r|\n/)
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed !== '') return trimmed
  }
  return ''
}

/**
 * 新笔记文件名主干：首行非空文本 → 去行首 Markdown 标记 → 非法字符换空格 → 折叠空白
 * → 截断 50 字符；首行是 http(s) 链接或清洗后为空时回退本地时间戳。
 */
export function deriveQuickNoteStem(text: string, date: Date): string {
  const line = firstNonEmptyLine(text)
  if (line === '' || /^https?:\/\//i.test(line)) return formatFallbackStamp(date)
  let stem = line
  for (;;) {
    const next = stem.replace(MARKER_PREFIX, '')
    if (next === stem) break
    stem = next
  }
  stem = stem.replace(ILLEGAL_FILENAME_CHARS, ' ').replace(/\s+/g, ' ').trim()
  if (stem === '') return formatFallbackStamp(date)
  const chars = Array.from(stem)
  if (chars.length > MAX_STEM_CHARS) {
    stem = chars.slice(0, MAX_STEM_CHARS).join('').trim()
  }
  return stem === '' ? formatFallbackStamp(date) : stem
}

/**
 * 新笔记 path。attempt 0 = 原始名；1 = 追加 -YYYYMMDD-HHmmss；2 起再追加 -2、-3…
 */
export function quickNoteNewPath(
  dir: string,
  text: string,
  date: Date,
  attempt = 0
): string {
  const stem = deriveQuickNoteStem(text, date)
  if (attempt <= 0) return `${dir}/${stem}.md`
  const stamp = formatDuplicateStamp(date)
  const suffix = attempt === 1 ? `-${stamp}` : `-${stamp}-${attempt}`
  return `${dir}/${stem}${suffix}.md`
}

/** 新笔记正文：输入原文按 LF 规范化，不额外增删内容。 */
export function normalizeNewNoteContent(input: string): string {
  return toLf(input)
}

/**
 * 追加到已有文件的新正文：
 * - 丢 BOM、沿用目标文件行尾（LF/CRLF）；
 * - 空文件：原文 + 末尾换行；
 * - 非空：末尾不足一个空行则补空行，再接原文（末尾补一个换行）。
 */
export function appendEntry(existingRaw: string, input: string): string {
  const raw = stripBom(existingRaw)
  const eol = detectEol(raw)
  const existing = toLf(raw)
  const entry = normalizeNewNoteContent(input)
  const withNewline = entry.endsWith('\n') ? entry : `${entry}\n`
  let combined: string
  if (existing === '') {
    combined = withNewline
  } else {
    const sep = existing.endsWith('\n\n') ? '' : existing.endsWith('\n') ? '\n' : '\n\n'
    combined = existing + sep + withNewline
  }
  return applyEol(combined, eol)
}

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength
}

export function exceedsQuickNoteLimit(text: string): boolean {
  return utf8ByteLength(text) > QUICK_NOTE_MAX_BYTES
}

/** 提交说明：new 也用于「追加时首次创建目标文件」。 */
export function buildQuickNoteMessage(mode: 'new' | 'append', path: string): string {
  return mode === 'new' ? `手机速记：${path}` : `手机速记追加：${path}`
}
