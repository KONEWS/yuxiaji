# GitHub 与 Cloudflare 部署

GitHub 仓库：<https://github.com/KONEWS/yuxiaji>。应用根目录就是仓库根目录，生产分支为 `master`。

生产目标由根目录 `wrangler.jsonc` 决定：Worker `tsuki-anime-rebuild`、D1 `yuexiaji-db`、R2 `yuexiaji-assets`，以及现有 Images 绑定。后续修改先读取 `AGENTS.md` 与 `docs/PROJECT_CONTEXT.md`，再检查当前代码和 Git 状态。

## 一次性配置

GitHub Actions 需要独立的 Cloudflare 部署 Token 和 Account ID；本地 Wrangler 的登录状态不会传到 GitHub。

1. 在 Cloudflare 创建 API Token，限制到本项目所在账户。授予现有 Worker 的部署权限（Workers Editor；旧界面对应 Workers Scripts Edit），以及 D1 Edit，供迁移和表结构查询使用。仅绑定现有 R2 桶不需要额外的 R2 写权限；如以后需要修改域名或路由，再按实际需要增加对应 Zone 权限。参考 [Cloudflare GitHub Actions 说明](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/)、[Workers 权限](https://developers.cloudflare.com/workers/authorization/workers/) 与 [Token 权限](https://developers.cloudflare.com/fundamentals/api/reference/permissions/)。
   如果将 Editor 限定到指定的 `tsuki-anime-rebuild` Worker，保留账户级 **Workers Content Read-Only**（旧权限 Workers Scripts Read），用于读取账户的 `workers.dev` 子域名。该权限只增加读取范围，Worker 编辑权限仍限制在指定 Worker。历史上 Wrangler `4.92.0` 在仅有 Individual Workers Editor 时曾上传成功，但查询子域名时报 10000。遇到此类报错应先核对线上版本。参考 [子域名接口所需权限](https://developers.cloudflare.com/api/resources/workers/subresources/subdomains/methods/get/)。
2. 打开 GitHub 仓库的 **Settings → Secrets and variables → Actions**。新增 Secret `CLOUDFLARE_API_TOKEN`；新增 Variable `CLOUDFLARE_ACCOUNT_ID`，填写 `aefc1cf6e93860c276bae6bbc27888b6`（已核对包含现有 D1 和 Worker 的账户，与根配置相同）。工作流也接受同名 Account ID Secret。
3. 工作流使用 GitHub Environment `production`。可将上述配置放在该 Environment，或沿用仓库级配置。若设置 Environment 保护规则，将允许部署的分支设为 `master`；要求人工审核时，GitHub 会在每次生产部署前等待审核。
4. 在 **Actions → Check and deploy Cloudflare → Run workflow** 中选择 `master`，执行首次验证和部署。检查全部步骤的实际结果；密钥缺失会明确失败，方便识别未完成的配置。

已有管理员账户、Agent Token、外部 API key 与凭据加密密钥继续保存在 Cloudflare/D1。首次启用 OpenList 备份时，可在 production 环境设置 `YUEXIAJI_OPENLIST_BACKUP_TOKEN` Secret，工作流随同一次 Worker 发布配置此专用令牌。未提供时保留已有的 Worker Secret。其他应用密钥沿用 Cloudflare 配置。不要把 `.dev.vars`、`.env`、Wrangler OAuth 登录文件、数据库备份或网盘凭据提交到 GitHub，也不要把本地 OAuth Token 当作长期 CI 密钥。

## 两步验证密钥

生产环境使用专用的 `YUEXIAJI_TOTP_KEY_A` Secret。首次配置时用系统随机源生成 32 字节，以无填充 Base64URL 编码，通过受保护的标准输入传给 `gh secret set YUEXIAJI_TOTP_KEY_A --repo KONEWS/yuxiaji --env production`。已有值时不要重新生成覆盖。不要将值放在命令行参数、仓库、运行日志或普通变量里。

Actions 只在 production 部署任务提供密钥。部署脚本在切换前用密钥标识做 D1 聚合检查，不取出验证码种子。检查失败、密钥缺失或当前密钥无法覆盖已有记录时停止。发布工具通过临时的 0600 文件将 `YUEXIAJI_TOTP_KEYS` 与代码一起交给 Wrangler，结束后移除该文件。Worker Secret 只在运行时读取，不进入构建产物。

轮换采用两个独立的密钥槽。默认 A 用于新写入。先在空闲的 B 槽配置 `YUEXIAJI_TOTP_KEY_B`，以 A 为主发布并验证，再将 production 环境变量 `YUEXIAJI_TOTP_ACTIVE` 改为 `B`。下一次发布将 B 放在首位，保留 A 读取旧密文。不要直接替换或删除尚有记录、回退版本或恢复点依赖的密钥。回退时保留两个槽，切回兼容密文的版本。只有旧格式读取能力的历史版本不能直接接管已加密账户。

自托管 Worker 的 `YUEXIAJI_TOTP_KEYS` 按“当前密钥,上一把密钥”的顺序填写，只有一把时不加逗号。使用本地发布入口时，未提供 A、B 槽将保留已有的 Worker Secret。每个环境单独配置，不复用外部服务令牌或其他凭据的加密密钥。

### 存量迁移和回退

第二阶段发布后，由已有的每五分钟任务在 Worker 内检查管理员当前记录。它先验证原记录，再将新密文用主密钥解开并比对，最后按原记录和启用状态做条件更新。遇到重新绑定或关闭两步验证，放弃本次更新。旧的时间步、恢复码和账户设置不变。密钥不可用、密文损坏或写入失败都不会改成明文，定时任务只报告失败类别。自动备份与过期回执清理仍独立执行。

部署后等待一个调度周期，核对计划任务执行结果和存储格式。可在受信任的 D1 控制台运行下面的只读计数。单管理员开启时预期为 1、1、0，关闭时为 0、0、0。格式计数不等于密文认证，需结合下一次计划任务的成功结果检查。

```sql
SELECT count(*) AS enabled,
  count(*) FILTER (WHERE totp_secret GLOB 'totp:v1:*') AS encrypted,
  count(*) FILTER (WHERE length(totp_secret)=32 AND totp_secret NOT GLOB '*[^A-Z2-7]*') AS legacy
FROM admin_account WHERE two_factor_enabled=1;
```

密钥轮换后应等待迁移结束，再以只含目标密钥的配置执行发布前兼容检查。保留旧密钥直到回退窗口及旧备份恢复需求解除。应急回退优先使用第一阶段的兼容版本，保留能读取当前密文的密钥。不要为了回退关掉两步验证。迁移时正在使用的备份二次验证授权可能失效，重新验证即可。

## 日常修改与自动部署

建议在功能分支修改，通过 Pull Request 审阅后合并到 `master`。在具备仓库写入权限的 ChatGPT/Codex 环境中，后续 Agent 可按照同样的流程提交修改。

- 向 `master` 推送、Pull Request 和手动运行都会先执行 `npm run audit:deps`。该步骤显式开启锁文件审计，覆盖运行、开发、可选和对等依赖。遇到高危、严重漏洞或审计服务不可用时停止。普通安装保留 `.npmrc` 中的 `audit=false`，避免重复查询。
- 审计通过后执行 `npm ci`、`npm run check`、`python3 -B tests/openlist_backup_test.py` 和 `npm test`。Python 测试模拟 OpenList 连接。`npm test` 包含构建和合成四分包隔离恢复，测试不读取真实备份。
- 验证任务用 `npx playwright install --with-deps --only-shell chromium webkit` 安装锁定的浏览器与系统依赖，再用 `npm run test:browser` 在同一份构建上执行 Chromium 全套和 WebKit 桌面、手机宽度的核心回归。任一失败都会阻止上传发布产物。
- 验证和部署任务均从根目录 `.nvmrc` 读取 Node.js 版本，项目要求 `>=22.24.0 <23`。独立部署任务使用 Wrangler `4.177.0` 和根 `wrangler.jsonc` 发布分块模块。Vite 插件只负责构建，会提示忽略 Wrangler 的 `rules`、`no_bundle`，部署任务仍需这两项。
- `master` 推送（包括合并 Pull Request）通过检查后进入生产流程。验证任务用 `deployments: read` 按时间倒序查询 GitHub 的 [production 部署记录](https://docs.github.com/en/graphql/reference/deployments)。仅当最新记录明确属于 `master`、状态成功、提交是当前提交的祖先，且两次提交之间只有根目录 Markdown 或 `docs/` 内容变化时才跳过发布。前一笔代码尚未发布时，后续文档提交仍会带上全部代码差异。
- 历史查询失败、记录缺失或有歧义、最新部署未成功或提交无法核实时，保留全部生产检查和审批。手动运行在 `master` 上始终进入生产流程，其他分支只执行检查。手动回滚、外部发布或环境记录失真后须核对实际 Worker 版本，按授权手动运行最新 `master` 流程。
- 部署 job 下载同一次运行已测试的 `dist/client`、`dist/server` 和 `dist/verified-release.json`，包含构建所需隐藏文件，随后调用 `npm run deploy:built`。Cloudflare 凭据仅提供给凭据检查与部署步骤，Pull Request 检查不接收部署 Token。
- 正在执行的生产流程不会被后续推送取消。GitHub 保留最新的待运行流程；开始部署前会再核对 `master`，旧提交的重跑会停止，避免覆盖更新版本。
- 如果仓库配置了 Cloudflare Workers Builds 或其他部署服务，请只启用一个生产自动部署入口，避免同一个提交重复部署或漏掉数据库迁移。

GitHub 工作流位于 [`.github/workflows/cloudflare.yml`](../.github/workflows/cloudflare.yml)。Actions 的生产 job 记录迁移、表名查询和 Worker 版本；完成后仍需核对真实网站与本次修改涉及的 API。

## 部署顺序与数据库

本地发布前执行 `npm run audit:deps`、`npm run check` 和 `npm test`。测试开始时记录源码、配置（含 `.nvmrc` 和 `.npmrc`）、依赖锁文件、迁移与测试的摘要，构建结束后记录产物摘要。整套测试通过且两个摘要均未改变时才生成 `dist/verified-release.json`。单独运行构建不能生成完整测试记录。

`npm run verify:release` 只读核对线上分支、测试记录、Wrangler 发布位置和 D1 迁移状态。本地 Git 提交必须包含远端当前 `master`，Actions 则校验部署 job 从 GitHub 查询的最新提交。无法访问远端或分支落后时停止。请保留未提交改动，在基于最新 `master` 的工作区中完成变更和验证。避免从旧目录直接运行 Wrangler 发布。

发布前会比对根配置和产物中的账户、Worker 名称、入口、静态资源、D1 数据库和 R2 存储桶，并校验绑定名。若设置了 `CLOUDFLARE_ACCOUNT_ID`，它也必须与项目配置一致。

迁移 `0026_agent_operation_recovery.sql` 负责三列。`request_hash` 为可空 TEXT，`started_at` 为可空 INTEGER，二者均无默认值。`retry_safe` 为非空 INTEGER，默认 false。已记录正式迁移且三列一致时，允许历史库多出一条 `0026_agent_operation_request_hash.sql` 记录，无需补文件或修改迁移表。若正式记录缺失但字段已存在，先核实库的历史和备份，禁止盲目重放加列语句。

`npm run deploy:built` 使用已验证产物，严格按照项目指定顺序运行：

```bash
npx wrangler d1 migrations apply yuexiaji-db --remote --config wrangler.jsonc
npx wrangler d1 execute yuexiaji-db --remote --command "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;" --config wrangler.jsonc
npm run verify:production-schema
node scripts/deploy-cloudflare-worker.mjs
npm run verify:content-connector
```

发布脚本内部运行 `npx wrangler deploy --config wrangler.jsonc` 对应的锁定版本命令。首次配置或轮换密钥时使用已配置密钥槽的发布入口，脚本会做密钥兼容检查并附带临时密钥文件。直接调用 Wrangler 会跳过这两项。

GitHub CI 无交互运行迁移，Wrangler 会跳过确认并捕获备份；失败的迁移会回滚，此前成功的迁移保持已应用状态。参考 [D1 迁移命令](https://developers.cloudflare.com/d1/wrangler-commands/#d1-migrations-apply)。任何一步失败都会停止后续部署。

Schema 变更必须提交经过审阅的 `drizzle/*.sql` 和对应元数据。尽量采用与当前线上版本兼容的迁移；迁移已成功而 Worker 部署失败时，数据库仍保留新 Schema。涉及删表、删列或改变已有数据含义的迁移，先按项目要求安排备份与验证，再合并生产分支。表名查询用于核对数据库对象，新增/更改列还需要检查实际字段与生产 API 回读。

迁移及表名核对之后、切换 Worker 之前，`verify:production-schema` 通过只读 SQL 验证 0026 操作恢复列、0031 删除快照及到期列、0032 TOTP 时间步列、0033 标签别名列及对应迁移记录。`0033_tag_aliases.sql` 只增加可空、无默认值的 TEXT 列 `user_state.tag_aliases_json`。0031 至 0033 的列须符合迁移声明的类型、可空性和默认值。还会核对缓存版本表、18 个触发器、背景构图列、封面偏移量、收藏排序索引列顺序及四个 OAuth 表。任一不符即停止切换。

迁移 `0034_agent_upload_usage.sql` 增加三个无默认值的可空 INTEGER 列 `upload_confirmed_at`、`upload_display_bytes`、`upload_preview_bytes`。切换前还要核对其迁移记录、列定义、`agent_operations_user_upload_idx` 的列顺序及 `upload_confirmed_at IS NOT NULL` 筛选条件。回滚旧 Worker 时可以保留这些列，旧代码不会记录新上传的用量。切换后用管理员会话只读查看「Agent 上传统计」，未登录或只带 Agent Token 的 `GET /api/upload-usage` 应返回 401。不需要为验证在生产环境上传图片。

### 0035 归档唯一性检查

1. 在合并触发部署前，核对生产账户和 `yuexiaji-db` 绑定，按[存量盘点](DATA_AUDIT.md)运行 `npm run --silent audit:production-data`。确认阳性对照通过、关联总数符合预期，且 `review.repeatedArchiveKeys` 和 `review.repeatedArchiveLocations` **均为 0**。脚本退出码为 0 仍需读取这两个计数。结果不完整或存在重复时停止发布，先核对原记录并保留备份。
2. 迁移 `0035_storage_archive_uniqueness.sql` 仅新增两个局部唯一索引。若遇到重复数据，先在获授权后核实并修正冲突，再复查两项计数。只有部分索引建成且尚未登记迁移时，可通过正常发布流程重跑。两条语句均使用 `IF NOT EXISTS`，无需手动补写迁移记录。已登记 0035 的库不需重放。
3. 切换 Worker 前由 `verify:production-schema` 检查迁移记录、唯一性、列顺序和筛选条件。同名索引定义错误会阻止切换，需先核对并修复定义。发布后复查上述两项计数及关联总数。若需回退 Worker，保留索引并暂停导入含冲突的旧备份，旧版本可能误报主存储冲突或在执行恢复时才拒绝重复记录。

### 0036 回执清理索引

`0036_receipt_redact_index.sql` 依赖 0031 的 `redact_after` 列。迁移只创建非唯一索引 `agent_operations_redact_idx`，不改写回执。前两列 `redact_after, id` 对应清理顺序，后接 `status_code, action, retry_safe`。索引只收录有到期时间、状态码 200 至 499、操作非 `upload` 且 `retry_safe=0` 的行。待确认或失败的操作转为符合条件的状态后，SQLite 自动更新索引。

切换前，`verify:production-schema` 核对 0036 迁移记录、索引所属表、唯一性、列顺序和过滤条件。`IF NOT EXISTS` 不会修正同名错误定义。遇到不匹配时停止发布，先核对实际结构与迁移历史。回退旧 Worker 可以保留此索引。

本地运行 `node --test tests/receipt-redact-index.test.mjs` 检查实际两条语句的查询计划、分批顺序和模拟 D1 读行数。上线后在 D1 Insights 中分别查看快照读取和回执更新的每次读取行数，对比相似负载下的低峰小时。批量导入、上传查重和资产清理会影响全库总量，应单独核对。

### 0037 批量导入和上传查重

`0037_import_upload_lookups.sql` 创建 8 个非唯一索引，不改写现有业务行。索引占用额外空间，相关字段变更时会产生索引写入。建索引当次的读写量应与日常操作分开计量。

- `media_storage_links_parent_idx` 支持按 `media_id` 关联和外键级联。批量核对存储关联时应在 `LEFT JOIN` 的 `ON` 中同时匹配 `l.media_id = s.id AND l.user_key = s.user_key`，并在主表限制用户，保留没有关联的媒体。已有按用户和媒体查询的索引仍保留。
- 回执索引只收录成功的画廊与音乐封面上传。原图哈希通过受 JSON 有效性检查保护的表达式提取。画廊图片和封面地址另有索引。恢复后的封面先按 0028 的用户和哈希索引找地址，再与当前封面匹配。
- 画廊新建按 Pixiv 编号、来源地址、Twitter 来源和元数据原图哈希依次检查。非空来源字段分别建索引。旧元数据出现转义键、重复键或需要裁剪的值时，保留候选并交给原来的 JavaScript 解析规则判断。

切换 Worker 前，`verify:production-schema` 对照 0037 迁移记录和全部建索引语句，保留 JSON 路径大小写及筛选字面量，并单独核对 `restored_cover_hash_lookup`。遇到同名错列、错误表达式或部分应用时先核实结构与迁移历史。旧 Worker 可以保留新增索引运行。

本地运行 `node --test tests/import-upload-reads.test.mjs` 和 `npm run test:storage` 检查分块冲突、外键关联、实际查重 SQL 及旧数据兼容性。发布后用 D1 Insights 对比相同规模的自然导入和上传，分别查看每次读取行数、调用次数和写入量。按命中、未命中及是否需要回查独立上传分开比较，避免重复发起生产导入来测量。

### 0038 和 0039 限流与删除快照

`0038_agent_request_slots.sql` 新建空表。创建时间和请求编号组成主键，使用 `WITHOUT ROWID`。Drizzle 生成迁移后须保留此存储方式。表只保存处理中请求的限流信息，正常结束即可释放。异常中断的预留在超过 15 分钟窗口后由后续请求回收。401 失败记录仍写入 `admin_auth_logs`，旧版已记录的失败也参与计数。临时表不进入收藏和全站业务备份。

`0039_deletion_snapshot_lookup.sql` 只为 `deletion_snapshot IS NOT NULL` 的操作建立 `(user_key, id)` 索引，供恢复列表和清理前的两次引用核对使用。创建时会读取已有操作记录，之后只维护有快照的索引项。线上统计应单独标出建索引时段。

两项迁移均可重复执行。切换前 `verify:production-schema` 核对迁移记录、临时表完整定义、索引列顺序和条件。同名错误定义会拦截部署。回滚 Worker 可保留两项结构。旧版只识别审计表中的失败记录，回滚时应留意尚在处理的请求和未转入审计表的预留。

按[用量验证](D1_PERFORMANCE.md)运行隔离测试。上线后分开观察成功请求、401、429、全量列表、筛选列表和备份。用相似规模的请求比较每次读取和写入，保留按时段汇总的总量。避免在生产环境制造失败登录、编辑或删除来测量。

### 0040 备份封面地址索引

`0040_backup_cover_aliases.sql` 增加一个非唯一部分索引 `agent_operations_cover_alias_idx`。它只收录成功上传的本地封面地址中与自身操作编号不一致的记录。键为用户和完整地址。迁移需要读取已有操作，建索引时的读写量应单独记录。普通新上传沿用主键，复用地址的回执可能增加一次索引写入。

切换前 `verify:production-schema` 校验 0040 迁移记录和完整索引定义，包括 JSON 字段大小写、地址表达式与筛选条件。若发布失败，旧 Worker 可以继续使用 0037 的哈希索引，保留 0040 即可。新 Worker 需要 0040，不能提前移除。发布后分别核对上传回执分支和[完整备份封面反查](D1_PERFORMANCE.md#备份封面地址反查)，按当前地址数量、复用和恢复情况解释用量。

### 0041 自动备份表版本

`0041_backup_table_versions.sql` 在 `library_versions` 增加 `backup_subjects`、`backup_images`、`backup_links` 和 `backup_airing`，一次性初始化编号 1 的版本记录。藏品沿用独立的 `devices`。迁移替换四张表共 12 个增删改触发器，将表版本和现有浏览器缓存版本写在同一条 UPDATE 中。动画收藏变动仍会刷新浏览器日历，但不使放送计划表本身失效。

切换前检查 0041 登记、四列定义、五个版本标记的初始化情况和参与复用的 15 个触发器定义。结构验证只接收版本初始化计数。若迁移成功而 Worker 未切换，旧 Worker 可以继续使用原来的字段和完整导出，保留新增字段及触发器。新 Worker 依赖 0041。以后修改这些触发器时，同步检查 `app/lib/backup/snapshot-versions.ts` 和版本失效范围。

发布后分别核对首次全量快照和后续定时快照，按当日有变化的表解释读量。区分[快照导出](D1_PERFORMANCE.md#自动备份业务快照)、[封面反查](D1_PERFORMANCE.md#备份封面地址反查)和同时运行的过期回执清理、两步验证检查。勿在生产环境人为编辑数据测试失效。

### 发布后验证

发布后，`verify:content-connector` 再次确认四个 OAuth 表的实际列，核对匿名版本请求返回 401。画廊上传探测须返回 405、`Allow: POST`、禁用缓存及 `uploadModes: ["prepared-v1"]`。随后核对线上 discovery、Muse 的回调和浏览器来源配置、匿名 MCP 拒绝及连接管理登录边界。检查不创建授权、不访问或修改收藏。若仅发布后验证失败，先核对 Worker 版本并单独重跑验证。

GitHub 保存源码、迁移、测试和配置。生产 D1 数据、R2 图片、管理员信息与密钥保存在原有 Cloudflare 资源中；更换账户或新建环境时，需要另行迁移数据并配置资源绑定和密钥。

## 后续 Agent 操作清单

1. 读取项目协作说明并核对 `git status`，保留其他会话尚未提交的工作。
2. 基于最新 `master` 修改源码；有 Schema 修改时生成、审阅并提交迁移。
3. 按[本地检查](PROJECT_CONTEXT.md#9-本地命令与检查基线)运行依赖审计、类型与 lint、OpenList 离线测试、常规测试和浏览器回归。修复失败后重测。
4. 推送功能分支并创建 Pull Request；在获得合并授权后合并到 `master`，或按用户已授权的方式直接推送 `master`。
5. 等待对应 Actions 检查和生产部署完成，记录实际 Worker 版本，并检查本次修改的线上行为。工作流失败时读取具体失败步骤，不把源码推送成功视为部署完成。

## 发布异常与人工回滚

1. 发布校验通过后、迁移前，部署脚本用锁定的 Wrangler 读取最近部署，将当前 Worker 版本及流量比例写入 Actions 摘要。读取失败时停止本次发布。首次部署没有可回退版本。
2. 发生异常时暂停后续发布，记录运行编号、提交、失败步骤、摘要及迁移记录。只读执行 `npx wrangler deployments list --config wrangler.jsonc`，核对目标和当前版本。若尚未切换 Worker，无需回滚 Worker。
3. 确认旧代码兼容现有 D1、绑定和对象格式，核实备份可用。版本混合分流、缺少版本、绑定已变或迁移不兼容时停止，单独评估前向修复。回滚 Worker 不会还原 D1、R2 或网盘文件。禁止自动回退迁移、删除迁移记录或直接导入备份。
4. 仅在管理员明确授权本次生产回滚且记录为单版本 100% 时，使用有权限的账号运行 `npx wrangler rollback <部署前版本ID> --config wrangler.jsonc`。逐项核对交互提示。不可用时通过修复 PR 恢复。
5. 再次核对部署列表，按目标版本运行适用的只读协议和迁移检查，检查登录、收藏列表、展示图、存储关联及错误趋势。记录结果，确认后恢复正常发布。不要重跑旧提交绕过 master 校验。
