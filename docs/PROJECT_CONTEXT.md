# 月下集代码与 Hermes 接入说明

代码地图于 2026-12-31 更新。本文涵盖月下集网站及其 Hermes 接口、Skill、下载和归档链路。外部主机的独立环境由主机侧维护。后文按日期保留历史联调记录。

## 1. 仓库与上线

- 应用位于 [KONEWS/yuxiaji](https://github.com/KONEWS/yuxiaji) 仓库根目录。生产分支是 `master`。检查 `git status` 和差异后再开始编辑，避免覆盖其他会话的修改。
- 生产部署按 [GitHub 与 Cloudflare](GITHUB_CLOUDFLARE.md) 执行。用同一轮 Actions 的测试、发布记录和在线回读核对生产版本。`dist/`、`node_modules/`、`.wrangler/`、`.sites-runtime/` 均为本地运行或构建目录。
- [维护清单](BACKLOG.md)记录恢复与安全维护的完成情况、测试边界，以及下一次需要评估的事项。
- 现行外部环境名为 Hermes。接口返回的 `source` 和 `managedBy` 保留 `"openclaw"`，旧字段名和脚本路径保持兼容。调用者身份由服务端认证决定。

## 2. 应用架构

浏览器组件 → `app/lib/client/` 的同源请求 → Worker 路由保护 → App Router API → 业务模块 → D1、R2 或外部目录。

Hermes 主机 → `Authorization: Bearer …` → `/api/agent/*` → Agent 认证与权限检查 → 幂等审计 → 媒体、设备和图片存储。

- `package.json` 锁定 React 19.3.1、Next 16.5.3、Vinext 1.4.9、Vite 8.4.6、Drizzle ORM 0.45.4、Wrangler 4.177.0 和 Miniflare 5.20261217.1。Node 限定为 `>=22.24.0 <23`，CI 验证和部署都读根目录的 `.nvmrc`。
- 开发和构建均通过 Vite 加载 Vinext 与 Cloudflare 插件。`scripts/build-verified.mjs` 使用当前 Node 运行本地 Vite，保持临时文件和工具缓存位于项目内。
- `vite.config.ts` 将 Vinext 与 Cloudflare Vite plugin 组合，并把开发 Worker 入口指定为 `worker/index.ts`。
- `worker/index.ts` 保留登录、强制改密、CSRF 和 Agent 路径隔离。`worker/gallery-request.ts` 对声明长度和实收字节执行相同的 21 MiB 限制。`worker/response-headers.ts` 负责安全响应头及 MCP 的专用响应头边界。
- `wrangler.jsonc`：Worker 名 `tsuki-anime-rebuild`，入口 `dist/server/index.js`，静态资源 `dist/client`；D1 绑定 `DB`（数据库 `yuexiaji-db`）、R2 绑定 `BUCKET`（桶 `yuexiaji-assets`）、Images 绑定 `IMAGES`。
- `db/index.ts` 直接从 `cloudflare:workers` 取绑定，再创建 Drizzle D1 客户端。依赖 Worker 运行时的模块不能随意放到普通 Node 测试中执行。
- `.openai/hosting.json` 也保留了 Sites 项目关联。配置存在不证明 Sites 或 Cloudflare 线上目前运行的就是本地 HEAD。

## 3. 页面与功能入口

| 功能 | 主要文件 |
| --- | --- |
| 首页与导航 | `app/page.tsx`、`app/components/tracker/home/` 的 `tracker-header.tsx`、`tracker-dialogs.tsx`、`use-library-navigation.ts` |
| 读取、偏好和写入 | `home/use-library-data.ts`、`home/use-preferences.ts`、`home/use-media-writes.ts`、`home/use-media-deletion.ts`、`app/lib/client/media-save-queue.ts` |
| 搜索与筛选 | `home/use-media-filters.ts`、`home/use-device-filters.ts`、`app/lib/collection-number.ts`、`app/lib/library-filters.ts` |
| 整体外观和主题 | `app/globals.css`、`app/yuehua*.css`、`app/ziye.css`、`app/preferences.css`、`app/layout.tsx` |
| 媒体网格、列表和统计 | `app/components/tracker/media-library.tsx`、`library/`、`collection-summary.tsx`、`organize-media.tsx` |
| 画廊图片墙、大图与详情 | `app/components/tracker/gallery-grid.tsx`、`gallery-viewer.tsx`、`app/lib/gallery-layout.ts`、`app/gallery.css` |
| 添加、详情、画廊图片与存储关联 | `app/components/tracker/dialogs/` 的 `add-modal.tsx`、`detail-drawer.tsx`、`detail-reader.tsx`、`use-add-form.ts`、`use-detail-editor.ts` 和 `storage-links.tsx` |
| 放送预览与日历 | `library/weekly-calendar.tsx`、`dialogs/calendar-modal.tsx` 共用 `common.tsx` 的 `CalendarPoster` 和 `app/lib/calendar-tracking.ts` 的 `calendarEntries` |
| 设备库/设备编辑/凭证 | `app/components/tracker/device-library.tsx`、`device-modals.tsx` |
| 外观设置、同步、连通性 | `app/components/tracker/settings-modal.tsx`、`app/components/tracker/integration-modals.tsx` |
| 登录与安全 | `app/login/page.tsx`、`app/components/security-panel.tsx`、`app/components/security/` 下的双重验证、登录会话与凭据组件 |
| Bangumi 账户与资料刷新 | `app/components/security/integration-cards.tsx`、`app/components/security/use-integrations.ts`、`home/use-sync-dialog.ts`、`app/lib/client/refresh-bangumi.ts` |
| 备份与恢复 | `app/components/backup-panel.tsx`、`app/components/backup/`、`app/lib/client/backup-upload.ts`、`app/lib/backup-archive.ts` 和 `app/lib/backup/` |
| 服务端媒体与藏品 | `app/lib/media-subject.ts`、`media-tags.ts`、`browser-media-store.ts`、`device-record.ts` |
| 前端类型、枚举和规范化 | `app/lib/tracker-types.ts`、`constants.ts`、`tracker-data.ts` |
| Agent 画廊上传、WebP 校验与入库 | `app/api/agent/gallery/upload/route.ts`、`app/lib/gallery-upload-input.ts`、`gallery-webp.ts`、`gallery-upload-storage.ts`、`gallery-upload-attachment.ts` |
| ChatGPT、Claude 及桌面 MCP 内容连接、OAuth 与撤销 | `app/lib/mcp-server.ts`、`mcp-rpc.ts`、`mcp-dispatch.ts`、`mcp-content-tools.ts`、`mcp-tool-validation.ts`、`mcp-tool-results.ts`、`mcp-oauth.ts`、`docs/CHATGPT_CONTENT_PLUGIN.md` |
| ChatGPT 音乐封面附图上传 | `app/lib/mcp-file-image.ts`、`mcp-music-cover.ts`；经 OAuth 内部调用，未增加公开 Agent 入口 |
表中的 `home/`、`library/`、`dialogs/` 相对于 `app/components/tracker/`。新增和编辑分别使用 `app/lib/client/media-draft.ts` 和 `app/lib/client/detail-record.ts` 构造记录。路由直接调用共享业务模块，浏览器、Agent 与备份模块无需相互导入路由文件。MCP 工具白名单和权限校验仍在 `mcp-content-tools.ts`。

媒体类型：`anime`、`movie`、`tv`、`game`、`light_novel`、`manga`、`music`、`visual`、`video`。`book`/`novel` 在部分 API 中归一为 `light_novel`。`Anime` 是历史类型名，实际承载多种媒体。`visual` 表示画廊。

收藏状态：`watching`、`wish`、`finished`、`library`、`dropped`。前六类有收藏进度；音乐、画廊、视频作为独立资产展示。画廊最多 60 张展示图片，媒体最多 12 个存储关联。

首页编号由 `app/lib/collection-number.ts` 统一格式化和解析。九类媒体的 `#123` 对应 `user_subjects.id`，藏品的 `#D123` 对应 `user_devices.id`。音乐使用固定编号，画廊按作品编号，图片组内位置单独显示。日历新追更的本地临时 ID 为负数，服务端确认后才显示编号。无需迁移、补写记录或修改缓存结构。

归档核对使用 `app/lib/archive-review.ts`。音乐独立于其他媒体的来源、PID 和图片匹配。导入时在 `metadata.identifiers` 中写入字符串字段 `audioFileSha256`（文件原始字节）、`audioPcmSha256`（按原采样率和声道解码为交错的有符号 32 位小端 PCM）、`audioSampleRate`（Hz）和 `audioChannels`。完整文件散列相同即可提示。按 PCM 比对还要求采样率、声道数、完整曲名与专辑相同，保留版本后缀。仅使用 64 位十六进制 SHA-256，归档清单摘要不能替代音频摘要。来源为 `local`、具备文件 SHA-256 和已验证本地路径的音乐无需另填外链。导出核对结果时不含指纹和文件路径。

完整编号在已加载的相应库中精确查找，临时越过分类、状态、合集、标签、评分等筛选。纯数字在当前库优先匹配完整 ID，保留原有范围内的标题、标签、Pixiv PID 等文字匹配，去重后再分页。清除搜索恢复原先的库与筛选。添加弹窗的外部目录搜索独立处理。

画廊与视频共用 `SubtypeModal`。`app/lib/constants.ts` 统一校验子分类 ID 和名称，分别保留两种保存规则。画廊在内置分类上覆盖名称，视频使用已保存的顺序和删除结果，空配置恢复默认值。

画廊仅显示图片墙，按图片分页，不再读取旧布局偏好。无图条目保留编辑入口，连续看图跳过无图条目。详情跟随当前图片切换，组内缩略图可跨分页跳转。选择任一图片按作品 ID 选中整组，批量删除仍作用于整件作品。全部媒体混排仍使用通用卡片。画廊不显示或编辑个人评分与外部评分，图片墙只按添加顺序或标题排序，不受其他分类最低分影响。网页和 Agent 媒体接口忽略画廊评分字段，常规读写不返回这两个字段，保留数据库的历史值。MCP 工具会拒绝对画廊评分。

大图浏览器在详情区域内嵌作品编辑器，跟随月华、紫夜主题。画廊允许预取时会提前加载编辑组件，打开大图时固定组件，避免迟到的加载结果覆盖草稿。DetailDrawer 直接显示已有资料，`app/lib/gallery-edit.ts` 在后台核对作品 ID、媒体类型及版本。核对超时（12 秒）或失败可原地重试。核对通过才能保存、删除、管理图片及存储关联。保存仍带原版本，遇到 `media_conflict` 后保留表单并要求重新核对。

存储关联独立保存，变更时作品版本号可能不变。核对通过后，存储编辑区以本次详情返回的关联为准，作品草稿保持原样。取消编辑返回详情，右上角关闭整个大图，两者都检查未保存的修改、待添加的图片地址、独立存储编辑和进行中的写入。关闭会中止核对。保存后只更新当前组，按图片地址恢复所选图片。画廊新增与编辑不提供封面定位。媒体表没有独立创建时间，「最新添加」和「最早添加」按 user_subjects 自增 ID 排序，避免编辑资料改变入库顺序。

主页面从同一会话的 IndexedDB 恢复媒体、偏好、设备和放送计划，同时请求版本。版本一致时复用，变化时按组并行下载，服务端成功响应具有最终优先级。偏好以约 450ms 防抖保存，媒体保存按本地条目排队并映射服务端 ID。排查“保存后回退”“刷新才显示”“Agent 写了但页面没变”时，需要同时检查服务端结果、页面内存及缓存；当前未发现媒体自动轮询或针对 Hermes 的实时推送。

`MediaSaveQueue` 按条目串行写入。新建请求保留幂等键，正式编号回执与临时编号使用同一队列。失败的部分修改保留至确认成功，详情草稿按打开时的版本检查冲突。删除先等待该条目的在途写入。缓存只写入已确认的快照，浏览器预览和 `/api/state` 偏好不能覆盖媒体表。

## 4. 数据模型

数据库定义在 `db/schema.ts`。SQL 迁移位于 `drizzle/`，当前从 `0000` 至 `0041`。

| 表 | 用途 |
| --- | --- |
| `user_state` | 合集与排序偏好、分类名称、同步字段开关、头像、颜色、字体、背景版本、背景构图等 |
| `user_subjects` | 媒体主记录、外部来源、进度/评分/标签及 JSON metadata |
| `user_subject_images` | 画廊多图、排序、封面标记、图片 hash；关联媒体表 |
| `media_storage_links` | 媒体的一对多网盘/归档地址，关联媒体表 |
| `user_devices` | 藏品、价格、购买日期、照片/凭证、封面位置与缩放 |
| `agent_operations` | Agent 操作幂等、响应审计与新增上传统计 |
| `admin_account`、`admin_sessions`、`admin_auth_logs` | 单管理员账户、会话及认证日志 |
| `bangumi_account` | Bangumi 账号绑定和加密 Access Token |
| `external_service_credentials` | 外部集成加密凭据 |
| `anime_airing_schedule` | 放送计划与自定义计划 |
| `mcp_oauth_clients`、`mcp_oauth_grants`、`mcp_oauth_codes`、`mcp_oauth_tokens` | ChatGPT 内容连接、权限、一次性授权码与哈希令牌 |

`user_state.anime_json` 是历史兼容字段，当前 `/api/state` 不从中读写媒体；创建偏好行时仅写 `[]` 以满足 NOT NULL。`user_subjects.thumbnail` 保留兼容画廊主封面，多图以图片表为准。

封面构图支持 25% 到 500% 缩放。媒体将 `coverOffsetX` 和 `coverOffsetY` 存入 metadata。藏品通过迁移 `0027_cover_offsets.sql` 在 `user_devices` 增加 `cover_offset_x` 和 `cover_offset_y` 两个 REAL 字段，默认值为 0。已有焦点与缩放继续生效。平移按每个轴的封面框尺寸与缩放后图片尺寸中的较大者计算，范围为 −50% 到 50%，保留两位小数。

`media_storage_links` 已增加 `state/operationKey/objectCount/totalBytes/manifestSha256/verifiedAt`（迁移 `0024_salty_nightshade.sql`）；本轮已应用生产 D1 迁移并部署对应 Worker。SQL `0023_classy_jetstream.sql` 包含每条媒体最多 12 个链接的触发器与主存储唯一索引。更改 schema 时不能忽略这些数据库层约束。

迁移 `0035_storage_archive_uniqueness.sql` 为同一用户、媒体和提供方添加两条局部唯一索引。非空归档操作键唯一，路径和分享链接均非空时二者组合唯一。`storage-link-conflicts.ts` 共用检查条件与冲突码。ZIP 与旧 JSON 预检统一比较规范化后的网盘名、路径和网址，保留原始备份字段和校验指纹。旧包非字符串背景图及非图片字段缺图在上传和预览时提示，实际图片字段缺图仍会中止导入。详见[旧备份兼容](BACKUPS.md#旧备份中的重复存储关联)。

迁移 `0036_receipt_redact_index.sql` 为 `agent_operations` 增加部分覆盖索引。每五分钟，`app/lib/deletion-snapshot.ts` 的 `expireReceipts` 在同一 D1 批次内读取删除快照并缩减过期回执。两条语句共用 `app/lib/receipt-expiry.ts` 中的查询，按到期时间、ID 顺序选取最多 100 条。修改清理条件时需同步核对索引、[发布检查](GITHUB_CLOUDFLARE.md#0036-回执清理索引)和 `tests/receipt-redact-index.test.mjs`。

迁移 `0037_import_upload_lookups.sql` 为存储关联的媒体编号、上传回执中的原图哈希、当前封面和画廊查重字段增加索引。`app/lib/duplicate-lookups.ts` 为上传和画廊新建提供查询，`app/lib/upload-duplicates.ts` 保留目标优先与 R2 存在性验证，`app/lib/agent-media-assets.ts` 保留来源检查顺序与旧元数据的精确解析。恢复封面查询依赖 0028 的 `restored_cover_hash_lookup`。更改筛选条件或 JSON 表达式时，同时检查 [0037 发布说明](GITHUB_CLOUDFLARE.md#0037-批量导入和上传查重)和 `tests/import-upload-reads.test.mjs`。

`getCurrentUser()` 当前忽略 Request，只返回 Worker 的 `DEFAULT_USER_ID` 或默认 `owner`。浏览器和三个 Agent 都通过此规则使用同一单用户数据域；管理员用户名、Nova/Hikari/Codex 名字和媒体外部 ID 都不是 user key。

## 5. 浏览器 API 与外部来源

「设置 → 账号与数据 → Agent 上传统计」按需调用 `GET /api/upload-usage`。仅管理员 Session 可读，服务端从 `getCurrentUser()` 获取属主。返回当月、提醒值、四个固定身份的汇总和总计，不返回操作明细或凭据。读取失败返回 503，页面提供重试，不把故障显示成零用量。

`app/lib/upload-usage.ts` 按北京时间自然月聚合已确认的新增图片。迁移 `0034_agent_upload_usage.sql` 新增三个可空字段和只索引已确认行的属主、确认时间索引。`agent-operations.ts` 在同一条条件更新中完成成功回执和统计。画廊按最终采用的新文件对计 1 张，MCP 音乐封面按转换后的字节数计 1 张、预览 0 字节。重放、去重复用、原位修复、失败及并发未采用的临时对象都不计。R2 写入与 D1 回执无法跨服务原子提交，回执未确认时保留原操作锁，先核对记录。统计不追溯历史，不随删除和恢复增减，上传回执不参加到期缩减。按身份提醒的阈值见[上传统计](../README.md#agent-上传统计)。

- `/api/media`：媒体 GET/POST/DELETE；共享 sanitizer、presenter 位于此路由，也被 Agent 使用。POST 更新会合并已有字段与 metadata。
- `/api/media/storage`：GET/POST/PATCH/DELETE 存储关联，主要实现是 `media-storage-link-store.ts` 与 `media-storage-links.ts`。
- `/api/gallery/images`：画廊图片读取/修改/删除；`gallery-images.ts` 管理多图和无引用 R2 资源清理。
- `/api/devices`、`/api/device-assets`：藏品和图片。
- `/api/state`、`/api/avatar`、`/api/background`：偏好与个人外观资源。未设置自定义头像时，页眉和设置预览都显示字母 `H`。
- `/api/search`、`/api/subject`：搜索/详情；来源分派位于 `media-provider.ts`。
- `/api/bangumi/sync`：公开目录刷新/相关导入逻辑；`/api/bangumi/account` 和 `/api/bangumi/account/sync` 是绑定账户与收藏拉取/推送的不同路径。
- `/api/anime/airing`、`/sync`、`/custom`：放送计划；同步支持 SSE 进度。
- `/api/health`：D1 与多个外部来源检查，受管理员保护；它没有验证 Hermes Token 或 Hermes 主机。

来源：动画/音乐用 Bangumi；游戏用 Bangumi/VNDB；漫画用 Bangumi/AniList/MangaDex；书籍用 Bangumi/AniList/NDL/Google Books/Open Library；电影/电视剧用 TMDB。放送日历有 Bangumi、AniList、AnimeSchedule 和自定义数据，与媒体目录搜索分开。Tokyo 是放送时间计算的主要时区，主界面时钟显示北京时间。

浏览器和 Agent 全量媒体读取在同一 D1 批次内分别取当前用户的媒体、图片和存储关联。Agent 全量画廊在同一批次取画廊和图片，再按匹配的媒体 ID 取关联。`media-revisions.ts` 按排序字段和 ID 拼接 SQLite 生成的 JSON 片段，保持与单条读取、写入冲突检查相同的快照字节。MCP 搜索跳过图片和存储关联，详情仍走完整的按 ID 查询。筛选结果按需分批取关联，每批最多 90 个 ID。仅连续编号的存储关联使用范围查询。有缺口时用参数化的 `VALUES` 逐个查询。分批逻辑见 `media-storage-link-batches.ts` 和 `gallery-image-batches.ts`。

画廊编辑只写入新增或已变化的图片字段，保留未改图片的更新时间。父记录和封面合并更新，完整快照校验、权限与事务仍生效。迁移 `0039_deletion_snapshot_lookup.sql` 为有删除快照的操作增加索引。释放展示图前，先查恢复快照，逐表核对图片、媒体、设备和存储引用，再次检查快照。任何读取或解析失败都保留对象。

全站备份由 `parseSiteBackup` 统一按 ID 排序。`app/lib/backup-cover-hashes.ts` 按实际字节数打包封面地址。新上传按操作主键查找并核对完整地址，复用和旧格式地址通过 [0040 部分索引](GITHUB_CLOUDFLARE.md#0040-备份封面地址索引) 查找，再合并同一用户的 `restored_cover_hashes`。创建备份和恢复缺少 `coverHashes` 的旧清单共用此查询。详见 [D1 用量验证](D1_PERFORMANCE.md#备份封面地址反查)。

自动备份由 `app/lib/backup/scheduled-snapshot.ts` 在同一 D1 批次核对表版本、触发器和当前数据。仅对同一用户已完成且通过校验的定时快照复用未变的表。偏好、自增序列、封面哈希及图片来源每次重新核对。手动备份、恢复前快照和导入校验保留现场读取。版本字段与触发器契约见 [0041](GITHUB_CLOUDFLARE.md#0041-自动备份表版本)，本地验证见 [自动备份业务快照](D1_PERFORMANCE.md#自动备份业务快照)。

同轮定时任务的回执清理独立计费。`app/lib/receipt-expiry.ts` 先按到期索引检查是否有待处理记录。空闲时跳过清理批次，命中后仍在同一事务内重新选择并处理最多 100 条。详见[空闲时的回执清理](D1_PERFORMANCE.md#空闲时的回执清理)。

## 6. Hermes 契约

### 认证与权限

认证实现：`app/lib/agent-auth.ts`。标准头 `Authorization: Bearer <token>`；当前还兼容 `X-Agent-Token`。Worker 对 `/api/agent` 与 `/api/agent/*` 绕过浏览器 Session 分支，再由各 Agent 路由检查 Token。

Token 变量：`YUEXIAJI_NOVA_TOKEN`、`YUEXIAJI_HIKARI_TOKEN`、`YUEXIAJI_CODEX_TOKEN`，实际读取 Worker 运行时 env。缺少或错误 Token 返回 401，权限不足返回 403。Worker 在 Agent 路由执行前按边缘 IP 原子预留验证次数。每个 IP 在 15 分钟内最多同时占用 10 次，401 保留计数，其他结果只释放本次预留。达到上限返回 429 和 Retry-After，预留服务异常返回 503。MCP、浏览器和 OpenList 独立鉴权。

迁移 `0038_agent_request_slots.sql` 和 `app/lib/agent-request-slots.ts` 将短期占位与失败审计分开。限流窗口同时统计进行中的预留和 `admin_auth_logs` 的旧、新失败。401 在同一批次内写入审计并释放自己的预留，转移失败会继续占用名额直到过期。

- Nova：媒体/画廊/视频/存储的读、创建、更新、删除；设备完整权限；标签管理；Bangumi 同步。
- Hikari：媒体/画廊/视频/存储的读、创建、更新；标签只读；Bangumi 同步。没有删除权限、设备权限或标签管理权限。
- Codex：云开发环境专用身份，权限与 Nova 相同，包括删除、设备管理和标签管理；Hikari 权限保持原样。Token 独立配置，必须使用不同于 Nova/Hikari 的值；身份返回 `agent: "codex"`，现有 `source: "openclaw"` 契约保持兼容。线上启用需要部署认证支持并单独配置 Worker Secret，代码修改本身不证明生产 Token 已生效。
- 首先调用 `GET /api/agent`，查看返回的 `agent`、`user`、`permissions`、`endpoints`。该入口只做认证和返回能力，没有数据库写入，也不能证明 D1/R2 完全正常。
- 三个 Token 应使用独立的值；重复值拒绝认证，身份应由 `/api/agent` 返回值核对。

### 接口与响应

| 接口 | 用途与注意事项 |
| --- | --- |
| `/api/agent/media` | 通用媒体 GET/POST/PATCH/DELETE；单条 GET 用内部 `id`，返回 `subject`/`subjects`；POST 带 `id` 会更新 |
| `/api/agent/gallery` | 强制 `visual` 的画廊接口；返回 `gallery`/`galleries`，按 Pixiv/来源 URL/metadata imageHash 检查重复 |
| `/api/agent/gallery/upload` | POST multipart，只接受 `uploadMode=prepared-v1`、`display`、`wallPreview`、`sourceSha256`。需幂等键，可选 `galleryId`/`id`、`sourceUrl`、`isCover` |
| `/api/agent/video` | 强制 `video`；返回 `video`/`videos`，兼容 cover/description/url/subtype 等别名 |
| `/api/agent/devices` | 设备读写，Hikari 无权使用 |
| `/api/agent/tags` | 标签读取和管理；Hikari 只读 |
| `/api/agent/storage` | 按 `mediaId` 读写媒体的存储地址 |
| `/api/agent/sync` | POST 仅读取网站绑定的 Bangumi 账号，独立验证 Agent 身份和幂等键。与网页共用 `app/lib/bangumi-sync.ts` 的字段限制 |
| `/api/agent/anime/airing` | Nova/Hikari/Codex 的 `airing:read` 权限；复用网站加密 AnimeSchedule 凭据；只返回日程字段 |

`id`、`mediaId`、`galleryId` 对应月下集数据库内部主键。不能将 Bangumi ID、Pixiv PID、VNDB ID 或上传返回的 `assetId` 当作媒体 ID。新上传的站内图使用操作记录 ID 作为 `assetId`。已有画廊复用外链、复用或原位修复备份图和浏览器 UUID 图时，`assetId` 可为 `null`，应按 [Skill 核验规则](../README.md#画廊上传与网盘归档) 回读 `galleryImage.id` 所在的同一行。

`/api/agent/gallery/upload` 不在回执中返回 R2 对象键。历史 `gallery_asset/upload` 在 `app/lib/agent-operations.ts` 重放时仅移除响应副本中的 `objectKey` 和 `asset.objectKey`，保留原审计、其他元数据和网盘归档字段。损坏的回执返回 409 和 `invalid_upload_receipt`，不自动重试。

画廊上传前可用 `GET /api/agent/gallery/upload` 读取 405 响应中的 `uploadModes`。Worker 在分派前检查 multipart 请求总量，已声明长度超过 21 MiB 会立即返回 413，分块传输则按实际字节检查。

- `prepared-v1` 提交原图的 `sourceSha256`、最多 5 MiB 的 `display` 和最多 1 MiB 的 `wallPreview`。服务端检查两份静态 WebP 的结构、尺寸和比例，直接写入 R2，无需 Images。
- 缺少模式、指定 `legacy` 或包含原图字段 `image` 时返回 400。校验早于操作预留和图片写入。

复用外链时 `thumbnailUrl` 保留原地址。站内图片的 `thumbnailUrl` 是 `/api/media-assets?v=…` 相对 URL。普通图片读取受网站登录保护，Hermes 无 Cookie 读取可能得到 401，需另行核对上传回执。

存储 POST 需要 `mediaId`、非空 `provider`、`url`/`path` 至少一项；PATCH/DELETE 还要链接 `id`。URL 仅 http/https，不能嵌用户名密码；递归拒绝访问码、密码、Token、Cookie 等凭据字段。provider 不限 MEGA。首个链接自动成为主存储，多个链接仍只允许一个主存储。

已校验的 Agent 归档登记可按媒体、provider 和 `operationKey` 对账。重试时仅根据匹配的现有链接及清单恢复成功回执，具体协议见 [存储关联](../SELF_HOSTING.md#稳定接口)。

网页通过 `POST /api/media/tag-aliases` 预览并复查重命名或合并影响的收藏。确认后再向 `POST /api/state` 单独提交别名和与登录会话绑定的版本。复查发现条目归属变化时须重新预览，保存时若别名或登录会话已变则返回 409。原始标签仍由媒体记录管理。

`0033_tag_aliases.sql` 向 `user_state` 增加可空的 `tag_aliases_json`。NULL 表示从未保存，空数组表示已明确清空。原名和显示名以字符串对数组保存，`app/lib/tag-aliases.ts` 共用校验规则。偏好缓存版本加 `v2:` 前缀。初始化、缓存预览及普通偏好保存不会上传旧别名。云端尚未初始化时可在标签管理中确认导入本机旧别名。置顶和隐藏仍在本机，退出登录会丢弃待写缓存。完整备份及旧包恢复规则见 [备份说明](BACKUPS.md)。

### 幂等

`agent-operations.ts` 接受 `Idempotency-Key`、`X-Idempotency-Key` 或 JSON `idempotencyKey`，标准写操作要求非空键，上传也要求键。

- 唯一范围：`userKey + agent + idempotencyKey`，不是每个端点独立。
- 同一业务操作重试使用同一个键；不同端点、条目或修改操作使用不同键。
- 操作占位时 `statusCode=102`；处理中重复调用返回 409；完成后重放此前的状态和 JSON，带 `x-idempotent-replay: true`。
- 当前已增加请求摘要和安全重试标记，详见第 12 节。写入成功而审计失败时仍需核对实际资源；超时不会自动重跑，不能盲目换键重复创建。

## 7. 接口兼容与现状

历史联调曾发现归档字段丢失和画廊、视频专用响应缺少存储关联，两项均已修复。历史环境和修复细节见第 10 节。

1. 归档字段由 `app/lib/media-storage-links.ts` 和对应存储模块校验、保存与回读。`storage.v1` 的交接规则见 [SELF_HOSTING.md](../SELF_HOSTING.md)。
2. `openClawUrl` 和 `openClawAgent` 是遗留数据库字段。网站接受 Hermes 的认证请求，`/api/state` 不读写这两个字段。浏览器刷新助手已改名为 `app/lib/client/refresh-bangumi.ts`。
3. 对照具体路由确认接口细节。`SELF_HOSTING.md` 仅列出自托管时需要保留的核心契约。
4. **页面可能需重新加载。** 主页面初始加载和自身操作会更新媒体；未见媒体实时推送/定时同步。Agent 成功写入不代表已打开的页面会立即刷新。
5. 专用资产与通用媒体接口都通过 `presentSubject` 返回存储关联。核对归档时可独立查询存储接口。
6. 本地测试覆盖编译后的 Worker、Agent 权限、幂等与冲突、OAuth、备份恢复和上传限额。真实 Hermes 主机、生产 Token 和第三方账号需另行核验。

## 8. 后续连接问题的排查顺序

1. 确认实际网站域名、Worker 部署版本、失败操作、HTTP 状态与脱敏响应，并取得 Hermes 调用端对应 Skill/配置/日志。当前工作区没有 Hermes 主机源码或下载 Skill。
2. 只读 `GET /api/agent`，确认请求确实到了 JSON Agent API、Token 身份、用户归属与权限；不要用浏览器是否已登录判断 Agent 认证。
3. 用 `GET /api/agent/media?id=…` 或 `/api/agent/storage?mediaId=…` 核对内部 ID、归属与数据库可用性。
4. 核对实际目标 D1 是否已应用相应迁移，尤其 `0013` 操作审计、`0020` 多图、`0023` 存储关联。migration 文件存在不等于远端已执行。
5. 对失败写入检查幂等键、请求方法和形状、Hikari 权限、Image/R2 绑定以及审计状态。区分认证 401、权限/CSRF 403、缺记录 404、pending/主存储冲突 409、上传超限 413、图片类型 415 和数据库/绑定 5xx。
6. 对“写入成功但网页不显示”分别检查 GET 返回、响应形状、浏览器刷新/缓存、图片 Session 保护以及本说明第 7 节的字段差异。

## 9. 本地命令与检查基线

[分模块重构的本机回归记录](qa/2026-12-24/refactor/README.md)含桌面与手机截图、界面对比结果和检查范围。

在应用根目录使用 `.nvmrc` 指定的 Node 22.24.0（随附 npm 10.9.9）。`audit:deps` 检查 npm 依赖，与需要远端数据库权限的 `audit:production-data` 相互独立。

下面的 PowerShell 命令只做本地检查。`npm run dev` 单独启动开发服务。Linux 使用 `python3`，安装浏览器时可加 `--with-deps`。

```powershell
npm run audit:deps
npm ci
npm run check
python -B tests/openlist_backup_test.py
npm test
npx playwright install --only-shell chromium webkit
npm run test:browser
```

`npm test` 先构建，再运行 `package.json` 的 `test` 脚本列出的常规测试，包括[四分包隔离恢复](BACKUPS.md#隔离恢复演练)。构建阶段默认超时 180 秒，产物位于 `dist/client` 和 `dist/server`。测试通过且输入与产物摘要一致时，才会生成 `dist/verified-release.json`。OpenList Python 测试及浏览器回归单独运行。

`npm run test:browser` 在同一份构建上运行 Chromium 全套与 WebKit 核心回归。`npm run test:webkit` 只运行后者。两种引擎共用 1440 和 390 像素宽度下的核心断言，覆盖登录恢复码输入、收藏批量编辑、存储冲突、历史导航、画廊预览与上传、ZIP 下载与隔离恢复、弹窗键盘操作。Chromium 还检查 `:autofill` 和 320 至 1440 像素间的布局。`REVIEW_BROWSER=msedge` 或 `REVIEW_BROWSER=chrome` 只替换 Chromium 通道。

`tests/browser-review.mjs` 为每例创建独立会话、本地 D1、R2 和浏览器上下文。WebKit 使用每例新建的临时配置目录，使 IndexedDB 能读写图片 Blob。`tests/fixtures/browser-files.mjs` 只在回环地址接收该例的图片上传、ZIP 表单下载及归档图片上传，交给同一个本地 Worker。其余外部请求被拦截，无需生产凭据。

外观设置的浏览器回归会开启动画，选中「书卷宋体」和「日文优先」，将窗口从 1440 像素缩到 390 像素再恢复，核对两个滑块与选中按钮的实际位置和尺寸。`yuehua-motion.tsx` 使用按钮相对控件的布局坐标，避免把弹窗入场时的缩放计入滑块。桌面主题卡片的勾选标记由 `theme.tsx` 和 `preferences.css` 绘制，不依赖当前字体。

`npm run check` 检查当前工作区的 TypeScript 和 ESLint 规则。已有的 `work/` 子工作区、本机工具目录、缓存及构建产物均在扫描范围之外。`.codex/config.toml` 仅保存在本机。

本地 Worker 配置放在忽略的 `.dev.vars`，不得提交。集成变量包括 `TMDB_API_KEY`、可选 `GOOGLE_BOOKS_API_KEY`、三个独立 Agent Token、凭据加密密钥 `YUEXIAJI_CREDENTIALS_ENCRYPTION_KEY`（兼容 `BANGUMI_TOKEN_ENCRYPTION_KEY`）、可选 `ANIMESCHEDULE_TOKEN` 与 `DEFAULT_USER_ID`。

更新 schema 后使用 `npm run db:generate`，审阅迁移再按目标执行。生产 Wrangler 命令使用根 `wrangler.jsonc`，其中 `no_bundle` 与 `rules` 让独立部署任务按模块发布已测试的产物。单独运行 Wrangler 部署命令不会应用 D1 迁移。`npm run deploy:built` 先核验来源、产物与迁移历史，再应用迁移、核对表名、检查实际字段与索引及触发器、发布和回读。0031 至 0041 的迁移记录、列定义、索引和备份触发器须在 Worker 切换前通过检查。`master` 的文档跳过判断以最近一次明确成功的 production 部署为基准，记录不确定时仍走完整发布检查。

下列命令用于核对已授权发布的底层步骤。实际使用上面的发布入口，保留表名查询后的结构核验和发布后的只读验证。

```powershell
npx wrangler d1 migrations apply yuexiaji-db --remote --config wrangler.jsonc
npx wrangler d1 execute yuexiaji-db --remote --command "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;" --config wrangler.jsonc
npx wrangler deploy --config wrangler.jsonc
```

表名查询无法验证字段和约束。涉及 schema 变化时，需核对列定义、索引和触发器，并按本次变更回读对应的只读 API。已走 Actions 时不要再手动执行发布。

## 10. 2026-10-02 连接故障排查、修复与上线

详见 [OPENCLAW_DIAGNOSTICS.md](OPENCLAW_DIAGNOSTICS.md)。本节更新第 7 节的初始观察；已完成月下集生产迁移、部署、两份 Skill 更新和历史归档回填。本节只记录月下集相关结果。

- 已通过 Wrangler 只读核对远端 D1，六个归档字段没有对应列；并通过 OpenClaw 主机现有 Token 验证线上 GET 确实缺字段。不是单纯的 presenter 漏返回。
- 本地增加六列、输入校验、保存与回读；旧记录默认 `linked`，未知数量/字节数/校验时间为 null，不推测历史验证状态。
- 画廊/视频专用接口已在本地装配同用户的 storage map，GET 和写响应与通用媒体路径保持一致。
- 生产画廊列表已能返回 115 条，838 单条读取成功；D1 大列表参数上限问题本轮未复现，90 条分批实现已存在，不重复改造。
- OpenClaw 下载器发送带时区 ISO `verifiedAt`，服务端统一回读 Unix 毫秒。服务端接收两种输入；配套 CLI 2.5.1 补丁只对校验时间作等价格式比较，仍严格检查所有其他请求字段。
- 排查开始时 Nova/Hikari 主机 CLI 均为 2.5.0，SHA-256 相同。`Yuexiaji.zip` 的 Skill 副本用于分析和补丁生成；只解压到忽略目录 `work/openclaw-review`，没有覆盖部署副本或读取原图。
- 最新构建通过，32/32 网站测试通过；类型和 lint 通过。新增隔离 Worker/D1 测试覆盖迁移、ISO 时间、POST/GET/PATCH、幂等重放、画廊/视频关联、182 条画廊、用户隔离与权限；另覆盖 AnimeSchedule 代理和编译后 Worker 的 multipart 上传边界。配套 CLI 自测 103/103 通过。
- 已执行用户指定的三条 Wrangler 命令。D1 迁移前备份在忽略目录 `outputs/backups/yuexiaji-db-before-storage-20261002.sql`；迁移 `0024` 成功，表名与六列核对成功。
- 当前 Worker 版本 ID：`fab2a35c-b854-462e-b8d7-b8328a2a4d4b`。两个域名均读取成功，画廊的存储关联与 storage 端点一致，115 条列表正常。
- Nova/Hikari 两份 manager CLI 已更新为 2.5.1，各自 103 项主机离线测试通过。原四个文件分别备份到主机 `~/.openclaw/backups/yuexiaji-manager-2.5.0-before-storage-2.5.1-20261002/`。
- 已补 814、816、822、823、824、825、838、839 的真实归档证据；838 的两条历史链接保留并分别修复。815 根据现存原图的精确 SHA-256 匹配后上传 MEGA、下载回读做完整 SHA-256 校验并关联网站。详情和展示图片的完成情况见诊断表。
- 两个旧 Twitter 故障来源 89/90 的原图已存在、实际文件 hash 匹配下载索引，归档 verified、分享 active；source 90 已匹配已有画廊 825，未重复创建画廊。
- 修复下载器 MEGA stat 成功返回 JSON null 时误判缺失对象的问题；Nova/Hikari 的 adapter 各 14 项测试通过。补丁保存在 `docs/patches/openclaw-storage-null-stat.patch`。
- 新增 Agent AnimeSchedule 日程代理，复用生产网站现存加密凭据，不把 Token 发给 OpenClaw。两个 Agent × 两个域名均 200，上游 119 项；两份 Skill 刷新均成功得到 AnimeSchedule 83 条可用日程。Nova 升级 1.2.1（29 tests）、Hikari 1.3.1（31 tests），保留原有功能差异和生命周期/回执。
- 本轮补展示图片时发现 Vinext 将 multipart API POST 误按默认 1 MiB 先解析。已设置受支持的 21 MiB 框架上限，上传接口仍保留 20 MiB 文件上限；正确序列化的本地 Worker 请求验证 1.2 MB 可进入认证、超过 21 MiB 拒绝。生产有效 Token 的 20 MiB+1 文件返回路由 JSON 413，未创建上传操作。
- 最终历史资产核验：814/815/816/822/823/824/825/838/839 展示图分别为 10/1/3/1/1/2/2/4/1；原封面、排序、thumbnail 和旧图保留。八个真实 downloader source 均 imported、全部文件回执和原/派生 hash 回读，所有存储证据及 gallery/storage 读路径一致。839 有现存 allSent 回执；其他旧来源没有现存投递回执，不能补造或推测 allSent。本轮未重发消息。

## 11. 2026-10-13 GitHub 与 Cloudflare 部署流程

- 用户要求将完整项目推送至 GitHub，方便后续 ChatGPT 修改后直接部署 Cloudflare。沿用现有仓库 `https://github.com/KONEWS/yuxiaji` 与生产分支 `master`，不另建仓库。
- 核对开始时，GitHub 与本地 HEAD 同为 `fa49930`；第 10 节修复、迁移、测试及协作资料尚未提交。本次将这些现有改动连同部署配置一并纳入 Git。
- 已通过 Cloudflare API 只读确认账户 `aefc1cf6e93860c276bae6bbc27888b6` 包含指定 D1 数据库与 `tsuki-anime-rebuild` Worker，线上 D1/R2/Images 绑定与根配置一致。根 `wrangler.jsonc` 固定该账户；GitHub Actions 配置同名账户 Variable。
- 这一阶段首次接入 `.github/workflows/cloudflare.yml`，当时有 32 项常规测试。当前触发条件为 Pull Request、`master` 推送和手动运行，检查与部署规则见[部署说明](GITHUB_CLOUDFLARE.md#日常修改与自动部署)。
- 新增 `npm run check`、远端迁移/表名检查脚本、`deploy:built` 与 `deploy`。后续部署统一使用这些入口，避免遗漏迁移。GitHub 自动部署时不再另外重复本地生产发布。
- `.gitignore` 扩展忽略所有 `.dev.vars*`，仅允许无密钥的 `.dev.vars.example`；编译后 Worker 测试使用独立空环境文件和非持久本地运行时。
- 本地 `npm run check`、`npm test`（32/32）及 Wrangler 部署 dry run 已通过。源码与现有四个历史提交检查未发现实际凭据、私人数据备份或运行产物；生产数据库、R2 图片与密钥继续留在 Cloudflare。
- GitHub 的 Linux 检查也已通过。已按用户确认创建 `yuexiaji-github-actions` 专用 Token 并保存为 Actions Secret；编辑权限限 `tsuki-anime-rebuild`，D1 Write 与 Workers Content Read-Only 限本账户，无到期日。账户级只读权限用于 Wrangler `4.92.0` 在上传后读取 Workers 子域名；仅指定 Worker Editor 的首次发布已更新网站，但收尾查询因权限不足而失败。后续以对应 GitHub Actions 的最终结果和实际线上响应为准。


## 12. 共用组件与操作恢复

- 共用组件：`app/components/tracker/ui.tsx` 提供 `ActionButton`、`DialogHeading`、`DialogActions`、`SegmentedControl`。已用于媒体/藏品编辑、合集与子类型管理、设置、同步窗口、连通性窗口和日历中的对应控件。备份普通操作和下载链接共用同一按钮样式，解除绑定和确认恢复沿用危险操作样式。控件保留原生按钮行为、关闭可访问名称、禁用状态与 `aria-pressed`。
- 设置的「外观与显示」提供默认浅色「月华」和灰紫色「紫夜」。`app/layout.tsx` 在首屏读取本机 `yuexiaji:theme`，`app/components/tracker/theme.tsx` 让左上角月亮与主题选项共用主题选择。满月表示月华，残月表示紫夜，点击月亮切换时保留当前筛选，`app/ziye.css` 复用月华布局和动效。主题选择不写入账户偏好，主辅色仍由原有设置管理。
- `app/yuehua-components.css` 集中按钮/危险操作/焦点/选中状态令牌，旧二级页面也消费相同令牌。原有 `YuehuaMotion` 继续管理选中高亮；没有新增轮询或自动加载收藏。
- 迁移 `0026_agent_operation_recovery.sql` 仅为 `agent_operations` 增加 `request_hash`、`retry_safe`、`started_at`。历史行默认不能重跑，无摘要历史回执仍兼容重放。
- 发布前由 `scripts/operation-schema.mjs` 比对本地 SQL、Drizzle 日志、远端迁移记录与字段定义。历史库可能额外记录 `0026_agent_operation_request_hash.sql`。只有正式迁移和字段核对通过时才兼容该记录，勿补写同名文件或再执行加列。
- 请求摘要包含方法、路径、排序后的查询参数、资源、操作、目标 ID 与规范化 JSON；只存 SHA-256。音乐封面以条目/标题/文件 ID 的摘要作为稳定文件身份，临时下载地址变化不使同一文件重试冲突。画廊上传包含原图、展示图和预览图的摘要、上传模式、来源及封面标记。超过 160 字符的键拒绝，不截断。
- 只有明确在持久写入前失败才可设置 `retrySafe`。音乐封面的服务/下载/转换阶段临时故障已接入；未知 D1/R2 写入结果不会自动恢复执行。安全重试等待 5 秒，使用条件更新领取同一记录，成功回执不可被后续错误覆盖。
- 102 状态超过 10 分钟会报告 `uncertain`，不删除锁、不自动重跑；原执行者仍可完成回执。`GET /api/agent/operations` 只返回当前用户及当前 Agent 的指定键状态和下一步建议。
- 大回执不再直接截断 JSON；超过上限返回明确的核对提示，避免错误重放。ChatGPT 内容工具仅转发固定错误码、布尔重试标记与固定等待时间，不返回签名地址或原始文件引用。
- 新增隔离测试涵盖摘要冲突、查询参数冲突、键长度、历史回执、超时、Agent 隔离、四请求并发恢复、成功回执保护、大回执和 MCP 封面故障恢复。上线状态以对应 PR、Actions 与实际生产验证为准。

## 13. 上传重复警告

- `app/lib/upload-duplicates.ts` 供 Agent 画廊上传和 MCP 音乐封面共用：按源文件 SHA-256 查询当前用户的画廊图片及成功上传回执。音乐封面必须仍指向该回执图片；替换后的旧封面不会导致新操作被跳过。独立画廊上传也检查回执。查询不按 Agent 隔离，以识别 Nova/Hikari/Codex/ChatGPT 之间的重复。
- 只对网站自身的 R2 URL 做 HEAD 存在性校验，不下载旧图、不访问外部地址。非法历史 JSON、失败回执、其他用户和已删除对象不作为重复证据。重复候选按当前目标优先，回执按当前封面/URL去重，避免重试回执造成候选膨胀。
- 返回 `duplicate: true`、`skipped` 和结构化 `warnings`，固定码 `duplicate_file`、`match: sha256`，附已有条目/图片/资产 ID，不返回文件节点、签名地址或其他 Agent 的请求。MCP 对警告重新做字段白名单投影；工具说明与 Agent discovery 要求调用方向用户报告，不得将警告吞成纯成功。
- 同一画廊内，`prepared-v1` 上传按原图 SHA-256 复用已有图片，指定 `isCover` 可设为封面。命中 HTTP(S) 外链时直接返回原地址和图片 ID，`assetId` 为 `null`，不访问外链或 R2。仅站内图片可补预览或在展示图缺失时按原地址恢复，恢复展示图返回 `restored: true, skipped: false`。
- 同一音乐条目的相同文件跳过转换和 R2 新写入，保留现有裁切。跨条目及独立上传仅警告并保留各自对象，避免删除其中一个条目破坏另一条目的图片。
- 这是对已完成上传的预检，不是跨不同幂等键的全局并发锁；调用方仍须复用原键重试。文件名不参与判断，重新编码/压缩后的图片可能有不同摘要。无历史摘要的图片不补造证据；浏览器背景/缩略图上传及外部网盘原图不在范围内。本轮无 Schema 变更，无后台扫描或页面自动刷新。
- 隔离 Worker 测试覆盖改名和换键、跨 Agent、跨画廊/音乐、独立上传、删除后再传、缺失图片恢复、旧封面替换、裁切保留、警告重放、用户隔离、损坏/失败回执和删除一个条目不影响其他文件。


## 14. 2026-10-25 保存可靠性修复

- 日历追更使用 `metadata.calendarTracking`，共享匹配在 `app/lib/calendar-tracking.ts`；旧记录无标记仍按来源关联识别，显式 false 停止追更，不删除条目。取消/恢复保留所有其他字段。
- 电视剧使用 `media-progress.ts` 的进度规则；Bangumi 书籍导入与写回均使用 `vol_status`，新书总量优先 `volumes`，不修改历史记录或推测历史丢失进度。
- 浏览器媒体 GET/POST 返回 `revision`，基于同次 SQL 快照内的媒体行和有序图片行生成 SHA-256。网页更新携带 `expectedRevision` 与字段补丁。D1 batch 首条断言检查完整快照，失败回滚；同毫秒或检查后追加图片也能发现冲突。旧网页、Agent 和 MCP 编辑已有媒体时都要提交版本，单字段修改也检查，冲突返回 409。Agent 仅保留不改旧图、顺序及其他字段的纯追加兼容。设备及存储关联的版本字段见 [MCP 接口说明](CHATGPT_CONTENT_PLUGIN.md)。
- 浏览器带 `idempotencyKey` 的创建复用已有操作表，独立 `browser` 身份，不借用 Agent Token。成功回执重放；持久结果不确定保留 pending；已删除条目的旧创建键不能重建。无需数据库迁移。
- 前端维护已确认记录、逐条保存队列和未确认字段补丁；后续编辑不会清掉此前失败修改。删除先恢复不确定创建的回执，再删除对应服务器 ID，成功后清理重试状态。详情打开时读取最新单条内容，保留编辑起始版本；关闭并确认放弃时移除该详情的失败补丁。
- 偏好 `/api/state` POST 支持白名单顶层字段部分更新，空对象不落库；前端初次读取成功后初始化基线，初始化不触发写入，后续写入串行且失败保留重试。
- 新增、详情编辑窗口等待保存确认，保护草稿和忙碌状态，补键盘/焦点行为；搜索区显示错误与空结果，封面懒加载。当前未做完整移动端浏览器实测。
- 新增测试：`calendar-tracking.test.mjs`、`preferences-sync.test.mjs`、`media-progress.test.ts`、`media-conflicts.test.mjs`、`client-save-state.test.ts`，纳入 `npm test`；隔离 Worker 测试使用空环境文件和非持久 D1/R2，不访问线上收藏。
- 本节记录本地实现；生产发布状态须以对应提交、Actions 和线上验证为准。


## 2026-10-26 前端性能与音乐展示优化

- 媒体、设备和偏好独立读取，慢请求不再阻塞其他区域；失败保留缓存并显示提示，未读取成功的数据不能保存。接口仍一次读取完整集合，本次仅对前端渲染分页，每页最多 60 条，搜索/排序/批量选择保持完整数据语义。
- 列表查询使用延后渲染和预计算文本索引；过滤结果或顺序变化时回到第一页。可见卡片使用 content-visibility，键盘焦点和打印保持可见。
- 详情、添加、日历与备份窗口按需加载。设置在 900px 及以上使用居中双栏窗口，左侧导航，右侧直接显示外观控件；窄屏使用抽屉，按需展开配色、字体和标题选项。背景、账号安全、数据源与同步、数据备份、MCP 连接器通过 `settings-frame.tsx` 切换单层页面，按需读取数据。窄屏二级页按 Esc 返回上级，宽屏按 Esc 退出设置。收藏列表保留原有筛选与滚动位置。搜索框关闭自动填充且仅接受焦点内的输入，账号表单为凭据提供独立字段。外部搜索取消过期请求；标签偏好合并写入 localStorage，页面隐藏时刷新。云端保存队列和确认语义不变。
- 去除首次打开时最多 30 条封面自动回写；封面刷新仍通过明确的同步操作触发。滑动高亮只测量选择/尺寸变化的控件组，滚动不再全页扫描；保留减少动态效果偏好。
- 音乐使用独立唱片卡片、方形封面、歌手/专辑层级与评分；音乐页全宽展示，不插入番剧日历。保留歌曲列表及已有布局偏好；新默认网格，手机双列。样式放在 app/music.css，沿用月华颜色和控件 token。
- frontend-performance.test.ts 覆盖缓存合并/故障隔离及分页边界；上传体积测试改用节流的本地 HTTP 传输，仍严格验证 401/413，避免早期拒绝时本地代理产生 ECONNRESET。
- 使用纯本地虚构 200 条媒体、75 条藏品验收桌面/手机布局、分页、搜索复位、跨页全选、懒加载详情、评分及搜索取消；未为测试修改生产收藏。发布结果以本提交的 GitHub Actions 为准。

## 2026-11-24 备份完善

当前备份代码地图与使用边界见 [BACKUPS.md](BACKUPS.md)。新增 `site-backup-data.ts` 的白名单数据快照、事务恢复与并发检查；`backup-archive.ts` 的私有 R2 历史、图片校验、有限重试与保留策略；`backup-zip.ts` 的流式 ZIP 和浏览器离线验包。`worker/index.ts` 增加 scheduled，根配置每五分钟唤醒，业务规则每天北京时间 04:00 生成一份。未迁移表结构。头像/背景改为不可变版本对象并保留旧路径兼容。备份接口保持浏览器 Session/CSRF，不授予内容插件或 Agent 额外备份权限。

恢复后的封面查重使用迁移 `0028_restored_cover_hashes.sql`。完整备份携带当前封面对应的原上传哈希，旧清单可利用留存的同用户回执。百度单 ZIP 支持 ZIP64，秒传缺少元数据时按完整路径和大小回查。恢复面板在同一标签页按备份和预览指纹续跑。兼容旧标签与大文件的验收见 `tests/site-backup-data.test.mjs`、`tests/backup-zip.test.ts` 和 `tests/backup-archive.test.mjs`。

离线导入在 `app/lib/backup/archive-assets.ts` 核对当前用户备份区的图片。小包按键读取元数据，大包按 R2 游标分页，已取消 300 张的核对上限。对象键、大小、图片类型和 CRC32 必须匹配，有 R2 原生 SHA-256 时也要一致。中断后重新选择同一组分包会重新核对存储，分页出错或备份锁失效时不保存部分结果。已完成的导入重复确认不会重写记录。

### 百度网盘备份接入 OpenList

`worker/index.ts` 将 `/api/backup/openlist` 交给专用 Token 鉴权。OpenList 同机的 `scripts/openlist-backup.py` 分段拉取定时快照并上传到网盘，再回传完成状态。「设置 → 数据备份 → 网盘连接」使用管理员 Session 和 CSRF。配置、错峰重试和下载后恢复验收见[备份与恢复](BACKUPS.md)。

## 2026-12-12 收藏列表与本地回归测试

- `app/lib/library-filters.ts` 统一列表和标签统计使用的媒体、状态与合集范围。同一条目的多个标签合并为同名别名时只计一次，标签管理仍保留全部原名。
- `app/lib/music-shelves.ts` 对完整筛选结果按歌手、专辑或年份分组排序，再按每页 60 首截取。跨页分组显示组内总数，批量全选覆盖全部筛选结果。
- 首页放送预览只计算所选星期前 5 条的追更状态。媒体和藏品概览随数据更新，切换到音乐时才计算歌手、专辑、作词和评分统计。
- OpenList 本地测试分别模拟定时快照日期和心跳时间，覆盖过期心跳、恢复在线及第 5 天生成新任务。生产备份行为不变。

## 2026-12-20 首页加载与背景图片

- 部署前应用 `0029_background_and_library.sql`。新索引 `user_subjects_user_updated_idx(user_key, updated_at)` 替代原来的单列用户索引。`media-revisions.ts` 从单份快照解析媒体与有序图片，版本校验仍使用原始快照字节。详情与保存回读共用列表读取逻辑。已登录的浏览器可通过 `/api/media` 的 `Server-Timing` 读取完整批次的 `d1` 耗时，包含 Worker 到 D1 的往返与结果读取。按筛选结果分批读取关联时不报告该值。
- `/api/state` 仅查询白名单中的偏好列。未筛选的藏品列表复用查询结果统计，放送计划与用户动画资料合并为一次 D1 批量请求。浏览器每次鉴权仍联查当前会话与管理员账户，距上次活动记录不足 60 秒时跳过时间戳写入，过期和撤销即时检查。
- 首页只在搜索时创建全文匹配用的字符串。账号安全面板、MCP 连接器和背景编辑器按需加载。`background-settings.tsx` 复用封面构图编辑器，预览比例跟随固定背景层。`user_state.background_transform_json` 保存缩放、横纵偏移、水平和垂直镜像，原图保持不变。
- `tests/media-conflicts.test.mjs` 验证索引、筛选、完整列表与单条读取的一致性及归属隔离。`tests/preferences-sync.test.mjs` 覆盖偏好部分更新、构图边界和会话活动时间。`tests/site-backup-data.test.mjs` 验证新旧备份恢复。

## 归档检查与收藏导航

- 归档检查和合集统计识别已有网址、图片来源、Pixiv PID、Bangumi、TMDB、VNDB、受支持的元数据来源编号和 ISBN。作品和图片来源网址共同参与查重。清单只导出问题、编号及统计，不导出网址和存储路径。
- 详情中独立保存或移除存储关联后，用服务器返回的关联更新列表及已确认缓存，保留作品其他字段和未提交草稿。
- 刷新时回到列表并清除当前历史项的详情标记。后退或前进按目标编号重新核对，离开时取消未完成的读取。媒体、画廊和藏品分页只恢复各自网址中的页码。

## 画廊分页与行宽

- `gallery-grid.tsx` 按图片墙条目分页，每页最多 60 项。跨页的 12 张以内作品整体移到下一页。`app/lib/gallery-layout.ts` 按整页宽高比和分组选择换行位置，优先让同组图片同行，保持原顺序并保留小数像素。整页只有一行时限制图片高度。
- `gallery-previews.ts` 复用进行中的请求，最多保留 120 条解码记录。媒体首页预取画廊组件和默认排序前两页的站内预览。进入画廊后先按筛选与排序预解码后两页，再以低优先级、最多 5 路并发预取其余站内预览到会话隔离的 IndexedDB，跳过的前页最后补齐。省流量或页面隐藏时停止派发，画廊重新可见后继续。检测到蜂窝网络或 3G 及以下时只预取近页。翻页、修改筛选或离开画廊会停止旧队列。当前页优先整页解码后显示，1.2 秒后若仅余少数慢图就固定版式，最迟 4 秒放行。预览失败回退展示图，仍失败时可手动重试。
- 网页新增或编辑画廊时，浏览器从展示图画布等比缩小生成 512 × 640 以内的 WebP 预览（质量 0.76），随 `image`、`purpose=gallery` 一起以 `wallPreview` 上传到 `/api/media-assets`。服务端检查 WebP 文件头、长度（最多 1 MiB）和尺寸，合格时直接存为展示对象旁的 `.wall-v1.webp`，不调用 Images。旧网页、浏览器编码失败或预览校验未通过时才由 Images 补生成。普通封面忽略预览字段。
- Agent 上传仅支持 [prepared-v1](../SELF_HOSTING.md#agent-画廊上传) 由 Agent 本地生成两张静态 WebP。网站检查文件结构、尺寸、比例和大小，将两份文件原样存入 R2，不调用 Images。原图的 SHA-256 由已认证 Agent 声明，网站无法复算原图摘要。幂等校验还包含网站分别计算的两张图的摘要。同条目重复上传可补齐缺失的预览，展示图丢失时沿用原地址修复。
- 同一画廊的并发上传在 D1 批次内判断原图摘要、剩余容量和封面。未被采用的 R2 对象在核对引用后清理。`tests/compiled-worker.test.mjs` 通过编译后的 Worker、临时 D1/R2 和随机测试凭据验证，测试环境没有 Images 绑定。
- 登录后访问 `/api/media-assets?v=…&preview=wall` 优先读取 R2 已有预览。新版 Agent 存入的展示图带 R2 自定义元数据 `wallPreview=provided`，缺预览时返回展示图并标记 `private, no-store`，无需 Images。网页和旧版存量展示图仍可按需转换，失败时回退展示图。展示图删除时同时清理预览，备份、编辑和大图仍使用展示图 URL。

## 首页浏览器缓存

- `worker/index.ts` 在已认证的首页文档中通过 Server-Timing 传入与用户和会话绑定的不可用作登录凭据的标识。缺少该信息时先等 `GET /api/library-versions` 确认。强制改密和未登录用户不能取版本。退出登录清理缓存并通知其他标签页。
- 已登录且不需要修改临时密码的首页 HTML 用 Link 提前请求 /api/library-versions，保持 private, no-store。首页脚本加载后即可核对版本并并行读取 IndexedDB。每组只消费一次预读结果，挂载和切换会话时复核作用域。确认前仅可预览。版本读取失败时仍可从已认证接口重新读取。首次读取或数据有变时按组下载，完整响应使用请求前的版本。保存后更新展示副本，下一次打开重新确认该组。不会把缓存批量写入 D1。页面重新获得焦点或恢复可见时会限频核对版本。初次断网后可以重试，首次恢复只提示一次，不用新版本确认旧快照。放送时间段仅参与快照过期判断，相同数据版本不会重复提示。
- 浏览器首页全量读取使用 GET /api/media?view=library。服务端省略空值、可还原的默认字段及重复别名，保留版本号、标记、图片顺序和存储关联。客户端先经 normalizeLoadedAnime 还原再显示，IndexedDB 快照格式保持不变。未指定 view、按 ID 读取和筛选查询使用原来的完整响应。写入、冲突校验、Agent 和 MCP 契约不变。
- 卡片只接收当前条目的分类标签、排期和选中状态。事件处理器在提交后引用最新动作。弹窗按需共享模块加载结果，查看详情时并行加载组件和最新记录，关闭后的迟到响应不会重建已关闭的表单。
- 迁移 `0030_library_versions.sql` 在单管理员库记录四组版本。六张表的增删改触发器覆盖网页、Agent、MCP 和备份恢复，含图片和网盘关联。动画条目同时影响追更，放送版本还带 15 分钟时间段。新部署若改变返回结构或归一化规则，应同步升级 libraryCacheScope 中的格式版本。
- 设置的「本地缓存」页按 JSON 的 UTF-8 字节数估算四条首页快照的占用。IndexedDB v2 保留 snapshots，新增 previews 与 displays，按站内媒体地址区分预览图与大图。每个图片仓库的数字键 0 保存会话范围、清理标识、张数与文件字节数。统计不需要加载图片文件，不含外链、浏览器旧缓存和数据库内部开销。
- `gallery-cache.ts` 使用带登录态的同源请求，跳过 no-store、错误响应和外链的持久化。恢复后的共享图片地址保留数字 `ref`，预览和大图缓存按各自完整网址区分。站内对象读取、备份和离线盘点共用 `asset-version.mjs`，保留数字版本的前导零。预览图和大图上限为 128 和 256 MiB，超限按写入顺序淘汰。解码、图片墙、编辑器和查看器共享按引用释放的对象 URL。存储不可用时仍可用原图片地址。修改图片缓存格式时注意与旧版 IndexedDB 的兼容。
- 大图查看器只复用当前会话中仍有引用的目标预览占位，不为占位发起新请求。当前大图加载完成后，`prefetchGalleryDisplay` 沿浏览方向低优先级预取一张站内展示图，不提前解码。省流量、蜂窝、3G 及以下、页面隐藏、进入编辑或清理预览后暂停。前台接手预取时复用同一请求和对象 URL，在微任务中确认已无引用后才取消下载并释放资源。
- gallery-preview-pool.ts 缓存至多 240 张图的布局信息和回退标记。首页离屏预热池至多保留 8,388,608 个像素，按每像素 4 字节估算约 32 MiB。浏览画廊时离屏池允许保留一页至多 60 张缩略图，按 512 × 640 估算上限为 75 MiB。离开画廊立即恢复首页预算，超限时优先保留下一页开头的图片，释放其他图片引用并保留尺寸。已挂载的图片与浏览器自己的缓存另计。近页预取优先解码前 60 张，后续有尺寸的预览先下载，缺尺寸的旧图仍需探测。
- 可单独清理首页、预览图、大图、全部图片或所有本地副本。清理事务更新图片清理标识，旧下载无法写回；通知其他标签页清除对应内存记录。清理预览后本页暂停后台预取，仍可主动浏览。退出登录删除整个缓存数据库。

### 2026-12-22 审查修订

设备 PATCH 和带 id 的 POST 仅改变显式字段，清空标签须传空数组。标签接口统计两列完整并集，显式替换须满足容量，移除后仍超限则保留分列。创建备份时拒绝无法识别的站内图片，旧归档仍可读取。PR 保留验证，普通分支推送不重复构建，master 纯文档推送跳过部署。

### 删除记录与回执保留

0031 仅新增可空列，不回填历史数据。网页和 Agent 删除媒体、藏品、存储关联或 Agent 批量移除标签时，在同一事务保存 30 天数据快照。管理员可在「最近删除」查看摘要并验证身份后恢复。快照只记录 R2 引用，过期前保留相关对象。旧快照中的展示图若已清除，需要从完整备份找回。其他新增普通回执保留 90 天。每轮定时任务独立执行备份和回执清理，即使备份失败也照常处理到期回执，每次最多缩减 100 条，保留幂等键、请求摘要与原状态，过期重试返回 409。上传查重回执、待确认写入及原有历史回执不参与。回退旧 Worker 可保留这两列。

0032 添加可空的已消费 TOTP 时间步。改密事务轮换当前凭据并撤销其他会话。会话连续 30 天未使用失效。会话列表按名义期限和闲置期限中更早者展示并排除已失效设备。关闭两步验证成功后立即清空本次显示的恢复码。登录及敏感操作按可信边缘 IP 和用户名在 15 分钟窗口预留次数，认证成功清除本来源已用计数。Agent 拒绝重复值和不足 12 字符的旧令牌，新配置建议至少 32 随机字节。兼容头保留，推荐 Bearer。未改变生产密钥。

首页有缓存时显示核对状态，返回页面按 30 秒节流比较版本，仅提示刷新，不自动覆盖打开的草稿。当前页自己的成功写入也可能触发一次提示。画廊默认仅预取近页，本地缓存面板可选择预取远页。

### 画廊写入与容量

独立图片列表与媒体详情共用快照版本。全量替换按地址匹配原行，省略的图片来源、原图摘要、尺寸、格式沿用原值。相同地址计一次，超过 60 张或有无效项整次拒绝。新写入的单封面和列表地址都在截断前校验，最多 500 个字符。历史长地址仅可在同一条目的已读快照内原样保留、重排或按版本移除，不能复制为新图。其他类型转入画廊且未指定图片时，原缩略图和封面按地址去重后写入图片行，提交后再核对可清理的对象。加载失败的图片保留重试区和独立的详情按钮，手机端也可从详情编辑失效的地址。浏览器创建先校验图片再预留幂等键。仅服务端明确返回 400 `media_input_invalid` 时允许同键提交修正后的草稿。已尝试写入且结果不明仍保留锁，重发原请求，确认创建后才按版本补交更改。Agent 两个写入口的图片列表替换、重排和画廊类型转换也要核对读取版本，兼容保留全部原图、相对顺序及元数据的纯追加。首次追加在同一 D1 批次内补录历史单封面，不推测未知原图摘要。Agent 仍只上传 prepared-v1 双 WebP，网盘原图和存储关联不参与图片重排。

### 收藏局部写入与重试

未修改的标签列不参与媒体更新。同类型局部修改只写显式字段及依赖字段。批量追加在原数组上去重，整理与删除共享锁，离开整理、改变选择或切换筛选时停止派发。已读条目失去原 ID 时禁止转为创建。媒体缓存版本加入 v2 前缀，防止复用截断旧标签的快照。旧 JSON 备份保留两列的完整并集，导入超出单列容量的标签时保留分列。

新增藏品响应丢失后，沿用原请求和幂等键找回 ID 及时间戳。新修改仅发送差异与 expectedUpdatedAt。原样重试或后续修改结果不明时，回读同一 ID，核对完整记录。客户端和服务端共用 `device-fields.ts` 的字段长度、金额及封面参数规则，核对时仅规范化实际发出的差异。仅当新版本与上次尝试写入的全部字段相符时才按该版本计算后续差异。记录缺失、无法读取或发现其他修改时保留草稿并停止写入。

## 两步验证的存储

`app/lib/totp-vault.ts` 使用 Web Crypto AES-256-GCM，随机 12 字节 IV，认证附加数据绑定管理员编号、版本和密钥标识。新绑定只保存密文，启用时的验证码也会消耗对应时间步。旧版生成的 32 位 Base32 种子仍能验证。密文损坏或缺少密钥时禁止降级使用，登录与敏感操作仍可在核对密码后使用一次性恢复码。两者共用 `consumeSecondFactor`，原子消费同一批恢复码，登录成功不豁免后续验证。网页端备份写入、下载、预览、恢复和手动触发 OpenList 均需验证身份。分步操作的授权范围和期限见[备份与恢复](BACKUPS.md)。

敏感操作先检查参数。需要读取受保护数据的校验通过 `checkSensitiveInput` 在凭据匹配后只读执行，通过后才原子消费验证码。写入和授权必须等原子更新成功。登录后的账户信息只返回恢复码剩余数量 `recoveryCodesRemaining`。ZIP 预览授权和恢复授权分别限于指定备份和本次预览指纹，恢复前快照生成后继续绑定快照编号。

`getAdminSession` 每次请求联查会话和管理员。距上次记录满 60 秒时，在同一个 D1 批次内按条件更新活动时间、单独重读原会话、单独重读管理员。D1 批量结果按列名返回，联表结果中的同名 `id` 和 `created_at` 会合并，导致 Drizzle 读错后续字段。刷新时必须使用重读的状态，确保有效备份授权可继续使用，同时立即执行改密要求并拒绝已撤销的会话。

离线 ZIP 的图片校验在请求凭据前逐张执行。前端按备份编号分别保留上传后的预览授权。恢复遇到 `backup_busy` 时保留同一任务的最新授权和快照编号，要求重新勾选确认。服务端在备份锁内对同一预览的首次确认去重，快照私有字段 `restoreArchiveId` 绑定恢复来源，不进入下载清单。旧快照需要匹配的恢复进度证明归属。

`scripts/totp-release.mjs` 在发布前用聚合查询核对密钥标识与存储格式。[配置和轮换](GITHUB_CLOUDFLARE.md#两步验证密钥)只使用独立部署密钥。集成凭据、OpenList、Agent 和恢复码散列保持原样。

现有 Worker 定时任务通过 `app/lib/totp-migration.ts` 在运行时验证密文，迁移旧种子及上一把密钥加密的记录。只有管理员编号、旧值、启用状态都匹配时才改动密钥列。已用当前密钥加密的记录仅验证，不重新写入。无新接口，无 D1 表结构变更。

## 删除恢复

[最近删除](RECENT_DELETIONS.md) 在备份面板提供 30 天只读预览和恢复。入口为 `/api/deletions`，快照、恢复和到期清理见 `deletion-snapshot.ts`、`deletion-recovery.ts`、`gallery-images.ts`。保留期内展示图仍受引用保护。

## Bangumi 导入与刷新

已核对 Hermes 在用的 Nova、Hikari 两份 `yuexiaji-manager` Skill、权限表、API 说明和 CLI 请求构造。两者都支持拉取，不能通过 Agent 写回。导入和刷新是不同操作。网页刷新由服务端写入后回读最新收藏，不再把客户端整库缓存传回。公开资料刷新只写允许的字段，使用读取时的媒体快照拦截并发编辑。已有记录导入只同步进度和状态，评分（含未打分）、个人备注、标签、系列与手动资料保留。新建可初始化远端的个人字段。Hikari 导入跳过已有记录，刷新只补空值。合成库用例见 `tests/preferences-sync.test.mjs`。

## 收藏详情和键盘

`use-detail-navigation.ts` 先打开加载提示，关闭、返回、切换条目或筛选时中止过期请求。普通收藏先展示 `detail-reader.tsx`，画廊沿用大图的只读详情。只有显式进入编辑后才加载表单控件。离开前使用 `useDialogBehavior` 和浏览器的未保存提示。独立保存的存储关联不算未提交草稿。

评分每组一个 Tab 停靠点，下拉框借助 `aria-activedescendant` 保持触发器焦点。浏览器测试覆盖选项和抽屉分层 Esc、反向 Tab、手机与桌面草稿保留、窄屏布局，以及普通动画和减少动画两种设置下的快速缩放。
