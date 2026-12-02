import type { JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { addressFields } from "./contact-actions.ts";
import { date, datetime, enumeration, fields, id, ref } from "./operations.ts";
import { freightParty } from "./order-schemas.ts";
const origin = enumeration("Brazilian product origin code.", [0, 1, 2, 3, 4, 5, 6, 7, 8]);
const documentRef = fields(
  "Referenced fiscal document.",
  {
    modelo: s.stringEnum("Fiscal document model.", ["1", "2", "2D", "4", "55", "65"]),
    data: s.string("Original issue month in YYMM format."),
    numero: s.string("Original invoice number."),
    serie: s.string("Original invoice series."),
    contadorOrdemOperacao: s.string("Original receipt COO."),
    chaveAcesso: s.string("Original invoice access key."),
  },
  ["modelo"],
);
const invoiceItem = fields(
  "Fiscal invoice item.",
  {
    codigo: s.string("SKU."),
    descricao: s.string("Description."),
    unidade: s.string("Unit."),
    quantidade: s.number("Quantity."),
    valor: s.number("Unit price."),
    tipo: s.stringEnum("P product, S service.", ["P", "S"]),
    pesoBruto: s.number("Gross weight."),
    pesoLiquido: s.number("Net weight."),
    numeroPedidoCompra: s.string("Purchase order number."),
    classificacaoFiscal: s.string("NCM classification."),
    cest: s.string("CEST code."),
    codigoServico: s.string("Service code."),
    origem: origin,
    informacoesAdicionais: s.string("Additional information."),
    documentoReferenciado: fields("Referenced invoice item.", {
      chaveAcesso: s.string("Original invoice access key."),
      numeroItem: s.string("Original item number."),
    }),
    unidadeTributavel: fields("Taxable unit.", {
      unidade: s.string("Taxable unit, when different from the commercial unit."),
      quantidade: s.number("Taxable quantity."),
    }),
    exportacao: fields("Export details.", {
      drawback: s.string("Drawback concession number."),
      registroExportacao: s.string("Export registration number."),
      chaveAcessoNFe: s.string("Original NF-e access key."),
    }),
  },
  ["codigo"],
);
export const invoiceBody: { properties: Record<string, JsonSchema> } = fields(
  "Fiscal invoice. Tax classification choices must come from the caller or existing Bling configuration.",
  {
    tipo: enumeration("0 incoming, 1 outgoing.", [0, 1]),
    numero: s.string("Invoice number."),
    dataOperacao: datetime,
    contato: fields(
      "Invoice recipient.",
      {
        nome: s.string("Name."),
        tipoPessoa: s.stringEnum("F individual, J company, E foreign.", ["F", "J", "E"]),
        numeroDocumento: s.string("CPF or CNPJ."),
        ie: s.string("State tax registration."),
        rg: s.string("Identity document."),
        contribuinte: enumeration("1 taxpayer, 2 exempt, 9 non-taxpayer.", [1, 2, 9]),
        telefone: s.string("Phone."),
        email: s.string("Email."),
        endereco: fields("Recipient address.", {
          ...addressFields,
          pais: s.string("Country name for foreign recipients."),
        }),
      },
      ["nome", "tipoPessoa", "numeroDocumento", "contribuinte"],
    ),
    naturezaOperacao: ref,
    loja: fields("Store.", { id, numero: s.string("Store order number.") }, ["id"]),
    operacaoComExterior: s.boolean("Whether this is a foreign transaction."),
    exportacao: fields("Export departure.", {
      localEmbarque: s.string("Departure location."),
      ufEmbarque: s.string("Departure state."),
    }),
    finalidade: enumeration("1 normal, 2 supplemental, 3 adjustment, 4 return, 5 credit, 6 debit.", [1, 2, 3, 4, 5, 6]),
    tipoNota: s.string("Credit or debit subtype; required for finalidade 5 or 6."),
    seguro: s.number("Insurance."),
    despesas: s.number("Expenses."),
    desconto: s.number("Discount."),
    observacoes: s.string("Notes."),
    documentoReferenciado: documentRef,
    documentosReferenciados: s.array("Referenced fiscal documents.", documentRef),
    itens: s.array("Invoice items.", invoiceItem),
    parcelas: s.array(
      "Installments.",
      fields(
        "Installment.",
        {
          data: date,
          valor: s.number("Amount."),
          observacoes: s.string("Notes."),
          caut: s.string("Payment authorization code or NSU."),
          formaPagamento: ref,
        },
        ["data", "valor"],
      ),
    ),
    transporte: fields("Invoice shipping.", {
      fretePorConta: freightParty,
      frete: s.number("Freight amount."),
      veiculo: fields("Vehicle.", {
        placa: s.string("License plate."),
        uf: s.string("State."),
        marca: s.string("Brand."),
      }),
      transportador: fields(
        "Carrier.",
        {
          nome: s.string("Carrier name."),
          numeroDocumento: s.string("CPF or CNPJ."),
          ie: s.string("State tax registration."),
          endereco: fields("Carrier address.", {
            endereco: s.string("Street."),
            municipio: s.string("City."),
            uf: s.string("State."),
          }),
        },
        ["nome"],
      ),
      volume: fields("Package totals.", {
        quantidade: s.integer("Package count."),
        especie: enumeration("Package type.", [1, 2, 3, 4, 5, 6, 7, 8]),
        numero: s.string("Package number."),
        pesoBruto: s.number("Gross weight."),
        pesoLiquido: s.number("Net weight."),
      }),
      volumes: s.array(
        "Shipping volumes.",
        fields(
          "Volume.",
          {
            servico: s.string("Shipping service."),
            codigoRastreamento: s.string("Tracking code."),
          },
          ["servico"],
        ),
      ),
      etiqueta: fields("Label recipient.", { ...addressFields, nome: s.string("Recipient name.") }),
    }),
    notaFiscalProdutorRuralReferenciada: fields(
      "Referenced rural producer invoice.",
      { numero: s.string("Invoice number."), serie: s.string("Series."), data: date },
      ["numero", "serie", "data"],
    ),
    intermediador: fields(
      "Marketplace intermediary.",
      { cnpj: s.string("CNPJ."), nomeUsuario: s.string("Marketplace username.") },
      ["cnpj", "nomeUsuario"],
    ),
  },
  ["tipo", "numero", "dataOperacao", "contato", "naturezaOperacao"],
);
export const serviceInvoiceBody: { properties: Record<string, JsonSchema> } = fields(
  "Service invoice.",
  {
    numero: s.string("Invoice number."),
    numeroRPS: s.string("RPS number."),
    serie: s.string("Series."),
    dataEmissao: date,
    contato: fields(
      "Service recipient.",
      {
        id,
        nome: s.string("Name."),
        numeroDocumento: s.string("CPF or CNPJ."),
        email: s.string("Email."),
        ie: s.string("State tax registration."),
        telefone: s.string("Phone."),
        im: s.string("Municipal tax registration."),
        endereco: fields("Service recipient address.", addressFields),
      },
      ["id", "nome", "numeroDocumento", "email"],
    ),
    data: date,
    baseCalculo: s.number("Tax base."),
    reterISS: s.boolean("Withhold ISS; omitted uses Bling settings."),
    desconto: s.number("Discount."),
    vendedor: ref,
    servicos: s.array(
      "Services.",
      fields(
        "Service.",
        {
          codigo: s.string("Service code."),
          descricao: s.string("Description."),
          valor: s.number("Amount."),
        },
        ["codigo", "descricao", "valor"],
      ),
    ),
    parcelas: s.array(
      "Installments.",
      fields(
        "Service invoice installment.",
        {
          data: date,
          valor: s.number("Amount."),
          observacoes: s.string("Notes."),
          formaPagamento: ref,
        },
        ["data", "valor"],
      ),
    ),
    tributacaoIbsCbs: fields(
      "IBS/CBS tax settings supplied by your accounting configuration.",
      {
        indicadorOperacao: s.string("Six-digit operation indicator."),
        tipoOperacao: s.stringEnum("1 service provision, 2 payment receipt.", ["1", "2"]),
        tipoEnteGovernamental: s.stringEnum(
          "Government recipient: 1 federal, 2 state, 3 Federal District, 4 municipality.",
          ["1", "2", "3", "4"],
        ),
        indicadorUsoConsumoPessoal: enumeration("0 B2B, 1 final consumer, 2 omit from XML.", [0, 1, 2]),
        tributacao: fields(
          "IBS/CBS classification.",
          {
            codigoSituacaoTributaria: s.string("Three-digit CST."),
            classificacaoTributaria: s.string("Six-digit tax classification."),
            codigoCreditoPresumido: s.string("Presumed credit code, when applicable."),
            cstRegimeRegular: s.string("Regular-regime CST."),
            classificacaoTributariaRegular: s.string("Regular-regime tax classification."),
            percentualDiferimentoEstadual: s.number("State IBS deferral percentage.", {
              minimum: 0,
              maximum: 100,
            }),
            percentualDiferimentoMunicipal: s.number("Municipal IBS deferral percentage.", {
              minimum: 0,
              maximum: 100,
            }),
            percentualDiferimentoCBS: s.number("CBS deferral percentage.", {
              minimum: 0,
              maximum: 100,
            }),
          },
          ["codigoSituacaoTributaria", "classificacaoTributaria"],
        ),
      },
      ["indicadorOperacao", "tipoOperacao", "tributacao"],
    ),
  },
  ["numeroRPS", "serie"],
);
export const serviceInvoiceSettings: { properties: Record<string, JsonSchema> } = fields(
  "Service invoice configuration.",
  {
    basicas: fields("Basic settings.", {
      emissorPadrao: s.integer("Default issuer."),
      naturezaOperacao: s.string("Operation nature."),
    }),
    ISS: fields("ISS settings.", {
      zerar: s.boolean("Zero ISS."),
      reter: s.boolean("Withhold ISS."),
      descontar: s.boolean("Deduct ISS."),
      tributos: s.array(
        "ISS tax rules.",
        fields(
          "ISS rule.",
          {
            id,
            percentualISS: s.number("ISS rate."),
            CNAE: s.string("CNAE code."),
            descricaoServico: s.string("Service description."),
            padrao: s.boolean("Default rule."),
            indicadorOperacao: s.string("Tax reform operation indicator."),
            codigo: fields(
              "Service tax codes.",
              { listaServico: s.string("Service list code."), tributacao: s.string("Tax code.") },
              ["listaServico"],
            ),
          },
          ["CNAE", "descricaoServico", "codigo"],
        ),
      ),
    }),
    controle: fields("Numbering control.", {
      numeracaoRPS: fields("RPS numbering.", {
        cnpjEmitente: s.string("Issuer CNPJ."),
        id,
        numero: s.integer("RPS number."),
        serie: s.integer("RPS series."),
      }),
    }),
    impostos: fields("Withholding taxes.", {
      bloquearRetencaoPessoaFisica: s.boolean("Block withholding for individuals."),
      IR: fields("Income tax.", {
        percentual: s.number("Rate."),
        valorMinimoAlternativoDescontol: s.number("Alternative minimum deduction amount."),
        descontar: s.boolean("Use alternative deduction minimum."),
        texto: fields("Income tax messages.", {
          padrao: s.string("Default message."),
          isento: s.string("Exempt message."),
        }),
      }),
      outros: fields("Other taxes.", {
        CSLLPISCOFINSDTO: fields("CSLL/PIS/COFINS withholding.", {
          calcular: s.boolean("Legacy calculation setting."),
          reter: s.boolean("Withhold combined taxes."),
        }),
        INSS: fields("INSS withholding.", { reter: s.boolean("Withhold INSS.") }),
        aproximados: fields("Approximate taxes.", {
          utilizarAliqIBPT: s.boolean("Use IBPT rates."),
          percentualAliq: s.number("Approximate tax rate."),
        }),
      }),
    }),
    envioEmail: fields("Invoice email settings.", {
      enviarBoletoRPS: s.boolean("Send boleto with RPS."),
      remetente: s.string("Sender."),
      assunto: s.string("Subject."),
      mensagem: s.string("Message."),
      padrao: fields("Email defaults.", {
        copia: s.string("Copy recipients."),
        resposta: s.string("Reply-to address."),
      }),
    }),
    adicionais: fields("Additional service invoice settings.", {
      CFPS: s.string("CFPS code."),
      CFOP: s.string("CFOP code."),
      AEDF: s.string("Electronic invoice authorization."),
      proximoNumeroLote: s.integer("Next batch number."),
      observacaoImpressaNota: s.string("Printed note."),
      descricaoComplementar: s.string("Additional service description."),
      tipoEmissao: s.stringEnum("T all, R RPS and NFS-e, N NFS-e only.", ["T", "R", "N"]),
      campoNumeroDocContas: s.boolean("Use RPS as the financial document number."),
      incentivadorFiscal: s.boolean("Tax incentive beneficiary."),
      alterarSituacao: s.boolean("Allow users to change status."),
      incluirParcelas: s.boolean("Include installment information in service descriptions."),
      considerarDataParcela: s.boolean("Use sale installment due dates."),
      considerarDataOrdemServico: s.boolean("Use service order installment due dates."),
      cadastroPrefeitura: fields("Municipal portal credentials.", {
        login: s.string("Municipal portal login."),
        senha: s.string("Municipal portal password."),
      }),
    }),
  },
);
