/**
 * Faixa "mês a mês" da inicial (pedido 18, B1) e meta do dia (B2). Funções puras sobre a mesma Entrada do cálculo: rodam na coleta
 * e são gravadas em `resumos`; a tela só lê. Mesmo motor (calcularDRE) = bate centavo a centavo com os cartões.
 */
import { fromZonedTime } from "date-fns-tz";
import { calcularDRE, type Entrada, type Periodo } from "@/lib/calculo";

export type FaixaMeses = {
  meses: { rotulo: string; lucro: number; vendas: number; parcial: boolean }[]; // desde o marco zero
  quinzenas: { rotulo: string; lucro: number; vendas: number; parcial: boolean }[]; // as duas do mês atual
  media7: number | null; media15: number | null; // lucro médio por dia dos últimos 7/15 dias COMPLETOS (sem hoje)
};
export type MetaDia = { custoAteAgora: number; anuncio: number; fixos: number; liquidoMedio: number | null; vendasParaPagar: number | null; vendasHoje: number; faltam: number | null; pago: boolean };

const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const inicioDia = (dia: string, tz: string) => fromZonedTime(`${dia}T00:00:00`, tz);
const somarDias = (dia: string, n: number) => { const d = new Date(`${dia}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

export function faixaMeses(e: Entrada, agora: Date, tz: string): FaixaMeses {
  const calc = (p: Periodo) => calcularDRE({ ...e, periodo: p }).totais;
  const hoje = ymd(agora, tz); const marcoDia = ymd(e.opcoes.marcoZero, tz);
  const meses: FaixaMeses["meses"] = [];
  let [a, m] = marcoDia.split("-").map(Number);
  const [aH, mH] = hoje.split("-").map(Number);
  for (let n = 0; n < 60 && (a < aH || (a === aH && m <= mH)); n++) {
    const ini = `${a}-${pad(m)}-01`; const na = m === 12 ? a + 1 : a, nm = m === 12 ? 1 : m + 1; const prox = `${na}-${pad(nm)}-01`;
    const t = calc({ inicio: new Date(Math.max(inicioDia(ini, tz).getTime(), e.opcoes.marcoZero.getTime())), fim: new Date(Math.min(inicioDia(prox, tz).getTime(), agora.getTime())) });
    meses.push({ rotulo: `${MESES[m - 1]}/${String(a).slice(2)}`, lucro: t.lucroLiquido, vendas: t.numVendas, parcial: inicioDia(prox, tz).getTime() > agora.getTime() || marcoDia > ini });
    a = na; m = nm;
  }
  const mesIni = `${aH}-${pad(mH)}-01`, meio = `${aH}-${pad(mH)}-16`, prox = mH === 12 ? `${aH + 1}-01-01` : `${aH}-${pad(mH + 1)}-01`;
  const q = (rotulo: string, de: string, ate: string) => {
    const ini = new Date(Math.max(inicioDia(de, tz).getTime(), e.opcoes.marcoZero.getTime())), fim = new Date(Math.min(inicioDia(ate, tz).getTime(), agora.getTime()));
    if (fim <= ini) return { rotulo, lucro: 0, vendas: 0, parcial: true };
    const t = calc({ inicio: ini, fim }); return { rotulo, lucro: t.lucroLiquido, vendas: t.numVendas, parcial: inicioDia(ate, tz).getTime() > agora.getTime() };
  };
  const quinzenas = [q("1ª quinzena (1–15)", mesIni, meio), q(`2ª quinzena (16–${new Date(Date.UTC(aH, mH, 0)).getUTCDate()})`, meio, prox)];
  const media = (dias: number) => {
    const fimDia = hoje; const iniDia = somarDias(hoje, -dias);
    const ini = new Date(Math.max(inicioDia(iniDia, tz).getTime(), e.opcoes.marcoZero.getTime())); const fim = inicioDia(fimDia, tz);
    if (fim <= ini) return null;
    const nDias = Math.max(1, Math.round((fim.getTime() - ini.getTime()) / 86_400_000));
    return calc({ inicio: ini, fim }).lucroLiquido / nDias;
  };
  return { meses, quinzenas, media7: media(7), media15: media(15) };
}

/** Meta do dia: quantas vendas pagam o anúncio de hoje até agora + os custos fixos do dia, pelo líquido médio por venda do período de referência. */
export function metaDoDia(hoje: { anunciosComImposto: number; custosFixos: number; numVendas: number }, ref: { receitaLiquida: number; numVendas: number }): MetaDia {
  const custo = hoje.anunciosComImposto + hoje.custosFixos;
  const liq = ref.numVendas > 0 ? ref.receitaLiquida / ref.numVendas : null;
  const paraPagar = liq && liq > 0 ? Math.ceil(custo / liq) : null;
  return { custoAteAgora: custo, anuncio: hoje.anunciosComImposto, fixos: hoje.custosFixos, liquidoMedio: liq, vendasParaPagar: paraPagar, vendasHoje: hoje.numVendas, faltam: paraPagar == null ? null : Math.max(0, paraPagar - hoje.numVendas), pago: paraPagar != null && hoje.numVendas >= paraPagar };
}
