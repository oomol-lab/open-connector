import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { MediaKind } from "./media.ts";

import { optionalString } from "../../core/cast.ts";
import { linkedinApiVersion } from "../linkedin/shared/runtime.ts";
import { defineOAuthProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import { getMedia, uploadMedia } from "./media.ts";
import { communityHandlers, currentMember } from "./runtime.ts";
const handlers = { ...communityHandlers };
for (const kind of ["image", "video", "document"] as MediaKind[]) {
  handlers["upload_" + kind] = (input, context) => uploadMedia(kind, input, context);
  handlers["get_" + kind] = (input, context) => getMedia(kind, input, context);
}
export const executors: ProviderExecutors = defineOAuthProviderExecutors("linkedin_community", handlers);
export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service: "linkedin_community",
  baseUrl: "https://api.linkedin.com",
  auth: { type: "oauth_bearer" },
  skipDnsValidation: true,
  defaultHeaders: { "linkedin-version": linkedinApiVersion, "x-restli-protocol-version": "2.0.0" },
});
export const credentialValidators: CredentialValidators = {
  async oauth2(input, { fetcher }) {
    const { memberUrn, profile } = await currentMember({ accessToken: input.accessToken, fetcher });
    return {
      profile: {
        accountId: memberUrn.slice("urn:li:person:".length),
        displayName:
          [optionalString(profile.localizedFirstName), optionalString(profile.localizedLastName)]
            .filter(Boolean)
            .join(" ") || memberUrn,
      },
      metadata: { memberUrn },
    };
  },
};
