import type { ActionDefinition } from "../../core/types.ts";
import type { AxiomOperation } from "./operation.ts";

import { defineProviderAction } from "../../core/provider-definition.ts";
import { accessOperations } from "./operations-access.ts";
import { alertingOperations } from "./operations-alerting.ts";
import { dataOperations } from "./operations-data.ts";
import { libraryOperations } from "./operations-library.ts";

export const axiomOperations: readonly AxiomOperation[] = [
  ...dataOperations,
  ...alertingOperations,
  ...libraryOperations,
  ...accessOperations,
];

export const axiomActions: ActionDefinition[] = axiomOperations.map((operation) =>
  defineProviderAction("axiom", {
    name: operation.name,
    operationType: operation.operationType,
    description: operation.description,
    requiredScopes: operation.capability ? [operation.capability] : [],
    inputSchema: operation.inputSchema,
    outputSchema: operation.outputSchema,
  }),
);
