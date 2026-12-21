import { describe, it, expect } from "vitest";
import { interpretarCaixa } from "../src/coletores/zenith-caixa";
import { interpretarEvento, coletarIds } from "../src/coletores/zenith-webhook";
import { mesclaPlausivel } from "../src/coletores/zenith";

const t0 = new Date("2026-12-20T16:05:00Z");
const venda = (metodo: string, pagador: string | null, quando = t0) => ({ moeda: "MXN", aprovadaEm: quando, payload: { metodo, pagador } });

describe("caixa automático pelo webhook (pedido 13)", () => {
  it("saque concluído vira registro com MX$ e R$ do evento; antecipação traz bruto e taxa", () => {
    const s = interpretarCaixa("withdrawal.completed", { id: "wd_1", amount: 1_000_000, currency: "MXN", netAmountBrl: 270_000, completedAt: "2026-12-19T13:23:00Z" }, null);
    expect(s).toMatchObject({ tipo: "saque_zenith", id: "wd_1", mxn: 10000, brl: 2700, moeda: "MXN" });
    const a = interpretarCaixa("advance.completed", { id: "ad_9", amount: 600_000, fee: 12_000, currency: "MXN", completedAt: "2026-12-13T05:00:00Z" }, null);
    expect(a).toMatchObject({ tipo: "antecipacao", mxn: 6000, taxaMxn: 120 });
  });
  it("evento ainda não concluído, sem valor ou em outra moeda é ignorado; evento de venda não é de caixa", () => {
    expect(interpretarCaixa("withdrawal.created", { id: "x", amount: 100, currency: "MXN", status: "pending" }, null)).toMatchObject({ ignorar: expect.stringMatching(/aguardando/) });
    expect(interpretarCaixa("withdrawal.completed", { id: "x", currency: "MXN" }, null)).toMatchObject({ ignorar: expect.stringMatching(/valor/) });
    expect(interpretarCaixa("withdrawal.completed", { id: "x", amount: 100, currency: "ARS" }, null)).toMatchObject({ ignorar: expect.stringMatching(/ARS/) });
    expect(interpretarCaixa("payment.captured", { id: "p", amount: 8000, currency: "MXN" }, null)).toBeNull();
  });
});

describe("eventos reais da Zenith: payout.* e merchant.financial_adjustment (pedido 14)", () => {
  it("payout.paid registra o saque; requested/processing esperam; ajuste com 'antecipação' no texto vira antecipação; outro ajuste pede conferência", () => {
    expect(interpretarCaixa("payout.paid", { id: "po_1", amount: 1_035_208, currency: "MXN", paidAt: "2026-12-14T10:00:00Z" }, null)).toMatchObject({ tipo: "saque_zenith", mxn: 10352.08 });
    expect(interpretarCaixa("payout.requested", { id: "po_1", amount: 100, currency: "MXN" }, null)).toMatchObject({ ignorar: expect.stringMatching(/aguardando/) });
    expect(interpretarCaixa("payout.processing", { id: "po_1", amount: 100, currency: "MXN" }, null)).toMatchObject({ ignorar: expect.stringMatching(/aguardando/) });
    expect(interpretarCaixa("merchant.financial_adjustment", { id: "aj1", type: "Antecipação de recebíveis", amount: 600_060, fee: 12_001, currency: "MXN", createdAt: "2026-12-13T05:04:00Z" }, null)).toMatchObject({ tipo: "antecipacao", mxn: 6000.6, taxaMxn: 120.01 });
    expect(interpretarCaixa("merchant.financial_adjustment", { id: "aj2", type: "correção", amount: 500, currency: "MXN" }, null)).toMatchObject({ conferir: true });
  });
});

describe("venda faltando: dedup mais estrita (pedido 13)", () => {
  it("OXXO e depósito SPEI de mesmo valor em minutos próximos são vendas diferentes", () => {
    expect(mesclaPlausivel(venda("oxxo", null), new Date(t0.getTime() + 60_000), "spei", "MXN", null)).toBe(false);
    expect(mesclaPlausivel(venda("spei", null), new Date(t0.getTime() + 60_000), "oxxo", "MXN", null)).toBe(false);
  });
  it("sem pagador conhecido só vale a janela de 2 min; com pagador dos dois lados vale a larga", () => {
    expect(mesclaPlausivel(venda("spei", null), new Date(t0.getTime() + 90_000), "spei", "MXN", null)).toBe(true);
    expect(mesclaPlausivel(venda("spei", null), new Date(t0.getTime() + 5 * 60_000), "spei", "MXN", null)).toBe(false);
    expect(mesclaPlausivel(venda("spei", "ana lopez"), new Date(t0.getTime() + 5 * 60_000), "spei", "MXN", "ana lopez")).toBe(true);
  });
  it("ids genéricos (comerciante, produto, carteira…) não ligam vendas diferentes", () => {
    const ids = coletarIds({ id: "pay_1234", merchantId: "m_5555", productId: "prod_7777", walletId: "w_8888", paymentId: "pay_1234", depositId: "dep_4321" });
    expect(ids).toEqual(expect.arrayContaining(["pay_1234", "dep_4321"]));
    expect(ids).not.toContain("m_5555"); expect(ids).not.toContain("prod_7777"); expect(ids).not.toContain("w_8888");
  });
});

describe("geradas = tentativas da Zenith (pedido 13)", () => {
  it("checkout.created é tentativa gerada (marcador cancelada+soCheckout); checkout.canceled e payment.failed/canceled são tentativas canceladas", () => {
    const c = interpretarEvento({ type: "checkout.created", data: { id: "chk_1", amount: 8000, currency: "MXN" } }, null, null, "e0");
    expect(c.ok && c.venda.status).toBe("cancelada"); expect(c.ok && (c.venda.payload as { soCheckout?: boolean }).soCheckout).toBe(true);
    for (const t of ["checkout.canceled", "payment.failed", "payment.canceled"]) { const r = interpretarEvento({ type: t, data: { id: "x_1234", amount: 8000, currency: "MXN" } }, null, null, "e"); expect(r.ok && r.venda.status).toBe("cancelada"); }
    const semValor = interpretarEvento({ type: "checkout.created", data: { id: "chk_2" } }, null, null, "e1");
    expect(semValor).toMatchObject({ ok: false, desconhecido: false }); // sem valor não abre aviso de formato desconhecido
  });
  it("evento de pagamento expirado/falho vira tentativa cancelada (conta nas geradas, não na receita)", () => {
    const r = interpretarEvento({ type: "payment.expired", data: { id: "pay_exp1", amount: 8000, currency: "MXN", paymentMethod: "oxxo", createdAt: "2026-12-20T15:00:00Z" } }, null, null, "ev1");
    expect(r.ok && r.venda.status).toBe("cancelada");
    expect(r.ok && r.venda.aprovadaEm).toBeNull();
  });
});
