/**
 * Caixa (pedido 9, 10/12): "livre agora" × "preso".
 *  Zenith: cada venda aprovada gera dois valores: o LÍQUIDO sem a reserva (liquido_brl − reserva_brl), disponível para saque
 *  `repasse` dias depois da aprovação (SPEI/OXXO/outros: parâmetros), e a RESERVA (reserva_brl), liberada em reserva_liberada_em
 *  ou `zenith_reserva_dias` depois da aprovação. Reembolso/chargeback tira o líquido na data do reembolso. Tudo em BRL (vendas em
 *  ARS e COP já vêm convertidas); o MX$ é o BRL ÷ MXNBRL atual.
 *  Conferência: o último "saldo conferido" (disponível e em processamento, em MXN, com data) vira o ponto de partida:
 *  disponível agora = conferido + o que foi liberado depois da data − saques registrados depois − reembolsos depois.
 *  A diferença entre o calculado e o conferido aparece em MX$ (retido na data do conferido; disponível entre dois conferidos).
 *  Fora da Zenith: o último saldo informado à mão (conta da empresa + crédito no cartão), com a data.
 * Os números prontos entram na linha de `resumos`; a inicial não consulta nada.
 */
import { sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { executar } from "@/db";
import { numeroVigente, type Parametro, type CambioFn } from "@/lib/calculo";

const TZ = process.env.APP_TZ ?? "America/Sao_Paulo";
const MARCO_DIA = "2026-10-03";
export type RegistroCaixa = { id: number; tipo: "saque_zenith" | "saldo_zenith" | "saldo_fora" | string; data: Date; valor: number; valor2: number | null; moeda: string; observacao: string | null };
export type LinhaVendaCaixa = { dia: string; metodo: "spei" | "oxxo" | "outros"; reservaLib: string | null; liquido: number; reserva: number };
export type ReembolsoCaixa = { dia: string; liquido: number };
export type PrazosCaixa = { spei: number; oxxo: number; outros: number; reservaDias: number };

export type Caixa = {
  calculadoEm: string; hoje: string; taxaMxn: number | null;
  zenith: {
    disponivel: number; retido: number; // BRL
    liberacoes: { hoje: number; amanha: number; prox7: number }; // BRL que entra no disponível hoje / amanhã / em 2 a 7 dias
    base: { data: string; disponivelMxn: number; processandoMxn: number } | null; // último saldo conferido
    saquesDepois: number; // BRL sacado (registrado) depois da base
    semConferencia: boolean;
    diferencas: { tipo: "retido" | "disponivel"; data: string; calculadoBrl: number; conferidoBrl: number }[];
  };
  fora: { data: string; conta: number; cartao: number } | null; // BRL, informado à mão
  livre: number; preso: number; total: number; // BRL: livre = disponível Zenith + fora; preso = retido Zenith
  prazos: PrazosCaixa;
};

const DIA = 86_400_000;
export const somarDias = (dia: string, n: number) => new Date(new Date(`${dia}T12:00:00Z`).getTime() + n * DIA).toISOString().slice(0, 10);
export const diaBrt = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

export function prazosDe(params: Parametro[], quando: Date): PrazosCaixa {
  return {
    spei: numeroVigente(params, "zenith_repasse_dias_spei", quando, 1), oxxo: numeroVigente(params, "zenith_repasse_dias_oxxo", quando, 2),
    outros: numeroVigente(params, "zenith_repasse_dias_outros", quando, 2), reservaDias: numeroVigente(params, "zenith_reserva_dias", quando, 30),
  };
}

/** Cálculo puro (testável): linhas agregadas por dia/método → caixa. */
export function calcularCaixa(e: { linhas: LinhaVendaCaixa[]; reembolsos: ReembolsoCaixa[]; registros: RegistroCaixa[]; prazos: PrazosCaixa; agora: Date; taxaMxn: number | null; taxaMxnEm: (d: Date) => number | null }): Caixa {
  const hoje = diaBrt(e.agora); const { prazos } = e;
  // cada venda vira duas entradas: líquido sem reserva (repasse) e reserva
  const itens: { dia: string; rel: string; valor: number }[] = [];
  for (const l of e.linhas) {
    const liquidoLivre = l.liquido - l.reserva;
    if (liquidoLivre) itens.push({ dia: l.dia, rel: somarDias(l.dia, prazos[l.metodo]), valor: liquidoLivre });
    if (l.reserva) itens.push({ dia: l.dia, rel: l.reservaLib ?? somarDias(l.dia, prazos.reservaDias), valor: l.reserva });
  }
  const conferidos = e.registros.filter((r) => r.tipo === "saldo_zenith").sort((a, b) => a.data.getTime() - b.data.getTime());
  const saques = e.registros.filter((r) => r.tipo === "saque_zenith").map((r) => ({ data: r.data, dia: diaBrt(r.data), brl: r.moeda === "MXN" ? r.valor * (e.taxaMxnEm(r.data) ?? e.taxaMxn ?? 0) : r.valor }));
  const ultimo = conferidos.at(-1) ?? null, penultimo = conferidos.length > 1 ? conferidos.at(-2)! : null;
  const mxnBrl = (v: number, d: Date) => v * (e.taxaMxnEm(d) ?? e.taxaMxn ?? 0);
  const soma = (xs: { valor: number }[]) => xs.reduce((s, x) => s + x.valor, 0);

  let disponivel: number; let saquesDepois = 0;
  const retido = soma(itens.filter((i) => i.rel > hoje));
  if (ultimo) {
    const dU = diaBrt(ultimo.data);
    const liberadoDepois = soma(itens.filter((i) => i.rel > dU && i.rel <= hoje));
    saquesDepois = saques.filter((s) => s.data > ultimo.data).reduce((t, s) => t + s.brl, 0);
    const reembDepois = e.reembolsos.filter((r) => r.dia > dU).reduce((t, r) => t + r.liquido, 0);
    disponivel = mxnBrl(ultimo.valor, ultimo.data) + liberadoDepois - saquesDepois - reembDepois;
  } else {
    saquesDepois = saques.reduce((t, s) => t + s.brl, 0);
    disponivel = soma(itens.filter((i) => i.rel <= hoje)) - saquesDepois - e.reembolsos.reduce((t, r) => t + r.liquido, 0);
  }
  const diferencas: Caixa["zenith"]["diferencas"] = [];
  if (ultimo) {
    const dU = diaBrt(ultimo.data);
    // retido na data do conferido: vendas aprovadas até lá cujo valor ainda não tinha sido liberado
    const retidoEmU = soma(itens.filter((i) => i.dia <= dU && i.rel > dU));
    diferencas.push({ tipo: "retido", data: dU, calculadoBrl: retidoEmU, conferidoBrl: mxnBrl(ultimo.valor2 ?? 0, ultimo.data) });
    if (penultimo) {
      const dP = diaBrt(penultimo.data);
      const lib = soma(itens.filter((i) => i.rel > dP && i.rel <= dU));
      const sq = saques.filter((s) => s.data > penultimo.data && s.data <= ultimo.data).reduce((t, s) => t + s.brl, 0);
      const rb = e.reembolsos.filter((r) => r.dia > dP && r.dia <= dU).reduce((t, r) => t + r.liquido, 0);
      diferencas.push({ tipo: "disponivel", data: dU, calculadoBrl: mxnBrl(penultimo.valor, penultimo.data) + lib - sq - rb, conferidoBrl: mxnBrl(ultimo.valor, ultimo.data) });
    }
  }
  const fora = e.registros.filter((r) => r.tipo === "saldo_fora").sort((a, b) => a.data.getTime() - b.data.getTime()).at(-1) ?? null;
  const foraTotal = fora ? fora.valor + (fora.valor2 ?? 0) : 0;
  const amanha = somarDias(hoje, 1), ate7 = somarDias(hoje, 7);
  return {
    calculadoEm: e.agora.toISOString(), hoje, taxaMxn: e.taxaMxn,
    zenith: {
      disponivel, retido,
      liberacoes: { hoje: soma(itens.filter((i) => i.rel === hoje)), amanha: soma(itens.filter((i) => i.rel === amanha)), prox7: soma(itens.filter((i) => i.rel > amanha && i.rel <= ate7)) },
      base: ultimo ? { data: ultimo.data.toISOString(), disponivelMxn: ultimo.valor, processandoMxn: ultimo.valor2 ?? 0 } : null,
      saquesDepois, semConferencia: !ultimo, diferencas,
    },
    fora: fora ? { data: fora.data.toISOString(), conta: fora.valor, cartao: fora.valor2 ?? 0 } : null,
    livre: disponivel + foraTotal, preso: retido, total: disponivel + retido + foraTotal, prazos,
  };
}

/** Leitura agregada no banco: vendas aprovadas da janela por dia/método/data de liberação + reembolsos + registros. ~100 linhas pequenas. */
export async function carregarCaixa(agora: Date, params: Parametro[], cambio: CambioFn, taxaMxn: number | null): Promise<Caixa | null> {
  const prazos = prazosDe(params, agora);
  const registros = await executar((d) => d.execute(sql`select id, tipo, data, valor::float as valor, valor2::float as valor2, moeda, observacao from caixa_registros order by data`), 8000, "registros de caixa") as unknown as (Omit<RegistroCaixa, "data"> & { data: string | Date })[];
  const regs: RegistroCaixa[] = registros.map((r) => ({ ...r, data: new Date(r.data) }));
  const conf = regs.filter((r) => r.tipo === "saldo_zenith").sort((a, b) => a.data.getTime() - b.data.getTime());
  const base = conf.length > 1 ? conf.at(-2)! : conf.at(-1) ?? null; // com 2+ conferidos a janela parte do penúltimo (para a diferença do disponível)
  const margem = Math.max(prazos.reservaDias, prazos.spei, prazos.oxxo, prazos.outros) + 3;
  const inicioDia = base ? somarDias(diaBrt(base.data), -margem) : MARCO_DIA;
  const ini = fromZonedTime(`${inicioDia}T00:00:00`, TZ).toISOString();
  const aprovadas = await executar((d) => d.execute(sql`
    select to_char(aprovada_em at time zone ${TZ}, 'YYYY-MM-DD') as dia,
           case when lower(coalesce(payload->>'metodo_pagamento', payload->>'metodo', payload->'data'->>'paymentMethod', payload->'data'->>'method', '')) like '%oxxo%' then 'oxxo'
                when lower(coalesce(payload->>'metodo_pagamento', payload->>'metodo', payload->'data'->>'paymentMethod', payload->'data'->>'method', '')) ~ 'spei|clabe' then 'spei' else 'outros' end as metodo,
           to_char(reserva_liberada_em at time zone ${TZ}, 'YYYY-MM-DD') as rl,
           sum(liquido_brl)::float as liquido, sum(reserva_brl)::float as reserva
    from vendas
    where fonte = 'zenith' and status in ('aprovada', 'reembolsada', 'chargeback') and aprovada_em is not null and aprovada_em >= ${ini}::timestamptz
    group by 1, 2, 3`), 10000, "caixa: vendas aprovadas") as unknown as { dia: string; metodo: LinhaVendaCaixa["metodo"]; rl: string | null; liquido: number; reserva: number }[];
  const reemb = await executar((d) => d.execute(sql`
    select to_char(reembolsada_em at time zone ${TZ}, 'YYYY-MM-DD') as dia, sum(liquido_brl)::float as liquido
    from vendas where fonte = 'zenith' and status in ('reembolsada', 'chargeback') and reembolsada_em is not null and reembolsada_em >= ${fromZonedTime(`${base ? diaBrt(base.data) : MARCO_DIA}T00:00:00`, TZ).toISOString()}::timestamptz
    group by 1`), 8000, "caixa: reembolsos") as unknown as { dia: string; liquido: number }[];
  return calcularCaixa({
    linhas: aprovadas.map((a) => ({ dia: a.dia, metodo: a.metodo, reservaLib: a.rl, liquido: a.liquido, reserva: a.reserva })), reembolsos: reemb, registros: regs, prazos, agora, taxaMxn,
    taxaMxnEm: (d) => cambio("MXNBRL", d),
  });
}
