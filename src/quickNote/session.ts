// 速记会话：速记命令的有状态核心（busy 重入守卫、远端读写与重试、镜像回填）。
// 无界面文案；outcome → 中文由 messages.ts 映射。纯规则（路径/文件名/追加正文）在 quickNote.ts。

import { GithubError } from '../github/client'
import type { FileContent, PutFileInput, PutFileResult } from '../github/client'
import { withTimeoutReject } from '../lib/async'
import { getFile, upsertFile } from '../mirror/store'
import type { WriteTarget } from '../write/access'
import { classifyWriteError } from '../write/errors'
import { NOT_CONFIGURED, SAVE_TIMEOUT_MS } from '../write/session'
import type { OutcomeFailure, WriteFailure } from '../write/session'
import {
  appendEntry,
  buildQuickNoteMessage,
  exceedsQuickNoteLimit,
  normalizeNewNoteContent,
  normalizeQuickNoteAppendPath,
  normalizeQuickNoteNewDir,
  quickNoteNewPath,
  utf8ByteLength
} from './quickNote'

/** 新笔记重名候选上限（原始名 + 时间戳 + -2..-9） */
const NEW_NOTE_MAX_ATTEMPTS = 10
/** 追加冲突重试：首次 + 重试 2 次 */
const APPEND_MAX_ATTEMPTS = 3

export type QuickNoteDestination = 'new' | 'append'

export interface QuickNoteConfig {
  /** settings.quickNoteNewDir 原始值 */
  newDir: string
  /** settings.quickNoteAppendPath 原始值 */
  appendPath: string
}

export interface QuickNoteSaved {
  kind: 'saved'
  mode: 'new' | 'append'
  path: string
  sha: string
  /** 实际写入的正文（已按目标文件行尾还原；已回填镜像） */
  content: string
}

export type QuickNoteFailure = OutcomeFailure

export type QuickNoteOutcome =
  | QuickNoteSaved
  | { kind: 'busy' }
  | { kind: 'empty' }
  | { kind: 'too-large' }
  | { kind: 'not-configured'; destination: QuickNoteDestination }
  | { kind: 'invalid-target'; destination: QuickNoteDestination; detail: string }
  | { kind: 'name-exhausted' }
  | { kind: 'retry-exhausted' }
  | QuickNoteFailure

export interface QuickNoteDeps {
  /** 当前写目标（access.quickNoteTarget 的产物）；为 null 时命令被拒 */
  target: () => WriteTarget | null
  config: () => QuickNoteConfig
  /** 可注入时钟（测试）；默认当前时间 */
  now?: () => Date
}

export interface QuickNoteSession {
  busy(): boolean
  subscribe(listener: () => void): () => void
  saveNew(text: string): Promise<QuickNoteOutcome>
  append(text: string): Promise<QuickNoteOutcome>
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function toFailure(err: unknown, stage?: WriteFailure['stage']): QuickNoteFailure {
  const rawKind = classifyWriteError(err)
  const kind: QuickNoteFailure['kind'] = rawKind === 'conflict' ? 'api' : rawKind
  const detail =
    kind === 'auth' && err instanceof GithubError
      ? (err.details ?? err.message)
      : errorMessage(err)
  return stage ? { kind, detail, stage } : { kind, detail }
}

function withSaveTimeout<T>(p: Promise<T>): Promise<T> {
  return withTimeoutReject(p, SAVE_TIMEOUT_MS, () => new GithubError('timeout', 'network'))
}

function getRemote(target: WriteTarget, path: string): Promise<FileContent> {
  return withSaveTimeout(target.client.getFileContent(target.repo, path))
}

function putFile(
  target: WriteTarget,
  path: string,
  input: PutFileInput
): Promise<PutFileResult> {
  return withSaveTimeout(target.client.putFile(target.repo, path, input))
}

async function storeLocalVersion(path: string, content: string, sha: string): Promise<void> {
  try {
    await upsertFile({
      path,
      sha,
      content,
      size: utf8ByteLength(content),
      status: 'ok'
    })
  } catch {
    // 镜像回填失败不阻断提交结果；下次同步按 sha 校准
  }
}

export function createQuickNoteSession(deps: QuickNoteDeps): QuickNoteSession {
  let busyFlag = false
  const listeners = new Set<() => void>()
  const now = deps.now ?? (() => new Date())

  function notify(): void {
    for (const listener of listeners) listener()
  }

  function setBusy(next: boolean): void {
    busyFlag = next
    notify()
  }

  async function saveNew(text: string): Promise<QuickNoteOutcome> {
    if (busyFlag) return { kind: 'busy' }
    if (text.trim() === '') return { kind: 'empty' }
    const dir = normalizeQuickNoteNewDir(deps.config().newDir)
    if (dir.error != null) {
      return { kind: 'invalid-target', destination: 'new', detail: dir.error }
    }
    if (dir.dir === '') return { kind: 'not-configured', destination: 'new' }
    const content = normalizeNewNoteContent(text)
    if (exceedsQuickNoteLimit(content)) return { kind: 'too-large' }
    const target = deps.target()
    if (!target) return { kind: 'forbidden', detail: NOT_CONFIGURED }

    setBusy(true)
    try {
      const date = now()
      for (let attempt = 0; attempt < NEW_NOTE_MAX_ATTEMPTS; attempt++) {
        const path = quickNoteNewPath(dir.dir, text, date, attempt)
        let existing
        try {
          existing = await getFile(path)
        } catch (err) {
          return { kind: 'api', detail: errorMessage(err), stage: 'mirror-read' }
        }
        if (existing) continue
        try {
          const result = await putFile(target, path, {
            content,
            message: buildQuickNoteMessage('new', path)
          })
          await storeLocalVersion(path, content, result.sha)
          return { kind: 'saved', mode: 'new', path, sha: result.sha, content }
        } catch (err) {
          // 未带 sha 撞远端已有文件（409/422）：按重名换下一个候选
          if (classifyWriteError(err) === 'conflict') continue
          return toFailure(err)
        }
      }
      return { kind: 'name-exhausted' }
    } finally {
      setBusy(false)
    }
  }

  async function append(text: string): Promise<QuickNoteOutcome> {
    if (busyFlag) return { kind: 'busy' }
    if (text.trim() === '') return { kind: 'empty' }
    const dest = normalizeQuickNoteAppendPath(deps.config().appendPath)
    if (dest.error != null) {
      return { kind: 'invalid-target', destination: 'append', detail: dest.error }
    }
    if (dest.path === '') return { kind: 'not-configured', destination: 'append' }
    const input = normalizeNewNoteContent(text)
    if (exceedsQuickNoteLimit(input)) return { kind: 'too-large' }
    const target = deps.target()
    if (!target) return { kind: 'forbidden', detail: NOT_CONFIGURED }

    setBusy(true)
    try {
      for (let attempt = 0; attempt < APPEND_MAX_ATTEMPTS; attempt++) {
        let remote: FileContent | null = null
        try {
          remote = await getRemote(target, dest.path)
        } catch (err) {
          if (classifyWriteError(err) !== 'not-found') return toFailure(err)
        }
        const content =
          remote === null ? appendEntry('', input) : appendEntry(remote.content, input)
        if (exceedsQuickNoteLimit(content)) return { kind: 'too-large' }
        const message = buildQuickNoteMessage(remote === null ? 'new' : 'append', dest.path)
        const putInput: PutFileInput =
          remote === null ? { content, message } : { content, sha: remote.sha, message }
        try {
          const result = await putFile(target, dest.path, putInput)
          await storeLocalVersion(dest.path, content, result.sha)
          return { kind: 'saved', mode: 'append', path: dest.path, sha: result.sha, content }
        } catch (err) {
          // 并发修改或首次创建撞车：重新 GET 再追加
          if (classifyWriteError(err) === 'conflict') continue
          return toFailure(err)
        }
      }
      return { kind: 'retry-exhausted' }
    } finally {
      setBusy(false)
    }
  }

  return {
    busy: () => busyFlag,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    saveNew,
    append
  }
}
