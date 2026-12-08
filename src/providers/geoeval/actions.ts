import type { ActionDefinition } from "../../core/types.ts";

import { jsonSchema as s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import {
  accountOutput,
  queryOutput,
  creditTransactionsOutput,
  creditsOutput,
  listQueriesOutput,
  meOutput,
  targetsOutput,
} from "./schemas.ts";

const pageInput = s.object(
  "Pagination for newest-first results.",
  {
    limit: s.integer("Results per page. Default 50, max 200.", { minimum: 1, maximum: 200 }),
    before: s.string("Return items older than this ID; pass next from the previous page.", {
      minLength: 1,
    }),
  },
  { optional: ["limit", "before"] },
);
const emptyInput = s.requiredObject("No input parameters.", {});

export const geoevalActions: ActionDefinition[] = [
  defineProviderAction("geoeval", {
    name: "create_query",
    operationType: "write",
    requiredScopes: [],
    description:
      "Submit a question to GeoEval targets for asynchronous AI answer capture. Use list_targets for available IDs and prices. Completed queries may contain failed tasks; inspect each task's status.",
    followUpActions: ["geoeval.get_query"],
    asyncLifecycle: { startActionId: "geoeval.create_query", statusActionId: "geoeval.get_query" },
    inputSchema: s.object(
      "The question, targets, and optional delivery and retry settings.",
      {
        query: s.string("Question to send to each target, up to 2,000 characters.", {
          minLength: 1,
          maxLength: 2000,
        }),
        targets: s.array(
          "Target IDs returned by list_targets. Each distinct target creates a separately billed task.",
          s.string("A target ID returned by list_targets, such as doubao-app.", { minLength: 1 }),
          { minItems: 1 },
        ),
        callback_url: s.string("Public HTTPS URL that GeoEval calls once the query is finalized, up to 2048 bytes.", {
          format: "uri",
        }),
        idempotency_key: s.string(
          "Optional user-wide retry key, up to 200 bytes. Reuse the same key after an uncertain submission to avoid duplicate charges; the original query is returned even when the body differs.",
          { minLength: 1 },
        ),
      },
      { optional: ["callback_url", "idempotency_key"] },
    ),
    outputSchema: queryOutput,
  }),
  defineProviderAction("geoeval", {
    name: "get_query",
    operationType: "read",
    requiredScopes: [],
    description:
      "Get query status, per-target answers, citations, products, and temporary recording URLs. Reading again refreshes recording URLs. A completed query can include failed or unavailable tasks.",
    asyncLifecycle: { startActionId: "geoeval.create_query", statusActionId: "geoeval.get_query" },
    inputSchema: s.requiredObject("The query to retrieve.", {
      query_id: s.string("query_id returned when the query was submitted.", { format: "uuid" }),
    }),
    outputSchema: queryOutput,
  }),
  defineProviderAction("geoeval", {
    name: "list_queries",
    operationType: "read",
    requiredScopes: [],
    description:
      "List query summaries across the account's API keys, newest first, without task results. Pass next as before for the following page.",
    inputSchema: pageInput,
    outputSchema: listQueriesOutput,
  }),
  defineProviderAction("geoeval", {
    name: "list_targets",
    operationType: "read",
    requiredScopes: [],
    description: "List available AI capture targets, recording support, and current per-task credit prices.",
    inputSchema: emptyInput,
    outputSchema: targetsOutput,
  }),
  defineProviderAction("geoeval", {
    name: "get_me",
    operationType: "read",
    requiredScopes: [],
    description: "Get the GeoEval user and API key metadata for the connected credential.",
    inputSchema: emptyInput,
    outputSchema: meOutput,
  }),
  defineProviderAction("geoeval", {
    name: "get_account",
    operationType: "read",
    requiredScopes: [],
    description: "Get GeoEval account status, submission and read limits, and current usage.",
    inputSchema: emptyInput,
    outputSchema: accountOutput,
  }),
  defineProviderAction("geoeval", {
    name: "get_credits",
    operationType: "read",
    requiredScopes: [],
    description:
      "Get total, held, and available GeoEval credits and the default task price. Use list_targets for target-specific prices.",
    inputSchema: emptyInput,
    outputSchema: creditsOutput,
  }),
  defineProviderAction("geoeval", {
    name: "list_credit_transactions",
    operationType: "read",
    requiredScopes: [],
    description:
      "List credit purchases, query charges, and adjustments, newest first. Pass next as before for the following page.",
    inputSchema: pageInput,
    outputSchema: creditTransactionsOutput,
  }),
];
