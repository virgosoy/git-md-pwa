// 回写会话的 Preact hook 适配：App 消费会话快照与命令，核心逻辑全在 session.ts。
// hook 只负责创建一次核心、订阅状态变化触发重渲染、把命令原样转发。

import { useEffect, useReducer, useRef } from 'preact/hooks'
import { createWriteSession } from './session'
import type {
  AcceptOutcome,
  CloseOutcome,
  CreateOutcome,
  DiscardOutcome,
  FlushOutcome,
  OpenInput,
  OpenOutcome,
  OverwriteOutcome,
  SaveOutcome,
  WriteSession,
  WriteSessionSnapshot
} from './session'
import type { WriteTarget } from './access'

export interface UseWriteSessionOptions {
  /** 当前写目标（access.writeTarget 的产物）；为 null 时写命令被拒 */
  target: () => WriteTarget | null
  onDraftSaved?: () => void
  onDraftError?: () => void
}

export interface WriteSessionHandle {
  session: WriteSessionSnapshot | null
  creating: boolean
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

export function useWriteSession(options: UseWriteSessionOptions): WriteSessionHandle {
  const optionsRef = useRef(options)
  optionsRef.current = options
  const coreRef = useRef<WriteSession | null>(null)
  if (coreRef.current == null) {
    coreRef.current = createWriteSession({
      target: () => optionsRef.current.target(),
      onDraftSaved: () => optionsRef.current.onDraftSaved?.(),
      onDraftError: () => optionsRef.current.onDraftError?.()
    })
  }
  const core = coreRef.current
  const [, force] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    return core.subscribe(() => force(0))
  }, [core])
  return {
    session: core.snapshot(),
    creating: core.creating(),
    open: core.open,
    setContent: core.setContent,
    flush: core.flush,
    save: core.save,
    overwrite: core.overwrite,
    acceptRemote: core.acceptRemote,
    discard: core.discard,
    cancelConflict: core.cancelConflict,
    close: core.close,
    createNote: core.createNote
  }
}
