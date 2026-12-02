import type { ContaAzulActionHandler } from "./runtime.ts";

import { requiredResponseRecord } from "../provider-runtime.ts";
import { documentHandlers } from "./documents.ts";
import { encodeContaAzulId, requestBusinessApi } from "./runtime.ts";
export const contaAzulActionHandlers: Record<string, ContaAzulActionHandler> = {
  ...documentHandlers,
  list_people: (input, { accessToken, fetcher }) =>
    requestBusinessApi(accessToken, "GET", "/v1/pessoas", fetcher, undefined, input),
  get_person: (input, { accessToken, fetcher }) =>
    requestBusinessApi(accessToken, "GET", `/v1/pessoas/${encodeContaAzulId(input.id, "id")}`, fetcher),
  get_connected_company: (_input, { accessToken, fetcher }) =>
    requestBusinessApi(accessToken, "GET", "/v1/pessoas/conta-conectada", fetcher),
  create_person: (input, { accessToken, fetcher }) =>
    requestBusinessApi(accessToken, "POST", "/v1/pessoas", fetcher, input),
  replace_person: (input, { accessToken, fetcher }) =>
    requestBusinessApi(accessToken, "PUT", `/v1/pessoas/${encodeContaAzulId(input.id, "id")}`, fetcher, input.body),
  update_person: async (input, { accessToken, fetcher }) => {
    await requestBusinessApi(
      accessToken,
      "PATCH",
      `/v1/pessoas/${encodeContaAzulId(input.id, "id")}`,
      fetcher,
      input.body,
    );
    return { success: true };
  },
  activate_people: (input, { accessToken, fetcher }) =>
    requestBusinessApi(accessToken, "POST", "/v1/pessoas/ativar", fetcher, input),
  deactivate_people: (input, { accessToken, fetcher }) =>
    requestBusinessApi(accessToken, "POST", "/v1/pessoas/inativar", fetcher, input),
  delete_people: async (input, { accessToken, fetcher }) => {
    await requestBusinessApi(accessToken, "POST", "/v1/pessoas/excluir", fetcher, input);
    return { success: true };
  },
  async list_services(input, { accessToken, fetcher }) {
    const result = await requestBusinessApi(accessToken, "GET", "/v1/servicos", fetcher, undefined, input);
    return {
      pages: Array.isArray(result) ? result : [requiredResponseRecord(result, "Conta Azul service page")],
    };
  },
  get_service: (input, { accessToken, fetcher }) =>
    requestBusinessApi(accessToken, "GET", `/v1/servicos/${encodeContaAzulId(input.id, "id")}`, fetcher),
  create_service: (input, { accessToken, fetcher }) =>
    requestBusinessApi(accessToken, "POST", "/v1/servicos", fetcher, input),
  update_service: async (input, { accessToken, fetcher }) => {
    await requestBusinessApi(
      accessToken,
      "PATCH",
      `/v1/servicos/${encodeContaAzulId(input.id, "id")}`,
      fetcher,
      input.body,
    );
    return { success: true };
  },
  delete_services: async (input, { accessToken, fetcher }) => {
    await requestBusinessApi(accessToken, "DELETE", "/v1/servicos", fetcher, input);
    return { success: true };
  },
  list_products: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(accessToken, "GET", `/v1/produtos`, fetcher, undefined, {
      pagina: input.pagina,
      tamanho_pagina: input.tamanho_pagina,
      campo_ordenacao: input.campo_ordenacao,
      direcao_ordenacao: input.direcao_ordenacao,
      busca: input.busca,
      status: input.status,
      integracao_ecommerce_ativo: input.integracao_ecommerce_ativo,
      produtos_kit_ativo: input.produtos_kit_ativo,
      valor_venda_inicial: input.valor_venda_inicial,
      valor_venda_final: input.valor_venda_final,
      sku: input.sku,
      data_alteracao_de: input.data_alteracao_de,
      data_alteracao_ate: input.data_alteracao_ate,
      data_criacao_de: input.data_criacao_de,
      data_criacao_ate: input.data_criacao_ate,
    });
    return result;
  },
  create_product: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(accessToken, "POST", `/v1/produtos`, fetcher, input, undefined);
    return result;
  },
  list_product_categories: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(accessToken, "GET", `/v1/produtos/categorias`, fetcher, undefined, {
      pagina: input.pagina,
      tamanho_pagina: input.tamanho_pagina,
      busca_textual: input.busca_textual,
    });
    return result;
  },
  list_cest_codes: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(accessToken, "GET", `/v1/produtos/cest`, fetcher, undefined, {
      pagina: input.pagina,
      tamanho_pagina: input.tamanho_pagina,
      busca_textual: input.busca_textual,
    });
    return result;
  },
  list_ecommerce_categories: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(
      accessToken,
      "GET",
      `/v1/produtos/ecommerce-categorias`,
      fetcher,
      undefined,
      { busca_textual: input.busca_textual },
    );
    return result;
  },
  list_ecommerce_brands: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(accessToken, "GET", `/v1/produtos/ecommerce-marcas`, fetcher, undefined, {
      pagina: input.pagina,
      tamanho_pagina: input.tamanho_pagina,
      direcao: input.direcao,
      busca_textual: input.busca_textual,
    });
    return result;
  },
  list_ncm_codes: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(accessToken, "GET", `/v1/produtos/ncm`, fetcher, undefined, {
      pagina: input.pagina,
      tamanho_pagina: input.tamanho_pagina,
      busca_textual: input.busca_textual,
    });
    return result;
  },
  list_units: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(accessToken, "GET", `/v1/produtos/unidades-medida`, fetcher, undefined, {
      pagina: input.pagina,
      tamanho_pagina: input.tamanho_pagina,
      busca_textual: input.busca_textual,
    });
    return result;
  },
  get_product: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(
      accessToken,
      "GET",
      `/v1/produtos/${encodeContaAzulId(input.id, "id")}`,
      fetcher,
      undefined,
      undefined,
    );
    return result;
  },
  delete_product: async (input, { accessToken, fetcher }) => {
    await requestBusinessApi(
      accessToken,
      "DELETE",
      `/v1/produtos/${encodeContaAzulId(input.id, "id")}`,
      fetcher,
      undefined,
      undefined,
    );
    return { success: true };
  },
  update_product: async (input, { accessToken, fetcher }) => {
    await requestBusinessApi(
      accessToken,
      "PATCH",
      `/v1/produtos/${encodeContaAzulId(input.id, "id")}`,
      fetcher,
      input.body,
      undefined,
    );
    return { success: true };
  },
  list_settlements: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(accessToken, "GET", `/v1/financeiro/baixas`, fetcher, undefined, {
      id_parcela: input.id_parcela,
    });
    return result;
  },
  create_settlement: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(accessToken, "POST", `/v1/financeiro/baixas`, fetcher, input, undefined);
    return result;
  },
  get_settlement: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(
      accessToken,
      "GET",
      `/v1/financeiro/baixas/${encodeContaAzulId(input.id, "id")}`,
      fetcher,
      undefined,
      undefined,
    );
    return result;
  },
  delete_settlement: async (input, { accessToken, fetcher }) => {
    await requestBusinessApi(
      accessToken,
      "DELETE",
      `/v1/financeiro/baixas/${encodeContaAzulId(input.id, "id")}`,
      fetcher,
      undefined,
      undefined,
    );
    return { success: true };
  },
  update_settlement: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(
      accessToken,
      "PATCH",
      `/v1/financeiro/baixas/${encodeContaAzulId(input.id, "id")}`,
      fetcher,
      input.body,
      undefined,
    );
    return result;
  },
  list_financial_categories: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(accessToken, "GET", `/v1/financeiro/categorias`, fetcher, undefined, {
      pagina: input.pagina,
      tamanho_pagina: input.tamanho_pagina,
      campo_ordenado_ascendente: input.campo_ordenado_ascendente,
      campo_ordenado_descendente: input.campo_ordenado_descendente,
      apenas_filhos: input.apenas_filhos,
      permite_apenas_filhos: input.permite_apenas_filhos,
      tipo: input.tipo,
      nome: input.nome,
      busca: input.busca,
    });
    return result;
  },
  list_income_statement_categories: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(
      accessToken,
      "GET",
      `/v1/financeiro/categorias-dre`,
      fetcher,
      undefined,
      undefined,
    );
    return result;
  },
  get_default_categories: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(
      accessToken,
      "GET",
      `/v1/financeiro/categorias/configuracao-padrao`,
      fetcher,
      undefined,
      { sugestao_padrao: input.sugestao_padrao },
    );
    return result;
  },
  get_financial_category: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(
      accessToken,
      "GET",
      `/v1/financeiro/categorias/${encodeContaAzulId(input.id, "id")}`,
      fetcher,
      undefined,
      undefined,
    );
    return result;
  },
  list_cost_centers: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(accessToken, "GET", `/v1/financeiro/centros-de-custo`, fetcher, undefined, {
      pagina: input.pagina,
      tamanho_pagina: input.tamanho_pagina,
      campo_ordenado_ascendente: input.campo_ordenado_ascendente,
      campo_ordenado_descendente: input.campo_ordenado_descendente,
      busca: input.busca,
      filtro_rapido: input.filtro_rapido,
    });
    return result;
  },
  create_cost_center: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(
      accessToken,
      "POST",
      `/v1/financeiro/centros-de-custo`,
      fetcher,
      input,
      undefined,
    );
    return result;
  },
  update_cost_center: async (input, { accessToken, fetcher }) => {
    await requestBusinessApi(
      accessToken,
      "PATCH",
      `/v1/financeiro/centros-de-custo/${encodeContaAzulId(input.id, "id")}`,
      fetcher,
      input.body,
      undefined,
    );
    return { success: true };
  },
  create_charge: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(accessToken, "POST", `/v1/financeiro/cobrancas`, fetcher, input, undefined);
    return result;
  },
  get_charge: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(
      accessToken,
      "GET",
      `/v1/financeiro/cobrancas/${encodeContaAzulId(input.id, "id")}`,
      fetcher,
      undefined,
      undefined,
    );
    return result;
  },
  cancel_charge: async (input, { accessToken, fetcher }) => {
    await requestBusinessApi(
      accessToken,
      "DELETE",
      `/v1/financeiro/cobrancas/${encodeContaAzulId(input.id, "id")}`,
      fetcher,
      undefined,
      undefined,
    );
    return { success: true };
  },
  list_payables: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(accessToken, "GET", `/v1/financeiro/contas-a-pagar`, fetcher, undefined, {
      pagina: input.pagina,
      tamanho_pagina: input.tamanho_pagina,
      descricao: input.descricao,
      data_vencimento_de: input.data_vencimento_de,
      data_vencimento_ate: input.data_vencimento_ate,
      data_competencia_de: input.data_competencia_de,
      data_competencia_ate: input.data_competencia_ate,
      data_pagamento_de: input.data_pagamento_de,
      data_pagamento_ate: input.data_pagamento_ate,
      valor_de: input.valor_de,
      valor_ate: input.valor_ate,
      status: input.status,
      ids_contas_financeiras: input.ids_contas_financeiras,
      ids_categorias: input.ids_categorias,
      ids_centros_de_custo: input.ids_centros_de_custo,
      metodos_pagamento: input.metodos_pagamento,
      referencias: input.referencias,
      data_criacao_de: input.data_criacao_de,
      data_criacao_ate: input.data_criacao_ate,
      data_alteracao_de: input.data_alteracao_de,
      data_alteracao_ate: input.data_alteracao_ate,
    });
    return result;
  },
  create_payable: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(
      accessToken,
      "POST",
      `/v1/financeiro/contas-a-pagar`,
      fetcher,
      input,
      undefined,
    );
    return result;
  },
  list_receivables: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(accessToken, "GET", `/v1/financeiro/contas-a-receber`, fetcher, undefined, {
      pagina: input.pagina,
      tamanho_pagina: input.tamanho_pagina,
      descricao: input.descricao,
      data_vencimento_de: input.data_vencimento_de,
      data_vencimento_ate: input.data_vencimento_ate,
      data_competencia_de: input.data_competencia_de,
      data_competencia_ate: input.data_competencia_ate,
      data_pagamento_de: input.data_pagamento_de,
      data_pagamento_ate: input.data_pagamento_ate,
      valor_de: input.valor_de,
      valor_ate: input.valor_ate,
      status: input.status,
      ids_contas_financeiras: input.ids_contas_financeiras,
      ids_categorias: input.ids_categorias,
      ids_centros_de_custo: input.ids_centros_de_custo,
      ids_clientes: input.ids_clientes,
      metodos_pagamento: input.metodos_pagamento,
      referencias: input.referencias,
      data_criacao_de: input.data_criacao_de,
      data_criacao_ate: input.data_criacao_ate,
      data_alteracao_de: input.data_alteracao_de,
      data_alteracao_ate: input.data_alteracao_ate,
    });
    return result;
  },
  create_receivable: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(
      accessToken,
      "POST",
      `/v1/financeiro/contas-a-receber`,
      fetcher,
      input,
      undefined,
    );
    return result;
  },
  list_financial_accounts: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(
      accessToken,
      "GET",
      `/v1/financeiro/contas-financeiras`,
      fetcher,
      undefined,
      {
        pagina: input.pagina,
        tamanho_pagina: input.tamanho_pagina,
        campo_ordenado_ascendente: input.campo_ordenado_ascendente,
        campo_ordenado_descendente: input.campo_ordenado_descendente,
        tipos: input.tipos,
        nome: input.nome,
        apenas_ativo: input.apenas_ativo,
        esconde_conta_digital: input.esconde_conta_digital,
        mostrar_caixinha: input.mostrar_caixinha,
      },
    );
    return result;
  },
  list_opening_balances: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(
      accessToken,
      "GET",
      `/v1/financeiro/contas-financeiras/saldo-inicial`,
      fetcher,
      undefined,
      {
        pagina: input.pagina,
        tamanho_pagina: input.tamanho_pagina,
        data_inicio: input.data_inicio,
        data_fim: input.data_fim,
      },
    );
    return result;
  },
  get_account_balance: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(
      accessToken,
      "GET",
      `/v1/financeiro/contas-financeiras/${encodeContaAzulId(input.id_conta_financeira, "id_conta_financeira")}/saldo-atual`,
      fetcher,
      undefined,
      undefined,
    );
    return result;
  },
  list_financial_changes: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(
      accessToken,
      "GET",
      `/v1/financeiro/eventos-financeiros/alteracoes`,
      fetcher,
      undefined,
      {
        pagina: input.pagina,
        tamanho_pagina: input.tamanho_pagina,
        data_inicio: input.data_inicio,
        data_fim: input.data_fim,
      },
    );
    return result;
  },
  list_installments: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(accessToken, "GET", `/v1/financeiro/parcelas`, fetcher, undefined, {
      id_evento: input.id_evento,
    });
    return result;
  },
  get_installment: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(
      accessToken,
      "GET",
      `/v1/financeiro/parcelas/${encodeContaAzulId(input.id, "id")}`,
      fetcher,
      undefined,
      undefined,
    );
    return result;
  },
  update_installment: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(
      accessToken,
      "PATCH",
      `/v1/financeiro/parcelas/${encodeContaAzulId(input.id, "id")}`,
      fetcher,
      input.body,
      undefined,
    );
    return result;
  },
  list_transfers: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(accessToken, "GET", `/v1/financeiro/transferencias`, fetcher, undefined, {
      pagina: input.pagina,
      tamanho_pagina: input.tamanho_pagina,
      ids_conta_financeira: input.ids_conta_financeira,
      data_inicio: input.data_inicio,
      data_fim: input.data_fim,
    });
    return result;
  },
  list_salespeople: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(accessToken, "GET", `/v1/venda/vendedores`, fetcher, undefined, undefined);
    return result;
  },
  get_sale: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(
      accessToken,
      "GET",
      `/v1/venda/${encodeContaAzulId(input.id, "id")}`,
      fetcher,
      undefined,
      undefined,
    );
    return result;
  },
  update_sale: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(
      accessToken,
      "PUT",
      `/v1/venda/${encodeContaAzulId(input.id, "id")}`,
      fetcher,
      input.body,
      undefined,
    );
    return result;
  },
  list_sales: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(accessToken, "GET", `/v1/venda/busca`, fetcher, undefined, {
      pagina: input.pagina,
      tamanho_pagina: input.tamanho_pagina,
      campo_ordenado_ascendente: input.campo_ordenado_ascendente,
      campo_ordenado_descendente: input.campo_ordenado_descendente,
      termo_busca: input.termo_busca,
      data_inicio: input.data_inicio,
      data_fim: input.data_fim,
      data_criacao_de: input.data_criacao_de,
      data_criacao_ate: input.data_criacao_ate,
      data_alteracao_de: input.data_alteracao_de,
      data_alteracao_ate: input.data_alteracao_ate,
      ids_vendedores: input.ids_vendedores,
      ids_clientes: input.ids_clientes,
      ids_natureza_operacao: input.ids_natureza_operacao,
      situacoes: input.situacoes,
      tipos: input.tipos,
      origens: input.origens,
      numeros: input.numeros,
      ids_categorias: input.ids_categorias,
      ids_produtos: input.ids_produtos,
      pendente: input.pendente,
      totais: input.totais,
      ids_legado_donos: input.ids_legado_donos,
      ids_legado_clientes: input.ids_legado_clientes,
      ids_legado_produtos: input.ids_legado_produtos,
      ids_legado_categorias: input.ids_legado_categorias,
    });
    return result;
  },
  create_sale: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(accessToken, "POST", `/v1/venda`, fetcher, input, undefined);
    return result;
  },
  delete_sales: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(accessToken, "POST", `/v1/venda/exclusao-lote`, fetcher, input, undefined);
    return result;
  },
  list_sale_items: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(
      accessToken,
      "GET",
      `/v1/venda/${encodeContaAzulId(input.id_venda, "id_venda")}/itens`,
      fetcher,
      undefined,
      { pagina: input.pagina, tamanho_pagina: input.tamanho_pagina },
    );
    return result;
  },
  get_next_sale_number: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(
      accessToken,
      "GET",
      `/v1/venda/proximo-numero`,
      fetcher,
      undefined,
      undefined,
    );
    return result;
  },
  list_quotes: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(accessToken, "GET", `/v1/orcamentos`, fetcher, undefined, {
      pagina: input.pagina,
      tamanho_pagina: input.tamanho_pagina,
      campo_ordenado_ascendente: input.campo_ordenado_ascendente,
      campo_ordenado_descendente: input.campo_ordenado_descendente,
      termo_busca: input.termo_busca,
      data_inicio: input.data_inicio,
      data_fim: input.data_fim,
      data_criacao_de: input.data_criacao_de,
      data_criacao_ate: input.data_criacao_ate,
      data_alteracao_de: input.data_alteracao_de,
      data_alteracao_ate: input.data_alteracao_ate,
      ids_vendedores: input.ids_vendedores,
      ids_clientes: input.ids_clientes,
      ids_natureza_operacao: input.ids_natureza_operacao,
      ids_categorias: input.ids_categorias,
      ids_produtos: input.ids_produtos,
      situacoes: input.situacoes,
      origens: input.origens,
      numeros: input.numeros,
      ids_legado_donos: input.ids_legado_donos,
      ids_legado_clientes: input.ids_legado_clientes,
      ids_legado_produtos: input.ids_legado_produtos,
    });
    return result;
  },
  create_quote: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(accessToken, "POST", `/v1/orcamentos`, fetcher, input, undefined);
    return result;
  },
  delete_quotes: async (input, { accessToken, fetcher }) => {
    await requestBusinessApi(accessToken, "DELETE", `/v1/orcamentos`, fetcher, input, undefined);
    return { success: true };
  },
  get_quote: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(
      accessToken,
      "GET",
      `/v1/orcamentos/${encodeContaAzulId(input.id, "id")}`,
      fetcher,
      undefined,
      undefined,
    );
    return result;
  },
  list_contracts: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(accessToken, "GET", `/v1/contratos`, fetcher, undefined, {
      pagina: input.pagina,
      tamanho_pagina: input.tamanho_pagina,
      campo_ordenado_ascendente: input.campo_ordenado_ascendente,
      campo_ordenado_descendente: input.campo_ordenado_descendente,
      busca_textual: input.busca_textual,
      cliente_id: input.cliente_id,
      data_inicio: input.data_inicio,
      data_fim: input.data_fim,
      tipo_pagamento: input.tipo_pagamento,
      status: input.status,
    });
    return result;
  },
  create_contract: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(accessToken, "POST", `/v1/contratos`, fetcher, input, undefined);
    return result;
  },
  get_next_contract_number: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(
      accessToken,
      "GET",
      `/v1/contratos/proximo-numero`,
      fetcher,
      undefined,
      undefined,
    );
    return result;
  },
  get_contract: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(
      accessToken,
      "GET",
      `/v1/contratos/${encodeContaAzulId(input.id, "id")}`,
      fetcher,
      undefined,
      undefined,
    );
    return result;
  },
  delete_contract: async (input, { accessToken, fetcher }) => {
    await requestBusinessApi(
      accessToken,
      "DELETE",
      `/v1/contratos/${encodeContaAzulId(input.id, "id")}`,
      fetcher,
      undefined,
      undefined,
    );
    return { success: true };
  },
  terminate_contract: async (input, { accessToken, fetcher }) => {
    await requestBusinessApi(
      accessToken,
      "POST",
      `/v1/contratos/${encodeContaAzulId(input.id, "id")}/encerrar`,
      fetcher,
      undefined,
      undefined,
    );
    return { success: true };
  },
  list_invoices: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(accessToken, "GET", `/v1/notas-fiscais`, fetcher, undefined, {
      data_inicial: input.data_inicial,
      data_final: input.data_final,
      pagina: input.pagina,
      tamanho_pagina: input.tamanho_pagina,
      documento_tomador: input.documento_tomador,
      numero_nota: input.numero_nota,
      id_venda: input.id_venda,
    });
    return result;
  },
  list_service_invoices: async (input, { accessToken, fetcher }) => {
    const result = await requestBusinessApi(accessToken, "GET", `/v1/notas-fiscais-servico`, fetcher, undefined, {
      pagina: input.pagina,
      tamanho_pagina: input.tamanho_pagina,
      data_competencia_de: input.data_competencia_de,
      data_competencia_ate: input.data_competencia_ate,
      ids: (input.ids as string[] | undefined)?.join(","),
      id_cliente: (input.id_cliente as string[] | undefined)?.join(","),
      numero_venda: input.numero_venda,
      numero_nfse_inicial: input.numero_nfse_inicial,
      numero_nfse_final: input.numero_nfse_final,
      numero_rps_inicial: input.numero_rps_inicial,
      numero_rps_final: input.numero_rps_final,
      status: (input.status as string[] | undefined)?.join(","),
      tipo_negociacao: input.tipo_negociacao,
    });
    return result;
  },
  link_invoices_to_manifest: async (input, { accessToken, fetcher }) => {
    await requestBusinessApi(accessToken, "POST", `/v1/notas-fiscais/vinculo-mdfe`, fetcher, input, undefined);
    return { success: true };
  },
};
