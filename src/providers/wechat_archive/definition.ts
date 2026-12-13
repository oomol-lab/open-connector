import type { ProviderDefinition } from "../../core/types.ts";

import { wechatArchiveActions } from "./actions.ts";

/** Local archive reads require Node.js filesystem support. */
export const nodeOnly = true;
export const provider: ProviderDefinition = {
  service: "wechat_archive",
  displayName: "WeChat (Export Archive)",
  description:
    "Read received WeChat Capture exports: conversations, message search, quoted and forwarded content, and attachments. Converts supported WXGF images to PNG for downloads. Source exports in ~/WeChat-Archive stay read-only; contact names and unread counts may be unavailable.",
  categories: ["Communication"],
  authTypes: ["no_auth"],
  auth: [{ type: "no_auth" }],
  homepageUrl: "https://www.wechat.com",
  actions: wechatArchiveActions,
};
