import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render } from 'preact'
import { SettingsView } from './SettingsView'
import { loadSettings, saveSettings } from './store'
import { upsertFile } from '../mirror/store'
import { wipeDb } from '../test/wipeDb'
import { installFakeCaches } from '../test/fakeCaches'
import { waitFor } from '../test/wait'

// 设置页接线：本机存储区块随设置页渲染并完成统计。

describe('SettingsView 本机存储', () => {
  beforeEach(async () => {
    await wipeDb()
  })

  afterEach(() => {
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('设置页包含「本机存储」区块并完成统计', async () => {
    await upsertFile({ path: 'a.md', sha: 's1', content: 'hi', size: 2, status: 'ok' })
    installFakeCaches([])
    const c = document.createElement('div')
    document.body.appendChild(c)
    render(<SettingsView onClose={() => {}} />, c)

    await waitFor(() => (c.textContent ?? '').includes('共 22 B'))
    expect(c.textContent).toContain('本机存储')
    expect(c.textContent).toContain('1 篇')
  })
})

describe('SettingsView 主题', () => {
  beforeEach(async () => {
    await wipeDb()
  })

  afterEach(() => {
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('默认深色；选浅色并保存后落盘', async () => {
    await saveSettings({ owner: 'me', repo: 'fixtures' })
    installFakeCaches([])
    const c = document.createElement('div')
    document.body.appendChild(c)
    render(<SettingsView onClose={() => {}} />, c)

    const select = c.querySelector<HTMLSelectElement>('select[aria-label="主题"]')
    expect(select).toBeTruthy()
    await waitFor(() => !select!.disabled)
    expect(select!.value).toBe('dark')

    select!.value = 'light'
    select!.dispatchEvent(new Event('change', { bubbles: true }))
    // Preact 批量更新：等 state 落地后再提交
    await new Promise((r) => setTimeout(r, 0))

    ;(c.querySelector('button[type="submit"]') as HTMLButtonElement).click()
    await waitFor(() => (c.textContent ?? '').includes('已保存'))

    expect((await loadSettings()).theme).toBe('light')
  })
})

describe('SettingsView 资源自动下载开关（23）', () => {
  beforeEach(async () => {
    await wipeDb()
  })

  afterEach(() => {
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('默认勾选；取消并保存后落盘，重新加载为关闭', async () => {
    await saveSettings({ owner: 'me', repo: 'fixtures' })
    installFakeCaches([])
    const c = document.createElement('div')
    document.body.appendChild(c)
    render(<SettingsView onClose={() => {}} />, c)

    const label = [...c.querySelectorAll('label')].find((l) =>
      (l.textContent ?? '').includes('自动下载图片与附件')
    )
    expect(label).toBeTruthy()
    const box = label!.querySelector('input[type="checkbox"]') as HTMLInputElement
    await waitFor(() => !box.disabled)
    expect(box.checked).toBe(true)

    box.click()
    expect(box.checked).toBe(false)
    // Preact 批量更新：等 state 落地后再提交，否则 onSubmit 闭包还是旧 form
    await new Promise((r) => setTimeout(r, 0))

    ;(c.querySelector('button[type="submit"]') as HTMLButtonElement).click()
    await waitFor(() => (c.textContent ?? '').includes('已保存'))

    const s = await loadSettings()
    expect(s.autoDownloadAssets).toBe(false)
  })
})

describe('SettingsView 反向链接开关（29）', () => {
  beforeEach(async () => {
    await wipeDb()
  })
  afterEach(() => {
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('默认勾选；位于「检索用渲染器语义提取标题」之后；取消并保存后落盘', async () => {
    await saveSettings({ owner: 'me', repo: 'fixtures' })
    installFakeCaches([])
    const c = document.createElement('div')
    document.body.appendChild(c)
    render(<SettingsView onClose={() => {}} />, c)

    const labels = [...c.querySelectorAll('label')]
    const headingIdx = labels.findIndex((l) =>
      (l.textContent ?? '').includes('检索用渲染器语义提取标题')
    )
    const label = labels.find((l) => (l.textContent ?? '').includes('显示反向链接'))
    expect(label).toBeTruthy()
    expect(labels.indexOf(label!)).toBe(headingIdx + 1)
    expect(label!.textContent).toContain(
      '显示反向链接（默认开启；在笔记末尾列出其他笔记对它的引用）'
    )

    const box = label!.querySelector('input[type="checkbox"]') as HTMLInputElement
    await waitFor(() => !box.disabled)
    expect(box.checked).toBe(true)

    box.click()
    await new Promise((r) => setTimeout(r, 0))
    ;(c.querySelector('button[type="submit"]') as HTMLButtonElement).click()
    await waitFor(() => (c.textContent ?? '').includes('已保存'))

    expect((await loadSettings()).backlinksEnabled).toBe(false)
  })
})

describe('SettingsView 速记开关与目的地（31）', () => {
  beforeEach(async () => {
    await wipeDb()
  })
  afterEach(() => {
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('默认关闭且不显示目的地字段；勾选后露出默认值 quick-note/ 与 quick-note/quick-note.md，修改保存落盘', async () => {
    await saveSettings({ owner: 'me', repo: 'fixtures' })
    installFakeCaches([])
    const c = document.createElement('div')
    document.body.appendChild(c)
    render(<SettingsView onClose={() => {}} />, c)

    const label = [...c.querySelectorAll('label')].find((l) =>
      (l.textContent ?? '').includes('速记：首页提供 📝')
    )
    expect(label).toBeTruthy()
    const box = label!.querySelector('input[type="checkbox"]') as HTMLInputElement
    await waitFor(() => !box.disabled)
    expect(box.checked).toBe(false)
    expect(c.querySelector('input[aria-label="速记新笔记目录"]')).toBeNull()

    box.click()
    await waitFor(() => c.querySelector('input[aria-label="速记新笔记目录"]') != null)
    const dirInput = c.querySelector('input[aria-label="速记新笔记目录"]') as HTMLInputElement
    const appendInput = c.querySelector(
      'input[aria-label="速记追加目标文件"]'
    ) as HTMLInputElement
    expect(dirInput.value).toBe('quick-note/')
    expect(appendInput.value).toBe('quick-note/quick-note.md')

    dirInput.value = 'notes/'
    dirInput.dispatchEvent(new Event('input', { bubbles: true }))
    appendInput.value = 'notes/inbox'
    appendInput.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 0))
    ;(c.querySelector('button[type="submit"]') as HTMLButtonElement).click()
    await waitFor(() => (c.textContent ?? '').includes('已保存'))

    const s = await loadSettings()
    expect(s.quickNoteEnabled).toBe(true)
    expect(s.quickNoteNewDir).toBe('notes/')
    expect(s.quickNoteAppendPath).toBe('notes/inbox')
  })

  it('非法路径就地提示', async () => {
    await saveSettings({ owner: 'me', repo: 'fixtures', quickNoteEnabled: true })
    installFakeCaches([])
    const c = document.createElement('div')
    document.body.appendChild(c)
    render(<SettingsView onClose={() => {}} />, c)

    await waitFor(() => c.querySelector('input[aria-label="速记新笔记目录"]') != null)
    const dirInput = c.querySelector('input[aria-label="速记新笔记目录"]') as HTMLInputElement
    dirInput.value = '../escape'
    dirInput.dispatchEvent(new Event('input', { bubbles: true }))
    await waitFor(() => (c.textContent ?? '').includes('目录名不能是 . 或 ..'))
  })
})

describe('SettingsView 回写开关（26）', () => {
  beforeEach(async () => {
    await wipeDb()
  })

  afterEach(() => {
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('默认关闭；有草稿时提示不会被删除；勾选保存后落盘', async () => {
    await saveSettings({ owner: 'me', repo: 'fixtures' })
    installFakeCaches([])
    const c = document.createElement('div')
    document.body.appendChild(c)
    render(<SettingsView onClose={() => {}} draftCount={2} />, c)

    const label = [...c.querySelectorAll('label')].find((l) =>
      (l.textContent ?? '').includes('回写：允许在手机上编辑')
    )
    expect(label).toBeTruthy()
    const box = label!.querySelector('input[type="checkbox"]') as HTMLInputElement
    await waitFor(() => !box.disabled)
    expect(box.checked).toBe(false)
    expect(c.textContent).toContain('本机有 2 份未提交草稿；关闭回写不会删除它们')

    box.click()
    await new Promise((r) => setTimeout(r, 0))
    expect(c.textContent).not.toContain('本机有 2 份未提交草稿')

    ;(c.querySelector('button[type="submit"]') as HTMLButtonElement).click()
    await waitFor(() => (c.textContent ?? '').includes('已保存'))
    expect((await loadSettings()).writeBackEnabled).toBe(true)
  })
})
