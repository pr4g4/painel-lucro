/**
 * Resumos PRONTOS da inicial (pedido 4, 13/11): o cálculo roda só na coleta (a cada 10 min, ou em "Atualizar agora" e nas
 * gravações que mudam o lucro) e fica gravado na tabela `resumos`, uma linha por período pronto. A inicial, a barra Hoje,
 * o /api/vivo e o /api/resumo só leem essa linha. Webhook da Zenith não recalcula: a próxima coleta faz.
 * Período personalizado, fuso do México ou opções fora do padrão calculam na hora (raro).
 */
import { eq, inArray, sql } from "drizzle-orm";
import { unstable_cache } from "next/cache";
import { db, schema, executar } from "@/db";
import { lembrar } from "@/lib/memoria";
import { calcularDRE, lucroAcumulado, periodoAnterior, resolverAtalho, type Entrada, type Periodo, type ResultadoDRE, type SaldoIA } from "@/lib/calculo";
import { lerPeriodo, type Params, type EstadoPeriodo } from "@/lib/periodo-url";
import { montarEntradaAmpla, ultimasColetas, avisosAbertos, carregarParametros, carregarManuais, carregarCustosFixos, carregarCambio, janelaUnica, TAG_DADOS, type EstadoColeta } from "@/lib/dados";
import { vendasAgregadas, lancamentosAgregados, paraVendasCalc, paraLancamentosCalc } from "@/lib/agregados";
import { funilDoPeriodo, propsSeletor, type Funil } from "@/lib/contexto";
import { carregarCreditos, type Creditos } from "@/coletores/creditos";
import { parametroVigente } from "@/lib/calculo";
import { carregarCaixa, lerRegistrosCaixa, type Caixa } from "@/lib/caixa";
import { caminhoDaVenda, blocoSocios, dividirRetiradas, lerRetiradas, lerCampanhas7d, lerPendentes, type PassoCaminho, type SociosBloco, type CampanhasBloco, type PendentesBloco } from "@/lib/blocos-extra";
import { faixaMeses, metaDoDia, type FaixaMeses, type MetaDia } from "@/lib/faixa";
import { financeirosDe } from "@/lib/calculo/financeiros";
import { carregarAtendimentos, blocoAtendimentos, type Atendimentos, type HistoricoAtendimentos } from "@/lib/atendimentos";

export const ATALHOS_PRONTOS = ["hoje", "ontem", "7_dias", "marco_zero", "mes_atual", "ultimas_6h", "ultimas_24h"] as const;
export type AtalhoPronto = typeof ATALHOS_PRONTOS[number];
const TZ = process.env.APP_TZ ?? "America/Sao_Paulo";
const MARCO_PADRAO = "2026-10-03T03:00:00.000Z";

export type Totais = ResultadoDRE["totais"];
export type ColetaS = { ultimaOk: string | null; ultima: string; erro: string | null; falhasSeguidas: number; naoConfigurada: boolean };
export type CreditosS = { kie: Omit<SaldoIA, "lidoEm"> & { lidoEm: string | null }; openai: Omit<SaldoIA, "lidoEm"> & { lidoEm: string | null }; limites: { horas: number; usd: number } };
export type ResumoInicial = {
  atalho: string; tz: string; calculadoEm: string; agora: string; marcoZero: string;
  periodo: { inicio: string; fim: string }; anterior: { inicio: string; fim: string };
  totais: Totais; totaisAnterior: Totais; temBaseAnterior: boolean; avisosCalculo: string[];
  funil: Funil; funilAnterior: Funil;
  faixa?: FaixaMeses | null; // mês a mês, quinzenas e médias (pedido 18, B1): calculado na coleta, igual em todos os períodos
  caminhoAviso?: string | null;
  caminho?: PassoCaminho[] | null; // B3: para onde vai uma venda média do período
  socios?: SociosBloco | null; // B4
  campanhas7d?: CampanhasBloco | null; // B5 (sempre os últimos 7 dias)
  pendentes?: PendentesBloco | null; // B6
  metaDia?: MetaDia | null; // só no período Hoje (B2)
  caixa?: Caixa | null; // caixa de agora (Zenith disponível/retido, fora da Zenith), independe do período
  custosFixosSemValor?: string[]; // itens da lista de custos fixos ainda com valor 0 ("preencher valor")
  atendimentos?: Atendimentos | null; // atendimentos por número no período escolhido (hoje/ontem: total do dia; vários dias: média por dia), Meta e ZapData quando existir
  vendasPorMoeda: { moeda: string; aprovadas: number; geradas: number }[]; // por moeda da venda (país), no período
  acum: { gran: "hora" | "dia"; pontos: { rotulo: string; valor: number; acumulado: number }[] };
  acumAnterior?: { rotulo: string; valor: number; acumulado: number }[]; // mesma curva do período anterior (hoje → ontem até a mesma hora), ponto a ponto
  hoje: Totais;
  taxaMxn: number | null;
  coletas: Record<string, ColetaS>;
  avisosTipos: string[];
  creditos: CreditosS | null;
  kieUso7dUsd: number; // uso da kie.ai nos últimos 7 dias: zero = selo escondido na inicial
  problemas: string[];
};
export type Extras = { coletas: Map<string, EstadoColeta>; avisosTipos: string[]; creditos: Creditos | null; atendHist?: HistoricoAtendimentos | null; caixa?: Caixa | null; faixa?: FaixaMeses | null };

/** Monta o resumo de um estado de período a partir da entrada (pura: nada de banco). */
export function montarResumo(entrada: Entrada, estado: EstadoPeriodo, extras: Extras, problemas: string[], calculadoEm = new Date()): ResumoInicial {
  const op = { tz: estado.tz, incluirHistorico: estado.incluirHistorico, incluirManuais: estado.incluirManuais };
  const calc = (p: Periodo) => calcularDRE({ ...entrada, periodo: p, opcoes: { ...entrada.opcoes, ...op } });
  const atual = calc(estado.periodo), anterior = calc(estado.anterior);
  const hojeP = resolverAtalho("hoje", estado.agora, estado.marcoZero, estado.tz).periodo;
  const hoje = estado.atalho === "hoje" ? atual : calc(hojeP);
  const temBaseAnterior = anterior.totais.numVendas > 0 || anterior.totais.custosTotais > 0 || anterior.totais.pendentesQtd > 0 || temDados(entrada, estado.anterior, op.incluirHistorico);
  const acum = lucroAcumulado({ ...entrada, opcoes: { ...entrada.opcoes, ...op } }, estado.periodo, estado.tz);
  const acumAnt = lucroAcumulado({ ...entrada, opcoes: { ...entrada.opcoes, ...op } }, estado.anterior, estado.tz);
  const ref7 = estado.atalho === "hoje" ? calc(resolverAtalho("7_dias", estado.agora, estado.marcoZero, estado.tz).periodo).totais : null;
  const metaDia7 = ref7 ? (ref7.numVendas > 0 ? ref7 : atual.totais) : null;
  const coletas: Record<string, ColetaS> = {};
  for (const [f, c] of extras.coletas) coletas[f] = { ultimaOk: c.ultimaOk?.toISOString() ?? null, ultima: c.ultima.toISOString(), erro: c.erro, falhasSeguidas: c.falhasSeguidas, naoConfigurada: c.naoConfigurada };
  const cr = extras.creditos;
  return {
    atalho: estado.atalho, tz: estado.tz, calculadoEm: calculadoEm.toISOString(), agora: estado.agora.toISOString(), marcoZero: estado.marcoZero.toISOString(),
    periodo: { inicio: estado.periodo.inicio.toISOString(), fim: estado.periodo.fim.toISOString() }, anterior: { inicio: estado.anterior.inicio.toISOString(), fim: estado.anterior.fim.toISOString() },
    totais: atual.totais, totaisAnterior: anterior.totais, temBaseAnterior, avisosCalculo: atual.avisos,
    funil: funilDoPeriodo(entrada, estado.periodo, op.incluirHistorico), funilAnterior: funilDoPeriodo(entrada, estado.anterior, op.incluirHistorico),
    acum: { gran: acum.gran, pontos: acum.pontos.map((p) => ({ rotulo: p.rotulo, valor: p.valor, acumulado: p.acumulado })) },
    caixa: extras.caixa ?? null,
    faixa: extras.faixa ?? null,
    caminho: caminhoDaVenda(atual.totais.numVendas >= 5 ? atual.totais : (ref7 ?? calc(resolverAtalho("7_dias", estado.agora, estado.marcoZero, estado.tz).periodo).totais)),
    caminhoAviso: atual.totais.numVendas >= 5 ? null : `Só ${atual.totais.numVendas} venda(s) neste período: mostrando a venda média dos últimos 7 dias.`,
    metaDia: metaDia7 ? metaDoDia(atual.totais, metaDia7) : null,
    custosFixosSemValor: (entrada.custosFixos ?? []).filter((c) => c.ativo && !(c.valor > 0)).map((c) => c.nome),
    atendimentos: extras.atendHist ? blocoAtendimentos(extras.atendHist, estado.periodo, estado.agora) : null,
    vendasPorMoeda: vendasPorMoeda(entrada, estado.periodo, op.incluirHistorico),
    acumAnterior: acumAnt.pontos.map((p) => ({ rotulo: p.rotulo, valor: p.valor, acumulado: p.acumulado })),
    hoje: hoje.totais, taxaMxn: entrada.opcoes.cambio("MXNBRL", estado.agora),
    coletas, avisosTipos: extras.avisosTipos,
    kieUso7dUsd: entrada.lancamentos.filter((l) => l.fonte === "kie" && l.tipo === "uso_ia" && l.instante.getTime() >= estado.agora.getTime() - 7 * 86_400_000).reduce((s, l) => s + l.valorOriginal, 0),
    creditos: cr ? { ...cr, kie: { ...cr.kie, lidoEm: cr.kie.lidoEm?.toISOString() ?? null }, openai: { ...cr.openai, lidoEm: cr.openai.lidoEm?.toISOString() ?? null } } : null,
    problemas,
  };
}
function temDados(e: Entrada, p: Periodo, incluirHistorico: boolean): boolean {
  if (!incluirHistorico && p.fim.getTime() <= e.opcoes.marcoZero.getTime()) return false;
  const dentro = (d: Date | null) => !!d && d >= p.inicio && d < p.fim;
  const conta = (h: boolean) => incluirHistorico || !h;
  return e.vendas.some((v) => conta(v.historico) && (dentro(v.aprovadaEm) || dentro(v.criadaEm))) || e.lancamentos.some((l) => conta(l.historico) && dentro(l.instante));
}

/** Extras (coletas, avisos, créditos) lidos uma vez por recálculo. Nunca derrubam o resumo. */
async function lerExtras(gravarAtendimentos = true, entrada?: Entrada): Promise<{ extras: Extras; problemas: string[] }> {
  const problemas: string[] = [];
  const agoraCaixa = new Date();
  const [coletas, avisos, creditos, atendHist, caixa] = await Promise.all([
    ultimasColetas().catch((e) => { problemas.push(`coletas: dado indisponível (${e instanceof Error ? e.message : e})`); return new Map<string, EstadoColeta>(); }),
    avisosAbertos().catch(() => []),
    carregarCreditos().catch(() => null),
    carregarAtendimentos(new Date(), { gravar: gravarAtendimentos }).catch((e) => { console.warn("[atendimentos]", e instanceof Error ? e.message : e); return null; }),
    entrada ? carregarCaixa(agoraCaixa, entrada.parametros, entrada.opcoes.cambio, entrada.opcoes.cambio("MXNBRL", agoraCaixa), undefined, entrada.custosFixos ?? []).catch((e) => { console.warn("[caixa]", e instanceof Error ? e.message : e); return null; }) : Promise.resolve(null),
  ]);
  return { extras: { coletas, avisosTipos: [...new Set(avisos.map((a) => a.tipo))], creditos, atendHist, caixa }, problemas };
}

/** Entrada direta (sem o cache do Next): usada pelo recálculo na coleta e pelos testes. */
export async function entradaDireta(janelaPedida: Periodo): Promise<Entrada> {
  const janela = janelaUnica(janelaPedida);
  const [parametros, v, l, manuais, cambio, custosFixos, registrosCaixa] = await Promise.all([
    carregarParametros(), vendasAgregadas(janela.inicio, janela.fim), lancamentosAgregados(janela.inicio, janela.fim), carregarManuais(), carregarCambio(), carregarCustosFixos(), lerRegistrosCaixa(),
  ]);
  const mz = parametroVigente(parametros, "marco_zero", new Date());
  return { periodo: janela, parametros, vendas: paraVendasCalc(v), lancamentos: paraLancamentosCalc(l), manuais, custosFixos, financeiros: financeirosDe(registrosCaixa, cambio), opcoes: { tz: TZ, incluirHistorico: false, incluirManuais: true, cambio, marcoZero: mz ? new Date(mz.valor) : new Date(MARCO_PADRAO) } };
}

/**
 * Recalcula e grava todos os resumos prontos (1 leitura agregada de vendas, 1 de lançamentos, extras) e a linha "vivo".
 * Chamado no fim de toda coleta, em "Atualizar agora" e nas gravações que mudam o lucro (manuais, parâmetros, CSV, venda criada).
 */
export async function recalcularResumos(agora = new Date()): Promise<{ gravados: number; ms: number }> {
  const t0 = Date.now();
  const marcoTudo = resolverAtalho("marco_zero", agora, new Date(MARCO_PADRAO), TZ).periodo;
  const entrada = await entradaDireta({ inicio: new Date(Math.min(marcoTudo.inicio.getTime(), periodoAnterior(marcoTudo, TZ).inicio.getTime())), fim: agora });
  const { extras, problemas } = await lerExtras(true, entrada);
  try { extras.faixa = faixaMeses(entrada, agora, TZ); } catch (e) { console.warn("[faixa]", e instanceof Error ? e.message : e); }
  const linhas: { chave: string; calculadoEm: Date; dados: unknown }[] = [];
  for (const atalho of ATALHOS_PRONTOS) {
    const estado = lerPeriodo({ p: atalho }, entrada.opcoes.marcoZero, agora);
    linhas.push({ chave: `inicial:${atalho}`, calculadoEm: agora, dados: montarResumo(entrada, estado, extras, problemas, agora) });
  }
  // blocos extras (pedido 18, parte 2): calculados aqui, uma vez por coleta, e repetidos em todas as linhas (iguais em qualquer período)
  try {
    const dadosDe = (a: string) => linhas.find((l) => l.chave === `inicial:${a}`)!.dados as ResumoInicial;
    const t7 = dadosDe("7_dias").totais; const empate = t7.numVendas > 0 ? (t7.receitaLiquida - t7.ia - t7.zapdata - t7.custosFixos - t7.operacao) / t7.numVendas : null;
    const [campanhas7d, pendentes, retiradas] = await Promise.all([
      lerCampanhas7d(agora, entrada.parametros, empate).catch((e) => { console.warn("[campanhas7d]", e instanceof Error ? e.message : e); return null; }),
      lerPendentes(agora).catch((e) => { console.warn("[pendentes]", e instanceof Error ? e.message : e); return null; }),
      lerRetiradas(entrada.opcoes.cambio).catch(() => []),
    ]);
    const marco = dadosDe("marco_zero"); const h = dadosDe("hoje"); const base = h.caixa?.zenith.base; const tx = h.caixa?.taxaMxn ?? h.taxaMxn;
    const reservaPresa = base && base.reservaMxn && tx ? base.reservaMxn * tx : 0;
    const socios = blocoSocios(marco.totais.lucroLiquido, reservaPresa, dividirRetiradas(retiradas), h.caixa?.zenith.reservaPartes ?? null, tx ?? null, diaDe(agora));
    for (const l of linhas) { const d = l.dados as ResumoInicial; if (d && "totais" in d) { d.campanhas7d = campanhas7d; d.pendentes = pendentes; d.socios = socios; } }
  } catch (e) { console.warn("[blocos extras]", e instanceof Error ? e.message : e); }
  const hoje = linhas.find((l) => l.chave === "inicial:hoje")!.dados as ResumoInicial;
  linhas.push({ chave: "vivo:hoje", calculadoEm: agora, dados: { vendas: hoje.totais.numVendas, lucro: hoje.totais.lucroLiquido, ultimaMxn: null, dia: diaDe(agora), calculadoEm: agora.toISOString() } });
  // aviso do cartão: saldo fora da Zenith abaixo do limite (amarelo) ou negativo (vermelho na tela)
  try {
    const { abrirAviso, resolverAvisos } = await import("@/coletores/base");
    const f = hoje.caixa?.fora;
    if (f && f.nivel !== "ok") await abrirAviso("saldo_cartao", null, f.nivel === "negativo" ? `Cartão provavelmente sem crédito: o saldo fora da Zenith está em R$ ${f.saldo.toFixed(2)} (base de R$ ${f.base.toFixed(2)} informada em ${new Date(f.data).toLocaleDateString("pt-BR", { timeZone: TZ })}). Recarregue o cartão para os anúncios não pararem.` : `Saldo fora da Zenith baixo: R$ ${f.saldo.toFixed(2)} (limite R$ ${f.limite.toFixed(0)}). O cartão pode zerar e os anúncios parar.`);
    else await resolverAvisos("", "saldo_cartao");
  } catch { /* aviso é acessório */ }
  await executar((d) => d.insert(schema.resumos).values(linhas).onConflictDoUpdate({ target: schema.resumos.chave, set: { calculadoEm: sql`excluded.calculado_em`, dados: sql`excluded.dados` } }), 15000, "gravar resumos");
  try { (await import("@/lib/memoria")).esquecerMemoria("resumo:"); } catch { /* fora de requisição */ }
  return { gravados: linhas.length, ms: Date.now() - t0 };
}
const diaDe = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

/** Lê UMA linha pronta (memória 20 s + Data Cache 60 s). null se ainda não existe. */
const resumoCache = unstable_cache(async (chave: string) => {
  const [r] = await executar((d) => d.select().from(schema.resumos).where(eq(schema.resumos.chave, chave)).limit(1), 8000, "resumo pronto");
  return r ? { calculadoEm: r.calculadoEm.toISOString(), dados: r.dados as ResumoInicial } : null;
}, ["resumo-pronto"], { revalidate: 60, tags: [TAG_DADOS] });
export async function lerResumoPronto(atalho: AtalhoPronto): Promise<ResumoInicial | null> {
  const r = await lembrar(`resumo:inicial:${atalho}`, () => resumoCache(`inicial:${atalho}`), { ttlMs: 20_000, swr: true, rotulo: "resumo pronto" });
  return r?.dados ?? null;
}
export async function lerVivo(): Promise<{ vendas: number; lucro: number; ultimaMxn: number | null; dia: string; calculadoEm: string } | null> {
  const [r] = await executar((d) => d.select({ dados: schema.resumos.dados }).from(schema.resumos).where(eq(schema.resumos.chave, "vivo:hoje")).limit(1), 8000, "vivo");
  return (r?.dados as { vendas: number; lucro: number; ultimaMxn: number | null; dia: string; calculadoEm: string } | undefined) ?? null;
}

/** O que a inicial pede: pronto quando o período é um atalho pronto com as opções padrão; senão calcula na hora (raro). */
export function ehPedidoPronto(sp: Params): AtalhoPronto | null {
  const um = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const p = (um(sp.p) ?? "marco_zero") as AtalhoPronto;
  if (!(ATALHOS_PRONTOS as readonly string[]).includes(p)) return null;
  if (um(sp.de) || um(sp.ate) || um(sp.hist) === "1" || um(sp.manuais) === "0" || (um(sp.tz) && um(sp.tz) !== TZ)) return null;
  return p;
}
export async function resumoDaInicial(sp: Params): Promise<{ r: ResumoInicial; estado: EstadoPeriodo; origem: "pronto" | "vivo" }> {
  const pronto = ehPedidoPronto(sp);
  if (pronto) {
    const r = await lerResumoPronto(pronto);
    if (r) return { r, estado: lerPeriodo(sp, new Date(r.marcoZero), new Date(r.agora)), origem: "pronto" };
  }
  // ao vivo: período personalizado/opções fora do padrão, ou ainda sem resumo gravado (primeira coleta após o deploy).
  // Pedido 16: UMA conta pesada por vez por instância, pedidos iguais compartilham a mesma conta em andamento e o resultado vale 60 s,
  // para abrir a inicial várias vezes com período personalizado não empilhar consultas no banco.
  const chave = JSON.stringify(Object.keys(sp).sort().map((k) => [k, sp[k]]));
  const hit = vivoCache.get(chave);
  if (hit && Date.now() - hit.quando < 60_000) return hit.p;
  const p = vivoFila.then(() => calcularVivo(sp, pronto), () => calcularVivo(sp, pronto));
  vivoFila = p.then(() => undefined, () => undefined);
  vivoCache.set(chave, { quando: Date.now(), p });
  p.catch(() => vivoCache.delete(chave));
  if (vivoCache.size > 20) for (const [k, v] of vivoCache) if (Date.now() - v.quando > 60_000) vivoCache.delete(k);
  return p;
}
const vivoCache = new Map<string, { quando: number; p: Promise<{ r: ResumoInicial; estado: EstadoPeriodo; origem: "pronto" | "vivo" }> }>();
let vivoFila: Promise<void> = Promise.resolve();

async function calcularVivo(sp: Params, pronto: ReturnType<typeof ehPedidoPronto>): Promise<{ r: ResumoInicial; estado: EstadoPeriodo; origem: "pronto" | "vivo" }> {
  const problemas: string[] = [];
  let estado = lerPeriodo(sp, new Date(MARCO_PADRAO));
  const janela: Periodo = { inicio: new Date(Math.min(estado.periodo.inicio.getTime(), estado.anterior.inicio.getTime())), fim: estado.periodo.fim };
  const entrada = await montarEntradaAmpla(janela, { tz: estado.tz, incluirHistorico: estado.incluirHistorico, incluirManuais: estado.incluirManuais }, problemas);
  estado = lerPeriodo(sp, entrada.opcoes.marcoZero);
  const { extras, problemas: p2 } = await lerExtras(false, entrada); // período fora do padrão: lê, mas não grava o histórico
  if (pronto) void recalcularResumos().catch(() => {}); // deixa pronto para a próxima abertura
  return { r: montarResumo(entrada, estado, extras, [...problemas, ...p2]), estado, origem: "vivo" };
}
export function propsSeletorDe(estado: EstadoPeriodo, podeSalvar: boolean) { return propsSeletor(estado, podeSalvar); }
export { inArray, db };

/** Vendas do período por moeda (país): aprovadas no período e geradas (criadas no período, qualquer status). Duplicadas anuladas já saem na leitura. */
export function vendasPorMoeda(e: Entrada, p: Periodo, incluirHistorico: boolean): { moeda: string; aprovadas: number; geradas: number }[] {
  const dentro = (d: Date | null) => !!d && d >= p.inicio && d < p.fim;
  const m = new Map<string, { aprovadas: number; geradas: number }>();
  for (const v of e.vendas) {
    if (!incluirHistorico && v.historico) continue;
    const q = v.quantidade ?? 1; const x = m.get(v.moeda) ?? { aprovadas: 0, geradas: 0 };
    if (dentro(v.criadaEm)) x.geradas += q;
    if (dentro(v.aprovadaEm) && v.status !== "pendente" && v.status !== "cancelada") x.aprovadas += q;
    if (x.aprovadas || x.geradas) m.set(v.moeda, x);
  }
  return [...m.entries()].map(([moeda, x]) => ({ moeda, ...x })).sort((a, b) => b.aprovadas - a.aprovadas || b.geradas - a.geradas);
}
