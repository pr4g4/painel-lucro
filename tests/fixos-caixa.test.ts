import { describe, it, expect } from "vitest";
import { calcularDRE, type Entrada } from "../src/lib/calculo";
import { custosFixosNoPeriodo, valorDoDia, cicloMensal, cicloAnual, type CustoFixoCalc } from "../src/lib/calculo/fixos";
import { calcularCaixa, type LinhaVendaCaixa, type RegistroCaixa } from "../src/lib/caixa";
import { financeirosDe } from "../src/lib/calculo/financeiros";
import { brt, MARCO_ZERO, TZ, parametrosPadrao, opcoes, TAXA_USD } from "./fixtures";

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
    expect(c.zenith.ajusteALiberar).toMatchObject({ conferidoMxn: 5800 }); perto(c.zenith.ajusteALiberar!.modeladoMxn, 8000, 1e-6);
  });
  it("vendas depois da conferência entram no retido pelo líquido; liberações depois saem do retido e vão para o disponível", () => {
    const novas: LinhaVendaCaixa[] = [...antes, { dia: "2026-12-11", metodo: "spei", reservaLib: null, liquido: 700, reserva: 100 }]; // líquido sem reserva 600 BRL = 2.000 MX$; reserva 100 BRL = 333,33
    const c = calc([conf], novas, new Date("2026-12-12T15:00:00Z"));
    perto(c.zenith.retidoMxn, 18000 + 2000 + 100 / 0.3, 1e-6); perto(c.zenith.disponivelMxn, 1900, 1e-6);
    // 21/12: a venda de 20/11 (D+30 = 20/12) liberou: fração do conferido = 3000 × 5851,25 ÷ 8000
    const dep = calc([conf], novas, new Date("2026-12-21T15:00:00Z"));
    const lib = 3000 * 5800 / 8000;
    perto(dep.zenith.disponivelMxn, 1900 + lib, 1e-6); perto(dep.zenith.retidoMxn, 18000 + 2000 + 100 / 0.3 - lib, 1e-6);
  });
  it("agenda de liberações só com o que ainda está preso (a reserva antiga cai na data informada, fora dos 7 dias)", () => {
    const c = calc([conf], antes, new Date("2026-12-19T15:00:00Z")); // 20/12 é amanhã
    perto(c.zenith.liberacoes.amanha / 0.3, 3000 * 5800 / 8000, 1e-6); perto(c.zenith.liberacoes.hoje, 0);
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
    perto(dep.zenith.liberacoes.amanha / 0.3, (3000 * 5800 / 8000) * (18000 - 3000) / 18000, 1e-6);
  });
  it("com dois conferidos, o disponível calculado entre eles é comparado com o segundo", () => {
    const c2 = reg({ id: 9, tipo: "saldo_zenith", data: new Date("2026-12-15T15:00:00Z"), valor: 2000, valor2: 18000, moeda: "MXN", aLiberar: 5800, reserva: 12200 });
    const c = calc([conf, c2], antes, new Date("2026-12-16T15:00:00Z"));
    const d = c.zenith.diferencas.find((x) => x.tipo === "disponivel")!;
    perto(d.conferidoBrl, 2000 * 0.3); perto(d.calculadoBrl, 1900 * 0.3); // nada liberou entre 10/12 e 15/12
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
    perto(com.taxasFinanceiras, 62 * 0.3); perto(com.cambioSaque, 13900 * 0.3 - 3800); perto(com.recebidoPix, 3800);
    perto(sem.lucroBruto - com.lucroBruto, 62 * 0.3 + 13900 * 0.3 - 3800);
    // fora do período não entra
    perto(calcularDRE({ ...base, periodo: P("2026-12-09T00:00", "2026-12-10T00:00"), financeiros: f }).totais.taxasFinanceiras, 0);
  });
});
