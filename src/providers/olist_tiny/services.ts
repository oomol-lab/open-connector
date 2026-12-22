import type { Route } from "./contract.ts";

import { s } from "../../core/json-schema.ts";
import {
  code,
  contactId,
  created,
  fields,
  id,
  labels,
  list,
  markerFilter,
  name,
  record,
  ref,
  route,
  sort,
} from "./contract.ts";
const service = "/servicos/{idServico}";
const job = "/ordem-servico/{idOrdemServico}";
const status = s.stringEnum("Active, inactive or deleted.", ["A", "I", "E"]);
const jobStatus = {
  ...s.integer("0 open, 1 quoted, 2 completed, 3 finalized, 4 rejected, 5 approved, 6 in progress, 7 cancelled."),
  enum: [0, 1, 2, 3, 4, 5, 6, 7],
};
const notes = s.nullableString("Notes.");
const serviceFields = {
  codigo: s.nullable(code),
  preco: s.nullableNumber("Price."),
  unidade: s.nullableString("Unit."),
  situacao: s.nullable(status),
  tipoItemSped: s.nullable(
    s.stringEnum("SPED item type.", ["00", "01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "99"]),
  ),
  codigoListaServicos: s.nullableString("Service list code."),
  nbs: s.nullableString("NBS code."),
  descricaoComplementar: s.nullableString("Additional description."),
  observacoes: notes,
};
const jobFields = {
  cliente: fields({ id: s.nullable(contactId) }),
  listaPreco: fields({ id: s.nullableInteger("Price list ID.") }),
  descricao: s.nullableString("Description."),
  consideracaoFinal: s.nullableString("Final remarks."),
  dataInicio: s.nullableString("Start date."),
  dataPrevista: s.nullableString("Expected date."),
  dataConclusao: s.nullableString("Completion date."),
  valorDesconto: s.nullableNumber("Discount."),
  observacao: notes,
  observacaoInterna: s.nullableString("Internal notes."),
  servicos: s.nullable(
    s.array(
      "Service lines.",
      fields({
        servico: fields({ id: s.nullableInteger("Service ID.") }),
        quantidade: s.nullableNumber("Quantity."),
        valorUnitario: s.nullableNumber("Unit price."),
        porcentagemDesconto: s.nullableNumber("Discount percent."),
        orcar: s.boolean("Include in quote."),
      }),
    ),
  ),
  vendedor: record,
  tecnico: s.nullableString("Technician."),
  marcadores: s.nullable(labels),
  anexos: s.nullable(s.array("Attachments.", fields({ url: s.nullableString("Attachment URL.") }))),
  pagamento: record,
  assistenciaTecnica: record,
  deposito: ref("Warehouse."),
};
export const services: Route[] = [
  route("list_services", "Find services by name, code or status.", "GET", "/servicos", {
    query: { nome: name, codigo: code, situacao: status, ...sort },
    output: list(),
  }),
  route("get_service", "Get a service.", "GET", service, {
    output: s.looseObject("Service.", {
      id: s.nullable(id),
      nome: s.nullable(name),
      codigo: s.nullable(code),
      preco: s.nullableNumber("Price."),
    }),
  }),
  route("create_service", "Create a service.", "POST", "/servicos", {
    body: fields({ ...serviceFields, nome: name }, ["nome"]),
    output: created,
  }),
  route("update_service", "Edit service details or mark the service as deleted.", "PUT", service, {
    body: fields({ ...serviceFields, nome: s.nullable(name) }),
    operation: "destructive",
  }),
  route("delete_service", "Delete a service.", "DELETE", service),
  route("convert_service_to_product", "Convert a service into a product.", "POST", service + "/transformar-produto", {
    operation: "destructive",
  }),
  route("list_service_orders", "Find service orders by customer, dates, status or number.", "GET", "/ordem-servico", {
    query: {
      nomeCliente: name,
      situacao: jobStatus,
      dataInicialEmissao: s.string("Issue date from."),
      dataFinalEmissao: s.string("Issue date through."),
      numeroOrdemServico: s.string("Service order number."),
      marcadores: markerFilter,
      idContato: contactId,
      ...sort,
    },
    output: list(),
  }),
  route("get_service_order", "Get a service order.", "GET", job, {
    output: s.looseObject("Service order.", {
      id,
      numeroOrdemServico: s.string("Service order number."),
      totalOrdemServico: s.string("Amount."),
    }),
  }),
  route("create_service_order", "Create a service order.", "POST", "/ordem-servico", {
    body: fields(jobFields, ["cliente"]),
    output: created,
  }),
  route("update_service_order", "Update a service order.", "PUT", job, { body: fields(jobFields) }),
  route(
    "update_service_order_status",
    "Change service order status, including cancellation.",
    "PUT",
    job + "/situacao",
    { body: s.requiredObject("Request body.", { situacao: jobStatus }), operation: "destructive" },
  ),
  route(
    "generate_service_order_invoice",
    "Generate a fiscal invoice for a service order.",
    "POST",
    job + "/gerar-nota-fiscal",
    { output: created },
  ),
  route(
    "generate_service_invoice",
    "Generate a service invoice for a service order.",
    "POST",
    job + "/gerar-nota-servico",
    { output: created },
  ),
  route("post_service_order_accounts", "Post financial entries for a service order.", "POST", job + "/lancar-contas"),
  route("post_service_order_stock", "Post inventory movements for a service order.", "POST", job + "/lancar-estoque", {
    body: s.requiredObject("Request body.", { deposito: ref("Warehouse.") }),
    optionalBody: true,
  }),
];
