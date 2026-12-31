# Gmail OAuth 和 SDK 接入教程

本教程使用**本地 OAuth 应用**。如果使用 SaaS 托管 Gmail 账号，请先配置 project 和 provider config，再通过标准连接请求接口发起授权，不传自定义 client。第三方 token 和执行保留在 SaaS，重连沿用已有连接来源。参见 [SaaS OAuth 操作说明](saas-oauth.md)和[程序化连接](programmatic-connections.md)。

这篇教程从你已经拥有 Gmail OAuth client 开始，不包含在 Google Cloud 创建或配置 OAuth app 的步骤。OpenConnector 只需要这个 OAuth app 的 `clientId`、`clientSecret`，以及它允许当前 runtime 使用的 redirect URI。

## 前置条件

- 本地 OpenConnector runtime 可以在 Node.js 22 或更新版本上运行。
- 你已经有 Gmail OAuth `clientId` 和 `clientSecret`。
- Gmail OAuth app 已经允许当前 runtime 的 redirect URI。这个 URI 是当前 runtime origin 加上 `/oauth/callback`。

如果 runtime 通过 tunnel 或其他公网 origin 访问，启动前先设置 `OOMOL_CONNECT_ORIGIN`。redirect URI 会基于这个 origin 拼接 `/oauth/callback`。

```bash
OOMOL_CONNECT_ORIGIN="https://your-runtime.example" npm run dev
```

普通本地开发可以直接启动 runtime：

```bash
npm install
npm run dev
```

下面的示例默认使用 `http://localhost:3000`。如果你配置了 `OOMOL_CONNECT_ADMIN_TOKEN` 或 runtime token，对应的 admin 请求和 `/v1` 请求需要加上 `Authorization: Bearer ...` header。

同一个 runtime 里的所有服务共用同一个 OAuth redirect URI。给 Gmail OAuth app 配置当前 runtime origin 加 `/oauth/callback`。默认本地 origin 下是：

```txt
http://localhost:3000/oauth/callback
```

## 1. 保存 Gmail OAuth Client

打开本地控制台 `http://localhost:3000`，进入 Gmail provider 页面，点击 **Configure OAuth
Client**。把 Gmail OAuth `clientId` 填入 **Client ID**，把 `clientSecret` 填入 **Client
Secret**，然后点击 **Save OAuth Client**。

![Gmail OAuth client 表单](../assets/gmail-oauth-client.png)

保存后，Gmail provider 页面应允许你继续发起连接流程。

## 2. 授权 Gmail 账号

OAuth client 配置完成后，Gmail provider 页面会显示 **Connect Gmail**。点击这个按钮启动 OAuth
授权流程。

![Gmail 连接按钮](../assets/gmail-connect.png)

在浏览器里完成 Gmail consent。Gmail 跳回 runtime 后，OpenConnector 会把 OAuth credential 保存为默认 Gmail connection。

回调完成后，Gmail provider 页面会显示已通过 OAuth 连接。

![Gmail 连接成功状态](../assets/gmail-connected.png)

## 3. 创建 Runtime Token

从你自己的代码调用 runtime 前，先在本地控制台创建 runtime token。打开 Access 页面，点击 **Create Token**，给 client 命名，然后复制只显示一次的 token。

![创建 runtime token 弹窗](../assets/create-runtime-token.png)

在运行你的应用的 shell 里设置这个 token：

```bash
export OOMOL_CONNECT_RUNTIME_TOKEN="oct_..."
```

## 4. 用 HTTP 验证 Gmail Action

使用上一步创建的 runtime token，通过 runtime API 调用一个 Gmail Action：

```bash
curl -s -X POST http://localhost:3000/v1/actions/gmail.search_threads \
  -H "authorization: Bearer $OOMOL_CONNECT_RUNTIME_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"input":{"query":"newer_than:7d","maxResults":5}}'
```

## 5. 用 SDK 调用 Gmail

在你的 TypeScript 项目里安装 SDK：

```bash
npm install @oomol-lab/connector
```

自托管 OpenConnector runtime 使用 `OpenConnector`。`baseUrl` 是 server origin，不是 `/v1` URL。传入前面创建的 runtime token。

```ts
import { OpenConnector } from "@oomol-lab/connector";

const open = new OpenConnector({
  baseUrl: process.env.OPENCONNECTOR_BASE_URL ?? "http://localhost:3000",
  runtimeToken: process.env.OOMOL_CONNECT_RUNTIME_TOKEN,
});

const { threads } = await open.execute("gmail.search_threads", {
  query: "newer_than:7d",
  maxResults: 5,
});

console.log(threads);
```

namespace 写法调用的是同一个 Action：

```ts
const { threads } = await open.gmail.search_threads({
  query: "from:someone@example.com",
  maxResults: 5,
});
```

如果希望获得精确的 Gmail Action 类型，可以安装可选的 types 包，并在进程里导入一次 Gmail registry：

```bash
npm install -D @oomol-lab/connector-types
```

```ts
import "@oomol-lab/connector-types/gmail";
```

## 6. 添加附件和内嵌图片

Gmail 的发送、创建草稿和回复接口均接受 `attachments`。内嵌图片通过 `contentId` 与 HTML 中的
`cid:` 引用对应。Markdown 渲染、业务素材读取以及图片地址转 CID 由调用方完成，再把处理好的 HTML
和文件内容传给 connector。

沿用上一节的 `open`，并准备本地 `logo.png` 和 `report.pdf`：

```ts
import { readFile } from "node:fs/promises";

const { draftId } = await open.execute("gmail.create_email_draft", {
  to: "recipient@example.com",
  subject: "Report",
  body: '<p>Please see the attached report.</p><img src="cid:logo" alt="Logo">',
  isHtml: true,
  attachments: [
    {
      filename: "logo.png",
      mimeType: "image/png",
      contentBase64: (await readFile("./logo.png")).toString("base64"),
      contentId: "logo",
      disposition: "inline",
    },
    {
      filename: "report.pdf",
      mimeType: "application/pdf",
      contentBase64: (await readFile("./report.pdf")).toString("base64"),
    },
  ],
});

await open.execute("gmail.update_draft", { draftId, subject: "Updated report" });
```

上面创建的是新邮件草稿，仅修改主题会保留原 MIME 正文、附件和内嵌图片。`gmail.send_draft` 原样发送已保存的草稿。

每个附件必须且只能指定一种内容来源：`contentBase64`，或引用 `POST /api/files` 上传结果的
`file: { fileId }`。`filename` 和 `mimeType` 可以覆盖中转文件的元数据。`contentId` 不带 `cid:`
前缀或尖括号；指定它时 disposition 默认是 `inline`，否则默认是 `attachment`。

`update_draft` 的更新规则：

- 省略 `attachments` 保留已有附件和内嵌图片；传入列表替换全部附件和内嵌图片；传入 `[]` 清空。
  删除或替换 CID 图片时，应同步修改 HTML 引用。
- 同时省略 `body` 和 `messageBody` 保留已有纯文本与 HTML 双正文；传入正文则替换成一份正文，
  省略 `isHtml` 会继承原正文类型（存在 HTML alternative 时使用 HTML）。纯文本请显式指定
  `isHtml: false`，HTML 请指定 `isHtml: true`。空字符串清空正文。指定 `isHtml` 时必须提供替换正文。
- 未传入的可编辑邮件头保持不变；新邮件草稿的空主题或空收件人字段用于清除对应值。回复草稿的主题必须与关联会话匹配。对于无法安全处理或有歧义的
  MIME 结构，内容更新会报错，不会静默丢弃内容。

connector 最多接受 100 个附件，附件解码后合计不超过 25,000,000 字节，包含编码开销的完整 MIME
邮件不超过 35,000,000 字节。Gmail 仍可能施加账号或内容限制。

## 7. 创建并发送回复草稿

将原邮件的 Gmail 资源 ID 传给 `replyToMessageId`。connector 会读取原邮件头，补齐省略的回复收件人和主题，
并构建 `In-Reply-To` 和 `References`。同时提供 `threadId` 时，它必须与原邮件所属线程一致。
仅提供 `threadId` 时，选择会话中最近的非草稿邮件。目标邮件缺少可用的 RFC `Message-ID` 邮件头时，
创建或发送回复前会报错。

```ts
const draft = await open.execute("gmail.create_email_draft", {
  replyToMessageId: originalMessageId,
  body: "Thanks for the report. I will review it today.",
});

const updated = await open.execute("gmail.update_draft", {
  draftId: draft.draftId,
  body: "Thanks for the report. I will send feedback tomorrow.",
});

// This call sends an email and removes the saved draft.
const sent = await open.execute("gmail.send_draft", { draftId: updated.draftId });
console.log(sent.messageId, sent.threadId);
```

普通编辑保留回复关系和已有附件。提供主题时，忽略开头的 `Re:` 前缀后必须与会话主题匹配。
要切换回复对象，在 `update_draft` 中传入 `replyToMessageId` 或不同的 `threadId`；connector 会重建回复头，
未提供主题时使用新目标邮件的回复主题。更新时省略收件人会保留已有值，因此切换到不同会话时应明确传入收件人。

各 ID 的含义不同：

- `draftId` 标识保存的草稿，更新时保持不变。
- `messageId` 标识草稿内部当前的 Gmail 邮件，内容替换后会变化。发送后 Gmail 删除草稿，返回新的已发送邮件 ID。
- `threadId` 标识 Gmail 会话，保存执行结果时使用返回值。
- RFC `Message-ID` 是用于回复关联的邮件头，与 Gmail `messageId` 不同。

`send_email`、两个回复接口和 `send_draft` 返回 Gmail 提供的已发送邮件及线程 ID。
两个草稿创建接口和 `update_draft` 返回草稿 ID 及当前邮件、线程 ID。缺失的可选 ID 会省略；
`send_draft` 保留缺失时返回 `threadId: null` 的行为。`list_drafts` 默认返回邮件 ID，
设置 `verbose: true` 时返回完整邮件详情。

OAuth 的 `gmail.modify` 可以覆盖上述流程。使用窄权限时：

| 操作                       | Scopes                              |
| -------------------------- | ----------------------------------- |
| 发送新邮件                 | `gmail.send`                        |
| 回复已有邮件或线程         | `gmail.readonly` 和 `gmail.send`    |
| 创建、编辑或发送普通草稿   | `gmail.compose`                     |
| 创建回复草稿或切换回复对象 | `gmail.readonly` 和 `gmail.compose` |

完整 scope 名称以 `https://www.googleapis.com/auth/` 开头。草稿接口只有解析回复目标时才额外需要读取权限；
普通草稿的创建和编辑无需读取草稿以外的邮件。仅有 `gmail.send` 不能调用 Gmail 的 `drafts.send`。
授权前配置 OAuth client 的 `requestedScopes`；已有账号的授权不足时需要重新连接。

以上是操作所需的权限。OpenConnector 验证连接时还会调用 Gmail 的 `users.getProfile`，
该接口接受 `gmail.compose` 和 `gmail.readonly`，但不接受仅有 `gmail.send` 的授权。
用于发送新邮件的连接应同时请求 `gmail.readonly` 和 `gmail.send`，或使用 `gmail.compose`、`gmail.modify`。

## 8. 批量读取邮件、移入垃圾箱或从垃圾箱恢复

每次传入 1–50 个不同的 Gmail 邮件 ID，不能使用线程 ID 或 RFC `Message-ID` 邮件头。
每封邮件都会占用 Gmail 配额。三个批量操作都按输入顺序返回逐项结果，并提供相同的计数字段：

```ts
const batch = await open.execute("gmail.batch_get_messages", {
  messageIds: [firstMessageId, secondMessageId],
  detail: "summary",
});

for (const item of batch.results) {
  if (item.outcome === "succeeded") console.log(item.messageId, item.message?.subject);
  else console.warn(item.messageId, item.outcome, item.status, item.code, item.retryAfterSeconds);
}
```

- `gmail.batch_get_messages` 需要读取权限（`gmail.readonly` 或 `gmail.modify`）。默认的 `summary`
  返回主题、发件人和标签等摘要信息。将 `detail` 设为 `full` 可额外获取提取出的纯文本或 HTML 正文
  和附件元数据，不包含附件内容。如果 Gmail 响应超过 4 MiB，请减少每批邮件数或改用摘要。
- `gmail.batch_move_to_trash` 将选中的邮件移入垃圾箱，属于破坏性操作，但不会永久删除邮件。
  `gmail.batch_untrash_messages` 将邮件移出垃圾箱。两者都需要 `gmail.modify`，且只接受 `messageIds`。

即使调用成功，也要检查 `succeeded`、`failed`、`unknown` 计数和对应的 `results`。
`unknown` 表示 Gmail 未确认该项的状态。批量移入或移出垃圾箱的请求发出后，如果 connector 内部超时，
每封邮件的结果都会标记为 `unknown`。如果调用方取消请求，即使 Gmail 已执行操作，也可能收不到结果。
这两种情况下都应先检查邮箱再决定是否重试。connector 不会自动重试整个批次。

## 9. 转发邮件或下载原始邮件

```ts
const forward = await open.execute("gmail.create_forward_draft", {
  messageId: originalMessageId,
  to: "reviewer@example.com",
  body: "Please review the attached message and its files.",
});
console.log(forward.draftId);
```

在 Gmail 中检查草稿后，可调用 `gmail.send_draft` 发送。要跳过草稿直接转发，请用相同的输入调用
`gmail.forward_email`。必须明确指定 `to`。`to`、`cc` 和 `bcc` 均接受单个邮箱地址或非空地址数组。
转发附言默认为纯文本，设置 `isHtml: true` 可使用 HTML。传入 `subject` 可替换默认带 `Fwd:` 前缀的主题。

connector 会创建一封新邮件，不会沿用原邮件的收件人或设置回复关联邮件头。原邮件以 `forwarded.eml`
附件的形式转发，保留原邮件的 From、To、Cc、Date、Subject 和 MIME 内容，包括内嵌图片和附件。
转发时会移除原邮件顶层的 Bcc 和投递信息邮件头。**正文和附件内容不会脱敏。**
原邮件不得超过 25,000,000 字节，邮件头必须在前 256 KiB 内结束。转发后的完整邮件不得超过 35,000,000 字节。

要下载未经修改的原始邮件，请用 `{ messageId: originalMessageId }` 调用 `gmail.get_raw_message`。
返回的临时中转文件 `message.eml` 包含 `fileId`、`downloadUrl`、`name`、`mimeType` 和 `sizeBytes`。
需要启用中转存储，文件受其大小限制、访问控制和有效期约束。与转发附件不同，原始文件保留 Gmail 提供的全部邮件头，
请妥善保管。

`gmail.modify` 可以覆盖上述操作。使用窄权限时，读取原邮件需要 `gmail.readonly`，
创建转发草稿还需要 `gmail.compose`，直接转发还需要 `gmail.send`。

## 常见问题

- `redirect_uri_mismatch`：确认 Gmail OAuth app 允许当前 runtime origin 加 `/oauth/callback`。
- `oauth_client_config_not_found`：启动授权前，先在本地控制台保存 Gmail OAuth client。
- `connection_not_found`：先在浏览器里完成授权，再调用 Gmail Action。
- `unauthorized`：在 Access 页面创建 runtime token，并通过 `OOMOL_CONNECT_RUNTIME_TOKEN` 传给 SDK。
- `insufficient_permissions`：OAuth app 具备 Action 所需 scope 后，重新授权 Gmail。
