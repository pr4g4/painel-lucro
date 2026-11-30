import { describe, it, expect, beforeAll } from "vitest";
import { sql } from "drizzle-orm";
import { extrairNumeroWhatsapp, linhasParaLancamentos } from "../src/coletores/meta";
import { somarPorNumero, nivelAtendimento } from "../src/lib/atendimentos";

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
    if (h < 3) return; // perto da meia-noite UTC a linha da hora anterior cai no dia anterior de Brasília: o resto do teste não vale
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
