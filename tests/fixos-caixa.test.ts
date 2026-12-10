import { describe, it, expect } from "vitest";
import { calcularDRE, type Entrada } from "../src/lib/calculo";
import { custosFixosNoPeriodo, valorDoDia, cicloMensal, cicloAnual, type CustoFixoCalc } from "../src/lib/calculo/fixos";
import { calcularCaixa, type LinhaVendaCaixa, type RegistroCaixa } from "../src/lib/caixa";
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

const prazos = { spei: 1, oxxo: 2, outros: 2, reservaDias: 30 };
const agora = new Date("2026-12-10T15:00:00Z"); // 10/12 (Brasília)
const linhas: LinhaVendaCaixa[] = [
  { dia: "2026-12-08", metodo: "spei", reservaLib: null, liquido: 100, reserva: 10 }, // livre 90 (rel 09/12), reserva 10 (rel 07/01)
  { dia: "2026-12-10", metodo: "spei", reservaLib: null, liquido: 50, reserva: 5 }, // livre 45 (rel 11/12), reserva 5
  { dia: "2026-12-09", metodo: "oxxo", reservaLib: null, liquido: 40, reserva: 4 }, // livre 36 (rel 11/12), reserva 4
];
const reg = (r: Partial<RegistroCaixa> & Pick<RegistroCaixa, "tipo" | "data" | "valor">): RegistroCaixa => ({ id: 1, valor2: null, moeda: "BRL", observacao: null, ...r });
const taxaMxnEm = () => 0.3;
const caixa = (registros: RegistroCaixa[], reembolsos: { dia: string; liquido: number }[] = []) => calcularCaixa({ linhas, reembolsos, registros, prazos, agora, taxaMxn: 0.3, taxaMxnEm });

describe("caixa: livre agora × preso (pedido 9)", () => {
  it("sem conferência: disponível = liberado até hoje; retido = o que ainda não liberou; liberações por data", () => {
    const c = caixa([]);
    perto(c.zenith.disponivel, 90); perto(c.zenith.retido, 10 + 45 + 5 + 36 + 4);
    perto(c.zenith.liberacoes.hoje, 0); perto(c.zenith.liberacoes.amanha, 45 + 36); perto(c.zenith.liberacoes.prox7, 0);
    expect(c.zenith.semConferencia).toBe(true); perto(c.total, 190); perto(c.livre, 90); perto(c.preso, 100);
  });
  it("saque registrado tira do disponível; fora da Zenith (conta + cartão) soma no livre e no total", () => {
    const c = caixa([reg({ tipo: "saque_zenith", data: new Date("2026-12-10T12:00:00Z"), valor: 20 }), reg({ tipo: "saldo_fora", data: new Date("2026-12-10T12:00:00Z"), valor: 500, valor2: 250 })]);
    perto(c.zenith.disponivel, 70); expect(c.fora).toMatchObject({ conta: 500, cartao: 250 });
    perto(c.livre, 70 + 750); perto(c.preso, 100); perto(c.total, 70 + 100 + 750);
  });
  it("com saldo conferido: parte dele (MXN → BRL na data), soma o que liberou depois, tira saques e reembolsos depois, e mostra a diferença", () => {
    const conf = reg({ tipo: "saldo_zenith", data: new Date("2026-12-07T15:00:00Z"), valor: 1000, valor2: 200, moeda: "MXN" }); // 300 livre + 60 em processamento (BRL)
    const c = caixa([conf, reg({ tipo: "saque_zenith", data: new Date("2026-12-09T15:00:00Z"), valor: 50, moeda: "MXN" })], [{ dia: "2026-12-09", liquido: 7 }]);
    // 300 + liberado depois (90) − saque 50 MX$ × 0,3 = 15 − reembolso 7
    perto(c.zenith.disponivel, 300 + 90 - 15 - 7); perto(c.zenith.saquesDepois, 15);
    expect(c.zenith.semConferencia).toBe(false); expect(c.zenith.base).toMatchObject({ disponivelMxn: 1000, processandoMxn: 200 });
    const dif = c.zenith.diferencas.find((d) => d.tipo === "retido")!; // nada aprovado até 07/12 ainda retido no modelo; conferido tinha 60
    perto(dif.calculadoBrl, 0); perto(dif.conferidoBrl, 60);
  });
  it("com dois conferidos: o disponível calculado entre eles é comparado com o segundo", () => {
    const c1 = reg({ id: 1, tipo: "saldo_zenith", data: new Date("2026-12-07T15:00:00Z"), valor: 1000, valor2: 0, moeda: "MXN" });
    const c2 = reg({ id: 2, tipo: "saldo_zenith", data: new Date("2026-12-10T12:00:00Z"), valor: 1300, valor2: 0, moeda: "MXN" }); // 390 BRL
    const c = caixa([c1, c2]);
    const d = c.zenith.diferencas.find((x) => x.tipo === "disponivel")!;
    perto(d.calculadoBrl, 300 + 90); perto(d.conferidoBrl, 390);
  });
  it("venda com data de liberação da reserva informada usa essa data", () => {
    const c = calcularCaixa({ linhas: [{ dia: "2026-11-01", metodo: "spei", reservaLib: "2026-12-10", liquido: 110, reserva: 10 }], reembolsos: [], registros: [], prazos, agora, taxaMxn: 0.3, taxaMxnEm });
    perto(c.zenith.disponivel, 100 + 10); perto(c.zenith.retido, 0); perto(c.zenith.liberacoes.hoje, 10);
  });
});
