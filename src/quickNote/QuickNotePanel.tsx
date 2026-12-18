// 速记弹层：多行输入 +「存为新笔记」/「追加到 <path>」一键保存。
// 只收集输入与展示；保存编排（重试、回填、文案）由 App + quickNote/session 负责。

import { useState } from 'preact/hooks'

export interface QuickNotePanelProps {
  busy: boolean
  /** 缺写目标（令牌/仓库）时的提示；非空则禁用保存 */
  disabledReason: string | null
  /** 已配置且合法的目的地；null = 不显示该按钮 */
  newDir: string | null
  appendPath: string | null
  /** 保存失败提示（保留输入，面板不关闭） */
  error: string | null
  onFieldChange: () => void
  onCancel: () => void
  onSaveNew: (text: string) => void
  onAppend: (text: string) => void
}

export function QuickNotePanel({
  busy,
  disabledReason,
  newDir,
  appendPath,
  error,
  onFieldChange,
  onCancel,
  onSaveNew,
  onAppend
}: QuickNotePanelProps) {
  const [text, setText] = useState('')
  const empty = text.trim() === ''
  const noneConfigured = disabledReason == null && newDir == null && appendPath == null
  const canSave = !busy && disabledReason == null && !empty && !noneConfigured

  return (
    <div
      class="conflict"
      role="dialog"
      aria-modal="true"
      aria-label="速记"
      onClick={busy ? undefined : onCancel}
    >
      <div class="conflict__box quick-note" onClick={(e) => e.stopPropagation()}>
        <h2 class="conflict__title">速记</h2>

        <label class="new-note__field">
          <span class="new-note__label">文字或链接</span>
          <textarea
            class="quick-note__input"
            aria-label="速记输入"
            rows={5}
            placeholder="输入一段文字或链接…"
            value={text}
            disabled={busy}
            onInput={(e) => {
              setText(e.currentTarget.value)
              onFieldChange()
            }}
          />
        </label>

        {disabledReason != null && <p class="conflict__hint">{disabledReason}</p>}
        {noneConfigured && (
          <p class="conflict__hint">
            请先在设置里配置速记的新笔记目录或追加目标文件
          </p>
        )}
        {error != null && <p class="conflict__error">{error}</p>}

        <div class="conflict__actions">
          {newDir != null && (
            <button
              type="button"
              class={appendPath == null ? 'btn btn--primary' : 'btn'}
              disabled={!canSave}
              onClick={() => onSaveNew(text)}
            >
              {busy ? '保存中…' : '存为新笔记'}
            </button>
          )}
          {appendPath != null && (
            <button
              type="button"
              class={newDir == null ? 'btn btn--primary' : 'btn'}
              disabled={!canSave}
              onClick={() => onAppend(text)}
            >
              {busy ? '保存中…' : `追加到 ${appendPath}`}
            </button>
          )}
          <button type="button" class="btn" disabled={busy} onClick={onCancel}>
            取消
          </button>
        </div>
      </div>
    </div>
  )
}
