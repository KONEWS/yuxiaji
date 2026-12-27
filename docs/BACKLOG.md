# 月下集维护清单

截至 2026-12-27，P0、P1、P2 均已上线。P2 通过 [#144](https://github.com/KONEWS/yuxiaji/pull/144) 合并到 `master`（[`78646b2`](https://github.com/KONEWS/yuxiaji/commit/78646b287c3d3aa57c9d03c59f8da7321e752ee3)）。[发布流程](https://github.com/KONEWS/yuxiaji/actions/runs/52117152921)中的 609 项测试全部通过，自动部署后又通过了 22 项线上只读检查。

## 已完成

| 项目 | 结果和复查入口 |
| --- | --- |
| P0 异地恢复 | 12 月 27 日的完整副本已从网盘下载，在空白环境完成六张业务表及逐图读回。[#142](https://github.com/KONEWS/yuxiaji/pull/142) 修复长任务会话刷新中断。旧包继续保留，含重复关联的历史快照按[冲突处理说明](BACKUPS.md#旧备份中的重复存储关联)核对。 |
| P1 依赖和安全 | [#143](https://github.com/KONEWS/yuxiaji/pull/143) 更新 Node 22、Vite、Cloudflare Vite 插件、Wrangler 和 Miniflare。锁文件审计在 CI 安装前执行，版本以 [`.nvmrc`](../.nvmrc) 和[锁文件](../package-lock.json)为准。 |
| P1 备份可靠性 | 同一 PR 纳入 OpenList 错峰、有限重试和 [8 项离线测试](../tests/openlist_backup_test.py)。离线导入分页检查全部所需对象，已有 1,278 个匹配文件时图片上传请求为零。 |
| P2 恢复回归 | [合成四分包测试](../tests/backup-archive.test.mjs)核对源清单、拒绝缺包和重复包，乱序恢复后核对六张表和每个图片地址。真实副本仍按[隔离恢复演练](BACKUPS.md#隔离恢复演练)验收。 |
| P2 浏览器与说明 | [浏览器回归](../tests/browser-review.mjs)保留 Chromium 全套，WebKit 在两种宽度下复用 11 个核心流程。已同步[本地检查](PROJECT_CONTEXT.md#9-本地命令与检查基线)、[备份操作](BACKUPS.md)和[发布规则](GITHUB_CLOUDFLARE.md#日常修改与自动部署)。 |

## 继续跟进

| 事项 | 何时做、如何验收 |
| --- | --- |
| 后续网盘副本 | 更改备份格式、传输脚本、会话或恢复逻辑后，选一份新副本重新下载，核对完整 SHA-256、业务数据及所有图片。保留上一次可恢复副本。 |
| Safari 私密浏览 | Windows 上 Playwright 的 WebKit 私密上下文拒绝向 IndexedDB 写入 Blob。常规回归使用隔离的临时配置目录。有实机时核对私密浏览下打开画廊、切换大图、关闭后重进。若复现，检查缓存写入失败时能否退回网络图片。 |

## 有条件再做

| 条件 | 决定 |
| --- | --- |
| 整库迁移或异地重建需要延续操作历史 | 单独迁移幂等键、操作回执、上传用量和最近删除记录。在隔离环境核对去重、审计与保留期。日常业务 ZIP 维持现有范围。 |
| 上传持续超阈值、异常批量上传或成本需要封顶 | 在现有月度提醒基础上评估硬配额，先设计并发预占、失败释放和幂等重试。 |
| 首屏出现可重复的样式阻塞或样式体积明显增长 | 用同一设备、视口和缓存状态对比基线，确认 CSS 是瓶颈再拆分。 |
| 上游工具解除兼容限制或当前版本停止安全维护 | 分开验证 ESLint 10、TypeScript 7 和 Cloudflare Vite 插件 2。常规安全补丁照常跟进。`drizzle-kit` 和 Cloudflare 工具链的间接依赖弃用提示随上游更新复核。 |
| 出现现有规则拦不住的具体数据冲突 | 先离线盘点存量与旧包兼容性，再评估额外数据库约束。保留现有 0035 唯一索引。 |

## 销项

- P2 发布后已逐项对照旧工作区与 `78646b2`。OpenList 相关文件沿用主线版本，外观修复、回归测试和说明单独保留在本地分支。
- 旧依赖 PR [#125](https://github.com/KONEWS/yuxiaji/pull/125) 和 [#126](https://github.com/KONEWS/yuxiaji/pull/126) 均已关闭，不重开。后续更新从当前锁文件出发。
- [#136](https://github.com/KONEWS/yuxiaji/pull/136) 的工具版本文档同步、三批复审已交付项不再重复实施。尚有条件的工作保留在上表。
