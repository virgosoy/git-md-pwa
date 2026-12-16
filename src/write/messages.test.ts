import { describe, it, expect } from 'vitest'
import { closeText, failureText, openText, saveText } from './messages'

describe('回写文案映射', () => {
  it('失败文案：网络 / 401 / 403 / 404 / 过大 / 冲突 / API', () => {
    expect(failureText({ kind: 'network' })).toBe('网络错误或请求超时')
    expect(failureText({ kind: 'auth', detail: 'Bad credentials' })).toBe(
      '令牌无效或已过期：Bad credentials。请到设置更新令牌'
    )
    expect(failureText({ kind: 'forbidden' })).toBe(
      '当前令牌没有写权限，请到设置换成 Contents: Read and write 的令牌'
    )
    expect(failureText({ kind: 'forbidden', detail: 'not-configured' })).toBe(
      '请先在设置里填写令牌与仓库'
    )
    expect(failureText({ kind: 'not-found', detail: 'GitHub 404：Not Found' })).toBe(
      'GitHub 404：Not Found'
    )
    expect(failureText({ kind: 'too-large' })).toBe('文件过大，GitHub 拒绝了这次提交')
    expect(failureText({ kind: 'conflict' })).toBe('远端文件已更新')
    expect(failureText({ kind: 'api', detail: 'server' })).toBe('server')
  })

  it('open / close 文案', () => {
    expect(openText({ kind: 'opened' })).toBeNull()
    expect(openText({ kind: 'too-large' })).toBe('文件过大，暂不支持手机编辑')
    expect(closeText({ kind: 'closed' })).toBeNull()
    expect(closeText({ kind: 'draft-failed' })).toBe('草稿保存失败，请重试')
  })

  it('save 文案：成功、无操作、冲突、失败分类', () => {
    expect(saveText({ kind: 'saved', path: 'a.md', sha: 'b2', content: 'x' })).toBe('已提交')
    expect(saveText({ kind: 'unchanged' })).toBeNull()
    expect(saveText({ kind: 'busy' })).toBeNull()
    expect(
      saveText({
        kind: 'conflict',
        conflict: { kind: 'changed', busy: false, error: null }
      })
    ).toBeNull()
    expect(saveText({ kind: 'network', detail: 'offline' })).toBe('已存草稿，联网后再保存')
    expect(saveText({ kind: 'network', detail: 'offline', stage: 'remote-read' })).toBe(
      '远端版本读取失败，草稿已保留；请稍后再试'
    )
    expect(saveText({ kind: 'forbidden', detail: 'nope' })).toBe(
      '当前令牌没有写权限，请到设置换成 Contents: Read and write 的令牌'
    )
    expect(saveText({ kind: 'api', detail: 'GitHub 409：sha does not match' })).toBe(
      'GitHub 409：sha does not match'
    )
  })
})
