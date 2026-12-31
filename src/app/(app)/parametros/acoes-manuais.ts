"use server";
import { recalcularResumos } from "@/lib/resumos";
import { eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { invalidarDados } from "@/lib/cache";
import { fromZonedTime } from "date-fns-tz";
import { db, schema } from "@/db";
import { exigirSessao } from "@/lib/auth/sessao";

const FREQ = ["unica", "diaria", "semanal", "mensal", "trimestral", "semestral", "anual"] as const;
const num = (s: FormDataEntryValue | null) => Number(String(s ?? "").replace(",", "."));

export type EstadoGravar = { ok: boolean; mensagem: string } | undefined;

export async function salvarManual(_prev: EstadoGravar, form: FormData): Promise<EstadoGravar> {
  try { return await gravarManual(form); } catch (e) { return { ok: false, mensagem: `Não gravou: ${e instanceof Error ? e.message : String(e)}` }; }
}

async function gravarManual(form: FormData): Promise<EstadoGravar> {
  const s = await exigirSessao("edita");
  const tz = String(form.get("tz") || "America/Sao_Paulo");
  const id = form.get("id") ? Number(form.get("id")) : null;
  const valor = num(form.get("valor"));
  if (!Number.isFinite(valor) || valor <= 0) throw new Error("valor inválido");
  const freq = String(form.get("frequencia")) as (typeof FREQ)[number];
  const termina = String(form.get("terminaEm") || "");
  const dados = {
    tipo: (form.get("tipo") === "entrada" ? "entrada" : form.get("tipo") === "aporte" ? "aporte" : form.get("tipo") === "retirada" ? "retirada" : "saida") as "saida" | "entrada" | "aporte" | "retirada",
    moeda: ["BRL", "MXN", "USD"].includes(String(form.get("moeda"))) ? String(form.get("moeda")) : "BRL",
    valor: String(valor),
    categoriaId: form.get("categoriaId") ? Number(form.get("categoriaId")) : null,
    descricao: String(form.get("descricao") ?? "").trim() || "(sem descrição)",
    frequencia: FREQ.includes(freq) ? freq : "unica",
    comecaEm: fromZonedTime(String(form.get("comecaEm")), tz),
    terminaEm: termina ? fromZonedTime(termina, tz) : null,
    ativo: form.get("ativo") !== "pausado",
  };
  let gravadoId = id;
  if (id) await db.update(schema.lancamentosManuais).set(dados).where(eq(schema.lancamentosManuais.id, id));
  else gravadoId = (await db.insert(schema.lancamentosManuais).values({ ...dados, criadoPor: s.usuarioId }).returning({ id: schema.lancamentosManuais.id }))[0].id;
  if (gravadoId && dados.tipo === "retirada") { // sócio da retirada (pedido 18, B4); coluna fora do schema do drizzle: se a migração ainda não rodou, só ignora
    const socio = ["erick", "ian"].includes(String(form.get("socio"))) ? String(form.get("socio")) : null;
    await db.execute(sql`update lancamentos_manuais set socio = ${socio} where id = ${gravadoId}`).catch(() => null);
  }
  revalidatePath("/"); invalidarDados(); await recalcularResumos().catch(() => null); revalidatePath("/parametros");
  return { ok: true, mensagem: id ? "Alteração salva." : `Lançamento gravado: ${dados.descricao}.` };
}

export async function excluirManual(form: FormData) {
  await exigirSessao("edita");
  await db.delete(schema.lancamentosManuais).where(eq(schema.lancamentosManuais.id, Number(form.get("id"))));
  revalidatePath("/"); invalidarDados(); await recalcularResumos().catch(() => null); revalidatePath("/parametros");
}

export async function salvarCategoria(form: FormData) {
  await exigirSessao("edita");
  const nome = String(form.get("nome") ?? "").trim();
  const linhaDre = (["zapdata", "ia", "operacao"].includes(String(form.get("linhaDre"))) ? String(form.get("linhaDre")) : "operacao") as "zapdata" | "ia" | "operacao";
  if (!nome) return;
  const id = form.get("id") ? Number(form.get("id")) : null;
  if (id) await db.update(schema.categorias).set({ nome, linhaDre }).where(eq(schema.categorias.id, id));
  else await db.insert(schema.categorias).values({ nome, linhaDre }).onConflictDoNothing();
  invalidarDados(); await recalcularResumos().catch(() => null); revalidatePath("/parametros");
}

export async function excluirCategoria(form: FormData) {
  await exigirSessao("edita");
  const id = Number(form.get("id"));
  await db.update(schema.lancamentosManuais).set({ categoriaId: null }).where(eq(schema.lancamentosManuais.categoriaId, id));
  await db.delete(schema.categorias).where(eq(schema.categorias.id, id));
  invalidarDados(); await recalcularResumos().catch(() => null); revalidatePath("/parametros");
}
