import type { Parametro, CambioFn } from "./tipos";

/** Devolve o parâmetro vigente em `quando` (vigencia_inicio <= quando < vigencia_fim). */
export function parametroVigente(params: Parametro[], chave: string, quando: Date): Parametro | null {
  const t = quando.getTime();
  let melhor: Parametro | null = null;
  for (const p of params) {
    if (p.chave !== chave) continue;
    if (p.vigenciaInicio.getTime() > t) continue;
    if (p.vigenciaFim && p.vigenciaFim.getTime() <= t) continue;
    if (!melhor || p.vigenciaInicio > melhor.vigenciaInicio) melhor = p;
  }
  return melhor;
}

export function numeroVigente(params: Parametro[], chave: string, quando: Date, padrao?: number): number {
  const p = parametroVigente(params, chave, quando);
  if (!p) {
    if (padrao !== undefined) return padrao;
    throw new Error(`Parâmetro "${chave}" sem vigência em ${quando.toISOString()}`);
  }
  const n = Number(p.valor);
  if (Number.isNaN(n)) throw new Error(`Parâmetro "${chave}" não é numérico: ${p.valor}`);
  return n;
}

export function textoVigente(params: Parametro[], chave: string, quando: Date, padrao?: string): string {
  const p = parametroVigente(params, chave, quando);
  if (!p) {
    if (padrao !== undefined) return padrao;
    throw new Error(`Parâmetro "${chave}" sem vigência em ${quando.toISOString()}`);
  }
  return p.valor;
}

/** Fator que leva o gasto exibido da Meta ao gasto com imposto: 1 / (1 − pct/100). 12,15% → 1,1383. */
export function fatorImpostoMeta(pct: number): number {
  return 1 / (1 - pct / 100);
}

/** Chaves conhecidas e valores iniciais (usados pelo seed). */
export const PARAMETROS_PADRAO: Record<string, { valor: string; observacao: string }> = {
  marco_zero: { valor: "2026-10-03T03:00:00.000Z", observacao: "03/10/2026 00:00 Brasília. Tudo antes é histórico." },
  imposto_meta_pct: { valor: "12.15", observacao: "Imposto sobre anúncios da Meta. Gasto com imposto = exibido ÷ (1 − 12,15%)." },
  imposto_tiktok_pct: { valor: "0", observacao: "Imposto sobre anúncios do TikTok (mesma regra da Meta: exibido ÷ (1 − %)). 0 = o valor exibido já é o custo final." },
  taxa_zenith_pct: { valor: "7.99", observacao: "Taxa percentual da Zenith sobre o bruto." },
  taxa_zenith_fixa_mxn: { valor: "5", observacao: "Taxa fixa por venda em MXN (venda em pesos)." },
  taxa_zenith_fixa_brl: { valor: "5", observacao: "Taxa fixa por venda em BRL (venda em reais)." },
  cambio_zenith_pct: { valor: "2", observacao: "Taxa de câmbio da Zenith sobre o bruto." },
  reserva_zenith_pct: { valor: "10", observacao: "Reserva retida pela Zenith, em % do bruto (conferido: 10%). Não é custo; usada quando a fonte não informa o valor." },
  imposto_lucro_pct: { valor: "8", observacao: "Imposto sobre o lucro do período. Se a base for negativa, 0." },
  imposto_lucro_base: { valor: "a", observacao: "a = lucro bruto; b = receita líquida; c = receita líquida − Meta com imposto." },
  meta_receita_mes: { valor: "0", observacao: "Meta de Receita Líquida do mês (R$). 0 = sem meta." },
  meta_lucro_mes: { valor: "0", observacao: "Meta de Lucro Líquido do mês (R$). 0 = sem meta." },
  alerta_saldo_horas: { valor: "6", observacao: "Aviso quando o saldo de uma IA durar menos que N horas no ritmo das últimas 3 h." },
  alerta_saldo_usd: { valor: "3", observacao: "Aviso quando o saldo de uma IA ficar abaixo de US$ N." },
  pendente_expira_oxxo_h: { valor: "72", observacao: "Checkout OXXO pendente some da lista após N horas sem pagamento." },
  pendente_expira_spei_h: { valor: "24", observacao: "Checkout SPEI pendente some da lista após N horas sem pagamento." },
  pendente_expira_outros_h: { valor: "48", observacao: "Outros métodos: pendente some após N horas." },
  alerta_repeticao_h: { valor: "3", observacao: "Um mesmo alerta no WhatsApp só se repete depois de N horas enquanto o problema continuar." },
  alerta_saldo_cartao_brl: { valor: "300", observacao: "Aviso quando o saldo fora da Zenith (conta + crédito no cartão, em R$) ficar abaixo deste valor: o cartão pode zerar e os anúncios parar." },
  spread_cartao_pct: { valor: "auto", observacao: "Spread do banco sobre o dólar do cartão (além do IOF), em %. \"auto\" = calibrado pelas cobranças reais já conferidas (cotação cobrada ÷ PTAX do dia − 1); ou digite um número para fixar. Vale para os custos fixos em dólar e recargas." },
  cambio_saque_provisao_pct: { valor: "auto", observacao: "Perda de câmbio (e tarifa) do saque, provisionada em cada venda aprovada, em % do líquido. \"auto\" = calibrado pelos saques registrados (perda real ÷ MX$ debitado × PTAX); ou digite um número para fixar. No saque entra só a diferença entre o real e o provisionado." },
  iof_cartao_pct: { valor: "3.5", observacao: "IOF do cartão internacional, em %, somado ao câmbio dos custos fixos em dólar (assinaturas pagas no cartão)." },
  zenith_repasse_dias_spei: { valor: "1", observacao: "Dias até o líquido de uma venda SPEI ficar disponível para saque na Zenith (suposição inicial; ajuste pela conferência do saldo)." },
  zenith_repasse_dias_oxxo: { valor: "2", observacao: "Dias até o líquido de uma venda OXXO ficar disponível para saque (suposição inicial)." },
  zenith_repasse_dias_outros: { valor: "2", observacao: "Dias até o líquido das demais vendas (Argentina, Colômbia, cartão…) ficar disponível para saque (suposição inicial)." },
  zenith_reserva_dias: { valor: "30", observacao: "Dias até a reserva (10% do bruto) ser liberada, quando a Zenith não informa a data (suposição inicial)." },
  kie_pacote_creditos: { valor: "1000", observacao: "Tamanho do pacote de recarga do kie.ai (1.000 créditos = US$ 5). Usado para inferir uso quando há recarga entre duas leituras." },
};

/** Cobranças reais do cartão em dólar usadas para calibrar o spread (data → R$ por US$ cobrado, antes do IOF). */
export const COTACOES_CARTAO_REF: { dia: string; brlPorUsd: number }[] = [
  { dia: "2026-12-14", brlPorUsd: 6.041 },
  { dia: "2026-12-20", brlPorUsd: 6.026 },
];

/** Spread do cartão (%) = média de (cotação cobrada ÷ PTAX do dia − 1). Retorna null se não há PTAX para calibrar. */
export function calibrarSpreadCartao(cambio: CambioFn): number | null {
  const xs: number[] = [];
  for (const c of COTACOES_CARTAO_REF) {
    const ptax = cambio("USDBRL", new Date(`${c.dia}T15:00:00Z`));
    if (ptax != null && ptax > 0) xs.push((c.brlPorUsd / ptax - 1) * 100);
  }
  return xs.length ? Math.max(0, xs.reduce((a, b) => a + b, 0) / xs.length) : null;
}

/** Adicional total do cartão em dólar (%): (1 + spread) × (1 + IOF) − 1. O spread "auto" é calibrado pelo câmbio; manual vale o número digitado. */
export function adicionalCartaoPct(params: Parametro[], cambio: CambioFn, dia: Date): number {
  const iof = numeroVigente(params, "iof_cartao_pct", dia, 3.5);
  const txt = textoVigente(params, "spread_cartao_pct", dia, "auto").trim().replace(",", ".");
  const manual = Number(txt);
  const spread = txt !== "" && txt !== "auto" && Number.isFinite(manual) ? manual : (calibrarSpreadCartao(cambio) ?? 0);
  return ((1 + spread / 100) * (1 + iof / 100) - 1) * 100;
}
