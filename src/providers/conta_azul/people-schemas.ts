import type { JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
const personType = s.stringEnum("Natural person, legal entity, or foreign person.", [
  "Física",
  "Jurídica",
  "Estrangeira",
]);
const profile = s.requiredObject("A person profile.", {
  tipo_perfil: s.stringEnum("Customer, supplier, or carrier profile.", ["Cliente", "Fornecedor", "Transportadora"]),
});
const billingContact = s.object(
  "Billing contact details.",
  {
    emails: s.array("Billing email addresses.", s.string("An email address.")),
    whatsapp: s.string("WhatsApp phone number."),
  },
  { required: [] },
);
const addressFields = {
  bairro: s.string("Neighborhood.", { maxLength: 100 }),
  cep: s.string("Postal code."),
  cidade: s.string("City."),
  complemento: s.string("Additional address details.", { maxLength: 200 }),
  estado: s.string("State."),
  logradouro: s.string("Street.", { maxLength: 100 }),
  numero: s.string("Street number.", { maxLength: 10 }),
  pais: s.string("Country; use Brasil for a Brazilian natural person or legal entity."),
};
const registrationFields = {
  indicador_inscricao_estadual: s.stringEnum("State tax registration status.", [
    "NAO CONTRIBUINTE",
    "CONTRIBUINTE",
    "ISENTO",
  ]),
  inscricao_estadual: s.string("State tax registration.", { maxLength: 20 }),
  inscricao_municipal: s.string("Municipal tax registration.", { maxLength: 20 }),
  inscricao_suframa: s.string("SUFRAMA registration.", { minLength: 8, maxLength: 9 }),
};
const contactFields = {
  cargo: s.string("Job title.", { maxLength: 40 }),
  email: s.string("Contact email.", { maxLength: 100 }),
  nome: s.string("Contact name.", { maxLength: 40 }),
  telefone_celular: s.string("Mobile phone."),
  telefone_comercial: s.string("Business phone."),
};
const personFields = {
  agencia_publica: s.boolean("Whether the person is a public agency."),
  ativo: s.boolean("Whether the person is active."),
  cnpj: s.string("Brazilian company tax identifier (CNPJ)."),
  codigo: s.string("Person code.", { maxLength: 20 }),
  contato_cobranca_faturamento: billingContact,
  cpf: s.string("Brazilian individual tax identifier (CPF)."),
  data_nascimento: s.string("Birth date in YYYY-MM-DD format."),
  email: s.string("Email addresses separated by commas.", { maxLength: 100 }),
  nome: s.string("Person name.", { maxLength: 200 }),
  nome_fantasia: s.string("Trading name.", { maxLength: 200 }),
  observacao: s.string("Notes.", { maxLength: 2000 }),
  optante_simples: s.boolean("Whether the person uses the Simples Nacional tax regime."),
  rg: s.string("Brazilian identity document or foreign identifier.", { maxLength: 50 }),
  telefone_celular: s.string("Mobile phone."),
  telefone_comercial: s.string("Business phone."),
  tipo_pessoa: personType,
};
export const createPersonBody: JsonSchema = s.object(
  "Person details to create.",
  {
    ...personFields,
    enderecos: s.array("Addresses.", s.object("A person address.", addressFields, { required: [] })),
    inscricoes: s.array("Tax registrations.", s.object("Tax registration.", registrationFields, { required: [] })),
    outros_contatos: s.array(
      "Additional contacts.",
      s.object("Additional contact.", contactFields, { required: ["nome"] }),
    ),
    perfis: s.array("Person profiles.", profile),
  },
  { required: ["nome", "tipo_pessoa"] },
);
export const replacePersonBody: JsonSchema = s.object(
  "Complete person details for replacement.",
  {
    ...personFields,
    enderecos: s.array(
      "Addresses.",
      s.object("An address to update.", { ...addressFields, id: s.string("Address ID.") }, { required: ["pais"] }),
    ),
    inscricoes: s.array(
      "Tax registrations.",
      s.object(
        "Tax registration to update.",
        { ...registrationFields, id: s.string("Registration ID.") },
        { required: [] },
      ),
    ),
    outros_contatos: s.array(
      "Additional contacts.",
      s.object(
        "Contact to update.",
        { ...contactFields, id: s.string("Contact ID.") },
        { required: Object.keys(contactFields) },
      ),
    ),
    perfis: s.array("Person profiles.", profile),
  },
  {
    required: [
      "codigo",
      "data_nascimento",
      "email",
      "enderecos",
      "nome",
      "observacao",
      "outros_contatos",
      "perfis",
      "telefone_celular",
      "telefone_comercial",
      "tipo_pessoa",
    ],
  },
);
export const patchPersonBody: JsonSchema = s.object(
  "Person fields to update; omitted fields are unchanged.",
  {
    agencia_publica: personFields.agencia_publica,
    ativo: personFields.ativo,
    cnpj: personFields.cnpj,
    codigo: s.string("Person code."),
    contato_cobranca_faturamento: billingContact,
    cpf: personFields.cpf,
    data_nascimento: personFields.data_nascimento,
    email: s.string("Email addresses separated by commas."),
    enderecos: s.array(
      "Addresses to update.",
      s.object(
        "Address fields.",
        {
          bairro: s.string("Neighborhood."),
          cep: s.string("Postal code."),
          cidade: s.string("City."),
          complemento: s.string("Additional address details."),
          estado: s.string("State."),
          id: s.string("Address ID."),
          logradouro: s.string("Street."),
          numero: s.string("Street number."),
          pais: s.string("Country."),
        },
        { required: [] },
      ),
    ),
    inscricoes: s.array(
      "Tax registrations to update.",
      s.object(
        "Registration fields.",
        {
          indicador_inscricao_estadual: registrationFields.indicador_inscricao_estadual,
          inscricao_estadual: s.string("State registration."),
          inscricao_municipal: s.string("Municipal registration."),
          inscricao_suframa: s.string("SUFRAMA registration."),
        },
        { required: [] },
      ),
    ),
    nome: s.string("Person name."),
    nome_empresa: s.string("Trading name."),
    observacao: s.string("Notes."),
    optante_simples_nacional: personFields.optante_simples,
    perfis: s.array("Person profiles.", profile),
    rg: s.string("Identity document or foreign identifier."),
    telefone_celular: personFields.telefone_celular,
    telefone_comercial: personFields.telefone_comercial,
    tipo_pessoa: personType,
  },
  { required: [] },
);
