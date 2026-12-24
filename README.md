# 月下集

月下集是部署在 Cloudflare Workers 上的私人媒体收藏与藏品管理应用。前端使用 Vinext/React，D1 保存条目、放送计划、账户及设置，R2 保存上传的展示图片。网站是单管理员应用，不是公开的多人目录或原图网盘。

## 主要功能

### 媒体收藏

- 管理动画、电影、电视剧、游戏、书籍（含轻小说）、漫画、音乐、画廊和视频九类条目。动画、电影、电视剧、游戏、书籍和漫画可以记录收藏状态与进度；音乐、画廊和视频作为独立媒体资产展示，不强制套用追番进度状态。
- 每条收藏保存后都有固定编号。添加成功提示、封面、列表和详情显示相同的编号，改名、换封面、排序或切换音乐分组都不会改变它。画廊同一作品的多张图片共用一个编号，右上角另显示组内位置。
- 在电脑或手机顶部搜索框输入完整编号即可跨分类和筛选查找。输入 `#123` 查媒体，输入 `#D123` 查藏品，两种编号在任一库都能用。只输入数字时，当前库中相同编号的条目排在最前，后面保留当前筛选下的关键词匹配。清除搜索后恢复原来的筛选条件。
- 可手动添加未收录于外部目录的作品；来源 ID 是可选关联，不要求手动条目硬匹配。添加时也可以搜索外部目录，或直接输入 Bangumi ID / VNDB ID 获取详情。
- 支持标签、合集、搜索、排序、网格/列表布局及批量选择删除。除画廊外，媒体支持个人评分和评分筛选。媒体类型与收藏状态可组合筛选，标签支持复选；标签管理可搜索、置顶、隐藏、重命名和合并。
- 媒体与藏品列表每页展示最多 60 条；搜索、筛选和批量全选仍作用于完整结果。首页登录验证通过后，浏览器会在页面加载时核对云端版本，同时读取同一会话的 IndexedDB 缓存。核对期间可以预览，核对完成后才能编辑。版本一致时复用缓存，只下载缺失或有变化的收藏、藏品、偏好和放送计划。放送计划每 15 分钟进入新的时间段，下次打开会重新计算。退出登录会清除本站缓存。打开「设置 → 账号与数据 → 本地缓存」可查看首页数据、画廊预览图和大图的占用与图片数量，支持分开清理、全部清理或保留。清理只移除当前浏览器里的本地副本，保留登录、云端图片、收藏和个人设置。下次使用时按需下载。
- 站内画廊预览图和大图的缓存上限分别为 128 MB 和 256 MB，达到上限时优先移除最早缓存的文件。清理预览图后，本页暂停后台预取，重新打开后恢复。统计不含外链、浏览器旧缓存和网盘原图。打开画廊、详情、背景编辑、账号安全或 MCP 连接器时才加载相应组件。打开收藏库不会自动回写封面；需要更新封面时使用同步中的资料刷新。
- 打开收藏详情会立即显示读取状态，可关闭或后退取消。默认只读，先查看来源、系列（合集与专辑）、标签、进度和存储。展开存储可查看位置。点「编辑」后可改封面、简介、备注和来源 ID。有未保存修改时，关闭、后退或离开页面会提示。已单独保存的文件存储关联即时生效。
- 支持关联多个外部来源 ID 和 ISBN。编辑非画廊封面时可以直接拖动图片，用滚轮、双指或滑杆在 25% 至 500% 之间缩放。保存后，收藏卡片和详情按所选构图展示，原图保留。
- 每组星标评分按一次 Tab 即可经过。方向键调分，Home 和 End 分别选 1 分和 10 分。卡片评分即时保存，详情编辑中的评分随表单保存。下拉框用方向键定位、Enter 或空格确认、Esc 收起并保留原值。

外部目录搜索与详情按媒体类型选择来源，某一来源不可用时仍可使用其他可用来源：

| 媒体类型 | 外部来源 |
| --- | --- |
| 动画、音乐 | Bangumi |
| 游戏（含视觉小说） | Bangumi、VNDB |
| 漫画 | Bangumi、AniList、MangaDex |
| 书籍、轻小说 | Bangumi、AniList、NDL、Google Books、Open Library |
| 电影、电视剧 | TMDB（需要 `TMDB_API_KEY`） |

动画放送日历另外使用 Bangumi、AniList、AnimeSchedule 和自定义放送数据，不等同于上述媒体目录搜索。Bangumi 账号可按所选媒体类型导入收藏，或将来源为 Bangumi 的收藏状态、评分与进度等写回；公开目录资料刷新与账号同步是独立操作。Bangumi、VNDB 的封面、标题、简介、评分有独立的字段同步开关，避免资料刷新覆盖不希望被替换的手工内容。

### 画廊与视频

- 点击收藏库导航栏的「画廊」进入图片墙。首页统计区只显示画廊作品数量。多图作品按顺序展开，横竖图均完整显示。批量选择始终按整件作品操作，选中任一图片会同时选中组内所有图片。
- 在图片墙顶部或底部点击页码可直接跳页。当前页高亮显示，页数较多时保留首页、末页和当前页附近的页码。
- 图片墙会尽量让同一作品的图片排在一行。首页会提前下载画廊前两页的站内预览，优先解码前 60 张。后面的图片若已有尺寸记录，会在接近显示时再解码。浏览时继续准备相邻页。网络慢时会先固定布局，个别加载失败的图片可点击重试。开启浏览器省流量模式时不在后台预取。
- 点图看大图，可左右滑动、按方向键连续翻看或点底部缩略图切换同组图片。点击大图可放大两倍并拖动。通过「详情」查看当前展示图尺寸、作品资料和来源，私人备注默认折叠。画廊图片完整显示，无需调整构图。
- 点「编辑作品」即可修改已有资料。后台核对版本后，可保存、移除作品，或在「管理图片」中增删、排序和设置主图。核对失败可原地重试，草稿会保留。若作品已更新，请先复制想保留的修改，再取消并重新编辑。
- 保存或取消后回到当前图片，保留放大和拖动位置。右上角「×」关闭整个大图。有未保存的修改时，取消和关闭都会先提示，包括尚未添加的图片地址及未保存的存储位置。
- 切换媒体类型前，请先添加或清空粘贴的图片地址，并等待上传结束。草稿仅在当前页面保留，刷新或关闭标签页时，支持离开确认的浏览器会提示。
- 画廊不设评分，默认按「最新添加」排序，也可选择「最早添加」和「标题排序」。其他分类的最低分和评分排序不会影响图片墙。编辑资料或更新进度不会改变作品的入库顺序，画廊组内图片保持原有顺序。
- 一条画廊最多保存 60 张图片，可以追加、排序、选择封面或删除单张图片；旧的单封面条目仍可读取。支持插画、壁纸、游戏 CG、截图等子类；视频也有独立子类。
- 上传图片保存到 R2，用于网页展示。画廊的多图、原图的远端归档和媒体封面是不同的数据：网站的图片展示不代表它保存了网盘原图。
- 透明 PNG 在展示层使用统一背景；图片文件本身不会因展示背景而被改写。

### 藏品库与外观

- 藏品库管理音频、游戏穿戴、电脑硬件、移动配件等设备及自定义分类/子类；可记录在役/备用/退役、价格、购入日期、评分、标签、备注、照片和购买凭证，并查看数量与投入汇总。
- 画廊仅保留图片墙，其他媒体与藏品库支持网格和列表布局。音乐收藏默认使用方形唱片网格，突出封面、歌名、歌手与专辑，手机采用双列；也可切换横向歌曲列表，展示个人评分及已记录的时长。已有布局偏好继续保留。音乐的布局选择单独记忆，不影响其他媒体。外观可设置头像、主辅色和字体。除画廊外，上传的媒体和设备封面支持显示位置与缩放调整。
- 在「设置 → 背景图片」上传或更换图片。拖动预览图调整位置，用滚轮、双指或滑杆缩放到 25% 至 500%，也可以分别开启水平和垂直镜像。勾选「预览淡化」可查看当前淡化效果。调整会自动保存，重置或换图会恢复居中、100% 缩放并关闭镜像，保留淡化程度。

### 网盘关联与 Hermes

当前外部运行环境为 Hermes。为兼容已接入的客户端，原有响应字段 `source` 和 `managedBy` 继续使用 `"openclaw"`。身份与权限仍按各自的 Token 和服务端审计记录区分。

- 所有媒体类型都可关联多个网盘或归档位置（每条最多 12 个）。详情先显示主存储及验证状态，可以展开查看。链接可以保存 provider、分享 URL、远端路径和备注；Hermes 回填的归档记录还可带验证状态与清单摘要。
- 网页通过 `/api/media/storage` 管理链接，Hermes 及云开发环境通过独立 Bearer Token 的 `/api/agent/storage` 管理。`/api/agent` 提供媒体、画廊、图片上传、视频、藏品、标签和 Bangumi 同步等接口，并按 Agent 身份检查权限。
- 网站不登录 MEGA，也不保存网盘密码、访问码、rclone 配置或原图。下载、原图归档、完整性校验与分享由外部 Hermes 下载 Skill 负责；月下集只接收经过权限校验的条目和归档关联元数据。相关自有云迁移边界见 [SELF_HOSTING.md](SELF_HOSTING.md)。

### 保存可靠性与编辑体验

- 日历的“取消追更”只关闭独立追更标记，保留收藏、评分、备注、进度与网盘关联；重新加入恢复同一条收藏。电视剧编辑保留集数和已看进度，书籍与 Bangumi 双向同步统一使用卷进度。
- 网页编辑仅提交修改字段，并用媒体与画廊图片的完整快照版本检测冲突；陈旧编辑返回明确提示，不覆盖其他页面或 Agent 的新内容。图片整组替换与检查在 D1 同一原子批次内执行。旧标签页不带版本的单字段或整组更新会被拒绝，请刷新后再编辑。
- 新增收藏使用稳定幂等键，网络响应丢失后的重试不会重复创建。结果不确定时保留待核对状态，不自动重建。媒体详情与新增窗口等待服务器确认后才显示成功；失败保留草稿、待保存修改和重试入口。
- 偏好首次读取失败时暂停自动保存，读取成功后只保存用户更改的字段；保存失败可重试。编辑窗口支持未保存关闭确认、键盘操作及焦点恢复，搜索区区分无结果与服务失败，列表封面使用懒加载。

### 共用界面组件与自动化恢复

- 收藏、藏品、分类/合集管理、设置及日历共用标题栏、关闭按钮、操作按钮和底部操作栏；字体、标题和日历切换使用共用分段控件。外观令牌在 `app/yuehua-components.css`，组件在 `app/components/tracker/ui.tsx`，保留月华玻璃外观、手机布局和减少动态效果偏好。
- Agent 写入会校验幂等键对应的请求摘要；相同键搭配不同操作、参数或内容返回 `idempotency_conflict`。历史无摘要记录继续按旧回执重放，不自动补造摘要。
- Agent 画廊上传只接受 [prepared-v1 双 WebP](SELF_HOSTING.md#agent-画廊上传)。Agent 在本地生成展示图和预览图，连同原图 SHA-256 一并提交。网站不调用 Cloudflare Images 转换原图。仅传 `image` 的旧请求返回 400，已有图片仍可查看和复用。
- 音乐封面下载或转换时发生临时服务故障，在确定未尝试持久写入时标记可重试；调用方等待至少 5 秒后，用相同内容与原幂等键重试。重试使用同一操作记录，并通过数据库条件更新避免并发重复执行。不会在后台自动循环请求。
- 处理中超过 10 分钟的操作返回 `operation_outcome_unknown`，要求读取目标资源核对。超时不代表未写入，不能自动重跑。已尝试 D1/R2 写入且结果不确定的错误同样不允许自动重跑。
- `GET /api/agent/operations?idempotencyKey=...` 可只读查询调用 Agent 自己的操作状态与下一步建议；不返回原请求、文件引用或其他 Agent 的操作。ChatGPT 内容工具会返回经白名单过滤的可重试提示，未增加账户或源码权限。
- 迁移 `0026_agent_operation_recovery.sql` 为 `agent_operations` 增加操作摘要、可重试标记和开始时间，不改动已有收藏；部署流程会自动应用全部待执行迁移。

### 账户与安全

- 首次初始化单一管理员后，使用密码登录。可启用 TOTP 双因素认证并使用恢复码。验证器密钥加密保存在 D1，已有绑定由定时任务迁移，无需重新扫码。管理员可管理会话、设备、密码及登录安全设置。部署前请配置[两步验证密钥](docs/GITHUB_CLOUDFLARE.md#两步验证密钥)。
- 网页使用 HttpOnly Session Cookie，写操作检查 CSRF；`/api/agent/*` 只接受 Nova/Hikari/Codex Bearer Token，不会借用网页会话。Bangumi Access Token 在 Worker 内加密后存入 D1，不向浏览器返回明文。
- `/api/health` 检测数据库和外部数据源连通性。所有媒体与存储链接查询均按当前用户隔离；大列表的画廊图片及存储链接按批读取，避免 D1 单条查询的参数上限。

### AI 内容连接器（MCP）

- `/mcp` 提供独立 OAuth 授权的内容插件，可在普通 ChatGPT 新会话读取、添加及编辑收藏、评分、标签、藏品和存储链接。额外授权 `content:delete` 后可删除指定的媒体收藏、藏品或存储关联，删除前须核对内部 ID 和名称并取得确认；不提供源码、部署、账号或批量同步工具。
- 使用月下集管理员账户完成一次登录授权，不把现有 Agent Token 交给 ChatGPT。授权可在 `/connect/chatgpt/manage` 撤销，写入以 `chatgpt` 身份单独审计。
- 打开「设置 → MCP 连接器」可获取本站地址和 Claude Code 命令，也可逐个撤销授权。Claude、Muse 和其他兼容客户端使用同一个远程 `/mcp` 入口，桌面客户端也可通过本机回调登录。OAuth 自动注册和手动填写 Client ID 的步骤见 [内容插件安装说明](docs/CHATGPT_CONTENT_PLUGIN.md)。
- 音乐封面可通过专用 `upload_music_cover` 工具接收 ChatGPT 附图，按条目 ID 与标题核对后转换为展示图并存入 R2；需 `content:write`。不接受 ZIP 或任意外部下载地址，新版部署后需重新扫描工具。
- Agent 画廊上传与 ChatGPT 音乐封面上传共用文件内容 SHA-256 查重，跨 Nova/Hikari/Codex/ChatGPT，且仅查询当前用户。重复响应带 `duplicate: true`、`skipped` 和 `warnings[].code: "duplicate_file"`，调用方必须向用户说明。当前条目已有相同图片时跳过重复保存；不同条目或独立上传仍按原目标保存并警告，不自动合并、删除或共用文件。源文件相同但改名也能识别；视觉相似、重新压缩后的不同文件不算精确重复。
- 查重利用现有画廊 hash 与成功上传回执，并核对 R2 对象仍存在；不需要新增数据库迁移。缺失的画廊展示文件会恢复原地址并返回 `restored: true`，不误报跳过。历史无 hash/回执的图片、浏览器上传入口和 Hermes 网盘原图不在本次文件查重范围；网站不能检查外部网盘实际文件。检测发生在上传时，不增加页面轮询或自动刷新。

## Hermes Agent Skill 开发规范

以 Hermes 的 `yuexiaji-manager` 为例，“查月下集 `#42` 的进度”只读，“把 `#42` 的进度改到第 6 集”才写入。普通作品推荐不触发收藏操作。下载和原图归档交给下载 Skill。网站仓库维护 [Agent 接口](app/api/agent)，Skill 随 Hermes 单独维护。

### 编写 Skill

目录名与 Skill 名称保持一致。在 `SKILL.md` 开头用 YAML 说明能力和触发条件。下面以收藏管理为例。

```yaml
---
name: yuexiaji-manager
description: 用户明确要求查询或维护月下集收藏、画廊或存储关联时使用。普通作品推荐不触发收藏写入。
---
```

- `SKILL.md` 正文列出触发与不触发的例子、必要输入、授权范围、停止条件和回报方式，链接到对应脚本和参考文档。
- `scripts/` 放可独立测试的命令行脚本，统一处理参数校验、认证、请求、重试和回读，输出结构化结果。
- `references/` 按需收录权限表、字段说明、错误处理和合成样例。接口变化时同步更新脚本、说明、版本和测试。

### 从授权到回读

1. **核对身份** 只向配置的月下集站点发送当前 Agent 的独立 Bearer Token。先用 `GET /api/agent` 核对 `agent`、`user`、`permissions` 和 `endpoints`，只调用任务所需接口。Hikari 不能删除、操作藏品或管理标签。权限不足就停止，不借用其他 Agent、浏览器会话或 MCP 授权。凭据不进仓库、日志或回复。
2. **核对目标** 按站内 ID 读取详情并确认名称、类型。外部作品编号和上传的 `assetId` 不能代替站内 ID。目标有歧义时先确认，删除须有明确授权。只提交用户指定的改动，默认保留备注、评分和标签。画廊不传评分。只改文字时省略 `images`。
3. **带版本更新** 修改媒体（含画廊和视频）或全量替换标签时，用对应媒体详情的 `revision` 作为 `expectedRevision`。更新藏品或存储关联时，`expectedUpdatedAt` 分别取藏品的 `updatedAtMs` 或该链接的 `updatedAt`。版本冲突时重新读取并核对差异，禁止自动换成最新版本覆盖。
4. **审计与重试** 每次独立写入分配唯一的 `Idempotency-Key`，记录键、身份、目标 ID、操作和结果。超时先查 `GET /api/agent/operations?idempotencyKey=…`，按 `operation.nextAction` 等待、回读或用原键重发原请求。结果未明时禁止换键重建。核对后若需更改内容或版本，再用新键提交。
5. **验证结果** 按目标 ID 重新读取，逐项核对改动。分开报告已完成、跳过、失败和待核对的操作。批量执行时保留每项进度，断点恢复前先核对未确认项。

### 画廊上传与网盘归档

上传前先向 `/api/agent/gallery/upload` 发 GET 请求，确认 405 响应的 `uploadModes` 包含 `prepared-v1`。每张图单独发一次 POST。按[上传协议](SELF_HOSTING.md#agent-画廊上传)用 multipart 表单提交 `uploadMode=prepared-v1`、`idempotencyKey`、原文件的 `sourceSha256` 和两份静态 WebP（`display`、`wallPreview`）。请求头与表单中的幂等键须一致。原图留在网盘，保留两份 WebP 的确切字节供同键重试。

收到 200 或 201 后，核对 `ok: true`、`uploadMode`、`imageHash` 和 `thumbnailUrl`。其中 `imageHash` 必须与原图的 `sourceSha256` 一致。

| 场景 | 回执核验 |
| --- | --- |
| 指定 `galleryId` 附图 | 核对 `galleryImage` 的 `subjectId`、`imageHash`、`thumbnail` 分别与目标编号、原图摘要、`thumbnailUrl` 一致。再用 `GET /api/agent/gallery?id=…` 在 `gallery.images` 中按 `galleryImage.id` 找到同一张图并复核这三项。指定封面时还要核对 `isCover`。 |
| 明确返回 `assetId: null` | 仅接受目标画廊中已核实的同图。复用已有外链或站内图（备份恢复的 `backup-*`、浏览器生成的 UUIDv4）需为 200 且 `duplicate`、`skipped` 均为真。原位修复站内图需为 201 且 `duplicate`、`restored` 为真、`skipped` 为假。缺少字段或回读不匹配时停止并核对原操作。 |
| 省略 `galleryId` 独立上传 | `assetId` 必须是正整数。此时尚未关联作品，不能报告已附图。 |
| 收到 `duplicate_file` 警告 | 向用户说明重复。仅 `skipped: true` 表示跳过重复保存，`skipped: false` 表示已保存，`restored: true` 表示已在原地址修复。不要因重复警告或 `assetId` 为空就重传。 |

网站上传回执不返回 `objectKey`。即使旧站或历史回执含此字段，Skill 也不能依赖或对外输出它。网盘内部使用的同名字段保持原样。

Hermes 完成原图归档和完整校验后，按 [storage.v1](SELF_HOSTING.md#稳定接口) 向 `/api/agent/storage` 登记存储关联，再用 `GET /api/agent/storage?mediaId=…` 核对 `provider`、`operationKey`、`objectCount`、`totalBytes` 和 `manifestSha256`。登记超时先对账，不重复上传原图。`verified` 只表示归档校验通过，分享能否下载须单独验证。

### 回归清单

用合成数据和模拟服务覆盖以下场景，避免写入真实收藏。

- 只读请求和无关请求不写入，越权操作被拒绝，日志与输出不含凭据。
- 版本冲突、同键重放和断线恢复不会重复创建或覆盖用户原有字段。
- 附图复用、原位修复、跨作品重复和独立上传均能正确报告结果，图片数量符合预期。
- 归档登记超时后能按清单对账，重复登记不会新增同一条关联。

## 运行环境

- Node.js `>=22.19.0 <23`，`.nvmrc` 与 GitHub Actions 均使用 `22.22.2`
- Cloudflare Workers、D1、R2 和 Images
- Linux CI 安装脚本额外需要 `flock`、`curl` 和 GNU `timeout`

## 本地开发

```bash
npm ci
npm run dev
```

本地 Worker 密钥放在忽略提交的 `.dev.vars` 中。按实际使用的集成配置环境变量：

- `TMDB_API_KEY`：电影、电视剧目录搜索与详情
- `GOOGLE_BOOKS_API_KEY`：Google Books 可选 API key
- `YUEXIAJI_NOVA_TOKEN`、`YUEXIAJI_HIKARI_TOKEN`：对应 Agent 的 Bearer Token
- `YUEXIAJI_CODEX_TOKEN`：云开发环境的独立 Bearer Token；返回身份 `codex`，权限与 Nova 相同，包括媒体/画廊/视频/存储的删除、设备管理和标签管理。使用与现有 Token 不同的值，单独撤销或更换不会影响 Nova/Hikari；Hikari 权限保持原样。
- `YUEXIAJI_CREDENTIALS_ENCRYPTION_KEY`：集成凭据加密密钥；兼容旧名称 `BANGUMI_TOKEN_ENCRYPTION_KEY`
- `ANIMESCHEDULE_TOKEN`：AnimeSchedule 可选令牌；也可在账户集成设置中绑定
- `MCP_ALLOWED_REDIRECT_URIS`：用空白分隔云端 MCP 客户端的完整 HTTPS 回调地址，逐项精确匹配。已内置 ChatGPT、Claude 和 Muse 的回调。
- `MCP_ALLOWED_BROWSER_ORIGINS`：用空白分隔允许直接请求 `/mcp` 的客户端 HTTPS 来源，填写来源地址，不带路径。
- `DEFAULT_USER_ID`：单用户数据归属标识

首次安装需先应用 D1 迁移并完成管理员初始化。不要把 `.dev.vars`、网盘凭据或 Token 提交到 Git。缺少外部服务的可选密钥时，对应来源可能不可用，但不应把它当作媒体数据丢失。

线上启用 Codex 需先部署支持该身份的代码，再在现有 Worker 的 Secrets 中设置 `YUEXIAJI_CODEX_TOKEN`，并通过云环境的安全密钥设置配置同一个值，限定目标网站域名。仅在云环境填写 Token 不会注册线上凭据。接入后先请求 `GET /api/agent` 核对 `agent: "codex"` 与权限；现有 API 的 `source: "openclaw"` 字段保持兼容，身份和审计通过 `agent` 区分。

## 数据与认证边界

- `user_subjects` 是媒体主数据，`user_subject_images` 保存画廊的多张展示图片，`user_devices` 保存藏品；`/api/state` 保存界面偏好，不覆盖媒体记录。
- 浏览器缓存需要 D1 迁移 `0030_library_versions.sql`，版本表和触发器由发布流程自动建立。
- 背景构图需要 D1 迁移 `0029_background_and_library.sql`，增加背景构图偏好列和按用户、更新时间排序的收藏索引。
- `media_storage_links` 为所有媒体类型提供一对多的网盘/归档关联；只存储地址和元数据，不存原图或网盘登录凭据。
- 浏览器通过同源 `/api` 调用服务；管理端点受管理员会话保护，Agent 端点按 Bearer Token 身份和权限隔离。

## 数据库迁移

迁移文件位于 `drizzle/`。新环境或包含新迁移的版本，在部署前按目标环境执行；备份生产数据并确认目标数据库后再运行：

```bash
npx wrangler d1 migrations apply yuexiaji-db --remote --config wrangler.jsonc
```

修改 `db/schema.ts` 后，可用以下命令生成新迁移：

```bash
npm run db:generate
```

迁移不会随 `wrangler deploy` 自动执行。

## 检查与部署

```bash
npm run check
npm test
npm run deploy:built
```

`npm test` 构建 Worker 后运行本地测试，覆盖双 WebP 上传与去重、内容 MCP/OAuth、存储、放送、登录、偏好与媒体保存等。全部通过后生成发布校验记录。`npm run deploy:built` 先核对当前分支、测试产物及 D1 迁移历史，再应用远端迁移、查询表名、核对实际列定义、索引和触发器，全部通过后部署 Worker，最后只读验证 OAuth 表和线上协议。详见[部署说明](docs/GITHUB_CLOUDFLARE.md)。也可执行 `npm run deploy` 一次完成检查、构建、测试和生产部署。

### 源码入口

首页由 `app/page.tsx` 组合。导航、缓存、筛选和写入流程在 `app/components/tracker/home/`，列表与弹窗分别在同级的 `library/` 和 `dialogs/`。浏览器 API 和逐条保存队列在 `app/lib/client/`。安全设置和备份的分区组件位于 `app/components/security/` 与 `app/components/backup/`。数据归属、接口边界和部署检查见[项目说明](docs/PROJECT_CONTEXT.md)。

### 本地浏览器回归

`npm ci` 安装锁定版本的 Playwright。先执行 `npm test` 生成已测试的 Worker 与静态文件，用 `npx playwright install --only-shell chromium` 准备浏览器，再运行 `npm run test:browser`。Linux 可在安装浏览器时加 `--with-deps`。本机已安装 Chrome 或 Edge 时，可以将 `REVIEW_BROWSER` 设为 `chrome` 或 `msedge`。省略时使用 Playwright 默认 Chromium。`REVIEW_SHOTS` 可指定测试截图目录。此组独立测试以 1440×980 和 390×844 视口为主，另检查 320 至 1440 像素之间的布局断点。测试仅访问本地构建和模拟数据。每例重新创建会话、D1、R2 和浏览器上下文，拦截出站请求，不需要生产凭据。PR 和 master 检查都在同一份构建上运行浏览器回归，失败时阻止发布。

### 部署配置

生产密钥使用 `wrangler secret put` 配置，不要写入 `wrangler.jsonc`；`dist/server/wrangler.json` 是构建中间产物，生产命令使用根配置。根配置已固定当前生产账户，避免多个 Cloudflare 账户时部署到错误目标。

## GitHub 与后续更新

完整源码仓库：[KONEWS/yuxiaji](https://github.com/KONEWS/yuxiaji)，生产分支为 `master`。GitHub Actions 会检查每次推送和 Pull Request；`master` 检查通过后，使用同一次运行已测试的构建部署 Cloudflare。

首次自动部署需要在 GitHub Actions 配置 `CLOUDFLARE_API_TOKEN` Secret 与 `CLOUDFLARE_ACCOUNT_ID` Variable。配置方法、自动/手动部署和后续 Agent 操作步骤见 [GitHub 与 Cloudflare 部署说明](docs/GITHUB_CLOUDFLARE.md)。后续 ChatGPT/Codex 在具备仓库写入权限的环境中，可读取 `AGENTS.md` 后修改、测试并提交；合并或推送到 `master` 即可触发部署。

GitHub 保存源码、迁移和协作说明；D1 数据、R2 图片与生产密钥保留在 Cloudflare。`.dev.vars.example` 提供本地配置字段示例，真实 `.dev.vars`、构建产物和备份不提交。

## 主要目录

- `app/`：页面、组件、API 路由及业务逻辑
- `db/`：Drizzle schema 与 D1 访问入口
- `drizzle/`：数据库迁移
- `worker/`：认证路由保护与 Worker 入口
- `public/`：静态资源
- `tests/`：回归与 Worker 运行时测试
- `scripts/`：CI 安装及跨平台构建辅助

## 数据备份与恢复

下载备份、执行恢复、导出或合并导入收藏 JSON，以及保存或移除 Bangumi、AnimeSchedule 凭据时，需要再次输入管理员密码。已启用双重验证的账号还需输入未使用过的 TOTP 验证码。预览和取消不会执行恢复。

账户安全页提供完整备份、历史 ZIP 下载、离线 ZIP 上传及精确恢复。包含收藏、藏品、偏好、放送计划和本站图片；默认每天北京时间 04:00 自动备份，保留 14 天。连接 OpenList 后可每五天复制一份完整 ZIP 到百度网盘。恢复前先保存当前完整备份，数据库写入全部成功才提交，预览后数据变化会拒绝覆盖。旧收藏 JSON 合并导入仍兼容。详见 [备份与恢复](docs/BACKUPS.md)。

### 可选接入变量

| 变量 | 存放位置 | 省略时 |
| --- | --- | --- |
| MCP_ALLOWED_REDIRECT_URIS | Worker 变量 | 不添加自定义回调地址 |
| MCP_ALLOWED_BROWSER_ORIGINS | Worker 变量 | 不额外信任浏览器来源 |
| BACKUP_COMPONENT_ENABLED | Worker 变量 | 启用备份组件，设为 off 可停用 |
| YUEXIAJI_OPENLIST_BACKUP_TOKEN | Worker Secret | 无法认证 OpenList 备份请求 |

本地变量仅填写在未提交的 .dev.vars 文件中。
