/**
 * Caixa automático pelo webhook (pedido 13/14, 21/12). Eventos reais (aba Exemplos): payout.requested|processing|paid|rejected|canceled e merchant.financial_adjustment. A API pública da Zenith não tem endpoint de saldo, de saques nem de antecipações
 * (só consultas por id de checkout), então o único caminho automático é o webhook: se a Zenith enviar eventos de saque/antecipação
 * (ex.: withdrawal.completed, advance.completed — marcar em Integrações → Webhooks), este módulo os registra em `caixa_registros`.
 * Os nomes e campos exatos desses eventos ainda não foram confirmados: o parser é tolerante e todo evento fica guardado em zenith_eventos.
 * Sem duplicar o que foi lançado à mão: chave "auto:<id>" na observação, ou mesmo tipo + valor + data (±10 min).
 */
import { sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { normalizarMoeda } from "@/lib/moedas";
import { taxaMxnAte } from "./zenith";
import { abrirAviso } from "./base";

export const RE_SAQUE = /withdraw|payout|cashout|cash_out|saque|retiro/i;
export const RE_AJUSTE = /financial_adjustment|adjustment/i;
const RE_DESFAZ = /(rejected|canceled|cancelled|failed)$/i;
export const RE_ANTECIPACAO = /advance|anticip|antecip|early/i; // no tipo do evento ou, em merchant.financial_adjustment, no texto do payload
const CONCLUIDO = /(completed|complete|paid|sent|succeeded|success|processed|settled|credited|approved)$/i;
/** payout.approved é só aprovação do saque (o dinheiro sai em payout.paid): não registra; vale para os demais tipos que terminam em approved. */
const concluido = (s: string) => CONCLUIDO.test(s) && !/payout\.approved$/i.test(s);

const g = (d: Record<string, unknown>, ...ks: string[]) => { for (const k of ks) { const v = d[k]; if (v !== undefined && v !== null && v !== "") return v; } return undefined; };
const num = (v: unknown) => { const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN; return Number.isFinite(n) ? n : null; };
const quando = (x: unknown): Date | null => {
  if (x == null || x === "") return null;
  if (typeof x === "number" || /^\d+$/.test(String(x))) { const n = Number(x); return new Date(n > 1e12 ? n : n * 1000); }
  const d = new Date(String(x)); return Number.isNaN(d.getTime()) ? null : d;
};

export type CaixaEvento = { tipo: "saque_zenith" | "antecipacao"; id: string; data: Date; mxn: number; taxaMxn: number; brl: number | null; moeda: string };

/** null = não é evento de caixa; { ignorar } = é, mas ainda não concluído ou sem valor. */
/** Campos que dizem do que se trata um ajuste financeiro (tipo, motivo, categoria, descrição). */
export const textoDeTipo = (d: Record<string, unknown>) => ["type", "kind", "reason", "category", "description", "name", "subtype"].map((k) => (typeof d[k] === "string" ? d[k] : "")).join(" ");

export function interpretarCaixa(tipoEvento: string, d: Record<string, unknown>, tsHeader: string | null): CaixaEvento | { ignorar: string; conferir?: boolean } | null {
  const ehAjuste = RE_AJUSTE.test(tipoEvento);
  const ehSaque = RE_SAQUE.test(tipoEvento), ehAntec = RE_ANTECIPACAO.test(tipoEvento) || (ehAjuste && RE_ANTECIPACAO.test(textoDeTipo(d)));
  if (ehAjuste && !ehAntec) return { ignorar: "ajuste financeiro que não parece antecipação (conferir o payload)", conferir: true };
  if (!ehSaque && !ehAntec) return null;
  const status = String(g(d, "status", "state") ?? "");
  if (!ehAjuste && !concluido(tipoEvento) && !(CONCLUIDO.test(status) && !/payout\.approved$/i.test(tipoEvento))) return { ignorar: `aguardando conclusão (${tipoEvento}${status ? `, ${status}` : ""})` };
  const moeda = normalizarMoeda(g(d, "currency", "currencyCode", "moeda")) ?? "MXN";
  if (moeda !== "MXN") return { ignorar: `moeda ${moeda}: só MXN vira registro de caixa` };
  const cent = Math.abs(num(g(d, ...(ehAjuste ? ["grossAmount", "gross_amount", "originalAmount", "amount"] : ["amount", "grossAmount", "gross_amount", "amountCents", "value"]))) ?? NaN);
  if (!Number.isFinite(cent) || cent <= 0) return { ignorar: "sem valor (amount)" };
  const id = String(g(d, "id", "withdrawalId", "advanceId", "anticipationId", "payoutId", "referenceId", "reference") ?? "");
  if (!id) return { ignorar: "sem id" };
  const taxa = Math.abs(num(g(d, "fee", "feeAmount", "fees", "feesTotal", "totalFees", "discount", "discountAmount", "taxa")) ?? 0) / 100;
  const brlCent = num(g(d, "netAmountBrl", "amountBrl", "receivedBrl", "brlAmount", "destinationAmount", "payoutAmount"));
  const data = quando(g(d, "completedAt", "paidAt", "processedAt", "settledAt", "createdAt", "created_at", "occurredAt")) ?? quando(tsHeader ?? undefined) ?? new Date();
  return { tipo: ehAntec && !ehSaque ? "antecipacao" : "saque_zenith", id, data, mxn: cent / 100, taxaMxn: taxa, brl: brlCent != null ? brlCent / 100 : null, moeda };
}

export async function aplicarCaixa(tipoEvento: string, d: Record<string, unknown>, tsHeader: string | null): Promise<string | null> {
  // saque rejeitado/cancelado: desfaz o registro automático que existir (nunca mexe em lançamento manual)
  if (RE_SAQUE.test(tipoEvento) && RE_DESFAZ.test(tipoEvento)) {
    const id = String(g(d, "id", "payoutId", "withdrawalId", "referenceId", "reference") ?? "");
    if (!id) return "caixa ignorado: saque cancelado sem id";
    const apagados = await db.execute(sql`delete from caixa_registros where tipo = 'saque_zenith' and observacao like ${`auto:${id}%`} returning id`) as unknown as { id: number }[];
    return apagados.length ? `caixa: saque ${id} ${tipoEvento.split(".").pop()}: registro automático desfeito` : `caixa: saque ${id} ${tipoEvento.split(".").pop()}; nada registrado para desfazer`;
  }
  const ev = interpretarCaixa(tipoEvento, d, tsHeader);
  if (!ev) return null;
  if ("ignorar" in ev) {
    if (ev.conferir || /sem valor|sem id/.test(ev.ignorar)) await abrirAviso("caixa_evento_a_conferir", "zenith", `Evento de caixa da Zenith (${tipoEvento}) que o painel não conseguiu registrar: ${ev.ignorar}. Payload: ${JSON.stringify(d).slice(0, 500)}. Confira e lance à mão em /parametros se for saque ou antecipação.`).catch(() => {});
    return `caixa ignorado: ${ev.ignorar}`;
  }
  const chave = `auto:${ev.id}`;
  // saque: o lançamento à mão costuma ser feito na solicitação e o payout.paid chega horas depois — mesmo valor (±1 centavo) em até 3 dias é o mesmo saque.
  // Antecipação mantém a janela curta de 10 min.
  const janelaS = ev.tipo === "saque_zenith" ? 3 * 86400 : 600;
  const rows = await db.execute(sql`select id, observacao from caixa_registros where tipo = ${ev.tipo}
    and (observacao like ${chave + "%"} or (abs(extract(epoch from data - ${ev.data.toISOString()}::timestamptz)) < ${janelaS} and abs(valor - ${ev.mxn}) < 0.011)) limit 1`) as unknown as { id: number; observacao: string | null }[];
  if (rows.length) {
    // amarra o lançamento manual ao id da Zenith: o próximo evento do mesmo saque (ou um reenvio) cai na chave e nunca duplica
    if (!(rows[0].observacao ?? "").includes(chave)) await db.execute(sql`update caixa_registros set observacao = ${`${(rows[0].observacao ?? "").trim()} ${chave} (confirmado pelo webhook ${tipoEvento})`.trim()} where id = ${rows[0].id}`);
    return `caixa: ${ev.tipo} ${ev.id} já registrado (id ${rows[0].id}); nada duplicado`;
  }
  if (ev.tipo === "antecipacao") {
    await db.insert(schema.caixaRegistros).values({ tipo: "antecipacao", data: ev.data, valor: String(ev.mxn), valor2: String(ev.taxaMxn), moeda: "MXN", observacao: `${chave} (webhook ${tipoEvento})` });
  } else {
    // R$ recebido: o evento só o traz às vezes; sem ele, estima pelo câmbio do dia (sem custo de câmbio) e marca na observação
    const brl = ev.brl ?? ev.mxn * ((await taxaMxnAte(ev.data)) ?? 0);
    await db.insert(schema.caixaRegistros).values({ tipo: "saque_zenith", data: ev.data, valor: String(ev.mxn), valor2: String(Math.round(brl * 100) / 100), moeda: "MXN", observacao: `${chave} (webhook ${tipoEvento})${ev.brl == null ? " R$ estimado pelo câmbio do dia — conferir o PIX recebido" : ""}` });
  }
  return `caixa: ${ev.tipo} ${ev.id} registrado (MX$ ${ev.mxn.toFixed(2)})`;
}

/**
 * merchant.retention.released (pedido 20): a Zenith liberou a reserva de uma venda. Procura a venda por qualquer id do payload e marca
 * `reserva_liberada_em` (o caixa e o "preso na reserva" já leem esse campo). Sem venda achada, não inventa: abre um aviso com o payload.
 */
export const RE_RETENCAO = /retention\.released/i;
export async function aplicarRetencao(tipoEvento: string, d: Record<string, unknown>, tsHeader: string | null): Promise<string> {
  const { acharVendaZenith } = await import("./zenith");
  const aninhado = (k: string) => { const o = d[k]; return o && typeof o === "object" ? (o as Record<string, unknown>) : {}; };
  const cands = [...new Set(["orderId", "saleId", "sale_id", "transactionId", "paymentId", "checkoutId", "referenceId", "reference", "id"].flatMap((k) => [d[k], aninhado("sale")[k], aninhado("order")[k], aninhado("payment")[k]]).filter((v) => typeof v === "string" || typeof v === "number").map(String).filter(Boolean))];
  const quandoLiberou = quando(g(d, "releasedAt", "released_at", "createdAt", "occurredAt")) ?? quando(tsHeader ?? undefined) ?? new Date();
  const venda = cands.length ? await acharVendaZenith(cands) : null;
  if (!venda) {
    await abrirAviso("caixa_evento_a_conferir", "zenith", `Reserva liberada pela Zenith (${tipoEvento}), mas o painel não achou a venda por nenhum id do payload. Payload: ${JSON.stringify(d).slice(0, 500)}`);
    return "retenção liberada: venda não encontrada (aviso aberto para conferir o payload)";
  }
  await db.execute(sql`update vendas set reserva_liberada_em = ${quandoLiberou.toISOString()}::timestamptz where id = ${venda.id} and reserva_liberada_em is null`);
  return `retenção liberada: venda ${venda.id} com reserva marcada como liberada em ${quandoLiberou.toISOString().slice(0, 10)}`;
}
