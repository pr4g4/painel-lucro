/**
 * Custos financeiros vindos dos registros de caixa (pedido 10, 10/12):
 *  - ANTECIPAÇÃO de recebíveis (data, bruto MX$, taxa MX$): a taxa é custo "taxas financeiras" na data da antecipação (taxa × MXN do dia).
 *  - SAQUE (MX$ debitado, R$ recebido no PIX): "câmbio no saque" = MX$ × câmbio MXN→BRL (PTAX) do dia − R$ recebido. Se a Zenith já
 *    desconta a tarifa do saque do PIX, ela está incluída nessa diferença. O R$ recebido também alimenta "recebido em PIX".
 */
import type { CambioFn } from "./tipos";

export type RegistroFin = { tipo: string; data: Date; valor: number; valor2: number | null; moeda: string };
export type FinanceiroCalc = { instante: Date; tipo: "taxas_financeiras" | "cambio_saque"; custoBrl: number; recebidoBrl: number; mxn: number; baseBrl?: number; indisponivel?: string };
// baseBrl (só saque em MX$): MX$ debitado × PTAX do dia, a base da perda de câmbio; custoBrl = baseBrl − R$ recebido (perda REAL, já com a tarifa do saque).

export function financeirosDe(registros: RegistroFin[], cambio: CambioFn): FinanceiroCalc[] {
  const out: FinanceiroCalc[] = [];
  for (const r of registros) {
    if (r.tipo === "antecipacao") {
      const t = cambio("MXNBRL", r.data);
      out.push({ instante: r.data, tipo: "taxas_financeiras", custoBrl: t == null ? 0 : (r.valor2 ?? 0) * t, recebidoBrl: 0, mxn: r.valor, ...(t == null ? { indisponivel: "sem câmbio MXN no dia" } : {}) });
    } else if (r.tipo === "saque_zenith") {
      if (r.moeda === "BRL") { out.push({ instante: r.data, tipo: "cambio_saque", custoBrl: 0, recebidoBrl: r.valor, mxn: 0 }); continue; } // saque antigo, só em R$: sem como medir o câmbio
      const recebido = r.valor2;
      const t = cambio("MXNBRL", r.data);
      if (recebido == null) { out.push({ instante: r.data, tipo: "cambio_saque", custoBrl: 0, recebidoBrl: 0, mxn: r.valor, indisponivel: "sem o R$ recebido" }); continue; }
      out.push({ instante: r.data, tipo: "cambio_saque", custoBrl: t == null ? 0 : r.valor * t - recebido, recebidoBrl: recebido, mxn: r.valor, ...(t == null ? {} : { baseBrl: r.valor * t }), ...(t == null ? { indisponivel: "sem câmbio MXN no dia" } : {}) });
    }
  }
  return out;
}

/**
 * Percentual de perda do saque calibrado pelos saques registrados: Σ perda real ÷ Σ (MX$ debitado × PTAX do dia).
 * Já inclui a tarifa fixa do saque (a diferença usa o R$ que realmente chegou). null = nenhum saque em MX$ com câmbio para calibrar.
 */
export function calibrarProvisaoSaque(fin: FinanceiroCalc[]): number | null {
  let real = 0, base = 0;
  for (const f of fin) if (f.tipo === "cambio_saque" && f.baseBrl && f.baseBrl > 0 && !f.indisponivel) { real += f.custoBrl; base += f.baseBrl; }
  return base > 0 ? Math.max(0, (real / base) * 100) : null;
}
