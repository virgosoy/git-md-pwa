import { describe, it, expect } from 'vitest'
import {
  QUICK_NOTE_MAX_BYTES,
  appendEntry,
  buildQuickNoteMessage,
  deriveQuickNoteStem,
  exceedsQuickNoteLimit,
  normalizeNewNoteContent,
  normalizeQuickNoteAppendPath,
  normalizeQuickNoteNewDir,
  quickNoteNewPath
} from './quickNote'

const date = new Date(2026, 11, 18, 9, 5, 7) // 本地时间 2026-12-18 09:05:07

describe('速记 · 目的地路径规范化', () => {
  it('新笔记目录：去掉首尾空白与末尾 /，保留多级路径', () => {
    expect(normalizeQuickNoteNewDir('quick-note/')).toEqual({ dir: 'quick-note', error: null })
    expect(normalizeQuickNoteNewDir('  a/b/c///  ')).toEqual({ dir: 'a/b/c', error: null })
  })

  it('新笔记目录：空串=未配置（不是错误）', () => {
    expect(normalizeQuickNoteNewDir('')).toEqual({ dir: '', error: null })
    expect(normalizeQuickNoteNewDir('   ')).toEqual({ dir: '', error: null })
  })

  it('新笔记目录：拒绝绝对路径、空段、. / ..、反斜杠、控制字符', () => {
    expect(normalizeQuickNoteNewDir('/abs').error).not.toBeNull()
    expect(normalizeQuickNoteNewDir('a//b').error).not.toBeNull()
    expect(normalizeQuickNoteNewDir('a/../b').error).not.toBeNull()
    expect(normalizeQuickNoteNewDir('.').error).not.toBeNull()
    expect(normalizeQuickNoteNewDir('..').error).not.toBeNull()
    expect(normalizeQuickNoteNewDir('/').error).not.toBeNull()
    expect(normalizeQuickNoteNewDir('a\\b').error).not.toBeNull()
    expect(normalizeQuickNoteNewDir('a\u0007b').error).not.toBeNull()
  })

  it('追加目标文件：自动补 .md（已带大小写 .md 不重复补）', () => {
    expect(normalizeQuickNoteAppendPath('quick-note/quick-note.md')).toEqual({
      path: 'quick-note/quick-note.md',
      error: null
    })
    expect(normalizeQuickNoteAppendPath('inbox')).toEqual({ path: 'inbox.md', error: null })
    expect(normalizeQuickNoteAppendPath('a/b/c')).toEqual({ path: 'a/b/c.md', error: null })
    expect(normalizeQuickNoteAppendPath('a/b/C.MD')).toEqual({ path: 'a/b/C.MD', error: null })
  })

  it('追加目标文件：空串=未配置；拒绝绝对路径、空段、..、反斜杠、控制字符', () => {
    expect(normalizeQuickNoteAppendPath('')).toEqual({ path: '', error: null })
    expect(normalizeQuickNoteAppendPath('/inbox.md').error).not.toBeNull()
    expect(normalizeQuickNoteAppendPath('a//b.md').error).not.toBeNull()
    expect(normalizeQuickNoteAppendPath('a/../b.md').error).not.toBeNull()
    expect(normalizeQuickNoteAppendPath('a/').error).not.toBeNull()
    expect(normalizeQuickNoteAppendPath('a\\b.md').error).not.toBeNull()
    expect(normalizeQuickNoteAppendPath('a\u0000b.md').error).not.toBeNull()
  })
})

describe('速记 · 新笔记文件名（首行内容）', () => {
  it('取第一行非空文本；去掉行首 Markdown 标记', () => {
    expect(deriveQuickNoteStem('想法', date)).toBe('想法')
    expect(deriveQuickNoteStem('# 标题', date)).toBe('标题')
    expect(deriveQuickNoteStem('## 二级标题', date)).toBe('二级标题')
    expect(deriveQuickNoteStem('- 列表项', date)).toBe('列表项')
    expect(deriveQuickNoteStem('* 星号项', date)).toBe('星号项')
    expect(deriveQuickNoteStem('> 引用', date)).toBe('引用')
    expect(deriveQuickNoteStem('1. 有序项', date)).toBe('有序项')
    expect(deriveQuickNoteStem('2) 括号项', date)).toBe('括号项')
    expect(deriveQuickNoteStem('\n\n  \n# 第二行才是内容\n正文', date)).toBe('第二行才是内容')
  })

  it('折叠空白，非法字符替换为空格后再次折叠', () => {
    expect(deriveQuickNoteStem('  hello   world  ', date)).toBe('hello world')
    expect(deriveQuickNoteStem('a/b:c*d?e"f<g>h|i\\j', date)).toBe('a b c d e f g h i j')
  })

  it('按字符截断到 50 个（不劈开 emoji）', () => {
    const long = '一'.repeat(60)
    expect(Array.from(deriveQuickNoteStem(long, date))).toHaveLength(50)
    const emoji = '😀'.repeat(55)
    const stem = deriveQuickNoteStem(emoji, date)
    expect(Array.from(stem)).toHaveLength(50)
    expect(stem).toBe('😀'.repeat(50))
  })

  it('首行是 http(s) 链接或清洗后为空：回退本地时间戳 YYYY-MM-DD-HHmmss', () => {
    expect(deriveQuickNoteStem('https://example.com/a/b', date)).toBe('2026-12-18-090507')
    expect(deriveQuickNoteStem('http://example.com', date)).toBe('2026-12-18-090507')
    expect(deriveQuickNoteStem('   ', date)).toBe('2026-12-18-090507')
    expect(deriveQuickNoteStem('///', date)).toBe('2026-12-18-090507')
  })

  it('路径拼接与重名候选后缀', () => {
    expect(quickNoteNewPath('quick-note', '# 想法', date, 0)).toBe('quick-note/想法.md')
    expect(quickNoteNewPath('quick-note', '# 想法', date, 1)).toBe(
      'quick-note/想法-20261218-090507.md'
    )
    expect(quickNoteNewPath('quick-note', '# 想法', date, 2)).toBe(
      'quick-note/想法-20261218-090507-2.md'
    )
    expect(quickNoteNewPath('quick-note', 'https://example.com', date, 0)).toBe(
      'quick-note/2026-12-18-090507.md'
    )
  })
})

describe('速记 · 追加正文拼装', () => {
  it('空文件：原文 + 末尾换行', () => {
    expect(appendEntry('', 'hello')).toBe('hello\n')
    expect(appendEntry('', 'a\nb')).toBe('a\nb\n')
    expect(appendEntry('', '已带换行\n')).toBe('已带换行\n')
  })

  it('已有内容：末尾补到空一行再接原文，原文末尾一个换行', () => {
    expect(appendEntry('# 收集箱\n', '新条目')).toBe('# 收集箱\n\n新条目\n')
    expect(appendEntry('# 收集箱', '新条目')).toBe('# 收集箱\n\n新条目\n')
    expect(appendEntry('# 收集箱\n\n', '新条目')).toBe('# 收集箱\n\n新条目\n')
    expect(appendEntry('# 收集箱\n', '新条目\n')).toBe('# 收集箱\n\n新条目\n')
  })

  it('保留目标文件 CRLF 行尾，丢弃 BOM', () => {
    expect(appendEntry('﻿# 收集箱\r\n', '新条目')).toBe('# 收集箱\r\n\r\n新条目\r\n')
    expect(appendEntry('﻿# 收集箱\r\n', 'a\nb')).toBe('# 收集箱\r\n\r\na\r\nb\r\n')
  })
})

describe('速记 · 新笔记正文与上限、提交说明', () => {
  it('新笔记正文按 LF，不额外改变内容', () => {
    expect(normalizeNewNoteContent('原文\r\n第二行')).toBe('原文\n第二行')
    expect(normalizeNewNoteContent('原文')).toBe('原文')
  })

  it('上限：超过 1MB（UTF-8 字节）才算过大', () => {
    const ascii = 'a'.repeat(QUICK_NOTE_MAX_BYTES)
    expect(exceedsQuickNoteLimit(ascii)).toBe(false)
    expect(exceedsQuickNoteLimit(`${ascii}a`)).toBe(true)
    // 中文每字 3 字节：4096 字 = 12288 字节
    expect(QUICK_NOTE_MAX_BYTES).toBe(1024 * 1024)
    expect(exceedsQuickNoteLimit('中'.repeat(Math.floor(QUICK_NOTE_MAX_BYTES / 3)))).toBe(false)
    expect(exceedsQuickNoteLimit('中'.repeat(Math.floor(QUICK_NOTE_MAX_BYTES / 3) + 1))).toBe(true)
  })

  it('提交说明', () => {
    expect(buildQuickNoteMessage('new', 'quick-note/想法.md')).toBe('手机速记：quick-note/想法.md')
    expect(buildQuickNoteMessage('append', 'quick-note/quick-note.md')).toBe(
      '手机速记追加：quick-note/quick-note.md'
    )
  })
})
