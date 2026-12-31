import { NextResponse } from "next/server";
import { db } from "@/db";
import { sql } from "drizzle-orm";
export const preferredRegion = "iad1"; // junto do banco (us-east-1): pedido 13
export const dynamic = "force-dynamic";
/** Saúde + diagnóstico sem segredo (pedido 14): região real onde a função roda, tempo de ida e volta ao banco e se a migração 0012 está aplicada. */
export async function GET() {
  const regiao = process.env.VERCEL_REGION ?? null;
  try {
    const t0 = Date.now(); await db.execute(sql`select 1`); const pingMs = Date.now() - t0;
    const idx = await db.execute(sql`select indexname from pg_indexes where indexname in ('vendas_zenith_aprovada','avisos_criado','avisos_abertos','caixa_registros_data')`) as unknown as { indexname: string }[];
    const col = await db.execute(sql`select 1 from information_schema.columns where table_name = 'vendas' and column_name = 'classe_pagto'`) as unknown as unknown[];
    const rls = await db.execute(sql`select count(*) filter (where not rowsecurity)::int as sem_rls from pg_tables where schemaname = 'public'`) as unknown as { sem_rls: number }[];
    // pedido 16: pendentes por moeda (qtd, bruto, taxa → BRL mín/máx/média, valor em R$) para achar conversão errada sem abrir o banco
    const pend = await db.execute(sql`select moeda, count(*)::int as qtd, round(sum(bruto_original::numeric),2)::float as bruto, round(min(taxa_cambio::numeric),6)::float as taxa_min, round(max(taxa_cambio::numeric),6)::float as taxa_max, round(sum(liquido_brl::numeric),2)::float as liquido_brl from vendas where fonte = 'zenith' and status = 'pendente' and criada_em >= now() - interval '35 days' group by moeda order by 6 desc`) as unknown as unknown[];
    // pedido 17: vendas por mês/status (Zenith) e diagnóstico de anúncios (Meta) para achar sobra/duplicidade
    const vendasMes = await db.execute(sql`select to_char(aprovada_em at time zone 'America/Sao_Paulo', 'YYYY-MM') as mes, status, count(*)::int as qtd, round(sum(bruto_original::numeric),2)::float as bruto_mxn from vendas where fonte = 'zenith' and aprovada_em is not null and moeda = 'MXN' group by 1, 2 order by 1, 2`) as unknown as unknown[];
    const adsDia = await db.execute(sql`select to_char(instante at time zone 'America/Sao_Paulo', 'YYYY-MM-DD') as dia, split_part(chave_natural, '|', 2) as conta, granularidade, count(*)::int as linhas, count(distinct instante)::int as instantes, round(sum(valor_brl::numeric),2)::float as brl from lancamentos where fonte = 'meta' and tipo = 'gasto_anuncio' and instante >= '2026-11-13T00:00:00Z' and instante < '2026-11-19T00:00:00Z' group by 1, 2, 3 order by 1, 2, 3`) as unknown as unknown[];
    const adsCamp = await db.execute(sql`select to_char(instante at time zone 'America/Sao_Paulo', 'YYYY-MM-DD') as dia, split_part(chave_natural, '|', 2) as conta, split_part(chave_natural, '|', 3) as campanha, max(descricao) as nome, granularidade, count(*)::int as linhas, round(sum(valor_brl::numeric),2)::float as brl from lancamentos where fonte = 'meta' and tipo = 'gasto_anuncio' and instante >= '2026-11-14T00:00:00Z' and instante < '2026-11-18T00:00:00Z' group by 1, 2, 3, 5 having sum(valor_brl::numeric) > 0 order by 1, 2, 7 desc limit 150`) as unknown as unknown[];
    const adsDiverge = await db.execute(sql`select dia, conta, round(sum(brl) filter (where granularidade = 'hora')::numeric,2)::float as por_hora, round(sum(brl) filter (where granularidade = 'dia')::numeric,2)::float as por_dia from (select to_char(instante at time zone 'America/Sao_Paulo', 'YYYY-MM-DD') as dia, split_part(chave_natural, '|', 2) as conta, granularidade, valor_brl::numeric as brl from lancamentos where fonte = 'meta' and tipo = 'gasto_anuncio') x group by 1, 2 having count(distinct granularidade) > 1 order by 1 desc limit 60`) as unknown as unknown[];
    return NextResponse.json({ ok: true, regiao, pingMs, vendasZenithPorMesStatus: vendasMes, anunciosPorDiaContaGranularidade_13a18nov: adsDia, anunciosPorCampanha_14a17nov: adsCamp, diasComHoraEDia: adsDiverge, pendentesPorMoeda: pend, migracao0012: { coluna: col.length > 0, indices: idx.map((r) => r.indexname).sort(), completa: col.length > 0 && idx.length === 4 }, tabelasSemRls: rls[0]?.sem_rls ?? null });
  } catch (e) { return NextResponse.json({ ok: false, regiao, erro: String(e) }, { status: 500 }); }
}
