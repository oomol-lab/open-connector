import type { CredentialValidators, ExecutionContext, ProviderExecutors } from "../../core/types.ts";
import type { ProviderProxyExecutor } from "../../core/types.ts";
import type { ProviderOAuthRuntime } from "../../oauth/oauth-token.ts";
import type { ProviderActionHandlers } from "../provider-executors.ts";
import type { ProviderFetch } from "../provider-runtime.ts";
import type { MondayActionHandler } from "./runtime-common.ts";

import {
  selectOAuthRevocationToken,
  readOAuthRevocationPayload,
  requestTokenRevocation,
} from "../../oauth/oauth-token.ts";
import {
  combineProviderActionHandlers,
  defineProviderExecutors,
  mapProviderActionSources,
} from "../provider-executors.ts";
import {
  createProviderProxyUrl,
  normalizeProviderProxyHeaders,
  readProviderProxyErrorMessage,
  readProviderProxyResponse,
  toProviderProxyError,
} from "../provider-proxy.ts";
import { createProviderFetch, ProviderRequestError, providerUserAgent } from "../provider-runtime.ts";
import { mondayAutomationActionHandlers } from "./runtime-automation.ts";
import { mondayCollaborationActionHandlers } from "./runtime-collaboration.ts";
import { mondayApiUrl, mondayApiVersion, validateMondayCredential } from "./runtime-common.ts";
import { mondayDiscoveryActionHandlers } from "./runtime-discovery.ts";
import { mondayEnterpriseActionHandlers } from "./runtime-enterprise.ts";
import { mondayFormsActionHandlers } from "./runtime-forms.ts";
import { mondayItemActionHandlers } from "./runtime-items.ts";
import { mondayStructureActionHandlers } from "./runtime-structure.ts";

const service = "monday";
const mondayFetch = createProviderFetch({ skipDnsValidation: true });

interface MondayActionContext {
  apiKey: string;
  fetcher: ProviderFetch;
}

const runtimeActionHandlers: ProviderActionHandlers<"monday", MondayActionHandler> = combineProviderActionHandlers<
  "monday",
  MondayActionHandler
>(
  service,
  mondayAutomationActionHandlers,
  mondayCollaborationActionHandlers,
  mondayDiscoveryActionHandlers,
  mondayEnterpriseActionHandlers,
  mondayFormsActionHandlers,
  mondayStructureActionHandlers,
  mondayItemActionHandlers,
);

const actionHandlers = mapProviderActionSources(
  service,
  runtimeActionHandlers,
  (actionName, handler) => (input: Record<string, unknown>, context: MondayActionContext) =>
    handler(
      {
        apiKey: context.apiKey,
        actionName,
        input,
      },
      context.fetcher,
    ),
);

export const executors: ProviderExecutors = defineProviderExecutors<MondayActionContext>({
  service,
  handlers: actionHandlers,
  skipDnsValidation: true,
  async createContext(context: ExecutionContext, fetcher: ProviderFetch): Promise<MondayActionContext> {
    const authorization = await mondayAuthorization(context);
    return {
      apiKey: authorization,
      fetcher,
    };
  },
});

export const proxy: ProviderProxyExecutor = async (input, context) => {
  try {
    const authorization = await mondayAuthorization(context);
    const url = createProviderProxyUrl(new URL(mondayApiUrl).origin, input.endpoint, input.query);
    const headers = normalizeProviderProxyHeaders(input.headers);
    headers.set("authorization", authorization);
    headers.set("api-version", mondayApiVersion);
    headers.set("user-agent", providerUserAgent);

    const init: RequestInit = {
      method: input.method,
      headers,
      signal: context.signal,
    };
    if (input.body !== undefined) {
      init.body = typeof input.body === "string" ? input.body : JSON.stringify(input.body);
      if (!headers.has("content-type") && typeof input.body !== "string") {
        headers.set("content-type", "application/json");
      }
    }

    const response = await mondayFetch(url, init);
    if (!response.ok) {
      const text = await readProviderProxyErrorMessage(response, "");
      throw new ProviderRequestError(
        response.status,
        text || `monday request failed with HTTP ${response.status}`,
        undefined,
        "provider_error",
      );
    }

    return { ok: true, response: await readProviderProxyResponse(response) };
  } catch (error) {
    return toProviderProxyError(error, "monday request failed");
  }
};

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher }) {
    return validateMondayCredential({ apiKey: input.apiKey }, fetcher);
  },
  async oauth2(input, { fetcher }) {
    return validateMondayCredential({ apiKey: "Bearer " + input.accessToken }, fetcher);
  },
};

async function mondayAuthorization(context: ExecutionContext): Promise<string> {
  const credential = await context.getCredential(service);
  if (credential?.authType === "oauth2") return "Bearer " + credential.accessToken;
  if (credential?.authType === "api_key") return credential.apiKey;
  throw new ProviderRequestError(401, "Configure monday credentials first.");
}

export const oauth: ProviderOAuthRuntime = {
  async revokeAccessToken({ accessToken, refreshToken, clientConfig, fetcher, createError }) {
    const selected = selectOAuthRevocationToken({ accessToken, refreshToken });
    if (!selected) return;
    await requestTokenRevocation({
      revocationUrl: "https://auth.monday.com/oauth_ms/oauth/revoke",
      fetcher,
      createError,
      request: {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...selected,
          client_id: clientConfig.clientId,
          client_secret: clientConfig.clientSecret,
        }),
      },
      isRevoked: async (response) => response.ok && (await readOAuthRevocationPayload(response))?.success === true,
    });
  },
};
