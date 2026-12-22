import type { Route } from "./contract.ts";

import { s } from "../../core/json-schema.ts";
import {
  code,
  contactId,
  created,
  dates,
  description,
  fields,
  id,
  items,
  list,
  markerFilter,
  name,
  page,
  record,
  ref,
  route,
  sellerId,
  sort,
  taxId,
} from "./contract.ts";

const contact = "/contatos/{idContato}";
const person = contact + "/pessoas/{idPessoa}";
const topic = "/crm/assuntos/{idAssunto}";
const stage = "/crm/estagios/{idEstagio}";
const status = s.stringEnum("B active, A with system access, I inactive, E deleted.", ["B", "A", "I", "E"]);
const crm = s.stringEnum("Lead, prospect, customer or inactive.", ["L", "P", "C", "I"]);
const email = s.string("Email.");
const mobile = s.string("Mobile number.");
const phone = s.nullableString("Phone number.");
const personFields = {
  nome: s.nullable(name),
  telefone: phone,
  ramal: s.nullableString("Extension."),
  email: s.nullable(email),
  setor: s.nullableString("Department."),
};
const address = fields({
  endereco: s.nullableString("Street."),
  numero: s.nullableString("Street number."),
  complemento: s.nullableString("Address complement."),
  bairro: s.nullableString("District."),
  municipio: s.nullableString("City."),
  cep: s.nullableString("Postal code."),
  uf: s.nullableString("State."),
  pais: s.nullableString("Country."),
});
const notes = s.nullableString("Notes.");
const contactFields = {
  nome: s.nullable(name),
  codigo: s.nullable(code),
  fantasia: s.nullableString("Trading name."),
  tipoPessoa: s.nullable(s.stringEnum("Person type.", ["J", "F", "E", "X"])),
  cpfCnpj: s.nullable(taxId),
  inscricaoEstadual: s.nullableString("State registration."),
  rg: s.nullableString("Identity document."),
  telefone: phone,
  celular: s.nullable(mobile),
  email: s.nullable(email),
  endereco: address,
  situacao: s.nullable(status),
};
const contactBody = fields({
  ...contactFields,
  enderecoCobranca: address,
  inscricaoMunicipal: s.nullableString("Municipal registration."),
  telefoneAdicional: phone,
  emailNfe: s.nullableString("Invoice email."),
  site: s.nullableString("Website."),
  regimeTributario: s.nullable({ ...s.integer("Tax regime."), minimum: 1, maximum: 4 }),
  estadoCivil: s.nullable({ ...s.integer("Marital status."), minimum: 1, maximum: 5 }),
  profissao: s.nullableString("Occupation."),
  sexo: s.nullable(s.stringEnum("Sex.", ["masculino", "feminino"])),
  dataNascimento: s.nullableString("Birth date."),
  naturalidade: s.nullableString("Birthplace."),
  nomePai: s.nullableString("Father's name."),
  nomeMae: s.nullableString("Mother's name."),
  cpfPai: s.nullableString("Father's CPF."),
  cpfMae: s.nullableString("Mother's CPF."),
  limiteCredito: s.nullableNumber("Credit limit."),
  observacoes: notes,
  observacoesDoContato: notes,
  vendedor: ref("Salesperson."),
  naturezaOperacao: record,
  tipos: s.nullable(s.array("Contact types.", s.integer("Type ID."))),
  contatos: s.nullable(s.array("Contact people.", fields(personFields))),
});
const profile = s.looseObject("Contact.", {
  id,
  nome: contactFields.nome,
  codigo: contactFields.codigo,
  cpfCnpj: contactFields.cpfCnpj,
  situacao: contactFields.situacao,
});
const user = s.integer("User ID.");
const assignee = s.integer("Assigned user ID.");
const stageId = s.integer("Stage ID.");
const personId = s.integer("Contact person ID.");
const subject = {
  idPessoaContato: s.nullable(personId),
  descricao: s.nullable(description),
  idEstagio: s.nullable(stageId),
};
const date = s.nullableString("Date.");
const dateType = s.stringEnum("Activity scheduling type.", ["D", "Q", "E", "N"]);
const activity = {
  tipoData: s.nullable(dateType),
  data: date,
  idUsuarioResponsavel: s.nullable(assignee),
};
const done = s.boolean("Completed.");
const starred = s.boolean("Starred.");
const archived = s.boolean("Archived.");
const note = s.string("Note.");
const position = s.nullableInteger("Display order.");
const labels = s.array(
  "Markers.",
  fields({ descricao: description, cor: s.nullableString("Color (#RRGGBB).") }, ["descricao"]),
);
const target = { valor: s.number("Target value."), observacoes: notes };
export const contacts: Route[] = [
  route("get_company", "Get details of the connected ERP company.", "GET", "/info", {
    output: s.looseObject("Company.", {
      razaoSocial: s.string("Legal name."),
      cpfCnpj: taxId,
      fantasia: s.string("Trading name."),
    }),
  }),
  route("list_contacts", "Find customers and suppliers by name, code, tax ID or contact details.", "GET", "/contatos", {
    query: {
      nome: name,
      codigo: code,
      situacao: status,
      idVendedor: sellerId,
      cpfCnpj: taxId,
      celular: mobile,
      email,
      dataCriacao: s.string("Creation date."),
      dataAtualizacao: s.string("Last update."),
      ...sort,
    },
    output: list(profile),
  }),
  route("get_contact", "Get customer or supplier details.", "GET", contact, { output: profile }),
  route("create_contact", "Create a customer or supplier.", "POST", "/contatos", {
    body: contactBody,
    output: created,
  }),
  route("update_contact", "Update a contact, including its active or deleted status.", "PUT", contact, {
    body: contactBody,
    operation: "destructive",
  }),
  route("update_contact_crm_status", "Change a contact's CRM status.", "PUT", contact + "/status-crm", {
    body: s.requiredObject("Request body.", { statusCrm: crm }),
  }),
  route("list_contact_types", "Find contact types by name.", "GET", "/contatos/tipos", {
    query: { nome: name, ...page },
    output: list(),
  }),
  route("list_contact_people", "List people associated with a contact.", "GET", contact + "/pessoas", {
    query: page,
    output: list(),
  }),
  route("get_contact_person", "Get a contact person.", "GET", person, {
    output: s.looseObject("Contact.", { id: s.nullable(id), ...personFields }),
  }),
  route("create_contact_person", "Add a person to a contact.", "POST", contact + "/pessoas", {
    body: fields(personFields),
    output: created,
  }),
  route("update_contact_person", "Update a contact person.", "PUT", person, {
    body: fields(personFields),
  }),
  route("delete_contact_person", "Delete a contact person.", "DELETE", person),
  route("list_users", "Find ERP users by ID, name or type.", "GET", "/usuarios", {
    query: {
      id: s.string("User ID."),
      nome: name,
      tipo: s.stringEnum("Salesperson, standard user (empty) or accountant.", ["vendedor", "", "contador"]),
      ...page,
    },
    output: list(),
  }),
  route("list_sellers", "Find salespeople by name or code.", "GET", "/vendedores", {
    query: { nome: name, codigo: code, ...page },
    output: list(),
  }),
  route("list_sales_targets", "List sales targets by salesperson and year.", "GET", "/vendedores/{idVendedor}/metas", {
    query: { ano: s.integer("Year.") },
    output: items(),
  }),
  route("create_sales_target", "Set a monthly sales target.", "POST", "/vendedores/{idVendedor}/metas", {
    body: s.object(
      "Request body.",
      { ...target, periodo: s.string("Target month (YYYY-MM).") },
      { required: ["valor", "periodo"] },
    ),
    output: created,
  }),
  route("update_sales_target", "Update a sales target.", "PUT", "/vendedores/{idVendedor}/metas/{idMeta}", {
    body: fields(target),
  }),
  route("list_crm_topics", "Search CRM topics by customer, stage, activity or dates.", "GET", "/crm/assuntos", {
    query: {
      situacao: s.stringEnum("Topic status.", ["pendente", "encerrado"]),
      estrela: starred,
      arquivado: archived,
      idContato: contactId,
      idPessoaContato: personId,
      nomeCliente: name,
      statusCrm: crm,
      idEstagio: stageId,
      assunto: s.string("Subject."),
      filtrarPor: s.stringEnum("Date filter.", ["data-criacao", "data-prevista", "quanto-antes", "esperar"]),
      ...dates,
      marcadores: s.oneOf([markerFilter, s.string("Marker.")], { description: "Filter by markers." }),
      descricaoAcao: description,
      idUsuario: user,
      idUsuarioResponsavel: assignee,
      ...page,
    },
    output: list(),
  }),
  route("get_crm_topic", "Get a CRM topic.", "GET", topic, {
    output: s.looseObject("CRM topic.", {
      id,
      assunto: s.string("Subject."),
      estrela: starred,
      arquivado: archived,
    }),
  }),
  route("create_crm_topic", "Create a CRM topic for a contact.", "POST", "/crm/assuntos", {
    body: fields({ ...subject, idContato: contactId, data: date }, ["idContato"]),
    output: created,
  }),
  route("update_crm_topic", "Update a CRM topic or move it to another stage.", "PUT", topic, {
    body: fields({ ...subject, idContato: s.nullable(contactId) }),
  }),
  route("delete_crm_topic", "Delete a CRM topic.", "DELETE", topic),
  route("archive_crm_topic", "Archive or restore a CRM topic.", "PUT", topic + "/arquivar", {
    body: s.requiredObject("Request body.", { arquivado: archived }),
    operation: "destructive",
  }),
  route("star_crm_topic", "Star or unstar a CRM topic.", "PUT", topic + "/estrela", {
    body: s.requiredObject("Request body.", { estrela: starred }),
  }),
  route("list_crm_stages", "List CRM stages.", "GET", "/crm/estagios", {
    query: { descricao: description, ...page },
    output: items(),
  }),
  route("get_crm_stage", "Get a CRM stage.", "GET", stage, {
    output: s.looseObject("CRM stage.", { id, descricao: description, ordem: position }),
  }),
  route("create_crm_stage", "Create a CRM stage.", "POST", "/crm/estagios", {
    body: fields({ descricao: description, ordem: position }, ["descricao"]),
    output: created,
  }),
  route("update_crm_stage", "Rename or reorder a CRM stage.", "PUT", stage, {
    body: fields({ descricao: s.nullable(description), ordem: position }),
  }),
  route("delete_crm_stage", "Delete a CRM stage.", "DELETE", stage),
  route("list_crm_notes", "List notes on a CRM topic.", "GET", topic + "/anotacoes", {
    query: { ...dates, idUsuario: user, ...sort },
    output: list(),
  }),
  route("create_crm_note", "Add a note to a CRM topic.", "POST", topic + "/anotacoes", {
    body: fields({ anotacao: note, idUsuario: s.nullable(user), data: date }, ["anotacao"]),
    output: created,
  }),
  route("update_crm_note", "Edit a CRM note.", "PUT", topic + "/anotacoes/{idAnotacao}", {
    body: s.requiredObject("Request body.", { anotacao: note }),
  }),
  route("delete_crm_note", "Delete a CRM note.", "DELETE", topic + "/anotacoes/{idAnotacao}"),
  route("list_crm_activities", "Find CRM activities by owner, date or completion.", "GET", topic + "/acoes", {
    query: {
      idUsuario: user,
      idUsuarioResponsavel: assignee,
      ...dates,
      acaoConcluida: done,
      dataConcluidaInicial: s.string("Completion start date."),
      dataConcluidaFinal: s.string("Completion end date."),
      tipoData: dateType,
      ...page,
    },
    output: list(),
  }),
  route("get_crm_activity", "Get a CRM activity.", "GET", topic + "/acoes/{idAcao}", {
    output: s.looseObject("CRM activity.", {
      id: s.nullable(id),
      descricao: s.nullable(description),
      acaoConcluida: s.nullable(done),
      data: date,
    }),
  }),
  route("create_crm_activity", "Schedule a CRM activity.", "POST", topic + "/acoes", {
    body: fields({ ...activity, descricao: description, dataCriacao: s.nullableString("Creation date.") }, [
      "descricao",
    ]),
    output: s.looseObject("Created record.", { idAcao: s.integer("Activity ID.") }),
  }),
  route("update_crm_activity", "Update or complete a CRM activity.", "PUT", topic + "/acoes/{idAcao}", {
    body: fields({ ...activity, descricao: s.nullable(description), acaoConcluida: done }),
  }),
  route("delete_crm_activity", "Delete a CRM activity.", "DELETE", topic + "/acoes/{idAcao}"),
  route("list_crm_markers", "List CRM topic markers.", "GET", topic + "/marcadores", {
    output: items(),
  }),
  route("add_crm_markers", "Add CRM topic markers.", "POST", topic + "/marcadores", {
    body: labels,
  }),
  route("replace_crm_markers", "Replace CRM topic markers.", "PUT", topic + "/marcadores", {
    body: labels,
  }),
  route("clear_crm_markers", "Remove all markers from a CRM topic.", "DELETE", topic + "/marcadores", {
    operation: "write",
  }),
];
