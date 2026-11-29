import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render } from 'preact'
import { App } from './app'
import { saveSettings } from './settings/store'
import type { AppSettings } from './settings/store'
import { upsertFile } from './mirror/store'
import type { StoredFile } from './mirror/store'
import { listRecent } from './reader/reading'
import { waitFor } from './test/wait'
import { wipeDb } from './test/wipeDb'
import { button } from './test/dom'

// SW 更新管道在 App 集成测试里不关心：把 virtual:pwa-register/preact 假成空适配器。
vi.mock('virtual:pwa-register/preact', () => ({
  useRegisterSW: () => ({
    needRefresh: [false, () => {}],
    offlineReady: [false, () => {}],
    updateServiceWorker: async () => {}
  })
}))

// 29 · 反向链接（App 集成）：预置镜像 A/C 指向 B，打开 B 在正文末尾列出来源。

function file(path: string, content: string, sha = `sha-${path}`): StoredFile {
  return { path, sha, content, size: content.length, status: 'ok' }
}

function noteButton(c: HTMLElement, path: string): HTMLButtonElement | undefined {
  return [...c.querySelectorAll('button')].find((b) =>
    (b.textContent ?? '').startsWith(path)
  ) as HTMLButtonElement | undefined
}

async function openNote(c: HTMLElement, path: string): Promise<void> {
  await waitFor(() => noteButton(c, path) != null)
  noteButton(c, path)!.click()
  await waitFor(() => c.querySelector('.reader') != null)
}

function shadow(c: HTMLElement): ShadowRoot {
  const host = c.querySelector('.reader') as HTMLElement & { shadowRoot: ShadowRoot }
  return host.shadowRoot
}

function backlinkItems(c: HTMLElement): string[] {
  return [...shadow(c).querySelectorAll('.backlinks__item')].map((el) => el.textContent ?? '')
}

async function backHome(c: HTMLElement): Promise<void> {
  button(c, '‹ 返回').click()
  await waitFor(() => c.querySelector('.reader') == null)
}

/** recordOpen 在 openNote 里异步落库：轮询最近打开直到目标出现。 */
async function waitRecent(path: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if ((await listRecent()).some((r) => r.path === path)) return
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error(`最近打开未记录：${path}`)
}

describe('29 · 反向链接（App 集成）', () => {
  let c: HTMLElement

  beforeEach(async () => {
    await wipeDb()
    c = document.createElement('div')
    document.body.appendChild(c)
  })

  afterEach(() => {
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  async function configure(extra: Partial<AppSettings> = {}): Promise<void> {
    await saveSettings({
      token: '',
      owner: 'me',
      repo: 'fixtures',
      autoSync: false,
      autoDownloadAssets: false,
      ...extra
    })
    await upsertFile(file('A.md', '# A\n[第一篇](B.md)\n[第二篇](B.md#sec)\n[第一篇](B.md)'))
    await upsertFile(file('B.md', '# B\n正文'))
    await upsertFile(file('C.md', '# C\n[见 B](B.md)'))
  }

  it('打开被引用的 B → 末尾「反向链接（2）」，来源按路径排序、文本去重；点来源打开并记入最近', async () => {
    await configure()
    render(<App />, c)
    await openNote(c, 'B.md')
    await waitFor(() => shadow(c).querySelector('.backlinks') != null)

    expect(shadow(c).querySelector('.backlinks__title')?.textContent).toBe('反向链接（2）')
    expect(backlinkItems(c)).toEqual(['A.md第一篇｜第二篇', 'C.md见 B'])

    ;(shadow(c).querySelectorAll('.backlinks__item')[0] as HTMLElement).click()
    await waitFor(() => c.querySelector('.app__title--trunc')?.textContent === 'A.md')
    await waitRecent('A.md')
  })

  it('无引用笔记：不渲染区块', async () => {
    await configure()
    render(<App />, c)
    await openNote(c, 'A.md')
    await waitFor(() => shadow(c).querySelector('.md-body') != null)
    expect(shadow(c).querySelector('.backlinks')).toBeNull()
  })

  it('保存一篇笔记新增指向 B 的链接 → 回到 B，反向链接即时包含该来源', async () => {
    await configure({ token: 'ghp_test_dummy', writeBackEnabled: true })
    await upsertFile(file('A.md', '# A\n'))
    vi.stubGlobal('fetch', async () =>
      new Response(JSON.stringify({ content: { sha: 'b2' }, commit: { sha: 'c1' } }), {
        status: 200,
        statusText: 'OK'
      })
    )
    render(<App />, c)

    await openNote(c, 'A.md')
    await waitFor(() => c.querySelector('button[aria-label="编辑笔记"]') != null)
    ;(c.querySelector('button[aria-label="编辑笔记"]') as HTMLButtonElement).click()
    await waitFor(() => c.querySelector('.editor__text') != null)
    const ta = c.querySelector('.editor__text') as HTMLTextAreaElement
    ta.value = '# A\n[链 B](B.md)\n'
    ta.dispatchEvent(new Event('input', { bubbles: true }))
    await waitFor(() => !button(c, '保存').disabled)
    button(c, '保存').click()
    await waitFor(() => (c.textContent ?? '').includes('已提交'))

    // 退出编辑器 → 退出阅读器 → 首页 → 打开 B
    button(c, '‹ 返回').click()
    await waitFor(() => c.querySelector('.editor__text') == null)
    await backHome(c)
    await openNote(c, 'B.md')
    await waitFor(() => shadow(c).querySelector('.backlinks') != null)

    // B 原有 C 的引用，另有 A 刚保存的新链接
    expect(shadow(c).querySelector('.backlinks__title')?.textContent).toBe('反向链接（2）')
    expect(backlinkItems(c)).toEqual(['A.md链 B', 'C.md见 B'])
  })

  it('设置关闭 → 区块消失；重新开启 → 出现（无需重开 App）', async () => {
    await configure()
    render(<App />, c)

    await openNote(c, 'B.md')
    await waitFor(() => shadow(c).querySelector('.backlinks') != null)
    await backHome(c)

    async function toggleBacklinks(): Promise<void> {
      button(c, '设置').click()
      await waitFor(() => c.querySelector('.settings') != null)
      const label = [...c.querySelectorAll('label')].find((l) =>
        (l.textContent ?? '').includes('显示反向链接')
      )
      const box = label!.querySelector('input[type="checkbox"]') as HTMLInputElement
      await waitFor(() => !box.disabled)
      box.click()
      await new Promise((r) => setTimeout(r, 0))
      ;(c.querySelector('button[type="submit"]') as HTMLButtonElement).click()
      await waitFor(() => (c.textContent ?? '').includes('已保存'))
      button(c, '返回').click()
      await waitFor(() => c.querySelector('.settings') == null)
    }

    await toggleBacklinks() // 关
    await openNote(c, 'B.md')
    await waitFor(() => shadow(c).querySelector('.md-body') != null)
    expect(shadow(c).querySelector('.backlinks')).toBeNull()
    await backHome(c)

    await toggleBacklinks() // 开
    await openNote(c, 'B.md')
    await waitFor(() => shadow(c).querySelector('.backlinks') != null)
    expect(shadow(c).querySelector('.backlinks__title')?.textContent).toBe('反向链接（2）')
  })
})
