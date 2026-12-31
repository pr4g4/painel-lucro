import { coletarCambio, clienteReal as cambioReal } from "./cambio";
import { coletarMeta, metaClienteReal } from "./meta";
import { coletarOpenAI, openaiClienteReal } from "./openai";
import { coletarKie, kieClienteReal } from "./kie";
import { coletarTikTok, tiktokClienteReal } from "./tiktok";
import { abrirAviso, type ResultadoColeta } from "./base";
import { db, schema } from "@/db";

export const FONTES = ["cambio", "meta", "tiktok", "openai", "kie", "zenith"] as const;
export type Fonte = (typeof FONTES)[number];

export const ROTULO_FONTE: Record<string, string> = {
  cambio: "Câmbio", meta: "Meta Ads", tiktok: "TikTok Ads", openai: "OpenAI", kie: "kie.ai", zenith: "Zenith", manual: "Manual", zapdata: "ZapData",
};

/** Roda um coletor real com as variáveis do servidor. Fonte sem chave vira aviso "não configurada", não erro. */
export async function coletar(fonte: Fonte): Promise<ResultadoColeta> {
  switch (fonte) {
    case "cambio": return coletarCambio(cambioReal);
    case "meta": {
      const token = process.env.META_TOKEN;
      const contas = [process.env.META_ACT_00, process.env.META_ACT_01].filter(Boolean) as string[];
      if (!token || !contas.length) return naoConfigurada("meta", "META_TOKEN / META_ACT_00 / META_ACT_01");
      return coletarMeta(metaClienteReal(token), contas);
    }
    case "tiktok": {
      const token = process.env.TIKTOK_ACCESS_TOKEN;
      const contas = (process.env.TIKTOK_ADVERTISER_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      if (!token || !contas.length) return naoConfigurada("tiktok", "TIKTOK_ACCESS_TOKEN / TIKTOK_ADVERTISER_IDS");
      return coletarTikTok(tiktokClienteReal(token), contas);
    }
    case "openai": {
      const k = process.env.OPENAI_ADMIN_KEY;
      if (!k) return naoConfigurada("openai", "OPENAI_ADMIN_KEY");
      return coletarOpenAI(openaiClienteReal(k), process.env.OPENAI_PROJECT_ID || undefined);
    }
    case "kie": {
      const k = process.env.KIE_API_KEY;
      if (!k) return naoConfigurada("kie", "KIE_API_KEY");
      return coletarKie(kieClienteReal(k));
    }
    case "zenith":
      return { fonte: "zenith", ok: true, registros: 0, detalhe: { nota: "Zenith entra por webhook (/api/zenith/webhook) ou importação CSV; sem coleta ativa." } };
  }
}

async function naoConfigurada(fonte: string, vars: string): Promise<ResultadoColeta> {
  await abrirAviso("fonte_nao_configurada", fonte, `Fonte ${fonte} sem chave: defina ${vars} no host.`);
  // registra a tentativa para o carimbo "tentou às HH:MM" (ok = false, erro explica)
  await db.insert(schema.coletas).values({ fonte, terminadaEm: new Date(), ok: false, registros: 0, erro: `não configurada (${vars})` }).catch(() => {});
  return { fonte, ok: false, registros: 0, erro: `não configurada (${vars})` };
}

/** Ordem importa: câmbio antes das fontes em USD. */
export async function coletarTudo(): Promise<ResultadoColeta[]> {
  const out: ResultadoColeta[] = [];
  try {
    const { verificarEsquema, mensagemMigracao } = await import("@/db/esquema");
    const { resolverAvisos } = await import("./base");
    const es = await verificarEsquema();
    if (es.pendentes.length) await abrirAviso("migracao_pendente", null, mensagemMigracao(es.pendentes));
    else if (!es.erro) await resolverAvisos("", "migracao_pendente").catch(() => {});
    if (es.aplicados.length || es.pendentes.length || es.erro) out.push({ fonte: "esquema", ok: es.ok, registros: es.aplicados.length, erro: es.erro ?? (es.pendentes.length ? mensagemMigracao(es.pendentes) : undefined), detalhe: { aplicados: es.aplicados, pendentes: es.pendentes } });
  } catch (e) { out.push({ fonte: "esquema", ok: false, registros: 0, erro: e instanceof Error ? e.message : String(e) }); }
  try { const { garantirBasico } = await import("./basico"); const feito = await garantirBasico(); if (feito.length) out.push({ fonte: "basico", ok: true, registros: feito.length, detalhe: { feito } }); }
  catch (e) { out.push({ fonte: "basico", ok: false, registros: 0, erro: e instanceof Error ? e.message : String(e) }); }
  try { const { recuperarMesclasSuspeitas } = await import("./zenith-aplicar"); const feitos = await recuperarMesclasSuspeitas(); if (feitos.length) out.push({ fonte: "zenith-dedup", ok: true, registros: feitos.length, detalhe: { feitos } }); }
  catch (e) { out.push({ fonte: "zenith-dedup", ok: false, registros: 0, erro: e instanceof Error ? e.message : String(e) }); }
  for (const f of FONTES) { const t0 = Date.now(); const r = await coletar(f); out.push({ ...r, detalhe: { ...(r.detalhe ?? {}), duracaoMs: Date.now() - t0 } }); }
  try { const { verificarSaldos } = await import("./creditos"); await verificarSaldos(); } catch { /* alerta de saldo não derruba a coleta */ }
  try { const { processarAlertas } = await import("@/alertas/motor"); const r = await processarAlertas(); out.push({ fonte: "alertas", ok: r.erros.length === 0, registros: r.enviados.length, erro: r.erros.join(" | ") || undefined, detalhe: { provedor: r.provedor, configurado: r.configurado, faltando: r.faltando } }); } catch { /* nunca derruba a coleta */ }
  // custos fixos ainda sem valor ("preencher valor"): aviso em /avisos até alguém preencher
  try {
    const { carregarCustosFixos } = await import("@/lib/dados"); const { resolverAvisos } = await import("./base");
    const sem = (await carregarCustosFixos()).filter((c) => c.ativo && !(c.valor > 0)).map((c) => c.nome);
    if (sem.length) await abrirAviso("custos_fixos_sem_valor", null, `Custos fixos sem valor (preencher em Parâmetros): ${sem.join(", ")}. Enquanto estiver 0, não entra no lucro.`);
    else await resolverAvisos("", "custos_fixos_sem_valor");
  } catch { /* lista ainda não existe (migração pendente) */ }
  // vendas gravadas com moeda diferente da do evento (22/11): corrige uma vez; sem taxa, ficam fora da receita com aviso
  try { const { corrigirMoedasVendas } = await import("./zenith-aplicar"); const r = await corrigirMoedasVendas(); if (r.corrigidas.length || r.aguardandoCambio.length) out.push({ fonte: "moedas", ok: true, registros: r.corrigidas.length, detalhe: r }); }
  catch (e) { out.push({ fonte: "moedas", ok: false, registros: 0, erro: e instanceof Error ? e.message : String(e) }); }
  // taxas de moedas estrangeiras absurdas (pedido 16): reescala as vendas e apaga a taxa ruim para a coleta buscar de novo
  try { const { corrigirCambioForaDaFaixa } = await import("./zenith-aplicar"); const r = await corrigirCambioForaDaFaixa(); if (r.corrigidas || r.semTaxa.length) out.push({ fonte: "cambio_faixa", ok: true, registros: r.corrigidas, detalhe: r }); }
  catch (e) { out.push({ fonte: "cambio_faixa", ok: false, registros: 0, erro: e instanceof Error ? e.message : String(e) }); }
  // resumos prontos da inicial (pedido 4): o cálculo acontece aqui, uma vez por coleta; as telas só leem a linha
  try { const { invalidarDados } = await import("@/lib/cache"); invalidarDados(); const { recalcularResumos } = await import("@/lib/resumos"); const r = await recalcularResumos(); out.push({ fonte: "resumos", ok: true, registros: r.gravados, detalhe: { duracaoMs: r.ms } }); }
  catch (e) { out.push({ fonte: "resumos", ok: false, registros: 0, erro: e instanceof Error ? e.message : String(e) }); }
  // resumo diário no WhatsApp (pedido 18): 22h e 9h de Brasília, só com os resumos prontos acima
  try { const { enviarResumosDiarios } = await import("@/alertas/resumo-diario"); const env = await enviarResumosDiarios(); if (env.length) out.push({ fonte: "resumo_whatsapp", ok: true, registros: env.length }); }
  catch (e) { out.push({ fonte: "resumo_whatsapp", ok: false, registros: 0, erro: e instanceof Error ? e.message.slice(0, 200) : "falha ao enviar" }); }
  return out;
}
