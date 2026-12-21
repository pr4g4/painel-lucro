import { NextResponse, type NextRequest } from "next/server";
import { invalidarDados } from "@/lib/cache";
import { getIronSession } from "iron-session";
import { SESSAO_OPCOES, type Sessao } from "@/lib/auth/sessao";
import { reprocessarEventosZenith, resumoCambio } from "@/coletores/zenith-aplicar";
import { coletarCambio } from "@/coletores/cambio";
import { varrerDuplicadas } from "@/coletores/zenith";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const preferredRegion = "iad1"; // junto do banco (us-east-1): pedido 13

/** GET /api/zenith/reprocessar[?cambio=1] — reprocessa eventos da Zenith com erro e mostra quantas taxas PTAX existem. Sessão "edita" ou CRON_SECRET. */
export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization") ?? "";
  const segredoOk = !!process.env.CRON_SECRET && (auth === `Bearer ${process.env.CRON_SECRET}` || req.nextUrl.searchParams.get("segredo") === process.env.CRON_SECRET);
  const s = await getIronSession<Sessao>(req, NextResponse.next(), SESSAO_OPCOES);
  if (!segredoOk && s.papel !== "edita") return NextResponse.json({ erro: "não autorizado" }, { status: 401 });
  const cambio = req.nextUrl.searchParams.get("cambio") === "1" ? await coletarCambio() : null;
  const r = await reprocessarEventosZenith();
  const moedas = req.nextUrl.searchParams.get("moedas") === "1" ? await (await import("@/coletores/zenith-aplicar")).corrigirMoedasVendas() : null;
  if (moedas) await (await import("@/lib/resumos")).recalcularResumos().catch(() => null);
  const dedup = req.nextUrl.searchParams.get("dedup");
  const desde = new Date(req.nextUrl.searchParams.get("desde") ?? "2026-10-03T03:00:00Z");
  const duplicadas = dedup ? await varrerDuplicadas(desde, dedup === "aplicar") : null;
  invalidarDados();
  return NextResponse.json({ cambioColetado: cambio, taxas: await resumoCambio(), reprocessamento: r, moedas, duplicadas: duplicadas ? { modo: dedup === "aplicar" ? "anuladas" : "só listadas (use dedup=aplicar para anular)", quantidade: duplicadas.pares.length, pares: duplicadas.pares } : undefined });
}
