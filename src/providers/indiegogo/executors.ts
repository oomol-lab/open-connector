import type { ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { ProviderActionHandlers, ProviderActionSources, ProviderRuntimeHandler } from "../provider-executors.ts";

import { defineProviderExecutors, mapProviderActionSources } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  ProviderRequestError,
  providerUserAgent,
  readProviderErrorBody,
  runProviderRequest,
} from "../provider-runtime.ts";

interface Context {
  fetcher: typeof fetch;
  signal?: AbortSignal;
}

const paths: ProviderActionSources<"indiegogo", string> = {
  get_creator: "/api/public/creators/getCreator",
  list_active_crowdfunding_projects: "/api/public/projects/getActiveCrowdfundingProjects",
  get_crowdfunding_project: "/api/public/projects/getCrowdfundingProject",
};
async function execute(input: Record<string, unknown>, context: Context, name: string, path: string): Promise<unknown> {
  const url = new URL(path, "https://www.indiegogo.com");
  if (input.urlName !== undefined) url.searchParams.set("urlName", String(input.urlName));
  const payload = await runProviderRequest({ label: "Indiegogo", signal: context.signal }, async (signal) => {
    const response = await context.fetcher(url, {
      headers: { "accept": "application/json", "user-agent": providerUserAgent },
      redirect: "manual",
      signal,
    });
    if (!response.ok)
      throw new ProviderRequestError(
        response.status,
        `Indiegogo request failed with status ${response.status}`,
        await readProviderErrorBody(response, "Indiegogo", signal),
      );
    return response.json() as Promise<unknown>;
  });
  return name === "list_active_crowdfunding_projects"
    ? { projects: payload }
    : name === "get_creator"
      ? { creator: payload }
      : { project: payload };
}

const handlers: ProviderActionHandlers<"indiegogo", ProviderRuntimeHandler<Context>> = mapProviderActionSources(
  "indiegogo",
  paths,
  (name, path) => (input, context) => execute(input, context, name, path),
);

export const executors: ProviderExecutors = defineProviderExecutors<Context>({
  service: "indiegogo",
  createContext: (context, fetcher) => ({ fetcher, signal: context.signal }),
  skipDnsValidation: true,
  handlers,
});

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service: "indiegogo",
  baseUrl: "https://www.indiegogo.com",
  auth: { type: "none" },
  skipDnsValidation: true,
  customizeRequest({ headers }) {
    headers.set("accept", "application/json");
  },
});
