import { NextResponse, type NextRequest } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { db, schema } from "@/db";
export const preferredRegion = "iad1"; // junto do banco (us-east-1): pedido 13

export const dynamic = "force-dynamic";

const TZ = process.env.APP_TZ ?? "America/Sao_Paulo";
const diaDe = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const igual = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

/**
 * POST /api/zapdata/contato-novo — PREPARADO, DESLIGADO: só funciona quando existir a variável ZAPDATA_WEBHOOK_SECRET na Vercel.
 * Recebe UM contato novo (primeira mensagem do contato naquele dia) por número de WhatsApp:
 *   Header  X-ZapData-Secret: <o mesmo valor de ZAPDATA_WEBHOOK_SECRET>
 *   Corpo   { "numero": "6699" (ou o telefone: vale os 4 últimos dígitos), "contato": "id do contato no ZapData" (opcional, evita contar duas vezes no dia), "instante": "2026-11-30T14:05:00Z" (opcional, padrão agora) }
 * O dia é o de Brasília. A inicial mostra "ZapData" ao lado da contagem da Meta assim que houver contatos nos últimos 7 dias.
 */
export async function POST(req: NextRequest) {
  const segredo = process.env.ZAPDATA_WEBHOOK_SECRET;
  if (!segredo) return NextResponse.json({ erro: "desativado: defina ZAPDATA_WEBHOOK_SECRET" }, { status: 503 });
  if (!igual(req.headers.get("x-zapdata-secret") ?? "", segredo)) return NextResponse.json({ erro: "não autorizado" }, { status: 401 });
  let corpo: { numero?: unknown; contato?: unknown; instante?: unknown } = {};
  try { corpo = await req.json(); } catch { return NextResponse.json({ erro: "JSON inválido" }, { status: 400 }); }
  const digitos = String(corpo.numero ?? "").replace(/\D/g, "");
  if (digitos.length < 4) return NextResponse.json({ erro: "numero inválido (precisa de pelo menos 4 dígitos)" }, { status: 400 });
  const numero = digitos.slice(-4);
  const quando = corpo.instante ? new Date(String(corpo.instante)) : new Date();
  if (Number.isNaN(quando.getTime())) return NextResponse.json({ erro: "instante inválido" }, { status: 400 });
  const contato = corpo.contato != null && String(corpo.contato).trim() ? String(corpo.contato).trim().slice(0, 120) : null;
  const r = await db.insert(schema.contatosNovos).values({ dia: diaDe(quando), numero, contato }).onConflictDoNothing().returning({ id: schema.contatosNovos.id });
  return NextResponse.json({ ok: true, contado: r.length > 0, numero, dia: diaDe(quando) });
}

export async function GET() {
  return NextResponse.json({ ok: true, nota: "Use POST com X-ZapData-Secret. Desligado até existir ZAPDATA_WEBHOOK_SECRET." });
}
