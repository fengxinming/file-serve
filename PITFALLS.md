# lansrv 开发陷阱与已知问题记录

本文档记录在 lansrv 开发过程中实际踩过的坑、容易复发的陷阱，以及当前仍存在但已决定暂不处理的已知问题，供后续维护参考。

## 1. Fastify 插件与响应

| 陷阱 | 说明与处理 |
|---|---|
| `@fastify/compress` 与 `@fastify/static` 注册顺序 | 启用 `global: true`（自动压缩 hook）时，compress 必须先于 static 注册，否则静态/下载响应不会经过压缩 hook。 |
| `reply.compress(false)` 不是开关 | v9 中 `reply.compress(payload)` 是「压缩并发送」API，传 `false` 会把字符串 `"false"` 当作响应体。关闭开关应通过是否注册插件，或路由级 `compress: false` 实现。 |
| SSE 与全局压缩冲突 | `text/event-stream` 路由必须显式 `compress: false`，否则 global hook 会缓冲数据流导致群聊消息无法实时推送。 |
| `reply.download()` 不自动继承注册时的 root | 当前 `@fastify/static@10.1.3` 运行时不会使用插件注册时的 `root`（上游 PR #610 尚未合并），必须显式传 `{ root }`；否则 404。其 `SendOptions` 类型未声明 `root`，需用交叉类型而不是 `as any`。 |
| 绝对路径传给带 root 的 `reply.download` | `@fastify/send` 会把路径按 root 拼接，绝对路径会导致 404；应传相对 root 的路径。 |
| 直接写 `reply.raw` 丢响应头 | 手写流到 `reply.raw` 前必须先 `reply.hijack()`，否则 Fastify 不会 flush `reply.header()` 设置的响应头（批量 zip 的 `Content-Type`/`Content-Disposition` 曾整段丢失）。 |
| GET 路由自动生成 HEAD 路由 | Fastify 默认对每条 GET 自动注册同路径 HEAD 路由（不是多发请求，只在真的收到 HEAD 时命中）。参数化 GET 优先级高于通配符，曾导致 `HEAD /api/upload/:id` 被查询接口接管、缺少 `Upload-Offset`，tus 暂停/续传报 `invalid or missing offset value`。修复：查询路由加 `exposeHeadRoute: false`。一次性下载路由同理要关闭自动 HEAD，避免 HEAD 探测触发 `close` 把临时 zip 误删。 |

## 2. 路径安全与文件系统

| 陷阱 | 说明与处理 |
|---|---|
| `relative.startsWith('..')` 误杀 `..foo` | 合法文件名 `..foo` 会被误判为目录穿越。应只拦 `rel === '..'` 或 `rel.startsWith('..' + sep)`。 |
| 符号链接越界泄露 | root 内的符号链接可指向 root 之外。所有列表/下载/打包路径都需 `realpathSync` 后再次校验仍在 root 内；同时 root 自身也要 realpath（macOS 的 `/var` → `/private/var`），否则误判合法路径。 |
| 断链符号链接导致列表 500 | 目录遍历用 `statSync` 会因断链抛 `ENOENT`，一个坏链接就让整个列表 500。已改为 `lstatSync`，断链或越界的链接直接跳过。 |
| `archiver.directory` 与符号链接 | 实测目录打包不会跟随符号链接（只作为链接条目写入），不会把外部文件内容打进 zip，但解压后会出现指向外部的链接，属可接受行为。 |
| Windows 路径分隔符 | `path.relative` 在 Windows 返回 `\`，前端按 `/` 切分的代码会失效（macOS 无影响，跨平台需注意）。 |

## 3. 上传（tus 断点续传）

| 陷阱 | 说明与处理 |
|---|---|
| 并发数输入可冻结调度器 | `v-model.number` 可把并发数变成空/0/负数，`activeCount >= concurrency` 恒真导致排队任务永不启动。已用 computed 归一化到 1..20，输入框 `change` 时回写。 |
| `pump()` 只启动一个任务 | 旧实现启动一个就 return，并发数再多实际也串行。已改为循环填满并发上限。 |
| 队列语义 | 只有「全部上传」会把任务标为 `queued`，完成后才自动补位；单个点击上传的完成/失败、手动暂停/取消都不会拉起其它 waiting 任务。暂停时清除 `queued`，已入队但被并发挡下的 paused 任务会在空出额度后自动续传。 |
| 重试创建新会话 | `new tus.Upload` 再 `start()` 会重新 POST 创建新上传会话，从头上传且旧分片残留在 `.uploads`。已改为复用已有实例（保留 `url`，tus 自己 HEAD 续传）；只有从未创建过实例的任务才新建。 |
| `abort()` 回调语义 | 无参 `abort()` 不会触发 `onError`，暂停/取消不会双扣 `activeCount`；带参 `abort(true)` 会异步发 DELETE 请求，在返回前任务仍可点按钮，极端快速连点可能多扣一次（用户明确不做防连点保护）。 |
| 模块级 tus 单例被覆盖 | `let tusServer` 在模块顶层时，同进程创建多个 Fastify 实例会互相覆盖（A 实例上传被 B 的 tus 处理、写进别人的 root）。已下沉为 `setupUploadRoutes` 闭包内的实例常量；单实例部署下行为无变化。 |
| FileStore 构造函数的异步 mkdir 抛未捕获异常 | `@tus/file-store` 的 `FileStore` 构造时 fire-and-forget 调 `checkOrCreateDirectory()`，回调里对非 EEXIST 错误直接 `throw`（库源码自己的 TODO，最新 2.1.4 仍未修复）。测试里若每个用例 `createServer`（含上传路由）后立刻 `rmSync(root)`，线程池繁忙时该回调在删目录后才执行，抛 `ENOENT: mkdir .../.uploads`，Vitest 报 Unhandled Errors（断言全过但退出非 0）。属上游库缺陷，不改产品代码：`chat.test.ts` 改为直接用 `Fastify()` + `setupChatRoutes`（群聊不落盘，不构造 FileStore），从源头避开该竞态。 |

## 4. 批量下载（两阶段临时 zip）

| 陷阱 | 说明与处理 |
|---|---|
| 同步流式 zip 丢响应头 | 见第 1 节 `reply.hijack()`。此外前端 `response.blob()` 会把整个 zip 读进页面内存，手机批量下载大目录可能 OOM；`a.click()` 后立刻 `revokeObjectURL` 可能让 iOS Safari 下载失败。 |
| 现行方案 | `POST /api/download-batch` 将 zip 写入 `.zips/<uuid>.zip`，返回一次性地址；`GET /api/download-batch/:id` 走 `reply.download` 发送 `files.zip`，响应 `close` 时立即删除临时文件并移除地址；启动时清空 `.zips`；10 分钟 TTL 兜底（`zipTtlMs` 可覆盖）；GET 路由 `exposeHeadRoute: false`。前端用 `<a target="_blank" rel="noopener">` 打开地址，打包期间禁用按钮。 |
| `finish` ≠ 客户端下载完成 | `res.on('finish')` 只代表服务端写进内核缓冲；客户端中途取消也可能已 `finish`。用 `close` 事件（`writableFinished` 为真表示正常结束，否则提前断开）作为清理时机时，两者都会删文件，符合「不管是否完整下完，连接断了就删」的设计。 |
| 一次性链接的取舍 | 取消、断网、刷新重试后同一地址会 404，不支持断点续传；需要重新点击批量下载生成新 zip。这是有意的设计取舍。 |
| TTL 与超长下载的竞态（已知边缘） | 若单次下载耗时超过 10 分钟，TTL 定时器可能在下载中触发删除。Unix/macOS 下已打开 fd 仍可继续读取，不影响下载；Windows 下删除打开中的文件会失败（被 catch 吞掉）且映射已删，文件会残留到下次启动清空 `.zips`。个人局域网场景概率极低。 |
| `.zips` 位于 root 下（已知边缘） | 常规列表会跳过 `.` 开头目录，界面看不到 `.zips`；但手工请求 `dir=.zips` 可列出临时 zip，`/api/download/.zips/<uuid>.zip` 也能访问（UUID 不可猜、局域网自用；已有的 `.uploads` 同理）。如需彻底隔离可将 zipDir 移出 root。 |
| 启动清理与多实例 | `setupFileRoutes` 注册时会 `rmSync(zipDir)` 并重建：`zipDir` 必须是专用目录，不能误传 root；同进程多个实例共用同一 root 时会互清 `.zips`（当前定位单进程单实例，可忽略）。 |
| 空内容批量打包 | 选择项全部非法/不存在时，仍会生成空 zip 并返回地址（沿用改造前语义）。 |
| `.gitignore` 忽略 `.zips` | 运行时会在数据根目录生成 `.zips` 临时目录；`.gitignore` 已补充 `.zips`（原「缺少 `.zips/`」的记录已解决）。 |

## 5. 前端与主题

| 陷阱 | 说明与处理 |
|---|---|
| 错误色误用主色 | 错误文案/顶部错误条曾使用 `--fs-primary`（Vant 蓝），语义错误。`style.css` 已拆分 `--fs-danger` / `--fs-danger-light`，错误状态统一用 Vant 危险红 `#ee0a24`，仅「已完成」用绿色 `#26bf26`。 |
| 主题色统一 | 主色直接复用 Vant CSS 变量 `--van-primary-color`（默认 `#1989fa`），不再硬编码覆盖。 |
| dev 模式不显示当前 IP | `vite-plugin-view` 在构建期渲染模板，拿不到请求上下文；生产环境由 `createServer` 的 `/` 路由传入 `clientIp`。用户计划自行增强插件支持请求级动态模板参数。 |
| Vant 函数式弹窗没有样式 | `showConfirmDialog`（Dialog）、`showToast`（Toast）通过显式 `import { ... } from 'vant'` 引入时会绕过 `AutoImport` + `VantResolver`，样式副作用 `vant/es/{dialog,toast}/style/index` 不会注入，产物 CSS 里没有 `.van-dialog` / `.van-toast`，弹窗退化成浏览器默认按钮样式。修复：删掉显式 import，交给 `VantResolver` 自动导入并注入样式。 |
| `types/auto-imports.d.ts` 需随代码提交 | 该文件由 `AutoImport` 在 `vite build` 时重新生成；`build:web` 先跑 `vue-tsc -b`，若声明文件仍是旧的空文件会直接报 `Cannot find name 'showConfirmDialog'`。改动自动导入的 API 后必须提交重新生成的声明文件，否则新克隆仓库首次构建失败。 |
| van-popup 默认遮罩可关闭 | `van-popup` 默认 `close-on-click-overlay=true`，点遮罩会直接 `close()` 绕过业务确认框；已在 `UploadPanel`、`ChatPanel` 统一显式 `:close-on-click-overlay="false"`，关闭只走头部 ✕ 的确认逻辑。 |
| 移动端从系统选择器返回后误触关闭 | 安卓系统图片/文件选择器右上角「确定」返回时，浏览器会在同一屏幕坐标补发一次 click；上传面板的 ✕ 恰好在右上角，导致选完文件回来面板直接关闭。全屏抽屉也使得遮罩点击回调实际不可达，`onOverlayClick` 已删除；如需彻底防误触，可再加「选择器返回后短暂忽略关闭点击」的守卫。 |

## 6. 已知遗留（明确暂不处理或待办）

| 项 | 说明 |
|---|---|
| 群聊消息 id 冲突（已修复） | 群聊仅存内存，服务重启后服务端 id 从 1 重新编号，客户端旧消息可能与新消息撞 id 被顶掉。现已由服务端实例级 `epoch` 解决：历史接口返回 `{ epoch, messages }`、SSE 推送 `{ epoch, message }`，客户端发现 epoch 变化即清空旧列表并重拉历史。 |
| 快速点击竞态 | 取消上传的 `abort(true)` 网络窗口内再点暂停可能多扣一次 `activeCount`；用户明确不做防连点。 |
| 批量下载无数量/体积上限 | 选择大量文件或超大目录一次性打包可能占满磁盘/耗时很长；按用户决定不改（B6），另有 B10 同样不改。 |
| 多实例共享 root | 文件路由的 `.zips`、上传的 `.uploads` 都位于 root 下；单进程单实例定位下无影响。 |
| 格式检查未纳入 CI | `npm run format:check` 当前报告约 21 个文件未按 oxfmt 格式化；CI 不执行 format check，不阻塞发布，需要时跑 `npm run format`。 |

## 7. 验证方式（改动后建议执行）

1. 全量测试：`npx vitest run`（当前 107/107 通过）。
2. 类型检查：`npx vue-tsc -b`。
3. 改动文件 lint：`npx oxlint`（当前 0 警告 0 错误，以项目 `.oxlintrc.json` 为准）。
4. 批量下载真实链路：启动服务后 `POST /api/download-batch` 拿地址 → `HEAD` 应 404 且不删文件 → `GET` 返回 `application/zip` + `attachment; filename=files.zip` → 响应结束后 `.zips` 中对应文件消失 → 再次 GET 返回 404。
5. 函数式弹窗样式：构建后确认 `dist/app/assets/*.css` 含 `.van-dialog` 与 `.van-toast` 规则。
