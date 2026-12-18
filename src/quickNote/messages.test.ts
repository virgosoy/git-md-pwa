import { describe, it, expect } from 'vitest'
import { quickNoteErrorText, quickNoteSavedText } from './messages'
import type { QuickNoteOutcome } from './session'

describe('速记文案映射', () => {
  it('成功文案：新笔记 / 追加', () => {
    expect(
      quickNoteSavedText({
        kind: 'saved',
        mode: 'new',
        path: 'quick-note/想法.md',
        sha: 's1',
        content: 'x'
      })
    ).toBe('已存为新笔记：quick-note/想法.md')
    expect(
      quickNoteSavedText({
        kind: 'saved',
        mode: 'append',
        path: 'quick-note/quick-note.md',
        sha: 's2',
        content: 'x'
      })
    ).toBe('已追加到：quick-note/quick-note.md')
  })

  it('保存中 / 已保存没有错误文案', () => {
    expect(quickNoteErrorText({ kind: 'busy' })).toBeNull()
    expect(
      quickNoteErrorText({
        kind: 'saved',
        mode: 'new',
        path: 'a.md',
        sha: 's',
        content: ''
      })
    ).toBeNull()
  })

  it('本地校验类 outcome', () => {
    expect(quickNoteErrorText({ kind: 'empty' })).toBe('请输入文字或链接')
    expect(quickNoteErrorText({ kind: 'too-large' })).toBe('内容过大（超过 1MB），未保存')
    expect(quickNoteErrorText({ kind: 'not-configured', destination: 'new' })).toBe(
      '请先在设置里配置速记的新笔记目录'
    )
    expect(quickNoteErrorText({ kind: 'not-configured', destination: 'append' })).toBe(
      '请先在设置里配置速记的追加目标文件'
    )
    expect(
      quickNoteErrorText({ kind: 'invalid-target', destination: 'new', detail: '目录名不能是 . 或 ..' })
    ).toBe('目录名不能是 . 或 ..')
    expect(quickNoteErrorText({ kind: 'name-exhausted' })).toBe('同名文件过多，请稍后再试')
    expect(quickNoteErrorText({ kind: 'retry-exhausted' })).toBe('远端文件更新频繁，请稍后再试')
  })

  it('远端失败复用回写文案；镜像读取失败有专门提示', () => {
    const forbiddenNotConfigured: QuickNoteOutcome = {
      kind: 'forbidden',
      detail: 'not-configured'
    }
    expect(quickNoteErrorText(forbiddenNotConfigured)).toBe('请先在设置里填写令牌与仓库')
    expect(quickNoteErrorText({ kind: 'auth', detail: 'Bad credentials' })).toContain(
      '令牌无效或已过期'
    )
    expect(quickNoteErrorText({ kind: 'forbidden', detail: 'Forbidden' })).toBe(
      '当前令牌没有写权限，请到设置换成 Contents: Read and write 的令牌'
    )
    expect(quickNoteErrorText({ kind: 'api', detail: 'boom', stage: 'mirror-read' })).toBe(
      '读取本机镜像失败，请稍后再试'
    )
    expect(quickNoteErrorText({ kind: 'api', detail: 'boom' })).toBe('boom')
  })
})
