import { describe, it, expect, vi, afterEach } from "vitest";
import { calcularDRE, type Entrada } from "../src/lib/calculo";
import { faixaMeses, metaDoDia } from "../src/lib/faixa";
import { zapDataFluxo } from "../src/alertas/provedores";
import { textoNoite, textoManha, diasDeAnuncio, brl, type DadosResumo } from "../src/alertas/resumo-diario";
import { mascararUrl, lerFones } from "../src/lib/config-segura";
import { brt, MARCO_ZERO, TZ, parametrosPadrao, vendaZenithPorLiquido, metaLanc, opcoes } from "./fixtures";
import type { ResumoInicial } from "../src/lib/resumos";

const perto = (a: number, b: number, tol = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(tol);
const P = (a: string, b: string) => ({ inicio: brt(a), fim: brt(b) });

describe("Gelatinas: outro negócio fora do lucro (B7)", () => {
  it("campanha de outro negócio não entra em anúncios nem no lucro; aparece em investidoOutros com imposto", () => {
    const e: Entrada = { periodo: P("2026-12-10T00:00", "2026-12-11T00:00"), parametros: parametrosPadrao(), vendas: [vendaZenithPorLiquido(1000, brt("2026-12-10T12:00"))], manuais: [],
      lancamentos: [metaLanc({ instante: brt("2026-12-10T10:00"), valor: 100 }), { ...metaLanc({ instante: brt("2026-12-10T11:00"), valor: 50, campanha: "GELATINAS | 01" }), outroNegocio: true }], opcoes: opcoes({ marcoZero: MARCO_ZERO }) };
    const t = calcularDRE(e).totais; const f = 1 / (1 - 0.1215);
    perto(t.metaComImposto, 100 * f); perto(t.investidoOutros, 50 * f);
    const sem = calcularDRE({ ...e, lancamentos: [e.lancamentos[0]] }).totais;
    perto(t.lucroLiquido, sem.lucroLiquido); // o investimento em Gelatinas não mexe no lucro das restaurações
  });
});

describe("faixa mês a mês e meta do dia (B1, B2)", () => {
  it("um mês por mês desde o marco zero, duas quinzenas e médias dos últimos dias completos", () => {
    const vendas = [vendaZenithPorLiquido(1000, brt("2026-10-20T12:00")), vendaZenithPorLiquido(2000, brt("2026-11-20T12:00")), vendaZenithPorLiquido(500, brt("2026-12-03T12:00")), vendaZenithPorLiquido(700, brt("2026-12-20T12:00"))];
    const e: Entrada = { periodo: P("2026-10-03T00:00", "2026-12-21T00:00"), parametros: parametrosPadrao(), vendas, lancamentos: [], manuais: [], opcoes: opcoes({ marcoZero: MARCO_ZERO }) };
    const f = faixaMeses(e, brt("2026-12-21T10:00"), TZ);
    expect(f.meses.map((m) => m.rotulo)).toEqual(["out/26", "nov/26", "dez/26"]);
    expect(f.meses[0].vendas).toBe(1); expect(f.meses[1].vendas).toBe(1); expect(f.meses[2].vendas).toBe(2);
    expect(f.meses[2].parcial).toBe(true); expect(f.meses[1].parcial).toBe(false);
    expect(f.quinzenas[0].vendas).toBe(1); expect(f.quinzenas[1].vendas).toBe(1);
    expect(f.media7).not.toBeNull(); expect(f.media15).not.toBeNull();
  });
  it("meta do dia: vendas para pagar = (anúncio + fixos) ÷ líquido médio; faltam e pago", () => {
    const m = metaDoDia({ anunciosComImposto: 300, custosFixos: 100, numVendas: 3 }, { receitaLiquida: 1000, numVendas: 10 });
    expect(m.vendasParaPagar).toBe(4); expect(m.faltam).toBe(1); expect(m.pago).toBe(false);
    expect(metaDoDia({ anunciosComImposto: 300, custosFixos: 100, numVendas: 5 }, { receitaLiquida: 1000, numVendas: 10 }).pago).toBe(true);
    expect(metaDoDia({ anunciosComImposto: 300, custosFixos: 100, numVendas: 0 }, { receitaLiquida: 0, numVendas: 0 }).vendasParaPagar).toBeNull();
  });
});

describe("WhatsApp: webhook do ZapData (A)", () => {
  afterEach(() => vi.restoreAllMocks());
  it("POST JSON com telefone, phone e mensagem para cada número; erro nunca traz a URL", async () => {
    const chamadas: { url: string; corpo: Record<string, string> }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: { body: string }) => { chamadas.push({ url, corpo: JSON.parse(init.body) }); return { ok: true, status: 200, text: async () => "" }; }));
    await zapDataFluxo("https://exemplo.zapdata.test/hook/SEGREDO123", ["5547999990000", "5511988887777"]).enviar("olá");
    expect(chamadas).toHaveLength(2);
    expect(chamadas[0].corpo).toEqual({ telefone: "5547999990000", phone: "5547999990000", mensagem: "olá" });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("fetch failed https://exemplo.zapdata.test/hook/SEGREDO123"); }));
    await expect(zapDataFluxo("https://exemplo.zapdata.test/hook/SEGREDO123", ["5547999990000"]).enviar("x")).rejects.toThrow(/falha de rede/);
    await zapDataFluxo("https://exemplo.zapdata.test/hook/SEGREDO123", ["5547999990000"]).enviar("x").catch((e) => expect(String(e.message)).not.toMatch(/SEGREDO123/));
    vi.unstubAllGlobals();
  });
  it("URL mascarada mostra só o host e o final; telefones só dígitos", () => {
    expect(mascararUrl("https://exemplo.zapdata.test/hook/SEGREDO123")).toBe("exemplo.zapdata.test · ….test".replace("….test", "…O123"));
    expect(lerFones("+55 (47) 99149-8006, 5511988887777")).toEqual(["5547991498006", "5511988887777"]);
  });
  const tot = (o: Record<string, number>) => ({ lucroLiquido: 0, numVendas: 0, anunciosComImposto: 0, receitaLiquida: 0, ia: 0, zapdata: 0, custosFixos: 0, operacao: 0, ...o });
  const r = (totais: Record<string, number>, extra: Partial<ResumoInicial> = {}) => ({ totais: tot(totais), vendasPorMoeda: [{ moeda: "MXN", aprovadas: 10, geradas: 40 }], problemas: [], caixa: null, ...extra }) as unknown as ResumoInicial;
  it("resumo da noite: curto, sem tabela, com lucro, vendas e conversão, anúncio contra empate, mês e caixa", () => {
    const d: DadosResumo = { agora: brt("2026-12-21T22:05"), hoje: r({ lucroLiquido: 300, numVendas: 10, anunciosComImposto: 500, receitaLiquida: 1500, custosFixos: 100 }, { caixa: { livre: 2000, fora: { nivel: "ok", saldo: 1000 } } as never }),
      mes: r({ lucroLiquido: 4200 }), sete: r({ anunciosComImposto: 700 }) };
    const t = textoNoite(d);
    expect(t).toContain(`Lucro do dia: ${brl(300)}`); expect(t).toContain("Vendas: 10 (25% de 40 geradas)");
    expect(t).toMatch(/Anúncio: .* por venda contra empate de/); expect(t).toContain("média"); expect(t).toContain("aguenta 20 dia(s)");
    expect(t).not.toMatch(/\|/); expect(t.split("\n").length).toBeLessThan(10);
    perto(diasDeAnuncio(2000, d.sete) ?? 0, 20);
    expect(textoManha({ ...d, ontem: r({ lucroLiquido: 200, numVendas: 7 }) })).toContain("Fechamento de ontem");
  });
});

describe("parte 2: caminho da venda, sócios, campanhas (B3, B4, B5)", () => {
  it("B3: as barras fecham — bruto menos todos os custos = sobra", async () => {
    const { caminhoDaVenda } = await import("../src/lib/blocos-extra");
    const e: Entrada = { periodo: P("2026-12-10T00:00", "2026-12-11T00:00"), parametros: parametrosPadrao(), vendas: [vendaZenithPorLiquido(1000, brt("2026-12-10T12:00")), vendaZenithPorLiquido(600, brt("2026-12-10T15:00"))], manuais: [],
      lancamentos: [metaLanc({ instante: brt("2026-12-10T10:00"), valor: 200 })], opcoes: opcoes({ marcoZero: MARCO_ZERO }) };
    const c = caminhoDaVenda(calcularDRE(e).totais)!;
    const v = (k: string) => c.find((x) => x.chave === k)!.valor;
    const custos = c.filter((x) => x.tipo === "custo").reduce((t, x) => t + x.valor, 0);
    perto(v("bruto") - custos, v("sobra"), 0.01);
    expect(c.find((x) => x.chave === "reserva")!.tipo).toBe("info");
  });
  it("B4: metade do sacável para cada sócio menos o já retirado; negativo = zero e data de volta", async () => {
    const { blocoSocios, dividirRetiradas } = await import("../src/lib/blocos-extra");
    const ret = dividirRetiradas([{ socio: "erick", brl: 1000 }, { socio: null, brl: 400 }, { socio: "ian", brl: 100 }]);
    expect(ret).toEqual({ erick: 1200, ian: 300 });
    const b = blocoSocios(10000, 2000, ret, null, null, "2026-12-31");
    perto(b.sacavel, 8000); perto(b.podeCada.erick, 2800); perto(b.podeCada.ian, 3700); expect(b.volta).toBeNull();
    const n = blocoSocios(1000, 3000, { erick: 0, ian: 0 }, { antiga: { mxn: 5000, de: "2027-03-31" }, nova: { mxn: 1000, dias: 30 } }, 0.3, "2026-12-31");
    expect(n.podeCada).toEqual({ erick: 0, ian: 0 }); perto(n.volta!.falta, 2000); expect(n.volta!.data).toBe("2027-03-31"); // 30 dias de reserva nova = R$ 300, não cobre
  });
  it("B5: custo por compra, selo contra o empate, subtotal por número do nome; compras da Meta", async () => {
    const { montarCampanhas } = await import("../src/lib/blocos-extra");
    const { comprasDe } = await import("../src/coletores/meta");
    const m = montarCampanhas([
      { campanha: "MX | 9302 | A", gasto: 100, compras: 4, temCompras: true }, { campanha: "(9302) B", gasto: 50, compras: 1, temCompras: true },
      { campanha: "MX | 8699 | C", gasto: 80, compras: 8, temCompras: true }, { campanha: "parada", gasto: 0, compras: 0, temCompras: true },
    ], 40, 1);
    expect(m.campanhas).toHaveLength(3);
    expect(m.campanhas.find((c) => c.campanha === "(9302) B")!.acimaDoEmpate).toBe(true);
    expect(m.campanhas.find((c) => c.campanha === "MX | 8699 | C")!.acimaDoEmpate).toBe(false);
    const n9302 = m.numeros.find((x) => x.numero === "9302")!; perto(n9302.gasto, 150); expect(n9302.compras).toBe(5); perto(n9302.custoPorCompra!, 30);
    expect(comprasDe([{ action_type: "purchase", value: "3" }, { action_type: "omni_purchase", value: "3" }])).toBe(3);
    expect(comprasDe(undefined)).toBe(0);
  });
});

describe("pedido 19: compras da Meta e selo", () => {
  it("compras: omni_purchase manda; sem ele, o maior tipo de compra (sem somar)", async () => {
    const { comprasDe } = await import("../src/coletores/meta");
    expect(comprasDe([{ action_type: "omni_purchase", value: "9" }, { action_type: "purchase", value: "12" }])).toBe(9);
    expect(comprasDe([{ action_type: "purchase", value: "4" }, { action_type: "onsite_conversion.purchase", value: "7" }, { action_type: "offsite_conversion.fb_pixel_purchase", value: "5" }, { action_type: "onsite_conversion.messaging_conversation_started_7d", value: "99" }])).toBe(7);
    expect(comprasDe([{ action_type: "onsite_conversion.messaging_conversation_started_7d", value: "99" }])).toBe(0);
  });
  it("selo: com compra compara o custo; sem compra só passa de 2× o empate; sem dado da Meta não marca", async () => {
    const { selo } = await import("../src/lib/blocos-extra");
    expect(selo(50, 100, 2, 40, true)).toBe(true); expect(selo(30, 60, 2, 40, true)).toBe(false);
    expect(selo(null, 70, 0, 40, true)).toBe(false); expect(selo(null, 90, 0, 40, true)).toBe(true);
    expect(selo(null, 900, 0, 40, false)).toBeNull();
  });
});
