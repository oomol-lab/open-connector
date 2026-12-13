import type { ProviderExecutors } from "../../core/types.ts";

import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { defineProviderExecutors } from "../provider-executors.ts";
import { ProviderRequestError } from "../provider-runtime.ts";
import { WechatArchive } from "./archive.ts";
import { WechatImages } from "./images.ts";
import { wechatArchiveHandlers } from "./runtime.ts";

const archive = new WechatArchive(
  process.env.WECHAT_ARCHIVE_PATH?.trim()
    ? resolve(process.env.WECHAT_ARCHIVE_PATH.trim())
    : join(homedir(), "WeChat-Archive"),
);
const images = new WechatImages();
export const executors: ProviderExecutors = defineProviderExecutors({
  service: "wechat_archive",
  handlers: wechatArchiveHandlers,
  createContext(context) {
    if (process.env.OOMOL_CONNECT_ENABLE_WECHAT_ARCHIVE !== "1") {
      throw new ProviderRequestError(
        403,
        "This provider is disabled. Set OOMOL_CONNECT_ENABLE_WECHAT_ARCHIVE=1 on the host to enable it.",
      );
    }
    return { archive, images, transitFiles: context.transitFiles, signal: context.signal };
  },
  fallbackMessage: "WeChat archive read failed",
});
