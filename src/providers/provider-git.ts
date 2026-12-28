import type { ExecutionContext } from "../core/types.ts";
import type { ProviderFetch } from "./provider-runtime.ts";

/** A provider owns repository naming, authentication and the guarded transport for its instance. */
export interface ProviderGit {
  resolve(repository: string, context: ExecutionContext): Promise<GitRemote>;
}

export interface GitRemote {
  url: URL;
  authorization: string;
  fetcher: ProviderFetch;
}
