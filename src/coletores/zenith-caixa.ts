/**
 * Caixa automático pelo webhook (pedido 13, 21/12). A API pública da Zenith não tem endpoint de saldo, de saques nem de antecipações
 * (só consultas por id de checkout), então o único caminho automático é o webhook: se a Zenith enviar eventos de saque/antecipação
 * (ex.: withdrawal.completed, advance.completed — marcar em Integrações → Webhooks), este módulo os registra em `caixa_registros`.
 * Os nomes e campos exatos desses eventos ainda não foram confirmados: o parser é tolerante e todo evento fica guardado em zenith_eventos.
 * Sem duplicar o que foi lançado à mão: chave "auto:<id>" na observação, ou mesmo tipo + valor + data (±10 min).
 */
import { sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { normalizarMoeda } from "@/lib/moedas";
import { taxaMxnAte } from "./zenith";

export const RE_SAQUE = /withdraw|payout|cashout|cash_out|saque|retiro/i;
export const RE_ANTECIPACAO = /advance|anticip|antecip|early/i;
const CONCLUIDO = /(completed|complete|paid|sent|succeeded|success|processed|settled|credited|approved)$/i;

const g = (d: Record<string, unknown>, ...ks: string[]) => { for (const k of ks) { const v = d[k]; if (v !== undefined && v !== null && v !== "") return v; } return undefined; };
const num = (v: unknown) => { const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN; return Number.isFinite(n) ? n : null; };
const quando = (x: unknown): Date | null => {
  if (x == null || x === "") return null;
  if (typeof x === "number" || /^\d+$/.test(String(x))) { const n = Number(x); return new Date(n > 1e12 ? n : n * 1000); }
  const d = new Date(String(x)); return Number.isNaN(d.getTime()) ? null : d;
};

export type CaixaEvento = { tipo: "saque_zenith" | "antecipacao"; id: string; data: Date; mxn: number; taxaMxn: number; brl: number | null; moeda: string };

/** null = não é evento de caixa; { ignorar } = é, mas ainda não concluído ou sem valor. */
export function interpretarCaixa(tipoEvento: string, d: Record<string, unknown>, tsHeader: string | null): CaixaEvento | { ignorar: string } | null {
  const ehSaque = RE_SAQUE.test(tipoEvento), ehAntec = RE_ANTECIPACAO.test(tipoEvento);
  if (!ehSaque && !ehAntec) return null;
  const status = String(g(d, "status", "state") ?? "");
  if (!CONCLUIDO.test(tipoEvento) && !CONCLUIDO.test(status)) return { ignorar: `aguardando conclusão (${tipoEvento}${status ? `, ${status}` : ""})` };
  const moeda = normalizarMoeda(g(d, "currency", "currencyCode", "moeda")) ?? "MXN";
  if (moeda !== "MXN") return { ignorar: `moeda ${moeda}: só MXN vira registro de caixa` };
  const cent = num(g(d, "amount", "grossAmount", "gross_amount", "amountCents", "value"));
  if (cent == null || cent <= 0) return { ignorar: "sem valor (amount)" };
  const id = String(g(d, "id", "withdrawalId", "advanceId", "anticipationId", "payoutId", "referenceId", "reference") ?? "");
  if (!id) return { ignorar: "sem id" };
  const taxa = (num(g(d, "fee", "feeAmount", "fees", "feesTotal", "totalFees", "taxa")) ?? 0) / 100;
  const brlCent = num(g(d, "netAmountBrl", "amountBrl", "receivedBrl", "brlAmount", "destinationAmount", "payoutAmount"));
  const data = quando(g(d, "completedAt", "paidAt", "processedAt", "settledAt", "createdAt", "created_at", "occurredAt")) ?? quando(tsHeader ?? undefined) ?? new Date();
  return { tipo: ehAntec && !ehSaque ? "antecipacao" : "saque_zenith", id, data, mxn: cent / 100, taxaMxn: taxa, brl: brlCent != null ? brlCent / 100 : null, moeda };
}

export async function aplicarCaixa(tipoEvento: string, d: Record<string, unknown>, tsHeader: string | null): Promise<string | null> {
  const ev = interpretarCaixa(tipoEvento, d, tsHeader);
  if (!ev) return null;
  if ("ignorar" in ev) return `caixa ignorado: ${ev.ignorar}`;
  const chave = `auto:${ev.id}`;
  const rows = await db.execute(sql`select id from caixa_registros where tipo = ${ev.tipo}
    and (observacao like ${chave + "%"} or (abs(extract(epoch from data - ${ev.data.toISOString()}::timestamptz)) < 600 and abs(valor - ${ev.mxn}) < 0.01)) limit 1`) as unknown as { id: number }[];
  if (rows.length) return `caixa: ${ev.tipo} ${ev.id} já registrado (id ${rows[0].id}); nada duplicado`;
  if (ev.tipo === "antecipacao") {
    await db.insert(schema.caixaRegistros).values({ tipo: "antecipacao", data: ev.data, valor: String(ev.mxn), valor2: String(ev.taxaMxn), moeda: "MXN", observacao: `${chave} (webhook ${tipoEvento})` });
  } else {
    // R$ recebido: o evento só o traz às vezes; sem ele, estima pelo câmbio do dia (sem custo de câmbio) e marca na observação
    const brl = ev.brl ?? ev.mxn * ((await taxaMxnAte(ev.data)) ?? 0);
    await db.insert(schema.caixaRegistros).values({ tipo: "saque_zenith", data: ev.data, valor: String(ev.mxn), valor2: String(Math.round(brl * 100) / 100), moeda: "MXN", observacao: `${chave} (webhook ${tipoEvento})${ev.brl == null ? " R$ estimado pelo câmbio do dia — conferir o PIX recebido" : ""}` });
  }
  return `caixa: ${ev.tipo} ${ev.id} registrado (MX$ ${ev.mxn.toFixed(2)})`;
}
