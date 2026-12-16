import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createWriteSession } from './session'
import { DRAFT_SAVE_DELAY_MS, loadDraft, saveDraft } from './draft'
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

function makeSession() {
  const events = { saved: 0, error: 0 }
  const session = createWriteSession({
    target: () => null,
    onDraftSaved: () => {
      events.saved++
    },
    onDraftError: () => {
      events.error++
    }
  })
  return { session, events }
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
