# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Repository privacy

This repository is **public** (GitHub Pages hosting requires it). It must never contain the user's private notes repository — its URL, owner/repo name, contents, or credentials — in any committed file (docs, GLOSSARY, ADRs, spec, tickets, source, fixtures). The notes repo is entered by the user at runtime in the app settings and stored on-device only. Never hardcode or reference it in code, tests, or fixtures.

## Development

### Commands

| 命令 | 作用 |
|---|---|
| `npm run dev` | Vite 开发服务器（http://localhost:5173） |
| `npm run typecheck` | `tsc --noEmit`（严格模式开机检查） |
| `npm test` | vitest 全量 |
| `npm run test:watch` | vitest 监听单测 |
| `npm run build` | 类型检查 + 构建 |
| `npm run verify:pwa` | 构建 + 校验 PWA 产物（sw.js/manifest/首页预缓存/version.json；prompt 不变量：无自动 clientsClaim、有 SKIP_WAITING 通道） |
| `bash scripts/wizard-token.sh` | 交互向导：建 GitHub 细粒度令牌（只读/读写可选）联调（写入 gitignore 的 `.env`） |

### 架构（模块→责任）

- `src/idb.ts` — **IndexedDB schema 唯一所有者**。DB `md-mirror`（v5）：`settings`/`mirror`(path)/`meta`(key)/`reading`(path)/`assets`(path)/`drafts`(path)。加存储表 → 只改这一处 + `DB_VERSION` 递增。
- `src/lib/` — 跨模块共享的纯工具，新增 helper 先放这里、别在模块内各写一份：`bytes.ts` 字符串字节估算（`stringBytes`；存储统计与清空镜像共用同一口径，中立模块避免 storage ↔ mirror 循环依赖）、`async.ts` 超时兜底（`withTimeout`：超时/拒绝都落回 fallback；`withTimeoutReject`：超时/拒绝都 reject，供写操作使用）、`base64.ts` UTF-8 ↔ base64（回写正文用，分块避免参数上限）、`eol.ts` 行尾检测/还原与 BOM 处理。
- `src/github/client.ts` — GitHub REST 客户端：trees 拉树、contents raw 取原文/字节、contents JSON 取 `sha`+正文（冲突判定）、contents PUT 提交单文件（回写）。**绝不发送 `X-GitHub-Api-Version` 头**（浏览器 CORS 预检会失败）；空令牌走匿名只读。
- `src/mirror/{tree,store,mirror}.ts` — 镜像策略（只 `.md`、>10MB 标 `too-large`、增量 diff）、持久化、**两阶段编排**（先全部网络拉取、全成功才写库 → 失败不破坏旧镜像，这是离线可用的根基）。
- `src/reader/{render,mermaid,links,reading,ReaderView}.tsx` — markdown-it 渲染（`createMd(opts)` 工厂：可选注入 KaTeX 公式引擎 `math` + 开启 Mermaid 围栏宿主块 `mermaid`；表格+highlight，**原始 HTML 透传**，ADR-0002/0003）；每篇笔记进**独立 Shadow DOM**（样式不外漏、innerHTML 的 script 天然不执行）；内链分类/路径解析、阅读位置+最近、资源装配；`mermaid.ts` 按需 `import('mermaid')` 把放 `data-mermaid` 宿主块渲染成自包含 SVG 注入 shadow（语法错误降级保留源码+标）。票 29：`backlinks` prop 装配在 `.md-body` 之外的 `<section class="backlinks">`，点击走 `onOpenNote`，文本一律 `textContent`。
- `src/sync/{sync,time,SyncBanner}.tsx` — 同步编排（`runSync` 把 mirrorRepo 抛错映射为 typed 结果）、时间文案、状态横幅（「离线 · 上次同步 x 分钟前」）。
- `src/write/{session,useWriteSession,access,messages,draft,errors,newNote}.ts` + `ConflictPanel.tsx`/`NewNotePanel.tsx` — 回写：`session.ts` 是**回写会话**有状态核心（open/setContent/flush/close/save/overwrite/acceptRemote/discard/cancelConflict/createNote；拥有 500ms 草稿防抖与防丢 flush、saving/conflict/creating 重入守卫、409/422→GET 冲突判定、EOL 还原、30s 超时按网络错误、`upsertFile` 镜像回填、`手机编辑：<path>` 提交说明与 `SAVE_TIMEOUT_MS`；不产出界面文案）。`useWriteSession.ts` 是 Preact hook 适配（暴露 `session` 快照 + actions + `creating`；App 只接 `visibilitychange`/`pagehide`→`flush`）。`access.ts` 是回写/速记门控与 client 构造唯一所有者：`githubTarget` 只要求 owner/repo（token 可空，供同步/资源），`writeTarget` 再要求 `writeBackEnabled`+token（供 `writeUi` 与写命令拒绝），`quickNoteTarget` 要求 `quickNoteEnabled`+token（独立于回写开关）；`messages.ts` 把 outcome 纯映射成中文文案；`draft.ts` IDB `drafts`（按 path 唯一）；`errors.ts` 只产出 kind；`newNote.ts` 纯路径解析/`buildCreateMessage`（`手机新建：<path>`）；冲突面板（远端只读预览 + 覆盖/放弃/取消，错误显示在面板内）；新建弹层（目录下拉 + 「＋ 新建目录」多级路径 + 文件名 + 预览，错误留在弹层内）。
- `src/editor/EditorView.tsx` — 全屏编辑器：源文 textarea + 编辑/预览切换（预览复用 ReaderView，不装 TOC）+ 丢弃草稿二次确认。
- `src/quickNote/{quickNote,session,messages,useQuickNote,QuickNotePanel}.ts(x)` — 速记（票 31）：开关独立于回写开关，但需读写令牌；默认新笔记目录 `quick-note/`、追加目标文件 `quick-note/quick-note.md`（设置里可改，留空=不显示该目标）。`quickNote.ts` 纯规则：目的地路径规范化/校验、首行文件名（去 Markdown 标记/清理非法字符/截断 50/链接或空回退时间戳）、重名时间戳后缀、追加正文（空文件/空行分隔/保留原 EOL/丢 BOM）、1MB 上限、提交说明（`手机速记：<path>` / `手机速记追加：<path>`）。`session.ts` 有状态命令核心（busy 重入守卫、30s 超时、新笔记本地镜像查重 + 远端 409/422 换名、追加 GET 远端最新 + 409/422 重试最多 2 次、成功后 `upsertFile` 回填、不产出文案）；`messages.ts` outcome → 中文；`useQuickNote` hook 适配；`QuickNotePanel` 弹层（输入文字/链接 + 只显示已配置目标的按钮，失败保留输入）。App 接线：开关开时首页顶栏露出 📝、成功后关弹层提示并刷新列表；后续「一键总结再保存」留「输入 → 写入正文」纯函数扩展缝（v1 无按钮/设置占位）。
- `src/notes/{group,backlinks,NotesList}.tsx` — 全部笔记按顶层目录分组列表；有未提交草稿的条目显示「草稿」标记。`backlinks.ts`（票 29）纯函数：把 `buildIndex` 同一次 parse 产出的内链按 `classifyLink`/`resolveNotePath` 解析成仓库内目标，按目标分组（同来源合并、文本去重保序、来源路径升序）；索引内存派生，不建 IDB 表。
- `src/app.tsx` — 页面编排（首页 ↔ 阅读器 ↔ 编辑器 ↔ 设置）。首页列表与阅读器共用 `.app__main` 滚动容器：进阅读器前记住滚动位置，返回时像素级还原（票 22；内链切篇不覆盖最初位置）。回写：App 消费 `useWriteSession`（票 30）——✏️ 读镜像后 `open` 会话、草稿横幅、保存/冲突/丢弃按钮转发命令并用 `messages` 映射提示、`createNote` 成功后 `open` 会话并设置 `current`；App 只保留 `current`/`notice`/弹层与列表刷新接线，编辑与冲突编排全在会话核心；离开编辑器前 `close` 落草稿，返回阅读器还原进入前位置。反向链接（票 29）：`buildIndex(files, mode, { links: backlinksEnabled })` 建索引，`buildBacklinks(index)` 由 `files` 派生，当前笔记条目传给 `ReaderView`；开关默认开，关=不抽内链/不建索引/不渲染。
- `src/search/{index,SearchResults}.tsx` — 全局标题搜索（H1–H6 + 文件名/路径；命中标「文件」/「标题 H{n}」，可双标）。标题文本取 markdown-it 行内子 token 拼纯文本（与渲染后 textContent 对齐）；标题行可点击，打开笔记并跳到该标题（按 level+text+nth 对齐，票 21）。票 29：`buildIndex` 一次 parse 同时产出标题与内链（`links:true`），`extractHeadings` 公开 API 不变。
- `src/assets/{extract,store,pipeline,wire}.ts` — 资源懒加载：API 拉字节→dataURL 入 `assets` 表→装配给 img/a；>10MB 占位；「全下」。
- `src/settings/{store,SettingsView}.tsx` — 设置（PAT / owner/repo / 同步开关默认开、**回写开关默认关**、**速记开关默认关**（新笔记目录默认 `quick-note/`、追加文件默认 `quick-note/quick-note.md`）、主题默认深色、公式 KaTeX / Mermaid 开关默认关、**反向链接默认开**；公开库令牌可不填）。令牌阅读只读即可，回写/速记需 Contents: Read and write。
- `src/theme/theme.ts` — 主题模式（`dark`/`light`/`system`）解析为实际深/浅色，写 `<html data-theme>` 并同步 meta `theme-color`；`system` 由 App 监听系统偏好实时切换。CSS 变量在 `src/styles.css`，阅读器 Shadow DOM 经变量继承，代码高亮按解析值换 github / github-dark。
- `src/storage/{format,estimate,StorageUsage}.ts(x)` — 本机存储占用（自算 IDB 五表 + Cache Storage，不用 `navigator.storage`）与清理入口（图片等资源、笔记镜像；均两步确认）。草稿单列一行（仅在有草稿时显示），清空笔记镜像会一并删除草稿并在确认里写明数量。
- `src/updates/{version,format,manualNote,installed,store,useUpdate,UpdateBanner}.ts` — PWA 更新编排：prompt 模式「发现新版本」横幅（Q8：同版本只提示一次，记住到 settings）＋在线每 10 分钟周期复查＋Settings「检查更新」（永远 verbose）。版本串 `v<semver>+<git短SHA>` 经 vite `define` 注入 `__APP_VERSION__`，同串构建期写 `dist/version.json`（不入预缓存、只走网络，更新检测读它）。手动检查的结果分型（update 失败/超时/无 registration/无新 SW）由 `manualNote.ts` 纯函数映射成文案；「新版本已装好、只差重开」由 `installed.ts` 读本机 Workbox 预缓存首页、对比当前页面脚本判定；手动检查时间经 `store.ts` 持久化到 meta 表（选项重开 App 仍显示「上次检查」，周期复查不写）。

### 测试缝约定

- 逻辑优先写成**纯函数/组件**，测试缝与用户确认后写；断言用**已知字面量**（独立来源），不拍快照。
- 测试数据一律**哑值**（`me/fixtures`、`ghp_test_dummy`…）；fixture 只锚公开仓库形状。
- UI 接线（App 集成）用 stub fetch + 预置 IndexedDB 的集成测试覆盖关键验收（如同步开关守门、搜索过滤）。
- 集成测试 **render `<App/>` 前先 `vi.mock('virtual:pwa-register/preact')` 成空适配器**，否则 vitest 解析该虚拟模块直接崩（`file:///@vite-plugin-pwa/…`）；SW 引擎只在 `src/updates/useUpdate.test.tsx` 经此模块缝驱动。

### 关键规则

- **隐私红线**见上节；写任何会被 commit 的文档/代码前自查一遍。
- **兼容基线**：目标设备 **iPhone 14 / iOS 16.1.1 Safari（主屏 PWA）**，构建目标 `es2022`。写代码/选依赖前查 caniuse/MDN，**不用 Safari 17+ 才有的接口**（如 `navigator.storage.estimate`、`Element.checkVisibility`）；不支持的能力要么降级/自实现（先例：`src/storage/estimate.ts`、`src/reader/toc.ts` 的 `isHeadingRendered` 用 `getClientRects`），要么在票里写明等 iOS 升级。
- 改 DB schema 只在 `src/idb.ts`；改部署路径同时改 `vite.config.ts` 的 `base` 与 manifest `start_url`（当前 `/git-md-pwa/`）。
- **回写**（ADR-0005）：设置项默认关；入口与写命令共用 `writeTarget` 门控 = 回写开关 + 令牌 + owner/repo；编辑现有 `.md`（≤1MB）或新建空 `.md`（目录可选既有镜像目录，也可用相对多级路径新建；目录随首篇文件在同一 commit 诞生，中间层可无直接文件，不做真空目录/删除/重命名/附件）；编辑保存 = 一个 commit（默认分支，`手机编辑：<path>`）；新建省略 `sha`、提交说明 `手机新建：<path>`（先空文件，首次保存产生第二个提交）；更新必须带镜像里的 blob SHA；409/422 先 GET 远端区分冲突/过大/重名；正文按原文件行尾还原（CRLF/LF，BOM 丢弃）；成功用响应 `content.sha` 回填本地镜像，不额外整树同步。写权限令牌只存设备；`scripts/wizard-token.sh` 默认只读。Contents PUT 官方 100MB 但实际处理上限未公开，故上限压到 1MB。
- 线上 = GitHub Pages 子路径；发布靠 push `main` → `.github/workflows/pages.yml`。
- 手机 PWA「打开还是旧版」排查：先 `git fetch https://github.com/<owner>/<repo> main` 比对远端（本地=远端 → 部署无误，问题在设备侧）；部署正常仍旧 → 多为 **iOS 对已装主屏 PWA 守旧 SW（不会自己好）**，验收=重装（删图标 → Safari 清除站点数据 → 重开 → 重加）。本版 workbox **无 `updateViaCache` 选项，勿加**——浏览器默认对 SW 主脚本做网络重校验。
- **改「检查更新」文案或排查提示含义** → 结果分型、文案对照与判断依据见 [`docs/ops/update-prompts.md`](docs/ops/update-prompts.md)（`useUpdate.ts` + `manualNote.ts`；周期复查不写「上次检查」）。

### 工具链：原生平台二进制包

**CI 构建失败（native binding / lightningcss / tsc）或 Windows 改依赖后 lock 变单平台** → 根因、守卫与 WSL 复现配方见 [`docs/ops/native-binaries.md`](docs/ops/native-binaries.md)。快速判据：`node scripts/verify-lock-platforms.mjs`（在 `npm ci` 前跑）。

Research / triage / spec skills read the setup below:

## Agent skills

### Issue tracker

Issues and specs live as markdown files under `.scratch/<feature-slug>/`. See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context layout: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
