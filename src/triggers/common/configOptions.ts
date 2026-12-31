import type { ConnectorProxyContext } from "./proxy.ts";
import type { JsonValue } from "./types.ts";

export interface TriggerConfigOption {
  readonly value: string;
  readonly label: string;
  readonly color?: string;
}

export interface TriggerConfigOptionsContext extends ConnectorProxyContext {
  readonly field: string;
  readonly config: Readonly<Record<string, JsonValue>>;
}
