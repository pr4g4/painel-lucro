/**
 * Aplica um evento da Zenith (já autenticado) na tabela `vendas`, e reprocessa eventos que falharam
 * (ex.: "sem câmbio MXN→BRL" antes de a PTAX existir). Usado pelo webhook, pelo coletor de câmbio e por /api/zenith/reprocessar.
 */
import { and, eq, like, sql } from "drizzle-orm";
import { db, schema, executar } from "@/db";
import { interpretarEvento, type EventoZenith } from "./zenith-webhook";
import { normalizarVenda, acharVendaZenith, acharVendaPorHeuristica, mesclarIds } from "./zenith";
import { abrirAviso, resolverAvisos } from "./base";

export async function aplicarEvento(ev: EventoZenith, tipoHeader: string | null, timestampHeader: string | null, eventoId: string): Promise<{ resultado: string; vendaIdOrigem: string | null; ok: boolean }> {
  // saque/antecipação: vão para o caixa (pedido 13), não para as vendas
  const tipoEv = String(ev.type ?? tipoHeader ?? "");
  const { RE_SAQUE, RE_ANTECIPACAO, RE_AJUSTE, RE_RETENCAO, aplicarCaixa, aplicarRetencao } = await import("./zenith-caixa");
  if (RE_RETENCAO.test(tipoEv)) return { resultado: await aplicarRetencao(tipoEv, (ev.data ?? {}) as Record<string, unknown>, timestampHeader), vendaIdOrigem: null, ok: true };
  if (RE_SAQUE.test(tipoEv) || RE_ANTECIPACAO.test(tipoEv) || RE_AJUSTE.test(tipoEv)) {
    const msg = await aplicarCaixa(tipoEv, (ev.data ?? {}) as Record<string, unknown>, timestampHeader);
    if (msg) return { resultado: msg, vendaIdOrigem: null, ok: true };
  }
  const r = interpretarEvento(ev, tipoHeader, timestampHeader, eventoId);
  if (!r.ok) {
    if (r.desconhecido) await abrirAviso("formato_desconhecido", "zenith", `Webhook da Zenith com formato desconhecido (evento ${eventoId}): ${r.motivo}. Payload guardado em zenith_eventos.`);
    return { resultado: `ignorado: ${r.motivo}`, vendaIdOrigem: null, ok: true };
  }
  const nova = await normalizarVenda(r.venda, "zenith");
  let existente = await acharVendaZenith([r.identidade, ...(r.venda.ids ?? [])]);
  let viaHeuristica = false;
  if (!existente && nova.status === "aprovada") {
    const { familia = null, pagador = null } = (r.venda.payload as { familia?: string; pagador?: string | null }) ?? {};
    existente = await acharVendaPorHeuristica({ id: r.identidade, bruto: r.venda.bruto, moeda: r.venda.moeda, aprovadaEm: nova.aprovadaEm, familia, ids: r.venda.ids, pagador, metodo: (r.venda.payload as { metodo?: string })?.metodo ?? null });
    viaHeuristica = !!existente;
  }
  if (existente) await mesclarIds(existente.id, [r.identidade, ...(r.venda.ids ?? [])], (r.venda.payload as { familia?: string; pagador?: string | null }) ?? {});
  let resultado: string;
  if (!existente) {
    if (nova.status === "reembolsada" || nova.status === "chargeback") {
      nova.historico = true;
      await abrirAviso("reembolso_sem_venda", "zenith", `Reembolso/chargeback de venda desconhecida (${r.identidade}); guardado como histórico, fora dos totais.`);
    }
    await executar((d) => d.insert(schema.vendas).values(nova));
    resultado = `venda ${r.identidade} criada: ${nova.status} (${r.descricao})`;
  } else if (nova.status === "aprovada") {
    // pendente, tentativa cancelada ou marcador de checkout que depois foi pago (ex.: falhou e o cliente tentou de novo) viram a venda aprovada
    const reabre = existente.status === "cancelada" && !String(existente.observacao ?? "").startsWith("duplicada");
    if (existente.status === "pendente" || reabre) {
      await executar((d) => d.update(schema.vendas).set({ status: "aprovada", aprovadaEm: nova.aprovadaEm, brutoOriginal: nova.brutoOriginal, taxaCambio: nova.taxaCambio, brutoBrl: nova.brutoBrl, taxaPctBrl: nova.taxaPctBrl, taxaFixaBrl: nova.taxaFixaBrl, cambioPctBrl: nova.cambioPctBrl, liquidoBrl: nova.liquidoBrl, reservaBrl: nova.reservaBrl, historico: nova.historico, payload: nova.payload, coletadoEm: new Date() }).where(eq(schema.vendas.id, existente.id)));
      resultado = `venda ${r.identidade} aprovada (era pendente) via ${r.descricao}`;
    } else resultado = `venda ${r.identidade} já registrada como ${existente.idOrigem} (${existente.status})${viaHeuristica ? " [mesmo valor/moeda em até 10 min, família diferente]" : ""}; ${r.descricao} não somou de novo`;
  } else if (nova.status === "cancelada") {
    if (existente.status === "pendente") {
      await executar((d) => d.update(schema.vendas).set({ status: "cancelada", observacao: `tentativa não paga (${r.descricao}) em ${new Date().toISOString()}`, coletadoEm: new Date() }).where(eq(schema.vendas.id, existente.id)));
      resultado = `venda ${r.identidade} pendente → cancelada (${r.descricao})`;
    } else resultado = `venda ${r.identidade} já ${existente.status}; ${r.descricao} ignorado`;
  } else if (nova.status === "pendente") {
    if (existente.status === "cancelada" && (existente.payload as { soCheckout?: boolean } | null)?.soCheckout) {
      await executar((d) => d.update(schema.vendas).set({ status: "pendente", observacao: null, coletadoEm: new Date() }).where(eq(schema.vendas.id, existente.id)));
      resultado = `checkout ${r.identidade} virou pendente (payment.pending do mesmo checkout; sem contar duas vezes)`;
    } else resultado = `venda ${r.identidade} já ${existente.status}; pending ignorado`;
  } else {
    await executar((d) => d.update(schema.vendas).set({ status: nova.status, reembolsadaEm: nova.reembolsadaEm, coletadoEm: new Date() }).where(eq(schema.vendas.id, existente.id)));
    resultado = `venda ${r.identidade} marcada ${nova.status} em ${nova.reembolsadaEm?.toISOString()}`;
  }
  return { resultado, vendaIdOrigem: r.identidade, ok: true };
}

/** Reprocessa eventos autenticados que terminaram em "erro: …" (ex.: sem câmbio). Idempotente: usa a mesma dedup do webhook. */
export async function reprocessarEventosZenith(limite = 200): Promise<{ tentados: number; ok: number; aindaComErro: number; detalhes: string[] }> {
  const pendentes = await executar((d) => d.select().from(schema.zenithEventos)
    .where(and(eq(schema.zenithEventos.assinaturaOk, true), eq(schema.zenithEventos.processado, false), like(schema.zenithEventos.resultado, "erro:%")))
    .orderBy(schema.zenithEventos.recebidoEm).limit(limite), 20000, "eventos com erro");
  let ok = 0; const detalhes: string[] = [];
  for (const e of pendentes) {
    const ev = e.payload as EventoZenith & { corpoBruto?: string; _assinatura?: string };
    const ts = e.timestampZenith ? String(Math.floor(e.timestampZenith.getTime() / 1000)) : null;
    try {
      const r = await aplicarEvento(ev, e.tipo, ts, e.eventoId);
      await executar((d) => d.update(schema.zenithEventos).set({ processado: true, resultado: `reprocessado: ${r.resultado}`, vendaIdOrigem: r.vendaIdOrigem }).where(eq(schema.zenithEventos.id, e.id)));
      ok++; detalhes.push(`${e.eventoId}: ${r.resultado}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await executar((d) => d.update(schema.zenithEventos).set({ resultado: `erro: ${msg}` }).where(eq(schema.zenithEventos.id, e.id)));
      detalhes.push(`${e.eventoId}: ainda com erro: ${msg}`);
    }
  }
  if (ok > 0) {
    await resolverAvisos("zenith", "coleta_falhou");
    if (ok === pendentes.length || !detalhes.some((x) => /sem câmbio/.test(x))) await resolverAvisos("zenith", "sem_cambio");
    await executar((d) => d.insert(schema.coletas).values({ fonte: "zenith", terminadaEm: new Date(), ok: true, registros: ok, detalhe: { reprocessados: ok } }));
  }
  return { tentados: pendentes.length, ok, aindaComErro: pendentes.length - ok, detalhes };
}

/** Quantas taxas há por par e a data da última (para diagnóstico). */
export async function resumoCambio() {
  const rows = await executar((d) => d.execute(sql`select par, count(*)::int as n, min(dia)::text as primeira, max(dia)::text as ultima from cambio group by par order by par`)) as unknown as { par: string; n: number; primeira: string; ultima: string }[];
  return rows;
}

export { db };

/**
 * Cria a venda a partir de um evento já guardado em zenith_eventos, SEM a mesclagem por valor/hora (uso: quando a conferência
 * com a Zenith mostra que o evento era outra venda). Idempotente: se já existe venda com qualquer id do evento, não cria;
 * se o webhook reenviar o evento depois, cai na mesma dedup por id.
 */
export async function criarVendaDoEvento(eventoId: string): Promise<{ ok: boolean; resultado: string }> {
  const [e] = await executar((d) => d.select().from(schema.zenithEventos).where(eq(schema.zenithEventos.eventoId, eventoId)).limit(1), 10000, "evento");
  if (!e) return { ok: false, resultado: "evento não encontrado" };
  if (!e.assinaturaOk) return { ok: false, resultado: "evento rejeitado na assinatura; não pode virar venda" };
  const pl = (e.payload ?? {}) as EventoZenith & { corpoBruto?: string };
  const ev: EventoZenith = pl.corpoBruto && !pl.data ? (() => { try { return JSON.parse(pl.corpoBruto!); } catch { return pl; } })() : pl;
  const r = interpretarEvento(ev, e.tipo, e.timestampZenith ? String(e.timestampZenith.getTime()) : null, eventoId);
  if (!r.ok) return { ok: false, resultado: `evento não interpretável: ${r.motivo}` };
  if (r.venda.status !== "aprovada" && r.venda.status !== "pendente") return { ok: false, resultado: `evento é ${r.venda.status}; só aprovação/pendência vira venda nova` };
  const meusIds = [r.identidade, ...(r.venda.ids ?? [])];
  const existente = await acharVendaZenith(meusIds);
  if (existente && meusIds.includes(existente.idOrigem)) return { ok: true, resultado: `já existe venda ${existente.idOrigem} (${existente.status}) com esse id; nada criado` };
  if (existente) {
    // o evento tinha sido mesclado em outra venda: desfaz a ligação para que reenvios liguem à venda nova
    const pl = (existente.payload ?? {}) as Record<string, unknown>;
    const ids = (Array.isArray(pl.ids) ? (pl.ids as string[]) : []).filter((i) => !meusIds.includes(i));
    const familia = (r.venda.payload as { familia?: string })?.familia;
    const mesclas = (Array.isArray(pl.mesclas) ? (pl.mesclas as string[]) : []).filter((f) => f !== familia);
    await executar((d) => d.update(schema.vendas).set({ payload: { ...pl, ids, mesclas } }).where(eq(schema.vendas.id, existente.id)));
  }
  const nova = await normalizarVenda(r.venda, "zenith");
  nova.observacao = `criada a partir do evento ${eventoId} em ${new Date().toISOString()} (conferência com a Zenith); sem mesclagem por valor/hora`;
  await executar((d) => d.insert(schema.vendas).values(nova));
  await executar((d) => d.update(schema.zenithEventos).set({ processado: true, resultado: `${e.resultado ?? ""} | venda ${r.identidade} criada manualmente`.replace(/^ \| /, ""), vendaIdOrigem: r.identidade }).where(eq(schema.zenithEventos.id, e.id)));
  return { ok: true, resultado: `venda ${r.identidade} criada: ${nova.status} ${nova.moeda} ${nova.brutoOriginal}` };
}

/**
 * Corrige UMA vez as vendas gravadas com moeda diferente da do evento (22/11: ARS e COP gravadas como MXN inflaram o lucro).
 * Refaz câmbio, deduções e reserva na moeda certa, mantendo status e datas. Sem taxa para a moeda: a venda sai da receita
 * (historico = true, observação "aguardando câmbio") e abre o aviso sem_cambio; quando a taxa chega, a próxima coleta termina o trabalho.
 * Idempotente: depois de corrigida, a venda não aparece mais na seleção.
 */
export async function corrigirMoedasVendas(): Promise<{ corrigidas: string[]; aguardandoCambio: string[] }> {
  const { normalizarMoeda } = await import("@/lib/moedas");
  const rows = await executar((d) => d.execute(sql`select id from vendas where fonte = 'zenith' and (
      (nullif(upper(payload->'data'->>'currency'), '') is not null and upper(payload->'data'->>'currency') <> moeda)
      or observacao like 'aguardando câmbio%')`), 15000, "vendas com moeda errada") as unknown as { id: number }[];
  const corrigidas: string[] = [], aguardando: string[] = [];
  for (const { id } of rows) {
    const [v] = await executar((d) => d.select().from(schema.vendas).where(eq(schema.vendas.id, id)).limit(1), 10000, "venda");
    if (!v) continue;
    const pl = (v.payload ?? {}) as { data?: Record<string, unknown>; ids?: string[] };
    const moeda = normalizarMoeda(pl.data?.currency);
    if (!moeda) continue;
    const { numeroDeduzido } = await import("./zenith-webhook");
    try {
      const nova = await normalizarVenda({
        id: v.idOrigem, status: v.status, criadaEm: v.criadaEm, aprovadaEm: v.aprovadaEm, reembolsadaEm: v.reembolsadaEm, reservaLiberadaEm: v.reservaLiberadaEm,
        moeda, bruto: Number(v.brutoOriginal), produto: v.produto, ids: pl.ids, deducoesTotais: pl.data ? numeroDeduzido(pl.data) : null, payload: v.payload,
      }, "zenith");
      await executar((d) => d.update(schema.vendas).set({
        moeda: nova.moeda, taxaCambio: nova.taxaCambio, brutoBrl: nova.brutoBrl, taxaPctBrl: nova.taxaPctBrl, taxaFixaBrl: nova.taxaFixaBrl, cambioPctBrl: nova.cambioPctBrl,
        liquidoBrl: nova.liquidoBrl, reservaBrl: nova.reservaBrl, historico: nova.historico, payload: nova.payload,
        observacao: `moeda corrigida de ${v.moeda} para ${moeda} em ${new Date().toISOString()} (a venda tinha sido gravada com a moeda errada)`, coletadoEm: new Date(),
      }).where(eq(schema.vendas.id, v.id)));
      corrigidas.push(`${v.idOrigem}: ${v.moeda} → ${moeda} (R$ ${Number(v.brutoBrl).toFixed(2)} → R$ ${Number(nova.brutoBrl).toFixed(2)})`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!/sem câmbio/.test(msg)) throw e;
      await executar((d) => d.update(schema.vendas).set({ moeda, historico: true, observacao: `aguardando câmbio ${moeda}→BRL: fora da receita até a taxa chegar`, coletadoEm: new Date() }).where(eq(schema.vendas.id, v.id)));
      aguardando.push(`${v.idOrigem}: ${moeda}`);
    }
  }
  if (aguardando.length) await abrirAviso("sem_cambio", "zenith", `${aguardando.length} venda(s) da Zenith em moeda sem taxa de câmbio (${[...new Set(aguardando.map((x) => x.split(": ")[1]))].join(", ")}): fora da receita até a taxa chegar. A coleta de câmbio tenta a cada 10 min.`);
  else if (rows.length) await resolverAvisos("zenith", "sem_cambio");
  return { corrigidas, aguardandoCambio: aguardando };
}

/**
 * Pedido 13 (21/12): eventos de aprovação que foram absorvidos por outra venda só por terem o mesmo valor em até 10 min são
 * revistos pelas regras novas (classe de pagamento diferente, janela estrita sem pagador conhecido). Os que não valem mais viram venda própria.
 * Roda a cada coleta, nos últimos 5 dias, e uma vez por hora nos últimos 120 (até 100 por vez, o resto na próxima coleta; pedido 16: as mesclas de dezembro/novembro eram anteriores à regra estrita); idempotente (o evento revisado perde a marca "[mesmo valor/moeda…").
 */
export async function recuperarMesclasSuspeitas(): Promise<string[]> {
  const { mesclaPlausivel } = await import("./zenith");
  const dias = new Date().getUTCMinutes() < 10 ? 120 : 5; // varredura longa só 1 vez por hora (a coleta roda de 10 em 10 min); as demais, só os últimos 5 dias
  const eventos = await executar((d) => d.select().from(schema.zenithEventos)
    .where(and(eq(schema.zenithEventos.assinaturaOk, true), like(schema.zenithEventos.resultado, "%[mesmo valor/moeda%"), sql`${schema.zenithEventos.recebidoEm} >= now() - make_interval(days => ${dias})`))
    .orderBy(schema.zenithEventos.recebidoEm).limit(100), 10000, "mesclas suspeitas");
  const feitos: string[] = [];
  for (const e of eventos) {
    const pl = (e.payload ?? {}) as EventoZenith & { corpoBruto?: string };
    const ev: EventoZenith = pl.corpoBruto && !pl.data ? (() => { try { return JSON.parse(pl.corpoBruto!); } catch { return pl; } })() : pl;
    const r = interpretarEvento(ev, e.tipo, e.timestampZenith ? String(e.timestampZenith.getTime()) : null, e.eventoId);
    if (!r.ok || r.venda.status !== "aprovada" || !r.venda.aprovadaEm) continue;
    const meusIds = [r.identidade, ...(r.venda.ids ?? [])];
    const existente = await acharVendaZenith(meusIds);
    let criou = false;
    if (existente && !meusIds.includes(existente.idOrigem)) {
      const { familia = null, pagador = null, metodo = null } = (r.venda.payload as { familia?: string; pagador?: string | null; metodo?: string | null }) ?? {};
      const quando = new Date(r.venda.aprovadaEm);
      if (!mesclaPlausivel(existente, quando, metodo, r.venda.moeda, pagador) || familia === ((existente.payload ?? {}) as { familia?: string }).familia) {
        const c = await criarVendaDoEvento(e.eventoId);
        criou = c.ok; if (c.ok) feitos.push(`${e.eventoId}: ${c.resultado}`);
      }
    }
    await executar((d) => d.update(schema.zenithEventos).set({ resultado: (e.resultado ?? "").replace("[mesmo valor/moeda", criou ? "[revisado: virou venda própria; era mesmo valor/moeda" : "[revisado: mescla mantida; mesmo valor/moeda") }).where(eq(schema.zenithEventos.id, e.id)));
  }
  if (feitos.length) await abrirAviso("mesclas_recuperadas", "zenith", `${feitos.length} venda(s) da Zenith que tinham sido tomadas como duplicadas foram recriadas (regras de dedup mais estritas): ${feitos.slice(0, 5).join(" · ")}`);
  return feitos;
}

/**
 * Pedido 16: vendas em moeda estrangeira (ARS, COP, INR…) gravadas com taxa para BRL fora da faixa plausível inflavam receita e pendentes.
 * Apaga as taxas absurdas da tabela `cambio` (a coleta busca de novo) e refaz os valores em R$ das vendas pela taxa certa
 * (todos os campos em R$ são proporcionais à taxa, então basta reescalar). Sem taxa plausível, a venda fica como está e abre aviso.
 */
export async function corrigirCambioForaDaFaixa(): Promise<{ corrigidas: number; semTaxa: string[] }> {
  const { FAIXA_BRL_POR_UNIDADE, taxaPlausivel, taxaMoedaAte } = await import("./zenith");
  for (const [m, [lo, hi]] of Object.entries(FAIXA_BRL_POR_UNIDADE)) {
    if (m === "USD" || m === "EUR") continue; // USD/EUR têm coleta própria
    await executar((d) => d.execute(sql`delete from cambio where par = ${m + "BRL"} and (taxa::numeric < ${lo} or taxa::numeric > ${hi})`), 8000, "câmbio fora da faixa");
  }
  const rows = await executar((d) => d.execute(sql`select id, moeda, taxa_cambio::float as taxa, coalesce(aprovada_em, criada_em) as ref from vendas where fonte = 'zenith' and moeda <> 'BRL' and coalesce(aprovada_em, criada_em) >= now() - interval '90 days'`), 10000, "vendas em moeda estrangeira") as unknown as { id: number; moeda: string; taxa: number; ref: Date }[];
  let corrigidas = 0; const semTaxa = new Set<string>();
  for (const r of rows) {
    if (taxaPlausivel(r.moeda, r.taxa) != null) continue;
    const nova = await taxaMoedaAte(r.moeda, new Date(r.ref));
    if (nova == null) { semTaxa.add(r.moeda); continue; }
    const k = nova / r.taxa;
    await executar((d) => d.execute(sql`update vendas set taxa_cambio = ${nova}, bruto_brl = bruto_brl * ${k}, taxa_pct_brl = taxa_pct_brl * ${k}, taxa_fixa_brl = taxa_fixa_brl * ${k}, cambio_pct_brl = cambio_pct_brl * ${k}, liquido_brl = liquido_brl * ${k}, reserva_brl = reserva_brl * ${k}, observacao = ${`taxa ${r.moeda}→BRL corrigida (era ${r.taxa}, fora da faixa) em ${new Date().toISOString()}`}, coletado_em = now() where id = ${r.id}`), 8000, "corrigir taxa da venda");
    corrigidas++;
  }
  if (semTaxa.size) await abrirAviso("sem_cambio", "zenith", `Vendas em ${[...semTaxa].join(", ")} com taxa de câmbio absurda e sem taxa plausível para corrigir: a coleta de câmbio tenta de novo em 10 min.`);
  return { corrigidas, semTaxa: [...semTaxa] };
}
