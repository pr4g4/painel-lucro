/**
 * Motor de alertas: avalia as condições, guarda o estado em `alertas` e envia pelo provedor configurado.
 * Regras: 1 envio por chave a cada `alerta_repeticao_h` horas enquanto aberto; mensagem "resolvido" ao normalizar.
 * Condições: saldo kie/OpenAI baixo; fonte com 3 coletas seguidas falhando; webhook da Zenith rejeitado; agendador parado > 30 min.
 */
import { eq, desc } from "drizzle-orm";
import { db, schema, executar } from "@/db";
import { alertaSaldo, numeroVigente } from "@/lib/calculo";
import { carregarCreditos } from "@/coletores/creditos";
import { ultimasColetas, avisosAbertos, carregarParametros } from "@/lib/dados";
import { resolverProvedor, type Provedor } from "./provedores";

export type Condicao = { chave: string; tipo: string; ativa: boolean; mensagem: string };

export async function condicoesAtuais(agora = new Date()): Promise<Condicao[]> {
  const out: Condicao[] = [];
  const [cred, coletas, avisos] = await Promise.all([carregarCreditos(agora).catch(() => null), ultimasColetas().catch(() => new Map()), avisosAbertos().catch(() => [])]);
  if (cred) {
    for (const s of [cred.kie, cred.openai]) {
      const m = alertaSaldo(s, cred.limites);
      out.push({ chave: `saldo:${s.fonte}`, tipo: "saldo_baixo", ativa: !!m, mensagem: `Saldo ${s.fonte === "kie" ? "kie.ai" : "OpenAI"}: ${m ?? "ok"}` });
    }
  }
  for (const f of ["meta", "zenith", "openai", "kie", "cambio"]) {
    const c = coletas.get(f);
    const ativa = !!c && !c.naoConfigurada && c.falhasSeguidas >= 3;
    out.push({ chave: `coleta:${f}`, tipo: "coleta_falhando", ativa, mensagem: `Fonte ${f}: ${ativa ? `${c!.falhasSeguidas} coletas seguidas falhando (${(c!.erro ?? "").slice(0, 120)})` : "voltou a coletar"}` });
  }
  const rej = avisos.filter((a) => a.tipo === "webhook_rejeitado");
  out.push({ chave: "webhook:zenith", tipo: "webhook_rejeitado", ativa: rej.length > 0, mensagem: rej.length ? `Webhook da Zenith rejeitado: ${rej[0].mensagem.slice(0, 140)}` : "Webhook da Zenith voltou a ser aceito" });
  const cambio = coletas.get("cambio");
  const parado = !cambio || agora.getTime() - cambio.ultima.getTime() > 30 * 60_000;
  out.push({ chave: "agendador", tipo: "agendador_parado", ativa: parado, mensagem: parado ? `Agendador parado: última coleta ${cambio ? `há ${Math.round((agora.getTime() - cambio.ultima.getTime()) / 60_000)} min` : "nunca rodou"}` : "Agendador voltou a rodar" });
  // pedido 18: fonte parada > 30 min, saldo fora da Zenith que não aguenta 2 dias de anúncio, número de WhatsApp perto do teto, venda sem câmbio
  for (const f of ["meta", "openai", "kie"]) {
    const c = coletas.get(f);
    const min = c?.ultimaOk ? Math.round((agora.getTime() - c.ultimaOk.getTime()) / 60_000) : null;
    const ativa = !!c && !c.naoConfigurada && (min == null || min > 30);
    out.push({ chave: `parada:${f}`, tipo: "fonte_parada", ativa, mensagem: ativa ? `Fonte ${f} parada há ${min == null ? "muito tempo" : `${min} min`} sem coleta com sucesso` : `Fonte ${f} voltou a coletar` });
  }
  const semCambio = avisos.filter((a) => a.tipo === "sem_cambio");
  out.push({ chave: "sem_cambio", tipo: "sem_cambio", ativa: semCambio.length > 0, mensagem: semCambio.length ? `Venda sem câmbio: ${semCambio[0].mensagem.slice(0, 140)}` : "Vendas sem câmbio resolvidas" });
  try {
    const { lerResumoPronto } = await import("@/lib/resumos");
    const [hoje, sete] = await Promise.all([lerResumoPronto("hoje"), lerResumoPronto("7_dias")]);
    const fora = hoje?.caixa?.fora; const adsDia = sete ? sete.totais.anunciosComImposto / 7 : 0;
    const aguenta = fora && adsDia > 0 ? Math.max(0, fora.saldo) / adsDia : null;
    const ativa = aguenta != null && aguenta < 2;
    out.push({ chave: "saldo_fora_2dias", tipo: "saldo_fora", ativa, mensagem: ativa ? `Saldo fora da Zenith aguenta só ${aguenta!.toFixed(1).replace(".", ",")} dia(s) de anúncio (R$ ${Math.max(0, fora!.saldo).toFixed(0)} para R$ ${adsDia.toFixed(0)}/dia). Recarregue.` : "Saldo fora da Zenith voltou a aguentar 2 dias de anúncio" });
    const at = hoje?.atendimentos; const perto = new Set<string>();
    if (at && !at.indisponivel) for (const [n, v] of Object.entries(at.meta)) if (v >= at.aviso) perto.add(n);
    const antigos = new Set((await executar((d) => d.select({ chave: schema.alertas.chave }).from(schema.alertas), 6000, "alertas atendimento").catch(() => [])).map((a) => a.chave).filter((c) => c.startsWith("atendimento:")));
    for (const n of new Set([...perto, ...[...antigos].map((c) => c.slice(12))])) {
      const v = at?.meta[n] ?? 0; const ativa = perto.has(n);
      out.push({ chave: `atendimento:${n}`, tipo: "atendimento", ativa, mensagem: ativa ? `Número ${n} com ${v} de ${at!.teto} atendimentos hoje` : `Número ${n} voltou abaixo de ${at?.aviso ?? 45} atendimentos` });
    }
  } catch { /* resumo ainda não existe */ }
  return out;
}

export type ResultadoAlertas = { configurado: boolean; provedor: string; faltando: string[]; enviados: string[]; erros: string[]; tabelaAusente?: boolean };

export async function processarAlertas(agora = new Date(), provedorDado?: Provedor, condicoes?: Condicao[]): Promise<ResultadoAlertas> {
  const provedor = provedorDado ?? await resolverProvedor();
  const res: ResultadoAlertas = { configurado: provedor.configurado(), provedor: provedor.nome, faltando: provedor.faltando(), enviados: [], erros: [] };
  let params: Awaited<ReturnType<typeof carregarParametros>> = []; try { params = await carregarParametros(); } catch { params = []; }
  const repeticaoMs = numeroVigente(params, "alerta_repeticao_h", agora, 3) * 3_600_000;
  const conds = condicoes ?? await condicoesAtuais(agora);
  let existentes: typeof schema.alertas.$inferSelect[];
  try { existentes = await executar((d) => d.select().from(schema.alertas)); }
  catch (e) { res.tabelaAusente = true; res.erros.push(`tabela alertas ausente (rode drizzle/0003_alertas.sql): ${e instanceof Error ? e.message.slice(0, 80) : e}`); return res; }
  const porChave = new Map(existentes.map((a) => [a.chave, a]));
  /**
   * Envia e conta. Sem provedor configurado: só atualiza a mensagem (envios e último envio ficam como estão).
   * Com provedor: `envios` conta só mensagens que saíram; `ultimoEnvioEm` marca a TENTATIVA (sucesso ou erro), para que
   * mesmo falhando não se tente mais de 1 vez a cada `alerta_repeticao_h` (o CallMeBot bloqueia o número se receber rajadas).
   */
  const enviar = async (chave: string, texto: string, envios: number, mensagem?: string) => {
    const base = mensagem !== undefined ? { mensagem } : {};
    if (!res.configurado) { if (mensagem !== undefined) await db.update(schema.alertas).set(base).where(eq(schema.alertas.chave, chave)); return; }
    try { await provedor.enviar(texto); res.enviados.push(texto); await db.update(schema.alertas).set({ ...base, envios: envios + 1, ultimoEnvioEm: agora, ultimoErro: null }).where(eq(schema.alertas.chave, chave)); }
    catch (e) { const msg = e instanceof Error ? e.message : String(e); res.erros.push(`${chave}: ${msg}`); await db.update(schema.alertas).set({ ...base, ultimoEnvioEm: agora, ultimoErro: msg }).where(eq(schema.alertas.chave, chave)); }
  };
  for (const c of conds) {
    const a = porChave.get(c.chave);
    if (c.ativa) {
      if (!a) {
        await db.insert(schema.alertas).values({ chave: c.chave, tipo: c.tipo, estado: "aberto", mensagem: c.mensagem, abertoEm: agora, envios: 0 }).onConflictDoNothing();
        await enviar(c.chave, `⚠️ Painel de Lucro\n${c.mensagem}`, 0, c.mensagem);
      } else if (a.estado === "resolvido") {
        await db.update(schema.alertas).set({ estado: "aberto", abertoEm: agora, resolvidoEm: null, mensagem: c.mensagem }).where(eq(schema.alertas.chave, c.chave));
        await enviar(c.chave, `⚠️ Painel de Lucro\n${c.mensagem}`, a.envios); // reabriu = ocorrência nova
      } else if (!a.ultimoEnvioEm || agora.getTime() - a.ultimoEnvioEm.getTime() >= repeticaoMs) {
        await enviar(c.chave, `⚠️ Painel de Lucro (ainda)\n${c.mensagem}`, a.envios, c.mensagem);
      } else if (a.mensagem !== c.mensagem) {
        await db.update(schema.alertas).set({ mensagem: c.mensagem }).where(eq(schema.alertas.chave, c.chave));
      }
    } else if (a && a.estado === "aberto") {
      await db.update(schema.alertas).set({ estado: "resolvido", resolvidoEm: agora }).where(eq(schema.alertas.chave, c.chave));
      await enviar(c.chave, `✅ Painel de Lucro\nResolvido: ${c.mensagem}`, a.envios);
    }
  }
  return res;
}

export async function listarAlertas() {
  const { lembrar } = await import("@/lib/memoria");
  try { return await lembrar("alertas:lista", () => executar((d) => d.select().from(schema.alertas).orderBy(desc(schema.alertas.abertoEm)).limit(30), 6000, "alertas"), { ttlMs: 30_000, swr: true, rotulo: "alertas" }); } catch { return null; }
}
