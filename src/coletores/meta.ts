/**
 * Meta Ads: gasto por campanha por hora (quando a conta permite) ou por dia.
 * Estratégia por conta: síncrono com breakdown horário → se vazio, relatório assíncrono → se vazio, diário (selo "diário").
 * Guarda em `lancamentos` com chave `meta|conta|campanha|instante`.
 * Chamadas por ciclo de 10 min (por conta): 1 insights de HOJE (dia inteiro, por hora). Fuso da conta fica em memória por 24 h;
 * lista de campanhas só 1× por hora; ONTEM é refeito 1× às 06h e 1× às 12h (Brasília) e logo após uma falha (a Meta ajusta gasto retroativamente).
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { executarColeta, upsertLancamentos, marcoZeroAtual, abrirAviso, resolverAvisos, type NovoLancamento } from "./base";
import { fromZonedTime, toZonedTime } from "date-fns-tz";
import { lembrar } from "@/lib/memoria";

export type MetaLinha = {
  campaign_id: string; campaign_name: string; spend: string; date_start: string; // AAAA-MM-DD no fuso da conta
  impressions?: string; clicks?: string; // entrega (para CTR, CPC, CPM na tela de campanhas)
  actions?: { action_type: string; value: string }[]; // conversas iniciadas pelos anúncios (onsite_conversion.messaging_conversation_started_7d): atendimentos por número
  hourly_stats_aggregated_by_advertiser_time_zone?: string; // "HH:00:00 - HH:59:59"
  effective_status?: string;
};
export interface MetaCliente {
  /** Tenta hora; devolve { granularidade } informando o que a conta conseguiu entregar. */
  insights(contaId: string, deDia: string, ateDia: string): Promise<{ linhas: MetaLinha[]; granularidade: "hora" | "dia"; fusoConta: string }>;
  campanhas(contaId: string): Promise<CampanhaMeta[]>;
  /** Conjuntos de anúncios com orçamento próprio (campanha sem orçamento centralizado): o orçamento/dia da campanha é a soma deles. Opcional. */
  conjuntos?(contaId: string): Promise<ConjuntoMeta[]>;
  /** Fuso da conta (1 chamada; o coletor guarda em memória por 24 h). Opcional: sem ele, insights() informa. */
  fuso?(contaId: string): Promise<string>;
  /** Insights por campanha e por DIA (sem quebra por hora) só para ler as compras (pedido 20). Opcional. */
  comprasPorDia?(contaId: string, deDia: string, ateDia: string): Promise<MetaLinha[]>;
}
export type CampanhaMeta = { id: string; name: string; effective_status: string; daily_budget?: string; lifetime_budget?: string; moeda?: string; orcamento?: string; orcamentoTipo?: "dia" | "vitalicio" };
export type ConjuntoMeta = { id: string; campaign_id: string; effective_status: string; daily_budget?: string; lifetime_budget?: string };

/**
 * Orçamento por campanha (em centavos, como a Meta devolve) e seu tipo:
 *  - "dia": daily_budget da campanha (orçamento centralizado) ou, sem ele, a soma dos conjuntos ATIVOS com orçamento diário
 *    (se nenhum ativo, a soma de todos os conjuntos não apagados: campanha pausada ainda mostra o configurado);
 *  - "vitalicio": quando não há orçamento diário em lugar nenhum, o lifetime_budget (orçamento total) da campanha ou a soma dos conjuntos,
 *    pela mesma regra. 06/11: campanhas "TOTAL 14D"/"TOTAL 30D" usam orçamento total e apareciam com "—".
 */
export function orcamentoDasCampanhas<T extends { id: string; daily_budget?: string; lifetime_budget?: string }>(camps: T[], conjuntos: ConjuntoMeta[]): (T & { orcamento?: string; orcamentoTipo?: "dia" | "vitalicio" })[] {
  type Soma = { ativos: number; todos: number };
  const dia = new Map<string, Soma>(), vit = new Map<string, Soma>();
  const acumula = (m: Map<string, Soma>, c: ConjuntoMeta, v: number) => { const acc = m.get(c.campaign_id) ?? { ativos: 0, todos: 0 }; acc.todos += v; if (c.effective_status === "ACTIVE") acc.ativos += v; m.set(c.campaign_id, acc); };
  for (const c of conjuntos) {
    if (/DELETED|ARCHIVED/.test(c.effective_status ?? "")) continue;
    const d = Number(c.daily_budget ?? ""), l = Number(c.lifetime_budget ?? "");
    if (Number.isFinite(d) && d > 0) acumula(dia, c, d);
    else if (Number.isFinite(l) && l > 0) acumula(vit, c, l);
  }
  const valor = (s?: Soma) => (s ? (s.ativos || s.todos) : 0);
  return camps.map((c) => {
    const d = Number(c.daily_budget ?? ""), l = Number(c.lifetime_budget ?? "");
    if (Number.isFinite(d) && d > 0) return { ...c, orcamento: String(d), orcamentoTipo: "dia" as const };
    const sd = valor(dia.get(c.id)); if (sd > 0) return { ...c, orcamento: String(sd), orcamentoTipo: "dia" as const };
    if (Number.isFinite(l) && l > 0) return { ...c, orcamento: String(l), orcamentoTipo: "vitalicio" as const };
    const sl = valor(vit.get(c.id)); if (sl > 0) return { ...c, orcamento: String(sl), orcamentoTipo: "vitalicio" as const };
    return { ...c };
  });
}

/** Mensagem em português para os erros comuns da Meta, com o que fazer. */
export function explicarErroMeta(e: { code?: number | string; message?: string; type?: string }): string | null {
  const code = Number(e.code); const msg = e.message ?? "";
  if (code === 200 || /access blocked/i.test(msg)) return "Meta: acesso à API bloqueado (API access blocked). Entre em developers.facebook.com e confirme a conta de desenvolvedor; depois a coleta volta sozinha e refaz hoje e ontem";
  if (code === 190) return "Meta: o token expirou ou foi invalidado. Gere um token novo no Graph API Explorer e troque META_TOKEN na Vercel";
  if (code === 4 || code === 17 || code === 32 || code === 613 || /rate limit|too many calls/i.test(msg)) return "Meta: limite de chamadas atingido; a coleta espera o próximo ciclo";
  if (code === 2637 || /not completed yet/i.test(msg)) return "Meta: relatório ainda em preparo (2637); tentando de novo";
  return null;
}

const GRAPH = "https://graph.facebook.com/v21.0";
const gm = globalThis as unknown as { __metaEntregaHora?: Map<string, number> };
const entregaHora = (gm.__metaEntregaHora ??= new Map<string, number>()); // conta → última vez que o síncrono por hora trouxe linhas

export function metaClienteReal(token: string): MetaCliente {
  async function get<T>(path: string, params: Record<string, string>): Promise<T> {
    const u = new URL(`${GRAPH}/${path}`);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    u.searchParams.set("access_token", token);
    for (let tentativa = 1; ; tentativa++) {
      const r = await fetch(u, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
      const j = await r.json();
      if (!r.ok || j.error) {
        const e = j.error ?? {};
        // 2637 "adreport job is not completed yet": o relatório ainda está sendo preparado; esperar e tentar de novo não é falha
        if ((Number(e.code) === 2637 || /not completed yet/i.test(e.message ?? "")) && tentativa < 6) { await new Promise((ok) => setTimeout(ok, 2000 * tentativa)); continue; }
        const humano = explicarErroMeta(e);
        throw new Error(`${humano ? `${humano}. ` : ""}Meta ${path}: ${e.message ?? r.status} [code ${e.code ?? "?"}${e.error_subcode ? `, subcode ${e.error_subcode}` : ""}${e.type ? `, ${e.type}` : ""}${e.error_user_title ? `; ${e.error_user_title}: ${e.error_user_msg ?? ""}` : ""}${e.fbtrace_id ? `; fbtrace ${e.fbtrace_id}` : ""}]`);
      }
      return j as T;
    }
  }
  async function paginar<T>(primeira: { data: T[]; paging?: { next?: string } }): Promise<T[]> {
    const out = [...primeira.data];
    let next = primeira.paging?.next;
    while (next) {
      const r = await fetch(next, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
      const j = (await r.json()) as { data: T[]; paging?: { next?: string } };
      out.push(...j.data); next = j.paging?.next;
    }
    return out;
  }
  const fuso = (contaId: string) => lembrar(`meta:fuso:${contaId}`, async () => (await get<{ timezone_name: string }>(contaId, { fields: "timezone_name" })).timezone_name, { ttlMs: 24 * 3_600_000, rotulo: "fuso da conta Meta" });
  return {
    fuso,
    async comprasPorDia(contaId, deDia, ateDia) {
      const r = await get<{ data: MetaLinha[]; paging?: { next?: string } }>(`${contaId}/insights`, { level: "campaign", fields: "campaign_id,campaign_name,spend,actions", time_range: JSON.stringify({ since: deDia, until: ateDia }), time_increment: "1", limit: "500" });
      return paginar(r);
    },
    async insights(contaId, deDia, ateDia) {
      const conta = { timezone_name: await fuso(contaId) };
      const base = { level: "campaign", fields: "campaign_id,campaign_name,spend,impressions,clicks,actions", time_range: JSON.stringify({ since: deDia, until: ateDia }), time_increment: "1", limit: "500" };
      // 1) síncrono por hora
      const sinc = await get<{ data: MetaLinha[]; paging?: { next?: string } }>(`${contaId}/insights`, { ...base, breakdowns: "hourly_stats_aggregated_by_advertiser_time_zone" });
      let linhas = await paginar(sinc);
      if (linhas.length) { entregaHora.set(contaId, Date.now()); return { linhas, granularidade: "hora", fusoConta: conta.timezone_name }; }
      // conta que já entregou por hora nas últimas 24 h: vazio = sem gasto no período (ex.: madrugada); não gasta chamadas com assíncrono/diário
      if (Date.now() - (entregaHora.get(contaId) ?? 0) < 24 * 3_600_000) return { linhas: [], granularidade: "hora", fusoConta: conta.timezone_name };
      // 2) assíncrono por hora
      const job = await fetch(`${GRAPH}/${contaId}/insights`, { method: "POST", body: new URLSearchParams({ ...base, breakdowns: "hourly_stats_aggregated_by_advertiser_time_zone", access_token: token }), signal: AbortSignal.timeout(20_000) }).then((r) => r.json());
      if (job.report_run_id) {
        for (let i = 0; i < 20; i++) {
          await new Promise((r) => setTimeout(r, 1500));
          const st = await get<{ async_status: string }>(job.report_run_id, { fields: "async_status" });
          if (st.async_status === "Job Completed") break;
          if (st.async_status === "Job Failed") throw new Error("relatório assíncrono falhou");
        }
        const res = await get<{ data: MetaLinha[]; paging?: { next?: string } }>(`${job.report_run_id}/insights`, { limit: "500" });
        linhas = await paginar(res);
        if (linhas.length) return { linhas, granularidade: "hora", fusoConta: conta.timezone_name };
      }
      // 3) diário
      const dia = await get<{ data: MetaLinha[]; paging?: { next?: string } }>(`${contaId}/insights`, base);
      return { linhas: await paginar(dia), granularidade: "dia", fusoConta: conta.timezone_name };
    },
    async conjuntos(contaId) {
      const r = await get<{ data: ConjuntoMeta[]; paging?: { next?: string } }>(`${contaId}/adsets`, { fields: "id,campaign_id,effective_status,daily_budget,lifetime_budget", limit: "500" });
      return paginar(r);
    },
    async campanhas(contaId) {
      const r = await get<{ data: CampanhaMeta[]; paging?: { next?: string } }>(`${contaId}/campaigns`, { fields: "id,name,effective_status,daily_budget,lifetime_budget", limit: "500" });
      const moeda = await lembrar(`meta:moeda:${contaId}`, async () => (await get<{ currency: string }>(contaId, { fields: "currency" })).currency, { ttlMs: 24 * 3_600_000, rotulo: "moeda da conta Meta" });
      return (await paginar(r)).map((c) => ({ ...c, moeda }));
    },
  };
}

/** Número de WhatsApp (4 dígitos) no nome da campanha: "(6699) - …", "MX | 6699 | …" (padrão novo), "N3 6699 …" (antigo) ou um dos números conhecidos; por último, qualquer grupo de 4 dígitos que não seja um ano. */
export function extrairNumeroWhatsapp(nome: string): string | null {
  const m = nome.match(/\((\d{4})\)/) ?? nome.match(/\|\s*(\d{4})\s*\|/) ?? nome.match(/\bN\d{1,2}\s+(\d{4})\b/i) ?? nome.match(/\b(9302|8699|6699)\b/) ?? nome.match(/(?<!\d)(?!(?:19|20)\d\d)(\d{4})(?!\d)/);
  return m ? m[1] : null;
}

export async function resolverFrente(nome: string, frentes: { id: number; regraCampanha: string }[]): Promise<number | null> {
  for (const f of frentes) {
    try { if (new RegExp(f.regraCampanha, "i").test(nome)) return f.id; } catch { /* regra inválida */ }
  }
  return null;
}

const TZ_APP = process.env.APP_TZ ?? "America/Sao_Paulo";

/** Decide o que este ciclo refaz: só hoje, ou hoje + ontem (06h e 12h de Brasília, ou logo depois de uma falha). */
export function planoDoCiclo(agora: Date, ultimaFalhou: boolean, tz = TZ_APP): { refazOntem: boolean; buscaCampanhas: boolean; motivo: string } {
  const local = toZonedTime(agora, tz);
  const h = local.getHours(), m = local.getMinutes();
  const janelaOntem = (h === 6 || h === 12) && m < 10;
  return { refazOntem: janelaOntem || ultimaFalhou, buscaCampanhas: m < 10 || ultimaFalhou, motivo: ultimaFalhou ? "recuperação após falha" : janelaOntem ? `janela das ${h}h` : "só hoje" };
}

export async function coletarMeta(cliente: MetaCliente, contas: string[], agora = new Date(), horasRetro?: number) {
  return executarColeta("meta", async () => {
    const marco = await marcoZeroAtual();
    const frentes = await db.select({ id: schema.frentes.id, regraCampanha: schema.frentes.regraCampanha }).from(schema.frentes).orderBy(schema.frentes.ordem);
    const detalhe: Record<string, unknown> = {};
    let total = 0;
    const errosPorConta: string[] = [];
    // ciclo anterior falhou? (esta coleta já inseriu a própria linha, por isso offset 1)
    const [anterior] = await db.select({ ok: schema.coletas.ok }).from(schema.coletas).where(eq(schema.coletas.fonte, "meta")).orderBy(desc(schema.coletas.iniciadaEm)).limit(1).offset(1);
    const plano = horasRetro != null ? { refazOntem: true, buscaCampanhas: true, motivo: `janela manual de ${horasRetro} h` } : planoDoCiclo(agora, anterior ? anterior.ok === false : false);
    const inicioHoje = fromZonedTime(`${diaNoFuso(agora, TZ_APP)}T00:00:00`, TZ_APP);
    const de = horasRetro != null ? new Date(agora.getTime() - horasRetro * 3_600_000) : plano.refazOntem ? new Date(inicioHoje.getTime() - 86_400_000) : inicioHoje;
    detalhe.plano = { ...plano, desde: de.toISOString() };
    let chamadas = 0; const errosMetadados: string[] = [];
    for (const contaId of contas) {
      try {
      // período em dias no fuso da conta: desde o dia (no fuso da conta) que contém `de` até o dia de agora
      const fusoConta = cliente.fuso ? await cliente.fuso(contaId) : null;
      const diaDe = diaNoFuso(fusoConta ? de : new Date(de.getTime() - 86_400_000), fusoConta ?? TZ_APP);
      const ins = await cliente.insights(contaId, diaDe, diaNoFuso(agora, fusoConta ?? TZ_APP)); chamadas++;
      const { linhas, granularidade } = ins; const fuso = ins.fusoConta;
      detalhe[contaId] = { granularidade, linhas: linhas.length, fusoConta: fuso, desde: diaDe };

      // GASTO PRIMEIRO: o que importa para o lucro é gravado antes de qualquer metadado
      total += await upsertLancamentos(linhasParaLancamentos(linhas, granularidade, fuso, contaId, de, marco));

      // campanhas (nome, status, número, frente, orçamento): 1× por hora; falha aqui vira aviso separado, nunca derruba o gasto
      if (plano.buscaCampanhas) {
        chamadas++;
        try {
          let camps: CampanhaMeta[] = await cliente.campanhas(contaId);
          let conjuntos: ConjuntoMeta[] = [];
          if (cliente.conjuntos) { chamadas++; try { conjuntos = await cliente.conjuntos(contaId); } catch (e) { errosMetadados.push(`${contaId}: conjuntos de anúncios: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`); } }
          camps = orcamentoDasCampanhas(camps, conjuntos);
          (detalhe[contaId] as Record<string, unknown>).orcamentos = { campanhas: camps.length, conjuntos: conjuntos.length, porDia: camps.filter((c) => c.orcamentoTipo === "dia").length, vitalicio: camps.filter((c) => c.orcamentoTipo === "vitalicio").length, sem: camps.filter((c) => !c.orcamentoTipo).length };
          const erroMeta = await gravarCampanhas(contaId, camps, frentes);
          if (erroMeta) { errosMetadados.push(`${contaId}: ${erroMeta}`); (detalhe[contaId] as Record<string, unknown>).metadados = erroMeta; }
        } catch (e) { const msg = (e instanceof Error ? e.message : String(e)).slice(0, 300); errosMetadados.push(`${contaId}: ${msg}`); (detalhe[contaId] as Record<string, unknown>).metadados = msg; }
      }
      } catch (e) {
        // uma conta bloqueada não impede a outra; o erro completo vai para o aviso
        const msg = e instanceof Error ? e.message : String(e);
        errosPorConta.push(`${contaId}: ${msg}`); detalhe[contaId] = { erro: msg };
      }
    }
    // entrega (impressões/cliques) nos lançamentos de antes de 02/11, que foram gravados sem esses campos: refaz 2 dias por hora, do mais antigo
    if (plano.buscaCampanhas && horasRetro == null) {
      try { const r = await completarEntrega(cliente, contas, marco); if (r) { detalhe.entregaRefeita = r; chamadas += r.chamadas; } }
      catch (e) { detalhe.entregaRefeita = { erro: e instanceof Error ? e.message : String(e) }; }
    }
    // compras por campanha e por dia, últimos 8 dias (pedido 20): uma chamada por conta, regrava a cada ciclo; o painel só mostra custo por compra onde o dia tem o dado
    if (horasRetro == null && cliente.comprasPorDia) {
      try { const r = await gravarComprasDia(cliente, contas, new Date()); detalhe.comprasPorDia = r.resumo; chamadas += r.chamadas; }
      catch (e) { detalhe.comprasPorDia = { erro: e instanceof Error ? e.message : String(e) }; }
    }
    detalhe.chamadasMeta = chamadas;
    if (errosMetadados.length) await abrirAviso("metadados_campanhas", "meta", `Meta: gasto gravado, mas os dados das campanhas (nome/status/orçamento) não: ${errosMetadados.join(" | ")}`);
    else await resolverAvisos("meta", "metadados_campanhas");
    if (errosPorConta.length === contas.length) throw new Error(errosPorConta.join(" | "));
    if (errosPorConta.length) await abrirAviso("coleta_parcial", "meta", `Meta: ${errosPorConta.join(" | ")}`);
    else await resolverAvisos("meta", "coleta_parcial");
    return { registros: total, detalhe };
  });
}

/** Linhas da Meta → lançamentos (chave natural meta|conta|campanha|instante: rodar de novo não duplica). */
/** Compras vistas pela Meta (pedido 18/19): omni_purchase se vier; senão o MAIOR entre os tipos de compra (purchase, onsite_conversion.purchase, offsite_conversion.fb_pixel_purchase, os de mensagem com purchase). Nunca soma tipos: a Meta repete a mesma compra em cada um. */
export function comprasDe(actions: { action_type: string; value: string }[] | undefined): number {
  const lista = (actions ?? []).filter((a) => /purchase/i.test(a.action_type)).map((a) => ({ t: a.action_type, v: Number(a.value) })).filter((a) => Number.isFinite(a.v));
  const omni = lista.find((a) => a.t === "omni_purchase");
  if (omni) return omni.v;
  return lista.reduce((m, a) => Math.max(m, a.v), 0);
}
/** Grava (conta, campanha, dia) → compras da Meta. Uma linha por dia devolvido pela Meta (mesmo com 0 compra): a existência da linha é o "dado de compras do dia". */
export async function gravarComprasDia(cliente: MetaCliente, contas: string[], agora: Date) {
  const hoje = diaNoFuso(agora, TZ_APP); const de = diaNoFuso(new Date(agora.getTime() - 8 * 86_400_000), TZ_APP);
  let chamadas = 0; const resumo: Record<string, number | string> = {};
  for (const contaId of contas) {
    try {
      const linhas = await cliente.comprasPorDia!(contaId, de, hoje); chamadas++;
      for (const l of linhas) {
        await db.execute(sql`insert into meta_compras_dia (conta_id, campanha_id, dia, compras, atualizado_em) values (${contaId}, ${l.campaign_id}, ${l.date_start}::date, ${comprasDe(l.actions)}, now())
          on conflict (conta_id, campanha_id, dia) do update set compras = excluded.compras, atualizado_em = now()`);
      }
      resumo[contaId] = linhas.length;
    } catch (e) { resumo[contaId] = `erro: ${(e instanceof Error ? e.message : String(e)).slice(0, 150)}`; }
  }
  return { chamadas, resumo };
}
export function linhasParaLancamentos(linhas: MetaLinha[], granularidade: "hora" | "dia", fuso: string, contaId: string, de: Date, marco: Date): NovoLancamento[] {
  const rows: NovoLancamento[] = [];
  for (const l of linhas) {
    const hora = l.hourly_stats_aggregated_by_advertiser_time_zone ? Number(l.hourly_stats_aggregated_by_advertiser_time_zone.slice(0, 2)) : 0;
    const instante = fromZonedTime(`${l.date_start}T${String(hora).padStart(2, "0")}:00:00`, fuso);
    if (instante < de && granularidade === "hora") continue;
    const spend = Number(l.spend);
    if (!Number.isFinite(spend)) continue;
    rows.push({
      fonte: "meta", tipo: "gasto_anuncio", chaveNatural: `meta|${contaId}|${l.campaign_id}|${instante.toISOString()}`,
      instante, granularidade, descricao: l.campaign_name, valorOriginal: String(spend), moeda: "BRL", valorBrl: String(spend), taxaCambio: "1",
      contaId, campanhaId: l.campaign_id, historico: instante < marco, payload: { ...l, impressions: l.impressions ?? "0", clicks: l.clicks ?? "0", actions: (l.actions ?? []).filter((a) => /messaging|conversation|purchase/i.test(a.action_type)), compras2: comprasDe(l.actions) }, // sempre com entrega (0 quando a Meta não manda), para a reposição saber que já passou aqui
    });
  }
  return rows;
}

/**
 * Grava nome/status/número/frente/orçamento das campanhas. Tenta com as colunas de orçamento (migração 0004); se o banco
 * ainda não as tiver, grava sem elas. Devolve a mensagem de erro (ou null) em vez de lançar: metadado nunca bloqueia o gasto.
 */
export async function gravarCampanhas(contaId: string, camps: CampanhaMeta[], frentes: { id: number; regraCampanha: string }[]): Promise<string | null> {
  let semOrcamento = false;
  for (const c of camps) {
    const basico = { nome: c.name, status: c.effective_status, numeroWhatsapp: extrairNumeroWhatsapp(c.name), frenteId: await resolverFrente(c.name, frentes), atualizadoEm: new Date() };
    const bruto = c.orcamento ?? (c.daily_budget != null && c.daily_budget !== "" ? c.daily_budget : null);
    const orc = bruto != null ? String(Number(bruto) / 100) : null; // a Meta devolve em centavos da moeda da conta
    const comOrc = { ...basico, orcamentoDiario: orc, orcamentoMoeda: c.moeda ?? null, orcamentoTipo: orc == null ? null : (c.orcamentoTipo ?? "dia") };
    try {
      if (!semOrcamento) {
        await db.insert(schema.campanhas).values({ contaId, campanhaId: c.id, ...comOrc }).onConflictDoUpdate({ target: [schema.campanhas.contaId, schema.campanhas.campanhaId], set: comOrc });
        continue;
      }
    } catch (e) {
      const msg = e instanceof Error ? `${e.message} ${(e as { cause?: Error }).cause?.message ?? ""}` : String(e);
      if (!/orcamento_(diario|moeda|tipo)/.test(msg)) return msg.slice(0, 300);
      semOrcamento = true; // colunas da 0004 ausentes: segue sem orçamento
    }
    try { await db.insert(schema.campanhas).values({ contaId, campanhaId: c.id, ...basico }).onConflictDoUpdate({ target: [schema.campanhas.contaId, schema.campanhas.campanhaId], set: basico }); }
    catch (e) { return (e instanceof Error ? e.message : String(e)).slice(0, 300); }
  }
  return semOrcamento ? "colunas de orçamento ausentes (migração 0004/0005 pendente); campanhas gravadas sem orçamento" : null;
}

/**
 * Recupera um intervalo de dias (inclusive), dia a dia, por hora, com pausa entre chamadas. Idempotente.
 * Para em `limiteMs` e devolve de onde continuar (a Vercel limita a função a 60 s).
 */
export async function recuperarMeta(cliente: MetaCliente, contas: string[], deDia: string, ateDia: string, limiteMs = 45_000, pausaMs = 1200) {
  const t0 = Date.now();
  const marco = await marcoZeroAtual();
  const dias: { dia: string; conta: string; linhas: number; gravados: number; erro?: string }[] = [];
  let proximo: string | null = null; let chamadas = 0;
  for (let d = new Date(`${deDia}T12:00:00Z`); diaNoFuso(d, "UTC") <= ateDia; d = new Date(d.getTime() + 86_400_000)) {
    const dia = diaNoFuso(d, "UTC");
    if (Date.now() - t0 > limiteMs) { proximo = dia; break; }
    for (const contaId of contas) {
      try {
        const fuso = cliente.fuso ? await cliente.fuso(contaId) : TZ_APP;
        const { linhas, granularidade, fusoConta } = await cliente.insights(contaId, dia, dia); chamadas++;
        const inicioDia = fromZonedTime(`${dia}T00:00:00`, fusoConta || fuso);
        const gravados = await upsertLancamentos(linhasParaLancamentos(linhas, granularidade, fusoConta || fuso, contaId, inicioDia, marco));
        dias.push({ dia, conta: contaId, linhas: linhas.length, gravados });
      } catch (e) { dias.push({ dia, conta: contaId, linhas: 0, gravados: 0, erro: e instanceof Error ? e.message : String(e) }); }
      await new Promise((r) => setTimeout(r, pausaMs));
    }
  }
  return { dias, chamadas, proximo, duracaoMs: Date.now() - t0 };
}

function diaNoFuso(d: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

export const _eq = { and, eq };

/** Dias (fuso de Brasília) com lançamento da Meta por hora sem o campo impressions no payload — gravados antes de 02/11. */
export async function diasSemEntrega(marco: Date, limite = 2): Promise<string[]> {
  const r = await db.execute(sql`select distinct to_char(instante at time zone ${TZ_APP}, 'YYYY-MM-DD') as dia from lancamentos
    where fonte = 'meta' and tipo = 'gasto_anuncio' and granularidade = 'hora' and ((instante >= ${marco.toISOString()} and not (payload ? 'impressions')) or (instante >= '2026-11-30T03:00:00Z' and not (payload ? 'actions'))) order by 1 limit ${limite}`); // 2ª condição: dias de 30/11 em diante gravados antes de existir `actions` (atendimentos por número)
  return (r as unknown as { dia: string }[]).map((x) => x.dia);
}
/** Repõe impressões/cliques dos dias antigos, 2 por ciclo horário (4 chamadas), sem passar de 15 s. Idempotente: a chave natural é a mesma. */
export async function completarEntrega(cliente: MetaCliente, contas: string[], marco: Date) {
  const dias = await diasSemEntrega(marco);
  if (!dias.length) return null;
  const feitos: { dia: string; gravados: number; erro?: string }[] = []; let chamadas = 0;
  for (const dia of dias) {
    const r = await recuperarMeta(cliente, contas, dia, dia, 15_000, 300);
    chamadas += r.chamadas;
    feitos.push({ dia, gravados: r.dias.reduce((t, x) => t + x.gravados, 0), erro: r.dias.find((x) => x.erro)?.erro });
  }
  return { dias: feitos, chamadas, restantes: (await diasSemEntrega(marco, 1000)).length };
}
