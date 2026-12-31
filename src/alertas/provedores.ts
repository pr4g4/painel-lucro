/**
 * Provedores de envio de WhatsApp (plugáveis). Escolha por WHATSAPP_PROVEDOR: "callmebot" (padrão) ou "zapdata".
 *  - CallMeBot (grátis): WHATSAPP_ALERTA_FONE (ex.: 5547991498006) e CALLMEBOT_APIKEY.
 *  - ZapData/webhook genérico: ZAPDATA_ALERTA_URL (POST JSON { phone, message }) e opcional ZAPDATA_ALERTA_TOKEN (Authorization: Bearer).
 * Sem variáveis: `configurado()` é false e nada é enviado (Avisos mostra "alerta WhatsApp não configurado").
 */
export interface Provedor { nome: string; configurado(): boolean; faltando(): string[]; enviar(texto: string): Promise<void>; }

export const callMeBot: Provedor = {
  nome: "CallMeBot",
  faltando: () => ["WHATSAPP_ALERTA_FONE", "CALLMEBOT_APIKEY"].filter((v) => !process.env[v]),
  configurado() { return this.faltando().length === 0; },
  async enviar(texto) {
    const fone = (process.env.WHATSAPP_ALERTA_FONE ?? "").replace(/\D/g, "");
    const url = `https://api.callmebot.com/whatsapp.php?phone=${encodeURIComponent(fone)}&text=${encodeURIComponent(texto)}&apikey=${encodeURIComponent(process.env.CALLMEBOT_APIKEY ?? "")}`;
    const r = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
    const corpo = await r.text();
    if (!r.ok || /error|invalid|not valid/i.test(corpo)) throw new Error(`CallMeBot HTTP ${r.status}: ${corpo.slice(0, 160)}`);
  },
};

export const zapData: Provedor = {
  nome: "ZapData (webhook)",
  faltando: () => ["ZAPDATA_ALERTA_URL", "WHATSAPP_ALERTA_FONE"].filter((v) => !process.env[v]),
  configurado() { return this.faltando().length === 0; },
  async enviar(texto) {
    const r = await fetch(process.env.ZAPDATA_ALERTA_URL!, {
      method: "POST", cache: "no-store", signal: AbortSignal.timeout(20_000),
      headers: { "content-type": "application/json", ...(process.env.ZAPDATA_ALERTA_TOKEN ? { Authorization: `Bearer ${process.env.ZAPDATA_ALERTA_TOKEN}` } : {}) },
      body: JSON.stringify({ phone: (process.env.WHATSAPP_ALERTA_FONE ?? "").replace(/\D/g, ""), message: texto }),
    });
    if (!r.ok) throw new Error(`ZapData HTTP ${r.status}: ${(await r.text()).slice(0, 160)}`);
  },
};

export function provedorAtual(): Provedor {
  return (process.env.WHATSAPP_PROVEDOR ?? "callmebot").toLowerCase() === "zapdata" ? zapData : callMeBot;
}

/** Fluxo "PAINEL - Resumo diário (webhook)" do ZapData (pedido 18): POST JSON { telefone, phone, mensagem } para CADA telefone. A URL tem token e nunca aparece em erro/log. */
export function zapDataFluxo(url: string, fones: string[]): Provedor {
  return {
    nome: "ZapData (fluxo webhook)",
    faltando: () => [...(url ? [] : ["URL do webhook"]), ...(fones.length ? [] : ["telefones"])],
    configurado() { return this.faltando().length === 0; },
    async enviar(texto) {
      const falhas: string[] = [];
      for (const fone of fones) {
        try {
          const r = await fetch(url, { method: "POST", cache: "no-store", signal: AbortSignal.timeout(20_000), headers: { "content-type": "application/json" }, body: JSON.stringify({ telefone: fone, phone: fone, mensagem: texto }) });
          if (!r.ok) falhas.push(`${fone.slice(-4)}: HTTP ${r.status}`);
        } catch (e) { falhas.push(`${fone.slice(-4)}: ${e instanceof Error && e.name === "TimeoutError" ? "tempo esgotado" : "falha de rede"}`); }
      }
      if (falhas.length) throw new Error(`ZapData webhook: ${falhas.join("; ")}`);
    },
  };
}

/** Provedor em uso: o fluxo do ZapData salvo em /parametros substitui o CallMeBot; sem ele, vale o provedor por variável de ambiente. */
export async function resolverProvedor(): Promise<Provedor> {
  const { lerConfig, lerFones, CHAVE_WEBHOOK, CHAVE_FONES } = await import("@/lib/config-segura");
  const [url, fones] = await Promise.all([lerConfig(CHAVE_WEBHOOK), lerConfig(CHAVE_FONES)]);
  return url ? zapDataFluxo(url, lerFones(fones)) : provedorAtual();
}
