import type { ConnectorProxy } from "./common/proxy.ts";

export const unexpectedConnector: ConnectorProxy = {
  async execute() {
    throw new Error("Receiving this webhook must not call the provider API");
  },
};

export const unexpectedStateWrites = {
  async saveCheckpoint(): Promise<void> {
    throw new Error("Receiving this webhook must not write a checkpoint");
  },
  async saveSubscription(): Promise<void> {
    throw new Error("Receiving this webhook must not write a subscription");
  },
};
