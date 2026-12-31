/**
 * Blocos extras da inicial (pedido 18, parte 2): B3 caminho de uma venda, B4 retirada dos sócios, B5 campanhas e números (7 dias),
 * B6 pendentes. Tudo calculado na coleta e gravado em `resumos`; a tela só lê. Funções puras + 3 consultas pequenas.
 */
import { sql } from "drizzle-orm";
import { executar } from "@/db";
import { extrairNumeroWhatsapp } from "@/coletores/meta";
import { fatorImpostoMeta, numeroVigente, type Parametro, type CambioFn } from "@/lib/calculo";
import type { ResultadoDRE } from "@/lib/calculo";

type Tot = ResultadoDRE["totais"];
const TZ = "America/Sao_Paulo";

// ---------- B3: para onde vai cada venda ----------
export type PassoCaminho = { chave: string; rotulo: string; valor: number; tipo: "bruto" | "custo" | "info" | "sobra" };
/** Uma venda MÉDIA do período: bruto − taxas − câmbio − saque − anúncio − fixos − outros − imposto = o que sobra. A reserva é só informativa (volta depois). */
export function caminhoDaVenda(t: Tot): PassoCaminho[] | null {
  const n = t.numVendas; if (!(n > 0)) return null;
  const p = (chave: string, rotulo: string, v: number, tipo: PassoCaminho["tipo"] = "custo"): PassoCaminho => ({ chave, rotulo, valor: v / n, tipo });
  return [
    p("bruto", "Valor da venda (bruto)", t.receitaBrutaBrl, "bruto"),
    p("taxa", "Taxa da Zenith", t.taxaZenithPct),
    p("cambio", "Câmbio da Zenith (2%)", t.cambioZenith),
    p("fixa", "Taxa fixa", t.taxaZenithFixa),
    p("saque", "Perda no saque (câmbio e tarifa)", t.cambioSaque),
    p("anuncio", "Anúncio", t.anunciosComImposto),
    p("fixos", "Custos fixos e operação", t.custosFixos + t.zapdata + t.operacao),
    p("outros", "IA, reembolsos e taxas financeiras", t.ia + t.reembolsos + t.taxasFinanceiras - t.entradasManuais),
    p("imposto", "Imposto sobre o lucro", t.impostoLucro),
    p("sobra", "Sobra (lucro líquido)", t.lucroLiquido, "sobra"),
    p("reserva", "Reserva retida (volta depois, não é custo)", t.reservaVendas, "info"),
  ];
}

// ---------- B4: retirada dos sócios ----------
export type SociosBloco = {
  lucroMarco: number; reservaPresa: number; sacavel: number; // desde o marco zero
  retirado: { erick: number; ian: number }; // "os dois" divide ao meio
  podeCada: { erick: number; ian: number }; // metade do sacável − já retirado, nunca negativo
  volta: { data: string | null; falta: number } | null; // sacável negativo: estimativa de quando volta a ser positivo
};
export function dividirRetiradas(rs: { socio: string | null; brl: number }[]): { erick: number; ian: number } {
  let erick = 0, ian = 0;
  for (const r of rs) { if (r.socio === "erick") erick += r.brl; else if (r.socio === "ian") ian += r.brl; else { erick += r.brl / 2; ian += r.brl / 2; } }
  return { erick, ian };
}
export function blocoSocios(lucroMarco: number, reservaPresa: number, retirado: { erick: number; ian: number }, partes: { antiga: { mxn: number; de: string }; nova: { mxn: number; dias: number } } | null | undefined, taxaMxn: number | null, hoje: string): SociosBloco {
  const sacavel = lucroMarco - reservaPresa;
  const metade = Math.max(0, sacavel) / 2;
  const podeCada = { erick: Math.max(0, metade - retirado.erick), ian: Math.max(0, metade - retirado.ian) };
  let volta: SociosBloco["volta"] = null;
  if (sacavel < 0) {
    const falta = -sacavel; let data: string | null = null;
    if (partes && taxaMxn) {
      const novaBrl = partes.nova.mxn * taxaMxn, porDia = novaBrl / Math.max(1, partes.nova.dias);
      if (porDia > 0 && falta <= novaBrl) { const d = new Date(`${hoje}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + Math.ceil(falta / porDia)); data = d.toISOString().slice(0, 10); }
      else if (partes.antiga.de) data = partes.antiga.de;
    }
    volta = { data, falta };
  }
  return { lucroMarco, reservaPresa, sacavel, retirado, podeCada, volta };
}
/** Retiradas de sócio em R$ (única, ativa). Se a coluna `socio` ainda não existe (migração pendente), todas valem "os dois". */
export async function lerRetiradas(cambio: CambioFn): Promise<{ socio: string | null; brl: number }[]> {
  type Linha = { socio?: string | null; moeda: string; valor: number; quando: Date };
  let rows: Linha[];
  try { rows = await executar((d) => d.execute(sql`select socio, moeda, valor::float as valor, comeca_em as quando from lancamentos_manuais where tipo = 'retirada' and ativo and frequencia = 'unica'`), 8000, "retiradas por sócio") as unknown as Linha[]; }
  catch {
    try { rows = await executar((d) => d.execute(sql`select moeda, valor::float as valor, comeca_em as quando from lancamentos_manuais where tipo = 'retirada' and ativo and frequencia = 'unica'`), 8000, "retiradas") as unknown as Linha[]; }
    catch { return []; }
  }
  const out: { socio: string | null; brl: number }[] = [];
  for (const r of rows) {
    const t = r.moeda === "BRL" ? 1 : cambio(r.moeda === "USD" ? "USDBRL" : "MXNBRL", new Date(r.quando));
    if (t != null) out.push({ socio: r.socio ?? null, brl: r.valor * t });
  }
  return out;
}

// ---------- B5: campanhas e números, últimos 7 dias ----------
export type Campanha7d = { temCompras: boolean; campanha: string; numero: string | null; gasto: number; compras: number; custoPorCompra: number | null; acimaDoEmpate: boolean | null };
export type CampanhasBloco = { dias: number; empate: number | null; campanhas: Campanha7d[]; numeros: { numero: string; gasto: number; compras: number; custoPorCompra: number | null; acimaDoEmpate: boolean | null }[]; semCompras: boolean };
/** Selo vermelho (pedido 19): só com compra (custo > empate) ou, sem nenhuma, quando o gasto já passou de 2× o empate — e só se a Meta já devolveu o dado de compras. */
export function selo(custo: number | null, gasto: number, compras: number, empate: number | null, temDado: boolean): boolean | null {
  if (empate == null || !temDado) return null;
  if (compras > 0 && custo != null) return custo > empate;
  return gasto > 2 * empate ? true : false;
}
export function montarCampanhas(linhas: { campanha: string; gasto: number; compras: number; temCompras: boolean }[], empate: number | null, imposto: number): CampanhasBloco {
  const campanhas: Campanha7d[] = linhas.filter((l) => l.gasto > 0).map((l) => {
    const gasto = l.gasto * imposto; const custo = l.temCompras && l.compras > 0 ? gasto / l.compras : null;
    return { temCompras: l.temCompras, campanha: l.campanha, numero: extrairNumeroWhatsapp(l.campanha), gasto, compras: l.compras, custoPorCompra: custo, acimaDoEmpate: selo(custo, gasto, l.compras, empate, l.temCompras) };
  }).sort((a, b) => b.gasto - a.gasto);
  const por = new Map<string, { gasto: number; compras: number; tem: boolean }>();
  for (const c of campanhas) { const k = c.numero ?? "sem número"; const x = por.get(k) ?? { gasto: 0, compras: 0, tem: true }; x.gasto += c.gasto; x.compras += c.compras; x.tem = x.tem && c.temCompras; por.set(k, x); }
  const numeros = [...por.entries()].map(([numero, x]) => { const custo = x.tem && x.compras > 0 ? x.gasto / x.compras : null; return { numero, gasto: x.gasto, compras: x.compras, custoPorCompra: custo, acimaDoEmpate: selo(custo, x.gasto, x.compras, empate, x.tem) }; }).sort((a, b) => b.gasto - a.gasto);
  return { dias: 7, empate, campanhas: campanhas.slice(0, 40), numeros, semCompras: linhas.length > 0 && !linhas.some((l) => l.temCompras) };
}
export async function lerCampanhas7d(agora: Date, params: Parametro[], empate: number | null): Promise<CampanhasBloco> {
  // 7 dias de Brasília (hoje e os 6 anteriores). Compras vêm de meta_compras_dia; "tem dado" = TODO dia com gasto da campanha tem linha de compras
  const hoje = new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(agora);
  const ini = new Date(`${hoje}T00:00:00-03:00`); ini.setUTCDate(ini.getUTCDate() - 6);
  const rows = await executar((d) => d.execute(sql`with g as (
      select conta_id, campanha_id, to_char(instante at time zone 'America/Sao_Paulo', 'YYYY-MM-DD')::date as dia, max(descricao) as campanha, sum(valor_brl)::float as gasto
      from lancamentos where fonte = 'meta' and tipo = 'gasto_anuncio' and instante >= ${ini.toISOString()}::timestamptz and instante <= ${agora.toISOString()}::timestamptz and descricao !~* 'gelatina'
      group by 1, 2, 3 having sum(valor_brl) > 0)
    select max(g.campanha) as campanha, sum(g.gasto)::float as gasto, coalesce(sum(c.compras), 0)::float as compras, bool_and(c.dia is not null) as tem
    from g left join meta_compras_dia c on c.conta_id = g.conta_id and c.campanha_id = g.campanha_id and c.dia = g.dia group by g.conta_id, g.campanha_id`), 12000, "campanhas 7 dias") as unknown as { campanha: string; gasto: number; compras: number; tem: boolean }[];
  const imposto = fatorImpostoMeta(numeroVigente(params, "imposto_meta_pct", agora, 12.15));
  return montarCampanhas(rows.map((r) => ({ campanha: r.campanha, gasto: r.gasto, compras: r.compras, temCompras: !!r.tem })), empate, imposto);
}

// ---------- B6: pendentes ----------
export type PendentesBloco = {
  recuperados: number; naoPagos: number; taxa: number | null; // pendentes dos últimos 8 dias completos que viraram venda × os que expiraram sem pagar
  idade: { hoje: number[]; ontem: number[]; rotulos: string[] }; // pendentes ainda abertos por faixa de idade: <1h, 1–6h, 6–24h, >24h
};
export async function lerPendentes(agora: Date): Promise<PendentesBloco> {
  const hojeIni = new Date(`${new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(agora)}T00:00:00-03:00`);
  const ontemIni = new Date(hojeIni.getTime() - 86_400_000), ini8 = new Date(hojeIni.getTime() - 8 * 86_400_000);
  const [r] = await executar((d) => d.execute(sql`select
      count(*) filter (where aprovada_em is not null and status in ('aprovada','reembolsada','chargeback') and aprovada_em - criada_em > interval '2 minutes')::int as recuperados,
      count(*) filter (where status = 'pendente' and criada_em < ${new Date(agora.getTime() - 72 * 3_600_000).toISOString()}::timestamptz)::int as nao_pagos
    from vendas where fonte = 'zenith' and criada_em >= ${ini8.toISOString()}::timestamptz and criada_em < ${hojeIni.toISOString()}::timestamptz`), 10000, "pendentes: recuperação") as unknown as { recuperados: number; nao_pagos: number }[];
  const ab = await executar((d) => d.execute(sql`select (criada_em >= ${hojeIni.toISOString()}::timestamptz) as hoje,
      count(*) filter (where ${agora.toISOString()}::timestamptz - criada_em < interval '1 hour')::int as a, count(*) filter (where ${agora.toISOString()}::timestamptz - criada_em >= interval '1 hour' and ${agora.toISOString()}::timestamptz - criada_em < interval '6 hours')::int as b,
      count(*) filter (where ${agora.toISOString()}::timestamptz - criada_em >= interval '6 hours' and ${agora.toISOString()}::timestamptz - criada_em < interval '24 hours')::int as c, count(*) filter (where ${agora.toISOString()}::timestamptz - criada_em >= interval '24 hours')::int as d
    from vendas where fonte = 'zenith' and status = 'pendente' and criada_em >= ${ontemIni.toISOString()}::timestamptz group by 1`), 10000, "pendentes: idade") as unknown as { hoje: boolean; a: number; b: number; c: number; d: number }[];
  const faixa = (h: boolean) => { const x = ab.find((y) => y.hoje === h); return x ? [x.a, x.b, x.c, x.d] : [0, 0, 0, 0]; };
  const tot = (r?.recuperados ?? 0) + (r?.nao_pagos ?? 0);
  return { recuperados: r?.recuperados ?? 0, naoPagos: r?.nao_pagos ?? 0, taxa: tot > 0 ? (r.recuperados / tot) * 100 : null, idade: { hoje: faixa(true), ontem: faixa(false), rotulos: ["< 1 h", "1 a 6 h", "6 a 24 h", "> 24 h"] } };
}
