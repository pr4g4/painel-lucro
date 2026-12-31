import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { sql as dsql } from "drizzle-orm";
import * as schema from "./schema";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL não definida");

/**
 * Cliente Postgres para Vercel + pooler do Supabase (porta 6543, modo transação).
 * - prepare: false → exigido pelo pooler em modo transação
 * - max: 3 → poucas conexões por instância; o pooler faz o resto
 * - connect_timeout 15 s, idle_timeout 20 s, max_lifetime padrão (30–60 min, aleatório) → nada agressivo
 * - NUNCA derrubamos a conexão por cima de consultas em andamento (foi isso que causava CONNECTION_DESTROYED em cascata).
 *   Se uma consulta falhar com erro REAL de conexão (socket morto depois de a função ficar congelada), descartamos o cliente,
 *   deixamos o antigo fechar sozinho e repetimos a consulta uma vez num cliente novo.
 */
function criarSql() {
  return postgres(url!, { max: 6, prepare: false, idle_timeout: 20, connect_timeout: 8, fetch_types: false, onnotice: () => {} }); // 6: uma página abre várias consultas em paralelo; com 3 elas entravam em fila
}

type Db = PostgresJsDatabase<typeof schema>;
type Estado = { sql: ReturnType<typeof postgres>; db: Db };
const g = globalThis as unknown as { __painelDb?: Estado };

function atual(): Estado {
  if (!g.__painelDb) { const sql = criarSql(); g.__painelDb = { sql, db: drizzle(sql, { schema }) }; }
  return g.__painelDb;
}

/**
 * Descarta o cliente atual. O antigo recebe 5 s para terminar o que estiver em andamento e depois é fechado à força:
 * uma consulta pendurada num socket morto nunca terminaria sozinha e deixaria o pool (max 3) esgotado para sempre,
 * travando todas as páginas servidas por esta instância (foi o que prendeu /resumo, /campanhas, /lancamentos e /avisos no esqueleto).
 */
export function reciclarConexao() {
  const velho = g.__painelDb;
  g.__painelDb = undefined;
  if (velho) velho.sql.end({ timeout: 5 }).catch(() => {});
  return atual();
}

// Erros do cliente (socket) e do servidor (57P01 admin_shutdown, 57P02 crash_shutdown, 57P03 cannot_connect_now, 08xxx connection exception)
const CODIGOS_CONEXAO = ["CONNECTION_DESTROYED", "CONNECTION_CLOSED", "CONNECTION_ENDED", "CONNECT_TIMEOUT", "ECONNRESET", "ECONNREFUSED", "EPIPE", "ETIMEDOUT", "57P01", "57P02", "57P03", "08000", "08003", "08006", "08001", "08004"];
export function erroDeConexao(e: unknown): boolean {
  const codes = [(e as { code?: string })?.code, (e as { cause?: { code?: string } })?.cause?.code].filter(Boolean) as string[];
  const msg = e instanceof Error ? `${e.message} ${(e as { cause?: Error }).cause?.message ?? ""}` : String(e);
  return CODIGOS_CONEXAO.some((c) => codes.includes(c) || msg.includes(c)) || /terminating connection|server closed the connection/i.test(msg);
}

export const PRAZO_PADRAO_MS = 15_000;
const LATENCIA_SIMULADA = Number(process.env.SIMULAR_LATENCIA_DB_MS ?? 0) || 0; // medição local: imita a ida e volta até o banco remoto

/**
 * Roda uma consulta com prazo (padrão 15 s). Se estourar o prazo ou falhar por conexão morta, recicla o cliente e repete
 * UMA vez; se falhar de novo, lança erro (a página mostra "dado indisponível" em vez de ficar presa no esqueleto).
 */
// Pedido 16: no máximo 4 consultas simultâneas por instância (o pool tem 6 conexões; o pooler do Supabase enfileira e derruba o excesso:
// CONNECTION_DESTROYED/ETIMEDOUT quando a inicial abria várias consultas ao mesmo tempo). O resto espera aqui, sem contar no prazo da consulta.
const LIMITE_SIMULTANEAS = 4;
let emAndamento = 0; const fila: (() => void)[] = [];
async function pegarVaga() { if (emAndamento < LIMITE_SIMULTANEAS) { emAndamento++; return; } await new Promise<void>((r) => fila.push(r)); }
function soltarVaga() { const prox = fila.shift(); if (prox) prox(); else emAndamento--; }

export async function executar<T>(fn: (db: Db) => Promise<T>, prazoMs = PRAZO_PADRAO_MS, rotulo = "consulta"): Promise<T> {
  await pegarVaga();
  try { return await executarSemFila(fn, prazoMs, rotulo); } finally { soltarVaga(); }
}

async function executarSemFila<T>(fn: (db: Db) => Promise<T>, prazoMs: number, rotulo: string): Promise<T> {
  for (let tentativa = 1; tentativa <= 2; tentativa++) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const t0 = Date.now();
    try {
      if (LATENCIA_SIMULADA) { console.log(`[db] consulta: ${rotulo}`); await new Promise((r) => setTimeout(r, LATENCIA_SIMULADA)); } // só em medição local
      return await Promise.race([
        fn(atual().db),
        new Promise<T>((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error(`${rotulo}: tempo esgotado (${prazoMs / 1000} s)`), { code: "QUERY_TIMEOUT" })), prazoMs); }),
      ]);
    } catch (e) {
      console.warn(`[db] ${rotulo} falhou após ${Date.now() - t0} ms (tentativa ${tentativa}, região ${process.env.VERCEL_REGION ?? "local"}):`, e instanceof Error ? `${e.message} ${(e as { cause?: Error }).cause?.message ?? ""}`.trim() : e);
      const recuperavel = erroDeConexao(e) || (e as { code?: string })?.code === "QUERY_TIMEOUT";
      if (tentativa === 2 || !recuperavel) throw e;
      reciclarConexao();
    } finally {
      if (timer) clearTimeout(timer);
      const ms = Date.now() - t0;
      if (ms > 3000) console.warn(`[db] consulta lenta: ${rotulo} levou ${ms} ms`);
    }
  }
  throw new Error("inalcançável");
}

/** Mantido para compatibilidade: uma consulta simples com a mesma regra de repetição (sem prazo curto, sem cascata). */
export async function garantirConexao(): Promise<void> {
  await executar(async (d) => { await d.execute(dsql`select 1`); });
}

/** `db` é um proxy para a instância atual: quem importou continua funcionando depois de uma reciclagem. */
export const db: Db = new Proxy({} as Db, {
  get(_t, prop) {
    const inst = atual().db as unknown as Record<string | symbol, unknown>;
    const v = inst[prop];
    return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(inst) : v;
  },
});

export { schema };
