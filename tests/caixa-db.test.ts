import { describe, it, expect, beforeAll } from "vitest";
import { sql } from "drizzle-orm";
import { parametrosPadrao } from "./fixtures";

describe.skipIf(!process.env.DATABASE_URL)("caixa e custos fixos no banco local (pedido 9)", () => {
  let db: typeof import("../src/db").db; let schema: typeof import("../src/db").schema;
  beforeAll(async () => {
    ({ db, schema } = await import("../src/db"));
    await (await import("../src/db/esquema")).verificarEsquema(true); // cria custos_fixos e caixa_registros (0009) sozinho
    await db.execute(sql`truncate vendas, caixa_registros, custos_fixos, lancamentos_manuais restart identity cascade`);
    await db.execute(sql`delete from parametros where chave = 'custos_fixos_semeado'`); // a semente roda de novo neste teste
    await db.execute(sql`delete from categorias where nome = 'ZapData'`);
  });
  const venda = (id: string, aprovada: string, metodo: string, liquido: number, reserva: number, extra = "") => db.execute(sql`insert into vendas (fonte, id_origem, status, criada_em, aprovada_em, moeda, bruto_original, taxa_cambio, bruto_brl, taxa_pct_brl, taxa_fixa_brl, cambio_pct_brl, liquido_brl, reserva_brl, historico, payload, reembolsada_em)
    values ('zenith', ${id}, ${extra || "aprovada"}, ${aprovada}::timestamptz, ${aprovada}::timestamptz, 'MXN', 100, 0.3, ${liquido}, 0, 0, 0, ${liquido}, ${reserva}, false, ${JSON.stringify({ data: { paymentMethod: metodo } })}::jsonb, ${extra ? aprovada : null})`);

  it("lê as vendas agregadas por dia e método, aplica os prazos, soma saque, saldo conferido e fora da Zenith", async () => {
    const { carregarCaixa } = await import("../src/lib/caixa");
    await venda("a", "2026-12-08T15:00:00Z", "SPEI · CLABE fixa", 100, 10);
    await venda("b", "2026-12-10T13:00:00Z", "spei", 50, 5);
    await venda("c", "2026-12-09T15:00:00Z", "OXXO", 40, 4);
    const agora = new Date("2026-12-10T15:00:00Z");
    const params = parametrosPadrao();
    const c1 = await carregarCaixa(agora, params, () => 0.3, 0.3);
    expect(c1!.zenith.disponivel).toBeCloseTo(90, 6); expect(c1!.zenith.retido).toBeCloseTo(100, 6); expect(c1!.zenith.semConferencia).toBe(true);
    expect(c1!.zenith.liberacoes.amanha).toBeCloseTo(81, 6);
    await db.insert(schema.caixaRegistros).values([
      { tipo: "saldo_zenith", data: new Date("2026-12-07T15:00:00Z"), valor: "1000", valor2: "200", moeda: "MXN" },
      { tipo: "saque_zenith", data: new Date("2026-12-09T15:00:00Z"), valor: "50", moeda: "MXN" },
      { tipo: "saldo_fora", data: new Date("2026-12-10T12:00:00Z"), valor: "500", valor2: "250", moeda: "BRL" },
    ]);
    const c2 = (await carregarCaixa(agora, params, () => 0.3, 0.3))!;
    expect(c2.zenith.disponivel).toBeCloseTo(435, 6); // (1000 conferido + 200 em processamento liberado em 09/12 + 300 da venda de 08/12 − 50 sacado) × 0,3 expect(c2.zenith.retido).toBeCloseTo(100, 6);
    expect(c2.fora).toMatchObject({ conta: 500, cartao: 250 }); expect(c2.total).toBeCloseTo(435 + 100 + 750, 6); expect(c2.livre).toBeCloseTo(435 + 750, 6);
    // reembolso depois da conferência tira do disponível
    await db.execute(sql`update vendas set status = 'reembolsada', reembolsada_em = '2026-12-09T20:00:00Z' where id_origem = 'a'`);
    const c3 = (await carregarCaixa(agora, params, () => 0.3, 0.3))!;
    expect(c3.zenith.disponivel).toBeCloseTo(335, 6);
  });

  it("custos fixos: ZapData migra do lançamento manual (pausado) e os demais são cadastrados UMA vez; apagar um não o recria", async () => {
    const { semearCustosFixos } = await import("../src/coletores/basico");
    const [cat] = await db.insert(schema.categorias).values({ nome: "ZapData", linhaDre: "zapdata" }).onConflictDoNothing().returning().then(async (r) => r.length ? r : await db.select().from(schema.categorias).where(sql`nome = 'ZapData'`));
    await db.insert(schema.lancamentosManuais).values({ tipo: "saida", moeda: "BRL", valor: "119", categoriaId: cat.id, descricao: "ZapData mensalidade", frequencia: "mensal", comecaEm: new Date("2026-10-02T03:00:00Z"), ativo: true });
    const feito = await semearCustosFixos(new Date("2026-12-10T15:00:00Z"));
    expect(feito.join(" ")).toMatch(/ZapData migrado/);
    const lista = await db.select().from(schema.custosFixos);
    const por = Object.fromEntries(lista.map((c) => [c.nome, c]));
    expect(por["ZapData"]).toMatchObject({ moeda: "BRL", periodicidade: "mensal", diaCobranca: 2, inicio: "2026-10-02" }); expect(Number(por["ZapData"].valor)).toBe(119);
    expect(Number(por["Claude Max 20x"].valor)).toBe(200); expect(por["Claude Max 20x"].moeda).toBe("USD"); expect(Number(por["Claude Max 5x"].valor)).toBe(100);
    for (const n of ["Cloudflare", "HeyGen", "ElevenLabs"]) expect(Number(por[n].valor)).toBe(0);
    expect(por["Claude Max 20x"].inicio).toBe("2026-12-10");
    const [man] = await db.select().from(schema.lancamentosManuais); expect(man.ativo).toBe(false); // não conta duas vezes
    expect(await semearCustosFixos()).toEqual([]); // segunda vez: nada
    await db.execute(sql`delete from custos_fixos where nome = 'HeyGen'`);
    await semearCustosFixos(); expect((await db.select().from(schema.custosFixos)).some((c) => c.nome === "HeyGen")).toBe(false);
  });

  it("importação por colagem: antecipações e saques; linha repetida não duplica; linha inválida não grava nada", async () => {
    const { lerLinhasCaixa, gravarHistoricoCaixa } = await import("../src/lib/caixa-import");
    await db.execute(sql`delete from caixa_registros`);
    const ant = lerLinhasCaixa("2026-12-04 15:43; 3.100,50; 62\n# comentário\n01/12/2026 17:33; 16100,00; 320,5");
    const saq = lerLinhasCaixa("2026-12-08 00:49; 13.900,00; 3.800,25");
    expect(ant).toHaveLength(2); expect(ant[0].data.toISOString()).toBe("2026-12-04T18:43:00.000Z"); expect(ant[1].a).toBe(16100);
    expect(await gravarHistoricoCaixa("antecipacao", ant)).toEqual({ novas: 2, repetidas: 0 });
    expect(await gravarHistoricoCaixa("saque_zenith", saq)).toEqual({ novas: 1, repetidas: 0 });
    expect(await gravarHistoricoCaixa("antecipacao", ant)).toEqual({ novas: 0, repetidas: 2 });
    const r = await db.select().from(schema.caixaRegistros);
    expect(r).toHaveLength(3); expect(r.find((x) => x.tipo === "saque_zenith")).toMatchObject({ valor: "13900.00", valor2: "3800.25", moeda: "MXN" });
    expect(() => lerLinhasCaixa("2026-12-04 15:43; 3100")).toThrow(/linha 1/); expect(() => lerLinhasCaixa("ontem; 1; 2")).toThrow(/data inválida/);
  });
});
