Status: implemented
Type: task
Note: 本地实施（2026-12-18），尚未 push；部署后补 Deployed。

# 31 · P2 速记：一键把文字/链接存为新笔记或追加到固定笔记

目标：设置里加「速记」开关（默认关）；开启后首页顶栏露出 📝，弹层输入一段文字或链接，一键「存为新笔记」或「追加到」固定笔记。两个目的地的路径在设置中配置（有默认值）。后续「一键总结内容再保存」留扩展缝，v1 不做。

## 决策（2026-12-17~18 与用户确认）

- **术语**：统一叫「速记」（设置开关、首页按钮、`GLOSSARY.md`）；后续总结记入 `draft.md`。
- **设置字段**：`quickNoteEnabled`（默认关）、`quickNoteNewDir`（默认 `quick-note/`）、`quickNoteAppendPath`（默认 `quick-note/quick-note.md`）。
  - 新笔记目录字段允许末尾 `/`，使用时规范化去掉；追加文件字段自动补 `.md`。
  - 只接受仓库内相对路径；拒绝绝对路径（前导 `/`）、`..`、`\`、控制字符。
  - 两个目的地互相独立，可只配置一个；只显示已配置且合法的目标按钮。
- **门控**：速记独立于「回写」开关（不要求 `writeBackEnabled`），但仍需 token（Contents: Read and write）+ owner/repo；开关开启即露出 📝，缺令牌/仓库时弹层明确提示并禁用保存。
- **入口与交互**：首页顶栏 `📝`（仅开关开启时露出；阅读器顶栏不动）→ 弹层（多行输入 +「存为新笔记」「追加到 <path>」按钮）。保存中禁用；成功关闭弹层并提示、停留首页不打开笔记；失败保留输入与面板。
- **新笔记**：写入配置目录 + 首行非空文本作文件名：
  - 去行首 Markdown 标记（`#`、`-`、`*`、`+`、`>`、有序列表 `1.`/`1)` 等）、折叠空白、非法字符 `/ \ : * ? " < > |` 替换为空格并再次折叠、按字符截断 50 字符、补 `.md`。
  - 首行是 `http(s)://` 链接或清洗后为空 → 用时间戳 `YYYY-MM-DD-HHmmss.md`（本地时间）。
  - 重名（本地镜像已有同 path，或 PUT 遇到 409/422）：在 `.md` 前加 `-YYYYMMDD-HHmmss`，仍撞再追加 `-2`、`-3`…；不覆盖。
  - 正文 = 输入原文（LF）；PUT 不带 sha；提交说明 `手机速记：<path>`。
- **追加**：先 GET 远端最新（`sha` + 正文）：
  - 404 → 新建文件：原文（LF）+ 末尾换行；提交说明 `手机速记：<path>`。
  - 已有 → 丢弃 BOM、沿用目标文件行尾（LF/CRLF）；文件为空直接写原文 + 末尾换行；否则保证文件末尾至少一个空行（不足补 `\n`）再接原文，原文末尾补一个换行；PUT 带 `sha`；提交说明 `手机速记追加：<path>`。
  - 409/422 → 重新 GET 再追加，最多重试 2 次（共 3 次尝试）；仍失败报错、保留输入，不弹冲突面板。
- **上限**：输入或追加后正文 UTF-8 字节 > 1MB（`MAX_EDIT_BYTES`）→ 拒绝并提示「内容过大」。
- **链接**：原样保存，不抓取、不转 `[url](url)`（CORS 限制；后续总结计划用 pwa-plus 项目或 LLM API，已记 `draft.md`）。
- **离线**：不排队；失败保留输入可重试。
- **回填**：成功后用响应 sha + 新正文 `upsertFile` 回填本地镜像（失败不阻断结果），首页列表刷新。
- **超时**：写操作沿用 30s `SAVE_TIMEOUT_MS`（超时按网络错误）。
- **后续扩展缝**：`输入 → 写入正文` 做成纯函数（`src/quickNote/quickNote.ts`），后续总结作为转换步骤插入；v1 界面不出现任何总结占位。

## 涉及模块

- 新增：`src/quickNote/quickNote.ts`（纯逻辑：路径规范化/校验、文件名生成与重名候选、追加正文拼装、字节上限）、`session.ts`（有状态命令核心：busy 守卫、重试、镜像回填）、`messages.ts`（outcome → 中文）、`useQuickNote.ts`（Preact hook）、`QuickNotePanel.tsx`，及对应测试。
- 修改：`src/settings/store.ts`（3 字段与默认值）、`src/settings/SettingsView.tsx`（开关 + 两输入 + 校验提示）、`src/write/access.ts`（`quickNoteTarget`）、`src/app.tsx`（📝 入口、弹层接线、列表刷新）、`src/styles.css`。
- 文档：`GLOSSARY.md`（速记）、`.scratch/ios-md-mirror/spec.md`（队列）、`CLAUDE.md` 架构段；`draft.md` 已记需求原文与后续总结备注。
- 不改 `src/idb.ts` schema。

## 测试缝

- `quickNote.test.ts`：目录/追加路径规范化与校验、首行文件名（Markdown 标记、非法字符、截断、链接回退时间戳）、重名候选后缀、追加正文（空文件/已有 LF/CRLF/无换行/BOM/末尾空行）、1MB 上限。
- `session.test.ts`：新笔记成功/重名本地跳过/远端 409 换名/too-large/empty/busy/网络失败/回填；追加成功/404 新建/409 重试成功/重试耗尽失败/超时/too-large/未配置目标；mirror 回填内容与 sha。
- `messages.test.ts`：outcome → 中文文案映射。
- `access.test.ts`：`quickNoteTarget` 真假值表（开关关、缺 token、缺 owner/repo、全有；不要求 writeBackEnabled）。
- App 集成 `app.quick-note.test.tsx`：开关关无 📝；开启缺令牌提示且禁用；存新笔记（PUT 路径/正文/提交说明、回填列表、关弹层提示）；追加（GET + PUT 带 sha、正文格式、提示）；失败保留输入；重名加时间戳；设置页字段默认值与保存。
- 既有 `app.write.test.tsx` / `app.new-note.test.tsx` 保持绿（行为不变）。

## 验收

- `npm run typecheck`、`npm test`、`npm run build` 全绿。
- 隐私自查：fixture 只用哑值（`me/fixtures`、`ghp_test_dummy`…）。
- 兼容基线：iOS 16.1.1 Safari 主屏，不用 Safari 17+ API。
- 真机手验（部署后）：开关默认关；开启后存新笔记/追加到固定文件；重名加时间戳；失败保留输入；关闭开关后入口消失。
