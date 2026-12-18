// 写权限门控与 settings → client/repo 构造的唯一所有者。
// githubTarget：只要求 owner/repo（token 可空，公开库匿名只读），供同步与资源复用；
// writeTarget：在 githubTarget 之上要求 writeBackEnabled + token，供回写 UI 与写命令复用；
// quickNoteTarget（31）：在 githubTarget 之上要求 quickNoteEnabled + token，独立于回写开关。

import { createGithubClient } from '../github/client'
import type { GithubClient, Repository } from '../github/client'

export interface WriteTarget {
  client: GithubClient
  repo: Repository
}

export interface GithubTargetSettings {
  token?: string
  owner?: string
  repo?: string
}

export interface WriteTargetSettings extends GithubTargetSettings {
  writeBackEnabled?: boolean
}

export interface QuickNoteTargetSettings extends GithubTargetSettings {
  quickNoteEnabled?: boolean
}

export function githubTarget(
  settings: GithubTargetSettings | null | undefined
): WriteTarget | null {
  if (!settings || !settings.owner || !settings.repo) return null
  return {
    client: createGithubClient(settings.token ?? ''),
    repo: { owner: settings.owner, repo: settings.repo }
  }
}

export function writeTarget(
  settings: WriteTargetSettings | null | undefined
): WriteTarget | null {
  if (!settings || !settings.writeBackEnabled || !settings.token) return null
  return githubTarget(settings)
}

/** 速记写目标：开关 + token + owner/repo；不要求 writeBackEnabled。 */
export function quickNoteTarget(
  settings: QuickNoteTargetSettings | null | undefined
): WriteTarget | null {
  if (!settings || !settings.quickNoteEnabled || !settings.token) return null
  return githubTarget(settings)
}
