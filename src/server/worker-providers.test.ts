import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { readProviderAllowlist } from "../../scripts/provider-allowlist.ts";
import { excludedServices, executorModules as workers } from "../providers/registry.cloudflare.generated.ts";
import { executorModules as node } from "../providers/registry.generated.ts";
import { checkBilibili, checkWeixin } from "./worker-probe/media.ts";
import { checkAliyunOss } from "./worker-probe/oss.ts";

describe("cross-runtime provider actions on Node", () => {
  it("validates credentials and signs all OSS actions", checkAliyunOss);
  it("signs single and multipart video uploads", checkBilibili);
  it("round-trips Weixin media including aligned and empty files", checkWeixin);
});

describe("built-in provider coverage", () => {
  it("keeps the complete Node registry on Workers unless the operator selects a subset", () => {
    const selected = readProviderAllowlist() ?? Object.keys(node);
    expect(Object.keys(workers).sort()).toEqual(selected.sort());
    expect([...Object.keys(workers), ...excludedServices].sort()).toEqual(Object.keys(node).sort());
  });

  it.each([
    "generic_imap",
    "netease_mail",
    "netease_enterprise_mail",
    "qq_mail",
    "bilibili",
    "weixin_bot",
    "sftp",
    "aliyun_oss",
  ])("loads the catalog actions for %s", async (service) => {
    const { actions } = JSON.parse(await readFile(`catalog/apps/${service}.json`, "utf8")) as {
      actions: { id: string }[];
    };
    const { executors } = await (workers[service] ?? node[service]!)();
    expect(Object.keys(executors).sort()).toEqual(actions.map(({ id }) => id).sort());
  });
});
