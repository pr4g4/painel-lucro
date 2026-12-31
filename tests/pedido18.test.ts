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
