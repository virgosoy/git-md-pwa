// 写权限门控与 settings → client/repo 构造的唯一所有者。
// githubTarget：只要求 owner/repo（token 可空，公开库匿名只读），供同步与资源复用；
// writeTarget：在 githubTarget 之上要求 writeBackEnabled + token，供回写 UI 与写命令复用。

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
