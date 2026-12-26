import type { ExecutionContext } from "../../core/types.ts";

import { requireBearerCredential } from "../provider-credentials.ts";
import { createGitHubInstallationTokenResolver } from "./app-installation.ts";

export async function resolveGitHubAccessToken(context: ExecutionContext, fetcher: typeof fetch): Promise<string> {
  const credential = await context.getCredential("github");
  if (credential?.authType === "custom_credential") {
    return createGitHubInstallationTokenResolver(credential.values, fetcher)(context.signal);
  }
  return (await requireBearerCredential(context, "github")).accessToken;
}
