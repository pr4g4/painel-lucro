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
    const novDia = await db.execute(sql`select to_char(aprovada_em at time zone 'America/Sao_Paulo', 'YYYY-MM-DD') as dia, count(*)::int as qtd, round(sum(bruto_original::numeric),2)::float as bruto_mxn from vendas where fonte = 'zenith' and moeda = 'MXN' and status in ('aprovada','reembolsada','chargeback') and aprovada_em >= '2026-11-01T03:00:00Z' and aprovada_em < '2026-12-01T03:00:00Z' group by 1 order by 1`) as unknown as unknown[];
    // pedido 19: tipos de ação que a Meta devolveu para a campanha 03 nos últimos 7 dias (para achar qual é a compra)
    const acoes = await db.execute(sql`select a->>'action_type' as tipo, round(sum((a->>'value')::numeric),0)::float as total from lancamentos l, jsonb_array_elements(case when jsonb_typeof(l.payload->'actions') = 'array' then l.payload->'actions' else '[]'::jsonb end) a where l.fonte = 'meta' and l.instante >= now() - interval '7 days' and l.descricao ilike '%CAMP%03%' group by 1 order by 2 desc`) as unknown as unknown[];
    return NextResponse.json({ ok: true, regiao, acoesCampanha03_7dias: acoes, pingMs, vendasZenithPorMesStatus: vendasMes, vendasAprovadasPorDiaNov: novDia, pendentesPorMoeda: pend, migracao0012: { coluna: col.length > 0, indices: idx.map((r) => r.indexname).sort(), completa: col.length > 0 && idx.length === 4 }, tabelasSemRls: rls[0]?.sem_rls ?? null });
  } catch (e) { return NextResponse.json({ ok: false, regiao, erro: String(e) }, { status: 500 }); }
}
