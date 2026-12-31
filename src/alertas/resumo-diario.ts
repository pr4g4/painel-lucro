/**
 * Resumo diário no WhatsApp (pedido 18): 22h de Brasília com o dia, 9h com o fechamento de ontem. Texto curto, sem tabela.
 * Lê só resumos PRONTOS (gravados na coleta): nenhuma conta pesada aqui. O marcador do último envio fica em config_segura.
 */
import type { ResumoInicial } from "@/lib/resumos";
import { lerConfig, gravarConfig, lerFones, CHAVE_FONES } from "@/lib/config-segura";

const TZ = "America/Sao_Paulo";
export const brl = (v: number) => `R$ ${v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const n1 = (v: number) => v.toLocaleString("pt-BR", { maximumFractionDigits: 1 });
const diaDe = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const horaDe = (d: Date) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", hour12: false }).format(d));

type Tot = ResumoInicial["totais"];
export const empateDe = (t: Tot) => (t.numVendas > 0 ? (t.receitaLiquida - t.ia - t.zapdata - t.custosFixos - t.operacao) / t.numVendas : null);
export const custoPorVendaDe = (t: Tot) => (t.numVendas > 0 ? t.anunciosComImposto / t.numVendas : null);
const geradas = (r: ResumoInicial) => r.vendasPorMoeda.reduce((s, x) => s + x.geradas, 0);

export function linhaAnuncio(t: Tot): string {
  const c = custoPorVendaDe(t), e = empateDe(t);
  if (c == null || e == null) return `Anúncio: ${brl(t.anunciosComImposto)} (sem vendas)`;
  return `Anúncio: ${brl(t.anunciosComImposto)} · ${brl(c)} por venda contra empate de ${brl(e)} ${c <= e ? "✅" : "⚠️"}`;
}

export type DadosResumo = { hoje: ResumoInicial; ontem?: ResumoInicial | null; mes: ResumoInicial | null; sete: ResumoInicial | null; agora: Date };

/** Dias de anúncio que o caixa livre aguenta, no ritmo dos últimos 7 dias. */
export function diasDeAnuncio(livre: number, sete: ResumoInicial | null): number | null {
  const porDia = sete ? sete.totais.anunciosComImposto / 7 : 0;
  return porDia > 0 ? Math.max(0, livre) / porDia : null;
}

export function textoNoite(d: DadosResumo): string {
  const t = d.hoje.totais; const g = geradas(d.hoje);
  const conv = g > 0 ? ` (${n1((t.numVendas / g) * 100)}% de ${g} geradas)` : "";
  const L = [`📊 Painel de Lucro · ${new Intl.DateTimeFormat("pt-BR", { timeZone: TZ, day: "2-digit", month: "2-digit" }).format(d.agora)}`];
  L.push(`Lucro do dia: ${brl(t.lucroLiquido)}`);
  L.push(`Vendas: ${t.numVendas}${conv}`);
  L.push(linhaAnuncio(t));
  if (d.mes) {
    const dia = Number(diaDe(d.agora).slice(8, 10));
    L.push(`Lucro do mês: ${brl(d.mes.totais.lucroLiquido)} · média ${brl(d.mes.totais.lucroLiquido / Math.max(1, dia))} por dia`);
  }
  const c = d.hoje.caixa;
  if (c) {
    const dias = diasDeAnuncio(c.livre, d.sete);
    L.push(`Caixa livre: ${brl(c.livre)}${dias != null ? ` · aguenta ${n1(dias)} dia(s) de anúncio` : ""}`);
    if (c.fora && c.fora.nivel !== "ok") L.push(`⚠️ Saldo fora da Zenith ${c.fora.nivel === "negativo" ? "negativo" : "baixo"}: ${brl(c.fora.saldo)}`);
  }
  if (d.hoje.problemas.length) L.push(`⚠️ ${d.hoje.problemas[0].slice(0, 120)}`);
  return L.join("\n");
}

export function textoManha(d: DadosResumo): string {
  const o = d.ontem; if (!o) return "";
  const t = o.totais;
  const L = [`☀️ Fechamento de ontem`];
  L.push(`Lucro: ${brl(t.lucroLiquido)} · ${t.numVendas} venda(s)`);
  L.push(linhaAnuncio(t));
  const c = d.hoje.caixa;
  if (c) { const dias = diasDeAnuncio(c.livre, d.sete); L.push(`Caixa livre: ${brl(c.livre)}${dias != null ? ` · ${n1(dias)} dia(s) de anúncio` : ""}`); }
  return L.join("\n");
}

/** Chamado a cada coleta (10 min), depois dos resumos gravados: envia no máximo 1 vez por dia e horário. Devolve o que enviou. */
export async function enviarResumosDiarios(agora = new Date()): Promise<string[]> {
  const h = horaDe(agora); const dia = diaDe(agora);
  const slot = h === 22 ? "noite" : h === 9 ? "manha" : null;
  if (!slot) return [];
  if ((await lerConfig(`resumo_enviado_${slot}`)) === dia) return [];
  const { resolverProvedor } = await import("./provedores");
  const prov = await resolverProvedor();
  if (!prov.configurado()) return [];
  const { lerResumoPronto } = await import("@/lib/resumos");
  const [hoje, ontem, mes, sete] = await Promise.all([lerResumoPronto("hoje"), lerResumoPronto("ontem"), lerResumoPronto("mes_atual"), lerResumoPronto("7_dias")]);
  if (!hoje) return [];
  const dados: DadosResumo = { hoje, ontem, mes, sete, agora };
  const texto = slot === "noite" ? textoNoite(dados) : textoManha(dados);
  if (!texto) return [];
  await prov.enviar(texto);
  await gravarConfig(`resumo_enviado_${slot}`, dia);
  return [`resumo ${slot}`];
}
export { lerFones, CHAVE_FONES };
