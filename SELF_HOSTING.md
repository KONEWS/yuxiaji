# 月下集：自有云迁移约定

前端只通过同源 `/api` 访问数据，不直接依赖数据库、对象存储或部署平台。当前实现使用 D1 与 R2；以后迁移到自己的云服务器时，页面和交互层无需重写，只替换三组服务端接口即可。

## 原图网盘归档

网站不会直接登录 MEGA，也不会保存 rclone remote、网盘账号、密码或 token。Hermes 在自己的
主机上通过 rclone 完成不可覆盖上传和完整校验，然后只把 provider、分享 URL、远端归档路径、
校验状态和摘要写入 `/api/agent/storage`。浏览器使用 `/api/media/storage` 管理同一组私有链接。

上线顺序：先应用 `drizzle/0023_classy_jetstream.sql` 与后续迁移，再部署 Worker；随后在 Hermes
主机交互式配置 rclone/MEGA，并用独立的 Agent token 回填链接。不要把 rclone 配置或 MEGA
凭据放进 Wrangler vars/secrets、D1、源代码或 API 请求。

## 稳定接口

- `GET /api/library-versions` 仅供浏览器会话读取。返回 scope、media、devices、preferences、airing 五个字符串，版本变更逻辑见迁移 `0030_library_versions.sql`。
- `GET /api/state` 读取界面设置与用户偏好。响应顶层的 `tagAliasesRevision` 绑定本次登录会话。没有偏好行时 `state` 为 null。已有行的 `state.tagAliases` 是来源标签到显示名的映射，null 表示尚未保存，空对象表示主动清空。
- `POST /api/state` 只更新提交的偏好字段。保存别名时发送完整 `tagAliases` 映射和读取时的 `expectedTagAliasesRevision`，清空时另传 `clearTagAliases: true`。最多 300 组，每个名称 1 至 80 字符。成功响应给出新的 `tagAliasesRevision`，版本或会话不符返回 409。初次导入须由用户确认。媒体记录及原始标签保持不变。
- `GET /api/upload-usage` 只允许管理员网页会话读取本月上传汇总。沿用服务端确定的属主和身份，不接受用户或月份选择。迁移 `0034_agent_upload_usage.sql` 为操作回执增加确认时间及展示图、预览图字节数，旧行保持空值。迁移到其他平台时一并迁移操作表，保持成功回执与用量在同一条件更新中确认。收藏备份和恢复不写入这张表。统计范围见[月度上传说明](README.md#agent-上传统计)。
- `GET /api/media`：读取当前用户的动画、电影、电视剧、游戏、书籍、漫画、音乐、画廊与视频记录，可按个人标签筛选。
- `POST /api/media`：新增或更新一条媒体记录。
- `DELETE /api/media?id=`：删除当前用户的媒体记录。
- `GET /api/devices`：读取装备库与在役/投入统计。
- `POST /api/devices`：新增或更新设备。
- `DELETE /api/devices?id=`：删除设备。
- `GET /api/search?q=&type=`：按媒体类型搜索；动画、音乐使用 Bangumi，游戏使用 Bangumi 与 VNDB，漫画使用 Bangumi、AniList 与 MangaDex，书籍使用 Bangumi、AniList、NDL、Google Books 与 Open Library，电影与电视剧使用 TMDB。
- `GET /api/subject?id=&type=`：读取外部目录媒体详情；来源同搜索分派（Bangumi、TMDB、VNDB、AniList、MangaDex 及书籍来源）。
- `POST /api/agent/sync` 只使用网站绑定的账号，未绑定或账号不符返回 403。旧版 Hermes 附带的用户令牌请求头会被忽略，禁止通过请求体改用其他令牌。支持 `anime`、`game`、`light_novel`、`manga`、`music`。刷新可指定最多 100 个外部 `subjectIds`，只处理已绑定的 `source=bangumi` 条目。请求中的 `syncSettings.bangumi` 只能缩小服务端允许的字段范围。导入需 `mode=import`、`types` 和匹配的 `username`，不接受指定条目或字段。两种操作都不会推送到 Bangumi。
- 已有收藏导入只改进度和状态。Hikari 导入只新增，刷新只补缺失的公开字段。返回 `skipped` 表示跳过的条目。显式网页账号写回仍需单独操作。
- `GET /api/bangumi/sync`：返回 Bangumi 同步能力与认证模式。
- `POST /api/bangumi/sync`：按媒体类型刷新当前用户已绑定的 Bangumi 条目；默认使用公开 API，可通过 `x-bangumi-user-token` 或请求体中的 `userToken` 预留 user token。同一接口另支持 `mode: "import"` 按用户名导入 Bangumi 收藏；账户绑定与收藏拉取/推送见 `/api/bangumi/account` 与 `/api/bangumi/account/sync`。
- `GET/POST /api/avatar`：读取或上传当前用户头像。
- `GET /api/cover?q=`：按查询代理返回封面图片。
- `GET/POST/PATCH/DELETE /api/gallery/images` 管理画廊图片。GET 返回与媒体详情相同的 `revision`，PATCH 全量替换必须提交 `expectedRevision`。缺少版本或版本过期返回 409，请重新读取后核对。POST 追加和 DELETE 按图片 ID 删除仍可独立调用。
- `GET /api/anime/airing`、`POST /api/anime/airing/sync`、`POST/PATCH/DELETE /api/anime/airing/custom`：读取、同步放送日历及管理自定义放送数据。
- `GET/POST/DELETE /api/bangumi/account`、`POST /api/bangumi/account/sync`：管理 Bangumi 账户绑定，并拉取或推送收藏。
- `GET /api/background`：读取当前用户背景。
- `POST /api/background`：上传当前用户背景。
- `GET /api/media/storage?mediaId=`：读取媒体的全部存储位置。
- `POST/PATCH/DELETE /api/media/storage`：管理媒体存储位置；可保存多个 provider、分享 URL、路径、验证状态和清单摘要。

浏览器端接口按业务放在 `app/lib/client/`，Bangumi 账户相关调用另见 `app/components/security/use-security-panel.ts`。本节列出迁移时必须保持契约的核心接口；完整接口以 `app/api/` 路由为准。迁移时应保持这些接口的输入输出不变。

保存或解除 Bangumi、AnimeSchedule 绑定时，POST 和 DELETE 请求的 JSON 需带 `currentPassword`，启用双重验证时还需在 `totpCode` 提交新的动态口令或一次性恢复码。这两个字段只用于本次管理员验证。Bangumi Access Token 由管理员绑定接口接收，经 Worker 加密后保存在 D1，明文不会返回浏览器或写入日志。备份与恢复的验证流程见 [备份与恢复](docs/BACKUPS.md)。

现行下载和归档服务运行在 Hermes 上。旧接口的 `source`、`managedBy` 值以及脚本路径保留原有拼写，便于旧客户端继续工作。

存储关联是 provider-neutral 的 `storage.v1` 交接边界。网站端不接受访问码、密码、token、Cookie 或 rclone 配置字段，也不直接上传/读取 MEGA 原图。Hermes 下载 Skill 在完成 rclone + MEGA 上传和完整校验后，通过 `/api/agent/storage` 写回 `provider`、`url`、`path`、`state`、`operationKey`、对象数量/字节数和 manifest SHA-256。未填写存储地址时，详情页将该区域保持折叠。

归档生命周期字段需要先应用 `0024_salty_nightshade.sql`，再部署对应 Worker。`state` 支持
`linked/verified/uncertain/failed`；`objectCount/totalBytes` 是非负安全整数，未知时为 null。
`verifiedAt` 接受带时区的 ISO 8601 时间或 Unix 毫秒整数，GET 统一返回 Unix 毫秒或 null。
`manifestSha256` 是 64 位十六进制摘要或空字符串；PATCH 省略字段会保留原值。
`verified` 表示归档校验状态；分享 URL 是否存在/可用是独立条件。通用存储接口允许仅有
path 的私有归档；Hermes 的 MEGA 完整交付流程会另外要求 active 分享，不能仅凭 state 判断可下载。
旧链接只标记为 `linked`，不自动补造验证证据。旧 CLI 2.5.0 按字符串原值核对时间，需同步应用
[CLI 时间回读补丁](docs/patches/openclaw-storage-readback.patch)，否则 ISO 输入会与毫秒回读产生误报。

归档已上传但登记请求超时时，先查 `GET /api/agent/operations?idempotencyKey=...`，再用原请求与原幂等键重试登记。对带 `verified` 状态、归档操作键和清单摘要的创建请求，网站按媒体、provider、操作键查找已登记的链接。清单和请求中的归档字段一致时复用关联并补齐未确认的回执，返回 HTTP 200 和 `reconciled: true`。同一归档并发登记只创建一条链接。清单变化、有多条旧记录或已有字段不匹配时返回 409，需先读回原关联核对。

迁移 `0035_storage_archive_uniqueness.sql` 将约束限定在同一用户、媒体条目和存储提供方。所有状态的非空 `operationKey` 只能使用一次。路径及分享链接均非空时，这一组合也只能使用一次。请求幂等键用于同一个请求重试，不能代替归档操作键。

- 同一份已验证归档的完整重试仍按上面的约定复用记录。
- HTTP 409 的 `storage_archive_key_conflict` 表示归档操作键冲突，`storage_location_conflict` 表示路径和分享链接重复。先读取原关联并核对清单，不自动换键、覆盖、重新上传或删除文件。
- 更新原关联时携带该关联最新的 `expectedUpdatedAt`。收到 `storage_conflict` 先核对版本差异。其他条目、其他提供方、仅路径的私有归档和仅网址的分享仍可分别登记。

画廊（`visual`）不支持评分。网页与 Agent 媒体接口忽略画廊的 `score` 和 `globalScore`，返回条目时省略这两个字段。通过 MCP 新建或编辑画廊时请勿提交评分字段。

### Agent 画廊上传

使用原有 Bearer 认证，向 `/api/agent/gallery/upload` 发送 multipart POST。GET 返回 405，JSON 中的 `uploadModes` 为 `["prepared-v1"]`。每次上传须提供 `idempotencyKey`（1 至 160 个字符），可选 `galleryId`、`sourceUrl`、`isCover`。省略画廊 ID 时为独立上传。

每张原图单独发送一次请求，下表各字段恰好一次。省略 `uploadMode`、指定 `legacy` 或携带 `image` 字段均返回 400，不占用幂等键，不写入图片。历史上传回执仍可查询。

若 GET 缺少模式声明，暂停写入并核查 Worker 版本，保留归档、原图摘要和两张 WebP。恢复后先查询已有操作记录。表单和请求头中的幂等键必须一致，查询参数与表单中的画廊编号也必须一致。新版字段不能和旧版图片混传。

| 字段 | 内容 |
| --- | --- |
| `uploadMode` | `prepared-v1` |
| `sourceSha256` | 原始文件未经解码或处理的完整字节的 SHA-256，64 位十六进制。网站按此值查重，不能用展示图的摘要替代 |
| `display` | 静态 `image/webp` 文件，等比缩小，宽 ≤ 1600、高 ≤ 16383，质量建议 82，最多 5 MiB |
| `wallPreview` | 从相同构图等比缩小的静态 `image/webp` 文件，宽 ≤ 512、高 ≤ 640，不放大，质量建议 76，最多 1 MiB |

先应用原图方向，保留透明通道。建议对两个编码结果做本地解码检查。原图按现有流程归档，网站不接收原图。生成失败或网站返回 400、413、415、422 时检查并修正请求。成功返回 200 或 201，核对 `ok`、`uploadMode`、`imageHash`、`thumbnailUrl`，保留重复警告。

网站的首次响应和幂等重放均省略 `objectKey` 与 `asset.objectKey`。使用 `thumbnailUrl` 访问展示图，不拼接 R2 路径。独立上传的 `assetId` 为正整数。关联已有画廊时，复用外链、复用或原位修复备份图及浏览器 UUID 图可能返回 `assetId: null`。此时按 [Skill 回执核验规则](README.md#画廊上传与网盘归档) 逐项回读 `galleryImage`，保留原有图片编号。历史回执损坏时返回 409 和 `invalid_upload_receipt`，不得自动重传。

附图回执的完整 JSON 超过 20 万字符时，首次响应和同键重放都省略可回读的 `images` 列表，保留本张图片的 `galleryImage`、上传结果及重复提示。需要整组图片时，用 `GET /api/agent/gallery?id=…` 读取 `gallery.images`。

请求超时先查询 `GET /api/agent/operations?idempotencyKey=…`。重试要复用同一幂等键、业务字段和两张图的确切字节。原图摘要、展示图、预览图任一改变都会影响请求摘要。遇到 409 时核对操作状态与目标条目，不换键盲重试。新上传的展示图带 R2 自定义元数据 `wallPreview=provided`，复制或迁移对象时应保留此标记，以便预览缺失时直接回退展示图。

### 其他 Agent 接口

`GET /api/agent/anime/airing?source=animeschedule` 供 Nova/Hikari 读取 AnimeSchedule 日程。
服务端优先使用网站集成设置中已加密的 Application Token，再使用 Worker 配置；客户端无需复制该 Token。
支持 `tz`（默认 Asia/Tokyo）及同时提供的 `week/year`，不接受任意上游 URL，拒绝重定向。
本轮历史画廊的受限恢复工具见 [运行说明](scripts/openclaw/README.md)。

影视元数据通过 Cloudflare Worker 环境变量 `TMDB_API_KEY` 读取。生产环境可使用 `npx wrangler secret put TMDB_API_KEY --config wrangler.jsonc` 写入；本地 Wrangler 使用项目根目录的 `.dev.vars` 提供同名变量。密钥不会写入数据库或返回给浏览器。

## 推荐的自有云结构

1. 保持单管理员密码、TOTP 和 HttpOnly Session Cookie 认证。迁移加密的 TOTP 记录时单独保留对应的[运行时密钥](docs/GITHUB_CLOUDFLARE.md#两步验证密钥)，数据库副本无法代替密钥。Agent API 继续使用隔离的 Bearer Token。
2. 将 `db/schema.ts` 的全部 18 张表（媒体、画廊图片、存储关联、恢复封面摘要、缓存版本、藏品、偏好、管理员三表、Bangumi/外部凭据、放送计划、Agent 操作审计与 MCP OAuth 四表）迁移到 PostgreSQL 或 SQLite；`user_state` 只保留界面偏好。
3. 将背景文件迁移到 S3 兼容存储或服务器数据目录，数据库只保存版本与归属信息。
4. 服务端继续代理 Bangumi 搜索，避免在浏览器中暴露额外配置并统一处理限流。
5. 应用容器保持无状态，持久数据放在数据库和对象存储中，方便滚动升级与备份。

## 迁移边界

平台存储与认证实现主要位于：

- `db/index.ts`
- `db/schema.ts`
- `app/api/state/route.ts`
- `app/api/media/route.ts`、`app/lib/browser-media-store.ts`、`app/lib/media-subject.ts`、`app/lib/media-tags.ts`
- `app/api/devices/route.ts`、`app/lib/device-record.ts`
- `app/api/background/route.ts`
- `app/lib/admin-auth.ts`
- `app/lib/agent-auth.ts`
- `app/lib/mcp-oauth.ts`
- `app/lib/mcp-server.ts`
- `app/lib/mcp-rpc.ts`
- `app/lib/mcp-dispatch.ts`
- `app/lib/mcp-content-tools.ts`
- `app/lib/media-storage-link-store.ts`
- `app/lib/media-storage-links.ts`
- `app/api/media/storage/route.ts`
- `app/lib/backup-archive.ts`、`app/lib/backup/`
- `worker/index.ts`、`worker/gallery-request.ts`、`worker/response-headers.ts`

更换这些实现并保留接口契约后，`app/page.tsx`、响应式样式和用户数据结构可以继续使用。

受限 Agent 在通用媒体和画廊接口提交 images 时必须保留已有图片地址，可追加、调整顺序或选封面。删除或将画廊转出需 gallery:delete。仅改文字可省略 images。上传继续使用 prepared-v1。

修改已有条目时需要提交读取时的版本。网页单字段修改、Agent 媒体、视频、画廊及 MCP `update_media` 将单条详情的 `revision` 原样作为 `expectedRevision`。藏品的 Agent 和 MCP `update_device` 将 `get_device` 返回的 `updatedAtMs` 作为 `expectedUpdatedAt`，网页使用同一毫秒时间戳。存储关联和 MCP `update_storage_link` 将那条关联的数字 `updatedAt` 作为 `expectedUpdatedAt`。不能拿父媒体版本代替。MCP 缺少必填字段会在入参校验时被拒绝。接口版本缺失或过期返回 409，先重新读取并核对差异。改变内容或版本后用新幂等键，网络中断重试同一请求时沿用原键。旧版客户端须传入相应字段，禁止自动重读后强制覆盖。

Agent 通过 `/api/agent/media` 或 `/api/agent/gallery` 提交 `images` 替换、重排、改旧图属性，清空历史单封面或转换已有画廊类型时，必须提交读取时的 `expectedRevision`。缺少或过期返回 409，受限身份仍不能删图或转换类型。兼容无版本的纯追加列表，要求所有旧图的地址、相对顺序及元数据保持原样，可将新图设为封面。纯追加不能夹带其他媒体字段。上传仍用 `prepared-v1`。

`POST /api/agent/tags` 全量替换须先读单条媒体的 `revision`，提交 `id`、`tags` 和 `expectedRevision`。缺少版本或版本过期返回 409。显式标签列表最多 30 项、单项最多 80 字符，超限返回 400。删除标签时先从两列移除指定值，仍超过 30 项则保留分列。
