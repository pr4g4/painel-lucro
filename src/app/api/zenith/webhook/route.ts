import { NextResponse, type NextRequest } from "next/server";
import { invalidarDados } from "@/lib/cache";
import { eq } from "drizzle-orm";
import { db, schema, executar } from "@/db";
import { lerCabecalhos, verificarAssinatura, type EventoZenith } from "@/coletores/zenith-webhook";
import { aplicarEvento } from "@/coletores/zenith-aplicar";
import { abrirAviso } from "@/coletores/base";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export const preferredRegion = "iad1"; // junto do banco (us-east-1): pedido 13

/**
 * POST /api/zenith/webhook — ver contrato em src/coletores/zenith-webhook.ts.
 * Ordem: lê o CORPO BRUTO → verifica assinatura (401 se falhar) → grava o evento (idempotente por X-Zenith-Event-Id)
 * → aplica na tabela `vendas` → 200. Reenvio do mesmo evento devolve 200 sem reprocessar.
 */
export async function POST(req: NextRequest) {
  // 0) CORPO BRUTO primeiro (antes de qualquer parse): a assinatura é calculada sobre os bytes exatos recebidos
  const corpoBruto = await req.text();
  const h = lerCabecalhos((n) => req.headers.get(n));
  const segredo = process.env.ZENITH_WEBHOOK_SECRET ?? "";
  const v = verificarAssinatura(h, corpoBruto, segredo);
  if (!v.ok) {
    // grava a rejeição para auditoria (corpo bruto + headers X-Zenith-*; nunca o segredo). Id próprio para não bloquear o reenvio válido.
    const headersZenith: Record<string, string> = {};
    req.headers.forEach((val, k) => { if (k.toLowerCase().startsWith("x-zenith-")) headersZenith[k] = val; });
    const idRejeicao = `${h.eventId ?? "sem-id"}#rejeitado#${Date.now()}`;
    await executar((d) => d.insert(schema.zenithEventos).values({
      eventoId: idRejeicao, tipo: h.eventType ?? "desconhecido", timestampZenith: v.diag.timestampLido != null ? new Date(v.diag.unidadeTimestamp === "ms" ? v.diag.timestampLido : v.diag.timestampLido * 1000) : null,
      assinaturaOk: false, processado: false, resultado: `401: ${v.motivo}`, vendaIdOrigem: null,
      payload: { corpoBruto, headers: headersZenith, diagnostico: v.diag },
    }).onConflictDoNothing()).catch(() => {});
    await abrirAviso("webhook_rejeitado", "zenith", `Webhook da Zenith rejeitado (401): ${v.motivo}. Veja zenith_eventos (evento ${idRejeicao}).`).catch(() => {});
    return NextResponse.json({ erro: "não autorizado", motivo: v.motivo }, { status: 401 });
  }

  let ev: EventoZenith;
  try { ev = JSON.parse(corpoBruto); } catch { ev = {}; }
  const eventoId = h.eventId!;
  const tsZenith = Number(h.timestamp);
  const timestampZenith = Number.isFinite(tsZenith) ? new Date(tsZenith > 1e12 ? tsZenith : tsZenith * 1000) : null;
  const payload = corpoBruto.length > 0 && Object.keys(ev).length ? ev : { corpoBruto };

  // 1) grava o evento bruto; se já existe, é reenvio → 200 sem reprocessar
  // Pedido 16: o evento NUNCA pode se perder. Prazo curto por tentativa (6 s) e até 3 tentativas com pausa dentro dos 30 s da função;
  // se o banco continuar fora, responde 503 para a Zenith reenviar o mesmo evento (a gravação é idempotente por X-Zenith-Event-Id).
  let inserido: { id: number }[] | null = null; let ultimoErro = "";
  for (let i = 1; i <= 3 && inserido == null; i++) {
    try {
      inserido = await executar((d) => d.insert(schema.zenithEventos)
        .values({ eventoId, tipo: String(ev.type ?? h.eventType ?? "desconhecido"), timestampZenith, assinaturaOk: true, payload: { ...payload, _assinatura: v.variante } })
        .onConflictDoNothing().returning({ id: schema.zenithEventos.id }), 6000, "webhook: gravar evento");
    } catch (e) {
      ultimoErro = e instanceof Error ? e.message : String(e);
      console.warn(`[webhook] gravar evento ${eventoId} falhou (tentativa ${i}/3): ${ultimoErro}`);
      if (i < 3) await new Promise((r) => setTimeout(r, 1500 * i));
    }
  }
  if (inserido == null) {
    await abrirAviso("coleta_falhou", "zenith", `Webhook da Zenith (evento ${eventoId}) NÃO foi gravado: ${ultimoErro}. A Zenith deve reenviar; se não reenviar, importe o CSV de Conciliação do dia.`).catch(() => {});
    return NextResponse.json({ erro: "banco indisponível, reenvie", eventoId }, { status: 503, headers: { "Retry-After": "30" } });
  }
  if (inserido.length === 0) return NextResponse.json({ ok: true, duplicado: true });
  const linhaId = inserido[0].id;

  // 2) interpreta e aplica (mesma lógica do reprocessamento)
  let resultado = "";
  let vendaIdOrigem: string | null = null;
  try {
    const r = await aplicarEvento(ev, h.eventType, h.timestamp, eventoId);
    resultado = r.resultado; vendaIdOrigem = r.vendaIdOrigem;
  } catch (e) {
    resultado = `erro: ${e instanceof Error ? e.message : String(e)}`;
    if (/sem câmbio/.test(resultado)) await abrirAviso("sem_cambio", "zenith", `Venda da Zenith sem taxa de câmbio (evento ${eventoId}): ${resultado.replace(/^erro: /, "")}. Fica fora da receita até a taxa chegar; a próxima coleta de câmbio (10 min) tenta de novo.`);
    else await abrirAviso("coleta_falhou", "zenith", `Webhook da Zenith (evento ${eventoId}) falhou ao aplicar: ${resultado}. Será reprocessado automaticamente na próxima coleta de câmbio.`);
  }
  await executar((d) => d.update(schema.zenithEventos).set({ processado: !resultado.startsWith("erro"), resultado, vendaIdOrigem }).where(eq(schema.zenithEventos.id, linhaId)));
  await executar((d) => d.insert(schema.coletas).values({ fonte: "zenith", terminadaEm: new Date(), ok: !resultado.startsWith("erro"), registros: 1, detalhe: { eventoId, resultado } }));
  invalidarDados();
  // o resumo da inicial NÃO é recalculado aqui (pedido 4): a próxima coleta, em até 10 min, faz isso
  return NextResponse.json({ ok: true, resultado });
}

export async function GET() {
  return NextResponse.json({ ok: true, nota: "Webhook da Zenith: use POST com X-Zenith-Event-Id, X-Zenith-Event-Type, X-Zenith-Timestamp e X-Zenith-Signature." });
}

export { db };
