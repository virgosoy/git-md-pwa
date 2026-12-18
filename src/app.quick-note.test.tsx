import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render } from 'preact'
import { App } from './app'
import { saveSettings } from './settings/store'
import type { AppSettings } from './settings/store'
import { getFile, upsertFile } from './mirror/store'
import type { StoredFile } from './mirror/store'
import { encodeUtf8Base64 } from './lib/base64'
import { waitFor } from './test/wait'
import { wipeDb } from './test/wipeDb'
import { button } from './test/dom'

vi.mock('virtual:pwa-register/preact', () => ({
  useRegisterSW: () => ({
    needRefresh: [false, () => {}],
    offlineReady: [false, () => {}],
    updateServiceWorker: async () => {}
  })
}))

function file(path: string, content: string, sha = `sha-${path}`): StoredFile {
  return {
    path,
    sha,
    content,
    size: new TextEncoder().encode(content).byteLength,
    status: 'ok'
  }
}

function noteButton(c: HTMLElement, path: string): HTMLButtonElement | undefined {
  return [...c.querySelectorAll('button')].find((b) =>
    (b.textContent ?? '').startsWith(path)
  ) as HTMLButtonElement | undefined
}

interface Logged {
  url: string
  init: RequestInit
}

function record(log: Logged[], input: RequestInfo | URL, init?: RequestInit): void {
  log.push({ url: String(input), init: init ?? {} })
}

function putBody(entry: Logged): Record<string, string> {
  return JSON.parse(String(entry.init.body)) as Record<string, string>
}

const PUT_OK = JSON.stringify({ content: { sha: 'newsha' }, commit: { sha: 'c1' } })

async function openQuickPanel(c: HTMLElement): Promise<void> {
  await waitFor(() => c.querySelector('button[aria-label="速记"]') != null)
  ;(c.querySelector('button[aria-label="速记"]') as HTMLButtonElement).click()
  await waitFor(() => c.querySelector('.quick-note') != null)
}

async function fillQuickText(c: HTMLElement, value: string): Promise<void> {
  const ta = c.querySelector('.quick-note__input') as HTMLTextAreaElement
  ta.value = value
  ta.dispatchEvent(new Event('input', { bubbles: true }))
  await waitFor(() => ta.value === value)
}

function hasButton(c: HTMLElement, text: string): boolean {
  return [...c.querySelectorAll('button')].some((b) => b.textContent === text)
}

describe('31 · 速记（App 集成）', () => {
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

  async function configure(
    files: StoredFile[] = [file('a.md', '# 甲\n')],
    opts: Partial<AppSettings> = {}
  ): Promise<void> {
    await saveSettings({
      token: 'ghp_test_dummy',
      owner: 'me',
      repo: 'fixtures',
      autoSync: false,
      autoDownloadAssets: false,
      quickNoteEnabled: true,
      ...opts
    })
    for (const f of files) await upsertFile(f)
  }

  it('开关关闭：首页没有 📝（即使回写开启）', async () => {
    await configure(undefined, { quickNoteEnabled: false, writeBackEnabled: true })
    render(<App />, c)

    await waitFor(() => noteButton(c, 'a.md') != null)
    expect(c.querySelector('button[aria-label="新建笔记"]')).not.toBeNull()
    expect(c.querySelector('button[aria-label="速记"]')).toBeNull()
  })

  it('缺令牌：入口露出，弹层提示并禁用保存', async () => {
    await configure(undefined, { token: '' })
    render(<App />, c)
    await openQuickPanel(c)

    expect(c.textContent).toContain('请先在设置里填写读写令牌与仓库')
    await fillQuickText(c, '想法')
    expect(button(c, '存为新笔记').disabled).toBe(true)
    expect(button(c, '追加到 quick-note/quick-note.md').disabled).toBe(true)
  })

  it('存为新笔记成功：PUT 路径/正文/提交说明，关弹层提示并刷新列表', async () => {
    await configure()
    const log: Logged[] = []
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      record(log, input, init)
      return new Response(PUT_OK, { status: 201, statusText: 'Created' })
    })
    render(<App />, c)
    await waitFor(() => noteButton(c, 'a.md') != null)
    await openQuickPanel(c)
    await fillQuickText(c, '# 想法\n正文')
    await waitFor(() => !button(c, '存为新笔记').disabled)

    button(c, '存为新笔记').click()

    await waitFor(() => c.querySelector('.quick-note') == null)
    await waitFor(() => (c.querySelector('.notice')?.textContent ?? '').includes('已存为新笔记'))
    expect(c.querySelector('.notice')?.textContent).toBe('已存为新笔记：quick-note/想法.md')

    expect(log).toHaveLength(1)
    expect(log[0].url).toBe(
      'https://api.github.com/repos/me/fixtures/contents/quick-note/%E6%83%B3%E6%B3%95.md'
    )
    expect(log[0].init.method).toBe('PUT')
    const headers = log[0].init.headers as Record<string, string>
    expect(headers.Authorization).toBe('Bearer ghp_test_dummy')
    expect(headers['X-GitHub-Api-Version']).toBeUndefined()
    expect(putBody(log[0])).toEqual({
      message: '手机速记：quick-note/想法.md',
      content: encodeUtf8Base64('# 想法\n正文')
    })
    expect('sha' in putBody(log[0])).toBe(false)

    expect(await getFile('quick-note/想法.md')).toMatchObject({
      sha: 'newsha',
      content: '# 想法\n正文'
    })
    await waitFor(() => noteButton(c, 'quick-note/想法.md') != null)
  })

  it('追加成功：先 GET 远端，再 PUT 带 sha 与空行分隔的正文', async () => {
    await configure()
    const log: Logged[] = []
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      record(log, input, init)
      if ((init?.method ?? 'GET') === 'PUT') {
        return new Response(JSON.stringify({ content: { sha: 's2' } }), {
          status: 200,
          statusText: 'OK'
        })
      }
      return new Response(
        JSON.stringify({
          sha: 's1',
          encoding: 'base64',
          content: encodeUtf8Base64('# 收集箱\n')
        }),
        { status: 200, statusText: 'OK' }
      )
    })
    render(<App />, c)
    await waitFor(() => noteButton(c, 'a.md') != null)
    await openQuickPanel(c)
    await fillQuickText(c, '新条目')
    await waitFor(() => !button(c, '追加到 quick-note/quick-note.md').disabled)

    button(c, '追加到 quick-note/quick-note.md').click()

    await waitFor(() => c.querySelector('.quick-note') == null)
    await waitFor(() => (c.querySelector('.notice')?.textContent ?? '').includes('已追加到'))
    expect(c.querySelector('.notice')?.textContent).toBe('已追加到：quick-note/quick-note.md')

    expect(log).toHaveLength(2)
    expect(log[0].url).toBe(
      'https://api.github.com/repos/me/fixtures/contents/quick-note/quick-note.md?ref=HEAD'
    )
    expect(log[0].init.method).toBeUndefined()
    expect(log[1].url).toBe(
      'https://api.github.com/repos/me/fixtures/contents/quick-note/quick-note.md'
    )
    expect(log[1].init.method).toBe('PUT')
    expect(putBody(log[1])).toEqual({
      message: '手机速记追加：quick-note/quick-note.md',
      content: encodeUtf8Base64('# 收集箱\n\n新条目\n'),
      sha: 's1'
    })
    expect(await getFile('quick-note/quick-note.md')).toMatchObject({
      sha: 's2',
      content: '# 收集箱\n\n新条目\n'
    })
  })

  it('失败保留输入与面板，并提示错误；编辑输入后清除错误', async () => {
    await configure()
    vi.stubGlobal('fetch', async () => {
      throw new Error('offline')
    })
    render(<App />, c)
    await waitFor(() => noteButton(c, 'a.md') != null)
    await openQuickPanel(c)
    await fillQuickText(c, '# 想法')
    await waitFor(() => !button(c, '存为新笔记').disabled)

    button(c, '存为新笔记').click()

    await waitFor(() => (c.querySelector('.quick-note .conflict__error')?.textContent ?? '') !== '')
    expect(c.querySelector('.quick-note')).not.toBeNull()
    expect((c.querySelector('.quick-note__input') as HTMLTextAreaElement).value).toBe('# 想法')
    expect(c.querySelector('.quick-note .conflict__error')?.textContent).toBe(
      '网络错误或请求超时'
    )

    await fillQuickText(c, '# 想法2')
    await waitFor(() => c.querySelector('.quick-note .conflict__error') == null)
  })

  it('本地镜像已有同名：存为新笔记自动加时间戳后缀，不覆盖旧文件', async () => {
    await configure([
      file('a.md', '# 甲\n'),
      file('quick-note/想法.md', '旧的')
    ])
    const log: Logged[] = []
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      record(log, input, init)
      return new Response(PUT_OK, { status: 201, statusText: 'Created' })
    })
    render(<App />, c)
    await waitFor(() => noteButton(c, 'a.md') != null)
    await openQuickPanel(c)
    await fillQuickText(c, '# 想法')
    await waitFor(() => !button(c, '存为新笔记').disabled)

    button(c, '存为新笔记').click()

    await waitFor(() => c.querySelector('.quick-note') == null)
    expect(log).toHaveLength(1)
    const path = decodeURIComponent(log[0].url.split('/contents/')[1])
    expect(path).toMatch(/^quick-note\/想法-\d{8}-\d{6}\.md$/)
    expect(await getFile('quick-note/想法.md')).toMatchObject({ content: '旧的' })
  })

  it('只配置一个目的地：只显示对应按钮', async () => {
    await configure(undefined, { quickNoteNewDir: '' })
    vi.stubGlobal('fetch', async () => {
      throw new Error('unexpected network')
    })
    render(<App />, c)
    await waitFor(() => noteButton(c, 'a.md') != null)
    await openQuickPanel(c)

    expect(hasButton(c, '存为新笔记')).toBe(false)
    expect(hasButton(c, '追加到 quick-note/quick-note.md')).toBe(true)
  })

  it('两个目的地都为空或非法：提示去设置，不显示保存按钮', async () => {
    await configure(undefined, { quickNoteNewDir: '', quickNoteAppendPath: 'a//b.md' })
    vi.stubGlobal('fetch', async () => {
      throw new Error('unexpected network')
    })
    render(<App />, c)
    await waitFor(() => noteButton(c, 'a.md') != null)
    await openQuickPanel(c)

    expect(c.textContent).toContain('请先在设置里配置速记的新笔记目录或追加目标文件')
    expect(hasButton(c, '存为新笔记')).toBe(false)
    expect([...c.querySelectorAll('.quick-note button')].map((b) => b.textContent)).toEqual([
      '取消'
    ])
  })
})
