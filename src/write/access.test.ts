import { describe, it, expect } from 'vitest'
import { githubTarget, quickNoteTarget, writeTarget } from './access'

const base = {
  token: 'ghp_test_dummy',
  owner: 'me',
  repo: 'fixtures',
  writeBackEnabled: true
}

describe('githubTarget / writeTarget', () => {
  it('githubTarget 只要求 owner/repo；token 可为空（公开库匿名只读）', () => {
    expect(githubTarget(null)).toBeNull()
    expect(githubTarget(undefined)).toBeNull()
    expect(githubTarget({ ...base, owner: '' })).toBeNull()
    expect(githubTarget({ ...base, repo: '' })).toBeNull()

    const anon = githubTarget({ ...base, token: '' })
    expect(anon).not.toBeNull()
    expect(anon?.repo).toEqual({ owner: 'me', repo: 'fixtures' })
    expect(typeof anon?.client.putFile).toBe('function')

    const full = githubTarget(base)
    expect(full).not.toBeNull()
    expect(full?.repo).toEqual({ owner: 'me', repo: 'fixtures' })
  })

  it('writeTarget 在 githubTarget 之上要求 writeBackEnabled + token', () => {
    expect(writeTarget(null)).toBeNull()
    expect(writeTarget(undefined)).toBeNull()
    expect(writeTarget({ ...base, writeBackEnabled: false })).toBeNull()
    expect(writeTarget({ ...base, token: '' })).toBeNull()
    expect(writeTarget({ ...base, owner: '' })).toBeNull()
    expect(writeTarget({ ...base, repo: '' })).toBeNull()

    const full = writeTarget(base)
    expect(full).not.toBeNull()
    expect(full?.repo).toEqual({ owner: 'me', repo: 'fixtures' })
    expect(typeof full?.client.getFileContent).toBe('function')
  })

  it('quickNoteTarget 要求 quickNoteEnabled + token + owner/repo，不要求 writeBackEnabled', () => {
    const qbase = { ...base, quickNoteEnabled: true, writeBackEnabled: false }
    expect(quickNoteTarget(null)).toBeNull()
    expect(quickNoteTarget(undefined)).toBeNull()
    expect(quickNoteTarget({ ...qbase, quickNoteEnabled: false })).toBeNull()
    expect(quickNoteTarget({ ...qbase, token: '' })).toBeNull()
    expect(quickNoteTarget({ ...qbase, owner: '' })).toBeNull()
    expect(quickNoteTarget({ ...qbase, repo: '' })).toBeNull()

    // 回写关闭不影响速记
    const ok = quickNoteTarget(qbase)
    expect(ok).not.toBeNull()
    expect(ok?.repo).toEqual({ owner: 'me', repo: 'fixtures' })
    expect(typeof ok?.client.putFile).toBe('function')
  })
})
