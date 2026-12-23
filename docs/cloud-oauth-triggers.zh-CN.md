# 使用云端 OAuth 连接执行 OpenConnector Trigger

已支持 16 个云端 OAuth Trigger，其中轮询和推送各 8 个。[完整清单](saas-oauth.md#provider-triggers)已通过本地模拟测试，真实账号联调待完成。当前行为见 [Runtime API](runtime-api.md#provider-triggers) 和 [SaaS OAuth](saas-oauth.md)。

## 决策与用户体验

允许自托管用户用已有的 OOMOL Cloud Authorization 连接运行原生 Trigger。调用方继续使用本地连接 ID 和现有 Trigger API。OpenConnector 执行 Provider 逻辑，OOMOL 通过已有 SaaS Proxy 使用云端凭据访问第三方。首次接入先验证四个 Trigger，不承诺支持所有 Provider。

用户连接 Gmail 后，在工作流里选中该账号即可轮询新邮件。对于 GitHub，用户选择仓库和事件，工作流宿主提供已有的 HTTPS 回调地址。OpenConnector 自动管理第三方 Webhook 和签名密钥。两种场景都不要求用户再配置 SaaS Project Webhook 或复制 Secret。已有授权满足第三方要求时无需重新授权。

| 责任                                | 本方案下的自托管工作流                                                | 直接使用 Hosted Trigger                   |
| ----------------------------------- | --------------------------------------------------------------------- | ----------------------------------------- |
| 调用入口                            | OpenConnector 的 `/v1/providers/:service/triggers/:triggerId/execute` | OOMOL 的 `/v1/saas/trigger-subscriptions` |
| 轮询调度、业务 checkpoint 与去重    | 工作流宿主                                                            | OOMOL                                     |
| 第三方 Webhook 注册、密钥管理与验签 | OpenConnector                                                         | OOMOL                                     |
| 事件入口                            | 宿主调用 `read` 或接收第三方回调后调用 `receive`                      | 项目 Webhook 接收 `trigger.message`       |
| 宿主离线                            | 本地轮询停止，回调可用性取决于宿主                                    | 云端继续采集，按投递策略重试              |

本方案不创建、迁移或取消 Hosted 订阅，不同时启用两套投递。已有 Hosted 订阅由项目方单独管理，同一事件源在两边独立订阅可能重复消费。需要云端持续采集的应用可直接使用 [Hosted Trigger API](https://connector.oomol.com/public/saas/docs)。

## 第一批支持范围

| Trigger                      | 本地操作               | 接入验证重点                                              |
| ---------------------------- | ---------------------- | --------------------------------------------------------- |
| `gmail.on_message_received`  | `read`                 | 初始化、历史增量、翻页、邮件详情与读取权限                |
| `googledrive.on_file_change` | `read`                 | 文件夹校验、文件列表、分页，最终 URL 只有一个 `/drive/v3` |
| `github.on_repo_event`       | `reconcile`、`receive` | 目标仓库的 Hook 管理权限、注册、签名与删除                |
| `linear.on_issue_event`      | `reconcile`、`receive` | GraphQL 管理 Webhook、管理员权限、签名与删除              |

仅开放表中经过验证的操作。保留 Local 和 Marketplace 行为。共享事件源、资源订阅、需要本地读取第三方凭据或 OAuth 客户端密钥的实现不在首批范围。首批使用 OpenConnector 已保存的 SaaS OAuth 连接，不接收调用方临时传入的云端账号、项目密钥或任意 Proxy 请求。

## 后续覆盖范围

新增轮询包括 Airtable、Google Calendar、Google Sheets、Notion、OneDrive 和 Outlook。新增推送包括 Bitbucket、ClickUp、Help Scout、Shopify、Typeform 和 Zendesk。ClickUp 云端 Proxy 基址只包含域名，注册、更新和删除请求都需要补上 `/api/v2`。

本地 Trigger 定义与云端 OAuth 兼容性分开判断。仅支持 API Key 或自定义凭据的账号无法从云端 OAuth 目录导入。Calendly 的事件订阅要求个人访问令牌。Slack Bot 和 Intercom 使用应用级共享事件源。Box、Jira、TikTok Shop 和 Trello 的应用签名配置无法通过现有云端 OAuth 连接读取。保留这些服务的本地接入方式，不因缺少签名配置而跳过验签。

## 执行流程

### 轮询

1. 宿主按原接口发送 `{"operation":"read","config":{},"checkpoint":null}`，配置遵循本地 Trigger 定义。后续传入上次成功处理的 checkpoint。
2. OpenConnector 校验 Trigger 与连接权限，解析所选账号，运行原有 Provider 的 `poll`。Provider 每次调用 `connector.execute` 时，由 SaaS Proxy 代发固定的第三方请求。
3. 宿主消费返回的事件，成功后保存 checkpoint。若 `hasMore` 为真，继续读取下一页。失败时不推进进度，不将授权失败、限流或超时解释为空事件。切换账号时宿主需重新初始化 checkpoint。

### 推送

1. 宿主以持久 Runtime Token 调用 `reconcile`，提供稳定的 `requestKey`、Trigger 配置、`endpointUrl` 和 `active: true`。沿用已有订阅状态和并发控制。OpenConnector 生成回调 nonce 与签名密钥，经 SaaS Proxy 注册第三方 Webhook。
2. 宿主只保存返回的订阅 ID 和自身绑定信息。第三方直接回调宿主。宿主按[现有协议](runtime-api.md#provider-triggers)保留原始请求体、签名头和查询参数，调用 `receive`。OpenConnector 校验订阅归属、nonce 和签名，宿主按事件标识去重。验签不需要通过云端读取第三方凭据。
3. 重复协调同一绑定时复用已有订阅。注册超时且结果未知时，先按现有回调标识查找远端 Hook，再决定是否创建。取消时用原 ID、原绑定参数和 `active: false`，通过原账号清理远端 Hook。
4. 删除失败保留 `deleting` 并沿用维护任务重试。凭据失效时提示恢复原连接或手动清理第三方 Hook。管理员执行 `abandon` 仅停止本地自动清理，不代表远端已经删除。

## 实现边界

### 连接选择和权限

- 在 [execution-target.ts](../src/execution-target.ts) 扩展 Trigger 返回类型，允许解析 Local 和 SaaS，继续拒绝 Marketplace。保留解析前后的连接授权检查。同步检查 [TriggerRunner](../src/triggers/trigger-runner.ts) 中获取本地 credential 和排除 SaaS 存储记录的逻辑，不能只移除入口报错。
- 在本地 Trigger 定义旁声明已验证的云端操作，默认关闭。执行和维护共用同一判断。服务支持 Proxy 只是必要条件。未适配的操作在发起远端请求前返回 `trigger_source_not_supported`，提示具体限制。云端配置禁用 Proxy 时保留原有能力错误。
- 保留 `allowedTriggers`、`blockedTriggers`、`allowedConnections` 和持久 Token 规则。仅授予指定 Trigger 的调用方不需要额外的通用 Proxy 权限，也不能通过 Trigger 自定义请求路径、方法、请求头或凭据。仅允许 Provider 依据已验证配置构造请求。
- 使用保存的 `managedProjectId`、`providerConfigId`、`externalUserId` 和 `connectedAccountId`。云端授权的外部用户标识来自 OpenConnector 实例，不能替换为工作流终端用户 ID。禁止按别名、默认连接或其他项目回退。
- 按云端和第三方实际返回处理权限问题。OAuth scope 快照仅用于展示。区分项目密钥失效、账号授权过期和资源权限不足，避免把所有 403 都解释为需要重新授权。

### 传输与数据

复用 [ConnectorProxy](../src/triggers/common/proxy.ts) 和 [SaasExecutionService.executeProxy](../src/saas/saas-execution-service.ts)。本地路径保持原状。云端路径从已解析的账号读取身份，传递取消信号与现有超时预算，返回结果中的 `response`。保留第三方 HTTP 状态、响应头及数据供 Provider 判断，包括 Linear HTTP 200 中的 GraphQL 错误。区分 SaaS 请求失败与第三方业务错误，禁止降级到本地凭据。

Google Drive 有已复现的路径差异。开源 Trigger 发送 `/drive/v3/files`，云端 Proxy 基址已含 `/drive/v3`。在 Drive 的云端请求适配处将列表和文件夹详情分别映射为 `/files` 和 `/files/{id}`。保留本地路径和公开 Proxy 行为，不在通用客户端猜测或删除路径前缀。测试最终 URL、编码和查询参数。

OAuth Token、Refresh Token、OAuth 客户端密钥留在云端。第三方签名密钥由 OpenConnector 管理，注册时会随请求体经 SaaS Proxy 转发给第三方。上线前核查本地及云端日志、错误详情与追踪，确保不会记录密钥、带 nonce 的回调 URL 或原始签名。若现有代理无法满足，暂停该 Push 能力并单独评估云端调整。

云端按 Proxy 请求处理。一次轮询可能包含多页和多次详情查询。上线前记录每次空轮询、含新事件的轮询以及注册和维护的请求数，确认额度、限流和费用说明。宿主遇到限流按上游提示退避，避免无界重试。

### 连接替换与清理

复用 [订阅记录](../src/triggers/store.ts) 的 Token、连接 ID、revision、Provider 账号和请求键。仅有相同的 Provider 账号不能证明云端绑定相同。

- 在首次创建、回调处理、维护和删除时校验所有者。订阅存续期间禁止无提示切换连接来源、项目、Provider 配置或远端账号。执行中的连接发生变化时返回冲突，不能用新账号继续旧操作。
- 核查 [连接存储](../src/server/storage/connection-store.ts) 及 SaaS OAuth 完成、重连和异步清理路径。优先以存储事务保证 `active` 或 `deleting` 期间不能替换绑定或提前删除远端账号。允许同一绑定恢复授权。若无法证明绑定未变，拒绝接管，先清理旧订阅。若现有记录不足以校验，先补持久化绑定与迁移测试再开放 Push。
- 取消和维护必须使用原绑定。并发删除连接与建立订阅时，不能同时出现已删除连接和新建的有效订阅。测试远端创建已成功但本地写入失败后的重试和清理。

## 交付与验收

分两批交付，先完成共用传输与 Gmail、Drive，再开放 GitHub、Linear。每批只开放通过验收的操作，更新 Runtime API、云端 OAuth 文档和错误提示。无需新增 Hosted 订阅 API、本地调度器或第二个 Webhook 配置页面。

| 验收项     | 通过条件                                                                                                                |
| ---------- | ----------------------------------------------------------------------------------------------------------------------- |
| 权限隔离   | 仅授权指定 Trigger 和连接即可运行；直接 Proxy、未授权连接、跨项目引用和未适配操作被拒绝。拒绝时不向第三方发请求         |
| 轮询       | 既有账号新增一封邮件或变更一个文件后可读取相应事件。翻页与恢复无遗漏，处理失败后沿用旧 checkpoint，宿主可去重           |
| 推送       | 每个绑定仅创建一个 Hook，有效回调通过，篡改签名、错误 nonce 和跨 Token 调用被拒绝，重复投递可识别，取消后远端 Hook 消失 |
| 故障恢复   | 覆盖 401、403、429、超时、取消、重连、换绑、并发删除和进程重启。维护任务不会操作另一账号                                |
| 回归与隐私 | Local 和 Marketplace 行为不变。敏感值不出现在响应或日志中。全程无需创建 SaaS 项目 Webhook                               |

先用模拟 SaaS 服务验证请求、响应与失败路径，覆盖运行时路由、Provider、存储和维护任务，运行相关 Vitest 测试及 `npm run fix-check`。再用隔离的测试项目和真实账号逐个验证四条链路，记录第三方实际结果与清理情况。当前已验证代表性请求的 URL 构造和模拟 SaaS 执行链路，尚未完成真实账号端到端验证。
