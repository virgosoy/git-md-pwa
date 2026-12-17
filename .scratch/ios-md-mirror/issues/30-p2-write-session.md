Status: implemented
Type: task
Note: 本地 refactor/30-write-session 实施（2026-12-17），尚未 push；部署后补 Deployed。

# 30 · P2 回写会话：把 App 内联的回写编排收成深模块（含写权限门控）

目标：把 `src/app.tsx` 里内联的回写编排（草稿优先、EOL 还原、提交、409/422→GET→冲突、覆盖/放弃、镜像回填、新建）收进一个「回写会话」深模块，并把写权限门控与 `settings → client/repo` 构造收成唯一所有者。行为与票 26/27/28 一致，只有一处有意修复：写入缝真正检查 `writeBackEnabled`，不再只靠 UI 守卫。不改变 ADR-0005 的任何约束。

**范围**：01 回写生命周期（编辑器正文、草稿、冲突、保存/覆盖/放弃、新建、镜像回填）+ 02 写权限门控与 client 构造。不做 03 note session（`current` 与镜像读取仍归 App）、UI 改版、新功能、删除/重命名/附件上传、离线排队、行级 diff。

## 完成定义

### 模块与文件

- 新增 `src/write/session.ts`：有状态核心，持有一次编辑的会话状态；暴露命令与快照。
- 新增 `src/write/useWriteSession.ts`：Preact hook 适配，App 用 hook 消费。
- 新增 `src/write/access.ts`：
  - `githubTarget(settings)`：要求 owner/repo（token 可空），供同步与资源复用；
  - `writeTarget(settings)`：在 `githubTarget` 之上要求 `writeBackEnabled` + token，供回写 UI 与命令；
  - App 用 `writeTarget != null` 统一 `writeUi` 与写入缝门控；三处 client 构造收成一处。
- 新增 `src/write/messages.ts`：outcome → 中文文案的纯映射；模块内不出现中文。
- 保留：`src/write/draft.ts`（IDB 草稿适配器）、`src/write/errors.ts`（只产出 kind）、`src/lib/eol.ts`、`src/write/newNote.ts`（纯路径解析与 `buildCreateMessage`）。
- 删除 `src/write/submit.ts`：`buildCommitMessage` 收进 `session.ts`；`buildCreateMessage` 留在 `newNote.ts`。

### 命令面

- `open({ path, content, sha })`：开始会话。App 先 `getFile` + `status === 'ok'`（未镜像提示留在 App）；核心负责 `MAX_EDIT_BYTES`、丢 BOM、检测 EOL、LF 化、加载草稿、计算 `baseContent`（草稿 sha 与文件 sha 不同则为 null）。outcome：`opened | too-large`。已有会话时再 `open` 视为编程错误。
- `setContent(text)`：更新正文并防抖落草稿。
- `flush()`：立即落草稿；outcome：`flushed | failed`。
- `save()`：脏检查 → 草稿优先 → 提交 → 冲突/回填；outcome 含 `saved | unchanged | busy | network | auth | forbidden | too-large | conflict | api`。
- `overwrite()`：用冲突快照里的 `remoteSha` 覆盖远端；远端已删除则重建（不带 sha）。
- `acceptRemote()`：把远端版本写回镜像并结束会话（用于冲突 `changed`）。
- `discard()`：删除草稿并结束会话（用于编辑器丢弃、冲突 `deleted`）。
- `close()`：落草稿并结束会话；草稿写失败返回 `draft-failed` 且保持会话打开。
- `createNote(path)`：独立命令，不自动开始会话。核心先查本机镜像 → `exists`，再 PUT（不带 sha）；409/422 → GET 远端 → `exists`；成功后回填镜像并返回 `{ kind: 'created', sha }`。

### 冲突判定（保持票 26/27 语义）

- 409/422 先 GET 远端：远端 sha 与 `baseSha` 相同 → 非冲突（按校验错误返回 `api` + detail，不打开冲突面板）；不同 → `conflict(changed)` 快照（含 `remoteSha` / `remoteContent`）；404 → `conflict(deleted)`；其他读取失败 → 失败 outcome 且草稿保留。
- `overwrite()` 用 `remoteSha` 作为上传前置条件；`deleted` 时不带 sha 重建。
- `acceptRemote()` 成功后把远端内容/sha 写回镜像并结束会话；`discard()` 删除草稿并结束会话。

### 快照与所有权

- hook 暴露 `session: { path, content, baseSha, eol, dirty, saving, conflict } | null` 加 actions。
- `conflict: { kind, remoteSha, remoteContent, busy, error }`。
- outcome 类型：共享 `WriteFailure`（`network | auth | forbidden | not-found | too-large | conflict | api`）+ 每命令成功 kind（`saved | unchanged | busy | flushed | closed | created | exists | accepted | discarded | draft-failed`）；`conflict` 携带冲突快照；重入返回 `busy`。
- 核心拥有 500ms 草稿防抖与 flush 语义；App 只把 `visibilitychange` / `pagehide` 事件接到 `flush()`；重入守卫（saving / conflict / newNote）归核心。
- 核心调用 `upsertFile` 回填镜像；App 从 outcome 更新 `current`、刷新列表/草稿标记；核心不设置全局 notice。
- App 仍拥有 `current`、`notice`、冲突面板、新建弹层与列表刷新。

### 新建流程

- App 用 `newNote.ts` 的 `resolveNoteTarget` 做预览与校验（错误留在弹层），把最终 `path` 传给 `createNote(path)`。
- 目录就是带斜杠的 path，不额外输入；`createNote` 成功后 App 调用 `open({ path, content: '', sha })` 并设置 `current`。
- 本地镜像已有同 path → `exists`，不发请求；远端 409/422 → GET 确认存在 → `exists`；不覆盖、不自动改名。

### 有意行为变化

- 写入缝真正检查 `writeBackEnabled`：当前 `currentWriteTarget()` 不检查、只在 UI 守卫；本次修复为写命令/`writeTarget` 统一拒绝。其余行为保持不变（草稿优先、EOL 还原、409/422→GET、覆盖/放弃、回填响应 sha、1MB 上限、空文件先创建、目录随首篇文件）。

### 流程与 commit

- 分支 `refactor/30-write-session`。
- 每步测试绿：characterization（只加/锁测试）→ 02 access → 会话骨架（open/setContent/flush/close + 草稿加载/落库）→ save → 冲突三命令 → createNote → 收尾（删除 `submit.ts` 与 App 旧函数/refs）。
- 不新增 ADR（ADR-0005 已规范行为，模块缝写进本票）。

## 事实依据（2026-12-16 核对）

- `src/app.tsx` 1124 行；回写编排约 409 行（423-831，含新建 478-573）；22 useState / 17 useRef / 6 useEffect / 5 useMemo。
- `src/write/submit.ts` 60 行，两个 `putFile` 包装；`submit.test.ts` 5 个用例（提交说明 / payload / 新建 / 两个超时）。
- `currentWriteTarget()` 检查 token/owner/repo 但不检查 `writeBackEnabled`；`writeUi` 与 `openEditor` 各自检查。
- `settings → client` 构造三处：`assetLoader`（258）、`runSyncTask`（359）、`currentWriteTarget`（473）。
- `isConfigured` 只要求 owner/repo；`AppSettings` 13 个字段。
- `fake-indexeddb/auto` 已在 `src/test/setup.ts`；IDB 相关核心测试可无 DOM 运行。

## 决策（2026-11-30 ~ 2026-12-16 与用户确认）

- 本次只做 01 回写生命周期；03 留到下一票；02 同批、独立 commit。
- 有状态核心 + Preact hook；核心拥有 editor / draft / conflict / busy。
- typed outcome；预期失败不抛异常；共享 `WriteFailure`；`busy` 可测。
- 先 characterization 再按命令切片，每步绿。
- 新建进同模块（独立 `createNote`）；`newNote.ts` 纯解析保留。
- 保留 `draft.ts` / `errors.ts` / `eol.ts` / `newNote.ts`；删除 `submit.ts`。
- 术语「回写会话」，补 `GLOSSARY.md`。
- 核心拥有防抖、flush、重入守卫；App 只接 DOM 生命周期。
- 语义 outcome，中文在 `messages.ts`；`errors.ts` 只产出 kind。
- 核心写镜像；App 更新 `current` 与列表。
- `open` 由 App 做读取侧前置检查；核心只返回 `opened | too-large`。
- `createNote` 由 App 解析最终 path；核心只创建 + 冲突确认 + 回填，不自动开会话。
- 测试缝：`session` / `access` / `messages` 新增；`app.write` / `app.new-note` 原样保留；`submit.test.ts` 迁入 session 后删除。

## 测试缝

无 DOM 核心（fake-indexeddb + fake client + fake timers）：

- `session.test.ts`：open（草稿同 sha / 旧 sha、too-large）、setContent + 防抖 + flush、save（saved / unchanged / busy / network / 超时 / too-large / auth / forbidden / conflict changed / conflict deleted）、overwrite、acceptRemote、discard、close 草稿失败、createNote（created / exists / 远端冲突）、重入。
- `access.test.ts`：`githubTarget` / `writeTarget` 真假值表（owner/repo 缺、`writeBackEnabled` 关、token 空、全有）。
- `messages.test.ts`：outcome → 文案映射。

App 集成（原样保留，先绿再动）：

- `app.write.test.tsx` / `app.new-note.test.tsx` 作为 characterization 与 e2e 锁；render `<App/>` 前 `vi.mock('virtual:pwa-register/preact')`。
- hook 不单测，交给 App 集成覆盖。

迁移：

- `submit.test.ts` 5 个用例迁进 `session.test.ts` 后删除；`draft.test.ts` / `newNote.test.ts` 保留；`errors.test.ts` 留 kind 断言，message 断言迁到 `messages.test.ts`。

## 涉及模块（实施时）

- 新增：`src/write/session.ts`、`src/write/useWriteSession.ts`、`src/write/access.ts`、`src/write/messages.ts` 及对应测试。
- 修改：`src/app.tsx`（删除 17 个回写函数与 `draftTimer` / `savingRef` / `conflictBusyRef` / `newNoteBusyRef`；接 hook/access/messages）、`src/write/errors.ts`（只留 kind）、`src/write/submit.ts`（删除）。
- 文档：`GLOSSARY.md`（开票已补「回写会话」）、`spec.md`（开票已排入队列）、实施后同步 `CLAUDE.md` 的 `src/write` 架构段。
- 不新增 IDB 表、不改 `src/idb.ts` schema。

## 未做（后续）

- 03 note session：`current` + 镜像读取与编辑状态的四份副本统一（下一票）。
- UI 改版、删除/重命名/移动、附件上传、离线排队、行级 diff。
- 新建目录、新建笔记的既有行为变更（本次保持票 27/28 行为）。

## 验收

- `npm run typecheck`、`npm test`、`npm run build` 全绿。
- `app.write.test.tsx` / `app.new-note.test.tsx` 原样通过（无行为回归）。
- App 中回写编排函数与四个 ref 删除；`submit.ts` 删除；`src/app.tsx` 只保留接线与渲染。
- 新增 `session` / `access` / `messages` 测试全绿；`writeBackEnabled=false` 时写命令被拒（新增测试）。
- 隐私自查：fixture 只用哑值（`me/fixtures`、`ghp_test_dummy` 等）；不提交真实 owner/repo/令牌。
- 兼容基线：iOS 16.1.1 Safari 主屏；不使用 Safari 17+ API。
- iOS 真机验收（实施后手验）：后台/关闭页面草稿 flush；冲突覆盖/放弃；新建笔记/目录；关闭回写后无入口且写缝拒绝。
