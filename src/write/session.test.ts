import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { GithubError } from '../github/client'
import type { GithubClient } from '../github/client'
import { getFile, upsertFile } from '../mirror/store'
import { writeTarget } from './access'
import type { WriteTarget } from './access'
import {
  SAVE_TIMEOUT_MS,
  buildCommitMessage,
  createWriteSession
} from './session'
import { DRAFT_SAVE_DELAY_MS, deleteDraft, loadDraft, saveDraft } from './draft'
import { wipeDb } from '../test/wipeDb'

// 只包一层可失败/可断言的 spy：默认仍走真实 IDB 适配器（fake-indexeddb）。
vi.mock('./draft', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./draft')>()
  return {
    ...actual,
    saveDraft: vi.fn(actual.saveDraft),
    deleteDraft: vi.fn(actual.deleteDraft)
  }
})

function makeSession(target: () => WriteTarget | null = () => null) {
  const events = { saved: 0, error: 0 }
  const session = createWriteSession({
    target,
    onDraftSaved: () => {
      events.saved++
    },
    onDraftError: () => {
      events.error++
    }
  })
  return { session, events }
}

const repo = { owner: 'me', repo: 'fixtures' }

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

async function waitForPut(putFile: ReturnType<typeof vi.fn>): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (putFile.mock.calls.length > 0) return
    await settle()
  }
  throw new Error('putFile 未被调用')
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

async function settleAll(): Promise<void> {
  for (let i = 0; i < 10; i++) await settle()
}

describe('回写会话 · 打开 / 草稿 / 关闭', () => {
  beforeEach(async () => {
    await wipeDb()
    vi.mocked(saveDraft).mockClear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('open：丢 BOM、检测 CRLF 并转成 LF；无草稿时基准为当前镜像版本', async () => {
    const { session } = makeSession()

    const outcome = await session.open({
      path: 'a.md',
      content: '﻿# 甲\r\n乙\r\n',
      sha: 's1'
    })

    expect(outcome).toEqual({ kind: 'opened' })
    expect(session.snapshot()).toEqual({
      path: 'a.md',
      content: '# 甲\n乙\n',
      baseSha: 's1',
      eol: 'crlf',
      dirty: false,
      saving: false,
      conflict: null
    })
  })

  it('open：草稿基于当前 sha 时沿用草稿正文与行尾，基准正文可确知', async () => {
    await saveDraft({
      path: 'a.md',
      content: '# 草稿\n',
      baseSha: 's1',
      eol: 'crlf',
      updatedAt: 1
    })

    const { session } = makeSession()
    await session.open({ path: 'a.md', content: '# 甲\r\n', sha: 's1' })

    expect(session.snapshot()).toMatchObject({
      content: '# 草稿\n',
      baseSha: 's1',
      eol: 'crlf',
      dirty: true
    })
  })

  it('open：草稿基于旧 sha 时基准未知（必定视为有改动）', async () => {
    await saveDraft({
      path: 'a.md',
      content: '# 甲\n',
      baseSha: 'old',
      eol: 'lf',
      updatedAt: 1
    })

    const { session } = makeSession()
    await session.open({ path: 'a.md', content: '# 甲\n', sha: 'new' })

    expect(session.snapshot()).toMatchObject({
      content: '# 甲\n',
      baseSha: 'old',
      dirty: true
    })
  })

  it('open：超过 1MB 返回 too-large 且不建立会话（size 与正文两种口径）', async () => {
    const { session } = makeSession()

    expect(
      await session.open({
        path: 'big.md',
        content: '# 小\n',
        sha: 's1',
        size: 1024 * 1024 + 1
      })
    ).toEqual({ kind: 'too-large' })
    expect(session.snapshot()).toBeNull()

    expect(
      await session.open({
        path: 'big2.md',
        content: 'x'.repeat(1024 * 1024 + 1),
        sha: 's2'
      })
    ).toEqual({ kind: 'too-large' })
    expect(session.snapshot()).toBeNull()
  })

  it('已有会话时再 open 视为编程错误', async () => {
    const { session } = makeSession()
    await session.open({ path: 'a.md', content: '# 甲\n', sha: 's1' })

    await expect(
      session.open({ path: 'b.md', content: '# 乙\n', sha: 's2' })
    ).rejects.toThrow()
    expect(session.snapshot()?.path).toBe('a.md')
  })

  it('setContent 更新正文并在 500ms 防抖后落草稿；改回原文则删除草稿', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { session, events } = makeSession()
    await session.open({ path: 'a.md', content: '# 甲\n', sha: 's1' })

    session.setContent('# 改了\n')
    expect(session.snapshot()).toMatchObject({ content: '# 改了\n', dirty: true })
    expect(await loadDraft('a.md')).toBeUndefined()

    await vi.advanceTimersByTimeAsync(DRAFT_SAVE_DELAY_MS)
    await settleAll()

    expect((await loadDraft('a.md'))?.content).toBe('# 改了\n')
    expect(events.saved).toBe(1)

    session.setContent('# 甲\n')
    await vi.advanceTimersByTimeAsync(DRAFT_SAVE_DELAY_MS)
    await settleAll()

    expect(await loadDraft('a.md')).toBeUndefined()
  })

  it('flush 立即落草稿并取消防抖；落库失败返回 draft-failed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { session, events } = makeSession()
    await session.open({ path: 'a.md', content: '# 甲\n', sha: 's1' })
    session.setContent('# 立即\n')

    expect(await session.flush()).toEqual({ kind: 'flushed' })
    expect((await loadDraft('a.md'))?.content).toBe('# 立即\n')

    // 防抖已被取消：再等一个周期不会重复触发回调
    await vi.advanceTimersByTimeAsync(DRAFT_SAVE_DELAY_MS)
    await settleAll()
    expect(events.saved).toBe(0)

    vi.mocked(saveDraft).mockRejectedValueOnce(new Error('disk full'))
    session.setContent('# 失败\n')
    expect(await session.flush()).toEqual({ kind: 'draft-failed' })
  })

  it('close 落草稿并结束会话；草稿写失败返回 draft-failed 且保持会话打开', async () => {
    const { session } = makeSession()
    await session.open({ path: 'a.md', content: '# 甲\n', sha: 's1' })
    session.setContent('# 草稿\n')

    vi.mocked(saveDraft).mockRejectedValueOnce(new Error('disk full'))
    expect(await session.close()).toEqual({ kind: 'draft-failed' })
    expect(session.snapshot()).not.toBeNull()

    expect(await session.close()).toEqual({ kind: 'closed' })
    expect(session.snapshot()).toBeNull()
    expect((await loadDraft('a.md'))?.content).toBe('# 草稿\n')
  })

  it('防抖草稿写失败通知 onDraftError，不抛异常', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { session, events } = makeSession()
    await session.open({ path: 'a.md', content: '# 甲\n', sha: 's1' })
    vi.mocked(saveDraft).mockRejectedValueOnce(new Error('disk full'))

    session.setContent('# 失败\n')
    await vi.advanceTimersByTimeAsync(DRAFT_SAVE_DELAY_MS)
    await settleAll()

    expect(events.error).toBe(1)
    expect(events.saved).toBe(0)
  })
})

describe('回写会话 · 保存', () => {
  beforeEach(async () => {
    await wipeDb()
    vi.mocked(saveDraft).mockClear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  async function opened(
    client: GithubClient,
    opts: { content?: string; sha?: string } = {}
  ) {
    const { session } = makeSession(() => targetOf(client))
    await session.open({
      path: 'a.md',
      content: opts.content ?? '# 甲\n',
      sha: opts.sha ?? 'sha-a.md'
    })
    return session
  }

  it('提交说明固定为「手机编辑：<path>」', () => {
    expect(buildCommitMessage('docs/a.md')).toBe('手机编辑：docs/a.md')
  })

  it('保存成功：PUT 带 sha/正文/提交说明，回填镜像、删草稿、更新基准', async () => {
    const putFile = vi.fn(async () => ({ sha: 'b2' }))
    const session = await opened(fakeClient({ putFile }), {
      content: '# 甲\r\n',
      sha: 'sha-a.md'
    })
    session.setContent('# 乙\n')

    const outcome = await session.save()

    expect(outcome).toEqual({
      kind: 'saved',
      path: 'a.md',
      sha: 'b2',
      content: '# 乙\r\n'
    })
    expect(putFile).toHaveBeenCalledWith(repo, 'a.md', {
      content: '# 乙\r\n',
      sha: 'sha-a.md',
      message: '手机编辑：a.md'
    })
    expect(session.snapshot()).toMatchObject({
      content: '# 乙\n',
      baseSha: 'b2',
      dirty: false,
      saving: false,
      conflict: null
    })
    expect(await getFile('a.md')).toEqual({
      path: 'a.md',
      sha: 'b2',
      content: '# 乙\r\n',
      size: new TextEncoder().encode('# 乙\r\n').byteLength,
      status: 'ok'
    })
    expect(await loadDraft('a.md')).toBeUndefined()
  })

  it('未改动：返回 unchanged，不发请求', async () => {
    const putFile = vi.fn()
    const session = await opened(fakeClient({ putFile }))

    expect(await session.save()).toEqual({ kind: 'unchanged' })
    expect(putFile).not.toHaveBeenCalled()
  })

  it('保存进行中再次 save 返回 busy，不重复发请求', async () => {
    let release!: (v: { sha: string }) => void
    const gate = new Promise<{ sha: string }>((r) => {
      release = r
    })
    const putFile = vi.fn(() => gate)
    const session = await opened(fakeClient({ putFile }))
    session.setContent('# 改\n')

    const first = session.save()
    await waitForPut(putFile)
    expect(session.snapshot()?.saving).toBe(true)
    expect(await session.save()).toEqual({ kind: 'busy' })
    expect(putFile).toHaveBeenCalledTimes(1)

    release({ sha: 'b2' })
    expect(await first).toMatchObject({ kind: 'saved', sha: 'b2' })
  })

  it('网络失败：返回 network，草稿保留、saving 复位', async () => {
    const putFile = vi.fn(async () => {
      throw new GithubError('网络错误：Failed to fetch', 'network')
    })
    const session = await opened(fakeClient({ putFile }))
    session.setContent('# 改\n')

    expect(await session.save()).toEqual({
      kind: 'network',
      detail: '网络错误：Failed to fetch'
    })
    expect(await loadDraft('a.md')).toMatchObject({ content: '# 改\n' })
    expect(session.snapshot()).toMatchObject({ saving: false, dirty: true })
  })

  it('保存超时按网络错误返回，草稿保留', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const putFile = vi.fn(() => new Promise<never>(() => {}))
    const session = await opened(fakeClient({ putFile }))
    session.setContent('# 改\n')

    const pending = session.save()
    await waitForPut(putFile)
    await vi.advanceTimersByTimeAsync(SAVE_TIMEOUT_MS)

    expect(await pending).toEqual({ kind: 'network', detail: 'timeout' })
    expect(await loadDraft('a.md')).toMatchObject({ content: '# 改\n' })
    expect(session.snapshot()?.saving).toBe(false)
  })

  it.each([
    ['auth', new GithubError('GitHub 401：Bad credentials', 401, 'Bad credentials'), 'Bad credentials'],
    ['forbidden', new GithubError('GitHub 403：Forbidden', 403, 'Forbidden'), 'GitHub 403：Forbidden'],
    ['too-large', new GithubError('GitHub 413：payload too large', 413, 'payload too large'), 'GitHub 413：payload too large'],
    ['api', new GithubError('server', 500), 'server']
  ] as const)('%s：返回对应失败 kind 与 detail，草稿保留', async (kind, err, detail) => {
    const putFile = vi.fn(async () => {
      throw err
    })
    const session = await opened(fakeClient({ putFile }))
    session.setContent('# 改\n')

    expect(await session.save()).toEqual({ kind, detail })
    expect(await loadDraft('a.md')).toMatchObject({ content: '# 改\n' })
    expect(session.snapshot()?.saving).toBe(false)
  })

  it('409 且远端已变：conflict(changed) 快照（含 remoteSha / remoteContent），草稿保留', async () => {
    const putFile = vi.fn(async () => {
      throw new GithubError('GitHub 409：sha does not match', 409, 'sha does not match')
    })
    const getFileContent = vi.fn(async () => ({ sha: 'b9', content: '# 远端\n' }))
    const session = await opened(fakeClient({ putFile, getFileContent }))
    session.setContent('# 我的\n')

    const outcome = await session.save()

    expect(outcome).toEqual({
      kind: 'conflict',
      conflict: {
        kind: 'changed',
        remoteSha: 'b9',
        remoteContent: '# 远端\n',
        busy: false,
        error: null
      }
    })
    expect(getFileContent).toHaveBeenCalledWith(repo, 'a.md')
    expect(session.snapshot()).toMatchObject({
      saving: false,
      conflict: {
        kind: 'changed',
        remoteSha: 'b9',
        remoteContent: '# 远端\n',
        busy: false,
        error: null
      }
    })
    expect(await loadDraft('a.md')).toMatchObject({ content: '# 我的\n' })
  })

  it('422 且远端已删除：conflict(deleted)', async () => {
    const putFile = vi.fn(async () => {
      throw new GithubError('GitHub 422：validation', 422)
    })
    const getFileContent = vi.fn(async () => {
      throw new GithubError('GitHub 404：Not Found', 404)
    })
    const session = await opened(fakeClient({ putFile, getFileContent }))
    session.setContent('# 我的\n')

    expect(await session.save()).toEqual({
      kind: 'conflict',
      conflict: { kind: 'deleted', busy: false, error: null }
    })
    expect(session.snapshot()?.conflict).toEqual({
      kind: 'deleted',
      busy: false,
      error: null
    })
  })

  it('409/422 后 GET 远端 sha 未变：按校验错误返回 api + detail，不打开冲突面板', async () => {
    const putFile = vi.fn(async () => {
      throw new GithubError('GitHub 409：sha does not match', 409, 'sha does not match')
    })
    const getFileContent = vi.fn(async () => ({ sha: 'sha-a.md', content: '# 甲\n' }))
    const session = await opened(fakeClient({ putFile, getFileContent }))
    session.setContent('# 我的\n')

    expect(await session.save()).toEqual({
      kind: 'api',
      detail: 'GitHub 409：sha does not match'
    })
    expect(session.snapshot()?.conflict).toBeNull()
    expect(session.snapshot()?.saving).toBe(false)
  })

  it('冲突复核读取远端失败：返回失败 outcome（stage remote-read）、草稿保留', async () => {
    const putFile = vi.fn(async () => {
      throw new GithubError('GitHub 409：sha does not match', 409, 'sha does not match')
    })
    const getFileContent = vi.fn(async () => {
      throw new GithubError('offline', 'network')
    })
    const session = await opened(fakeClient({ putFile, getFileContent }))
    session.setContent('# 我的\n')

    expect(await session.save()).toEqual({
      kind: 'network',
      detail: 'offline',
      stage: 'remote-read'
    })
    expect(session.snapshot()?.conflict).toBeNull()
    expect(await loadDraft('a.md')).toMatchObject({ content: '# 我的\n' })
  })

  it('writeBackEnabled 关闭（writeTarget 为 null）：save 被拒且不发请求、不落草稿', async () => {
    const putFile = vi.fn()
    const settings = {
      token: 'ghp_test_dummy',
      owner: 'me',
      repo: 'fixtures',
      writeBackEnabled: false
    }
    const { session } = makeSession(() => writeTarget(settings))
    await session.open({ path: 'a.md', content: '# 甲\n', sha: 'sha-a.md' })
    session.setContent('# 改\n')

    expect(await session.save()).toEqual({ kind: 'forbidden', detail: 'not-configured' })
    expect(putFile).not.toHaveBeenCalled()
    expect(await loadDraft('a.md')).toBeUndefined()
    expect(session.snapshot()).toMatchObject({ saving: false, dirty: true })
  })
})

describe('回写会话 · 冲突命令', () => {
  beforeEach(async () => {
    await wipeDb()
    vi.mocked(saveDraft).mockClear()
    vi.mocked(deleteDraft).mockClear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  async function openDirty(client: GithubClient) {
    const { session } = makeSession(() => targetOf(client))
    await session.open({ path: 'a.md', content: '# 甲\n', sha: 'sha-a.md' })
    session.setContent('# 我的\n')
    return session
  }

  async function toChangedConflict(client: GithubClient) {
    const session = await openDirty(client)
    const outcome = await session.save()
    expect(outcome.kind).toBe('conflict')
    return session
  }

  function changedClient(putFile: GithubClient['putFile'], remoteSha = 'b9') {
    const getFileContent = vi.fn(async () => ({ sha: remoteSha, content: '# 远端\n' }))
    return fakeClient({ putFile, getFileContent })
  }

  it('overwrite（changed）：第二次 PUT 用远端 sha，成功后回填镜像并清冲突', async () => {
    let puts = 0
    const putFile = vi.fn(async () => {
      puts++
      if (puts === 1) throw new GithubError('GitHub 409：sha does not match', 409)
      return { sha: 'b2' }
    })
    const session = await toChangedConflict(changedClient(putFile))

    const outcome = await session.overwrite()

    expect(outcome).toEqual({
      kind: 'saved',
      path: 'a.md',
      sha: 'b2',
      content: '# 我的\n'
    })
    expect(putFile).toHaveBeenNthCalledWith(2, repo, 'a.md', {
      content: '# 我的\n',
      sha: 'b9',
      message: '手机编辑：a.md'
    })
    expect(await getFile('a.md')).toMatchObject({ sha: 'b2', content: '# 我的\n' })
    expect(await loadDraft('a.md')).toBeUndefined()
    expect(session.snapshot()).toMatchObject({
      baseSha: 'b2',
      dirty: false,
      saving: false,
      conflict: null
    })
  })

  it('overwrite（deleted）：不带 sha 重建远端文件', async () => {
    let puts = 0
    const putFile = vi.fn(async () => {
      puts++
      if (puts === 1) throw new GithubError('GitHub 422：validation', 422)
      return { sha: 'c2' }
    })
    const getFileContent = vi.fn(async () => {
      throw new GithubError('GitHub 404：Not Found', 404)
    })
    const session = await openDirty(fakeClient({ putFile, getFileContent }))
    expect(await session.save()).toMatchObject({
      kind: 'conflict',
      conflict: { kind: 'deleted' }
    })

    const outcome = await session.overwrite()

    expect(outcome).toEqual({
      kind: 'saved',
      path: 'a.md',
      sha: 'c2',
      content: '# 我的\n'
    })
    expect(putFile).toHaveBeenNthCalledWith(2, repo, 'a.md', {
      content: '# 我的\n',
      message: '手机编辑：a.md'
    })
    expect(await getFile('a.md')).toMatchObject({ sha: 'c2', content: '# 我的\n' })
  })

  it('overwrite 进行中重入返回 busy', async () => {
    let puts = 0
    let release!: (v: { sha: string }) => void
    const gate = new Promise<{ sha: string }>((r) => {
      release = r
    })
    const putFile = vi.fn(async () => {
      puts++
      if (puts === 1) throw new GithubError('GitHub 409：sha does not match', 409)
      return gate
    })
    const session = await toChangedConflict(changedClient(putFile))

    const first = session.overwrite()
    expect(session.snapshot()?.conflict?.busy).toBe(true)
    expect(await session.overwrite()).toEqual({ kind: 'busy' })
    expect(puts).toBe(2)

    release({ sha: 'b2' })
    expect(await first).toMatchObject({ kind: 'saved', sha: 'b2' })
  })

  it('overwrite 非冲突失败：冲突面板保留并写入错误，不关闭会话', async () => {
    let puts = 0
    const putFile = vi.fn(async () => {
      puts++
      if (puts === 1) throw new GithubError('GitHub 409：sha does not match', 409)
      throw new GithubError('GitHub 403：Forbidden', 403, 'Forbidden')
    })
    const session = await toChangedConflict(changedClient(putFile))

    const outcome = await session.overwrite()

    expect(outcome).toEqual({
      kind: 'conflict',
      conflict: {
        kind: 'changed',
        remoteSha: 'b9',
        remoteContent: '# 远端\n',
        busy: false,
        error: { kind: 'forbidden', detail: 'GitHub 403：Forbidden' }
      }
    })
    expect(session.snapshot()?.conflict).toMatchObject({
      busy: false,
      error: { kind: 'forbidden' }
    })
  })

  it('overwrite 再次 409：以新的远端版本刷新冲突快照', async () => {
    const getFileContent = vi
      .fn()
      .mockResolvedValueOnce({ sha: 'b9', content: '# 远端\n' })
      .mockResolvedValueOnce({ sha: 'b10', content: '# 远端 2\n' })
    const putFile = vi.fn(async () => {
      throw new GithubError('GitHub 409：sha does not match', 409)
    })
    const session = await toChangedConflict(fakeClient({ putFile, getFileContent }))

    const outcome = await session.overwrite()

    expect(outcome).toMatchObject({
      kind: 'conflict',
      conflict: {
        kind: 'changed',
        remoteSha: 'b10',
        remoteContent: '# 远端 2\n',
        busy: false,
        error: null
      }
    })
  })

  it('overwrite 409 但远端 sha 未变：关闭面板并按 api 返回详情（不卡 busy）', async () => {
    const getFileContent = vi
      .fn()
      .mockResolvedValueOnce({ sha: 'b9', content: '# 远端\n' })
      .mockResolvedValueOnce({ sha: 'sha-a.md', content: '# 甲\n' })
    const putFile = vi.fn(async () => {
      throw new GithubError('GitHub 409：sha does not match', 409)
    })
    const session = await toChangedConflict(fakeClient({ putFile, getFileContent }))

    const outcome = await session.overwrite()

    expect(outcome).toEqual({ kind: 'api', detail: 'GitHub 409：sha does not match' })
    expect(session.snapshot()?.conflict).toBeNull()
  })

  it('overwrite 409 后复核读取远端失败：关闭面板并返回 remote-read 失败', async () => {
    const getFileContent = vi
      .fn()
      .mockResolvedValueOnce({ sha: 'b9', content: '# 远端\n' })
      .mockRejectedValueOnce(new GithubError('offline', 'network'))
    const putFile = vi.fn(async () => {
      throw new GithubError('GitHub 409：sha does not match', 409)
    })
    const session = await toChangedConflict(fakeClient({ putFile, getFileContent }))

    expect(await session.overwrite()).toEqual({
      kind: 'network',
      detail: 'offline',
      stage: 'remote-read'
    })
    expect(session.snapshot()?.conflict).toBeNull()
  })

  it('冲突期间写权限被关闭：overwrite 被拒并在面板内显示失败', async () => {
    let enabled = true
    let puts = 0
    const putFile = vi.fn(async () => {
      puts++
      throw new GithubError('GitHub 409：sha does not match', 409)
    })
    const client = changedClient(putFile)
    const { session } = makeSession(() => (enabled ? targetOf(client) : null))
    await session.open({ path: 'a.md', content: '# 甲\n', sha: 'sha-a.md' })
    session.setContent('# 我的\n')
    expect((await session.save()).kind).toBe('conflict')

    enabled = false
    const outcome = await session.overwrite()

    expect(outcome).toMatchObject({
      kind: 'conflict',
      conflict: { busy: false, error: { kind: 'forbidden', detail: 'not-configured' } }
    })
    expect(puts).toBe(1)
  })

  it('acceptRemote：写回远端版本到镜像、删草稿并结束会话', async () => {
    const putFile = vi.fn(async () => {
      throw new GithubError('GitHub 409：sha does not match', 409)
    })
    const session = await toChangedConflict(changedClient(putFile))

    const outcome = await session.acceptRemote()

    expect(outcome).toEqual({
      kind: 'accepted',
      path: 'a.md',
      sha: 'b9',
      content: '# 远端\n'
    })
    expect(session.snapshot()).toBeNull()
    expect(await getFile('a.md')).toEqual({
      path: 'a.md',
      sha: 'b9',
      content: '# 远端\n',
      size: new TextEncoder().encode('# 远端\n').byteLength,
      status: 'ok'
    })
    expect(await loadDraft('a.md')).toBeUndefined()
  })

  it('acceptRemote 删除草稿失败：返回 draft-failed，冲突面板保留并可重试', async () => {
    const putFile = vi.fn(async () => {
      throw new GithubError('GitHub 409：sha does not match', 409)
    })
    const session = await toChangedConflict(changedClient(putFile))
    vi.mocked(deleteDraft).mockRejectedValueOnce(new Error('idb'))

    expect(await session.acceptRemote()).toEqual({ kind: 'draft-failed' })
    expect(session.snapshot()?.conflict).toEqual({
      kind: 'changed',
      remoteSha: 'b9',
      remoteContent: '# 远端\n',
      busy: false,
      error: { kind: 'draft-failed' }
    })
  })

  it('discard（编辑器丢弃）：删除草稿并结束会话', async () => {
    const session = await openDirty(fakeClient())
    await session.flush()
    expect(await loadDraft('a.md')).toBeDefined()

    expect(await session.discard()).toEqual({ kind: 'discarded' })
    expect(session.snapshot()).toBeNull()
    expect(await loadDraft('a.md')).toBeUndefined()
  })

  it('discard 删除草稿失败：返回 draft-failed，会话保持打开', async () => {
    const session = await openDirty(fakeClient())
    await session.flush()
    vi.mocked(deleteDraft).mockRejectedValueOnce(new Error('idb'))

    expect(await session.discard()).toEqual({ kind: 'draft-failed' })
    expect(session.snapshot()).not.toBeNull()
    expect(await loadDraft('a.md')).toBeDefined()
  })

  it('discard（冲突 deleted）：删除草稿并结束会话', async () => {
    const putFile = vi.fn(async () => {
      throw new GithubError('GitHub 422：validation', 422)
    })
    const getFileContent = vi.fn(async () => {
      throw new GithubError('GitHub 404：Not Found', 404)
    })
    const session = await openDirty(fakeClient({ putFile, getFileContent }))
    expect((await session.save()).kind).toBe('conflict')

    expect(await session.discard()).toEqual({ kind: 'discarded' })
    expect(session.snapshot()).toBeNull()
    expect(await loadDraft('a.md')).toBeUndefined()
  })

  it('discard（冲突 deleted）删除草稿失败：panel 写入 draft-failed 错误', async () => {
    const putFile = vi.fn(async () => {
      throw new GithubError('GitHub 422：validation', 422)
    })
    const getFileContent = vi.fn(async () => {
      throw new GithubError('GitHub 404：Not Found', 404)
    })
    const session = await openDirty(fakeClient({ putFile, getFileContent }))
    expect((await session.save()).kind).toBe('conflict')
    vi.mocked(deleteDraft).mockRejectedValueOnce(new Error('idb'))

    expect(await session.discard()).toEqual({ kind: 'draft-failed' })
    expect(session.snapshot()?.conflict).toEqual({
      kind: 'deleted',
      busy: false,
      error: { kind: 'draft-failed' }
    })
  })

  it('cancelConflict：只关闭冲突面板，编辑内容与会话保留', async () => {
    const putFile = vi.fn(async () => {
      throw new GithubError('GitHub 409：sha does not match', 409)
    })
    const session = await toChangedConflict(changedClient(putFile))

    session.cancelConflict()

    expect(session.snapshot()).toMatchObject({
      content: '# 我的\n',
      dirty: true,
      conflict: null
    })
  })

  it('冲突面板打开时 save 返回 busy，不发新请求（冲突重入守卫归核心）', async () => {
    const putFile = vi.fn(async () => {
      throw new GithubError('GitHub 409：sha does not match', 409)
    })
    const session = await toChangedConflict(changedClient(putFile))

    expect(await session.save()).toEqual({ kind: 'busy' })
    expect(putFile).toHaveBeenCalledTimes(1)
    expect(session.snapshot()?.conflict).toMatchObject({ kind: 'changed' })
  })
})

describe('回写会话 · 新建笔记', () => {
  beforeEach(async () => {
    await wipeDb()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('createNote 成功：空正文、不带 sha、提交说明为「手机新建：<path>」，回填镜像但不自动开会话', async () => {
    const putFile = vi.fn(async () => ({ sha: 'newsha' }))
    const { session } = makeSession(() => targetOf(fakeClient({ putFile })))

    const outcome = await session.createNote('notes/哑值.md')

    expect(outcome).toEqual({ kind: 'created', sha: 'newsha' })
    expect(putFile).toHaveBeenCalledWith(repo, 'notes/哑值.md', {
      content: '',
      message: '手机新建：notes/哑值.md'
    })
    expect(await getFile('notes/哑值.md')).toEqual({
      path: 'notes/哑值.md',
      sha: 'newsha',
      content: '',
      size: 0,
      status: 'ok'
    })
    expect(session.snapshot()).toBeNull()
    expect(session.creating()).toBe(false)
  })

  it('本地镜像已有同 path：返回 exists，不发请求', async () => {
    await upsertFile({
      path: 'notes/同名.md',
      sha: 'local',
      content: '# 已存在\n',
      size: 12,
      status: 'ok'
    })
    const putFile = vi.fn()
    const { session } = makeSession(() => targetOf(fakeClient({ putFile })))

    expect(await session.createNote('notes/同名.md')).toEqual({ kind: 'exists' })
    expect(putFile).not.toHaveBeenCalled()
    expect(await getFile('notes/同名.md')).toMatchObject({ sha: 'local' })
  })

  it('409/422 后 GET 确认远端存在：返回 exists，不覆盖', async () => {
    const putFile = vi.fn(async () => {
      throw new GithubError("GitHub 422：sha wasn't supplied", 422, "sha wasn't supplied")
    })
    const getFileContent = vi.fn(async () => ({ sha: 'remote', content: '' }))
    const { session } = makeSession(() =>
      targetOf(fakeClient({ putFile, getFileContent }))
    )

    expect(await session.createNote('远端已有.md')).toEqual({ kind: 'exists' })
    expect(putFile).toHaveBeenCalledTimes(1)
    expect(getFileContent).toHaveBeenCalledWith(repo, '远端已有.md')
    expect(await getFile('远端已有.md')).toBeUndefined()
  })

  it('409/422 后 GET 失败：返回 api 失败并带原 PUT 错误详情', async () => {
    const putFile = vi.fn(async () => {
      throw new GithubError("GitHub 422：sha wasn't supplied", 422, "sha wasn't supplied")
    })
    const getFileContent = vi.fn(async () => {
      throw new GithubError('GitHub 404：Not Found', 404)
    })
    const { session } = makeSession(() =>
      targetOf(fakeClient({ putFile, getFileContent }))
    )

    expect(await session.createNote('远端未知.md')).toEqual({
      kind: 'api',
      detail: "GitHub 422：sha wasn't supplied"
    })
  })

  it('writeBackEnabled 关闭：createNote 被拒且不发请求', async () => {
    const putFile = vi.fn()
    const { session } = makeSession(() =>
      writeTarget({
        token: 'ghp_test_dummy',
        owner: 'me',
        repo: 'fixtures',
        writeBackEnabled: false
      })
    )

    expect(await session.createNote('新篇.md')).toEqual({
      kind: 'forbidden',
      detail: 'not-configured'
    })
    expect(putFile).not.toHaveBeenCalled()
    expect(await getFile('新篇.md')).toBeUndefined()
  })

  it('新建进行中重入返回 busy；超时按网络错误返回并复位 creating', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const putFile = vi.fn(() => new Promise<never>(() => {}))
    const { session } = makeSession(() => targetOf(fakeClient({ putFile })))

    const pending = session.createNote('a.md')
    await waitForPut(putFile)
    expect(session.creating()).toBe(true)
    expect(await session.createNote('b.md')).toEqual({ kind: 'busy' })

    await vi.advanceTimersByTimeAsync(SAVE_TIMEOUT_MS)
    expect(await pending).toEqual({ kind: 'network', detail: 'timeout' })
    expect(session.creating()).toBe(false)
    expect(putFile).toHaveBeenCalledTimes(1)
  })
})
