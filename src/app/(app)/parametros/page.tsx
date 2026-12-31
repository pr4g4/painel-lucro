import { asc } from "drizzle-orm";
import { schema, executar } from "@/db";
import { exigirSessao } from "@/lib/auth/sessao";
import { PARAMETROS_PADRAO } from "@/lib/calculo";
import { fmtDataHora } from "@/lib/formato";
import { paraInputLocal } from "@/lib/periodo-url";
import { novaVigencia, salvarFrente, trocarSenha } from "./acoes";
import { salvarManual, excluirManual, salvarCategoria, excluirCategoria } from "./acoes-manuais";
import { carregarManuaisCache, carregarCategoriasCache } from "@/lib/dados";
import { fmtNum } from "@/lib/formato";
import { FormGravar } from "@/components/form-gravar";
import { FormCreditoOpenAI } from "@/components/creditos-form";
import { eq, desc, sql } from "drizzle-orm";
import { salvarCustoFixo, excluirCustoFixo, registrarCaixa, importarHistoricoCaixa, excluirRegistroCaixa } from "./acoes-fixos-caixa";
import { carregarCustosFixos } from "@/lib/dados";
import { lerConfig, lerFones, mascararUrl, CHAVE_WEBHOOK, CHAVE_FONES } from "@/lib/config-segura";
import { salvarWebhookWhatsapp, removerWebhookWhatsapp, salvarTelefonesWhatsapp, enviarTesteWhatsapp } from "./acoes-whatsapp";
const FREQ: [string, string][] = [["unica", "única"], ["diaria", "diária"], ["semanal", "semanal"], ["mensal", "mensal"], ["trimestral", "trimestral"], ["semestral", "semestral"], ["anual", "anual"]];

export const dynamic = "force-dynamic";
const TZ = process.env.APP_TZ ?? "America/Sao_Paulo";
const ROTULO: Record<string, string> = {
  marco_zero: "Marco zero (ISO UTC)", imposto_meta_pct: "Imposto Meta (%)", taxa_zenith_pct: "Taxa Zenith (%)", taxa_zenith_fixa_mxn: "Taxa fixa Zenith (MX$)", taxa_zenith_fixa_brl: "Taxa fixa Zenith (R$)",
  cambio_zenith_pct: "Câmbio Zenith (%)", spread_cartao_pct: "Spread do cartão em dólar (%)", cambio_saque_provisao_pct: "Provisão do câmbio do saque (% por venda)", reserva_zenith_pct: "Reserva Zenith padrão (%)", imposto_lucro_pct: "Imposto sobre lucro (%)", imposto_lucro_base: "Base do imposto (a/b/c)", imposto_tiktok_pct: "Imposto TikTok (%)", meta_receita_mes: "Meta do mês: Receita Líquida (R$)", meta_lucro_mes: "Meta do mês: Lucro Líquido (R$)", kie_usd_por_credito: "kie.ai: US$ por crédito", kie_pacote_creditos: "kie.ai: créditos por pacote de recarga", alerta_saldo_horas: "Alerta de saldo: menos de N horas", alerta_saldo_usd: "Alerta de saldo: menos de US$ N", openai_precos_json: "OpenAI: preços por 1M tokens (JSON {modelo: [entrada, cache, saída]})",
};

export default async function Parametros({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const s = await exigirSessao();
  const edita = s.papel === "edita";
  const urlWhats = edita ? await lerConfig(CHAVE_WEBHOOK) : null; const fonesWhats = edita ? lerFones(await lerConfig(CHAVE_FONES)) : [];
  const [manuais, cats] = await Promise.all([carregarManuaisCache(), carregarCategoriasCache()]);
  // tabelas novas (migração 0009): se ainda não existirem, a tela abre sem essas seções
  const fixos = await carregarCustosFixos().catch(() => []);
  const regsCaixa = await executar((d) => d.select().from(schema.caixaRegistros).orderBy(desc(schema.caixaRegistros.data)).limit(40), 8000, "registros de caixa").catch(() => []);
  const editarFixo = typeof sp.editarFixo === "string" ? fixos.find((c) => String(c.id) === sp.editarFixo) : undefined;
  const editar = typeof sp.editar === "string" ? (await executar((d) => d.select().from(schema.lancamentosManuais).where(eq(schema.lancamentosManuais.id, Number(sp.editar))), 10000, "lançamento manual"))[0] : undefined;
  const socioEditar = editar ? String(((await executar((d) => d.execute(sql`select socio from lancamentos_manuais where id = ${editar.id}`), 8000, "sócio da retirada").catch(() => []) as unknown as { socio: string | null }[])[0]?.socio) ?? "") : "";
  const [params, frentes, usuarios] = await Promise.all([executar((d) => d.select().from(schema.parametros).orderBy(asc(schema.parametros.chave), asc(schema.parametros.vigenciaInicio)), 15000, "parâmetros"), executar((d) => d.select().from(schema.frentes).orderBy(asc(schema.frentes.ordem)), 15000, "frentes"), executar((d) => d.select({ usuario: schema.usuarios.usuario, nome: schema.usuarios.nome, papel: schema.usuarios.papel }).from(schema.usuarios), 15000, "usuários")]);
  const chaves = [...new Set([...Object.keys(PARAMETROS_PADRAO), "kie_usd_por_credito", ...params.map((p) => p.chave)])].filter((c) => c !== "marcacao_robo" && c !== "custos_fixos_semeado" && !c.endsWith("_semeadas") && !c.endsWith("_semeado")); // marcações do gráfico de IA não são parâmetros
  const agora = new Date();
  return (
    <>
      <h1 className="font-semibold">Parâmetros com vigência <span className="text-xs text-ink-3 font-normal">mudar hoje não altera período passado; a nova vigência começa na data informada</span></h1>
      <div className="flex flex-col gap-2">
        {chaves.map((chave) => {
          const hist = params.filter((p) => p.chave === chave);
          const vigente = hist.find((p) => !p.vigenciaFim);
          return (
            <details key={chave} className="card p-3 text-sm">
              <summary className="cursor-pointer flex flex-wrap gap-2 items-center"><b>{ROTULO[chave] ?? chave}</b><span className="num">{vigente ? `= ${vigente.valor}` : <span className="text-warn">sem vigência (parâmetro vencido/faltando)</span>}</span><span className="text-xs text-ink-3">{PARAMETROS_PADRAO[chave]?.observacao}</span></summary>
              <table className="tab mt-2"><thead><tr><th>Valor</th><th>Início</th><th>Fim</th><th>Observação</th></tr></thead><tbody>
                {hist.map((p) => <tr key={p.id}><td className="num">{p.valor}</td><td className="num">{fmtDataHora(p.vigenciaInicio, TZ, "dd/MM/yy HH:mm")}</td><td className="num">{p.vigenciaFim ? fmtDataHora(p.vigenciaFim, TZ, "dd/MM/yy HH:mm") : "vigente"}</td><td className="text-xs">{p.observacao}</td></tr>)}
              </tbody></table>
              {edita && <form action={novaVigencia} className="flex flex-wrap gap-2 items-end mt-2"><input type="hidden" name="chave" value={chave} /><input type="hidden" name="tz" value={TZ} />
                <label>Novo valor<br /><input name="valor" required /></label><label>Vale a partir de<br /><input type="datetime-local" name="inicio" required defaultValue={paraInputLocal(agora, TZ)} /></label><label>Observação<br /><input name="observacao" /></label><button className="btn btn-primary">Aplicar nova vigência</button></form>}
            </details>
          );
        })}
      </div>
      <h2 className="font-semibold mt-2">Frentes <span className="text-xs text-ink-3 font-normal">regra = expressão regular sobre o nome da campanha (sem mexer no código)</span></h2>
      <div className="card p-3 text-sm flex flex-col gap-2">
        {frentes.map((f) => <form key={f.id} action={salvarFrente} className="flex flex-wrap gap-2 items-center"><input type="hidden" name="id" value={f.id} /><input name="nome" defaultValue={f.nome} disabled={!edita} /><input name="regraCampanha" defaultValue={f.regraCampanha} className="w-64 font-mono" disabled={!edita} /><label className="flex items-center gap-1"><input type="checkbox" name="ativa" defaultChecked={f.ativa} disabled={!edita} />ativa</label>{edita && <button className="btn">salvar</button>}</form>)}
        {edita && <form action={salvarFrente} className="flex flex-wrap gap-2 items-center"><input name="nome" placeholder="nova frente" required /><input name="regraCampanha" placeholder="regra, ex.: NOVO\s*PRODUTO" className="w-64 font-mono" required /><label className="flex items-center gap-1"><input type="checkbox" name="ativa" defaultChecked />ativa</label><button className="btn btn-primary">cadastrar</button></form>}
      </div>
      <h2 id="manuais" className="font-semibold mt-2">Lançamentos manuais <span className="text-xs text-ink-3 font-normal">custos fixos (ZapData, operação), entradas e aportes; entram no lucro da inicial</span></h2>
      {edita && (
        <FormGravar acao={salvarManual} className="card p-3 grid grid-cols-2 md:grid-cols-4 gap-2 text-sm" botao={editar ? "Salvar alteração" : "Adicionar"} extra={editar ? <a href="/parametros#manuais" className="btn">cancelar</a> : undefined}>
          <input type="hidden" name="tz" value={TZ} />
          {editar && <input type="hidden" name="id" value={editar.id} />}
          <label>Tipo<select name="tipo" defaultValue={editar?.tipo ?? "saida"} className="w-full"><option value="saida">Saída (custo)</option><option value="entrada">Entrada</option><option value="aporte">Aporte de sócio (fora do lucro)</option><option value="retirada">Retirada de sócio (sai do caixa, não entra no lucro)</option></select></label>
          <label>Sócio <span className="text-ink-3">(só na retirada)</span><select name="socio" defaultValue={socioEditar} className="w-full"><option value="">Os dois (metade cada)</option><option value="erick">Erick</option><option value="ian">Ian</option></select></label>
          <label>Moeda<select name="moeda" defaultValue={editar?.moeda ?? "BRL"} className="w-full"><option>BRL</option><option>MXN</option><option>USD</option></select></label>
          <label>Valor<input name="valor" inputMode="decimal" required defaultValue={editar ? Number(editar.valor) : ""} className="w-full" /></label>
          <label>Categoria<select name="categoriaId" defaultValue={editar?.categoriaId ?? ""} className="w-full"><option value="">—</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}</select></label>
          <label className="col-span-2">Descrição<input name="descricao" defaultValue={editar?.descricao ?? ""} className="w-full" /></label>
          <label>Frequência<select name="frequencia" defaultValue={editar?.frequencia ?? "unica"} className="w-full">{FREQ.map(([v, r]) => <option key={v} value={v}>{r}</option>)}</select></label>
          <label>Começa em<input type="datetime-local" name="comecaEm" required defaultValue={editar ? paraInputLocal(editar.comecaEm, TZ) : paraInputLocal(agora, TZ)} className="w-full" /></label>
          <label>Termina em (opcional)<input type="datetime-local" name="terminaEm" defaultValue={editar?.terminaEm ? paraInputLocal(editar.terminaEm, TZ) : ""} className="w-full" /></label>
          <label>Status<select name="ativo" defaultValue={editar && !editar.ativo ? "pausado" : "ativo"} className="w-full"><option value="ativo">ativo</option><option value="pausado">pausado</option></select></label>
        </FormGravar>
      )}
      <div className="card overflow-x-auto">
        <table className="tab">
          <thead><tr><th>Tipo</th><th>Descrição</th><th>Categoria</th><th>Frequência</th><th>Começa</th><th>Status</th><th className="text-right">Valor</th>{edita && <th />}</tr></thead>
          <tbody>
            {manuais.map((m) => (
              <tr key={m.id} className={!m.ativo ? "text-ink-3" : ""}>
                <td>{m.tipo === "entrada" ? <span className="text-pos">entrada</span> : m.tipo === "aporte" ? "aporte" : m.tipo === "retirada" ? "retirada de sócio" : "saída"}</td><td>{m.descricao}</td><td>{m.categoria}</td>
                <td>{FREQ.find(([v]) => v === m.frequencia)?.[1]}</td><td className="num">{fmtDataHora(m.comecaEm, TZ, "dd/MM/yy HH:mm")}</td><td>{m.ativo ? "ativo" : "pausado"}</td>
                <td className="text-right num">{m.moeda} {fmtNum(m.valor)}</td>
                {edita && <td className="whitespace-nowrap"><a className="btn btn-mini mr-1" href={`/parametros?editar=${m.id}#manuais`}>editar</a><form action={excluirManual} className="inline"><input type="hidden" name="id" value={m.id} /><button className="btn btn-mini">excluir</button></form></td>}
              </tr>
            ))}
            {manuais.length === 0 && <tr><td colSpan={8} className="text-ink-3">Nenhum lançamento manual.</td></tr>}
          </tbody>
        </table>
      </div>
      <details className="card p-3 text-sm">
        <summary className="cursor-pointer font-semibold">Categorias e em qual linha do lucro cada uma entra</summary>
        <div className="mt-2 flex flex-col gap-1">
          {cats.map((c) => (
            <form key={c.id} action={salvarCategoria} className="flex flex-wrap gap-2 items-center">
              <input type="hidden" name="id" value={c.id} />
              <input name="nome" defaultValue={c.nome} disabled={!edita} />
              <select name="linhaDre" defaultValue={c.linhaDre} disabled={!edita}><option value="operacao">Operação</option><option value="zapdata">ZapData</option><option value="ia">IA</option></select>
              {edita && <><button className="btn btn-mini">salvar</button><button className="btn btn-mini" formAction={excluirCategoria}>excluir</button></>}
            </form>
          ))}
          {edita && <form action={salvarCategoria} className="flex flex-wrap gap-2 items-center mt-1"><input name="nome" placeholder="nova categoria" required /><select name="linhaDre" defaultValue="operacao"><option value="operacao">Operação</option><option value="zapdata">ZapData</option><option value="ia">IA</option></select><button className="btn btn-mini">adicionar</button></form>}
        </div>
      </details>
      <h2 id="fixos" className="font-semibold mt-2">Custos fixos recorrentes <span className="text-xs text-ink-3 font-normal">diluídos por dia no lucro; dólar converte pelo câmbio do dia mais o IOF do cartão (parâmetro iof_cartao_pct)</span></h2>
      {edita && (
        <FormGravar acao={salvarCustoFixo} className="card p-3 grid grid-cols-2 md:grid-cols-4 gap-2 text-sm" botao={editarFixo ? "Salvar alteração" : "Adicionar"} extra={editarFixo ? <a href="/parametros#fixos" className="btn">cancelar</a> : undefined}>
          {editarFixo && <input type="hidden" name="id" value={editarFixo.id} />}
          <label className="col-span-2 md:col-span-1">Nome<input name="nome" required defaultValue={editarFixo?.nome ?? ""} className="w-full" /></label>
          <label>Valor<input name="valor" inputMode="decimal" required defaultValue={editarFixo ? String(editarFixo.valor).replace(".", ",") : ""} className="w-full" placeholder="0" /></label>
          <label>Moeda<select name="moeda" defaultValue={editarFixo?.moeda ?? "BRL"} className="w-full"><option value="BRL">R$ BRL</option><option value="USD">US$ USD</option></select></label>
          <label>Cobrança<select name="periodicidade" defaultValue={editarFixo?.periodicidade ?? "mensal"} className="w-full"><option value="mensal">mensal</option><option value="anual">anual</option></select></label>
          <label>Dia da cobrança<input name="diaCobranca" type="number" min={1} max={31} required defaultValue={editarFixo?.diaCobranca ?? 1} className="w-full" /></label>
          <label>Início<input type="date" name="inicio" required defaultValue={editarFixo?.inicio ?? paraInputLocal(agora, TZ).slice(0, 10)} className="w-full" /></label>
          <label>Fim (opcional)<input type="date" name="fim" defaultValue={editarFixo?.fim ?? ""} className="w-full" /></label>
          <label>Status<select name="ativo" defaultValue={editarFixo && !editarFixo.ativo ? "pausado" : "ativo"} className="w-full"><option value="ativo">ativo</option><option value="pausado">pausado</option></select></label>
        </FormGravar>
      )}
      <div className="card overflow-x-auto">
        <table className="tab">
          <thead><tr><th>Nome</th><th className="text-right">Valor</th><th>Cobrança</th><th>Dia</th><th>Início</th><th>Fim</th><th>Status</th>{edita && <th />}</tr></thead>
          <tbody>
            {fixos.map((c) => (
              <tr key={c.id} className={!c.ativo ? "text-ink-3" : ""}>
                <td>{c.nome}{!(c.valor > 0) && c.ativo && <span className="text-warn text-xs"> · preencher valor</span>}</td>
                <td className="text-right num">{c.moeda === "USD" ? "US$" : "R$"} {fmtNum(c.valor)}</td><td>{c.periodicidade}</td><td className="num">{c.diaCobranca}</td>
                <td className="num">{c.inicio.split("-").reverse().join("/")}</td><td className="num">{c.fim ? c.fim.split("-").reverse().join("/") : "—"}</td><td>{c.ativo ? "ativo" : "pausado"}</td>
                {edita && <td className="whitespace-nowrap"><a className="btn btn-mini mr-1" href={`/parametros?editarFixo=${c.id}#fixos`}>editar</a><form action={excluirCustoFixo} className="inline"><input type="hidden" name="id" value={c.id} /><button className="btn btn-mini">excluir</button></form></td>}
              </tr>
            ))}
            {fixos.length === 0 && <tr><td colSpan={8} className="text-ink-3">Nenhum custo fixo cadastrado.</td></tr>}
          </tbody>
        </table>
      </div>
      {edita && (
        <details id="whatsapp" className="card p-3 text-sm">
          <summary className="cursor-pointer font-semibold">WhatsApp: resumo diário e alertas <span className="text-xs text-ink-3 font-normal">fluxo “PAINEL - Resumo diário (webhook)” do ZapData; substitui o CallMeBot</span></summary>
          <div className="grid gap-2 md:grid-cols-2 mt-2">
            <div className="grid gap-2">
              <FormGravar acao={salvarWebhookWhatsapp} className="grid gap-2" botao="Salvar URL">
                <label>URL do webhook (com token)<input name="url" type="password" autoComplete="off" placeholder={urlWhats ? "já salva — cole outra para trocar" : "https://…"} className="w-full" /></label>
                <div className="text-xs text-ink-3">{urlWhats ? <>Salva: <span className="num">{mascararUrl(urlWhats)}</span></> : "Ainda não salva."} A URL nunca aparece de novo na tela nem nos logs.</div>
              </FormGravar>
              {urlWhats && <form action={removerWebhookWhatsapp}><button className="btn btn-mini">Remover URL</button></form>}
            </div>
            <FormGravar acao={salvarTelefonesWhatsapp} className="grid gap-2" botao="Salvar telefones">
              <label>Telefones (55 + DDD + número, um por linha)<textarea name="fones" rows={3} defaultValue={fonesWhats.length ? fonesWhats.join("\n") : "5547991498006"} className="w-full" /></label>
            </FormGravar>
            <FormGravar acao={enviarTesteWhatsapp} className="grid gap-2" botao="Enviar teste agora" botaoPendente="Enviando…"><span className="text-xs text-ink-3">Manda uma mensagem de teste para todos os telefones acima.</span></FormGravar>
            <div className="text-xs text-ink-3">Envios: resumo às 22h (o dia) e às 9h (fechamento de ontem), horário de Brasília. Alertas: fonte parada há mais de 30 min, saldo fora da Zenith que não aguenta 2 dias de anúncio, número de WhatsApp chegando a 45 de 55, venda sem câmbio. Repetição: parâmetro alerta_repeticao_h.</div>
          </div>
        </details>
      )}
      <h2 id="caixa" className="font-semibold mt-2">Caixa <span className="text-xs text-ink-3 font-normal">o que está livre e o que está preso; a inicial parte do último saldo conferido na Zenith</span></h2>
      {edita ? (
        <div className="grid gap-2 md:grid-cols-2">
          <FormGravar acao={registrarCaixa} className="card p-3 grid grid-cols-2 gap-2 text-sm" botao="Registrar saldo conferido">
            <input type="hidden" name="tipo" value="saldo_zenith" /><input type="hidden" name="tz" value={TZ} />
            <b className="col-span-2">Saldo conferido na Zenith (MX$) <span className="text-xs text-ink-3 font-normal">o painel parte dele</span></b>
            <label className="col-span-2">Disponível para saque<input name="valor" inputMode="decimal" required className="w-full" /></label>
            <label>A liberar (processando)<input name="aLiberar" inputMode="decimal" defaultValue="0" className="w-full" /></label>
            <label>até (última liberação)<input type="date" name="aLiberarAte" className="w-full" /></label>
            <label>Reserva<input name="reserva" inputMode="decimal" defaultValue="0" className="w-full" /></label>
            <label>até (última liberação)<input type="date" name="reservaAte" className="w-full" /></label>
            <label className="col-span-2">Data e hora da conferência<input type="datetime-local" name="data" required defaultValue={paraInputLocal(agora, TZ)} className="w-full" /></label>
          </FormGravar>
          <FormGravar acao={registrarCaixa} className="card p-3 grid grid-cols-2 gap-2 text-sm" botao="Registrar antecipação">
            <input type="hidden" name="tipo" value="antecipacao" /><input type="hidden" name="tz" value={TZ} />
            <b className="col-span-2">Antecipação de recebíveis (MX$) <span className="text-xs text-ink-3 font-normal">a taxa vira custo financeiro</span></b>
            <label>Bruto antecipado<input name="valor" inputMode="decimal" required className="w-full" /></label>
            <label>Taxa<input name="valor2" inputMode="decimal" required className="w-full" /></label>
            <label className="col-span-2">Data e hora<input type="datetime-local" name="data" required defaultValue={paraInputLocal(agora, TZ)} className="w-full" /></label>
          </FormGravar>
          <FormGravar acao={registrarCaixa} className="card p-3 grid grid-cols-2 gap-2 text-sm" botao="Registrar saque">
            <input type="hidden" name="tipo" value="saque_zenith" /><input type="hidden" name="tz" value={TZ} />
            <b className="col-span-2">Saque da Zenith <span className="text-xs text-ink-3 font-normal">a diferença para o câmbio do dia vira custo</span></b>
            <label>MX$ debitado<input name="valor" inputMode="decimal" required className="w-full" /></label>
            <label>R$ recebido no PIX<input name="valor2" inputMode="decimal" required className="w-full" /></label>
            <label className="col-span-2">Data e hora<input type="datetime-local" name="data" required defaultValue={paraInputLocal(agora, TZ)} className="w-full" /></label>
          </FormGravar>
          <FormGravar acao={registrarCaixa} className="card p-3 grid grid-cols-2 gap-2 text-sm" botao="Registrar saldo">
            <input type="hidden" name="tipo" value="saldo_fora" /><input type="hidden" name="tz" value={TZ} />
            <b className="col-span-2">Fora da Zenith (R$)</b>
            <label>Conta da empresa<input name="valor" inputMode="decimal" required className="w-full" /></label>
            <label>Crédito no cartão<input name="valor2" inputMode="decimal" required defaultValue="0" className="w-full" /></label>
            <label className="col-span-2">Data e hora<input type="datetime-local" name="data" required defaultValue={paraInputLocal(agora, TZ)} className="w-full" /></label>
          </FormGravar>
        </div>
      ) : <div className="card p-3 text-sm text-ink-3">só quem edita registra</div>}
      {edita && (
        <details className="card p-3 text-sm">
          <summary className="cursor-pointer font-semibold">Importar histórico de antecipações e saques (colar linhas)</summary>
          <FormGravar acao={importarHistoricoCaixa} className="mt-2 flex flex-col gap-2" botao="Importar">
            <label>Antecipações: <span className="text-ink-3">uma por linha, <code>data; bruto MX$; taxa MX$</code>, ex.: <code>2026-12-04 15:43; 3.128,74; 62,57</code></span>
              <textarea name="antecipacoes" rows={5} className="w-full" /></label>
            <label>Saques: <span className="text-ink-3">uma por linha, <code>data; MX$ debitado; R$ recebido</code>, ex.: <code>2026-12-08 00:49; 13.918,05; 3.821,39</code></span>
              <textarea name="saques" rows={5} className="w-full" /></label>
            <span className="text-xs text-ink-3">Horário de Brasília. Linha repetida não duplica; se alguma linha estiver errada, nada é gravado.</span>
          </FormGravar>
        </details>
      )}
      <div className="card overflow-x-auto">
        <table className="tab">
          <thead><tr><th>Data</th><th>Registro</th><th className="text-right">Valor</th><th className="text-right">Segundo valor</th>{edita && <th />}</tr></thead>
          <tbody>
            {regsCaixa.map((r) => (
              <tr key={r.id}>
                <td className="num whitespace-nowrap">{fmtDataHora(r.data, TZ, "dd/MM/yy HH:mm")}</td>
                <td>{r.tipo === "saque_zenith" ? "saque da Zenith (MX$ debitado · R$ recebido)" : r.tipo === "antecipacao" ? "antecipação (bruto · taxa, MX$)" : r.tipo === "saldo_zenith" ? `saldo conferido na Zenith (disponível · em processamento${r.reservaAte ? `; reserva até ${String(r.reservaAte).split("-").reverse().join("/")}` : ""})` : "fora da Zenith (conta da empresa · crédito no cartão)"}</td>
                <td className="text-right num">{r.moeda === "MXN" ? "MX$" : "R$"} {fmtNum(Number(r.valor))}</td>
                <td className="text-right num">{r.valor2 != null ? `${r.tipo === "saque_zenith" ? "R$" : r.moeda === "MXN" ? "MX$" : "R$"} ${fmtNum(Number(r.valor2))}` : "—"}</td>
                {edita && <td><form action={excluirRegistroCaixa} className="inline"><input type="hidden" name="id" value={r.id} /><button className="btn btn-mini">excluir</button></form></td>}
              </tr>
            ))}
            {regsCaixa.length === 0 && <tr><td colSpan={5} className="text-ink-3">Nenhum registro de caixa ainda.</td></tr>}
          </tbody>
        </table>
      </div>
      <h2 id="creditos" className="font-semibold mt-2">Créditos das IAs <span className="text-xs text-ink-3 font-normal">OpenAI não informa saldo pela API: registre aqui a recarga ou o saldo conferido no painel de Billing para zerar o erro do estimado</span></h2>
      <div className="card p-3 text-sm">{edita ? <FormCreditoOpenAI tz={TZ} agoraLocal={paraInputLocal(agora, TZ)} /> : <span className="text-ink-3">só quem edita registra</span>}</div>
      <h2 className="font-semibold mt-2">Usuários</h2>
      <div className="card p-3 text-sm flex flex-col gap-2">
        {usuarios.map((u) => <form key={u.usuario} action={trocarSenha} className="flex flex-wrap gap-2 items-center"><span className="w-40">{u.nome} ({u.usuario}) · {u.papel === "edita" ? "edita" : "só vê"}</span>{(edita || u.usuario === s.usuario) && <><input type="hidden" name="usuario" value={u.usuario} /><input type="password" name="nova" placeholder="nova senha" minLength={6} required /><button className="btn">trocar senha</button></>}</form>)}
      </div>
    </>
  );
}
