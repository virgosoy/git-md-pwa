// 回写会话：一次编辑从打开笔记到保存、放弃或退出编辑期间，本机持有的那篇笔记的
// 编辑状态（正文、草稿、冲突、保存进行中）。
// 有状态核心拥有 500ms 草稿防抖、flush 与重入守卫；界面文案由 messages.ts 映射。

import { detectEol, stripBom, toLf } from '../lib/eol'
import type { Eol } from '../lib/eol'
import {
  DRAFT_SAVE_DELAY_MS,
  MAX_EDIT_BYTES,
  deleteDraft,
  loadDraft,
  saveDraft
} from './draft'
import type { DraftRecord } from './draft'
import type { WriteTarget } from './access'
import type { WriteFailKind } from './errors'

export interface WriteFailure {
  kind: WriteFailKind
  detail?: string
  stage?: 'remote-read' | 'mirror-read'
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
  close(): Promise<CloseOutcome>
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

  return {
    snapshot,
    creating: () => false,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    open,
    setContent,
    flush,
    close
  }
}
