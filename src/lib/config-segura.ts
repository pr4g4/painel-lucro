/**
 * Configuração sensível guardada no banco (tabela config_segura): URL do webhook do ZapData (tem token) e lista de telefones.
 * Regras: o valor NUNCA vai para log, resumo, tela nem resposta de API; a tela só mostra "salva" e o final mascarado.
 */
import { eq } from "drizzle-orm";
import { db, schema, executar } from "@/db";

export async function lerConfig(chave: string): Promise<string | null> {
  try {
    const [r] = await executar((d) => d.select().from(schema.configSegura).where(eq(schema.configSegura.chave, chave)).limit(1), 6000, "config segura");
    return r?.valor ?? null;
  } catch { return null; } // tabela ainda não existe: sem configuração
}
export async function gravarConfig(chave: string, valor: string): Promise<void> {
  await db.insert(schema.configSegura).values({ chave, valor, atualizadoEm: new Date() }).onConflictDoUpdate({ target: schema.configSegura.chave, set: { valor, atualizadoEm: new Date() } });
}
export async function apagarConfig(chave: string): Promise<void> { await db.delete(schema.configSegura).where(eq(schema.configSegura.chave, chave)); }
/** "https://host/…/token" → "host · …abcd": identifica sem revelar o token. */
export function mascararUrl(url: string): string {
  try { const u = new URL(url); return `${u.host} · …${url.slice(-4)}`; } catch { return "URL salva"; }
}
export const CHAVE_WEBHOOK = "whatsapp_webhook_url";
export const CHAVE_FONES = "whatsapp_telefones";
export function lerFones(txt: string | null): string[] { return (txt ?? "").split(/[\n,;]+/).map((x) => x.replace(/\D/g, "")).filter((x) => x.length >= 10); }
