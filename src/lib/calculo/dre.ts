import type { Entrada, LinhaDRE, ResultadoDRE, VendaCalc, LancamentoCalc, Periodo } from "./tipos";
import { numeroVigente, textoVigente, fatorImpostoMeta, adicionalCartaoPct } from "./parametros";
import { dentro } from "./periodo";
import { valorBrlNoPeriodo } from "./recorrentes";
import { custosFixosNoPeriodo } from "./fixos";
import { calibrarProvisaoSaque } from "./financeiros";

const soma = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const qtd = (xs: { quantidade?: number }[]) => soma(xs.map((x) => x.quantidade ?? 1)); // linhas agregadas valem por várias
const div = (a: number, b: number) => (b === 0 ? null : a / b);

/**
 * Calcula a DRE e os indicadores de um período. Função pura: mesma entrada, mesma saída.
 * Os cartões do painel e a tabela da DRE usam ESTA função, por isso batem centavo a centavo.
 */
export function calcularDRE(e: Entrada): ResultadoDRE {
  const { periodo: p, parametros: params, opcoes: op } = e;
  const avisos: string[] = [];
  const marco = op.marcoZero.getTime();
  const conta = (historico: boolean) => op.incluirHistorico || !historico;

  // ---------- Receita (vendas aprovadas no período) ----------
  const aprovadasNoPeriodo = e.vendas.filter(
    (v) => conta(v.historico) && v.aprovadaEm && dentro(v.aprovadaEm, p) && v.status !== "pendente" && v.status !== "cancelada",
  );
  const receitaBrutaMxn = soma(aprovadasNoPeriodo.filter((v) => v.moeda === "MXN").map((v) => v.brutoOriginal));
  const receitaBrutaBrl = soma(aprovadasNoPeriodo.map((v) => v.brutoBrl));
  const taxaZenithPct = soma(aprovadasNoPeriodo.map((v) => v.taxaPctBrl));
  const taxaZenithFixa = soma(aprovadasNoPeriodo.map((v) => v.taxaFixaBrl));
  const cambioZenith = soma(aprovadasNoPeriodo.map((v) => v.cambioPctBrl));
  const reservaVendas = soma(aprovadasNoPeriodo.map((v) => v.reservaBrl));

  // Reembolsos/chargebacks: linha negativa na data do reembolso (decisão do Erick, seção 12.3)
  const reembolsadasNoPeriodo = e.vendas.filter(
    (v) => conta(v.historico) && (v.status === "reembolsada" || v.status === "chargeback") && dentro(v.reembolsadaEm, p),
  );
  const reembolsos = soma(reembolsadasNoPeriodo.map((v) => v.liquidoBrl));

  const receitaLiquida = receitaBrutaBrl - taxaZenithPct - taxaZenithFixa - cambioZenith - reembolsos;

  // Conferência: o líquido vindo da fonte tem de bater com bruto − deduções.
  const liquidoFonte = soma(aprovadasNoPeriodo.map((v) => v.liquidoBrl));
  if (Math.abs(liquidoFonte - (receitaBrutaBrl - taxaZenithPct - taxaZenithFixa - cambioZenith)) > 0.01) {
    avisos.push(`Líquido informado pela fonte (${liquidoFonte.toFixed(2)}) difere de bruto − deduções.`);
  }

  // Reserva retida (informativa, só de venda nova): aprovada desde o marco zero e ainda não liberada
  const reservaRetida = soma(
    e.vendas
      .filter((v) => v.fonte !== "manual" && v.aprovadaEm && v.aprovadaEm.getTime() >= marco && v.aprovadaEm < p.fim && !v.reservaLiberadaEm && v.status === "aprovada")
      .map((v) => v.reservaBrl),
  );

  // Pendentes (informativo, fora da receita): criadas até o fim do período, ainda pendentes e dentro do prazo do método
  // (checkouts abandonados de OXXO/SPEI expiram: parâmetros pendente_expira_*_h)
  const prazoH = (metodo: string | null | undefined) => {
    const m = (metodo ?? "").toLowerCase();
    const chave = m.includes("oxxo") ? "pendente_expira_oxxo_h" : m.includes("spei") || m.includes("clabe") ? "pendente_expira_spei_h" : "pendente_expira_outros_h";
    return numeroVigente(params, chave, p.fim, m.includes("oxxo") ? 72 : m.includes("spei") || m.includes("clabe") ? 24 : 48);
  };
  const pendentes = e.vendas.filter((v) => conta(v.historico) && v.status === "pendente" && (!v.criadaEm || (v.criadaEm < p.fim && v.criadaEm.getTime() + prazoH(v.metodo) * 3_600_000 > p.fim.getTime())));
  const pendentesValor = soma(pendentes.map((v) => v.liquidoBrl));

  // ---------- Meta ----------
  // Gelatinas (pedido 18): campanha de outro negócio, pago com o giro das restaurações; sai do lucro e aparece à parte
  const metaTodos = e.lancamentos.filter((l) => l.fonte === "meta" && conta(l.historico) && dentro(l.instante, p));
  const meta = metaTodos.filter((l) => !l.outroNegocio);
  const investidoOutros = soma(metaTodos.filter((l) => l.outroNegocio).map((l) => l.valorBrl * fatorImpostoMeta(numeroVigente(params, "imposto_meta_pct", l.instante))));
  const metaExibido = soma(meta.map((l) => l.valorBrl));
  const metaComImposto = soma(meta.map((l) => l.valorBrl * fatorImpostoMeta(numeroVigente(params, "imposto_meta_pct", l.instante))));
  const metaImposto = metaComImposto - metaExibido;

  const metaPorConta = agrupar(meta, (l) => l.contaId ?? "sem conta", (l) => l.valorBrl * fatorImpostoMeta(numeroVigente(params, "imposto_meta_pct", l.instante)));
  const metaPorFrente = agrupar(meta, (l) => l.frente ?? "sem frente", (l) => l.valorBrl * fatorImpostoMeta(numeroVigente(params, "imposto_meta_pct", l.instante)));

  // ---------- TikTok (mesma regra da Meta, imposto próprio) ----------
  const tiktok = e.lancamentos.filter((l) => l.fonte === "tiktok" && conta(l.historico) && dentro(l.instante, p));
  const tiktokExibido = soma(tiktok.map((l) => l.valorBrl));
  const tiktokComImposto = soma(tiktok.map((l) => l.valorBrl * fatorImpostoMeta(numeroVigente(params, "imposto_tiktok_pct", l.instante, 0))));
  const tiktokImposto = tiktokComImposto - tiktokExibido;
  const tiktokPorFrente = agrupar(tiktok, (l) => l.frente ?? "sem frente", (l) => l.valorBrl * fatorImpostoMeta(numeroVigente(params, "imposto_tiktok_pct", l.instante, 0)));
  const anunciosComImposto = metaComImposto + tiktokComImposto;
  const temTiktok = e.lancamentos.some((l) => l.fonte === "tiktok");

  // ---------- IA ----------
  const ia = e.lancamentos.filter((l) => (l.fonte === "openai" || l.fonte === "kie") && l.tipo === "uso_ia" && conta(l.historico) && dentro(l.instante, p));
  const iaKie = soma(ia.filter((l) => l.fonte === "kie").map((l) => l.valorBrl));
  const iaOpenai = soma(ia.filter((l) => l.fonte === "openai").map((l) => l.valorBrl));

  // ---------- Manuais (ZapData, IA manual, Operação, entradas) ----------
  const manuaisAtivos = e.manuais.filter((m) => m.ativo && (op.incluirHistorico || m.comecaEm.getTime() >= marco || m.frequencia !== "unica"));
  type Item = { m: typeof manuaisAtivos[number]; brl: number };
  const itens: Item[] = [];
  for (const m of manuaisAtivos) {
    const r = valorBrlNoPeriodo(m, p, op.tz, op.cambio);
    if (r.indisponivel) { avisos.push(`Lançamento manual "${m.descricao}": ${r.indisponivel}`); continue; }
    if (r.brl !== 0) itens.push({ m, brl: r.brl });
  }
  const zapdata = soma(itens.filter((i) => i.m.tipo === "saida" && i.m.linhaDre === "zapdata").map((i) => i.brl));
  const iaManual = soma(itens.filter((i) => i.m.tipo === "saida" && i.m.linhaDre === "ia").map((i) => i.brl));
  const operacaoItens = op.incluirManuais ? itens.filter((i) => i.m.tipo === "saida" && i.m.linhaDre === "operacao") : [];
  const operacao = soma(operacaoItens.map((i) => i.brl));
  const operacaoPorCategoria = agrupar(operacaoItens, (i) => i.m.categoria, (i) => i.brl);
  const entradasItens = op.incluirManuais ? itens.filter((i) => i.m.tipo === "entrada") : [];
  const entradasManuais = soma(entradasItens.map((i) => i.brl));

  // ---------- Custos fixos recorrentes (lista em /parametros; ZapData, Claude, etc.), diluídos por dia; USD com câmbio do dia + IOF do cartão ----------
  const fixos = custosFixosNoPeriodo(e.custosFixos ?? [], p, op.tz, op.cambio, (d) => adicionalCartaoPct(params, op.cambio, d));
  for (const f of fixos) if (f.indisponivel) avisos.push(`Custo fixo "${f.nome}": ${f.indisponivel}`);
  const custosFixos = soma(fixos.map((f) => f.brl));

  // ---------- Custos financeiros (registros de caixa: antecipação e saque) ----------
  const fin = (e.financeiros ?? []).filter((f) => dentro(f.instante, p));
  const taxasFinanceiras = soma(fin.filter((f) => f.tipo === "taxas_financeiras").map((f) => f.custoBrl));
  // Câmbio do saque PROVISIONADO por venda (pedido 15): % calibrado pelos saques registrados (ou fixo em /parametros) sobre o líquido de cada venda
  // aprovada; no saque entra só a diferença entre a perda real e a provisionada (sem contar duas vezes). Sem saque registrado e sem % fixo, não provisiona.
  const txtProv = textoVigente(params, "cambio_saque_provisao_pct", new Date(Math.min(p.fim.getTime() - 1, Date.now())), "auto").trim().replace(",", ".");
  const provManual = txtProv !== "" && txtProv !== "auto" && Number.isFinite(Number(txtProv)) ? Number(txtProv) : null;
  const provisaoSaquePct = provManual ?? calibrarProvisaoSaque(e.financeiros ?? []) ?? 0;
  const saquesNoPeriodo = fin.filter((f) => f.tipo === "cambio_saque");
  const cambioSaqueProvisionado = aprovadasNoPeriodo.reduce((s, v) => s + Math.max(0, v.liquidoBrl) * provisaoSaquePct / 100, 0);
  const cambioSaqueAjuste = soma(saquesNoPeriodo.map((f) => (f.baseBrl != null && provisaoSaquePct > 0 ? f.custoBrl - f.baseBrl * provisaoSaquePct / 100 : f.custoBrl)));
  const cambioSaque = cambioSaqueProvisionado + cambioSaqueAjuste;
  const recebidoPix = soma(fin.map((f) => f.recebidoBrl));

  const iaTotal = iaKie + iaOpenai + iaManual;

  // ---------- Lucro ----------
  const custosTotais = anunciosComImposto + zapdata + custosFixos + taxasFinanceiras + cambioSaque + iaTotal + operacao;
  const lucroBruto = receitaLiquida - custosTotais + entradasManuais;

  // Imposto sobre lucro: parâmetro vigente no FIM do período (período fechado usa a regra daquele momento)
  const refImposto = new Date(Math.min(p.fim.getTime() - 1, Date.now()));
  const impostoPct = numeroVigente(params, "imposto_lucro_pct", refImposto, 8);
  const base = textoVigente(params, "imposto_lucro_base", refImposto, "a");
  const baseValor = base === "b" ? receitaLiquida : base === "c" ? receitaLiquida - anunciosComImposto : lucroBruto;
  const impostoLucro = Math.max(0, baseValor) * (impostoPct / 100);
  const lucroLiquido = lucroBruto - impostoLucro;

  const numVendas = qtd(aprovadasNoPeriodo);

  // ---------- Por produto ----------
  const comProduto = aprovadasNoPeriodo.filter((v) => v.produto);
  let porProduto: ResultadoDRE["porProduto"] = null;
  let porProdutoIndisponivel: string | undefined;
  if (numVendas === 0) porProdutoIndisponivel = "sem vendas no período";
  else if (comProduto.length === 0) porProdutoIndisponivel = "a fonte não informou o produto das vendas";
  else {
    const g = new Map<string, { qtd: number; receita: number }>();
    for (const v of comProduto) {
      const cur = g.get(v.produto!) ?? { qtd: 0, receita: 0 };
      cur.qtd += v.quantidade ?? 1; cur.receita += v.liquidoBrl; g.set(v.produto!, cur);
    }
    porProduto = [...g.entries()].map(([produto, x]) => ({ produto, qtd: x.qtd, receitaLiquida: x.receita, ticketMedio: x.receita / x.qtd }))
      .sort((a, b) => b.receitaLiquida - a.receitaLiquida);
    if (qtd(comProduto) < numVendas) avisos.push(`${numVendas - qtd(comProduto)} venda(s) sem produto informado ficaram fora de "Vendas por produto".`);
  }

  // ---------- Linhas da DRE ----------
  const L = (chave: string, rotulo: string, valor: number, nivel: LinhaDRE["nivel"], extra?: Partial<LinhaDRE>): LinhaDRE => ({ chave, rotulo, valor, nivel, ...extra });
  const filhos = (m: Map<string, number>, prefixo: string) => [...m.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => L(`${prefixo}:${k}`, k, -v, 2));

  const linhas: LinhaDRE[] = [
    L("receita_bruta", "Receita bruta", receitaBrutaBrl, 1, { extra: { mxn: receitaBrutaMxn, vendas: numVendas } }),
    L("taxa_zenith_pct", "(−) Taxa Zenith %", -taxaZenithPct, 1),
    L("taxa_zenith_fixa", "(−) Taxa fixa", -taxaZenithFixa, 1),
    L("cambio_zenith", "(−) Câmbio Zenith", -cambioZenith, 1),
    L("reembolsos", "(−) Reembolsos / chargebacks", -reembolsos, 1, { extra: { qtd: qtd(reembolsadasNoPeriodo) } }),
    L("receita_liquida", "Receita líquida", receitaLiquida, 0, { destaque: true }),
    L("meta_exibido", "(−) Meta exibido", -metaExibido, 1, {
      filhos: [
        ...filhos(agrupar(meta, (l) => l.contaId ?? "sem conta", (l) => l.valorBrl), "meta_conta_exibido"),
      ],
    }),
    L("meta_imposto", "(−) Imposto Meta", -metaImposto, 1),
    L("meta_com_imposto", "Meta com imposto (soma das duas acima)", -metaComImposto, 2, {
      informativo: true,
      filhos: [...filhos(metaPorConta, "meta_conta"), ...filhos(metaPorFrente, "meta_frente")],
    }),
    ...(temTiktok ? [
      L("tiktok_exibido", "(−) TikTok exibido", -tiktokExibido, 1),
      L("tiktok_imposto", "(−) Imposto TikTok", -tiktokImposto, 1),
      L("tiktok_com_imposto", "TikTok com imposto (soma das duas acima)", -tiktokComImposto, 2, { informativo: true, filhos: filhos(tiktokPorFrente, "tiktok_frente") }),
    ] : []),
    L("zapdata", "(−) ZapData diluído", -zapdata, 1),
    L("investido_outros", "Investido em outros negócios (Gelatinas) — fora do lucro, sai do caixa", -investidoOutros, 1, { informativo: true }),
    L("custos_fixos", "(−) Custos fixos", -custosFixos, 1, { filhos: [...fixos].sort((a, b) => b.brl - a.brl).map((f) => L(`custos_fixos:${f.nome}`, f.semValor ? `${f.nome} (preencher valor)` : f.nome, -f.brl, 2)) }),
    L("taxas_financeiras", "(−) Taxas financeiras (antecipação)", -taxasFinanceiras, 1),
    L("cambio_saque", "(−) Câmbio no saque (provisionado por venda + ajuste do saque)", -cambioSaque, 1),
    L("ia", "(−) IA", -iaTotal, 1, {
      filhos: [L("ia:kie", "kie.ai", -iaKie, 2), L("ia:openai", "OpenAI", -iaOpenai, 2), ...(iaManual ? [L("ia:manual", "IA (manual)", -iaManual, 2)] : [])],
    }),
    L("operacao", "(−) Operação", -operacao, 1, { filhos: filhos(operacaoPorCategoria, "operacao") }),
    L("entradas_manuais", "(+) Entradas manuais", entradasManuais, 1),
    L("lucro_bruto", "Lucro bruto", lucroBruto, 0, { destaque: true }),
    L("imposto_lucro", `(−) Imposto sobre lucro (${impostoPct}% da base ${base})`, -impostoLucro, 1),
    L("lucro_liquido", "Lucro líquido", lucroLiquido, 0, { destaque: true }),
    L("por_socio", "Metade para cada sócio", lucroLiquido / 2, 1),
    L("reserva_retida", "Reserva retida na Zenith (informativo)", reservaRetida, 1, { informativo: true }),
    L("pendentes", "Vendas pendentes (informativo)", pendentesValor, 1, { informativo: true, extra: { qtd: qtd(pendentes) } }),
  ];

  return {
    periodo: p,
    linhas,
    totais: {
      receitaBrutaMxn, receitaBrutaBrl, taxaZenithPct, taxaZenithFixa, cambioZenith, reembolsos, receitaLiquida,
      metaExibido, metaImposto, metaComImposto, tiktokExibido, tiktokImposto, tiktokComImposto, anunciosComImposto, zapdata, investidoOutros, reservaVendas, custosFixos, taxasFinanceiras, cambioSaque, cambioSaqueProvisionado, cambioSaqueAjuste, provisaoSaquePct, recebidoPix, ia: iaTotal, iaKie, iaOpenai, iaManual, operacao, entradasManuais,
      custosTotais, lucroBruto, impostoLucro, lucroLiquido, porSocio: lucroLiquido / 2,
      reservaRetida, pendentesQtd: qtd(pendentes), pendentesValor, numVendas, numReembolsos: qtd(reembolsadasNoPeriodo),
    },
    indicadores: {
      roas: receitaLiquida > 0 ? div(receitaLiquida, anunciosComImposto) : null,
      poas: receitaLiquida > 0 ? div(lucroBruto, anunciosComImposto) : null,
      margemLiquida: div(lucroLiquido, receitaLiquida),
      custoPorVenda: div(anunciosComImposto, numVendas),
      ticketMedioLiquido: div(receitaLiquida, numVendas),
      pontoEquilibrio: Math.max(0, -lucroBruto),
      roi: (() => { const custos = anunciosComImposto + iaTotal + taxaZenithPct + taxaZenithFixa + cambioZenith + impostoLucro; return custos > 0 ? lucroLiquido / custos : null; })(),
      taxasEImpostos: taxaZenithPct + taxaZenithFixa + cambioZenith + impostoLucro,
      cpa: div(anunciosComImposto, numVendas),
    },
    porProduto,
    porProdutoIndisponivel,
    avisos,
  };
}

function agrupar<T>(xs: T[], chave: (x: T) => string, valor: (x: T) => number): Map<string, number> {
  const m = new Map<string, number>();
  for (const x of xs) m.set(chave(x), (m.get(chave(x)) ?? 0) + valor(x));
  return m;
}

/** Variação entre atual e anterior: valor absoluto e percentual (null sem base). */
export function variacao(atual: number, anterior: number | null | undefined): { abs: number | null; pct: number | null } {
  if (anterior == null) return { abs: null, pct: null };
  const abs = atual - anterior;
  return { abs, pct: anterior === 0 ? null : abs / Math.abs(anterior) };
}

/** Arredonda para centavos só na exibição. */
export const centavos = (n: number) => Math.round(n * 100) / 100;

export type { Periodo, VendaCalc, LancamentoCalc };
