// 速记 outcome → 中文界面文案的纯映射；核心模块（quickNote / session / access）不产出界面文案。

import { failureText } from '../write/messages'
import type { QuickNoteOutcome, QuickNoteSaved } from './session'

export function quickNoteSavedText(outcome: QuickNoteSaved): string {
  return outcome.mode === 'new'
    ? `已存为新笔记：${outcome.path}`
    : `已追加到：${outcome.path}`
}

export function quickNoteErrorText(outcome: QuickNoteOutcome): string | null {
  switch (outcome.kind) {
    case 'busy':
    case 'saved':
      return null
    case 'empty':
      return '请输入文字或链接'
    case 'too-large':
      return '内容过大（超过 1MB），未保存'
    case 'not-configured':
      return outcome.destination === 'new'
        ? '请先在设置里配置速记的新笔记目录'
        : '请先在设置里配置速记的追加目标文件'
    case 'invalid-target':
      return outcome.detail
    case 'name-exhausted':
      return '同名文件过多，请稍后再试'
    case 'retry-exhausted':
      return '远端文件更新频繁，请稍后再试'
    default:
      if (outcome.stage === 'mirror-read') return '读取本机镜像失败，请稍后再试'
      return failureText(outcome)
  }
}
