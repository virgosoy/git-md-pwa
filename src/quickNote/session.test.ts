import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { GithubError } from '../github/client'
import type { GithubClient } from '../github/client'
import { getFile, upsertFile } from '../mirror/store'
import { SAVE_TIMEOUT_MS } from '../write/session'
import { wipeDb } from '../test/wipeDb'
import { QUICK_NOTE_MAX_BYTES } from './quickNote'
import { createQuickNoteSession } from './session'
import type { QuickNoteConfig } from './session'
import type { WriteTarget } from '../write/access'

const repo = { owner: 'me', repo: 'fixtures' }
const NOW = new Date(2026, 11, 18, 9, 5, 7) // 2026-12-18 09:05:07 本地时间

function fakeClient(overrides: Partial<GithubClient> = {}): GithubClient {
  return {
    getTree: vi.fn(),
    getRawFile: vi.fn(),
    getRawBytes: vi.fn(),
    getFileContent: vi.fn(),
    putFile: vi.fn(),
    ...overrides
  } as unknown as GithubClient
}

function targetOf(client: GithubClient): WriteTarget {
  return { client, repo }
}

const DEFAULT_CONFIG: QuickNoteConfig = {
  newDir: 'quick-note/',
  appendPath: 'quick-note/quick-note.md'
}

function makeSession(
  opts: {
    client?: GithubClient
    target?: () => WriteTarget | null
    config?: Partial<QuickNoteConfig>
    now?: () => Date
  } = {}
) {
  const client = opts.client ?? fakeClient()
  const config = { ...DEFAULT_CONFIG, ...opts.config }
  const session = createQuickNoteSession({
    target: opts.target ?? (() => targetOf(client)),
    config: () => config,
    now: opts.now ?? (() => NOW)
  })
  return { session, client }
}

function putArgs(putFile: ReturnType<typeof vi.fn>, i = 0): [unknown, string, Record<string, unknown>] {
  return putFile.mock.calls[i] as [unknown, string, Record<string, unknown>]
}

/** 让 fake-indexeddb 的 setImmediate 阶段跑完（假定时器只接管 setTimeout/clearTimeout）。 */
function settle(): Promise<void> {
  return new Promise((resolve) => {
    const schedule = (globalThis as unknown as { setImmediate?: (fn: () => void) => void })
      .setImmediate
    if (schedule) schedule(() => resolve())
    else resolve()
  })
}

async function waitForCall(fn: ReturnType<typeof vi.fn>): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (fn.mock.calls.length > 0) return
    await settle()
  }
  throw new Error('mock 未被调用')
}

describe('速记会话 · 存为新笔记', () => {
  beforeEach(async () => {
    await wipeDb()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('成功：PUT 不带 sha，正文=原文 LF，文件名=首行内容，提交说明与镜像回填', async () => {
    const putFile = vi.fn(async () => ({ sha: 'newsha' }))
    const { session } = makeSession({ client: fakeClient({ putFile }) })

    const outcome = await session.saveNew('# 想法\r\n正文\r\n')

    expect(outcome).toEqual({
      kind: 'saved',
      mode: 'new',
      path: 'quick-note/想法.md',
      sha: 'newsha',
      content: '# 想法\n正文\n'
    })
    expect(putFile).toHaveBeenCalledTimes(1)
    const [r, path, input] = putArgs(putFile)
    expect(r).toEqual(repo)
    expect(path).toBe('quick-note/想法.md')
    expect(input).toEqual({
      content: '# 想法\n正文\n',
      message: '手机速记：quick-note/想法.md'
    })
    expect('sha' in input).toBe(false)

    const stored = await getFile('quick-note/想法.md')
    expect(stored).toMatchObject({
      path: 'quick-note/想法.md',
      sha: 'newsha',
      content: '# 想法\n正文\n',
      status: 'ok'
    })
  })

  it('首行是链接：回退时间戳文件名', async () => {
    const putFile = vi.fn(async () => ({ sha: 's1' }))
    const { session } = makeSession({ client: fakeClient({ putFile }) })

    const outcome = await session.saveNew('https://example.com/a/b')

    expect(outcome).toMatchObject({
      kind: 'saved',
      path: 'quick-note/2026-12-18-090507.md'
    })
  })

  it('本地镜像已有同名：跳过原始名，用带时间戳后缀的新文件名', async () => {
    await upsertFile({
      path: 'quick-note/想法.md',
      sha: 'old',
      content: '旧',
      size: 3,
      status: 'ok'
    })
    const putFile = vi.fn(async () => ({ sha: 's2' }))
    const { session } = makeSession({ client: fakeClient({ putFile }) })

    const outcome = await session.saveNew('想法')

    expect(outcome).toMatchObject({
      kind: 'saved',
      path: 'quick-note/想法-20261218-090507.md',
      sha: 's2'
    })
    expect(putFile).toHaveBeenCalledTimes(1)
    expect(putArgs(putFile)[1]).toBe('quick-note/想法-20261218-090507.md')
  })

  it('远端 409（PUT 未带 sha 撞已有文件）：换带时间戳的名字重试', async () => {
    const putFile = vi
      .fn()
      .mockRejectedValueOnce(new GithubError('GitHub 422：sha missing', 422))
      .mockResolvedValueOnce({ sha: 's2' })
    const { session } = makeSession({ client: fakeClient({ putFile }) })

    const outcome = await session.saveNew('想法')

    expect(outcome).toMatchObject({
      kind: 'saved',
      path: 'quick-note/想法-20261218-090507.md',
      sha: 's2'
    })
    expect(putFile).toHaveBeenCalledTimes(2)
    expect(putArgs(putFile, 0)[1]).toBe('quick-note/想法.md')
    expect(putArgs(putFile, 1)[1]).toBe('quick-note/想法-20261218-090507.md')
  })

  it('重名候选耗尽：返回 name-exhausted', async () => {
    const putFile = vi.fn(async () => {
      throw new GithubError('GitHub 409', 409)
    })
    const { session } = makeSession({ client: fakeClient({ putFile }) })

    const outcome = await session.saveNew('想法')

    expect(outcome).toEqual({ kind: 'name-exhausted' })
    expect(putFile.mock.calls.length).toBeGreaterThan(2)
    expect(putArgs(putFile, 2)[1]).toBe('quick-note/想法-20261218-090507-2.md')
  })

  it('空输入、too-large、未配置/非法目录、缺目标都在发请求前返回', async () => {
    const putFile = vi.fn()
    const client = fakeClient({ putFile })

    const { session } = makeSession({ client })
    expect(await session.saveNew('   \n')).toEqual({ kind: 'empty' })

    expect(await session.saveNew('a'.repeat(QUICK_NOTE_MAX_BYTES + 1))).toEqual({
      kind: 'too-large'
    })

    const empty = makeSession({ client, config: { newDir: '' } })
    expect(await empty.session.saveNew('想法')).toEqual({
      kind: 'not-configured',
      destination: 'new'
    })

    const invalid = makeSession({ client, config: { newDir: '../escape/' } })
    const bad = await invalid.session.saveNew('想法')
    expect(bad).toMatchObject({ kind: 'invalid-target', destination: 'new' })

    const noTarget = makeSession({ client, target: () => null })
    expect(await noTarget.session.saveNew('想法')).toEqual({
      kind: 'forbidden',
      detail: 'not-configured'
    })
    expect(putFile).not.toHaveBeenCalled()
  })

  it('错误映射：401 → auth，网络 → network', async () => {
    const putFile = vi
      .fn()
      .mockRejectedValueOnce(new GithubError('GitHub 401：Bad credentials', 401, 'Bad credentials'))
      .mockRejectedValueOnce(new GithubError('offline', 'network'))
    const { session } = makeSession({ client: fakeClient({ putFile }) })

    expect(await session.saveNew('想法')).toMatchObject({
      kind: 'auth',
      detail: 'Bad credentials'
    })
    expect(await session.saveNew('想法')).toMatchObject({ kind: 'network' })
  })

  it('进行中重入返回 busy；完成后恢复', async () => {
    let finish!: (v: { sha: string }) => void
    const putFile = vi.fn(
      () =>
        new Promise<{ sha: string }>((resolve) => {
          finish = resolve
        })
    )
    const { session } = makeSession({ client: fakeClient({ putFile }) })

    const first = session.saveNew('想法')
    await waitForCall(putFile)
    expect(session.busy()).toBe(true)
    expect(await session.saveNew('第二条')).toEqual({ kind: 'busy' })

    finish({ sha: 's3' })
    expect(await first).toMatchObject({ kind: 'saved', sha: 's3' })
    expect(session.busy()).toBe(false)
  })

  it('超时按网络错误返回', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const putFile = vi.fn(() => new Promise<{ sha: string }>(() => {}))
    const { session } = makeSession({ client: fakeClient({ putFile }) })

    const pending = session.saveNew('想法')
    await waitForCall(putFile)
    await vi.advanceTimersByTimeAsync(SAVE_TIMEOUT_MS)

    expect(await pending).toEqual({ kind: 'network', detail: 'timeout' })
    expect(session.busy()).toBe(false)
  })
})

describe('速记会话 · 追加到固定笔记', () => {
  beforeEach(async () => {
    await wipeDb()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('远端已有文件：GET 后 PUT 带 sha，追加空行分隔，提示提交说明', async () => {
    const getFileContent = vi.fn(async () => ({ sha: 's1', content: '# 收集箱\n' }))
    const putFile = vi.fn(async () => ({ sha: 's2' }))
    const { session } = makeSession({ client: fakeClient({ getFileContent, putFile }) })

    const outcome = await session.append('新条目')

    expect(outcome).toEqual({
      kind: 'saved',
      mode: 'append',
      path: 'quick-note/quick-note.md',
      sha: 's2',
      content: '# 收集箱\n\n新条目\n'
    })
    expect(getFileContent).toHaveBeenCalledWith(repo, 'quick-note/quick-note.md')
    const [, path, input] = putArgs(putFile)
    expect(path).toBe('quick-note/quick-note.md')
    expect(input).toEqual({
      content: '# 收集箱\n\n新条目\n',
      sha: 's1',
      message: '手机速记追加：quick-note/quick-note.md'
    })
    expect(await getFile('quick-note/quick-note.md')).toMatchObject({
      sha: 's2',
      content: '# 收集箱\n\n新条目\n'
    })
  })

  it('远端不存在（404）：不带 sha 新建，原文 + 换行，提交说明用「手机速记」', async () => {
    const getFileContent = vi.fn(async () => {
      throw new GithubError('GitHub 404：Not Found', 404)
    })
    const putFile = vi.fn(async () => ({ sha: 's1' }))
    const { session } = makeSession({ client: fakeClient({ getFileContent, putFile }) })

    const outcome = await session.append('第一条')

    expect(outcome).toEqual({
      kind: 'saved',
      mode: 'append',
      path: 'quick-note/quick-note.md',
      sha: 's1',
      content: '第一条\n'
    })
    const [, , input] = putArgs(putFile)
    expect(input).toEqual({
      content: '第一条\n',
      message: '手机速记：quick-note/quick-note.md'
    })
    expect('sha' in input).toBe(false)
  })

  it('保留目标文件 CRLF、丢弃 BOM', async () => {
    const getFileContent = vi.fn(async () => ({ sha: 's1', content: '﻿# 箱\r\n' }))
    const putFile = vi.fn(async () => ({ sha: 's2' }))
    const { session } = makeSession({ client: fakeClient({ getFileContent, putFile }) })

    const outcome = await session.append('条目')

    expect(outcome).toMatchObject({ kind: 'saved', content: '# 箱\r\n\r\n条目\r\n' })
    expect(putArgs(putFile)[2].content).toBe('# 箱\r\n\r\n条目\r\n')
  })

  it('追加目标路径自动补 .md', async () => {
    const getFileContent = vi.fn(async () => ({ sha: 's1', content: '' }))
    const putFile = vi.fn(async () => ({ sha: 's2' }))
    const { session } = makeSession({
      client: fakeClient({ getFileContent, putFile }),
      config: { appendPath: 'inbox' }
    })

    expect(await session.append('x')).toMatchObject({ kind: 'saved', path: 'inbox.md' })
    expect(getFileContent).toHaveBeenCalledWith(repo, 'inbox.md')
  })

  it('PUT 409/422：重新 GET 再追加，最多重试 2 次', async () => {
    const getFileContent = vi
      .fn()
      .mockResolvedValueOnce({ sha: 's1', content: '一\n' })
      .mockResolvedValueOnce({ sha: 's2', content: '一\n二\n' })
      .mockResolvedValueOnce({ sha: 's3', content: '一\n二\n三\n' })
    const putFile = vi
      .fn()
      .mockRejectedValueOnce(new GithubError('GitHub 409', 409))
      .mockRejectedValueOnce(new GithubError('GitHub 422', 422))
      .mockResolvedValueOnce({ sha: 's4' })
    const { session } = makeSession({ client: fakeClient({ getFileContent, putFile }) })

    const outcome = await session.append('四')

    expect(outcome).toEqual({
      kind: 'saved',
      mode: 'append',
      path: 'quick-note/quick-note.md',
      sha: 's4',
      content: '一\n二\n三\n\n四\n'
    })
    expect(getFileContent).toHaveBeenCalledTimes(3)
    expect(putFile).toHaveBeenCalledTimes(3)
    expect(putArgs(putFile, 2)[2]).toEqual({
      content: '一\n二\n三\n\n四\n',
      sha: 's3',
      message: '手机速记追加：quick-note/quick-note.md'
    })
  })

  it('三次都冲突：返回 retry-exhausted', async () => {
    const getFileContent = vi.fn(async () => ({ sha: 's1', content: '一\n' }))
    const putFile = vi.fn(async () => {
      throw new GithubError('GitHub 409', 409)
    })
    const { session } = makeSession({ client: fakeClient({ getFileContent, putFile }) })

    expect(await session.append('二')).toEqual({ kind: 'retry-exhausted' })
    expect(getFileContent).toHaveBeenCalledTimes(3)
    expect(putFile).toHaveBeenCalledTimes(3)
  })

  it('GET 非 404 失败：直接返回失败，不 PUT', async () => {
    const getFileContent = vi.fn(async () => {
      throw new GithubError('GitHub 403：Forbidden', 403)
    })
    const putFile = vi.fn()
    const { session } = makeSession({ client: fakeClient({ getFileContent, putFile }) })

    expect(await session.append('条目')).toMatchObject({ kind: 'forbidden' })
    expect(putFile).not.toHaveBeenCalled()
  })

  it('追加后超过 1MB / 输入超过 1MB：too-large，不 PUT', async () => {
    const getFileContent = vi.fn(async () => ({
      sha: 's1',
      content: 'a'.repeat(QUICK_NOTE_MAX_BYTES)
    }))
    const putFile = vi.fn()
    const { session } = makeSession({ client: fakeClient({ getFileContent, putFile }) })

    expect(await session.append('追加')).toEqual({ kind: 'too-large' })
    expect(putFile).not.toHaveBeenCalled()

    expect(await session.append('a'.repeat(QUICK_NOTE_MAX_BYTES + 1))).toEqual({
      kind: 'too-large'
    })
    expect(getFileContent).toHaveBeenCalledTimes(1)
  })

  it('空输入、未配置/非法路径、缺目标：发请求前返回', async () => {
    const getFileContent = vi.fn()
    const client = fakeClient({ getFileContent })

    const base = makeSession({ client })
    expect(await base.session.append('  ')).toEqual({ kind: 'empty' })

    const empty = makeSession({ client, config: { appendPath: '' } })
    expect(await empty.session.append('x')).toEqual({
      kind: 'not-configured',
      destination: 'append'
    })

    const invalid = makeSession({ client, config: { appendPath: '/abs.md' } })
    expect(await invalid.session.append('x')).toMatchObject({
      kind: 'invalid-target',
      destination: 'append'
    })

    const noTarget = makeSession({ client, target: () => null })
    expect(await noTarget.session.append('x')).toEqual({
      kind: 'forbidden',
      detail: 'not-configured'
    })
    expect(getFileContent).not.toHaveBeenCalled()
  })

  it('追加超时按网络错误返回', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const getFileContent = vi.fn(() => new Promise<{ sha: string; content: string }>(() => {}))
    const { session } = makeSession({ client: fakeClient({ getFileContent }) })

    const pending = session.append('x')
    await waitForCall(getFileContent)
    await vi.advanceTimersByTimeAsync(SAVE_TIMEOUT_MS)

    expect(await pending).toEqual({ kind: 'network', detail: 'timeout' })
    expect(session.busy()).toBe(false)
  })
})
