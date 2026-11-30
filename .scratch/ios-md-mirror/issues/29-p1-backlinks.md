Status: implemented
Type: task
Note: 本地 65a3ccc（tag v0.6.0），尚未 push；部署后补 Deployed。

# 29 · P1 反向链接：在笔记末尾列出引用它的来源笔记

目标：打开一篇笔记时，在正文末尾列出**仓库镜像里其他笔记通过内链指向它**的来源笔记；纯本地能力，不联网、不新增存储表。功能受设置开关控制（默认开），关闭后不抽取、不建索引、不显示。

**范围**：只做「被引用」（反向链接）。不做未链接提及（只提到标题文字但没链）、出链列表、首页/侧栏引用聚合、跳到链接在来源笔记里的出现位置、反向链接的 IDB 持久化。

## 完成定义

### 定义与计入口径

- 一条反向链接 = 另一篇笔记的 markdown 内链为目标笔记。来源笔记与目标笔记均为镜像内的 `.md`。
- 计入：markdown-it token 流能解析出的内链（inline link、reference link；`note.md#标题` 也算），目标路径按现有 `resolveNotePath` 口径解析：相对来源笔记所在目录、`/` 开头视为仓库根、折叠 `.`/`..`、剥离 `#锚点` 与 `?查询`、URL 解码。锚点不参与索引。
- 排除：外部链接（`http(s):`/`mailto:`/`tel:`/`ftp:`/`data:`/`blob:`/`//`）、资源链接（非 `.md` 相对路径）、纯 `#锚点`、原始 HTML `<a href>`（ADR-0002 透传）、代码围栏/行内代码里的伪链接、自链（来源 = 目标）。
- 路径匹配精确、大小写敏感（与阅读器内链一致，不做大小写折叠）。目标不在镜像（不存在、未镜像、`too-large`）时没有可打开的页面，因此不会展示；索引中保留与否实现上不敏感。
- 链接文本：取链接内 `text` / `code_inline` 子 token 拼接并 trim（与标题纯文本口径一致）；为空时用目标路径兜底。

### 索引与更新

- **不新增 IndexedDB 表**；索引完全内存派生。
- 启动时已有的一次全库 markdown-it 解析（`buildIndex`，591 篇量级）扩展为**一次 parse 同时产出标题与内链**，避免为反向链接再 parse 一遍。
- 「检索用渲染器语义提取标题」关掉（`betterHeadingExtract=false`）时：标题仍走旧正则口径；内链仍走 token 解析（正则无法可靠抽链接）。反向链接开关关掉时，不额外做任何解析。
- 反向链接索引按目标路径分组：`目标 path → 来源条目[]`；来源条目 = `{ sourcePath, texts: string[] }`（同一来源的多条链接合并，链接文本去重、保留首次出现顺序）。
- 排序：按来源路径 `localeCompare` 升序（与「全部笔记」列表一致）。
- 更新时机：复用现有 `files` 派生链——同步成功、保存成功、新建回填、清空镜像后 `files` 变化即自动重算。**未提交草稿不参与**（草稿不属于仓库镜像）。
- 阅读器只取当前笔记的条目；当前笔记无条目时传空。

### 设置开关

- `AppSettings` 新增 `backlinksEnabled: boolean`，**默认 `true`**。
- 设置页在「检索用渲染器语义提取标题」之后新增勾选项，文案：
  「显示反向链接（默认开启；在笔记末尾列出其他笔记对它的引用）」
- 关闭：不抽取内链、不建反向链接索引、阅读器不渲染区块；标题提取行为不受影响。
- **立即生效**：保存设置后当前已打开的笔记区块即时出现/消失，不需要重开 App。（索引 `useMemo` 与 ReaderView 渲染都要把开关纳入依赖。）
- 只存本机 `settings` 表（沿用现有设置持久化）。

### 阅读器展示

- 位置：正文末尾，Shadow DOM 内、`.md-body` **之外**的 `<section class="backlinks">`，随阅读器一起滚动。
- 标题「反向链接（N）」，N = 来源笔记数；N 为 0 时整块隐藏（不显示「暂无」）。
- 每条：主行来源笔记路径（可点击），次行该来源里指向本篇的链接文本（去重，多个以 `｜` 或换行分隔；样式实施时定）。
- 点击条目：走现有 `onOpenNote(sourcePath)` 打开来源笔记（写入最近打开、按其阅读位置恢复）；不定位到链接出现处。
- 区块不参与单篇 TOC、单篇查找与标题锚点对齐（都在 `.md-body` 内工作）。
- 构造 DOM 时路径/链接文本一律用 `textContent` 写入，不拼未转义的 `innerHTML`（笔记内容按不可信处理）。
- 阅读位置记忆维持现有像素口径；区块高度变化与正文一致地参与滚动。

### 文档与版本

- `GLOSSARY.md`：已在开票时补「内链 / 反向链接 / 来源笔记」。
- `spec.md`：浏览行、功能队列与验收基线同步（本次开票已改）。
- `README.md`：实施时在功能列表补「反向链接（设置可关，默认开）」。
- `package.json` 按版本约定递增（0.5.0 → 0.6.0）；tag `v0.6.0` 打在 feat commit。
- 不写 ADR：可逆、无意外、无重大取舍。

## 事实依据（2026-11-29 核对）

- 内链判定与路径解析已有唯一口径：`src/reader/links.ts` 的 `classifyLink` + `resolveNotePath`；阅读器点击走同一对函数。
- 启动即对全部笔记做 markdown-it parse：`src/app.tsx` 的 `buildIndex(files, …)`（注释按 591 篇计），`src/search/index.ts` 的 `extractHeadingsToken` 每篇 `indexMd.parse` 一次。
- `files` 在同步、保存、新建、清空镜像后都会刷新；搜索索引已是 `useMemo(files)` 派生。
- 阅读器正文在 Shadow DOM；TOC 与单篇查找只作用于 `.md-body`（`assignHeadingIds(mdBody)`、`applyFind(body)`）。
- 镜像只收 `.md`（`src/mirror/tree.ts` 的 `selectMirrorFiles`）；`.markdown` 链接会被 `classifyLink` 当内链，但目标不在镜像，不会展示。
- 设置默认值模式已有先例：`autoSync` 默认开；`renderMath` / `renderMermaid` 默认关；设置只存本机 `settings` 表。

## 决策（2026-11-29 与用户确认）

- 只统计 markdown-it 解析出的 `.md` 内链；不解析原始 HTML `<a>`。
- 索引内存派生，不建 IDB 表；与标题索引共用一次 parse。
- 展示在阅读器正文末尾（`.md-body` 外），不放进顶栏/浮层/首页。
- 同一来源笔记合并为一条，显示来源路径 + 去重链接文本；不显示上下文摘录。
- 按来源路径字典序；无内容整块隐藏；标题带来源数量。
- 点击打开来源笔记，不跳到链接出现处。
- 做成设置开关，**默认开**；关闭 = 彻底跳过抽取与显示；保存后立即生效。
- 反向链接始终用 token 解析，与「检索用渲染器语义提取标题」开关互不改变对方行为。

## 测试缝

纯函数（哑值）：

- 内链抽取：相对路径、`/` 根路径、`../`、`.`、URL 编码（中文/空格）、`?query#anchor` 剥离、`.md` / `.MD`、`.markdown` 目标。
- 排除项：外部链接、资源、纯锚点、原始 HTML `<a>`、围栏代码/行内代码里的伪链接、自链。
- reference link 计入；链接文本取纯文本、空文本回退目标路径。
- 分组：同来源多链接合并、文本去重保序；按来源路径排序。
- 开关关：不产链接、反向链接索引为空。
- `buildIndex` 一次 parse 同时产出标题与链接；`betterHeadingExtract=false` 时标题仍为 regex 口径、链接仍可抽。

App 集成（stub fetch + 预置 IndexedDB；render `<App/>` 前先 `vi.mock('virtual:pwa-register/preact')`）：

- 预置 A（指向 B 两次，不同文本）、C（指向 B）；打开 B → 末尾出现「反向链接（2）」，A、C 按路径排序，A 的文本去重；点 A → 打开 A 并写入最近打开。
- 保存一篇笔记新增指向 B 的链接 → 回到 B，反向链接即时包含该来源。
- 设置关闭 → 当前笔记区块立即消失，重开仍不显示；重新开启 → 立即出现。
- 无引用笔记：不渲染区块。
- 现有搜索/阅读集成测试保持绿。

真机验收（iPhone 14 / iOS 16.1.1 Safari 主屏）：

- 打开一篇被其他笔记引用的笔记，正文末尾出现反向链接；来源数量、路径、链接文本正确。
- 点条目打开来源笔记，返回后 B 的阅读位置不丢。
- 设置关掉开关 → 区块消失；再打开 → 出现，均无需重开 App。
- 长正文、代码块、Mermaid/公式开关组合下区块位置与滚动正常。
- 离线时（镜像已在本地）反向链接照常显示。

## 涉及模块（实施时）

- `src/notes/backlinks.ts`（新，纯函数）：从 markdown-it token 流抽内链（复用 `classifyLink` / `resolveNotePath`）、按目标分组、合并/去重/排序。
- `src/search/index.ts`：把每篇的一次 parse 暴露给标题与链接共用（`buildIndex` 产 `IndexEntry` + 链接；保持 `extractHeadings` 公开 API 与现有单测可用）。
- `src/app.tsx`：`backlinksEnabled` 设置接线；反向链接索引用 `useMemo(files, 开关)` 派生；把当前笔记条目传给 `ReaderView`。
- `src/reader/ReaderView.tsx`：新增 `backlinks` prop；`fill()` 在 `.md-body` 后装配区块；样式进 shadow 的 `baseNoteCss`；点击走 `onOpenNote`。
- `src/settings/store.ts` / `SettingsView.tsx`：新设置字段、默认值、设置页开关与文案。
- `src/styles.css`（若需要外层安全区/间距）、`README.md`、`package.json`、`.scratch/ios-md-mirror/spec.md`。

## 未做（后续）

- 未链接提及（只提到标题文字，没有内链）。
- 出链列表（当前笔记指向了谁）。
- 首页/侧栏的引用聚合、引用次数徽标。
- 点击反向链接后跳到该链接在来源笔记中的出现位置。
- 反向链接索引的 IDB 持久化 / 增量维护。
- 链接图可视化、孤儿笔记视图。

## 验收

- `npm test`、`npm run typecheck`、`npm run verify:pwa` 全绿。
- 隐私自查：fixture 只用哑值（`me/fixtures`、`ghp_test_dummy` 等）；不提交任何真实 owner/repo/令牌。
- 兼容基线：iOS 16.1.1 Safari 主屏；不使用 Safari 17+ API。
- 性能：开关开启时启动解析量与原搜索索引同量级（一次 parse），不出现可感知的冷启动退化；关闭时不额外解析。
