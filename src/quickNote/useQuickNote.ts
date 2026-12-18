// 速记的 Preact hook 适配：App 消费 busy 状态与命令，核心逻辑全在 session.ts。

import { useEffect, useReducer, useRef } from 'preact/hooks'
import { createQuickNoteSession } from './session'
import type {
  QuickNoteConfig,
  QuickNoteDeps,
  QuickNoteOutcome,
  QuickNoteSession
} from './session'
import type { WriteTarget } from '../write/access'

export interface UseQuickNoteOptions {
  target: () => WriteTarget | null
  config: () => QuickNoteConfig
  now?: () => Date
}

export interface QuickNoteHandle {
  busy: boolean
  saveNew(text: string): Promise<QuickNoteOutcome>
  append(text: string): Promise<QuickNoteOutcome>
}

export function useQuickNote(options: UseQuickNoteOptions): QuickNoteHandle {
  const optionsRef = useRef(options)
  optionsRef.current = options
  const coreRef = useRef<QuickNoteSession | null>(null)
  if (coreRef.current == null) {
    const deps: QuickNoteDeps = {
      target: () => optionsRef.current.target(),
      config: () => optionsRef.current.config(),
      now: () => optionsRef.current.now?.() ?? new Date()
    }
    coreRef.current = createQuickNoteSession(deps)
  }
  const core = coreRef.current
  const [, force] = useReducer((n: number) => n + 1, 0)
  useEffect(() => core.subscribe(() => force(0)), [core])
  return {
    busy: core.busy(),
    saveNew: core.saveNew,
    append: core.append
  }
}
