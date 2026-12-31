"use server";
import { revalidatePath } from "next/cache";
import { exigirSessao } from "@/lib/auth/sessao";
import { gravarConfig, apagarConfig, lerConfig, lerFones, CHAVE_WEBHOOK, CHAVE_FONES } from "@/lib/config-segura";
import { zapDataFluxo } from "@/alertas/provedores";

export type EstadoGravar = { ok: boolean; mensagem: string } | undefined;

/** Só o Erick (papel "edita"). A URL tem token: é gravada no banco e nunca devolvida nem registrada em log. */
export async function salvarWebhookWhatsapp(_prev: EstadoGravar, form: FormData): Promise<EstadoGravar> {
  try {
    await exigirSessao("edita");
    const url = String(form.get("url") ?? "").trim();
    if (!url) throw new Error("cole a URL do webhook");
    if (!/^https:\/\/[^\s]+$/.test(url)) throw new Error("a URL precisa começar com https://");
    await gravarConfig(CHAVE_WEBHOOK, url);
    revalidatePath("/parametros"); revalidatePath("/avisos");
    return { ok: true, mensagem: "URL salva (fica mascarada). Use “Enviar teste agora”." };
  } catch (e) { return { ok: false, mensagem: e instanceof Error ? e.message : "erro ao salvar" }; }
}
export async function removerWebhookWhatsapp(): Promise<void> {
  await exigirSessao("edita");
  await apagarConfig(CHAVE_WEBHOOK); revalidatePath("/parametros");
}
export async function salvarTelefonesWhatsapp(_prev: EstadoGravar, form: FormData): Promise<EstadoGravar> {
  try {
    await exigirSessao("edita");
    const fones = lerFones(String(form.get("fones") ?? ""));
    if (!fones.length) throw new Error("informe ao menos um telefone (com 55, só dígitos)");
    if (fones.some((f) => !/^55\d{10,11}$/.test(f))) throw new Error("cada telefone deve ter 55 + DDD + número, só dígitos");
    await gravarConfig(CHAVE_FONES, fones.join("\n"));
    revalidatePath("/parametros");
    return { ok: true, mensagem: `${fones.length} telefone(s) salvo(s).` };
  } catch (e) { return { ok: false, mensagem: e instanceof Error ? e.message : "erro ao salvar" }; }
}
export async function enviarTesteWhatsapp(): Promise<EstadoGravar> {
  try {
    const s = await exigirSessao("edita");
    const [url, fones] = [await lerConfig(CHAVE_WEBHOOK), lerFones(await lerConfig(CHAVE_FONES))];
    if (!url) throw new Error("salve a URL do webhook primeiro");
    if (!fones.length) throw new Error("salve os telefones primeiro");
    await zapDataFluxo(url, fones).enviar(`✅ Painel de Lucro: teste de envio por ${s.nome ?? s.usuario ?? "usuário"} às ${new Date().toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo" })}.`);
    return { ok: true, mensagem: `Teste enviado para ${fones.length} telefone(s).` };
  } catch (e) { return { ok: false, mensagem: e instanceof Error ? e.message : "falha no teste" }; }
}
