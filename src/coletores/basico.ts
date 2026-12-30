/**
 * Garante os cadastros básicos (parâmetros com valor padrão, frentes, categorias, ZapData recorrente, referência de saldo OpenAI).
 * Idempotente: só insere o que não existe; nunca altera o que já está lá. Roda no início de cada ciclo de coleta,
 * então um deploy que cria parâmetro novo entra em vigor sozinho, sem ninguém abrir /api/seed.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { PARAMETROS_PADRAO } from "@/lib/calculo";

const diaBrt = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
/** Semente dos custos fixos. Idempotente: roda uma vez (parâmetro `custos_fixos_semeado`); depois disso só a tela /parametros altera a lista. */
export async function semearCustosFixos(agora = new Date()): Promise<string[]> {
  const feito: string[] = [];
  const [marca] = await db.select().from(schema.parametros).where(eq(schema.parametros.chave, "custos_fixos_semeado")).limit(1);
  if (marca) return feito;
  const hoje = diaBrt(agora);
  // ZapData: o lançamento manual recorrente vira item da lista (mesmo valor, mesmo início e dia de cobrança) e é pausado para não contar duas vezes
  const [zap] = await db.select().from(schema.lancamentosManuais).where(eq(schema.lancamentosManuais.descricao, "ZapData mensalidade")).limit(1);
  const inicioZap = zap ? diaBrt(zap.comecaEm) : "2026-10-02";
  await db.insert(schema.custosFixos).values({ nome: "ZapData", valor: zap ? String(Number(zap.valor)) : "119", moeda: "BRL", periodicidade: "mensal", diaCobranca: Number(inicioZap.slice(8, 10)), inicio: inicioZap, ativo: true }).onConflictDoNothing();
  if (zap?.ativo) await db.update(schema.lancamentosManuais).set({ ativo: false }).where(eq(schema.lancamentosManuais.id, zap.id));
  feito.push("ZapData migrado para custos fixos");
  // demais: início = hoje (não mexe no lucro passado); o Erick ajusta o início se quiser retroagir
  const dia = Number(hoje.slice(8, 10));
  for (const [nome, valor, moeda] of [["Claude Max 20x", "200", "USD"], ["Claude Max 5x", "100", "USD"], ["Cloudflare", "0", "USD"], ["HeyGen", "0", "USD"], ["ElevenLabs", "0", "USD"]] as const) {
    await db.insert(schema.custosFixos).values({ nome, valor, moeda, periodicidade: "mensal", diaCobranca: dia, inicio: hoje, ativo: true }).onConflictDoNothing();
  }
  await db.insert(schema.parametros).values({ chave: "custos_fixos_semeado", valor: "1", observacao: "Marca interna: a lista de custos fixos já foi semeada (não apagar, senão a semente roda de novo).", vigenciaInicio: new Date("2026-09-01T03:00:00Z") });
  feito.push("custos fixos cadastrados (Claude Max 20x e 5x, Cloudflare, HeyGen, ElevenLabs)");
  return feito;
}

const brt = (s: string) => new Date(`${s}-03:00`); // "2026-12-04T15:43" em Brasília

/**
 * Regras atuais da Zenith ("Minhas taxas", 10/12) por classe de pagamento, com vigência: SPEI e OXXO 5,99% + MX$ 5 (sem câmbio de 2%),
 * reserva 5% (saldo e reserva em D+30); CBU (ARS) 7,99% + ARS 1.400, reserva 10% em D+60. As vendas antigas continuam com as regras
 * antigas (7,99% + 2% + reserva 10%), que reproduzem o que a Zenith creditou. A data em que a regra nova de SPEI/OXXO começou é
 * ASSUMIDA como 10/12/2026: o Erick corrige a vigência em /parametros se foi antes. Uma vez só (marca em parâmetro).
 */
export async function semearTaxasZenith(): Promise<string[]> {
  const [marca] = await db.select().from(schema.parametros).where(eq(schema.parametros.chave, "taxas_zenith_2026_12_semeadas")).limit(1);
  if (marca) return [];
  const spei = brt("2026-12-10T00:00"), cbu = brt("2026-11-01T00:00");
  const linhas: [string, string, Date, string][] = [];
  for (const c of ["spei", "oxxo"]) {
    linhas.push([`taxa_zenith_pct_${c}`, "5.99", spei, `Regra atual da Zenith (Minhas taxas, 10/12/2026) para ${c.toUpperCase()}: 5,99% + MX$ 5. Vigência assumida a partir de 10/12; ajuste se começou antes.`]);
    linhas.push([`cambio_zenith_pct_${c}`, "0", spei, `Na regra atual não há câmbio de 2% por venda (o custo do câmbio do saque é provisionado por venda pelo parâmetro cambio_saque_provisao_pct; mantenha este em 0 para não contar duas vezes).`]);
    linhas.push([`reserva_zenith_pct_${c}`, "5", spei, `Reserva atual de ${c.toUpperCase()}: 5% do bruto, liberada em D+30.`]);
  }
  linhas.push(["taxa_zenith_pct_cbu", "7.99", cbu, "CBU (Argentina): 7,99% + ARS 1.400 (parâmetro taxa_zenith_fixa_ars)."], ["cambio_zenith_pct_cbu", "0", cbu, "Sem câmbio de 2% por venda."],
    ["reserva_zenith_pct_cbu", "10", cbu, "Reserva do CBU: 10% do bruto, liberada em D+60."], ["zenith_reserva_dias_cbu", "60", cbu, "Reserva do CBU liberada em D+60."],
    ["taxa_zenith_fixa_ars", "1400", cbu, "Taxa fixa por venda em pesos argentinos (ARS)."]);
  for (const [chave, valor, vigenciaInicio, observacao] of linhas) await db.insert(schema.parametros).values({ chave, valor, observacao, vigenciaInicio });
  await db.insert(schema.parametros).values({ chave: "taxas_zenith_2026_12_semeadas", valor: "1", observacao: "Marca interna: as taxas por classe já foram semeadas (não apagar).", vigenciaInicio: new Date("2026-09-01T03:00:00Z") });
  return ["taxas da Zenith por classe (SPEI, OXXO, CBU)"];
}

export async function garantirBasico(): Promise<string[]> {
  const feito: string[] = [];
  const inicio = new Date("2026-09-01T03:00:00Z");
  const existentes = new Set((await db.select({ chave: schema.parametros.chave }).from(schema.parametros)).map((p) => p.chave));
  for (const [chave, { valor, observacao }] of Object.entries(PARAMETROS_PADRAO)) {
    if (existentes.has(chave)) continue;
    await db.insert(schema.parametros).values({ chave, valor, observacao, vigenciaInicio: inicio });
    feito.push(`parâmetro ${chave} = ${valor}`);
  }
  for (const f of [{ nome: "Daniela Cruz", regraCampanha: "Dani\\s*Cruz|Daniela", ativa: true, ordem: 0 }, { nome: "Fotos IA MX", regraCampanha: "REST\\.?\\s*FOTO|FOTOS? IA", ativa: true, ordem: 1 }, { nome: "Cenas Ligeras", regraCampanha: "CENAS\\s*LIGERAS", ativa: false, ordem: 2 }, { nome: "Embarazo", regraCampanha: "EMBARAZO", ativa: false, ordem: 3 }])
    await db.insert(schema.frentes).values(f).onConflictDoNothing();
  for (const [nome, linhaDre] of [["ZapData", "zapdata"], ["tráfego pago", "operacao"], ["softwares e aplicativos", "operacao"], ["IA", "ia"], ["contabilidade", "operacao"], ["operação", "operacao"], ["outros", "operacao"]] as const)
    await db.insert(schema.categorias).values({ nome, linhaDre }).onConflictDoNothing();
  // campanhas já gravadas ganham a frente certa pela regra atual (ordem crescente; a primeira que casar vence)
  try {
    const { resolverFrente } = await import("./meta");
    const frentes = await db.select({ id: schema.frentes.id, regraCampanha: schema.frentes.regraCampanha }).from(schema.frentes).orderBy(schema.frentes.ordem);
    const camps = await db.select({ id: schema.campanhas.id, nome: schema.campanhas.nome, frenteId: schema.campanhas.frenteId }).from(schema.campanhas);
    let mudadas = 0;
    for (const c of camps) { const f = await resolverFrente(c.nome, frentes); if (f !== c.frenteId) { await db.update(schema.campanhas).set({ frenteId: f }).where(eq(schema.campanhas.id, c.id)); mudadas++; } }
    if (mudadas) feito.push(`${mudadas} campanha(s) reatribuída(s) de frente`);
  } catch (e) { console.warn("[basico] reatribuição de frentes falhou:", e instanceof Error ? e.message : e); }
  // Custos fixos recorrentes (pedido 9): migra o ZapData (de lançamento manual para a lista) e cadastra os demais UMA vez (marca em parâmetro).
  try { feito.push(...await semearCustosFixos()); } catch (e) { console.warn("[basico] custos fixos:", e instanceof Error ? e.message : e); }
  try { feito.push(...await semearTaxasZenith()); } catch (e) { console.warn("[basico] taxas da Zenith:", e instanceof Error ? e.message : e); }
  const ref = await db.insert(schema.lancamentos).values({ fonte: "openai", tipo: "saldo_ref", chaveNatural: "openai|saldo_ref|2026-10-05T02:48:00.000Z", instante: new Date("2026-10-05T02:48:00.000Z"), granularidade: "minuto", descricao: "OpenAI saldo conferido no painel de Billing: US$ 8.03", valorOriginal: "8.03", moeda: "USD", valorBrl: "0", taxaCambio: "0", historico: false, estimado: false, payload: { origem: "seed" } }).onConflictDoNothing().returning({ id: schema.lancamentos.id });
  if (ref.length) feito.push("referência OpenAI 8,03");
  return feito;
}
