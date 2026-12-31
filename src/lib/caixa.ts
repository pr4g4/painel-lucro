/**
 * Caixa (pedido 9, 10/12; ancorado no saldo conferido no pedido 10, 10/12): "livre agora" × "preso".
 *
 * Tudo é calculado em MX$ (a moeda do saldo da Zenith) e convertido para R$ pela taxa MXN atual na saída. Vendas em BRL, ARS ou COP
 * entram em MX$ pela taxa do dia da aprovação (o inverso de como foram convertidas).
 *
 * Âncora: o ÚLTIMO "saldo conferido na Zenith" (disponível, a liberar, reserva, com a data) manda. Depois dele:
 *   disponível = conferido + liberações depois + antecipações (bruto − taxa) − saques − reembolsos
 *   retido     = em processamento conferido + líquido das vendas aprovadas depois − liberações depois − bruto antecipado depois
 * A agenda de liberações só tem o que ainda está preso (pedido 12): o "a liberar" conferido é uma FILA das vendas MAIS ANTIGAS ainda sem
 * liberar (as antecipações levam as mais novas); entre duas conferências a fila libera pela hora do dia e é recalibrada no total conferido,
 * e a diferença entre o liberado real e o calculado aparece na tela (liberacaoObservada); a reserva conferida cai na data informada; a reserva conferida cai na data informada; as vendas novas seguem a regra (saldo D+prazo, reserva % e D+prazo).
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
import { adicionalCartaoPct } from "@/lib/calculo/parametros";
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
    ritmo: { mxnPorDia: number | null; fonte: "observado" | "vendas_d30" }; // base da previsão de amanhã e 2 a 7 dias (estimativa)
    liberacoes: { hoje: number; amanha: number; prox7: number }; // R$ que entra no disponível hoje / amanhã / em 2 a 7 dias
    base: { data: string; disponivelMxn: number; processandoMxn: number; aLiberarMxn: number | null; aLiberarAte: string | null; reservaMxn: number | null; reservaAte: string | null } | null;
    saquesDepois: number; antecipacoesDepois: { bruto: number; taxa: number }; // R$
    semConferencia: boolean;
    /** Reserva presa em DUAS partes (pedido 16): a antiga (10%, D+180, vendas até 30/11) volta de uma vez perto do fim; a nova (5%, D+30) gira e libera todo dia. Valores = conferido repartido pelo modelo. */
    reservaPartes?: { antiga: { mxn: number; de: string; ate: string }; nova: { mxn: number; dias: number } } | null;
    ajusteALiberar: { modeladoMxn: number; conferidoMxn: number } | null; // o modelo das vendas pendentes na data da conferência × o a liberar conferido
    diferencas: { tipo: "disponivel"; data: string; calculadoBrl: number; conferidoBrl: number }[];
    /** Entre as DUAS últimas conferências: o que a Zenith liberou de fato × o que o modelo calculou (MX$), com a taxa observada por dia. */
    liberacaoObservada: { de: string; ate: string; dias: number; observadoMxn: number; calculadoMxn: number; porDiaMxn: number; taxa: number | null; antecipacoes: boolean; observadoBrl?: number; calculadoBrl?: number; porDiaBrl?: number } | null;
  };
  /** Fora da Zenith = SALDO CORRENTE (pedido 11): último saldo informado (conta + cartão) − gasto desde então + PIX recebido dos saques. R$. */
  fora: { data: string; conta: number; cartao: number; base: number; gastoAds: number; custosFixos: number; recargasIa: number; retiradasSocios?: number; recebidoSaques: number; gastoTotal: number; saldo: number; limite: number; nivel: "ok" | "baixo" | "negativo" } | null;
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
export function calcularCaixa(e: { linhas: LinhaVendaCaixa[]; reembolsos: ReembolsoCaixa[]; registros: RegistroCaixa[]; prazos: PrazosCaixa; agora: Date; taxaMxn: number | null; taxaMxnEm: (d: Date) => number | null; gastos?: { ads: number; fixos: number; recargas: number; retiradas?: number }; reservaDiasEm?: (dia: string, metodo: ClasseVenda) => number; limiteCartao?: number }): Caixa {
  const hoje = diaBrt(e.agora); const { prazos } = e;
  const tx = e.taxaMxn ?? 0;
  const taxaDoDia = (dia: string) => e.taxaMxnEm(new Date(`${dia}T15:00:00Z`)) ?? e.taxaMxn ?? 1;
  const toMxn = (brl: number, dia: string) => brl / taxaDoDia(dia);
  const itens: Item[] = [];
  for (const l of e.linhas) {
    const net = toMxn(l.liquido - l.reserva, l.dia), res = toMxn(l.reserva, l.dia);
    if (net) itens.push({ dia: l.dia, rel: somarDias(l.dia, prazos.repasse[l.metodo]), valor: net, tipo: "net" });
    if (res) itens.push({ dia: l.dia, rel: l.reservaLib ?? somarDias(l.dia, e.reservaDiasEm ? e.reservaDiasEm(l.dia, l.metodo) : prazos.reserva[l.metodo]), valor: res, tipo: "reserva" });
  }
  const soma = (xs: { valor: number }[]) => xs.reduce((s, x) => s + x.valor, 0);
  const conferidos = e.registros.filter((r) => r.tipo === "saldo_zenith").sort((a, b) => a.data.getTime() - b.data.getTime());
  const ultimo = conferidos.at(-1) ?? null, penultimo = conferidos.length > 1 ? conferidos.at(-2)! : null;
  const emMxn = (r: RegistroCaixa, v: number) => (r.moeda === "BRL" ? v / (e.taxaMxnEm(r.data) ?? e.taxaMxn ?? 1) : v);
  const saques = e.registros.filter((r) => r.tipo === "saque_zenith").map((r) => ({ data: r.data, mxn: emMxn(r, r.valor) }));
  const antecip = e.registros.filter((r) => r.tipo === "antecipacao").map((r) => ({ data: r.data, bruto: r.valor, taxa: r.valor2 ?? 0 }));

  // ---- Fila de recebíveis (pedido 12) -------------------------------------------------------------------------------------------
  // O "a liberar" conferido NÃO é o total das vendas dos últimos 30 dias: as antecipações levam os recebíveis mais novos, então o que
  // sobra é composto pelas vendas MAIS ANTIGAS (as que vencem primeiro). Cada conferência reconstrói a fila assim; entre duas
  // conferências a fila libera pela hora do dia (a Zenith libera ao longo do dia, não só à meia-noite) e é recalibrada no total conferido.
  const fracDia = (dia: string, d: Date) => Math.min(1, Math.max(0, (d.getTime() - fromZonedTime(`${dia}T00:00:00`, TZ).getTime()) / DIA));
  const rf = (rel: string, t: Date, fr: boolean) => { const d = diaBrt(t); return rel < d ? 1 : rel === d ? (fr ? fracDia(d, t) : 1) : 0; }; // fração já liberada de um recebível com vencimento `rel`
  type P = Item & { rf0: number }; // valor = o que faltava liberar quando a fila foi montada; rf0 = fração do dia já passada nesse momento
  const liberadoDe = (p: P, t: Date, fr: boolean) => (p.rf0 >= 1 ? 0 : p.valor * Math.max(0, rf(p.rel, t, fr) - p.rf0) / (1 - p.rf0));
  const reembEntre = (de: string | null, ate: string) => e.reembolsos.filter((r) => (!de || r.dia > de) && r.dia <= ate).reduce((s, r) => s + toMxn(r.liquido, r.dia), 0);
  const entre = (de: Date | null, ate: Date) => {
    const ant = antecip.filter((a) => (!de || a.data > de) && a.data <= ate);
    return { A: ant.reduce((s, a) => s + a.bruto, 0), taxaA: ant.reduce((s, a) => s + a.taxa, 0), sq: saques.filter((x) => (!de || x.data > de) && x.data <= ate).reduce((s, x) => s + x.mxn, 0) };
  };
  const cadeia = conferidos.slice(-2); // só as duas últimas: é o que as vendas carregadas do banco cobrem (margem de prazo + 3 dias)
  let fila: P[] = []; let ajuste: { modeladoMxn: number; conferidoMxn: number } | null = null; let anterior: RegistroCaixa | null = null;
  let intervalo: Caixa["zenith"]["liberacaoObservada"] = null; let dispCalcIntervalo = 0;
  for (const c of cadeia) {
    const Dc = diaBrt(c.data); const aLib = c.aLiberar ?? Math.max(0, (c.valor2 ?? 0) - (c.reserva ?? 0));
    if (!anterior) {
      const cand = itens.filter((i) => i.tipo === "net" && i.dia <= Dc).map((i) => ({ i, disp: i.valor * (1 - rf(i.rel, c.data, true)) })).filter((x) => x.disp > 1e-9)
        .sort((x, y) => (x.i.dia < y.i.dia ? -1 : x.i.dia > y.i.dia ? 1 : x.i.rel < y.i.rel ? -1 : 1));
      let falta = aLib; fila = [];
      for (const x of cand) { if (falta <= 1e-9) break; const v = Math.min(x.disp, falta); fila.push({ ...x.i, valor: v, rf0: rf(x.i.rel, c.data, true) }); falta -= v; }
      ajuste = { modeladoMxn: soma(cand.map((x) => ({ valor: x.disp }))), conferidoMxn: aLib };
      if (falta > 1e-6) fila.push({ dia: Dc, rel: c.aLiberarAte ?? somarDias(Dc, prazos.repasse.outros), valor: falta, tipo: "net", rf0: 0 });
    } else {
      const Dp = diaBrt(anterior.data);
      const todos: P[] = [...fila, ...itens.filter((i) => i.tipo === "net" && i.dia > Dp && i.dia <= Dc).map((i) => ({ ...i, rf0: 0 }))];
      const lib = todos.reduce((s, p) => s + liberadoDe(p, c.data, true), 0);
      let resto = todos.map((p) => ({ ...p, valor: p.valor - liberadoDe(p, c.data, true), rf0: rf(p.rel, c.data, true) })).filter((p) => p.valor > 1e-9);
      const T = soma(resto); ajuste = { modeladoMxn: T, conferidoMxn: aLib };
      resto = T > 0 ? resto.map((p) => ({ ...p, valor: p.valor * aLib / T })) : aLib > 0 ? [{ dia: Dc, rel: c.aLiberarAte ?? somarDias(Dc, prazos.repasse.outros), valor: aLib, tipo: "net" as const, rf0: 0 }] : [];
      fila = resto;
      const { A, taxaA, sq } = entre(anterior.data, c.data); const reemb = reembEntre(Dp, Dc);
      const observado = c.valor - anterior.valor - (A - taxaA) + sq + reemb;
      const dias = (c.data.getTime() - anterior.data.getTime()) / DIA;
      dispCalcIntervalo = anterior.valor + lib + (A - taxaA) - sq - reemb;
      intervalo = { de: anterior.data.toISOString(), ate: c.data.toISOString(), dias, observadoMxn: observado, calculadoMxn: lib, porDiaMxn: dias > 0 ? observado / dias : 0, taxa: lib > 0 ? observado / lib : null, antecipacoes: A > 0 };
    }
    anterior = c;
  }
  /** Estado do saldo da Zenith agora, ancorado no último conferido (ou desde o marco zero, sem âncora). */
  const estado = (ate: Date, ateDia: string) => {
    const base = ultimo; const Dd = base ? diaBrt(base.data) : null;
    const pecas: P[] = base && Dd
      ? [...fila, ...((base.reserva ?? 0) > 0 ? [{ dia: Dd, rel: base.reservaAte ?? somarDias(Dd, prazos.reserva.outros), valor: base.reserva ?? 0, tipo: "reserva" as const, rf0: 0 }] : []),
         ...itens.filter((i) => i.dia > Dd).map((i) => ({ ...i, rf0: 0 }))]
      : itens.map((i) => ({ ...i, rf0: 0 }));
    const fr = !!base; // sem conferência o modelo segue por dia inteiro (como antes)
    const liberado = pecas.reduce((s, p) => s + liberadoDe(p, ate, fr), 0);
    const { A, taxaA, sq } = entre(base?.data ?? null, ate); const reemb = reembEntre(Dd, ateDia);
    const resto = pecas.map((p) => ({ ...p, valor: p.valor - liberadoDe(p, ate, fr) })).filter((p) => p.valor > 1e-9);
    const T = soma(resto); const fator = T > 0 ? Math.max(0, T - A) / T : 0;
    const futuroEsc = resto.map((p) => ({ ...p, valor: p.valor * fator }));
    return { disponivel: (base?.valor ?? 0) + liberado + (A - taxaA) - sq - reemb, retido: soma(futuroEsc), liberadoHoje: soma(pecas.filter((i) => i.rel === ateDia)), fator, futuroEsc, sq, A, taxaA, liberado };
  };
  const agoraE = estado(e.agora, hoje);
  const diferencas: Caixa["zenith"]["diferencas"] = [];
  if (ultimo && intervalo) diferencas.push({ tipo: "disponivel", data: diaBrt(ultimo.data), calculadoBrl: dispCalcIntervalo * tx, conferidoBrl: ultimo.valor * tx });
  const fora = e.registros.filter((r) => r.tipo === "saldo_fora").sort((a, b) => a.data.getTime() - b.data.getTime()).at(-1) ?? null;
  // saldo corrente: o que foi gasto desde a data do saldo informado sai; o R$ recebido dos saques depois dele entra (o PIX vai para a conta e o cartão)
  const g = { retiradas: 0, ...(e.gastos ?? { ads: 0, fixos: 0, recargas: 0 }) };
  const recebidoSaques = fora ? e.registros.filter((r) => r.tipo === "saque_zenith" && r.data > fora.data).reduce((s, r) => s + (r.moeda === "BRL" ? r.valor : (r.valor2 ?? 0)), 0) : 0;
  const base = fora ? fora.valor + (fora.valor2 ?? 0) : 0;
  const gastoTotal = g.ads + g.fixos + g.recargas + g.retiradas;
  const saldoFora = base - gastoTotal + recebidoSaques;
  const limite = e.limiteCartao ?? 300;
  const foraTotal = fora ? saldoFora : 0;
  const amanha = somarDias(hoje, 1), ate7 = somarDias(hoje, 7);
  // Previsão de entrada no disponível (pedido 12, ajuste): o "a liberar" da Zenith é reabastecido todo dia pelas vendas novas, então a fila
  // conferida sozinha se esgota. Com duas conferências vale o ritmo OBSERVADO por dia (amanhã = 1 dia, 2 a 7 dias = 6 dias); sem elas, o que
  // as vendas aprovadas 30 dias antes (D+prazo) liberam em cada dia pela regra.
  const ritmoMxn = intervalo && intervalo.porDiaMxn > 0 ? intervalo.porDiaMxn : null;
  const pelaRegra = (de: string, ate: string) => soma(itens.filter((i) => i.rel > de && i.rel <= ate)) * agoraE.fator; // antecipação encolhe a agenda na mesma proporção
  const amanhaMxn = ritmoMxn ?? pelaRegra(hoje, amanha), prox7Mxn = ritmoMxn != null ? ritmoMxn * 6 : pelaRegra(amanha, ate7);
  const dispBrl = agoraE.disponivel * tx, retBrl = agoraE.retido * tx;
  return {
    calculadoEm: e.agora.toISOString(), hoje, taxaMxn: e.taxaMxn,
    zenith: {
      disponivel: dispBrl, retido: retBrl, disponivelMxn: agoraE.disponivel, retidoMxn: agoraE.retido,
      liberacoes: { hoje: agoraE.liberadoHoje * tx, amanha: amanhaMxn * tx, prox7: prox7Mxn * tx }, ritmo: { mxnPorDia: ritmoMxn, fonte: ritmoMxn != null ? "observado" : "vendas_d30" },
      base: ultimo ? { data: ultimo.data.toISOString(), disponivelMxn: ultimo.valor, processandoMxn: ultimo.valor2 ?? 0, aLiberarMxn: ultimo.aLiberar ?? null, aLiberarAte: ultimo.aLiberarAte ?? null, reservaMxn: ultimo.reserva ?? null, reservaAte: ultimo.reservaAte ?? null } : null,
      saquesDepois: agoraE.sq * tx, antecipacoesDepois: { bruto: agoraE.A * tx, taxa: agoraE.taxaA * tx }, semConferencia: !ultimo,
      ajusteALiberar: ajuste, diferencas, liberacaoObservada: intervalo ? { ...intervalo, observadoBrl: intervalo.observadoMxn * tx, calculadoBrl: intervalo.calculadoMxn * tx, porDiaBrl: intervalo.porDiaMxn * tx } : null,
    },
    fora: fora ? { data: fora.data.toISOString(), conta: fora.valor, cartao: fora.valor2 ?? 0, base, gastoAds: g.ads, custosFixos: g.fixos, recargasIa: g.recargas, retiradasSocios: g.retiradas, recebidoSaques, gastoTotal, saldo: saldoFora, limite, nivel: saldoFora < 0 ? "negativo" : saldoFora < limite ? "baixo" : "ok" } : null,
    livre: dispBrl + foraTotal, preso: retBrl, total: dispBrl + retBrl + foraTotal, prazos,
  };
}

export const CLASSE_SQL = `case when lower(coalesce(payload->>'metodo_pagamento', payload->>'metodo', payload->'data'->>'paymentMethod', payload->'data'->>'method', '')) like '%oxxo%' then 'oxxo'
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
    select to_char(aprovada_em at time zone ${TZ}, 'YYYY-MM-DD') as dia, coalesce(classe_pagto, 'outros') as metodo, -- coluna calculada (0012): não lê o payload de cada venda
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
  // Reserva presa em duas partes (pedido 16): antiga (vendas até 30/11: 10%, D+180) e nova (desde 01/12: 5%, D+30). Só a PROPORÇÃO importa:
  // o total vem da conferência da Zenith; o modelo (soma da reserva das vendas ainda dentro do prazo) só reparte.
  const CORTE = fromZonedTime("2026-12-01T00:00:00", TZ).toISOString(); const hojeD = diaBrt(agora);
  const [rp] = await executar((d) => d.execute(sql`
    select coalesce(sum(reserva_brl) filter (where aprovada_em < ${CORTE}::timestamptz and reserva_liberada_em is null), 0)::float as antiga,
           coalesce(sum(reserva_brl) filter (where aprovada_em >= ${CORTE}::timestamptz and reserva_liberada_em is null and (aprovada_em at time zone ${TZ})::date + ${numeroVigente(params, "zenith_reserva_dias", agora, 30)}::int > ${hojeD}::date), 0)::float as nova,
           (min(aprovada_em) filter (where aprovada_em < ${CORTE}::timestamptz and aprovada_em >= ${fromZonedTime(`${MARCO_DIA}T00:00:00`, TZ).toISOString()}::timestamptz))::date as primeira,
           (max(aprovada_em) filter (where aprovada_em < ${CORTE}::timestamptz))::date as ultima
    from vendas where fonte = 'zenith' and status = 'aprovada' and aprovada_em is not null`), 8000, "caixa: partes da reserva") as unknown as { antiga: number; nova: number; primeira: string | Date | null; ultima: string | Date | null }[];
  const diaStr = (v: string | Date | null) => (v ? (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10) : null);
  const caixa = calcularCaixa({
    reservaDiasEm: (dia, metodo) => prazosDe(params, new Date(`${dia}T15:00:00Z`)).reserva[metodo],
    gastos, limiteCartao: numeroVigente(params, "alerta_saldo_cartao_brl", agora, 300),
    linhas: aprovadas.map((a) => ({ dia: a.dia, metodo: a.metodo, reservaLib: a.rl, liquido: a.liquido, reserva: a.reserva })), reembolsos: reemb, registros: regs, prazos, agora, taxaMxn,
    taxaMxnEm: (d) => cambio("MXNBRL", d),
  });
  const total = caixa.zenith.base?.reservaMxn ?? null;
  if (total && rp && rp.antiga + rp.nova > 0) {
    const fa = rp.antiga / (rp.antiga + rp.nova);
    const diasAntigo = numeroVigente(params, "zenith_reserva_dias", fromZonedTime("2026-11-15T12:00:00", TZ), 180);
    const p1 = diaStr(rp.primeira), u1 = diaStr(rp.ultima);
    caixa.zenith.reservaPartes = {
      antiga: { mxn: total * fa, de: p1 ? somarDias(p1, diasAntigo) : "", ate: caixa.zenith.base?.reservaAte ?? (u1 ? somarDias(u1, diasAntigo) : "") },
      nova: { mxn: total * (1 - fa), dias: numeroVigente(params, "zenith_reserva_dias", agora, 30) },
    };
  }
  return caixa;
}

/**
 * Gasto desde `desde` (data e hora do último saldo informado fora da Zenith), em R$, tudo o que sai do cartão/conta:
 *  - anúncios COM imposto: Meta ÷ (1 − imposto_meta_pct) e TikTok (imposto_tiktok_pct), da coleta de 10 min; a hora que contém `desde` entra proporcional;
 *  - custos fixos cobrados depois (no dia da cobrança; dólar pelo câmbio do dia × (1 + IOF));
 *  - recargas de IA registradas depois (OpenAI em US$; kie.ai em créditos × kie_usd_por_credito), em R$ pelo câmbio do dia × (1 + IOF).
 */
export async function gastosDesde(desde: Date, agora: Date, params: Parametro[], cambio: CambioFn, custosFixos: CustoFixoCalc[]): Promise<{ ads: number; fixos: number; recargas: number; retiradas: number }> {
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
  const iof = (dia: Date) => adicionalCartaoPct(params, cambio, dia);
  const fixos = cobrancasEmBrl(custosFixos, apos, ate, cambio, iof).reduce((s, c) => s + c.brl, 0);
  const rec = await executar((d) => d.execute(sql`select fonte, instante, valor_original::float as valor from lancamentos where tipo = 'recarga_ia' and instante > ${d0}::timestamptz and instante <= ${agora.toISOString()}::timestamptz`), 8000, "recargas de IA desde o saldo") as unknown as { fonte: string; instante: string | Date; valor: number }[];
  let recargas = 0;
  for (const r of rec) {
    const quando = new Date(r.instante);
    const usd = r.fonte === "kie" ? r.valor * numeroVigente(params, "kie_usd_por_credito", quando, 0.005) : r.valor;
    const taxa = cambio("USDBRL", quando); if (taxa == null) continue;
    recargas += usd * taxa * (1 + iof(quando) / 100);
  }
  // retiradas de sócio (pedido 16): saem do caixa, nunca do lucro
  const ret = await executar((d) => d.execute(sql`select moeda, comeca_em as quando, valor::float as valor from lancamentos_manuais where tipo = 'retirada' and ativo and frequencia = 'unica' and comeca_em > ${d0}::timestamptz and comeca_em <= ${agora.toISOString()}::timestamptz`), 8000, "retiradas de sócio").catch(() => []) as unknown as { moeda: string; quando: Date; valor: number }[];
  let retiradas = 0;
  for (const r of ret) {
    const quando = new Date(r.quando);
    const t = r.moeda === "BRL" ? 1 : cambio(r.moeda === "USD" ? "USDBRL" : "MXNBRL", quando);
    if (t != null) retiradas += r.valor * t;
  }
  return { ads: gastoAds, fixos, recargas, retiradas };
}
