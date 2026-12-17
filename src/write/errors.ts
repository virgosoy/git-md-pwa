// 写错误分类：把 GitHub / 网络错误映射成语义 kind（界面文案在 messages.ts）。
// 409 与 422 都先按「疑似冲突」处理；调用方会 GET 远端文件再区分
// 「sha 不匹配」「文件已删除」「文件过大」「其他校验错误」。

import { GithubError } from '../github/client'

export type WriteFailKind =
  | 'network'
  | 'auth'
  | 'forbidden'
  | 'not-found'
  | 'too-large'
  | 'conflict'
  | 'api'

function isTooLarge(detail: string): boolean {
  return /too large/i.test(detail)
}

export function classifyWriteError(err: unknown): WriteFailKind {
  if (err instanceof GithubError) {
    switch (err.status) {
      case 'network':
        return 'network'
      case 401:
        return 'auth'
      case 403:
        return 'forbidden'
      case 404:
        return 'not-found'
      case 409:
        return 'conflict'
      case 413:
        return 'too-large'
      case 422:
        if (isTooLarge(err.details ?? '') || isTooLarge(err.message)) return 'too-large'
        return 'conflict'
      default:
        return 'api'
    }
  }
  return 'api'
}
