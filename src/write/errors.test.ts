import { describe, it, expect } from 'vitest'
import { GithubError } from '../github/client'
import { classifyWriteError } from './errors'

describe('写错误分类（只产出 kind）', () => {
  it('网络 / 401 / 403 / 404', () => {
    expect(classifyWriteError(new GithubError('offline', 'network'))).toBe('network')
    expect(classifyWriteError(new GithubError('bad', 401))).toBe('auth')
    expect(
      classifyWriteError(new GithubError('GitHub 401：Bad credentials', 401, 'Bad credentials'))
    ).toBe('auth')
    expect(classifyWriteError(new GithubError('nope', 403))).toBe('forbidden')
    expect(classifyWriteError(new GithubError('GitHub 404：Not Found', 404))).toBe('not-found')
  })

  it('409 / 422 默认为疑似冲突；422 带 too large 归为过大', () => {
    expect(classifyWriteError(new GithubError('conflict', 409))).toBe('conflict')
    expect(classifyWriteError(new GithubError('validation', 422))).toBe('conflict')
    expect(
      classifyWriteError(
        new GithubError(
          'GitHub 422：Sorry, the file is too large to be processed.',
          422,
          'Sorry, the file is too large to be processed.'
        )
      )
    ).toBe('too-large')
    expect(classifyWriteError(new GithubError('payload', 413))).toBe('too-large')
  })

  it('其他 API 错误与普通异常', () => {
    expect(classifyWriteError(new GithubError('server', 500))).toBe('api')
    expect(classifyWriteError(new Error('boom'))).toBe('api')
    expect(classifyWriteError('x')).toBe('api')
  })
})
