import { describe, it, expect, beforeAll } from "vitest";
import { sql } from "drizzle-orm";
import { extrairNumeroWhatsapp, linhasParaLancamentos } from "../src/coletores/meta";
import { somarPorNumero, nivelAtendimento, blocoAtendimentos, carregarAtendimentos, type HistoricoAtendimentos } from "../src/lib/atendimentos";

describe("número de WhatsApp no nome da campanha", () => {
  it("padrão novo, antigo, entre parênteses e números conhecidos; ano não conta", () => {
    expect(extrairNumeroWhatsapp("MX | 6699 | CAMP | Fotos IA")).toBe("6699");
    expect(extrairNumeroWhatsapp("N3 6699 - restauração")).toBe("6699");
    expect(extrairNumeroWhatsapp("(9302) - 02 - REST. FOTO - (Filtro FACE) - MAX COMPRAS")).toBe("9302");
    expect(extrairNumeroWhatsapp("Teste 8699 quente")).toBe("8699");
    expect(extrairNumeroWhatsapp("Black Friday 2026 sem número")).toBeNull();
    expect(extrairNumeroWhatsapp("REST. FOTO - TOTAL 14D")).toBeNull();
  });
  it("níveis: amarelo a partir de 45, vermelho em 55", () => {
    expect(nivelAtendimento(44)).toBe("ok"); expect(nivelAtendimento(45)).toBe("aviso"); expect(nivelAtendimento(54)).toBe("aviso"); expect(nivelAtendimento(55)).toBe("alerta"); expect(nivelAtendimento(80)).toBe("alerta");
  });
  it("soma por número; campanha sem número vai para 'semNumero'", () => {
    const r = somarPorNumero([{ nome: "MX | 6699 | a", numero: null, conversas: 20 }, { nome: "N3 6699 b", numero: "6699", conversas: 12.4 }, { nome: "(9302) c", numero: null, conversas: 7 }, { nome: "sem numero", numero: null, conversas: 3 }, { nome: "sem numero 2", numero: "8699", conversas: 5 }]);
    expect(r.porNumero).toEqual({ "6699": 32, "9302": 7, "8699": 5 }); expect(r.semNumero).toBe(3);
  });
  it("a linha da Meta guarda só as ações de mensagem no payload (sem peso extra)", () => {
    const [l] = linhasParaLancamentos([{ campaign_id: "1", campaign_name: "MX | 6699 | x", spend: "10", date_start: "2026-11-30", hourly_stats_aggregated_by_advertiser_time_zone: "10:00:00 - 10:59:59", actions: [{ action_type: "link_click", value: "9" }, { action_type: "onsite_conversion.messaging_conversation_started_7d", value: "4" }] }], "hora", "America/Sao_Paulo", "act_1", new Date("2026-11-30T00:00:00Z"), new Date("2026-10-03T03:00:00Z"));
    expect((l.payload as { actions: { action_type: string }[] }).actions.map((a) => a.action_type)).toEqual(["onsite_conversion.messaging_conversation_started_7d"]);
  });
});

describe.skipIf(!process.env.DATABASE_URL)("atendimentos por número (banco local)", () => {
  let at: typeof import("../src/lib/atendimentos"); let db: typeof import("../src/db").db; let POST: typeof import("../src/app/api/zapdata/contato-novo/route").POST;
  const { NextRequest } = require("next/server") as typeof import("next/server");
  const chamar = (corpo: unknown, segredo?: string) => POST(new NextRequest("http://localhost/api/zapdata/contato-novo", { method: "POST", body: JSON.stringify(corpo), headers: segredo ? { "x-zapdata-secret": segredo } : {} }));
  beforeAll(async () => {
    ({ db } = await import("../src/db")); at = await import("../src/lib/atendimentos");
    await (await import("../src/db/esquema")).verificarEsquema(true); // cria contatos_novos (0007) sozinho
    ({ POST } = await import("../src/app/api/zapdata/contato-novo/route"));
    await db.execute(sql`truncate lancamentos, campanhas, contatos_novos restart identity`);
  });
  const hoje = () => new Date();
  const ins = async (camp: string, nome: string, hora: number, conv: number, acao = "onsite_conversion.messaging_conversation_started_7d") => {
    const quando = new Date(hoje().getTime()); quando.setUTCMinutes(0, 0, 0); quando.setUTCHours(hora);
    await db.execute(sql`insert into lancamentos (fonte, tipo, chave_natural, instante, granularidade, descricao, valor_original, moeda, valor_brl, taxa_cambio, conta_id, campanha_id, historico, estimado, payload)
      values ('meta','gasto_anuncio', ${`m|${camp}|${hora}|${Math.random()}`}, ${quando.toISOString()}::timestamptz, 'hora', ${nome}, 10, 'BRL', 10, 1, 'act_1', ${camp}, false, false, ${JSON.stringify({ actions: [{ action_type: acao, value: String(conv) }, { action_type: "link_click", value: "99" }] })}::jsonb)`);
  };
  it("soma as conversas de hoje por número (várias campanhas, várias horas) e só mostra números com campanha ativa ou conversa", async () => {
    const agora = new Date();
    // as linhas são de "hoje" em Brasília: uso a hora atual e a anterior para ficar dentro do mesmo dia
    const h = agora.getUTCHours();
    await ins("c1", "MX | 6699 | A", h, 20); await ins("c1", "MX | 6699 | A", Math.max(h - 1, 0), 10); await ins("c2", "N3 6699 B", h, 15);
    await ins("c3", "(9302) C", h, 12, "onsite_conversion.total_messaging_connection"); // conta que usa a ação equivalente
    await ins("c4", "campanha sem numero", h, 4);
    await db.execute(sql`insert into campanhas (conta_id, campanha_id, nome, status, numero_whatsapp) values ('act_1','c9','(8699) parada ativa','ACTIVE','8699')`);
    const r = await at.atendimentosHoje(agora);
    if (h < 4) return; // perto da meia-noite de Brasília (03:00 UTC) a linha da hora anterior cai no dia anterior de Brasília: o resto do teste não vale
    expect(r.meta["6699"]).toBe(45); expect(r.meta["9302"]).toBe(12); expect(r.semNumero).toBe(4);
    expect(r.numeros).toEqual(["6699", "8699", "9302"]); // 8699 aparece (campanha ativa) com 0
    expect(r.zapdata).toBeNull();
    expect(at.nivelAtendimento(r.meta["6699"])).toBe("aviso");
  });
  it("webhook do ZapData: desligado sem segredo; com segredo conta contato novo uma vez por dia e a inicial passa a mostrar as duas contagens", async () => {
    delete process.env.ZAPDATA_WEBHOOK_SECRET;
    expect((await chamar({ numero: "6699" }, "x")).status).toBe(503);
    process.env.ZAPDATA_WEBHOOK_SECRET = "seg-zap";
    expect((await chamar({ numero: "6699" }, "errado")).status).toBe(401);
    expect((await chamar({ numero: "12" }, "seg-zap")).status).toBe(400);
    const a = await (await chamar({ numero: "+52 55 1234 6699", contato: "ct1" }, "seg-zap")).json(); expect(a).toMatchObject({ ok: true, contado: true, numero: "6699" });
    const b = await (await chamar({ numero: "6699", contato: "ct1" }, "seg-zap")).json(); expect(b.contado).toBe(false); // mesmo contato no mesmo dia
    await chamar({ numero: "6699", contato: "ct2" }, "seg-zap"); await chamar({ numero: "9302", contato: "ct3" }, "seg-zap");
    const r = await at.atendimentosHoje();
    expect(r.zapdata).toEqual({ "6699": 2, "9302": 1 });
    delete process.env.ZAPDATA_WEBHOOK_SECRET;
  });
});

/** Pedido 8 (01/12): o bloco segue o período; o histórico diário fica guardado. */
describe("bloco por período (puro)", () => {
  const h: HistoricoAtendimentos = {
    dias: {
      "2026-11-30": { meta: { "3583": 48, "6699": 67, "9302": 51 }, semNumero: 2, zapdata: { "3583": 48, "6699": 66, "9302": 47 } },
      "2026-12-01": { meta: { "3583": 30, "6699": 40, "9302": 20 }, semNumero: 0, zapdata: { "3583": 28, "6699": 35 } },
      "2026-12-02": { meta: { "3583": 50, "6699": 20, "9302": 41 }, semNumero: 1, zapdata: { "3583": 52, "6699": 20, "9302": 40 } },
    },
    numerosAtivos: ["3583", "6699", "9302"], zapdataAtivo: true,
  };
  const BRT = (d: string) => new Date(`${d}T03:00:00Z`);
  it("Ontem mostra o TOTAL de ontem por número (os números de 30/11 do Erick), com as duas fontes", () => {
    const agora = new Date("2026-12-01T15:00:00Z");
    const b = blocoAtendimentos(h, { inicio: BRT("2026-11-30"), fim: BRT("2026-12-01") }, agora);
    expect(b.modo).toBe("dia"); expect(b.rotulo).toBe("ontem");
    expect(b.meta).toEqual({ "3583": 48, "6699": 67, "9302": 51 }); expect(b.zapdata).toEqual({ "3583": 48, "6699": 66, "9302": 47 });
    expect(b.numeros).toEqual(["3583", "6699", "9302"]);
    expect(nivelAtendimento(b.meta["6699"])).toBe("alerta"); expect(nivelAtendimento(b.zapdata!["3583"])).toBe("aviso");
  });
  it("Hoje mostra só hoje; hoje sem dados ainda mostra zeros", () => {
    const b = blocoAtendimentos(h, { inicio: BRT("2026-12-01"), fim: new Date("2026-12-01T15:00:00Z") }, new Date("2026-12-01T15:00:00Z"));
    expect(b.modo).toBe("dia"); expect(b.rotulo).toBe("hoje"); expect(b.meta["6699"]).toBe(40); expect(b.zapdata!["9302"] ?? 0).toBe(0);
    const vazio = blocoAtendimentos(h, { inicio: BRT("2026-12-03"), fim: new Date("2026-12-03T10:00:00Z") }, new Date("2026-12-03T10:00:00Z"));
    expect(vazio.meta["6699"] ?? 0).toBe(0); expect(vazio.numeros).toEqual(["3583", "6699", "9302"]);
  });
  it("7 dias: MÉDIA por dia dos dias completos (hoje fica de fora), com total do período e aviso de histórico", () => {
    const agora = new Date("2026-12-03T15:00:00Z"); // hoje = 03/12 (sem dados); completos com dados: 30/11, 01/12, 02/12
    const b = blocoAtendimentos(h, { inicio: BRT("2026-11-27"), fim: agora }, agora);
    expect(b.modo).toBe("media"); expect(b.dias).toBe(3);
    expect(b.totalMeta).toEqual({ "3583": 128, "6699": 127, "9302": 112 });
    expect(b.meta).toEqual({ "3583": 43, "6699": 42, "9302": 37 }); // 128/3, 127/3, 112/3 arredondados
    expect(b.zapdata).toEqual({ "3583": 43, "6699": 40, "9302": 29 }); expect(b.semNumero).toBe(3); expect(b.desde).toBe("2026-11-30");
  });
  it("hoje incluído com outros dias: a média NÃO usa o dia incompleto; só hoje com histórico de 1 dia vira média de 1 dia", () => {
    const agora = new Date("2026-12-02T15:00:00Z");
    const b = blocoAtendimentos(h, { inicio: BRT("2026-11-26"), fim: agora }, agora);
    expect(b.dias).toBe(2); expect(b.meta["3583"]).toBe(39); // (48+30)/2
  });
  it("período antes do histórico: indisponível, sem inventar números", () => {
    const b = blocoAtendimentos(h, { inicio: BRT("2026-11-10"), fim: BRT("2026-11-20") }, new Date("2026-12-01T15:00:00Z"));
    expect(b.indisponivel).toMatch(/sem histórico/); expect(b.numeros).toEqual([]);
  });
});

describe.skipIf(!process.env.DATABASE_URL)("histórico diário gravado (banco local)", () => {
  let db: typeof import("../src/db").db; let schema: typeof import("../src/db").schema;
  beforeAll(async () => {
    ({ db, schema } = await import("../src/db"));
    await (await import("../src/db/esquema")).verificarEsquema(true); // cria atendimentos_dia (0008)
    await db.execute(sql`truncate lancamentos, campanhas, atendimentos_dia, contatos_novos restart identity`);
  });
  const ins = (camp: string, nome: string, quando: string, conv: number) => db.execute(sql`insert into lancamentos (fonte, tipo, chave_natural, instante, granularidade, descricao, valor_original, moeda, valor_brl, taxa_cambio, conta_id, campanha_id, historico, estimado, payload)
    values ('meta','gasto_anuncio', ${`h|${camp}|${quando}`}, ${quando}::timestamptz, 'hora', ${nome}, 10, 'BRL', 10, 1, 'act_1', ${camp}, false, false, ${JSON.stringify({ actions: [{ action_type: "onsite_conversion.messaging_conversation_started_7d", value: String(conv) }] })}::jsonb)`);
  it("grava o total por dia e número; dias que saíram da janela de leitura continuam disponíveis pela tabela", async () => {
    await ins("c1", "MX | 6699 | A", "2026-12-01T15:00:00Z", 30); await ins("c1", "MX | 6699 | A", "2026-12-01T16:00:00Z", 37);
    await ins("c2", "N3 9302 B", "2026-12-01T15:00:00Z", 20);
    await carregarAtendimentos(new Date("2026-12-01T20:00:00Z"), { gravar: true });
    const t = (await db.select().from(schema.atendimentosDia)).map((r) => `${r.dia}|${r.numero}|${r.meta}`).sort();
    expect(t).toEqual(["2026-12-01|6699|67", "2026-12-01|9302|20"]);
    // 7 dias depois, o lançamento já nem é relido (fora da janela de 3 dias), mas o histórico vem da tabela
    await db.execute(sql`truncate lancamentos`);
    const h = await carregarAtendimentos(new Date("2026-12-08T20:00:00Z"), { gravar: true });
    expect(h.dias["2026-12-01"].meta).toEqual({ "6699": 67, "9302": 20 });
    const b = blocoAtendimentos(h, { inicio: new Date("2026-12-01T03:00:00Z"), fim: new Date("2026-12-08T20:00:00Z") }, new Date("2026-12-08T20:00:00Z"));
    expect(b.modo).toBe("media"); expect(b.dias).toBe(7); expect(b.totalMeta).toEqual({ "6699": 67, "9302": 20 }); expect(b.meta["6699"]).toBe(10); // 67/7
  });
  it("regravar o dia não duplica (upsert) e acompanha o crescimento do dia", async () => {
    await ins("c1", "MX | 6699 | A", "2026-12-09T15:00:00Z", 10);
    await carregarAtendimentos(new Date("2026-12-09T18:00:00Z"));
    await ins("c1", "MX | 6699 | A", "2026-12-09T17:00:00Z", 15);
    await carregarAtendimentos(new Date("2026-12-09T20:00:00Z"));
    const r = (await db.select().from(schema.atendimentosDia)).filter((x) => x.dia === "2026-12-09");
    expect(r).toHaveLength(1); expect(r[0].meta).toBe(25);
  });
});
