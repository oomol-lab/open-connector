import type { CustomProvider } from "../provider.ts";
import type { CloudflareWorker } from "../server/cloudflare.ts";

import { createCloudflareWorker } from "../server/cloudflare.ts";
import { gambaQwen4 } from "./gamba-qwen4.ts";
import { splitwise } from "./splitwise.ts";

export const customProviders: readonly CustomProvider[] = [splitwise, gambaQwen4];

const worker: CloudflareWorker = createCloudflareWorker({ customProviders });
export default worker;
