/**
 * Importação de histórico do caixa por colagem (pedido 10): antecipações ("data; bruto MX$; taxa MX$") e saques
 * ("data; MX$ debitado; R$ recebido"), uma linha cada. Nenhum dado fica no código: o Erick cola as linhas em /parametros.
 * Data: "2026-12-04 15:43" ou "04/12/2026 15:43" (horário de Brasília). Números: "3.128,74" ou "3128.74". Linhas repetidas não duplicam.
 */
import { and, eq } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { db, schema } from "@/db";

export type LinhaCaixa = { data: Date; a: number; b: number };
const numero = (t: string) => { const x = t.trim().replace(/^(R\$|MX\$)\s*/i, ""); return Number(x.includes(",") ? x.replace(/\./g, "").replace(",", ".") : x); };

export function lerLinhasCaixa(texto: string, tz = "America/Sao_Paulo"): LinhaCaixa[] {
  const out: LinhaCaixa[] = [];
  texto.split(/\r?\n/).forEach((linha, i) => {
    const l = linha.trim(); if (!l || l.startsWith("#")) return;
    const col = l.split(/;|\t/).map((c) => c.trim());
    const erro = (m: string) => new Error(`linha ${i + 1}: ${m} ("${l.slice(0, 60)}")`);
    if (col.length < 3) throw erro("esperado: data; valor; valor");
    const m = col[0].match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/) ?? col[0].match(/^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})$/);
    if (!m) throw erro("data inválida (use 2026-12-04 15:43 ou 04/12/2026 15:43)");
    const iso = m[1].length === 4 ? `${m[1]}-${m[2]}-${m[3]}` : `${m[3]}-${m[2]}-${m[1]}`;
    const data = fromZonedTime(`${iso}T${m[4]}:${m[5]}:00`, tz); if (Number.isNaN(data.getTime())) throw erro("data inválida");
    const a = numero(col[1]), b = numero(col[2]);
    if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b < 0) throw erro("valor inválido");
    out.push({ data, a, b });
  });
  return out;
}

/** Grava como `antecipacao` (valor = bruto, valor2 = taxa) ou `saque_zenith` (valor = MX$ debitado, valor2 = R$ recebido), pulando o que já existe. */
export async function gravarHistoricoCaixa(tipo: "antecipacao" | "saque_zenith", linhas: LinhaCaixa[]): Promise<{ novas: number; repetidas: number }> {
  let novas = 0, repetidas = 0;
  for (const l of linhas) {
    const ja = await db.select({ id: schema.caixaRegistros.id }).from(schema.caixaRegistros).where(and(eq(schema.caixaRegistros.tipo, tipo), eq(schema.caixaRegistros.data, l.data), eq(schema.caixaRegistros.valor, l.a.toFixed(2)))).limit(1);
    if (ja.length) { repetidas++; continue; }
    await db.insert(schema.caixaRegistros).values({ tipo, data: l.data, valor: String(l.a), valor2: String(l.b), moeda: "MXN", observacao: "importado por colagem" }); novas++;
  }
  return { novas, repetidas };
}
