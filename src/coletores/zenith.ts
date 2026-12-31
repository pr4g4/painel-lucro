/**
 * Zenith: vendas com hora, reserva, reembolsos e pendentes.
 * Método ainda a confirmar com o Erick (webhook > CSV > extensão). Este módulo normaliza qualquer um deles para `vendas`.
 * Entrada normalizada (`VendaZenithBruta`) é o contrato que o webhook/CSV/extensão precisam preencher.
 */
import { executarColeta, upsertVendas, marcoZeroAtual, taxaDoDia, diaBrasilia, type NovaVenda } from "./base";
import { db, schema } from "@/db";
import { and, eq, gte, inArray, lte, or, sql } from "drizzle-orm";
import { numeroVigente, parametroVigente } from "@/lib/calculo";
import { normalizarMoeda } from "@/lib/moedas";
import { pagadoresCompativeis } from "./zenith-webhook";

export type VendaZenithBruta = {
  id: string;
  status: "aprovada" | "pendente" | "reembolsada" | "chargeback" | "cancelada";
  criadaEm?: string | Date | null;
  aprovadaEm?: string | Date | null;
  reembolsadaEm?: string | Date | null;
  moeda: string; // código ISO de 3 letras (MXN, ARS, COP, BRL…)
  bruto: number;
  deducoesTotais?: number | null; // deduções totais informadas pelo evento, na moeda da venda
  brlEstimado?: number | null; // bruto convertido em BRL, como a Zenith mostra
  liquido?: number | null; // líquido listado pela Zenith (depois de taxas, ANTES de somar a reserva de volta)
  reserva?: number | null; // reserva retida
  reservaLiberadaEm?: string | Date | null;
  taxaPct?: number | null; taxaFixa?: number | null; cambioPct?: number | null; // na MOEDA DA VENDA, se a fonte informar
  produto?: string | null;
  ids?: string[]; // outros identificadores da mesma venda (referência, id do depósito…) para não duplicar entre CSV e webhook
  payload?: unknown;
};

/** Classe de pagamento para as regras de taxa e de prazo da Zenith (mesma regra do SQL do caixa). */
export function classeVenda(moeda: string, metodo: string): "spei" | "oxxo" | "cbu" | "cartao" | "outros" {
  const m = metodo.toLowerCase();
  if (m.includes("oxxo")) return "oxxo";
  if (moeda === "ARS" || /cbu|bank_transfer/.test(m)) return "cbu";
  if (/spei|clabe/.test(m)) return "spei";
  if (/card|tarjeta|credit|debit/.test(m)) return "cartao";
  return "outros";
}
/** Parâmetro da classe (`<chave>_<classe>`) com vigência na data; sem ele, o genérico `<chave>`. */
export function numeroClasse(params: Parameters<typeof numeroVigente>[0], chave: string, classe: string, quando: Date, padrao?: number): number {
  return parametroVigente(params, `${chave}_${classe}`, quando) ? numeroVigente(params, `${chave}_${classe}`, quando) : numeroVigente(params, chave, quando, padrao);
}

const d = (x: string | Date | null | undefined) => (x == null ? null : x instanceof Date ? x : new Date(x));

/** Normaliza para a linha de `vendas`, recompondo deduções com os parâmetros vigentes quando a fonte não as detalha. */
export async function normalizarVenda(v: VendaZenithBruta, fonte = "zenith"): Promise<NovaVenda> {
  const marco = await marcoZeroAtual();
  const params = (await db.select().from(schema.parametros)).map((p) => ({ chave: p.chave, valor: p.valor, vigenciaInicio: p.vigenciaInicio, vigenciaFim: p.vigenciaFim }));
  const ref = d(v.aprovadaEm) ?? d(v.criadaEm) ?? new Date();
  // BRL estimado da fonte (CSV) só vale se a taxa implícita for plausível; senão usa a taxa do dia (pedido 17: MXN com taxa 1322)
  const implicita = v.brlEstimado != null && v.bruto ? taxaPlausivel(v.moeda, v.brlEstimado / v.bruto) : null;
  const taxaCambio = v.moeda === "BRL" ? 1 : implicita != null ? implicita : await taxaMoedaAte(v.moeda, ref);
  if (taxaCambio == null) throw new Error(`Venda ${v.id}: sem câmbio ${v.moeda}→BRL (nenhuma taxa gravada para essa moeda; a venda fica fora da receita até a taxa chegar)`);
  const brutoBrl = v.bruto * taxaCambio;
  // deduções informadas pela fonte vêm na moeda da venda → converte; senão calcula pelos parâmetros vigentes
  // deduções do EVENTO (total informado pela Zenith) valem mais que os parâmetros, desde que plausíveis (1% a 40% do bruto)
  const dedEvento = v.deducoesTotais != null && v.bruto > 0 && v.deducoesTotais >= v.bruto * 0.01 && v.deducoesTotais <= v.bruto * 0.4 ? v.deducoesTotais : null;
  const fixaPar = v.moeda === "BRL" ? numeroVigente(params, "taxa_zenith_fixa_brl", ref) : v.moeda === "MXN" ? numeroVigente(params, "taxa_zenith_fixa_mxn", ref) * taxaCambio : numeroVigente(params, `taxa_zenith_fixa_${v.moeda.toLowerCase()}`, ref, 0) * taxaCambio;
  // regras da Zenith por classe de pagamento (SPEI, OXXO, CBU…): parâmetro `<chave>_<classe>` com vigência manda; sem ele vale o genérico
  const classe = classeVenda(v.moeda, String((v.payload as { metodo?: string; data?: { paymentMethod?: string } } | undefined)?.metodo ?? (v.payload as { data?: { paymentMethod?: string } } | undefined)?.data?.paymentMethod ?? ""));
  const taxaPct = dedEvento != null ? dedEvento * taxaCambio : v.taxaPct != null ? v.taxaPct * taxaCambio : brutoBrl * numeroClasse(params, "taxa_zenith_pct", classe, ref) / 100;
  const taxaFixa = dedEvento != null ? 0 : v.taxaFixa != null ? v.taxaFixa * taxaCambio : fixaPar;
  const cambioPct = dedEvento != null ? 0 : v.cambioPct != null ? v.cambioPct * taxaCambio : brutoBrl * numeroClasse(params, "cambio_zenith_pct", classe, ref) / 100;
  // líquido antes da reserva: bruto − deduções. Se a fonte listou "líquido" já descontada a reserva, a reserva é somada de volta (reserva não é custo).
  const liquidoCalc = brutoBrl - taxaPct - taxaFixa - cambioPct;
  // Reserva retida (não é custo). Se a fonte não informa, usa o parâmetro vigente (% do bruto):
  // conferido com o painel da Zenith: MX$149→114,22, 99→74,21, 199→154,22 = (bruto − 7,99% − 5 − 2%) − 10% do bruto.
  const reserva = v.reserva != null ? v.reserva * taxaCambio : (v.status === "pendente" || v.status === "cancelada" ? 0 : brutoBrl * numeroClasse(params, "reserva_zenith_pct", classe, ref, 10) / 100);
  const liquidoBrl = v.liquido != null ? v.liquido * taxaCambio + (v.reserva != null ? reserva : 0) : liquidoCalc;
  const aprovadaEm = v.status === "pendente" ? null : d(v.aprovadaEm);
  return {
    fonte, idOrigem: v.id, status: v.status, criadaEm: d(v.criadaEm) ?? aprovadaEm, aprovadaEm, reembolsadaEm: d(v.reembolsadaEm),
    produto: v.produto ?? null, moeda: v.moeda, brutoOriginal: String(v.bruto), taxaCambio: String(taxaCambio), brutoBrl: String(brutoBrl),
    taxaPctBrl: String(taxaPct), taxaFixaBrl: String(taxaFixa), cambioPctBrl: String(cambioPct), liquidoBrl: String(liquidoBrl),
    reservaBrl: String(reserva), reservaLiberadaEm: d(v.reservaLiberadaEm), historico: (aprovadaEm ?? ref) < marco,
    payload: { ...(typeof v.payload === "object" && v.payload ? v.payload as Record<string, unknown> : { bruto: v })
      , ids: [...new Set([v.id, ...(v.ids ?? [])].filter(Boolean))], deducoes: dedEvento != null ? "evento" : "parametros", ...(v.moeda !== "MXN" && v.moeda !== "BRL" && v.brlEstimado == null ? { cambioEstimado: true } : {}) },
  };
}

/** Taxa MXN→BRL vigente na data (última PTAX até a data, inclusive fim de semana/feriado); antes da primeira conhecida, usa a mais antiga. */
/** Taxa MOEDA→BRL vigente na data (última até o dia). Sem taxa → null: nunca se usa a de outra moeda. Moeda diferente de MXN/BRL tenta buscar a taxa na hora. */
export async function taxaMoedaAte(moeda: string, quando: Date): Promise<number | null> {
  if (moeda === "BRL") return 1;
  if (moeda === "MXN") { const t = await taxaMxnAte(quando); return t == null ? null : taxaPlausivel("MXN", t); }
  const dia = diaBrasilia(quando);
  const par = `${moeda}BRL`;
  const t = await taxaDoDia(par, dia);
  if (t) return taxaPlausivel(moeda, t.taxa);
  const { garantirTaxaMoeda } = await import("./cambio");
  await garantirTaxaMoeda(moeda, dia);
  const n = await taxaDoDia(par, dia);
  return n ? taxaPlausivel(moeda, n.taxa) : null;
}
/**
 * Faixa plausível de R$ por 1 unidade da moeda (generosa: ±3×). Taxa fora da faixa (unidade errada, moeda trocada, par invertido) NÃO é usada:
 * a venda espera a taxa certa em vez de inflar a receita/pendentes (pedido 16: pendentes em ARS/COP/INR). Moeda fora da tabela passa.
 */
export const FAIXA_BRL_POR_UNIDADE: Record<string, [number, number]> = {
  MXN: [0.1, 0.6], ARS: [0.0008, 0.02], COP: [0.0004, 0.004], CLP: [0.002, 0.02], PEN: [1, 3], INR: [0.02, 0.2], USD: [3, 10], EUR: [4, 12], UYU: [0.05, 0.4], BOB: [0.3, 1.2], PYG: [0.0003, 0.002], CRC: [0.003, 0.03],
};
export function taxaPlausivel(moeda: string, taxa: number): number | null {
  const f = FAIXA_BRL_POR_UNIDADE[moeda.toUpperCase()];
  if (!f) return taxa;
  return taxa >= f[0] && taxa <= f[1] ? taxa : null;
}
export async function taxaMxnAte(quando: Date): Promise<number | null> {
  const dia = diaBrasilia(quando);
  const ate = await taxaDoDia("MXNBRL", dia);
  if (ate) return ate.taxa;
  const [primeira] = await db.select().from(schema.cambio).where(eq(schema.cambio.par, "MXNBRL")).orderBy(schema.cambio.dia).limit(1);
  return primeira ? Number(primeira.taxa) : null;
}

/** Procura uma venda da Zenith por qualquer um dos identificadores (id da venda, referência, id do depósito…). */
export async function acharVendaZenith(candidatos: string[]) {
  const ids = [...new Set(candidatos.filter(Boolean))];
  if (!ids.length) return undefined;
  const [v] = await db.select().from(schema.vendas)
    .where(and(eq(schema.vendas.fonte, "zenith"), or(inArray(schema.vendas.idOrigem, ids), sql`(${schema.vendas.payload} -> 'ids') ?| array[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::text[]`)))
    .limit(1);
  return v;
}

export const JANELA_DEDUP_MIN = 10;

/**
 * Mesmo pagamento chegando por famílias diferentes (deposit.credited ↔ payment.captured/checkout.succeeded) sem id em comum:
 * mesmo valor bruto e moeda, aprovação com até 10 min de diferença e família diferente. Só vale entre aprovadas/pendentes.
 */
export async function acharVendaPorHeuristica(v: { bruto: number; moeda: string; aprovadaEm?: Date | string | null; familia?: string | null; ids?: string[]; id: string; pagador?: string | null; metodo?: string | null }) {
  const quando = v.aprovadaEm ? new Date(v.aprovadaEm) : null;
  if (!quando || !v.bruto) return undefined;
  const ini = new Date(quando.getTime() - JANELA_DEDUP_MIN * 60_000), fim = new Date(quando.getTime() + JANELA_DEDUP_MIN * 60_000);
  const rows = await db.select().from(schema.vendas).where(and(
    eq(schema.vendas.fonte, "zenith"), eq(schema.vendas.moeda, v.moeda), eq(schema.vendas.brutoOriginal, String(v.bruto)),
    inArray(schema.vendas.status, ["aprovada", "pendente"]), gte(schema.vendas.aprovadaEm, ini), lte(schema.vendas.aprovadaEm, fim),
  )).orderBy(schema.vendas.aprovadaEm);
  const minhaFamilia = v.familia ?? "desconhecida";
  // a mais próxima no tempo primeiro: com várias vendas de mesmo valor no mesmo minuto, o par certo é o mais perto
  const ordenadas = rows.map((r) => ({ r, dist: Math.abs((r.aprovadaEm?.getTime() ?? 0) - quando.getTime()) })).sort((a, b) => a.dist - b.dist).map((x) => x.r);
  return ordenadas.find((r) => podeMesclar(r, minhaFamilia, v.id, v.pagador) && mesclaPlausivel(r, quando, v.metodo ?? null, v.moeda, v.pagador ?? null));
}

/** Classe de pagamento de uma venda gravada (método do payload). */
function classeGravada(r: { moeda: string; payload: unknown }): string {
  const pl = (r.payload ?? {}) as { metodo?: string; data?: { paymentMethod?: string; method?: string } };
  return classeVenda(r.moeda, String(pl.metodo ?? pl.data?.paymentMethod ?? pl.data?.method ?? ""));
}
export const JANELA_ESTRITA_MIN = 2;
/**
 * Camada extra da heurística (pedido 13, 21/12: uma venda de 20/12 sumiu por ter sido tomada como duplicada de outra de mesmo valor):
 *  - classes diferentes (OXXO × SPEI/avulsa) são pagamentos diferentes: dinheiro de loja não chega como depósito SPEI;
 *  - sem pagador conhecido dos dois lados, só vale a janela estrita (2 min); a janela larga (10 min) exige pagadores conhecidos e compatíveis.
 */
export function mesclaPlausivel(r: { moeda: string; payload: unknown; aprovadaEm: Date | null }, quando: Date, meuMetodo: string | null, moeda: string, meuPagador: string | null): boolean {
  const minha = classeVenda(moeda, meuMetodo ?? "");
  const dele = classeGravada(r);
  if ((minha === "oxxo") !== (dele === "oxxo")) return false;
  const pagadorDele = ((r.payload ?? {}) as { pagador?: string | null }).pagador ?? null;
  const dist = Math.abs((r.aprovadaEm?.getTime() ?? 0) - quando.getTime());
  if (meuPagador && pagadorDele) return true; // os dois conhecidos (e já checados por podeMesclar): vale a janela larga
  return dist <= JANELA_ESTRITA_MIN * 60_000;
}

/**
 * Regras para tratar duas vendas como o MESMO pagamento (05/11: uma "Entrada avulsa" de MX$ 80 sumiu por ter sido mesclada
 * com outra venda de MX$ 80 dos mesmos minutos):
 *  - famílias diferentes (depósito × pagamento × csv) — a mesma família nunca mescla;
 *  - UM depósito por pagamento: quem já absorveu um evento da minha família não absorve outro;
 *  - pagador conhecido dos dois lados e diferente → são clientes diferentes, não mescla.
 */
export function podeMesclar(r: { idOrigem: string; payload: unknown }, minhaFamilia: string, meuId: string, meuPagador?: string | null): boolean {
  if (r.idOrigem === meuId) return false;
  const pl = (r.payload ?? {}) as { familia?: string; origem?: string; mesclas?: string[]; pagador?: string | null };
  const familiaDele = pl.familia ?? (pl.origem === "csv_conciliacao" ? "csv" : "desconhecida");
  if (familiaDele === minhaFamilia) return false;
  if (Array.isArray(pl.mesclas) && pl.mesclas.includes(minhaFamilia)) return false;
  return pagadoresCompativeis(pl.pagador ?? null, meuPagador ?? null);
}

/** Acrescenta ids alternativos à venda mantida, para que os próximos eventos liguem direto. */
export async function mesclarIds(vendaId: number, ids: string[], de?: { familia?: string | null; pagador?: string | null }) {
  const [r] = await db.select().from(schema.vendas).where(eq(schema.vendas.id, vendaId)).limit(1);
  if (!r) return;
  const pl = (r.payload as Record<string, unknown>) ?? {};
  const atuais = Array.isArray(pl.ids) ? (pl.ids as string[]) : [];
  const novos = [...new Set([...atuais, ...ids.filter(Boolean)])];
  const mesclas = Array.isArray(pl.mesclas) ? (pl.mesclas as string[]) : [];
  const mesclasNovas = de?.familia && de.familia !== pl.familia && !mesclas.includes(de.familia) ? [...mesclas, de.familia] : mesclas;
  const pagador = (pl.pagador as string | undefined) || de?.pagador || undefined;
  if (novos.length !== atuais.length || mesclasNovas.length !== mesclas.length || (pagador && pagador !== pl.pagador)) {
    await db.update(schema.vendas).set({ payload: { ...pl, ids: novos, mesclas: mesclasNovas, ...(pagador ? { pagador } : {}) } }).where(eq(schema.vendas.id, vendaId));
  }
}

/**
 * Varredura de duplicadas já gravadas (mesmo valor, moeda e família diferente dentro de 10 min). Mantém a venda com id da Zenith
 * (a que veio no CSV / tem origem csv_conciliacao, senão a mais antiga) e marca a outra como `cancelada` com observação.
 * Nunca apaga; o evento bruto fica em zenith_eventos. Com `aplicar = false` só lista.
 */
export async function varrerDuplicadas(desde: Date, aplicar: boolean): Promise<{ pares: { mantida: string; anulada: string; bruto: string; aprovadaEm: string | null }[] }> {
  const rows = await db.select().from(schema.vendas).where(and(eq(schema.vendas.fonte, "zenith"), inArray(schema.vendas.status, ["aprovada", "pendente"]), gte(schema.vendas.aprovadaEm, desde))).orderBy(schema.vendas.aprovadaEm);
  const pares: { mantida: string; anulada: string; bruto: string; aprovadaEm: string | null }[] = [];
  const anuladas = new Set<number>();
  for (let i = 0; i < rows.length; i++) {
    const a = rows[i]; if (anuladas.has(a.id) || !a.aprovadaEm) continue;
    for (let j = i + 1; j < rows.length; j++) {
      const b = rows[j]; if (anuladas.has(b.id) || !b.aprovadaEm) continue;
      if (b.aprovadaEm.getTime() - a.aprovadaEm.getTime() > JANELA_DEDUP_MIN * 60_000) break;
      if (b.brutoOriginal !== a.brutoOriginal || b.moeda !== a.moeda) continue;
      const fa = familiaDe(a.payload), fb = familiaDe(b.payload);
      if (fa === fb) continue;
      if (!podeMesclar(a, fb, b.idOrigem, (b.payload as { pagador?: string })?.pagador) || !podeMesclar(b, fa, a.idOrigem, (a.payload as { pagador?: string })?.pagador)) continue;
      // mantém a que tem origem no CSV (id confirmado pela Zenith); senão a que não é depósito; senão a mais antiga
      const manterA = fa === "csv" ? true : fb === "csv" ? false : fa !== "deposito";
      const mantida = manterA ? a : b, anulada = manterA ? b : a;
      anuladas.add(anulada.id);
      pares.push({ mantida: mantida.idOrigem, anulada: anulada.idOrigem, bruto: a.brutoOriginal, aprovadaEm: a.aprovadaEm?.toISOString() ?? null });
      if (aplicar) {
        await db.update(schema.vendas).set({ status: "cancelada", observacao: `duplicada de ${mantida.idOrigem} (mesmo pagamento recebido por outro evento); anulada em ${new Date().toISOString()}` }).where(eq(schema.vendas.id, anulada.id));
        const idsAnulada = ((anulada.payload as { ids?: string[] })?.ids) ?? [anulada.idOrigem];
        await mesclarIds(mantida.id, [anulada.idOrigem, ...idsAnulada], { familia: familiaDe(anulada.payload), pagador: (anulada.payload as { pagador?: string })?.pagador });
      }
    }
  }
  return { pares };
}

function familiaDe(payload: unknown): string {
  const pl = payload as { familia?: string; origem?: string } | null;
  return pl?.familia ?? (pl?.origem === "csv_conciliacao" ? "csv" : "desconhecida");
}

/** Importa um lote (CSV ou lista). Tudo-ou-nada: valida todas as linhas antes; idempotente por (fonte, idOrigem) e pelos ids alternativos. */
export async function importarVendasZenith(lote: VendaZenithBruta[], origem = "zenith") {
  return executarColeta(origem === "zenith" ? "zenith" : origem, async () => {
    const rows: NovaVenda[] = []; const falhas: string[] = [];
    for (const v of lote) {
      try { rows.push(await normalizarVenda(v, "zenith")); }
      catch (e) { falhas.push(`${v.id}: ${e instanceof Error ? e.message.replace(/^Venda [^:]+: /, "") : String(e)}`); }
    }
    if (falhas.length) throw new Error(`${falhas.length} de ${lote.length} linha(s) não puderam ser importadas; nada foi gravado. Primeiras: ${falhas.slice(0, 3).join(" | ")}`);
    // uma venda já conhecida por outro id (ex.: veio pelo webhook com referenceId) é atualizada, não duplicada
    for (const r of rows) {
      const existente = await acharVendaZenith([r.idOrigem, ...(((r.payload as { ids?: string[] })?.ids) ?? [])]);
      if (existente && existente.idOrigem !== r.idOrigem) r.idOrigem = existente.idOrigem;
    }
    const registros = await upsertVendas(rows);
    return { registros };
  });
}

/**
 * CSV nativo da Zenith (Vendas → Conciliação em CSV → Baixar CSV): separador ";", campos entre aspas, decimal com vírgula,
 * data_hora_brt "01/10/2026, 03:37:25" (Brasília), status CAPTURED/PENDING, status_financeiro CONFIRMADO/NAO_CONFIRMADO,
 * retencao = reserva, valor_liquido = líquido já sem a reserva, sem produto.
 */
export function lerCsvConciliacaoZenith(csv: string): VendaZenithBruta[] {
  const linhas = dividirCsv(csv);
  if (linhas.length < 2) return [];
  const cab = linhas[0].map((h) => h.trim().toLowerCase());
  const idx = (n: string) => cab.indexOf(n);
  const col = (r: string[], n: string) => { const i = idx(n); return i >= 0 ? (r[i] ?? "").trim() : ""; };
  const num = (s: string) => { if (!s) return null; const n = Number(s.replace(/\./g, "").replace(",", ".")); return Number.isFinite(n) ? n : null; };
  const out: VendaZenithBruta[] = [];
  for (const r of linhas.slice(1)) {
    const id = col(r, "id_venda"); if (!id) continue;
    const statusRaw = col(r, "status").toUpperCase();
    const statusFin = col(r, "status_financeiro").toUpperCase();
    const status: VendaZenithBruta["status"] = /CAPTUR|PAID|APPROV|CONFIRM/.test(statusRaw) ? "aprovada" : /REFUND|ESTORN|REEMB/.test(statusRaw) ? "reembolsada" : /CHARGE/.test(statusRaw) ? "chargeback" : /CANCEL/.test(statusRaw) ? "cancelada" : "pendente";
    const quando = dataBrt(col(r, "data_hora_brt"));
    const bruto = num(col(r, "valor_bruto")) ?? 0;
    const liquido = num(col(r, "valor_liquido")); const reserva = num(col(r, "retencao"));
    const moeda = normalizarMoeda(col(r, "moeda")) ?? "MXN"; // CSV nativo antigo (sem coluna de moeda) era sempre MX$
    out.push({
      id, status, criadaEm: quando, aprovadaEm: status === "pendente" ? null : quando, moeda, bruto, liquido, reserva,
      produto: null, ids: [col(r, "referencia")].filter(Boolean),
      payload: { origem: "csv_conciliacao", id_venda: id, referencia: col(r, "referencia"), pais: col(r, "pais"), metodo_pagamento: col(r, "metodo_pagamento"), status: statusRaw, status_financeiro: statusFin, taxa_aplicada: col(r, "taxa_aplicada"), deducoes_totais: col(r, "deducoes_totais") },
    });
  }
  return out;
}

/** "01/10/2026, 03:37:25" (Brasília) → Date. */
export function dataBrt(s: string): Date | null {
  const m = s.match(/(\d{2})\/(\d{2})\/(\d{4})[ ,]+(\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  return new Date(`${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}:${m[6] ?? "00"}-03:00`);
}

/** Divide CSV com aspas (campo pode conter ; ou quebra de linha). Separador ; ou , (detectado no cabeçalho). */
export function dividirCsv(texto: string): string[][] {
  const t = texto.replace(/^\uFEFF/, "");
  const primeira = t.split(/\r?\n/)[0] ?? "";
  const sep = (primeira.match(/;/g) ?? []).length >= (primeira.match(/,/g) ?? []).length ? ";" : ",";
  const out: string[][] = []; let linha: string[] = []; let campo = ""; let aspas = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (aspas) {
      if (c === '"') { if (t[i + 1] === '"') { campo += '"'; i++; } else aspas = false; }
      else campo += c;
    } else if (c === '"') aspas = true;
    else if (c === sep) { linha.push(campo); campo = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && t[i + 1] === "\n") i++; linha.push(campo); if (linha.some((x) => x !== "")) out.push(linha); linha = []; campo = ""; }
    else campo += c;
  }
  linha.push(campo); if (linha.some((x) => x !== "")) out.push(linha);
  return out;
}

/**
 * CSV novo da Zenith (botão "Exportar" na tela de vendas): referencia,cliente,email,pais,metodo,moeda,status,valor
 * (valor "MX$ 149,00"; status "Aprovada"/"Pendente"), sem data/hora nem taxas, limitado às 200 vendas mais recentes.
 * Serve só para CONCILIAR status pela referência (não cria venda: sem data não há como lançar receita).
 */
export type LinhaExportZenith = { referencia: string; status: VendaZenithBruta["status"]; valor: number | null; moeda: string; metodo: string; cliente: string; pais: string };

export function ehCsvExportZenith(csv: string): boolean {
  const cab = (dividirCsv(csv)[0] ?? []).map((h) => h.trim().toLowerCase());
  return cab.includes("referencia") && !cab.includes("id_venda") && !cab.some((h) => /data|hora|aprov/.test(h));
}

export function lerCsvExportZenith(csv: string): LinhaExportZenith[] {
  const linhas = dividirCsv(csv);
  if (linhas.length < 2) return [];
  const cab = linhas[0].map((h) => h.trim().toLowerCase());
  const col = (r: string[], n: string) => { const i = cab.indexOf(n); return i >= 0 ? (r[i] ?? "").trim() : ""; };
  const num = (s: string) => { const limpo = s.replace(/[^\d,.-]/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", "."); const n = Number(limpo); return limpo && Number.isFinite(n) ? n : null; };
  const st = (x: string): VendaZenithBruta["status"] => { const s = x.toLowerCase(); return /aprov|pago|paid|captur/.test(s) ? "aprovada" : /reemb|refund|estorn/.test(s) ? "reembolsada" : /charge/.test(s) ? "chargeback" : /cancel/.test(s) ? "cancelada" : "pendente"; };
  const out: LinhaExportZenith[] = [];
  for (const r of linhas.slice(1)) {
    const referencia = col(r, "referencia"); if (!referencia) continue;
    const valorTxt = col(r, "valor");
    out.push({ referencia, status: st(col(r, "status")), valor: num(valorTxt), moeda: normalizarMoeda(col(r, "moeda")) ?? (/^R\$/.test(valorTxt) ? "BRL" : "MXN"), metodo: col(r, "metodo"), cliente: col(r, "cliente"), pais: col(r, "pais") });
  }
  return out;
}

export type ResultadoConciliacao = { total: number; atualizadas: string[]; jaIguais: number; naoEncontradas: string[]; valorDiferente: string[]; limite200: boolean };

/** Concilia status pela referência: pendente → aprovada (e reembolso/chargeback) nas vendas que o painel já tem; lista as que não tem. */
export async function conciliarPorReferencia(linhas: LinhaExportZenith[], agora = new Date()): Promise<ResultadoConciliacao> {
  const r: ResultadoConciliacao = { total: linhas.length, atualizadas: [], jaIguais: 0, naoEncontradas: [], valorDiferente: [], limite200: linhas.length === 200 };
  for (const l of linhas) {
    const v = await acharVendaZenith([l.referencia]);
    if (!v) { r.naoEncontradas.push(l.referencia); continue; }
    if (l.valor != null && Math.abs(Number(v.brutoOriginal) - l.valor) > 0.01) r.valorDiferente.push(`${l.referencia}: painel ${v.moeda} ${Number(v.brutoOriginal)} × CSV ${l.moeda} ${l.valor}`);
    if (v.status === l.status) { r.jaIguais++; continue; }
    // só avançamos status (pendente → aprovada/reembolsada/chargeback; aprovada → reembolsada/chargeback); nunca voltamos para pendente
    const avanca = (v.status === "pendente" && l.status !== "pendente") || (v.status === "aprovada" && (l.status === "reembolsada" || l.status === "chargeback"));
    if (!avanca) { r.jaIguais++; continue; }
    const quando = v.aprovadaEm ?? v.criadaEm ?? agora; // o CSV não traz hora: usa a da criação (pedido) e deixa registrado
    await db.update(schema.vendas).set({
      status: l.status,
      aprovadaEm: l.status === "aprovada" || l.status === "reembolsada" || l.status === "chargeback" ? (v.aprovadaEm ?? quando) : v.aprovadaEm,
      reembolsadaEm: l.status === "reembolsada" || l.status === "chargeback" ? (v.reembolsadaEm ?? agora) : v.reembolsadaEm,
      observacao: `${v.observacao ? `${v.observacao} · ` : ""}status ${v.status} → ${l.status} conciliado por CSV de exportação em ${agora.toISOString()} (sem hora no CSV: usada a do pedido)`,
      payload: { ...((v.payload as Record<string, unknown>) ?? {}), conciliacao_export: { status: l.status, metodo: l.metodo, pais: l.pais, em: agora.toISOString() } },
    }).where(eq(schema.vendas.id, v.id));
    r.atualizadas.push(`${l.referencia} (${v.status} → ${l.status})`);
  }
  return r;
}

/** Detecta o formato pelo cabeçalho: nativo da Zenith (id_venda;…) ou genérico. */
export function lerCsvZenithAuto(csv: string): VendaZenithBruta[] {
  const cab = (dividirCsv(csv)[0] ?? []).map((h) => h.trim().toLowerCase());
  return cab.includes("id_venda") ? lerCsvConciliacaoZenith(csv) : lerCsvZenith(csv);
}

/** CSV exportado da Zenith → VendaZenithBruta[]. Cabeçalhos aceitos (case-insensitive): id, status, data, aprovado_em, reembolsado_em, moeda, bruto, brl_estimado, liquido, reserva, produto. */
export function lerCsvZenith(csv: string): VendaZenithBruta[] {
  const linhas = csv.split(/\r?\n/).filter((l) => l.trim());
  if (linhas.length < 2) return [];
  const sep = linhas[0].includes(";") ? ";" : ",";
  const cab = linhas[0].split(sep).map((h) => h.trim().toLowerCase().replace(/\s+/g, "_"));
  const col = (r: string[], ...nomes: string[]) => { for (const n of nomes) { const i = cab.indexOf(n); if (i >= 0 && r[i] !== undefined && r[i] !== "") return r[i].trim(); } return null; };
  const num = (s: string | null) => (s == null ? null : Number(s.replace(/[^\d,.-]/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", ".")));
  const st = (s: string | null): VendaZenithBruta["status"] => {
    const x = (s ?? "").toLowerCase();
    if (/aprov|pago|paid|complet/.test(x)) return "aprovada";
    if (/reemb|refund|devolv/.test(x)) return "reembolsada";
    if (/charge/.test(x)) return "chargeback";
    if (/cancel/.test(x)) return "cancelada";
    return "pendente";
  };
  return linhas.slice(1).map((l) => {
    const r = l.split(sep);
    const status = st(col(r, "status"));
    return {
      id: col(r, "id", "id_venda", "transacao", "transaction_id") ?? l,
      status,
      criadaEm: col(r, "data", "criado_em", "created_at"),
      aprovadaEm: col(r, "aprovado_em", "aprovada_em", "data_aprovacao", "approved_at") ?? (status === "aprovada" ? col(r, "data", "criado_em") : null),
      reembolsadaEm: col(r, "reembolsado_em", "refunded_at", "data_reembolso"),
      moeda: normalizarMoeda(col(r, "moeda", "currency")) ?? "MXN",
      bruto: num(col(r, "bruto", "valor", "amount", "valor_bruto")) ?? 0,
      brlEstimado: num(col(r, "brl_estimado", "valor_brl", "brl")),
      liquido: num(col(r, "liquido", "líquido", "net", "valor_liquido")),
      reserva: num(col(r, "reserva", "reserve")),
      produto: col(r, "produto", "product"),
      payload: Object.fromEntries(cab.map((c, i) => [c, r[i]])),
    };
  });
}


