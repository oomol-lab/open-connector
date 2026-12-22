import type { ActionDefinition } from "../../core/types.ts";
import type { Route } from "./contract.ts";

import { contacts } from "./contacts.ts";
import { items, labels, route } from "./contract.ts";
import { finance } from "./finance.ts";
import { products } from "./products.ts";
import { sales } from "./sales.ts";
import { services } from "./services.ts";

function markers(resource: string, path: string) {
  const noun = resource.replaceAll("_", " ");
  const url = path + "/marcadores";
  const operations = [
    route("list_" + resource + "_markers", "List " + noun + " markers.", "GET", url, {
      output: items(),
    }),
    route("add_" + resource + "_markers", "Add " + noun + " markers.", "POST", url, {
      body: labels,
    }),
    route("clear_" + resource + "_markers", "Remove all " + noun + " markers.", "DELETE", url, {
      operation: "write",
    }),
  ];
  if (resource !== "quote")
    operations.push(
      route("replace_" + resource + "_markers", "Replace " + noun + " markers.", "PUT", url, {
        body: labels,
      }),
    );
  return operations;
}
export const routes: Route[] = [
  ...contacts,
  ...products,
  ...sales,
  ...finance,
  ...services,
  ...markers("payable", "/contas-pagar/{idContaPagar}"),
  ...markers("receivable", "/contas-receber/{idContaReceber}"),
  ...markers("invoice", "/notas/{idNota}"),
  ...markers("order", "/pedidos/{idPedido}"),
  ...markers("purchase_order", "/ordem-compra/{idOrdemCompra}"),
  ...markers("service_order", "/ordem-servico/{idOrdemServico}"),
  ...markers("quote", "/orcamentos/{idOrcamento}"),
];
export const actions: ActionDefinition[] = routes.map((route) => route.action);
