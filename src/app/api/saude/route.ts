import { NextResponse } from "next/server";
import { db } from "@/db";
import { sql } from "drizzle-orm";
export const preferredRegion = "iad1"; // junto do banco (us-east-1): pedido 13
export const dynamic = "force-dynamic";
export async function GET() {
  try { await db.execute(sql`select 1`); return NextResponse.json({ ok: true }); }
  catch (e) { return NextResponse.json({ ok: false, erro: String(e) }, { status: 500 }); }
}
