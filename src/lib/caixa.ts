/**
 * Caixa (pedido 9, 10/12; ancorado no saldo conferido no pedido 10, 10/12): "livre agora" × "preso".
 *
 * Tudo é calculado em MX$ (a moeda do saldo da Zenith) e convertido para R$ pela taxa MXN atual na saída. Vendas em BRL, ARS ou COP
 * entram em MX$ pela taxa do dia da aprovação (o inverso de como foram convertidas).
 *
 * Âncora: o ÚLTIMO "saldo conferido na Zenith" (disponível, a liberar, reserva, com a data) manda. Depois dele:
 *   disponível = conferido + liberações depois + antecipações (bruto − taxa) − saques − reembolsos
 *   retido     = em processamento conferido + líquido das vendas aprovadas depois − liberações depois − bruto antecipado depois
 * A agenda de liberações só tem o que ainda está preso: o "a liberar" conferido é distribuído pelas vendas que ainda não tinham
 * liberado na data da conferência (a data de liberação de cada uma vem da regra: aprovação + prazo de saldo) e ajustado ao total
 * conferido; a reserva conferida cai na data informada; as vendas novas seguem a regra (saldo D+prazo, reserva % e D+prazo).
 * Uma antecipação tira o bruto do retido (proporcionalmente de tudo que ainda vai liberar) e põe bruto − taxa no disponível;
 * a taxa vira custo "taxas financeiras" no lucro (ver calculo/financeiros.ts).
 * Sem nenhum conferido, o modelo parte do marco zero (aviso na tela). Com 2+ conferidos, o disponível calculado entre eles é
 * comparado com o conferido (o termômetro do modelo).
 * Fora da Zenith: o último saldo informado à mão (conta da empresa + crédito no cartão). Os números prontos vão para a linha de `resumos`.
 */
import { sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { executar } from "@/db";
import { numeroVigente, parametroVigente, fatorImpostoMeta, type Parametro, type CambioFn } from "@/lib/calculo";
import { cobrancasEmBrl, type CustoFixoCalc } from "@/lib/calculo/fixos";

const TZ = process.env.APP_TZ ?? "America/Sao_Paulo";
const MARCO_DIA = "2026-10-03";
export type ClasseVenda = "spei" | "oxxo" | "cbu" | "cartao" | "outros";
const CLASSES: ClasseVenda[] = ["spei", "oxxo", "cbu", "cartao", "outros"];
export type RegistroCaixa = {
  id: number; tipo: "saque_zenith" | "saldo_zenith" | "saldo_fora" | "antecipacao" | string; data: Date; valor: number; valor2: number | null; moeda: string; observacao: string | null;
  aLiberar?: number | null; aLiberarAte?: string | null; reserva?: number | null; reservaAte?: string | null;
};
export type LinhaVendaCaixa = { dia: string; metodo: ClasseVenda; reservaLib: string | null; liquido: number; reserva: number };
export type ReembolsoCaixa = { dia: string; liquido: number };
export type PrazosCaixa = { repasse: Record<ClasseVenda, number>; reserva: Record<ClasseVenda, number> };

export type Caixa = {
  calculadoEm: string; hoje: string; taxaMxn: number | null;
  zenith: {
    disponivel: number; retido: number; // R$ (MX$ nativo × taxa atual)
    disponivelMxn: number; retidoMxn: number;
    liberacoes: { hoje: number; amanha: number; prox7: number }; // R$ que entra no disponível hoje / amanhã / em 2 a 7 dias
    base: { data: string; disponivelMxn: number; processandoMxn: number; aLiberarMxn: number | null; aLiberarAte: string | null; reservaMxn: number | null; reservaAte: string | null } | null;
    saquesDepois: number; antecipacoesDepois: { bruto: number; taxa: number }; // R$
    semConferencia: boolean;
    ajusteALiberar: { modeladoMxn: number; conferidoMxn: number } | null; // o modelo das vendas pendentes na data da conferência × o a liberar conferido
    diferencas: { tipo: "disponivel"; data: string; calculadoBrl: number; conferidoBrl: number }[];
  };
  /** Fora da Zenith = SALDO CORRENTE (pedido 11): último saldo informado (conta + cartão) − gasto desde então + PIX recebido dos saques. R$. */
  fora: { data: string; conta: number; cartao: number; base: number; gastoAds: number; custosFixos: number; recargasIa: number; recebidoSaques: number; gastoTotal: number; saldo: number; limite: number; nivel: "ok" | "baixo" | "negativo" } | null;
  livre: number; preso: number; total: number; // R$: livre = disponível Zenith + fora; preso = retido Zenith
  prazos: PrazosCaixa;
};

const DIA = 86_400_000;
export const somarDias = (dia: string, n: number) => new Date(new Date(`${dia}T12:00:00Z`).getTime() + n * DIA).toISOString().slice(0, 10);
export const diaBrt = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

/** Prazo específico da classe (zenith_repasse_dias_<classe>) ou o genérico; reserva idem (zenith_reserva_dias[_<classe>]). */
export function prazosDe(params: Parametro[], quando: Date): PrazosCaixa {
  const repasse = {} as Record<ClasseVenda, number>, reserva = {} as Record<ClasseVenda, number>;
  const generico = (base: string, classe: ClasseVenda, padrao: number) => {
    const esp = parametroVigente(params, `${base}_${classe}`, quando);
    return esp ? Number(esp.valor) : numeroVigente(params, base === "zenith_repasse_dias" ? `${base}_${classe === "spei" || classe === "oxxo" ? classe : "outros"}` : base, quando, padrao);
  };
  for (const c of CLASSES) { repasse[c] = generico("zenith_repasse_dias", c, 30); reserva[c] = generico("zenith_reserva_dias", c, 30); }
  return { repasse, reserva };
}

type Item = { dia: string; rel: string; valor: number; tipo: "net" | "reserva" };

/** Cálculo puro (testável): linhas agregadas por dia/classe → caixa. */
export function calcularCaixa(e: { linhas: LinhaVendaCaixa[]; reembolsos: ReembolsoCaixa[]; registros: RegistroCaixa[]; prazos: PrazosCaixa; agora: Date; taxaMxn: number | null; taxaMxnEm: (d: Date) => number | null; gastos?: { ads: number; fixos: number; recargas: number }; limiteCartao?: number }): Caixa {
  const hoje = diaBrt(e.agora); const { prazos } = e;
  const tx = e.taxaMxn ?? 0;
  const taxaDoDia = (dia: string) => e.taxaMxnEm(new Date(`${dia}T15:00:00Z`)) ?? e.taxaMxn ?? 1;
  const toMxn = (brl: number, dia: string) => brl / taxaDoDia(dia);
  const itens: Item[] = [];
  for (const l of e.linhas) {
    const net = toMxn(l.liquido - l.reserva, l.dia), res = toMxn(l.reserva, l.dia);
    if (net) itens.push({ dia: l.dia, rel: somarDias(l.dia, prazos.repasse[l.metodo]), valor: net, tipo: "net" });
    if (res) itens.push({ dia: l.dia, rel: l.reservaLib ?? somarDias(l.dia, prazos.reserva[l.metodo]), valor: res, tipo: "reserva" });
  }
  const soma = (xs: { valor: number }[]) => xs.reduce((s, x) => s + x.valor, 0);
  const conferidos = e.registros.filter((r) => r.tipo === "saldo_zenith").sort((a, b) => a.data.getTime() - b.data.getTime());
  const ultimo = conferidos.at(-1) ?? null, penultimo = conferidos.length > 1 ? conferidos.at(-2)! : null;
  const emMxn = (r: RegistroCaixa, v: number) => (r.moeda === "BRL" ? v / (e.taxaMxnEm(r.data) ?? e.taxaMxn ?? 1) : v);
  const saques = e.registros.filter((r) => r.tipo === "saque_zenith").map((r) => ({ data: r.data, mxn: emMxn(r, r.valor) }));
  const antecip = e.registros.filter((r) => r.tipo === "antecipacao").map((r) => ({ data: r.data, bruto: r.valor, taxa: r.valor2 ?? 0 }));

  /** Estado do saldo da Zenith em `ateDia`/`ateData`, ancorado em `base` (ou desde o marco zero, sem âncora). */
  const estado = (base: RegistroCaixa | null, ateDia: string, ateData: Date) => {
    const Dd = base ? diaBrt(base.data) : null;
    let pend: Item[] = []; let disp0 = 0; let ajuste: { modeladoMxn: number; conferidoMxn: number } | null = null;
    if (base && Dd) {
      const pre = itens.filter((i) => i.tipo === "net" && i.dia <= Dd && i.rel > Dd); // vendas anteriores ainda sem liberar na data da conferência
      const aLib = base.aLiberar ?? Math.max(0, (base.valor2 ?? 0) - (base.reserva ?? 0));
      const modelado = soma(pre);
      const f = modelado > 0 ? aLib / modelado : 0;
      pend.push(...pre.map((i) => ({ ...i, valor: i.valor * f })));
      if (modelado === 0 && aLib > 0) pend.push({ dia: Dd, rel: base.aLiberarAte ?? somarDias(Dd, prazos.repasse.outros), valor: aLib, tipo: "net" });
      const resv = base.reserva ?? 0;
      if (resv > 0) pend.push({ dia: Dd, rel: base.reservaAte ?? somarDias(Dd, prazos.reserva.outros), valor: resv, tipo: "reserva" });
      pend.push(...itens.filter((i) => i.dia > Dd));
      disp0 = base.valor; ajuste = { modeladoMxn: modelado, conferidoMxn: aLib };
    } else pend = itens;
    const depois = (d: Date) => (!base || d > base.data) && d <= ateData;
    const liberado = soma(pend.filter((i) => i.rel <= ateDia && (!Dd || i.rel > Dd)));
    const ant = antecip.filter((a) => depois(a.data));
    const A = ant.reduce((s, a) => s + a.bruto, 0), taxaA = ant.reduce((s, a) => s + a.taxa, 0);
    const sq = saques.filter((s) => depois(s.data)).reduce((s, x) => s + x.mxn, 0);
    const reemb = e.reembolsos.filter((r) => (!Dd || r.dia > Dd) && r.dia <= ateDia).reduce((s, r) => s + toMxn(r.liquido, r.dia), 0);
    const futuro = pend.filter((i) => i.rel > ateDia);
    const T = soma(futuro); const fator = T > 0 ? Math.max(0, T - A) / T : 0;
    const futuroEsc = futuro.map((i) => ({ ...i, valor: i.valor * fator }));
    return { disponivel: disp0 + liberado + (A - taxaA) - sq - reemb, retido: soma(futuroEsc), liberadoHoje: soma(pend.filter((i) => i.rel === ateDia)), futuroEsc, sq, A, taxaA, ajuste };
  };
  const agoraE = estado(ultimo, hoje, e.agora);
  const diferencas: Caixa["zenith"]["diferencas"] = [];
  if (ultimo && penultimo) {
    const dU = diaBrt(ultimo.data); const calc = estado(penultimo, dU, ultimo.data).disponivel;
    diferencas.push({ tipo: "disponivel", data: dU, calculadoBrl: calc * tx, conferidoBrl: ultimo.valor * tx });
  }
  const fora = e.registros.filter((r) => r.tipo === "saldo_fora").sort((a, b) => a.data.getTime() - b.data.getTime()).at(-1) ?? null;
  // saldo corrente: o que foi gasto desde a data do saldo informado sai; o R$ recebido dos saques depois dele entra (o PIX vai para a conta e o cartão)
  const g = e.gastos ?? { ads: 0, fixos: 0, recargas: 0 };
  const recebidoSaques = fora ? e.registros.filter((r) => r.tipo === "saque_zenith" && r.data > fora.data).reduce((s, r) => s + (r.moeda === "BRL" ? r.valor : (r.valor2 ?? 0)), 0) : 0;
  const base = fora ? fora.valor + (fora.valor2 ?? 0) : 0;
  const gastoTotal = g.ads + g.fixos + g.recargas;
  const saldoFora = base - gastoTotal + recebidoSaques;
  const limite = e.limiteCartao ?? 300;
  const foraTotal = fora ? saldoFora : 0;
  const amanha = somarDias(hoje, 1), ate7 = somarDias(hoje, 7);
  const dispBrl = agoraE.disponivel * tx, retBrl = agoraE.retido * tx;
  return {
    calculadoEm: e.agora.toISOString(), hoje, taxaMxn: e.taxaMxn,
    zenith: {
      disponivel: dispBrl, retido: retBrl, disponivelMxn: agoraE.disponivel, retidoMxn: agoraE.retido,
      liberacoes: { hoje: agoraE.liberadoHoje * tx, amanha: soma(agoraE.futuroEsc.filter((i) => i.rel === amanha)) * tx, prox7: soma(agoraE.futuroEsc.filter((i) => i.rel > amanha && i.rel <= ate7)) * tx },
      base: ultimo ? { data: ultimo.data.toISOString(), disponivelMxn: ultimo.valor, processandoMxn: ultimo.valor2 ?? 0, aLiberarMxn: ultimo.aLiberar ?? null, aLiberarAte: ultimo.aLiberarAte ?? null, reservaMxn: ultimo.reserva ?? null, reservaAte: ultimo.reservaAte ?? null } : null,
      saquesDepois: agoraE.sq * tx, antecipacoesDepois: { bruto: agoraE.A * tx, taxa: agoraE.taxaA * tx }, semConferencia: !ultimo,
      ajusteALiberar: agoraE.ajuste, diferencas,
    },
    fora: fora ? { data: fora.data.toISOString(), conta: fora.valor, cartao: fora.valor2 ?? 0, base, gastoAds: g.ads, custosFixos: g.fixos, recargasIa: g.recargas, recebidoSaques, gastoTotal, saldo: saldoFora, limite, nivel: saldoFora < 0 ? "negativo" : saldoFora < limite ? "baixo" : "ok" } : null,
    livre: dispBrl + foraTotal, preso: retBrl, total: dispBrl + retBrl + foraTotal, prazos,
  };
}

const CLASSE_SQL = `case when lower(coalesce(payload->>'metodo_pagamento', payload->>'metodo', payload->'data'->>'paymentMethod', payload->'data'->>'method', '')) like '%oxxo%' then 'oxxo'
  when moeda = 'ARS' or lower(coalesce(payload->>'metodo_pagamento', payload->>'metodo', payload->'data'->>'paymentMethod', payload->'data'->>'method', '')) ~ 'cbu|bank_transfer' then 'cbu'
  when lower(coalesce(payload->>'metodo_pagamento', payload->>'metodo', payload->'data'->>'paymentMethod', payload->'data'->>'method', '')) ~ 'spei|clabe' then 'spei'
  when lower(coalesce(payload->>'metodo_pagamento', payload->>'metodo', payload->'data'->>'paymentMethod', payload->'data'->>'method', '')) ~ 'card|tarjeta|credit|debit' then 'cartao' else 'outros' end`;

/** Registros de caixa (pequena tabela). */
export async function lerRegistrosCaixa(): Promise<RegistroCaixa[]> {
  try {
    const rows = await executar((d) => d.execute(sql`select id, tipo, data, valor::float as valor, valor2::float as valor2, moeda, observacao, a_liberar::float as a_liberar, a_liberar_ate::text as a_liberar_ate, reserva::float as reserva, reserva_ate::text as reserva_ate from caixa_registros order by data`), 8000, "registros de caixa") as unknown as (Omit<RegistroCaixa, "data" | "aLiberar" | "aLiberarAte" | "reservaAte"> & { data: string | Date; a_liberar: number | null; a_liberar_ate: string | null; reserva_ate: string | null })[];
    return rows.map((r) => ({ id: r.id, tipo: r.tipo, data: new Date(r.data), valor: r.valor, valor2: r.valor2, moeda: r.moeda, observacao: r.observacao, aLiberar: r.a_liberar, aLiberarAte: r.a_liberar_ate, reserva: r.reserva, reservaAte: r.reserva_ate }));
  } catch (e) {
    if (/caixa_registros|a_liberar|reserva_ate/.test(String(e instanceof Error ? `${e.message} ${(e as { cause?: Error }).cause?.message ?? ""}` : e))) return []; // migração pendente
    throw e;
  }
}

/** Leitura agregada no banco: vendas aprovadas da janela por dia/classe/data de liberação da reserva + reembolsos. ~100 linhas pequenas. */
export async function carregarCaixa(agora: Date, params: Parametro[], cambio: CambioFn, taxaMxn: number | null, registros?: RegistroCaixa[], custosFixos: CustoFixoCalc[] = []): Promise<Caixa | null> {
  const prazos = prazosDe(params, agora);
  const regs = registros ?? await lerRegistrosCaixa();
  const conf = regs.filter((r) => r.tipo === "saldo_zenith").sort((a, b) => a.data.getTime() - b.data.getTime());
  const base = conf.length > 1 ? conf.at(-2)! : conf.at(-1) ?? null; // com 2+ conferidos a janela parte do penúltimo (para a diferença do disponível)
  const margem = Math.max(...Object.values(prazos.repasse)) + 3;
  const inicioDia = base ? somarDias(diaBrt(base.data), -margem) : MARCO_DIA;
  const ini = fromZonedTime(`${inicioDia}T00:00:00`, TZ).toISOString();
  const aprovadas = await executar((d) => d.execute(sql`
    select to_char(aprovada_em at time zone ${TZ}, 'YYYY-MM-DD') as dia, ${sql.raw(CLASSE_SQL)} as metodo,
           to_char(reserva_liberada_em at time zone ${TZ}, 'YYYY-MM-DD') as rl,
           sum(liquido_brl)::float as liquido, sum(reserva_brl)::float as reserva
    from vendas
    where fonte = 'zenith' and status in ('aprovada', 'reembolsada', 'chargeback') and aprovada_em is not null and aprovada_em >= ${ini}::timestamptz
    group by 1, 2, 3`), 10000, "caixa: vendas aprovadas") as unknown as { dia: string; metodo: ClasseVenda; rl: string | null; liquido: number; reserva: number }[];
  const reemb = await executar((d) => d.execute(sql`
    select to_char(reembolsada_em at time zone ${TZ}, 'YYYY-MM-DD') as dia, sum(liquido_brl)::float as liquido
    from vendas where fonte = 'zenith' and status in ('reembolsada', 'chargeback') and reembolsada_em is not null and reembolsada_em >= ${fromZonedTime(`${base ? diaBrt(base.data) : MARCO_DIA}T00:00:00`, TZ).toISOString()}::timestamptz
    group by 1`), 8000, "caixa: reembolsos") as unknown as { dia: string; liquido: number }[];
  const baseFora = regs.filter((r) => r.tipo === "saldo_fora").sort((a, b) => a.data.getTime() - b.data.getTime()).at(-1) ?? null;
  const gastos = baseFora ? await gastosDesde(baseFora.data, agora, params, cambio, custosFixos) : undefined;
  return calcularCaixa({
    gastos, limiteCartao: numeroVigente(params, "alerta_saldo_cartao_brl", agora, 300),
    linhas: aprovadas.map((a) => ({ dia: a.dia, metodo: a.metodo, reservaLib: a.rl, liquido: a.liquido, reserva: a.reserva })), reembolsos: reemb, registros: regs, prazos, agora, taxaMxn,
    taxaMxnEm: (d) => cambio("MXNBRL", d),
  });
}

/**
 * Gasto desde `desde` (data e hora do último saldo informado fora da Zenith), em R$, tudo o que sai do cartão/conta:
 *  - anúncios COM imposto: Meta ÷ (1 − imposto_meta_pct) e TikTok (imposto_tiktok_pct), da coleta de 10 min; a hora que contém `desde` entra proporcional;
 *  - custos fixos cobrados depois (no dia da cobrança; dólar pelo câmbio do dia × (1 + IOF));
 *  - recargas de IA registradas depois (OpenAI em US$; kie.ai em créditos × kie_usd_por_credito), em R$ pelo câmbio do dia × (1 + IOF).
 */
export async function gastosDesde(desde: Date, agora: Date, params: Parametro[], cambio: CambioFn, custosFixos: CustoFixoCalc[]): Promise<{ ads: number; fixos: number; recargas: number }> {
  const d0 = desde.toISOString();
  const ads = await executar((d) => d.execute(sql`
    select fonte, to_char(instante at time zone ${TZ}, 'YYYY-MM-DD') as dia,
           sum(valor_brl * case when granularidade = 'hora' then greatest(0, least(1, extract(epoch from (instante + interval '1 hour' - ${d0}::timestamptz)) / 3600))
                                when instante >= ${d0}::timestamptz then 1 else 0 end)::float as valor
    from lancamentos
    where fonte in ('meta', 'tiktok') and tipo = 'gasto_anuncio' and instante + interval '1 day' > ${d0}::timestamptz and instante <= ${agora.toISOString()}::timestamptz
    group by 1, 2`), 10000, "gasto de anúncios desde o saldo") as unknown as { fonte: string; dia: string; valor: number }[];
  let gastoAds = 0;
  for (const a of ads) {
    const quando = new Date(`${a.dia}T15:00:00Z`);
    gastoAds += a.valor * fatorImpostoMeta(numeroVigente(params, a.fonte === "tiktok" ? "imposto_tiktok_pct" : "imposto_meta_pct", quando, a.fonte === "tiktok" ? 0 : 12.15));
  }
  const apos = diaBrt(desde), ate = diaBrt(agora);
  const iof = (dia: Date) => numeroVigente(params, "iof_cartao_pct", dia, 3.5);
  const fixos = cobrancasEmBrl(custosFixos, apos, ate, cambio, iof).reduce((s, c) => s + c.brl, 0);
  const rec = await executar((d) => d.execute(sql`select fonte, instante, valor_original::float as valor from lancamentos where tipo = 'recarga_ia' and instante > ${d0}::timestamptz and instante <= ${agora.toISOString()}::timestamptz`), 8000, "recargas de IA desde o saldo") as unknown as { fonte: string; instante: string | Date; valor: number }[];
  let recargas = 0;
  for (const r of rec) {
    const quando = new Date(r.instante);
    const usd = r.fonte === "kie" ? r.valor * numeroVigente(params, "kie_usd_por_credito", quando, 0.005) : r.valor;
    const taxa = cambio("USDBRL", quando); if (taxa == null) continue;
    recargas += usd * taxa * (1 + iof(quando) / 100);
  }
  return { ads: gastoAds, fixos, recargas };
}
