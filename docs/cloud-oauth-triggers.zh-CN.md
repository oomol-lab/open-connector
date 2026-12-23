# 使用云端 OAuth 连接执行 OpenConnector Trigger

OpenConnector 支持使用已有的 OOMOL Cloud Authorization 连接运行 16 个 Trigger，其中轮询和推送各 8 个。请先在[支持清单](saas-oauth.md#provider-triggers)中确认服务和操作，再使用本地连接 ID 调用 [Trigger API](runtime-api.md#provider-triggers)。

## 选择事件接收方式

用户连接 Gmail 后，在工作流里选中该账号即可轮询新邮件。对于 GitHub，用户选择仓库和事件，工作流宿主提供已有的 HTTPS 回调地址。OpenConnector 自动管理第三方 Webhook 和签名密钥。两种场景都不要求用户再配置 SaaS Project Webhook 或复制 Secret。已有授权满足第三方要求时无需重新授权。

| 责任                                | 自托管工作流                                                          | 直接使用 Hosted Trigger                   |
| ----------------------------------- | --------------------------------------------------------------------- | ----------------------------------------- |
| 调用入口                            | OpenConnector 的 `/v1/providers/:service/triggers/:triggerId/execute` | OOMOL 的 `/v1/saas/trigger-subscriptions` |
| 轮询调度、业务 checkpoint 与去重    | 工作流宿主                                                            | OOMOL                                     |
| 第三方 Webhook 注册、密钥管理与验签 | OpenConnector                                                         | OOMOL                                     |
| 事件入口                            | 宿主调用 `read` 或接收第三方回调后调用 `receive`                      | 项目 Webhook 接收 `trigger.message`       |
| 宿主离线                            | 本地轮询停止，回调可用性取决于宿主                                    | 云端继续采集，按投递策略重试              |

OpenConnector 不创建、迁移或取消 Hosted 订阅，不同时启用两套投递。已有 Hosted 订阅由项目方单独管理，同一事件源在两边独立订阅可能重复消费。需要云端持续采集的应用可直接使用 [Hosted Trigger API](https://connector.oomol.com/public/saas/docs)。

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

## 权限与数据

- 运行时 Token 需要对应的 Trigger 和连接权限。无需额外授予通用 Proxy 权限。请确保云端 Provider 配置已启用 Proxy。
- OpenConnector 只能使用当前实例已保存的连接。未支持的云端操作会返回 `trigger_source_not_supported`。需要读取本地凭据或应用签名密钥的 Trigger 请使用本地连接。
- OAuth 凭据保留在云端。注册 Webhook 时，OpenConnector 通过 SaaS Proxy 将签名密钥传给第三方。请勿在宿主日志中记录密钥、完整回调 URL 或原始签名。
- 一次轮询可能产生多次 Proxy 请求。宿主遇到限流时应按上游提示退避。

## 重授权、断开和重置

存在活跃或正在删除的 Webhook 时，只能恢复同一云端绑定和同一第三方账号的授权。切换账号或断开连接前，请先取消订阅并等待清理完成。

离线执行 `reset-instance` 会移除本地云端连接及相关订阅记录，不会向第三方发送删除请求。重置前请检查订阅数量，确认哪些 Webhook 仍由原实例使用，避免误删。
