# Register a Shopify Admin compatibility provider

Use this example if your embedded host still has connections or workflows that reference `shopify_admin`. New integrations can use the bundled `shopify` service directly.

This example runs from a source checkout. It imports the host's Shopify modules to share schemas and executors. The published npm package does not expose those internal modules. Adding the example to `customProviders` preserves the legacy IDs for this process. The built-in catalog stays unchanged.

From the root of the source checkout, add the provider to your existing runtime options.

```ts
import { shopifyAdmin } from "./examples/shopify-admin/definition.ts";
import { createConnectorRuntime } from "./src/server/connector-runtime.ts";

const runtime = await createConnectorRuntime({
  dataDir: "./data/connector",
  publicOrigin: "http://127.0.0.1:3000",
  customProviders: [shopifyAdmin],
});
```

See [embedding OpenConnector](../../docs/headless.md#custom-providers) for runtime setup and lifecycle. Configure a separate `shopify_admin` connection in that runtime. No stored credentials are migrated automatically.

## Credentials

Use an API key connection with `shopDomain` set to your shop’s `.myshopify.com` domain. For a static Admin API token, enter it as the API key and leave `clientSecret` empty. For client credentials, enter the client ID as the API key and provide `clientSecret`. The provider reuses short-lived access tokens through the host’s Shopify client.

**Write access is possible.** Delegated actions and the API proxy can modify shop data if granted permission. Limit the app scopes and runtime permissions to the operations you need. The example needs order read access.

## First request

With your embedded host listening on the example origin, try the following request. If you configured runtime authentication, include your bearer token.

```sh
curl -sS -X POST http://127.0.0.1:3000/v1/actions/shopify_admin.list_orders \
  -H 'content-type: application/json' \
  -d '{"input":{"first":1}}'
```

`list_orders` and `get_order` use summary queries that omit customer ID, name, email and phone. Those fields are null in the normalized results. This limit applies to those two actions only. The host supplies the remaining Shopify actions and their schemas. The compatibility provider exposes no triggers.
