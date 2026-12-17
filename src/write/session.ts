// 回写会话：一次编辑从打开笔记到保存、放弃或退出编辑期间，本机持有的那篇笔记的
// 编辑状态（正文、草稿、冲突、保存进行中）。
// 有状态核心拥有 500ms 草稿防抖、flush 与重入守卫；界面文案由 messages.ts 映射。

import { GithubError } from '../github/client'
import type { PutFileInput, PutFileResult } from '../github/client'
import { withTimeoutReject } from '../lib/async'
import { applyEol, detectEol, stripBom, toLf } from '../lib/eol'
import type { Eol } from '../lib/eol'
import { getFile, upsertFile } from '../mirror/store'
import {
  DRAFT_SAVE_DELAY_MS,
  MAX_EDIT_BYTES,
  deleteDraft,
  loadDraft,
  saveDraft
} from './draft'
import type { DraftRecord } from './draft'
import type { WriteTarget } from './access'
import { classifyWriteError } from './errors'
import type { WriteFailKind } from './errors'
import { buildCreateMessage } from './newNote'

export const SAVE_TIMEOUT_MS = 30_000

/** 写目标缺失（未配置 / 回写关闭）时失败详情的语义标记 */
export const NOT_CONFIGURED = 'not-configured'

export function buildCommitMessage(path: string): string {
  return `手机编辑：${path}`
}

export interface WriteFailure {
  kind: WriteFailKind
  detail?: string
  stage?: 'remote-read' | 'mirror-read'
}

/** 命令 outcome 里的失败：冲突走带快照的 conflict outcome，不在这里 */
export interface OutcomeFailure {
  kind: Exclude<WriteFailKind, 'conflict'>
  detail?: string
  stage?: WriteFailure['stage']
}

export type ConflictError = WriteFailure | { kind: 'draft-failed' }

export interface ConflictSnapshot {
  kind: 'changed' | 'deleted'
  remoteSha?: string
  remoteContent?: string
  busy: boolean
  error: ConflictError | null
}

export interface WriteSessionSnapshot {
  path: string
  content: string
  baseSha: string
  eol: Eol
  dirty: boolean
  saving: boolean
  conflict: ConflictSnapshot | null
}

export interface OpenInput {
  path: string
  /** 镜像里的原始正文（可带 BOM / CRLF） */
  content: string
  /** 镜像文件的 blob sha */
  sha: string
  /** 镜像记录的文件字节数；缺省时按 UTF-8 计算 content */
  size?: number
}

export type OpenOutcome = { kind: 'opened' } | { kind: 'too-large' }

export type FlushOutcome = { kind: 'flushed' } | { kind: 'draft-failed' }

export type CloseOutcome = { kind: 'closed' } | { kind: 'draft-failed' } | { kind: 'busy' }

export interface SavedOutcome {
  kind: 'saved'
  path: string
  sha: string
  /** 按原文件行尾还原后的正文（已回填镜像） */
  content: string
}

export interface ConflictOutcome {
  kind: 'conflict'
  conflict: ConflictSnapshot
}

export type SaveOutcome =
  | SavedOutcome
  | { kind: 'unchanged' }
  | { kind: 'busy' }
  | ConflictOutcome
  | OutcomeFailure

export type OverwriteOutcome = SaveOutcome

export interface AcceptedOutcome {
  kind: 'accepted'
  path: string
  sha: string
  content: string
}

export type AcceptOutcome =
  | AcceptedOutcome
  | { kind: 'busy' }
  | { kind: 'unchanged' }
  | { kind: 'draft-failed' }

export type DiscardOutcome =
  | { kind: 'discarded' }
  | { kind: 'busy' }
  | { kind: 'unchanged' }
  | { kind: 'draft-failed' }

export interface CreatedOutcome {
  kind: 'created'
  sha: string
}

export type CreateOutcome =
  | CreatedOutcome
  | { kind: 'exists' }
  | { kind: 'busy' }
  | OutcomeFailure

export interface WriteSessionDeps {
  /** 当前写目标（access.writeTarget 的产物）；为 null 时写命令被拒 */
  target: () => WriteTarget | null
  /** 防抖落草稿成功（刷新列表草稿标记） */
  onDraftSaved?: () => void
  /** 防抖落草稿失败（提示用户） */
  onDraftError?: () => void
}

export interface WriteSession {
  snapshot(): WriteSessionSnapshot | null
  creating(): boolean
  subscribe(listener: () => void): () => void
  open(input: OpenInput): Promise<OpenOutcome>
  setContent(text: string): void
  flush(): Promise<FlushOutcome>
  save(): Promise<SaveOutcome>
  overwrite(): Promise<OverwriteOutcome>
  acceptRemote(): Promise<AcceptOutcome>
  discard(): Promise<DiscardOutcome>
  cancelConflict(): void
  close(): Promise<CloseOutcome>
  createNote(path: string): Promise<CreateOutcome>
}

interface ActiveSession {
  path: string
  content: string
  /** 可确知的基准正文（LF）；草稿基于更早版本时为 null（必定视为有改动） */
  baseContent: string | null
  baseSha: string
  eol: Eol
  saving: boolean
  conflict: ConflictSnapshot | null
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).byteLength
}

function editorDirty(s: ActiveSession): boolean {
  return s.baseContent === null || toLf(s.content) !== s.baseContent
}

function errorMessage(err: unknown): string {
  if (err instanceof GithubError) return err.message
  return err instanceof Error ? err.message : String(err)
}

function classifyKind(err: unknown): WriteFailKind {
  return classifyWriteError(err).kind
}

function toFailure(err: unknown, stage?: WriteFailure['stage']): OutcomeFailure {
  const rawKind = classifyKind(err)
  const kind: OutcomeFailure['kind'] = rawKind === 'conflict' ? 'api' : rawKind
  const detail =
    err instanceof GithubError
      ? kind === 'auth'
        ? (err.details ?? err.message)
        : err.message
      : err instanceof Error
        ? err.message
        : String(err)
  return stage ? { kind, detail, stage } : { kind, detail }
}

function putWithTimeout(
  target: WriteTarget,
  path: string,
  input: PutFileInput
): Promise<PutFileResult> {
  return withTimeoutReject(
    target.client.putFile(target.repo, path, input),
    SAVE_TIMEOUT_MS,
    () => new GithubError('请求超时', 'network')
  )
}

async function storeLocalVersion(path: string, content: string, sha: string): Promise<void> {
  try {
    await upsertFile({ path, sha, content, size: utf8Bytes(content), status: 'ok' })
  } catch {
    // 镜像回填失败不阻断提交结果；下次同步按 sha 校准
  }
}

async function persistDraft(s: ActiveSession): Promise<void> {
  if (!editorDirty(s)) {
    await deleteDraft(s.path)
    return
  }
  await saveDraft({
    path: s.path,
    content: toLf(s.content),
    baseSha: s.baseSha,
    eol: s.eol,
    updatedAt: Date.now()
  })
}

export function createWriteSession(deps: WriteSessionDeps): WriteSession {
  let state: ActiveSession | null = null
  let creating = false
  let draftTimer: ReturnType<typeof setTimeout> | null = null
  const listeners = new Set<() => void>()

  function notify(): void {
    for (const listener of listeners) listener()
  }

  function clearDraftTimer(): void {
    if (draftTimer != null) {
      clearTimeout(draftTimer)
      draftTimer = null
    }
  }

  function snapshot(): WriteSessionSnapshot | null {
    if (!state) return null
    return {
      path: state.path,
      content: state.content,
      baseSha: state.baseSha,
      eol: state.eol,
      dirty: editorDirty(state),
      saving: state.saving,
      conflict: state.conflict ? { ...state.conflict } : null
    }
  }

  async function open(input: OpenInput): Promise<OpenOutcome> {
    if (state) throw new Error('write session already open')
    const size = input.size ?? utf8Bytes(input.content)
    if (size > MAX_EDIT_BYTES) return { kind: 'too-large' }
    const raw = stripBom(input.content)
    const base = toLf(raw)
    let draft: DraftRecord | undefined
    draft = await loadDraft(input.path)
    clearDraftTimer()
    state = draft
      ? {
          path: input.path,
          content: toLf(draft.content),
          // 草稿基于当前镜像版本时，才确知基准正文；否则视为必定有改动
          baseContent: draft.baseSha === input.sha ? base : null,
          baseSha: draft.baseSha,
          eol: draft.eol,
          saving: false,
          conflict: null
        }
      : {
          path: input.path,
          content: base,
          baseContent: base,
          baseSha: input.sha,
          eol: detectEol(raw),
          saving: false,
          conflict: null
        }
    notify()
    return { kind: 'opened' }
  }

  function setContent(text: string): void {
    const s = state
    if (!s) return
    s.content = text
    notify()
    clearDraftTimer()
    draftTimer = setTimeout(() => {
      draftTimer = null
      const cur = state
      if (!cur || cur.path !== s.path) return
      void persistDraft(cur)
        .then(() => deps.onDraftSaved?.())
        .catch(() => deps.onDraftError?.())
    }, DRAFT_SAVE_DELAY_MS)
  }

  async function flush(): Promise<FlushOutcome> {
    const s = state
    if (!s) return { kind: 'flushed' }
    clearDraftTimer()
    try {
      await persistDraft(s)
      return { kind: 'flushed' }
    } catch {
      return { kind: 'draft-failed' }
    }
  }

  async function close(): Promise<CloseOutcome> {
    const s = state
    if (!s) return { kind: 'closed' }
    if (s.saving) return { kind: 'busy' }
    clearDraftTimer()
    try {
      await persistDraft(s)
    } catch {
      return { kind: 'draft-failed' }
    }
    state = null
    notify()
    return { kind: 'closed' }
  }

  /** 提交成功后：清草稿、回填镜像、更新会话基准（镜像写失败交给下次同步校准）。 */
  async function afterSaved(
    s: ActiveSession,
    newSha: string,
    contentWithEol: string
  ): Promise<SavedOutcome> {
    // 提交已经成功：先清草稿，避免本地写库失败导致重复提交
    await deleteDraft(s.path).catch(() => {})
    await storeLocalVersion(s.path, contentWithEol, newSha)
    s.baseContent = toLf(s.content)
    s.baseSha = newSha
    s.saving = false
    s.conflict = null
    notify()
    return { kind: 'saved', path: s.path, sha: newSha, content: contentWithEol }
  }

  /** 409/422 后 GET 远端：区分真冲突 / 已删除 / 非冲突校验错误 / 读取失败。 */
  async function checkConflict(
    s: ActiveSession,
    target: WriteTarget,
    putError: unknown
  ): Promise<ConflictOutcome | OutcomeFailure> {
    try {
      const remote = await target.client.getFileContent(target.repo, s.path)
      if (remote.sha === s.baseSha) {
        // PUT 报 409/422 但远端 sha 没变：多半是校验错误而非冲突
        s.conflict = null
        notify()
        return { kind: 'api', detail: errorMessage(putError) }
      }
      s.conflict = {
        kind: 'changed',
        remoteSha: remote.sha,
        remoteContent: remote.content,
        busy: false,
        error: null
      }
      notify()
      return { kind: 'conflict', conflict: { ...s.conflict } }
    } catch (err) {
      if (classifyKind(err) === 'not-found') {
        s.conflict = { kind: 'deleted', busy: false, error: null }
        notify()
        return { kind: 'conflict', conflict: { ...s.conflict } }
      }
      s.conflict = null
      notify()
      return toFailure(err, 'remote-read')
    }
  }

  async function save(): Promise<SaveOutcome> {
    const s = state
    if (!s) return { kind: 'unchanged' }
    if (s.saving) return { kind: 'busy' }
    if (!editorDirty(s)) return { kind: 'unchanged' }
    const target = deps.target()
    if (!target) return { kind: 'forbidden', detail: NOT_CONFIGURED }
    s.saving = true
    clearDraftTimer()
    notify()
    try {
      await persistDraft(s)
      const content = applyEol(s.content, s.eol)
      const result = await putWithTimeout(target, s.path, {
        content,
        sha: s.baseSha,
        message: buildCommitMessage(s.path)
      })
      return await afterSaved(s, result.sha, content)
    } catch (err) {
      const kind = classifyKind(err)
      if (kind === 'conflict') {
        const outcome = await checkConflict(s, target, err)
        s.saving = false
        notify()
        return outcome
      }
      const failure = toFailure(err)
      s.saving = false
      notify()
      return failure
    }
  }

  async function overwrite(): Promise<OverwriteOutcome> {
    const s = state
    if (!s) return { kind: 'unchanged' }
    const c = s.conflict
    if (!c) return { kind: 'unchanged' }
    if (s.saving || c.busy) return { kind: 'busy' }
    const target = deps.target()
    if (!target) {
      s.conflict = {
        ...c,
        busy: false,
        error: { kind: 'forbidden', detail: NOT_CONFIGURED }
      }
      notify()
      return { kind: 'conflict', conflict: { ...s.conflict } }
    }
    clearDraftTimer()
    s.conflict = { ...c, busy: true, error: null }
    notify()
    try {
      const content = applyEol(s.content, s.eol)
      const result = await putWithTimeout(target, s.path, {
        content,
        sha: c.kind === 'changed' ? c.remoteSha : undefined,
        message: buildCommitMessage(s.path)
      })
      return await afterSaved(s, result.sha, content)
    } catch (err) {
      const kind = classifyKind(err)
      if (kind === 'conflict') {
        return await checkConflict(s, target, err)
      }
      const failure = toFailure(err)
      const current = s.conflict ?? c
      s.conflict = { ...current, busy: false, error: failure }
      notify()
      return { kind: 'conflict', conflict: { ...s.conflict } }
    }
  }

  async function acceptRemote(): Promise<AcceptOutcome> {
    const s = state
    if (!s) return { kind: 'unchanged' }
    const c = s.conflict
    if (!c) return { kind: 'unchanged' }
    if (s.saving || c.busy) return { kind: 'busy' }
    if (c.kind !== 'changed' || !c.remoteSha || c.remoteContent == null) {
      return { kind: 'unchanged' }
    }
    s.conflict = { ...c, busy: true, error: null }
    notify()
    const path = s.path
    const remoteSha = c.remoteSha
    const remoteContent = c.remoteContent
    try {
      await deleteDraft(path)
    } catch {
      s.conflict = { ...c, busy: false, error: { kind: 'draft-failed' } }
      notify()
      return { kind: 'draft-failed' }
    }
    await storeLocalVersion(path, remoteContent, remoteSha)
    clearDraftTimer()
    state = null
    notify()
    return { kind: 'accepted', path, sha: remoteSha, content: remoteContent }
  }

  async function discard(): Promise<DiscardOutcome> {
    const s = state
    if (!s) return { kind: 'unchanged' }
    if (s.saving || s.conflict?.busy) return { kind: 'busy' }
    clearDraftTimer()
    if (s.conflict) {
      s.conflict = { ...s.conflict, busy: true, error: null }
      notify()
    }
    try {
      await deleteDraft(s.path)
    } catch {
      if (s.conflict) {
        s.conflict = { ...s.conflict, busy: false, error: { kind: 'draft-failed' } }
        notify()
      }
      return { kind: 'draft-failed' }
    }
    state = null
    notify()
    return { kind: 'discarded' }
  }

  function cancelConflict(): void {
    const s = state
    if (!s || !s.conflict || s.conflict.busy) return
    s.conflict = null
    notify()
  }

  async function createNote(path: string): Promise<CreateOutcome> {
    if (creating) return { kind: 'busy' }
    creating = true
    notify()
    try {
      // 本地镜像已有同 path：不发请求
      let existing
      try {
        existing = await getFile(path)
      } catch {
        return { kind: 'api', stage: 'mirror-read' }
      }
      if (existing) return { kind: 'exists' }
      const target = deps.target()
      if (!target) return { kind: 'forbidden', detail: NOT_CONFIGURED }
      try {
        const result = await putWithTimeout(target, path, {
          content: '',
          message: buildCreateMessage(path)
        })
        try {
          await upsertFile({ path, sha: result.sha, content: '', size: 0, status: 'ok' })
        } catch {
          // 本地回填失败不阻断创建结果；下次同步按 sha 校准
        }
        return { kind: 'created', sha: result.sha }
      } catch (err) {
        if (classifyKind(err) === 'conflict') {
          try {
            await target.client.getFileContent(target.repo, path)
            return { kind: 'exists' }
          } catch {
            return { kind: 'api', detail: errorMessage(err) }
          }
        }
        return toFailure(err)
      }
    } finally {
      creating = false
      notify()
    }
  }

  return {
    snapshot,
    creating: () => creating,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    open,
    setContent,
    flush,
    save,
    overwrite,
    acceptRemote,
    discard,
    cancelConflict,
    close,
    createNote
  }
}
