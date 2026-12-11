/**
 * Custos fixos recorrentes (pedido 9, 10/12): mensal ou anual, dia da cobrança, início e fim; valor diluído POR DIA.
 * Cada dia vale (valor do ciclo ÷ dias do ciclo). Ciclo mensal: do dia da cobrança de um mês até o mesmo dia do mês seguinte
 * (dia 31 em mês curto vira o último dia do mês). Ciclo anual: aniversário da data de início. USD: câmbio USDBRL do próprio dia
 * (última taxa até o dia) × (1 + IOF do cartão ÷ 100). Um período que corta o dia no meio leva só a fração do dia.
 */
import type { Periodo, CambioFn } from "./tipos";

export type CustoFixoCalc = {
  id: number | string; nome: string; valor: number; moeda: "BRL" | "USD" | string;
  periodicidade: "mensal" | "anual"; diaCobranca: number;
  inicio: string; // AAAA-MM-DD (Brasília)
  fim: string | null; // AAAA-MM-DD, inclusive
  ativo: boolean;
};
export type CustoFixoNoPeriodo = { id: number | string; nome: string; brl: number; moeda: string; semValor: boolean; indisponivel?: string };

const DIA = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (dia: string) => new Date(`${dia}T12:00:00Z`);
const diasNoMes = (a: number, m: number) => new Date(Date.UTC(a, m + 1, 0)).getUTCDate(); // m: 0-11
const somarDias = (dia: string, n: number) => iso(new Date(utc(dia).getTime() + n * DIA));
const diaDe = (d: Date, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

/** Data da cobrança do mês (a, m) com o dia clampado ao tamanho do mês. */
function cobrancaMensal(a: number, m: number, dia: number): string {
  const d = Math.min(dia, diasNoMes(a, m)); return `${a}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
/** Início e fim (exclusivo) do ciclo mensal que contém `dia`. */
export function cicloMensal(dia: string, diaCobranca: number): { ini: string; fimExcl: string } {
  const [a, m] = dia.split("-").map(Number); let am = a, mm = m - 1;
  let ini = cobrancaMensal(am, mm, diaCobranca);
  if (ini > dia) { mm -= 1; if (mm < 0) { mm = 11; am -= 1; } ini = cobrancaMensal(am, mm, diaCobranca); }
  let pm = mm + 1, pa = am; if (pm > 11) { pm = 0; pa += 1; }
  return { ini, fimExcl: cobrancaMensal(pa, pm, diaCobranca) };
}
/** Ciclo anual ancorado no aniversário de `inicio`. */
export function cicloAnual(dia: string, inicio: string): { ini: string; fimExcl: string } {
  const [ai, mi, di] = inicio.split("-").map(Number); const [a] = dia.split("-").map(Number);
  const aniv = (ano: number) => `${ano}-${String(mi).padStart(2, "0")}-${String(Math.min(di, diasNoMes(ano, mi - 1))).padStart(2, "0")}`;
  const ini = aniv(a) <= dia ? aniv(a) : aniv(a - 1);
  const anoIni = Number(ini.slice(0, 4));
  void ai; return { ini, fimExcl: aniv(anoIni + 1) };
}
const diasEntre = (a: string, b: string) => Math.round((utc(b).getTime() - utc(a).getTime()) / DIA);

/** Valor, na moeda do custo, de UM dia inteiro (0 fora da vigência). */
export function valorDoDia(c: CustoFixoCalc, dia: string): number {
  if (!c.ativo || dia < c.inicio || (c.fim && dia > c.fim)) return 0;
  const ciclo = c.periodicidade === "anual" ? cicloAnual(dia, c.inicio) : cicloMensal(dia, c.diaCobranca);
  return c.valor / diasEntre(ciclo.ini, ciclo.fimExcl);
}

/** Dias (Brasília) tocados pelo período, com a fração de cada dia que cai dentro dele. */
export function diasDoPeriodo(p: Periodo, tz: string): { dia: string; fracao: number }[] {
  const out: { dia: string; fracao: number }[] = [];
  const primeiro = diaDe(p.inicio, tz), ultimo = diaDe(new Date(Math.max(p.inicio.getTime(), p.fim.getTime() - 1)), tz);
  for (let d = primeiro, n = 0; d <= ultimo && n < 800; d = somarDias(d, 1), n++) {
    // fração do dia dentro do período: horas sobrepostas ÷ 24 (aproximação por horas cheias; vale para fatias de 1 h)
    const iniDia = new Date(`${d}T00:00:00Z`).getTime() - offsetMs(d, tz), fimDia = iniDia + DIA;
    const sobre = Math.min(fimDia, p.fim.getTime()) - Math.max(iniDia, p.inicio.getTime());
    if (sobre > 0) out.push({ dia: d, fracao: Math.min(1, sobre / DIA) });
  }
  return out;
}
/** Deslocamento do fuso (ms) no meio-dia do dia: meia-noite local = 00:00Z − deslocamento. */
function offsetMs(dia: string, tz: string): number {
  const ref = new Date(`${dia}T12:00:00Z`);
  const local = new Date(ref.toLocaleString("en-US", { timeZone: tz }));
  const utcD = new Date(ref.toLocaleString("en-US", { timeZone: "UTC" }));
  return local.getTime() - utcD.getTime();
}

/** Custos fixos no período, em BRL, item a item. `iof` é função do dia (parâmetro com vigência). */
export function custosFixosNoPeriodo(custos: CustoFixoCalc[], p: Periodo, tz: string, cambio: CambioFn, iof: (dia: Date) => number): CustoFixoNoPeriodo[] {
  const dias = diasDoPeriodo(p, tz);
  return custos.filter((c) => c.ativo).map((c) => {
    const semValor = !(c.valor > 0);
    let brl = 0; let indisponivel: string | undefined;
    for (const { dia, fracao } of dias) {
      const v = valorDoDia(c, dia) * fracao; if (v === 0) continue;
      if (c.moeda === "BRL") { brl += v; continue; }
      if (c.moeda === "USD") {
        const meioDia = new Date(`${dia}T15:00:00Z`);
        const taxa = cambio("USDBRL", meioDia);
        if (taxa == null) { indisponivel = `sem câmbio USD para ${dia}`; continue; }
        brl += v * taxa * (1 + iof(meioDia) / 100); continue;
      }
      indisponivel = `moeda ${c.moeda} desconhecida`;
    }
    return { id: c.id, nome: c.nome, brl, moeda: c.moeda, semValor, ...(indisponivel ? { indisponivel } : {}) };
  });
}

/**
 * Datas em que o custo é COBRADO no cartão (não diluído): mensal = o dia da cobrança de cada mês (dia 31 em mês curto vira o último
 * dia); anual = o aniversário do início. Só datas depois de `apos` (exclusivo), até `ate` (inclusive), dentro de início e fim.
 */
export function datasDeCobranca(c: CustoFixoCalc, apos: string, ate: string): string[] {
  if (!c.ativo || !(c.valor > 0)) return [];
  const out: string[] = [];
  const [a0] = apos.split("-").map(Number), [a1] = ate.split("-").map(Number);
  for (let a = a0 - 1; a <= a1 + 1; a++) {
    const meses = c.periodicidade === "anual" ? [Number(c.inicio.slice(5, 7)) - 1] : Array.from({ length: 12 }, (_, m) => m);
    for (const m of meses) {
      const dia = c.periodicidade === "anual" ? Number(c.inicio.slice(8, 10)) : c.diaCobranca;
      const d = cobrancaMensal(a, m, dia);
      if (d > apos && d <= ate && d >= c.inicio && (!c.fim || d <= c.fim)) out.push(d);
    }
  }
  return out.sort();
}

/** Cobranças no intervalo, em BRL: dólar pelo câmbio do dia da cobrança × (1 + IOF do cartão). */
export function cobrancasEmBrl(custos: CustoFixoCalc[], apos: string, ate: string, cambio: CambioFn, iof: (dia: Date) => number): { nome: string; dia: string; brl: number; indisponivel?: string }[] {
  const out: { nome: string; dia: string; brl: number; indisponivel?: string }[] = [];
  for (const c of custos) for (const dia of datasDeCobranca(c, apos, ate)) {
    if (c.moeda === "BRL") { out.push({ nome: c.nome, dia, brl: c.valor }); continue; }
    const meio = new Date(`${dia}T15:00:00Z`); const taxa = cambio("USDBRL", meio);
    out.push(taxa == null ? { nome: c.nome, dia, brl: 0, indisponivel: `sem câmbio USD para ${dia}` } : { nome: c.nome, dia, brl: c.valor * taxa * (1 + iof(meio) / 100) });
  }
  return out;
}
