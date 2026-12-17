// 回写 outcome → 中文界面文案的纯映射；核心模块（session / access / errors）不产出界面文案。

import { NOT_CONFIGURED } from './session'
import type {
  AcceptOutcome,
  CloseOutcome,
  ConflictError,
  ConflictSnapshot,
  CreateOutcome,
  DiscardOutcome,
  OpenOutcome,
  SaveOutcome,
  WriteFailure
} from './session'

export function failureText(failure: WriteFailure): string {
  switch (failure.kind) {
    case 'network':
      return '网络错误或请求超时'
    case 'auth':
      return `令牌无效或已过期：${failure.detail ?? ''}。请到设置更新令牌`
    case 'forbidden':
      if (failure.detail === NOT_CONFIGURED) return '请先在设置里填写令牌与仓库'
      return '当前令牌没有写权限，请到设置换成 Contents: Read and write 的令牌'
    case 'not-found':
      return failure.detail ?? '文件不存在'
    case 'too-large':
      return '文件过大，GitHub 拒绝了这次提交'
    case 'conflict':
      return '远端文件已更新'
    case 'api':
      return failure.detail ?? '请求失败'
  }
}

export function openText(outcome: OpenOutcome): string | null {
  return outcome.kind === 'too-large' ? '文件过大，暂不支持手机编辑' : null
}

export function closeText(outcome: CloseOutcome): string | null {
  return outcome.kind === 'draft-failed' ? '草稿保存失败，请重试' : null
}

export function saveText(outcome: SaveOutcome): string | null {
  switch (outcome.kind) {
    case 'saved':
      return '已提交'
    case 'unchanged':
    case 'busy':
    case 'conflict':
      return null
    default:
      if (outcome.stage === 'remote-read') return '远端版本读取失败，草稿已保留；请稍后再试'
      if (outcome.kind === 'network') return '已存草稿，联网后再保存'
      return failureText(outcome)
  }
}

export function acceptText(outcome: AcceptOutcome): string | null {
  return outcome.kind === 'accepted' ? '已加载远端版本' : null
}

export function discardText(outcome: DiscardOutcome, inConflict = false): string | null {
  if (outcome.kind === 'discarded') {
    return inConflict
      ? '已放弃草稿；该文件在远端已不存在，下次同步会移除'
      : '草稿已丢弃'
  }
  if (outcome.kind === 'draft-failed') return '丢弃草稿失败，请重试'
  return null
}

export function conflictErrorText(
  error: ConflictError,
  kind: ConflictSnapshot['kind']
): string {
  if (error.kind === 'draft-failed') {
    return kind === 'changed' ? '加载远端版本失败，请重试' : '丢弃草稿失败，请重试'
  }
  return failureText(error)
}

export function createText(outcome: CreateOutcome): string | null {
  switch (outcome.kind) {
    case 'created':
    case 'busy':
      return null
    case 'exists':
      return '已存在同名笔记'
    default:
      if (outcome.stage === 'mirror-read') return '读取本机镜像失败，请稍后再试'
      if (outcome.kind === 'network') return '新建失败，需要联网后再试'
      if (outcome.kind === 'auth' || outcome.kind === 'forbidden') {
        return failureText(outcome)
      }
      return outcome.detail || '新建失败，请稍后再试'
  }
}
