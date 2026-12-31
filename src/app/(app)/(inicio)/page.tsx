import { Suspense } from "react";
import { formatInTimeZone } from "date-fns-tz";
import { alertaSaldo } from "@/lib/calculo";
import { fontesAtrasadas } from "@/lib/hoje";
import { paisDaMoeda } from "@/lib/moedas";
import { nivelAtendimento } from "@/lib/atendimentos";
import { resumoDaInicial, propsSeletorDe } from "@/lib/resumos";
import type { EstadoColeta } from "@/lib/dados";
import { diaBrasilia } from "@/coletores/base";
import { fmtMoeda, fmtMXN, fmtUSD, fmtHorasRestantes, fmtPctSimples } from "@/lib/formato";
import { SeletorCompacto } from "@/components/seletor-compacto";
import { NumeroAnimado } from "@/components/numero-animado";
import { StatusLinha } from "@/components/status-linha";
import { AreaAcumulado } from "@/components/area-acumulado";
import { Vivo } from "@/components/vivo";
import { Entretem } from "@/components/entretem";
import { GuardarUltimoBom } from "@/components/ultimo-bom";
import { FaixaAtraso } from "@/components/faixa-atraso";
import { textoVariacao } from "@/components/metrica";
import type { Params } from "@/lib/periodo-url";

export const dynamic = "force-dynamic";

/** Página inicial: a única tela de números do painel (13/11). Lê o resumo PRONTO gravado pela coleta; só calcula na hora em período fora do padrão. */
export default async function Inicio({ searchParams }: { searchParams: Promise<Params> }) {
  const sp = await searchParams;
  const { r, estado } = await resumoDaInicial(sp);
  const { temBaseAnterior, taxaMxn } = r;
  const coletas = new Map<string, EstadoColeta>(Object.entries(r.coletas).map(([f, c]) => [f, { ...c, ultima: new Date(c.ultima), ultimaOk: c.ultimaOk ? new Date(c.ultimaOk) : null }]));
  const creditos = r.creditos ? { ...r.creditos, kie: { ...r.creditos.kie, lidoEm: r.creditos.kie.lidoEm ? new Date(r.creditos.kie.lidoEm) : null }, openai: { ...r.creditos.openai, lidoEm: r.creditos.openai.lidoEm ? new Date(r.creditos.openai.lidoEm) : null } } : null;
  const propsSel = propsSeletorDe(estado, false);
  const t = r.totais, a = r.totaisAnterior;
  const fu = r.funil, fa = r.funilAnterior;
  const money = (v: number | null | undefined) => fmtMoeda(v, estado.moeda, taxaMxn);
  const prefixo = "R$ ";
  const emMoeda = (v: number) => (estado.moeda === "MXN" && taxaMxn ? v / taxaMxn : v);
  const query = new URLSearchParams(Object.entries(sp).flatMap(([k, v]) => (typeof v === "string" ? [[k, v]] : []))).toString();

  const atrasos = fontesAtrasadas(coletas, estado.agora, r.avisosTipos.includes("webhook_rejeitado"));
  const periodoTocaHoje = estado.periodo.fim.getTime() > estado.agora.getTime() - 60 * 60_000;
  const incompleto = periodoTocaHoje && atrasos.some((x) => x.fonte === "meta" || x.fonte === "tiktok" || x.fonte === "zenith");
  const varLucro = textoVariacao(t.lucroLiquido, a.lucroLiquido, temBaseAnterior, "moeda", estado.moeda, taxaMxn);
  const acum = r.acum;
  // rótulo do fim: "24h" quando o período fecha à meia-noite (Ontem), senão a hora/dia do fim
  const fimH = formatInTimeZone(estado.periodo.fim, estado.tz, "HH:mm");
  const rotuloFim = acum.gran === "hora" ? (fimH === "00:00" ? "24h" : formatInTimeZone(estado.periodo.fim, estado.tz, "HH'h'")) : formatInTimeZone(new Date(estado.periodo.fim.getTime() - 1), estado.tz, "dd/MM");
  const hoje = r.hoje; // estado de hoje para o "vivo"
  const ultimaOk = ["meta", "cambio", "openai", "kie"].map((f) => coletas.get(f)?.ultimaOk?.getTime() ?? 0).reduce((m, x) => Math.max(m, x), 0);
  const cambio = coletas.get("cambio");
  const agendadorOk = !!cambio && estado.agora.getTime() - cambio.ultima.getTime() <= 15 * 60_000;
  const bloco = (chave: string, rotulo: string, valor: number, ant: number, inverter = false, inteiro = false) => {
    const v = textoVariacao(valor, ant, temBaseAnterior, inteiro ? "int" : "moeda", estado.moeda, taxaMxn);
    const bom = v.bom == null ? null : inverter ? !v.bom : v.bom;
    const corpo = v.texto.replace(/^[+-]/, "").replace(" vs. anterior", "");
    const setaTexto = !v.texto ? "" : v.bom == null ? `= ${corpo}` : `${v.texto.startsWith("+") ? "▲" : "▼"} ${corpo}`;
    return (
      <div className="bloco" key={chave}>
        <div className="bloco-k">{rotulo}</div>
        <div className="bloco-v"><NumeroAnimado chave={chave} valor={inteiro ? valor : emMoeda(valor)} texto={inteiro ? String(valor) : money(valor)} casas={inteiro ? 0 : 2} prefixo={inteiro ? "" : prefixo} /></div>
        <div className={`bloco-s num ${bom == null ? "" : bom ? "pos" : "neg"}`} title={v.texto}>{setaTexto}</div>
      </div>
    );
  };

  return (
    <div className="inicial">
      <Suspense fallback={<div className="chips-linha"><div className="skeleton" style={{ width: 240, height: 36, borderRadius: 999 }} /></div>}>
        <SeletorCompacto atalho={estado.atalho} deLocal={propsSel.deLocal} ateLocal={propsSel.ateLocal} tz={estado.tz} moeda={estado.moeda} incluirHistorico={estado.incluirHistorico} incluirManuais={estado.incluirManuais} />
      </Suspense>
      {r.problemas.length > 0 && <div className="text-xs text-warn">{r.problemas.map((p, i) => <div key={i}>⚠ {p}</div>)}</div>}
      {periodoTocaHoje && <FaixaAtraso atrasos={atrasos} tz={estado.tz} />}

      <div className="entra" key={query}>
        <section className="hero-ini" aria-label="Lucro líquido do período">
          <Entretem />
          <div className="hero-k">Lucro líquido <span className="text-ink-3">· {propsSel.rotuloPeriodo}</span>{incompleto && <span className="bh-incompleto" title="uma fonte está sem atualizar; o valor vai mudar quando ela voltar">incompleto</span>}</div>
          <div className={`hero-v ${t.lucroLiquido < 0 ? "neg" : t.lucroLiquido > 0 ? "pos" : ""}`}>
            <NumeroAnimado chave="lucro" valor={emMoeda(t.lucroLiquido)} texto={money(t.lucroLiquido)} prefixo={prefixo} />
          </div>
          <div className="hero-sub num">
            {varLucro.texto && <span className={varLucro.bom == null ? "" : varLucro.bom ? "pos" : "neg"}>{varLucro.texto}</span>}
          </div>
          {(() => {
            // Lucro sacável (pedido 15): lucro líquido do período − reserva da Zenith ainda presa (conferida × câmbio do dia)
            const base = r.caixa?.zenith.base; const tx = r.caixa?.taxaMxn ?? taxaMxn;
            const reservaBrl = base && (base.reservaMxn ?? 0) > 0 && tx ? (base.reservaMxn ?? 0) * tx : 0;
            if (reservaBrl <= 0) return null;
            const sacavel = t.lucroLiquido - reservaBrl;
            const ate = base?.reservaAte ? formatInTimeZone(new Date(`${base.reservaAte}T12:00:00Z`), "UTC", "dd/MM/yyyy") : null;
            return (
              <div className="hero-sacavel num" title="lucro líquido do período − reserva da Zenith ainda retida (valor conferido na Zenith, convertido pelo câmbio de hoje)">
                <span className="text-ink-3">Lucro sacável</span> <b className={sacavel < 0 ? "neg" : "pos"}>{money(sacavel)}</b>
                {(() => {
                  const rp = r.caixa?.zenith.reservaPartes; const dm = (iso: string) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : "—");
                  const mx = (v: number) => `MX$ ${Math.round(v).toLocaleString("pt-BR")}`;
                  if (!rp) return <div className="text-ink-3 text-xs">{money(reservaBrl)} do lucro está preso na reserva da Zenith{ate ? <> até {ate}</> : null} ({mx(base?.reservaMxn ?? 0)}).</div>;
                  return (
                    <div className="text-ink-3 text-xs">
                      {money(reservaBrl)} preso na reserva da Zenith ({mx(base?.reservaMxn ?? 0)}), em duas partes:
                      <div>• <b>antiga</b> (10%, vendas até 30/11): {money(rp.antiga.mxn * tx!)} ({mx(rp.antiga.mxn)}), volta de {dm(rp.antiga.de)} a {dm(rp.antiga.ate)}</div>
                      <div>• <b>nova</b> (5%, D+{rp.nova.dias}): {money(rp.nova.mxn * tx!)} ({mx(rp.nova.mxn)}), gira: libera todo dia a de {rp.nova.dias} dias antes</div>
                    </div>
                  );
                })()}
              </div>
            );
          })()}
        </section>

        {r.metaDia && r.metaDia.vendasParaPagar != null && (() => {
          const m = r.metaDia!; const pct = Math.min(100, Math.round((m.vendasHoje / Math.max(1, m.vendasParaPagar!)) * 100));
          return (
            <details className="sec-compacta" open>
              <summary><b>Meta do dia</b> <span className="text-ink-3">{m.pago ? "dia pago ✅" : `faltam ${m.faltam} venda(s) para pagar o dia`}</span></summary>
              <div className="barra" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><div className={`barra-p ${m.pago ? "pos" : ""}`} style={{ width: `${pct}%` }} /></div>
              <div className="text-xs text-ink-3 num">{m.vendasHoje} de {m.vendasParaPagar} vendas · anúncio até agora {money(m.anuncio)} + fixos do dia {money(m.fixos)} ÷ líquido médio por venda {money(m.liquidoMedio ?? 0)}</div>
            </details>
          );
        })()}
        {r.faixa && r.faixa.meses.length > 0 && (
          <details className="sec-compacta" open>
            <summary><b>Mês a mês</b> <span className="text-ink-3">lucro líquido desde o marco zero, quinzenas e médias</span></summary>
            <div className="chips-faixa num">
              {r.faixa.meses.map((x) => <span key={x.rotulo} className="chip-f"><span className="text-ink-3">{x.rotulo}{x.parcial ? "*" : ""}</span> <b className={x.lucro < 0 ? "neg" : "pos"}>{money(x.lucro)}</b></span>)}
            </div>
            <div className="chips-faixa num">
              {r.faixa.quinzenas.map((x) => <span key={x.rotulo} className="chip-f"><span className="text-ink-3">{x.rotulo}{x.parcial ? "*" : ""}</span> <b className={x.lucro < 0 ? "neg" : "pos"}>{money(x.lucro)}</b></span>)}
              {r.faixa.media7 != null && <span className="chip-f"><span className="text-ink-3">média/dia 7 dias</span> <b>{money(r.faixa.media7)}</b></span>}
              {r.faixa.media15 != null && <span className="chip-f"><span className="text-ink-3">15 dias</span> <b>{money(r.faixa.media15)}</b></span>}
            </div>
            <div className="text-xs text-ink-3">* período ainda em andamento ou que começou depois do marco zero. Médias: últimos dias completos, sem hoje.</div>
          </details>
        )}
        {r.caminho && r.caminho.length > 0 && (() => {
          const max = Math.max(...r.caminho.filter((x) => x.tipo !== "info").map((x) => Math.abs(x.valor)), 1);
          return (
            <details className="sec-compacta">
              <summary><b>Para onde vai cada venda</b> <span className="text-ink-3">uma venda média do período</span></summary>
              {r.caminhoAviso && <div className="text-xs text-warn">{r.caminhoAviso}</div>}
              <div className="caminho num">
                {r.caminho.map((x) => (
                  <div key={x.chave} className={`caminho-l ${x.tipo}`}>
                    <span className="caminho-n">{x.rotulo}</span>
                    <span className="caminho-b"><span style={{ width: `${Math.min(100, (Math.abs(x.valor) / max) * 100)}%` }} className={x.valor < 0 && x.tipo === "sobra" ? "neg" : ""} /></span>
                    <b className={x.tipo === "sobra" ? (x.valor < 0 ? "neg" : "pos") : ""}>{x.tipo === "custo" || (x.tipo === "sobra" && x.valor < 0) ? "−" : ""}{money(Math.abs(x.valor))}</b>
                  </div>
                ))}
              </div>
            </details>
          );
        })()}
        {r.socios && (
          <details className="sec-compacta">
            <summary><b>Retirada dos sócios</b> <span className="text-ink-3">{r.socios.sacavel > 0 ? `sacável ${money(r.socios.sacavel)}` : "nada para sacar agora"}</span></summary>
            <div className="text-xs num">
              {(["erick", "ian"] as const).map((k) => (
                <div key={k}>• <b>{k === "erick" ? "Erick" : "Ian"}</b>: já retirou {money(r.socios!.retirado[k])} · pode retirar agora <b className="pos">{money(r.socios!.podeCada[k])}</b></div>
              ))}
              {r.socios.volta && <div className="text-ink-3 mt-1">Lucro sacável negativo ({money(r.socios.sacavel)}): zero até recuperar {money(r.socios.volta.falta)}{r.socios.volta.data ? <>; volta a liberar por volta de {r.socios.volta.data.slice(8, 10)}/{r.socios.volta.data.slice(5, 7)}/{r.socios.volta.data.slice(0, 4)}</> : null}.</div>}
              <div className="text-ink-3 mt-1">Metade do lucro sacável (lucro líquido desde o marco zero − reserva presa na Zenith) para cada sócio, menos o que já retirou. Retirada “dos dois” conta metade para cada um.</div>
            </div>
          </details>
        )}
        {r.campanhas7d && r.campanhas7d.campanhas.length > 0 && (
          <details className="sec-compacta">
            <summary><b>Campanhas e números</b> <span className="text-ink-3">últimos 7 dias, só com gasto</span></summary>
            <div className="text-xs text-warn mb-1">A Meta enxerga só ~70% das vendas (parte vem por conversa e PIX/OXXO fora do pixel): “compras” abaixo é piso, não total.{r.campanhas7d.campanhas.some((c) => !c.temCompras) ? " * = algum dia ainda sem o dado de compras: sem custo por compra e sem selo até a coleta buscar." : ""}</div>
            <div className="tabela-rolavel"><table className="tab-mini num">
              <thead><tr><th>Número</th><th className="text-right">Gasto</th><th className="text-right">Compras</th><th className="text-right">Custo/compra</th></tr></thead>
              <tbody>{r.campanhas7d.numeros.map((n) => (
                <tr key={n.numero}><td><b>{n.numero}</b></td><td className="text-right">{money(n.gasto)}</td><td className="text-right">{n.compras}</td>
                  <td className="text-right">{n.custoPorCompra != null ? money(n.custoPorCompra) : "—"} {n.acimaDoEmpate && <span className="selo-verm">acima do empate</span>}</td></tr>))}</tbody>
            </table></div>
            <div className="tabela-rolavel"><table className="tab-mini num">
              <thead><tr><th>Campanha</th><th className="text-right">Gasto c/ imposto</th><th className="text-right">Compras</th><th className="text-right">Custo/compra</th></tr></thead>
              <tbody>{r.campanhas7d.campanhas.map((c) => (
                <tr key={c.campanha}><td>{c.campanha}</td><td className="text-right">{money(c.gasto)}</td><td className="text-right">{c.compras}{!c.temCompras && <span title="algum dia ainda sem o dado de compras da Meta"> *</span>}</td>
                  <td className="text-right">{c.custoPorCompra != null ? money(c.custoPorCompra) : "—"} {c.acimaDoEmpate && <span className="selo-verm">acima do empate</span>}</td></tr>))}</tbody>
            </table></div>
            {r.campanhas7d.empate != null && <div className="text-xs text-ink-3">Empate (7 dias): {money(r.campanhas7d.empate)} por venda. Gelatinas ficam de fora.</div>}
          </details>
        )}
        {r.pendentes && (
          <details className="sec-compacta">
            <summary><b>Pendentes</b> <span className="text-ink-3">{r.pendentes.taxa != null ? `${r.pendentes.taxa.toFixed(0)}% viram venda` : "recuperação ainda sem dados"}</span></summary>
            <div className="text-xs num">
              <div>Últimos 8 dias fechados: <b>{r.pendentes.recuperados}</b> pendentes viraram venda · <b>{r.pendentes.naoPagos}</b> expiraram sem pagar.</div>
              {(["hoje", "ontem"] as const).map((k) => (
                <div key={k}>Abertos de {k}: <span className="chips-faixa">{r.pendentes!.idade[k].map((q, i) => <span key={i} className="chip-f">{r.pendentes!.idade.rotulos[i]}: <b>{q}</b></span>)}</span></div>
              ))}
            </div>
          </details>
        )}
        <StatusLinha ultimaOkIso={ultimaOk ? new Date(ultimaOk).toISOString() : null} agendadorOk={agendadorOk} />

        <section className="blocos" aria-label="Números do período">
          {bloco("receita", "Receita líquida", t.receitaLiquida, a.receitaLiquida)}
          {t.tiktokComImposto > 0 || a.tiktokComImposto > 0 ? bloco("anuncios", "Anúncios (Meta + TikTok)", t.anunciosComImposto, a.anunciosComImposto, true) : bloco("meta", "Meta c/ imposto", t.metaComImposto, a.metaComImposto, true)}
          {bloco("ia", "IA", t.ia, a.ia, true)}
          {bloco("vendas", "Nº de vendas", t.numVendas, a.numVendas, false, true)}
        </section>

        {/* custo por venda × empate (pedido 5, 15/11): anúncios ÷ vendas contra (receita líquida − IA − fixos) ÷ vendas */}
        {(() => {
          const cpv = (x: typeof t) => (x.numVendas > 0 ? x.anunciosComImposto / x.numVendas : null);
          const empate = (x: typeof t) => (x.numVendas > 0 ? (x.receitaLiquida - x.ia - x.zapdata - (x.custosFixos ?? 0) - x.operacao) / x.numVendas : null);
          const c = cpv(t), e = empate(t), cAnt = cpv(a);
          const v = textoVariacao(c ?? 0, cAnt, temBaseAnterior && c != null && cAnt != null, "moeda", estado.moeda, taxaMxn);
          const bom = v.bom == null ? null : !v.bom; // custo menor é melhor
          const corpo = v.texto.replace(/^[+-]/, "").replace(" vs. anterior", "");
          const abaixo = c != null && e != null ? c <= e : null;
          return (
            <section className="blocos blocos-1" aria-label="Custo por venda">
              <div className="bloco bloco-largo">
                <div className="bloco-k">Custo por venda <span className="text-ink-3">· anúncios ÷ vendas</span></div>
                <div className="bloco-linha">
                  <div className={`bloco-v num ${abaixo == null ? "" : abaixo ? "pos" : "neg"}`} title={c == null ? "sem vendas no período" : abaixo ? "abaixo do empate: cada venda paga o anúncio e sobra" : "acima do empate: o anúncio custa mais do que a venda deixa"}>{c == null ? "—" : money(c)}</div>
                  <div className="bloco-empate num"><span className="text-ink-3">empate</span> <b title="(receita líquida − IA − fixos do período) ÷ vendas">{e == null ? "—" : money(e)}</b></div>
                </div>
                <div className={`bloco-s num ${bom == null ? "" : bom ? "pos" : "neg"}`} title={v.texto}>{!v.texto ? "" : v.bom == null ? `= ${corpo}` : `${v.texto.startsWith("+") ? "▲" : "▼"} ${corpo}`}</div>
              </div>
            </section>
          );
        })()}

        {/* custos fixos do período (pedido 9): já descontados do lucro acima; item a item em /parametros */}
        {(() => {
          const cf = t.custosFixos ?? 0, cfAnt = a.custosFixos ?? 0;
          const v = textoVariacao(cf, cfAnt, temBaseAnterior, "moeda", estado.moeda, taxaMxn);
          const bom = v.bom == null ? null : !v.bom; // custo menor é melhor
          const corpo = v.texto.replace(/^[+-]/, "").replace(" vs. anterior", "");
          const sem = r.custosFixosSemValor ?? [];
          return (
            <section className="blocos blocos-1" aria-label="Custos fixos do período">
              <div className="bloco bloco-largo">
                <div className="bloco-k">Custos fixos do período <span className="text-ink-3">· já descontados do lucro</span></div>
                <div className="bloco-linha"><div className="bloco-v num">{money(cf)}</div></div>
                <div className={`bloco-s num ${bom == null ? "" : bom ? "pos" : "neg"}`} title={v.texto}>{!v.texto ? "" : v.bom == null ? `= ${corpo}` : `${v.texto.startsWith("+") ? "▲" : "▼"} ${corpo}`}</div>
                {((t.taxasFinanceiras ?? 0) !== 0 || (t.cambioSaque ?? 0) !== 0) && <div className="bloco-s text-ink-3 num">+ taxas financeiras {money(t.taxasFinanceiras ?? 0)} · câmbio do saque {money(t.cambioSaque ?? 0)}{(t.provisaoSaquePct ?? 0) > 0 ? ` (provisionado: ${String(t.provisaoSaquePct.toFixed(2)).replace(".", ",")}% de cada venda aprovada; o saque só ajusta a diferença)` : ""} (também descontados do lucro)</div>}
                {(t.investidoOutros ?? 0) > 0 && <div className="bloco-s text-ink-3 num">Investido em outros negócios (Gelatinas): {money(t.investidoOutros)} · fora do lucro das restaurações, sai do caixa</div>}
                {sem.length > 0 && <div className="bloco-aviso"><a href="/parametros#fixos">preencher valor: {sem.join(", ")}</a></div>}
              </div>
            </section>
          );
        })()}

        {/* funil do período (13/11): geradas, pendentes e conversão, na definição da "Taxa de aprovação" da Zenith */}
        <section className="blocos blocos-3" aria-label="Funil de vendas do período">
          {bloco("geradas", "Geradas", fu.geradas, fa.geradas, false, true)}
          {(() => {
            const v = textoVariacao(fu.pendentesQtd, fa.pendentesQtd, temBaseAnterior, "int", estado.moeda, taxaMxn);
            const corpo = v.texto.replace(/^[+-]/, "").replace(" vs. anterior", "");
            return (
              <div className="bloco" key="pendentes">
                <div className="bloco-k">Pendentes</div>
                <div className="bloco-v"><NumeroAnimado chave="pendentes" valor={fu.pendentesQtd} texto={String(fu.pendentesQtd)} casas={0} prefixo="" /><span className="bloco-v-sub num"> · {money(fu.pendentesValor)}</span></div>
                <div className={`bloco-s num ${v.bom == null ? "" : v.bom ? "neg" : "pos"}`} title={v.texto}>{!v.texto ? "" : v.bom == null ? `= ${corpo}` : `${v.texto.startsWith("+") ? "▲" : "▼"} ${corpo}`}</div>
              </div>
            );
          })()}
          {(() => {
            const atualPct = fu.conversao, antPct = fa.conversao;
            const temBase = temBaseAnterior && antPct != null;
            const v = textoVariacao(atualPct ?? 0, antPct, temBase, "pct", estado.moeda, taxaMxn);
            const corpo = v.texto.replace(/^[+-]/, "").replace(" vs. anterior", "");
            return (
              <div className="bloco" key="conversao">
                <div className="bloco-k" title="aprovadas ÷ geradas (como a Taxa de aprovação da Zenith)">Conversão</div>
                <div className="bloco-v num">{atualPct == null ? "—" : fmtPctSimples(atualPct, 1)}</div>
                <div className={`bloco-s num ${v.bom == null ? "" : v.bom ? "pos" : "neg"}`} title={v.texto}>{!v.texto ? "" : v.bom == null ? `= ${corpo}` : `${v.texto.startsWith("+") ? "▲" : "▼"} ${corpo}`}</div>
              </div>
            );
          })()}
        </section>

        {r.caixa && (() => {
          const c = r.caixa!; const z = c.zenith; const tx = c.taxaMxn;
          const R = (v: number) => fmtMoeda(v, "BRL", tx); const M = (v: number) => (tx ? fmtMoeda(v, "MXN", tx) : "—");
          const par = (v: number) => <><b className="num">{R(v)}</b> <span className="cx-mx num">{M(v)}</span></>;
          const dd = (iso: string) => formatInTimeZone(new Date(iso), estado.tz, "dd/MM HH:mm");
          return (
            <section className="caixa" aria-label="Caixa">
              {c.fora && c.fora.nivel !== "ok" && (
                <div className={`cx-alerta ${c.fora.nivel === "negativo" ? "cx-alerta-neg" : "cx-alerta-baixo"}`} role="alert">
                  {c.fora.nivel === "negativo" ? <>⚠ <b>cartão provavelmente sem crédito</b>: saldo fora da Zenith em {R(c.fora.saldo)}. Recarregue para os anúncios não pararem.</> : <>⚠ saldo fora da Zenith baixo: {R(c.fora.saldo)} (limite {R(c.fora.limite)}). O cartão pode zerar e os anúncios parar.</>}
                </div>
              )}
              <div className="cx-topo"><b>Caixa</b><span className="cx-total num">{R(c.total)} <span className="cx-mx">{M(c.total)}</span></span></div>
              <div className="cx-duas">
                <div className="cx-card cx-livre"><div className="cx-k">Livre agora</div><div className="cx-v num">{R(c.livre)}</div><div className="cx-mx num">{M(c.livre)}</div>{c.fora && <div className="cx-gasto num" title="anúncios com imposto + custos fixos cobrados + recargas de IA desde o último saldo informado fora da Zenith">gasto desde {dd(c.fora.data)}: {R(c.fora.gastoTotal)}</div>}</div>
                <div className="cx-card cx-preso"><div className="cx-k">Preso</div><div className="cx-v num">{R(c.preso)}</div><div className="cx-mx num">{M(c.preso)}</div></div>
              </div>
              <div className="cx-linhas">
                <div className="cx-linha"><span>Zenith · disponível para saque</span><span>{par(z.disponivel)}</span></div>
                <div className="cx-linha"><span>Zenith · retido / em processamento</span><span>{par(z.retido)}</span></div>
                <div className="cx-linha cx-sub"><span>libera hoje · amanhã · 2 a 7 dias <span className="text-ink-3">(estimativa{z.ritmo?.mxnPorDia != null ? `, no ritmo observado de ${fmtMXN(z.ritmo.mxnPorDia)}/dia` : ", pelas vendas aprovadas 30 dias antes"})</span></span><span className="num">{R(z.liberacoes.hoje)} · {R(z.liberacoes.amanha)} · {R(z.liberacoes.prox7)}</span></div>
                <div className="cx-linha cx-sub"><span /><span className="cx-mx num">{M(z.liberacoes.hoje)} · {M(z.liberacoes.amanha)} · {M(z.liberacoes.prox7)}</span></div>
                <div className="cx-linha"><span>Recebido em PIX no período <span className="text-ink-3">(saiu da Zenith)</span></span><span><b className="num">{R(t.recebidoPix ?? 0)}</b></span></div>
                <div className="cx-linha"><span>Fora da Zenith · saldo corrente (conta + cartão)</span><span>{c.fora ? <span className={c.fora.nivel === "negativo" ? "neg" : c.fora.nivel === "baixo" ? "text-warn" : ""}>{par(c.fora.saldo)}</span> : <a href="/parametros#caixa" className="text-warn">informar</a>}</span></div>
                {c.fora && <div className="cx-linha cx-sub"><span>base {R(c.fora.base)} ({dd(c.fora.data)}) − anúncios c/ imposto {R(c.fora.gastoAds)} − fixos {R(c.fora.custosFixos)} − recargas IA {R(c.fora.recargasIa)}{c.fora.recebidoSaques > 0 ? ` + PIX recebido ${R(c.fora.recebidoSaques)}` : ""}</span><span /></div>}
              </div>
              {z.semConferencia && <div className="cx-nota">calculado desde o marco zero, sem saldo conferido: <a href="/parametros#caixa">registre o saldo da Zenith</a> para o painel partir dele</div>}
              {z.base && <div className="cx-nota">parte do saldo conferido em {dd(z.base.data)}: disponível {fmtMXN(z.base.disponivelMxn)} · em processamento {fmtMXN(z.base.processandoMxn)}{z.saquesDepois > 0 ? `; saques registrados depois: ${M(z.saquesDepois)}` : ""}</div>}
              {z.antecipacoesDepois.bruto > 0 && <div className="cx-nota">antecipações registradas depois da conferência: bruto {M(z.antecipacoesDepois.bruto)}, taxa {M(z.antecipacoesDepois.taxa)}</div>}
              {z.ajusteALiberar && z.ajusteALiberar.modeladoMxn > 0 && <div className="cx-nota">a liberar conferido {fmtMXN(z.ajusteALiberar.conferidoMxn)} × vendas que ainda não tinham liberado {fmtMXN(z.ajusteALiberar.modeladoMxn)} (a agenda de liberações usa o conferido, das vendas mais antigas para as mais novas)</div>}
              {z.liberacaoObservada && (() => { const o = z.liberacaoObservada!; return <div className="cx-nota">liberado desde a última conferência ({dd(o.de)} → {dd(o.ate)}): <b>{fmtMXN(o.observadoMxn)}</b> (calculado {fmtMXN(o.calculadoMxn)}) · {fmtMXN(o.porDiaMxn)} por dia{o.taxa != null ? ` · o painel acertou ${Math.round(o.taxa * 100)}% do real` : ""}{o.antecipacoes ? " · havia antecipação no intervalo" : ""} — a previsão acima é estimativa</div>; })()}
            </section>
          );
        })()}

        {r.atendimentos && (r.atendimentos.numeros.length > 0 || r.atendimentos.indisponivel) && (() => {
          const at = r.atendimentos!;
          const media = at.modo === "media";
          const titulo = media ? `Atendimentos por número · média por dia (${at.dias} ${at.dias === 1 ? "dia completo" : "dias completos"})` : `Atendimentos por número ${at.rotulo ?? "hoje"}`;
          const barra = (n: number, rotulo: string) => {
            const nivel = nivelAtendimento(n);
            return (
              <div className="at-barra" key={rotulo}>
                <div className="at-trilha" role="progressbar" aria-valuenow={n} aria-valuemin={0} aria-valuemax={at.teto} aria-label={`${rotulo}: ${media ? "média " : ""}${n} de ${at.teto}`}>
                  <div className={`at-preenche at-${nivel}`} style={{ width: `${Math.min(100, (n / at.teto) * 100)}%` }} />
                  <i className="at-marca" style={{ left: `${(at.aviso / at.teto) * 100}%` }} aria-hidden />
                </div>
                <span className={`at-valor num at-t-${nivel}`}>{nivel === "alerta" ? "⚠ " : ""}{n} de {at.teto}</span>
              </div>
            );
          };
          const fmtTotal = (t: Record<string, number> | null | undefined) => at.numeros.map((n) => `${n} ${t?.[n] ?? 0}`).join(" · ");
          if (at.indisponivel) return <section className="atendimentos" aria-label="Atendimentos por número"><div className="at-titulo"><b>Atendimentos por número</b></div><div className="at-leg text-ink-3">{at.indisponivel}</div></section>;
          return (
            <section className="atendimentos" aria-label={titulo}>
              <div className="at-titulo"><b>{titulo}</b><span className="text-ink-3"> · {at.zapdata ? "Meta e ZapData" : "conversas dos anúncios · fonte Meta (aproximação)"}</span></div>
              {at.numeros.map((n) => (
                <div className="at-linha" key={n}>
                  <span className="at-numero num">{n}</span>
                  <div className="at-barras">
                    {barra(at.meta[n] ?? 0, "Meta")}
                    {at.zapdata && barra(at.zapdata[n] ?? 0, "ZapData")}
                  </div>
                </div>
              ))}
              {media && <div className="at-leg text-ink-3 num">total do período (Meta): {fmtTotal(at.totalMeta)}{at.totalZapdata ? ` · ZapData: ${fmtTotal(at.totalZapdata)}` : ""}</div>}
              {media && at.desde && <div className="at-leg text-ink-3">histórico a partir de {at.desde.slice(8, 10)}/{at.desde.slice(5, 7)}; hoje fica de fora da média por estar incompleto</div>}
              {at.zapdata && <div className="at-leg text-ink-3">1ª barra: conversas dos anúncios (Meta, aproximação) · 2ª: contatos novos do dia (ZapData, base do teto)</div>}
              {at.semNumero > 0 && <div className="at-leg text-ink-3">{at.semNumero} conversa(s) de campanhas sem número no nome não entram nas barras</div>}
              <div className="at-leg text-ink-3">amarelo a partir de {at.aviso}, vermelho em {at.teto}; o dia vira à meia-noite de Brasília</div>
            </section>
          );
        })()}

        {r.vendasPorMoeda.length > 1 && (
          <div className="paises-linha num" aria-label="Vendas por país no período" title="vendas aprovadas por país (moeda da venda); tudo convertido para R$">
            <span className="text-ink-3">por país</span> {r.vendasPorMoeda.map((x) => <span key={x.moeda}><b>{paisDaMoeda(x.moeda)}</b> {x.aprovadas}{x.geradas > x.aprovadas ? <span className="text-ink-3"> ({x.geradas - x.aprovadas} pend.)</span> : null}</span>)}
          </div>
        )}

        <AreaAcumulado pontos={acum.pontos.map((p) => ({ rotulo: p.rotulo, acumulado: emMoeda(p.acumulado), valor: emMoeda(p.valor) }))}
          anterior={(r.acumAnterior ?? []).map((p) => ({ rotulo: p.rotulo, acumulado: emMoeda(p.acumulado), valor: emMoeda(p.valor) }))}
          rotuloAnterior={estado.atalho === "hoje" ? "ontem" : estado.atalho === "ontem" ? "anteontem" : "período anterior"}
          rotuloFim={rotuloFim} gran={acum.gran} moeda={estado.moeda} />

        {/* selos (pedido 5): kie.ai só se teve consumo nos últimos 7 dias; OpenAI mostra o gasto do período em R$ */}
        <div className="saldos-linha num">
          {creditos && r.kieUso7dUsd > 0 && (() => { const s = creditos.kie; const baixo = !!alertaSaldo(s, creditos.limites); return <a href="/parametros#creditos" className={`saldo-item ${baixo ? "saldo-baixo" : ""}`} title={s.indisponivel ?? ""}>{baixo ? "⚠ " : ""}kie.ai {s.indisponivel ? "—" : fmtUSD(s.saldoUsd)}{s.horasRestantes != null ? <span className="text-ink-3"> · {fmtHorasRestantes(s.horasRestantes)}</span> : null}</a>; })()}
          <a href="/parametros#creditos" className="saldo-item" title={creditos?.openai.saldoUsd != null ? `saldo estimado ${fmtUSD(creditos.openai.saldoUsd)}` : "gasto da OpenAI no período"}>OpenAI {money(t.iaOpenai)}<span className="text-ink-3"> no período</span></a>
        </div>

      </div>

      <GuardarUltimoBom quando={formatInTimeZone(estado.agora, estado.tz, "dd/MM HH:mm")} periodo={propsSel.rotuloPeriodo} lucro={t.lucroLiquido} lucroTexto={money(t.lucroLiquido)} itens={[{ k: "receita", v: money(t.receitaLiquida) }, { k: "anúncios", v: money(t.anunciosComImposto) }, { k: "IA", v: money(t.ia) }, { k: "vendas", v: String(t.numVendas) }]} />
      <Vivo inicial={{ vendas: hoje.numVendas, lucro: hoje.lucroLiquido, ultimaMxn: null, dia: diaBrasilia(estado.agora) }} />
    </div>
  );
}
