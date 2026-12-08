import type { IntegrationDefinition } from "../../triggers/common/integration.ts";
import type { JsonValue } from "../../triggers/common/types.ts";
import type { ManagedWebhook } from "../../triggers/managed-webhook.ts";

import { optionalInteger, optionalRecord, optionalString, optionalStringArray } from "../../core/cast.ts";
import { TransientIntegrationError } from "../../triggers/common/integration.ts";
import { isJsonObject } from "../../triggers/common/json.ts";
import { reconcileManagedWebhook, webhookRequest } from "../../triggers/managed-webhook.ts";
import { verifyHexHmac } from "../../triggers/signature.ts";
import { snapshot } from "./trigger-on-repo-event.definition.ts";

const maximumWebhookPages = 20;

export const bitbucketDataCenterRepoEvent: IntegrationDefinition = {
  maximumBodyBytes: 1 * 1024 * 1024,
  callback: { headers: ["x-event-key", "x-hub-signature", "x-request-id"], query: [] },
  snapshot,
  initialState: { checkpoint: null, subscription: {} },
  async reconcile(context) {
    const projectKey = encodeURIComponent(String(context.config.projectKey));
    const repositorySlug = encodeURIComponent(String(context.config.repositorySlug));
    const webhooksEndpoint = `/api/latest/projects/${projectKey}/repos/${repositorySlug}/webhooks`;
    const webhook = {
      name: "OOMOL Open Flow webhook",
      url: context.endpointUrl,
      active: true,
      events: configuredEvents(context.config),
      configuration: { secret: context.callbackSecret },
    };
    let createdId: string | undefined;
    return reconcileManagedWebhook(context, {
      async find() {
        const found: ManagedWebhook[] = [];
        // The saved ID still identifies the webhook after someone edits its URL.
        const savedId = context.state?.subscription.hookId;
        let start = 0;
        for (let page = 0; page < maximumWebhookPages; page += 1) {
          const { data } = await webhookRequest(context, {
            endpoint: webhooksEndpoint,
            method: "GET",
            query: { start },
          });
          const body = optionalRecord(data);
          if (!Array.isArray(body?.values)) {
            throw new TransientIntegrationError("Bitbucket returned an invalid webhook list.");
          }
          for (const item of body.values) {
            const id = webhookId(item);
            if (id === savedId || optionalRecord(item)?.url === context.endpointUrl) {
              found.push({ id, secret: context.callbackSecret });
            }
          }
          if (body.isLastPage !== false) return found;
          const nextPageStart = optionalInteger(body.nextPageStart);
          if (nextPageStart === undefined) break;
          start = nextPageStart;
        }
        // Acting on a partial list could create a second webhook or leave one behind.
        throw new TransientIntegrationError("Bitbucket returned an incomplete webhook list.");
      },
      async create() {
        const { data } = await webhookRequest(context, { endpoint: webhooksEndpoint, method: "POST", body: webhook });
        createdId = webhookId(data);
        return { id: createdId, secret: context.callbackSecret };
      },
      // Restore settings changed in Bitbucket, including the secret, which a listing cannot confirm.
      async align(id) {
        if (id === createdId) return;
        await webhookRequest(context, { endpoint: `${webhooksEndpoint}/${id}`, method: "PUT", body: webhook });
      },
      async remove(id) {
        await webhookRequest(context, { endpoint: `${webhooksEndpoint}/${id}`, method: "DELETE" });
      },
    });
  },
  async receive(context) {
    // Bitbucket does not sign the connection test an admin can send, and it carries no event.
    if (context.header("x-event-key") === "diagnostics:ping") {
      return { outcome: "ignored", reason: "Bitbucket connection test." };
    }
    const header = context.header("x-hub-signature");
    const signature = header?.startsWith("sha256=") ? header.slice("sha256=".length) : undefined;
    if (!(await verifyHexHmac(context.callbackSecret, [context.rawBody], signature))) {
      return { outcome: "respond", status: 401, body: "", contentType: "text/plain" };
    }
    // Read the event from the body, because the signature does not cover the headers.
    const body = isJsonObject(context.payload) ? context.payload : undefined;
    const eventKey = optionalString(body?.eventKey);
    if (!body || !eventKey) {
      return { outcome: "respond", status: 400, body: "", contentType: "text/plain" };
    }
    // Atlassian's reference names this event both ways, so report it under the subscribed name.
    const event = eventKey === "pr:reviewer:changes_requested" ? "pr:reviewer:needs_work" : eventKey;
    if (!configuredEvents(context.config).includes(event)) {
      return { outcome: "ignored", reason: "Bitbucket event is not subscribed." };
    }
    const deliveryId = context.header("x-request-id") ?? "";
    return {
      outcome: "event",
      dedupeKey: deliveryId || undefined,
      outputs: { event, deliveryId, body },
    };
  },
};

function configuredEvents(config: Readonly<Record<string, JsonValue>>): string[] {
  return optionalStringArray(config.events) ?? [];
}

function webhookId(value: unknown): string {
  const id = optionalInteger(optionalRecord(value)?.id);
  if (id === undefined) {
    throw new TransientIntegrationError("Bitbucket returned a webhook without an ID.");
  }
  return String(id);
}
