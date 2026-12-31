import { describe, it, expect } from "vitest";
import { taxaPlausivel } from "../src/coletores/zenith";
import { calcularCaixa, type PrazosCaixa } from "../src/lib/caixa";
import { prazosDe } from "../src/lib/caixa";
import { parametrosPadrao } from "./fixtures";
import type { Parametro } from "../src/lib/calculo";

const perto = (a: number, b: number, tol = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(tol);

describe("taxa de moeda estrangeira plausível (pedido 16)", () => {
  it("ARS, COP e INR dentro da faixa passam; absurdo (unidade errada) é recusado; moeda fora da tabela passa", () => {
    expect(taxaPlausivel("ARS", 0.0045)).toBe(0.0045);
    expect(taxaPlausivel("COP", 0.0014)).toBe(0.0014);
    expect(taxaPlausivel("INR", 0.065)).toBe(0.065);
    expect(taxaPlausivel("ARS", 4.5)).toBeNull(); // 1000× maior
    expect(taxaPlausivel("COP", 1.4)).toBeNull();
    expect(taxaPlausivel("XYZ", 123)).toBe(123);
    expect(taxaPlausivel("MXN", 0.29)).toBe(0.29); // pedido 17: MXN com taxa 1322 inflava os pendentes
    expect(taxaPlausivel("MXN", 1322.39)).toBeNull();
  });
});

describe("taxas da Zenith por vigência: 7,99% + 2% + reserva 10% até 30/11, 5,99% + 2% + reserva 5% desde 01/12", () => {
  it("o crédito do extrato (bruto × 0,8701 − 5) bate com 5,99% + 2% + reserva 5% + MX$ 5", () => {
    for (const [bruto, liq] of [[80, 64.61], [100, 82.01], [200, 169.02]]) perto(bruto * (1 - 0.0599 - 0.02 - 0.05) - 5, liq, 0.01);
  });
  it("prazo da reserva é lido pela data da venda: D+180 antes de 01/12 e D+30 depois", () => {
    const ini = new Date("2026-09-01T03:00:00Z"), nova = new Date("2026-12-01T03:00:00Z");
    const ps: Parametro[] = [
      ...parametrosPadrao().filter((p) => p.chave !== "zenith_reserva_dias"),
      { chave: "zenith_reserva_dias", valor: "180", vigenciaInicio: ini, vigenciaFim: nova } as Parametro,
      { chave: "zenith_reserva_dias", valor: "30", vigenciaInicio: nova, vigenciaFim: null } as Parametro,
    ];
    expect(prazosDe(ps, new Date("2026-11-15T15:00:00Z")).reserva.spei).toBe(180);
    expect(prazosDe(ps, new Date("2026-12-15T15:00:00Z")).reserva.spei).toBe(30);
  });
  it("caixa: cada venda libera a reserva pelo prazo da sua data (reservaDiasEm)", () => {
    const prazos: PrazosCaixa = { repasse: { spei: 1, oxxo: 2, cbu: 2, cartao: 2, outros: 2 }, reserva: { spei: 30, oxxo: 30, cbu: 60, cartao: 30, outros: 30 } };
    const c = calcularCaixa({
      linhas: [{ dia: "2026-11-10", metodo: "spei", reservaLib: null, liquido: 110, reserva: 10 }, { dia: "2026-12-10", metodo: "spei", reservaLib: null, liquido: 105, reserva: 5 }],
      reembolsos: [], registros: [], prazos, agora: new Date("2027-01-15T15:00:00Z"), taxaMxn: 0.3, taxaMxnEm: () => 0.3,
      reservaDiasEm: (dia) => (dia < "2026-12-01" ? 180 : 30),
    });
    perto(c.zenith.retidoMxn, 10 / 0.3, 1e-6); // só a reserva antiga (D+180) ainda está presa; a nova (D+30) já liberou
  });
});

describe("retirada de sócio sai do saldo fora da Zenith (pedido 16)", () => {
  it("entra no gasto total e reduz o saldo", () => {
    const prazos: PrazosCaixa = { repasse: { spei: 1, oxxo: 2, cbu: 2, cartao: 2, outros: 2 }, reserva: { spei: 30, oxxo: 30, cbu: 60, cartao: 30, outros: 30 } };
    const c = calcularCaixa({
      linhas: [], reembolsos: [], prazos, agora: new Date("2026-12-20T15:00:00Z"), taxaMxn: 0.3, taxaMxnEm: () => 0.3,
      registros: [{ id: 1, tipo: "saldo_fora", data: new Date("2026-12-01T12:00:00Z"), valor: 1000, valor2: 500, moeda: "BRL", observacao: null }],
      gastos: { ads: 100, fixos: 50, recargas: 25, retiradas: 200 },
    });
    perto(c.fora!.gastoTotal, 375); perto(c.fora!.saldo, 1500 - 375); perto(c.fora!.retiradasSocios ?? -1, 200);
  });
});
