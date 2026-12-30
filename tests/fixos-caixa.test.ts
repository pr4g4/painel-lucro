import { describe, it, expect } from "vitest";
import { calcularDRE, type Entrada } from "../src/lib/calculo";
import { custosFixosNoPeriodo, valorDoDia, cicloMensal, cicloAnual, datasDeCobranca, cobrancasEmBrl, type CustoFixoCalc } from "../src/lib/calculo/fixos";
import { calcularCaixa, type LinhaVendaCaixa, type RegistroCaixa } from "../src/lib/caixa";
import { financeirosDe, calibrarProvisaoSaque } from "../src/lib/calculo/financeiros";
import { adicionalCartaoPct, calibrarSpreadCartao } from "../src/lib/calculo/parametros";
import { brt, MARCO_ZERO, TZ, parametrosPadrao, opcoes, TAXA_USD, vendaZenithPorLiquido } from "./fixtures";

const P = (a: string, b: string) => ({ inicio: brt(a), fim: brt(b) });
const perto = (a: number, b: number, tol = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(tol);
const fixo = (o: Partial<CustoFixoCalc> & { valor: number }): CustoFixoCalc => ({ id: 1, nome: "x", moeda: "BRL", periodicidade: "mensal", diaCobranca: 10, inicio: "2026-12-10", fim: null, ativo: true, ...o });
const cambioUsd = (taxa: number | null) => (par: string) => (par === "USDBRL" ? taxa : null);

describe("custos fixos: diluição por dia (pedido 9)", () => {
  it("ciclo mensal vai do dia da cobrança ao mesmo dia do mês seguinte; dia 31 em mês curto vira o último dia", () => {
    expect(cicloMensal("2026-12-15", 10)).toEqual({ ini: "2026-12-10", fimExcl: "2027-01-10" });
    expect(cicloMensal("2026-12-05", 10)).toEqual({ ini: "2026-11-10", fimExcl: "2026-12-10" });
    expect(cicloMensal("2027-02-20", 31)).toEqual({ ini: "2027-01-31", fimExcl: "2027-02-28" });
    expect(cicloAnual("2027-03-01", "2026-12-10")).toEqual({ ini: "2026-12-10", fimExcl: "2027-12-10" });
  });
  it("R$ 300/mês, cobrança dia 10: o ciclo inteiro soma 300 e um dia vale 300 ÷ dias do ciclo", () => {
    const c = fixo({ valor: 300 });
    perto(valorDoDia(c, "2026-12-15"), 300 / 31);
    const r = custosFixosNoPeriodo([c], P("2026-12-10T00:00", "2027-01-10T00:00"), TZ, cambioUsd(null), () => 0);
    perto(r[0].brl, 300);
  });
  it("só conta do início ao fim (inclusive) e meio dia vale meio dia", () => {
    const c = fixo({ valor: 310, inicio: "2026-12-12", fim: "2026-12-14" }); // 3 dias de R$ 10
    perto(custosFixosNoPeriodo([c], P("2026-12-10T00:00", "2026-12-20T00:00"), TZ, cambioUsd(null), () => 0)[0].brl, 30);
    perto(custosFixosNoPeriodo([c], P("2026-12-12T00:00", "2026-12-12T12:00"), TZ, cambioUsd(null), () => 0)[0].brl, 5);
  });
  it("US$ 200/mês: câmbio do dia × (1 + IOF 3,5%)", () => {
    const c = fixo({ valor: 200, moeda: "USD" });
    const r = custosFixosNoPeriodo([c], P("2026-12-10T00:00", "2026-12-11T00:00"), TZ, cambioUsd(TAXA_USD), () => 3.5);
    perto(r[0].brl, (200 / 31) * TAXA_USD * 1.035);
    expect(custosFixosNoPeriodo([c], P("2026-12-10T00:00", "2026-12-11T00:00"), TZ, cambioUsd(null), () => 3.5)[0].indisponivel).toMatch(/sem câmbio USD/);
  });
  it("valor 0 é marcado 'preencher valor' e custa zero; pausado não entra; anual dilui por 365 dias", () => {
    const r = custosFixosNoPeriodo([fixo({ valor: 0, nome: "Cloudflare" }), fixo({ valor: 50, nome: "pausado", ativo: false }), fixo({ valor: 365, nome: "anual", periodicidade: "anual", inicio: "2026-12-10" })], P("2026-12-10T00:00", "2026-12-11T00:00"), TZ, cambioUsd(null), () => 0);
    expect(r.find((x) => x.nome === "Cloudflare")).toMatchObject({ semValor: true, brl: 0 });
    expect(r.find((x) => x.nome === "pausado")).toBeUndefined();
    perto(r.find((x) => x.nome === "anual")!.brl, 1);
  });
  it("entra no lucro: custosFixos aparece nos totais e reduz o lucro bruto exatamente nesse valor", () => {
    const base: Entrada = { periodo: P("2026-12-10T00:00", "2026-12-11T00:00"), parametros: parametrosPadrao(), vendas: [], lancamentos: [], manuais: [], opcoes: opcoes({ marcoZero: MARCO_ZERO, cambio: (par) => (par === "USDBRL" ? TAXA_USD : 0.3) }) };
    const sem = calcularDRE(base).totais;
    const com = calcularDRE({ ...base, custosFixos: [fixo({ valor: 310, nome: "A" }), fixo({ valor: 200, moeda: "USD", nome: "B" })] }).totais; // IOF padrão 3,5%
    const esperado = 310 / 31 + (200 / 31) * TAXA_USD * 1.035;
    perto(com.custosFixos, esperado); perto(sem.lucroBruto - com.lucroBruto, esperado); perto(com.custosTotais - sem.custosTotais, esperado);
  });
});

const classes = { spei: 1, oxxo: 2, cbu: 2, cartao: 2, outros: 2 };
const prazos = { repasse: classes, reserva: { spei: 30, oxxo: 30, cbu: 60, cartao: 180, outros: 30 } };
const agora = new Date("2026-12-10T15:00:00Z"); // 10/12 (Brasília)
const linhas: LinhaVendaCaixa[] = [
  { dia: "2026-12-08", metodo: "spei", reservaLib: null, liquido: 100, reserva: 10 }, // livre 90 (rel 09/12), reserva 10 (rel 07/01)
  { dia: "2026-12-10", metodo: "spei", reservaLib: null, liquido: 50, reserva: 5 }, // livre 45 (rel 11/12), reserva 5
  { dia: "2026-12-09", metodo: "oxxo", reservaLib: null, liquido: 40, reserva: 4 }, // livre 36 (rel 11/12), reserva 4
];
const reg = (r: Partial<RegistroCaixa> & Pick<RegistroCaixa, "tipo" | "data" | "valor">): RegistroCaixa => ({ id: 1, valor2: null, moeda: "BRL", observacao: null, ...r });
const taxaMxnEm = () => 0.3;
const caixa = (registros: RegistroCaixa[], reembolsos: { dia: string; liquido: number }[] = [], l = linhas, quando = agora) => calcularCaixa({ linhas: l, reembolsos, registros, prazos, agora: quando, taxaMxn: 0.3, taxaMxnEm });

describe("caixa: livre agora × preso (pedido 9)", () => {
  it("sem conferência: disponível = liberado até hoje; retido = o que ainda não liberou; liberações por data", () => {
    const c = caixa([]);
    perto(c.zenith.disponivel, 90); perto(c.zenith.retido, 10 + 45 + 5 + 36 + 4);
    perto(c.zenith.liberacoes.hoje, 0); perto(c.zenith.liberacoes.amanha, 45 + 36); perto(c.zenith.liberacoes.prox7, 0);
    expect(c.zenith.semConferencia).toBe(true); perto(c.total, 190); perto(c.livre, 90); perto(c.preso, 100);
  });
  it("saque registrado (MX$ debitado) tira do disponível; fora da Zenith (conta + cartão) soma no livre e no total", () => {
    const c = caixa([reg({ tipo: "saque_zenith", data: new Date("2026-12-10T12:00:00Z"), valor: 60, valor2: 16, moeda: "MXN" }), reg({ tipo: "saldo_fora", data: new Date("2026-12-10T12:00:00Z"), valor: 500, valor2: 250 })]);
    perto(c.zenith.disponivel, 90 - 60 * 0.3); expect(c.fora).toMatchObject({ conta: 500, cartao: 250 });
    perto(c.livre, 90 - 18 + 750); perto(c.preso, 100); perto(c.total, 90 - 18 + 100 + 750);
  });
  it("venda com data de liberação da reserva informada usa essa data", () => {
    const c = calcularCaixa({ linhas: [{ dia: "2026-11-01", metodo: "spei", reservaLib: "2026-12-10", liquido: 110, reserva: 10 }], reembolsos: [], registros: [], prazos, agora, taxaMxn: 0.3, taxaMxnEm });
    perto(c.zenith.disponivel, 100 + 10); perto(c.zenith.retido, 0); perto(c.zenith.liberacoes.hoje, 10);
  });
});

/** Pedido 10 (10/12): o retido é ANCORADO no conferido (aqui MX$ 18.000 = 5.800 a liberar + 12.200 de reserva), não nas vendas. */
describe("caixa ancorado no saldo conferido (pedido 10)", () => {
  const D = new Date("2026-12-10T05:10:00Z"); // 10/12 02:10 Brasília
  const conf = reg({ tipo: "saldo_zenith", data: D, valor: 1900, valor2: 18000, moeda: "MXN", aLiberar: 5800, aLiberarAte: "2027-02-01", reserva: 12200, reservaAte: "2027-06-01" });
  // vendas dos últimos 30 dias (todas liberam em D+30): 3.000 MX$ em 20/11 e 5.000 MX$ em 01/12 (reserva zero para facilitar) → modelo 8.000 contra 5.800,00 conferido
  const antes: LinhaVendaCaixa[] = [{ dia: "2026-11-20", metodo: "spei", reservaLib: null, liquido: 900, reserva: 0 }, { dia: "2026-12-01", metodo: "spei", reservaLib: null, liquido: 1500, reserva: 0 }];
  const prazos30 = { repasse: { spei: 30, oxxo: 30, cbu: 30, cartao: 30, outros: 30 }, reserva: { spei: 30, oxxo: 30, cbu: 60, cartao: 180, outros: 30 } };
  const calc = (registros: RegistroCaixa[], l: LinhaVendaCaixa[], quando: Date) => calcularCaixa({ linhas: l, reembolsos: [], registros, prazos: prazos30, agora: quando, taxaMxn: 0.3, taxaMxnEm });
  it("logo depois da conferência o retido = o em processamento conferido (não o das vendas) e o disponível = o conferido", () => {
    const c = calc([conf], antes, new Date("2026-12-10T15:00:00Z"));
    perto(c.zenith.disponivelMxn, 1900, 1e-6); perto(c.zenith.retidoMxn, 18000, 1e-6);
    expect(c.zenith.ajusteALiberar).toMatchObject({ conferidoMxn: 5800 }); perto(c.zenith.ajusteALiberar!.modeladoMxn, 8000, 1e-6); // vendas ainda sem liberar na data (candidatas, da mais antiga para a mais nova)
  });
  it("vendas depois da conferência entram no retido pelo líquido; liberações depois saem do retido e vão para o disponível", () => {
    const novas: LinhaVendaCaixa[] = [...antes, { dia: "2026-12-11", metodo: "spei", reservaLib: null, liquido: 700, reserva: 100 }]; // líquido sem reserva 600 BRL = 2.000 MX$; reserva 100 BRL = 333,33
    const c = calc([conf], novas, new Date("2026-12-12T15:00:00Z"));
    perto(c.zenith.retidoMxn, 18000 + 2000 + 100 / 0.3, 1e-6); perto(c.zenith.disponivelMxn, 1900, 1e-6);
    // 21/12: a venda de 20/11 (D+30 = 20/12) liberou por inteiro: o conferido é composto pelas vendas MAIS ANTIGAS (3.000 de 20/11 + 2.800 de 01/12)
    const dep = calc([conf], novas, new Date("2026-12-21T15:00:00Z"));
    const lib = 3000;
    perto(dep.zenith.disponivelMxn, 1900 + lib, 1e-6); perto(dep.zenith.retidoMxn, 18000 + 2000 + 100 / 0.3 - lib, 1e-6);
  });
  it("agenda de liberações só com o que ainda está preso (a reserva antiga cai na data informada, fora dos 7 dias)", () => {
    const c = calc([conf], antes, new Date("2026-12-19T15:00:00Z")); // 20/12 é amanhã
    perto(c.zenith.liberacoes.amanha / 0.3, 3000, 1e-6); perto(c.zenith.liberacoes.hoje, 0);
    perto(c.zenith.liberacoes.prox7 / 0.3, 0, 1e-6); // 31/12 está a 12 dias
  });
  it("antecipação depois da conferência: o bruto sai do retido (proporcional) e bruto − taxa entra no disponível; saque tira do disponível", () => {
    const ant = reg({ id: 2, tipo: "antecipacao", data: new Date("2026-12-11T15:00:00Z"), valor: 3000, valor2: 60, moeda: "MXN" });
    const saq = reg({ id: 3, tipo: "saque_zenith", data: new Date("2026-12-11T18:00:00Z"), valor: 1000, valor2: 280, moeda: "MXN" });
    const c = calc([conf, ant, saq], antes, new Date("2026-12-12T15:00:00Z"));
    perto(c.zenith.retidoMxn, 18000 - 3000, 1e-6); perto(c.zenith.disponivelMxn, 1900 + 2940 - 1000, 1e-6);
    perto(c.zenith.antecipacoesDepois.bruto, 3000 * 0.3); perto(c.zenith.antecipacoesDepois.taxa, 60 * 0.3);
    // a agenda também encolhe na mesma proporção: (18000 − 3000) ÷ 18000
    const dep = calc([conf, ant], antes, new Date("2026-12-19T15:00:00Z"));
    perto(dep.zenith.liberacoes.amanha / 0.3, 3000 * (18000 - 3000) / 18000, 1e-6);
  });
  it("com dois conferidos, o disponível calculado entre eles é comparado com o segundo", () => {
    const c2 = reg({ id: 9, tipo: "saldo_zenith", data: new Date("2026-12-15T15:00:00Z"), valor: 2000, valor2: 18000, moeda: "MXN", aLiberar: 5800, reserva: 12200 });
    const c = calc([conf, c2], antes, new Date("2026-12-16T15:00:00Z"));
    const d = c.zenith.diferencas.find((x) => x.tipo === "disponivel")!;
    perto(d.conferidoBrl, 2000 * 0.3); perto(d.calculadoBrl, 1900 * 0.3); // nada liberou entre 10/12 e 15/12
  });
});

/** Pedido 12 (12/12): a liberação entre duas conferências é medida e comparada; números fictícios e redondos. */
describe("liberação observada entre duas conferências (pedido 12)", () => {
  const prazos30 = { repasse: { spei: 30, oxxo: 30, cbu: 30, cartao: 30, outros: 30 }, reserva: { spei: 30, oxxo: 30, cbu: 60, cartao: 180, outros: 30 } };
  // 630 BRL líquido por dia (= MX$ 2.100 a 0,30) de 10/11 a 12/12, sem reserva
  const dias: LinhaVendaCaixa[] = [];
  for (let d = new Date("2026-11-10T12:00:00Z"); d <= new Date("2026-12-12T12:00:00Z"); d = new Date(d.getTime() + 86_400_000)) dias.push({ dia: d.toISOString().slice(0, 10), metodo: "spei", reservaLib: null, liquido: 630, reserva: 0 });
  const c1 = reg({ id: 1, tipo: "saldo_zenith", data: new Date("2026-12-10T05:11:00Z"), valor: 1900, valor2: 18100, moeda: "MXN", aLiberar: 5850, reserva: 12250, aLiberarAte: "2027-01-10", reservaAte: "2027-05-23" });
  const c2 = reg({ id: 2, tipo: "saldo_zenith", data: new Date("2026-12-12T22:33:00Z"), valor: 7060, valor2: 18750, moeda: "MXN", aLiberar: 6170, reserva: 12580, aLiberarAte: "2027-01-11", reservaAte: "2027-05-23" });
  const calc = (registros: RegistroCaixa[], quando: Date) => calcularCaixa({ linhas: dias, reembolsos: [], registros, prazos: prazos30, agora: quando, taxaMxn: 0.3, taxaMxnEm });
  it("o conferido é composto pelas vendas mais antigas; entre as duas conferências o painel mede o real e o calculado", () => {
    const c = calc([c1, c2], new Date("2026-12-12T22:33:00Z"));
    const o = c.zenith.liberacaoObservada!;
    perto(o.observadoMxn, 7060 - 1900, 1e-6); // sem saque nem antecipação: o disponível subiu o que foi liberado
    expect(o.dias).toBeGreaterThan(2.7); expect(o.dias).toBeLessThan(2.8);
    perto(o.porDiaMxn, 5160 / o.dias, 1e-6);
    // o modelo antigo (proporcional) dava ~10% disso; o novo parte das vendas mais antigas e chega perto do real
    expect(o.calculadoMxn).toBeGreaterThan(5000); expect(o.calculadoMxn).toBeLessThan(5800);
    expect(o.taxa!).toBeGreaterThan(0.9); expect(o.taxa!).toBeLessThan(1.05);
    // logo depois da conferência nova o painel parte do conferido
    perto(c.zenith.disponivelMxn, 7060, 1e-6); perto(c.zenith.retidoMxn, 18750, 1e-6);
  });
  it("depois da conferência a agenda segue a fila (estimativa) e o retido continua ancorado", () => {
    const c = calc([c1, c2], new Date("2026-12-14T15:00:00Z"));
    expect(c.zenith.disponivelMxn).toBeGreaterThan(7060); // a fila mais antiga continua liberando
    perto(c.zenith.disponivelMxn + c.zenith.retidoMxn, 7060 + 18750, 1e-6); // sem vendas novas, o que sai do retido entra no disponível
    // o 'a liberar' é reabastecido todo dia: a previsão usa o ritmo observado (amanhã = 1 dia; 2 a 7 dias = 6 dias), não a fila que se esgota
    const r = c.zenith.liberacaoObservada!.porDiaMxn;
    expect(c.zenith.ritmo).toMatchObject({ fonte: "observado" }); perto(c.zenith.ritmo.mxnPorDia!, r, 1e-9);
    perto(c.zenith.liberacoes.amanha, r * 0.3, 1e-6); perto(c.zenith.liberacoes.prox7, r * 6 * 0.3, 1e-6);
  });
  it("sem duas conferências, a previsão usa as vendas aprovadas 30 dias antes (D+30) como estimativa", () => {
    const c = calc([c1], new Date("2026-12-14T15:00:00Z")); // amanhã 15/12 = vendas de 15/11 (MX$ 2.100); 2 a 7 dias = 16 a 21/12 (6 × 2.100)
    expect(c.zenith.ritmo).toMatchObject({ fonte: "vendas_d30", mxnPorDia: null });
    perto(c.zenith.liberacoes.amanha, 2100 * 0.3, 1e-6); perto(c.zenith.liberacoes.prox7, 6 * 2100 * 0.3, 1e-6);
  });
  it("com uma conferência só não há comparação", () => {
    expect(calc([c1], new Date("2026-12-12T22:33:00Z")).zenith.liberacaoObservada).toBeNull();
  });
});

describe("custos financeiros: antecipação e câmbio no saque (pedido 10)", () => {
  const cambio03 = () => 0.3;
  it("taxa da antecipação = taxa MX$ × câmbio do dia; câmbio no saque = MX$ × câmbio − R$ recebido; PIX recebido soma o R$", () => {
    const f = financeirosDe([
      { tipo: "antecipacao", data: brt("2026-12-04T15:43"), valor: 3100, valor2: 62, moeda: "MXN" },
      { tipo: "saque_zenith", data: brt("2026-12-08T00:49"), valor: 13900, valor2: 3800, moeda: "MXN" },
    ], cambio03);
    perto(f[0].custoBrl, 62 * 0.3); perto(f[1].custoBrl, 13900 * 0.3 - 3800); perto(f[1].recebidoBrl, 3800);
    const base: Entrada = { periodo: P("2026-12-01T00:00", "2026-12-10T00:00"), parametros: parametrosPadrao(), vendas: [], lancamentos: [], manuais: [], opcoes: opcoes({ marcoZero: MARCO_ZERO, cambio: cambio03 }) };
    const sem = calcularDRE(base).totais, com = calcularDRE({ ...base, financeiros: f }).totais;
    perto(com.taxasFinanceiras, 62 * 0.3); perto(com.cambioSaque, 0); /* sem vendas no período: a perda toda já estaria provisionada nas vendas */ perto(com.recebidoPix, 3800);
    perto(sem.lucroBruto - com.lucroBruto, 62 * 0.3);
    // fora do período não entra
    perto(calcularDRE({ ...base, periodo: P("2026-12-09T00:00", "2026-12-10T00:00"), financeiros: f }).totais.taxasFinanceiras, 0);
  });
});

describe("fora da Zenith como saldo corrente (pedido 11)", () => {
  const T = new Date("2026-12-10T05:11:00Z"); // saldo informado em 10/12 02:11
  const base = reg({ tipo: "saldo_fora", data: T, valor: 0, valor2: 2000 }); // R$ 2.000 de crédito no cartão
  const c = (gastos: { ads: number; fixos: number; recargas: number } | undefined, extra: RegistroCaixa[] = [], limite = 300) =>
    calcularCaixa({ linhas: [], reembolsos: [], registros: [base, ...extra], prazos, agora: new Date("2026-12-10T20:00:00Z"), taxaMxn: 0.3, taxaMxnEm, gastos, limiteCartao: limite });
  it("sem gasto o saldo é o informado; o gasto (anúncios com imposto + fixos + recargas) sai e o R$ dos saques depois entra", () => {
    perto(c(undefined).fora!.saldo, 2000);
    const f = c({ ads: 500, fixos: 100, recargas: 50 }, [reg({ id: 5, tipo: "saque_zenith", data: new Date("2026-12-10T15:00:00Z"), valor: 3000, valor2: 800, moeda: "MXN" }), reg({ id: 6, tipo: "saque_zenith", data: new Date("2026-12-09T15:00:00Z"), valor: 9000, valor2: 2500, moeda: "MXN" })]).fora!;
    perto(f.gastoTotal, 650); perto(f.recebidoSaques, 800); // o saque anterior ao saldo informado não conta
    perto(f.saldo, 2000 - 650 + 800); expect(f.nivel).toBe("ok");
  });
  it("livre agora = disponível da Zenith + saldo corrente (anda com o gasto); total também", () => {
    const sem = c(undefined), com = c({ ads: 700, fixos: 0, recargas: 0 });
    perto(sem.livre - com.livre, 700); perto(com.total - sem.total + 700, 0); perto(com.livre, com.zenith.disponivel + 1300);
  });
  it("abaixo do limite (R$ 300 padrão) = baixo; negativo = cartão provavelmente sem crédito; limite editável", () => {
    expect(c({ ads: 1600, fixos: 0, recargas: 0 }).fora!.nivel).toBe("ok"); // R$ 400 ainda acima do limite de R$ 300
    expect(c({ ads: 1750, fixos: 0, recargas: 0 }).fora!.nivel).toBe("baixo"); // R$ 250
    expect(c({ ads: 2100, fixos: 0, recargas: 0 }).fora!.nivel).toBe("negativo");
    expect(c({ ads: 1000, fixos: 0, recargas: 0 }, [], 1500).fora!.nivel).toBe("baixo");
  });
});

describe("cobranças dos custos fixos (pedido 11)", () => {
  it("cobra no dia da cobrança de cada mês, depois do dia do saldo e até hoje; início e fim valem; anual no aniversário", () => {
    const cf = fixo({ valor: 29, moeda: "USD", diaCobranca: 17, inicio: "2026-10-17" });
    expect(datasDeCobranca(cf, "2026-12-10", "2026-12-17")).toEqual(["2026-12-17"]);
    expect(datasDeCobranca(cf, "2026-12-17", "2027-01-16")).toEqual([]); // o dia do saldo já estava no saldo; a próxima é 17/01
    expect(datasDeCobranca(cf, "2026-12-10", "2027-02-20")).toEqual(["2026-12-17", "2027-01-17", "2027-02-17"]);
    expect(datasDeCobranca({ ...cf, fim: "2027-01-31" }, "2026-12-10", "2027-03-01")).toEqual(["2026-12-17", "2027-01-17"]);
    expect(datasDeCobranca(fixo({ valor: 10, diaCobranca: 31, inicio: "2026-01-01" }), "2027-01-31", "2027-03-31")).toEqual(["2027-02-28", "2027-03-31"]);
    expect(datasDeCobranca(fixo({ valor: 120, periodicidade: "anual", inicio: "2026-12-12" }), "2026-12-10", "2027-12-31")).toEqual(["2026-12-12", "2027-12-12"]);
    expect(datasDeCobranca(fixo({ valor: 0, nome: "sem valor" }), "2026-01-01", "2027-01-01")).toEqual([]);
    expect(datasDeCobranca(fixo({ valor: 5, ativo: false }), "2026-01-01", "2027-01-01")).toEqual([]);
  });
  it("em R$: dólar pelo câmbio do dia da cobrança × (1 + IOF)", () => {
    const r = cobrancasEmBrl([fixo({ valor: 29, moeda: "USD", diaCobranca: 17, inicio: "2026-10-17", nome: "HeyGen" }), fixo({ valor: 119, nome: "ZapData", diaCobranca: 12 })], "2026-12-10", "2026-12-17", cambioUsd(5), () => 3.5);
    perto(r.find((x) => x.nome === "HeyGen")!.brl, 29 * 5 * 1.035); perto(r.find((x) => x.nome === "ZapData")!.brl, 119);
  });
});

describe("pedido 15: câmbio do saque provisionado por venda e spread do cartão", () => {
  const cambio03 = () => 0.3;
  const saque = { tipo: "saque_zenith", data: brt("2026-12-08T00:49"), valor: 10000, valor2: 2850, moeda: "MXN" }; // base R$ 3.000, perda real R$ 150 = 5%
  it("calibra o percentual pelos saques e provisiona nas vendas; o saque só registra a diferença", () => {
    const f = financeirosDe([saque], cambio03);
    perto(calibrarProvisaoSaque(f) ?? -1, 5);
    const v1 = vendaZenithPorLiquido(900, brt("2026-12-05T10:00"));
    const base: Entrada = { periodo: P("2026-12-01T00:00", "2026-12-10T00:00"), parametros: parametrosPadrao(), vendas: [v1], lancamentos: [], manuais: [], financeiros: f, opcoes: opcoes({ marcoZero: MARCO_ZERO, cambio: cambio03 }) };
    const t = calcularDRE(base).totais;
    perto(t.provisaoSaquePct, 5); perto(t.cambioSaqueProvisionado, 45); perto(t.cambioSaqueAjuste, 0); perto(t.cambioSaque, 45);
    // vendas de 3.000 líquidos em outro dia + o saque: provisão 150 no total = perda real, sem contar duas vezes
    const v2 = vendaZenithPorLiquido(2100, brt("2026-12-06T10:00"));
    perto(calcularDRE({ ...base, vendas: [v1, v2] }).totais.cambioSaque, 150);
    // período só do saque (sem vendas): o ajuste é a diferença real − provisionado (zero quando bate)
    perto(calcularDRE({ ...base, periodo: P("2026-12-08T00:00", "2026-12-09T00:00") }).totais.cambioSaque, 0);
    // percentual fixo em /parametros vale no lugar do calibrado
    const fixo = parametrosPadrao().map((p) => (p.chave === "cambio_saque_provisao_pct" ? { ...p, valor: "4" } : p));
    const t4 = calcularDRE({ ...base, parametros: fixo }).totais;
    perto(t4.provisaoSaquePct, 4); perto(t4.cambioSaqueProvisionado, 36); perto(t4.cambioSaqueAjuste, 150 - 120);
  });
  it("spread do cartão: auto calibra pelas cobranças reais contra a PTAX; número digitado vale; entra no custo fixo em dólar", () => {
    const ptax = () => 5.8; // 6,041/5,8 − 1 ≈ 4,16% e 6,026/5,8 − 1 ≈ 3,90%
    const auto = parametrosPadrao().map((p) => (p.chave === "spread_cartao_pct" ? { ...p, valor: "auto" } : p));
    const sp = calibrarSpreadCartao(ptax) ?? -1;
    perto(sp, ((6.041 / 5.8 - 1) + (6.026 / 5.8 - 1)) / 2 * 100, 1e-9);
    perto(adicionalCartaoPct(auto, ptax, new Date("2026-12-20T15:00:00Z")), ((1 + sp / 100) * 1.035 - 1) * 100, 1e-9);
    const manual = parametrosPadrao().map((p) => (p.chave === "spread_cartao_pct" ? { ...p, valor: "2" } : p));
    perto(adicionalCartaoPct(manual, ptax, new Date("2026-12-20T15:00:00Z")), (1.02 * 1.035 - 1) * 100, 1e-9);
    expect(calibrarSpreadCartao(() => null)).toBeNull();
  });
});
