import type { ActionDefinition } from "../../core/types.ts";

import { contractActions } from "./contract-actions.ts";
import { documentActions } from "./document-actions.ts";
import { financeActions } from "./finance-actions.ts";
import { invoiceActions } from "./invoice-actions.ts";
import { peopleActions } from "./people-actions.ts";
import { productActions } from "./product-actions.ts";
import { quoteActions } from "./quote-actions.ts";
import { saleActions } from "./sale-actions.ts";
import { serviceActions } from "./service-actions.ts";
export const actions: ActionDefinition[] = [
  ...peopleActions,
  ...productActions,
  ...serviceActions,
  ...financeActions,
  ...saleActions,
  ...quoteActions,
  ...contractActions,
  ...invoiceActions,
  ...documentActions,
];
