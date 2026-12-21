"use server";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { fromZonedTime } from "date-fns-tz";
import { db, schema } from "@/db";
import { invalidarDados } from "@/lib/cache";
import { exigirSessao } from "@/lib/auth/sessao";
import { recalcularResumos } from "@/lib/resumos";

export type EstadoGravar = { ok: boolean; mensagem: string } | undefined;
const num = (s: FormDataEntryValue | null) => Number(String(s ?? "").replace(/\./g, "").replace(",", ".")); // aceita "1.234,56" e "1234,56"
const numSimples = (s: FormDataEntryValue | null) => { const t = String(s ?? "").trim(); return t.includes(",") ? num(s) : Number(t); }; // "1234.56" também vale
// o recálculo dos resumos (várias consultas) roda DEPOIS da resposta: gravar não trava mais a tela (pedido 13: um saque levava mais de 60 s em "Gravando…")
const depois = async () => { revalidatePath("/"); invalidarDados(); after(async () => { await recalcularResumos().catch(() => null); revalidatePath("/"); }); revalidatePath("/parametros"); };
const dataIso = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;

/** Custos fixos recorrentes: nome, valor, moeda (BRL/USD), mensal/anual, dia da cobrança, início e fim. Valor 0 = "preencher valor". */
export async function salvarCustoFixo(_prev: EstadoGravar, form: FormData): Promise<EstadoGravar> {
  try {
    await exigirSessao("edita");
    const id = form.get("id") ? Number(form.get("id")) : null;
    const nome = String(form.get("nome") ?? "").trim();
    if (!nome) throw new Error("informe o nome");
    const valor = numSimples(form.get("valor"));
    if (!Number.isFinite(valor) || valor < 0) throw new Error("valor inválido");
    const moeda = form.get("moeda") === "USD" ? "USD" : "BRL";
    const periodicidade = form.get("periodicidade") === "anual" ? "anual" : "mensal";
    const dia = Math.round(Number(form.get("diaCobranca")));
    if (!(dia >= 1 && dia <= 31)) throw new Error("dia da cobrança entre 1 e 31");
    const inicio = dataIso(String(form.get("inicio") ?? "")); if (!inicio) throw new Error("informe o início");
    const fimTxt = String(form.get("fim") ?? ""); const fim = fimTxt ? dataIso(fimTxt) : null; if (fimTxt && !fim) throw new Error("fim inválido");
    if (fim && fim < inicio) throw new Error("o fim não pode ser antes do início");
    const dados = { nome, valor: String(valor), moeda, periodicidade, diaCobranca: dia, inicio, fim, ativo: form.get("ativo") !== "pausado" };
    if (id) await db.update(schema.custosFixos).set(dados).where(eq(schema.custosFixos.id, id));
    else await db.insert(schema.custosFixos).values(dados);
    await depois();
    return { ok: true, mensagem: id ? "Alteração salva." : `Custo fixo gravado: ${nome}.` };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, mensagem: /unique|duplicate|custos_fixos_nome/i.test(msg) ? "Já existe um custo fixo com esse nome." : `Não gravou: ${msg}` };
  }
}
export async function excluirCustoFixo(form: FormData) {
  await exigirSessao("edita");
  await db.delete(schema.custosFixos).where(eq(schema.custosFixos.id, Number(form.get("id"))));
  await depois();
}

/** Caixa: saque da Zenith (MX$ debitado + R$ recebido no PIX), antecipação (bruto e taxa em MX$), saldo conferido na Zenith (MX$: disponível, a liberar e reserva com as datas) e saldo fora da Zenith (R$). */
export async function registrarCaixa(_prev: EstadoGravar, form: FormData): Promise<EstadoGravar> {
  try {
    await exigirSessao("edita");
    const tipo = String(form.get("tipo"));
    if (!["saque_zenith", "saldo_zenith", "saldo_fora", "antecipacao"].includes(tipo)) throw new Error("tipo inválido");
    const tz = String(form.get("tz") || "America/Sao_Paulo");
    const data = fromZonedTime(String(form.get("data") ?? ""), tz); if (Number.isNaN(data.getTime())) throw new Error("data inválida");
    const opc = (campo: string) => { const t = String(form.get(campo) ?? "").trim(); if (t === "") return null; const n = numSimples(form.get(campo)); if (!Number.isFinite(n) || n < 0) throw new Error(`valor inválido em ${campo}`); return n; };
    const valor = opc("valor"); if (valor == null) throw new Error("informe o valor");
    let valor2 = opc("valor2"); let aLiberar: number | null = null, reserva: number | null = null, aLiberarAte: string | null = null, reservaAte: string | null = null;
    if (tipo === "saldo_zenith") {
      aLiberar = opc("aLiberar"); reserva = opc("reserva");
      aLiberarAte = dataIso(String(form.get("aLiberarAte") ?? "")); reservaAte = dataIso(String(form.get("reservaAte") ?? ""));
      valor2 = (aLiberar ?? 0) + (reserva ?? 0); // em processamento = a liberar + reserva
    }
    if (tipo === "antecipacao" && valor2 == null) throw new Error("informe a taxa da antecipação (MX$)");
    const moeda = tipo === "saldo_fora" ? "BRL" : tipo === "saque_zenith" && form.get("moeda") === "BRL" ? "BRL" : "MXN";
    await db.insert(schema.caixaRegistros).values({
      tipo, data, valor: String(valor), valor2: valor2 == null ? null : String(valor2), moeda, observacao: String(form.get("observacao") ?? "").trim() || null,
      aLiberar: aLiberar == null ? null : String(aLiberar), aLiberarAte, reserva: reserva == null ? null : String(reserva), reservaAte,
    });
    await depois();
    return { ok: true, mensagem: "Registrado." };
  } catch (e) { return { ok: false, mensagem: `Não gravou: ${e instanceof Error ? e.message : String(e)}` }; }
}
/** Cola o histórico de antecipações e saques (ver src/lib/caixa-import.ts para o formato). */
export async function importarHistoricoCaixa(_prev: EstadoGravar, form: FormData): Promise<EstadoGravar> {
  try {
    await exigirSessao("edita");
    const { lerLinhasCaixa, gravarHistoricoCaixa } = await import("@/lib/caixa-import");
    const ant = lerLinhasCaixa(String(form.get("antecipacoes") ?? "")), saq = lerLinhasCaixa(String(form.get("saques") ?? ""));
    if (!ant.length && !saq.length) throw new Error("cole pelo menos uma linha");
    const a = await gravarHistoricoCaixa("antecipacao", ant), q = await gravarHistoricoCaixa("saque_zenith", saq);
    await depois();
    return { ok: true, mensagem: `Antecipações: ${a.novas} novas, ${a.repetidas} já existiam. Saques: ${q.novas} novos, ${q.repetidas} já existiam.` };
  } catch (e) { return { ok: false, mensagem: `Não gravou nada: ${e instanceof Error ? e.message : String(e)}` }; }
}
export async function excluirRegistroCaixa(form: FormData) {
  await exigirSessao("edita");
  await db.delete(schema.caixaRegistros).where(eq(schema.caixaRegistros.id, Number(form.get("id"))));
  await depois();
}
