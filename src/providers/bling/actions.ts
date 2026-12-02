import type { ActionDefinition } from "../../core/types.ts";
import type { BlingOperation } from "./operations.ts";

import { contactOperations } from "./contact-actions.ts";
import { financeOperations } from "./finance-actions.ts";
import { invoiceOperations } from "./invoice-actions.ts";
import { logisticsOperations } from "./logistics-actions.ts";
import { defineBlingAction } from "./operations.ts";
import { orderOperations } from "./order-actions.ts";
import { productOperations } from "./product-actions.ts";
import { settingsOperations } from "./settings-actions.ts";
import { stockOperations } from "./stock-actions.ts";
import { workOrderOperations } from "./work-order-actions.ts";
export const blingOperations: BlingOperation[] = [
  ...contactOperations,
  ...productOperations,
  ...orderOperations,
  ...stockOperations,
  ...financeOperations,
  ...invoiceOperations,
  ...logisticsOperations,
  ...settingsOperations,
  ...workOrderOperations,
];
export const actions: ActionDefinition[] = blingOperations.map(defineBlingAction);
