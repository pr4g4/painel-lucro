import { describe, it, expect, beforeAll } from "vitest";
import { sql } from "drizzle-orm";

describe.skipIf(!process.env.DATABASE_URL)("pedido 20: eventos reais da Zenith e compras por dia", () => {
  let db: typeof import("../src/db").db;
  beforeAll(async () => {
    ({ db } = await import("../src/db"));
    await (await import("../src/db/esquema")).verificarEsquema(true);
    await db.execute(sql`truncate vendas, caixa_registros, meta_compras_dia restart identity cascade`);
  });
  it("saque lançado à mão na solicitação não duplica quando chega o payout.paid horas depois; payout.approved não registra", async () => {
    const { aplicarCaixa } = await import("../src/coletores/zenith-caixa");
    await db.execute(sql`insert into caixa_registros (tipo, data, valor, valor2, moeda, observacao) values ('saque_zenith', '2026-12-31T11:59:00Z', 10000.00, 2700.00, 'MXN', 'lançado à mão')`);
    const corpo = { id: "po_1", amount: 1000000, currency: "MXN", status: "paid", paidAt: "2026-12-31T16:30:00Z" };
    expect(await aplicarCaixa("payout.approved", { ...corpo, status: "approved" }, null)).toMatch(/aguardando conclusão/);
    expect(await aplicarCaixa("payout.paid", corpo, null)).toMatch(/nada duplicado/);
    expect(await aplicarCaixa("payout.paid", corpo, null)).toMatch(/nada duplicado/); // reenvio
    const r = await db.execute(sql`select valor2::float as brl, observacao from caixa_registros where tipo = 'saque_zenith'`) as unknown as { brl: number; observacao: string }[];
    expect(r).toHaveLength(1); expect(r[0].brl).toBeCloseTo(2700.00, 2); expect(r[0].observacao).toContain("auto:po_1");
  });
  it("merchant.financial_adjustment.created continua sendo tratado como ajuste", async () => {
    const { interpretarCaixa } = await import("../src/coletores/zenith-caixa");
    expect(interpretarCaixa("merchant.financial_adjustment.created", { id: "a1", amount: 5000, currency: "MXN", description: "antecipação" }, null)).toMatchObject({ tipo: "antecipacao" });
    expect(interpretarCaixa("merchant.financial_adjustment.created", { id: "a2", amount: 5000, currency: "MXN", description: "taxa" }, null)).toMatchObject({ conferir: true });
  });
  it("merchant.retention.released marca a reserva da venda como liberada; sem venda não inventa", async () => {
    const { aplicarRetencao } = await import("../src/coletores/zenith-caixa");
    await db.execute(sql`insert into vendas (fonte, id_origem, status, criada_em, aprovada_em, moeda, bruto_original, taxa_cambio, bruto_brl, taxa_pct_brl, taxa_fixa_brl, cambio_pct_brl, liquido_brl, reserva_brl) values ('zenith', 'sale_9', 'aprovada', now(), now(), 'MXN', 100, 0.3, 30, 0, 0, 0, 27, 2.7)`);
    expect(await aplicarRetencao("merchant.retention.released", { saleId: "sale_9" }, "2026-12-31T12:00:00Z")).toMatch(/marcada como liberada/);
    const r = await db.execute(sql`select reserva_liberada_em from vendas where id_origem = 'sale_9'`) as unknown as { reserva_liberada_em: Date | null }[];
    expect(r[0].reserva_liberada_em).not.toBeNull();
    expect(await aplicarRetencao("merchant.retention.released", { saleId: "nao_existe" }, null)).toMatch(/não encontrada/);
  });
  it("compras por dia: custo e selo só com dado em todos os dias com gasto", async () => {
    const { lerCampanhas7d } = await import("../src/lib/blocos-extra");
    const { parametrosPadrao } = await import("./fixtures");
    await db.execute(sql`truncate lancamentos restart identity cascade`);
    const hoje = new Date("2026-12-31T15:00:00Z");
    const ins = (camp: string, quando: string) => db.execute(sql`insert into lancamentos (fonte, tipo, chave_natural, instante, granularidade, descricao, valor_original, moeda, valor_brl, taxa_cambio, conta_id, campanha_id, historico) values ('meta','gasto_anuncio', ${`k|${camp}|${quando}`}, ${quando}::timestamptz, 'hora', ${`MX | 9302 | ${camp}`}, 100, 'BRL', 100, 1, 'act_1', ${camp}, false)`);
    for (const d of ["2026-12-29", "2026-12-30", "2026-12-31"]) { await ins("c1", `${d}T15:00:00Z`); await ins("c2", `${d}T15:00:00Z`); }
    for (const d of ["2026-12-29", "2026-12-30", "2026-12-31"]) await db.execute(sql`insert into meta_compras_dia (conta_id, campanha_id, dia, compras) values ('act_1','c1', ${d}::date, 2)`);
    await db.execute(sql`insert into meta_compras_dia (conta_id, campanha_id, dia, compras) values ('act_1','c2','2026-12-31'::date, 5)`); // c2: faltam 2 dias
    const b = await lerCampanhas7d(hoje, parametrosPadrao(), 40);
    const c1 = b.campanhas.find((c) => c.campanha.endsWith("c1"))!, c2 = b.campanhas.find((c) => c.campanha.endsWith("c2"))!;
    expect(c1.temCompras).toBe(true); expect(c1.compras).toBe(6); expect(c1.custoPorCompra).not.toBeNull();
    expect(c2.temCompras).toBe(false); expect(c2.custoPorCompra).toBeNull(); expect(c2.acimaDoEmpate).toBeNull();
  });
});
