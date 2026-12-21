/**
 * Atendimentos por número de WhatsApp (pedido 7, 30/11; histórico e período no pedido 8, 01/12). Existe um teto de ~55 atendimentos
 * por número por dia. Fonte agora: Meta — conversas iniciadas pelos anúncios (action onsite_conversion.messaging_conversation_started_7d,
 * ou total_messaging_connection quando a conta usa essa), somadas por número (4 dígitos do nome da campanha) no dia de Brasília.
 * É uma APROXIMAÇÃO: o teto foi medido em contatos novos do dia (primeira mensagem), que o ZapData conta (webhook preparado:
 * /api/zapdata/contato-novo → tabela `contatos_novos`; quando houver, as duas contagens aparecem lado a lado).
 *
 * Histórico: a tabela `atendimentos_dia` guarda o total por dia e número. A cada coleta só os 3 últimos dias são relidos de
 * `lancamentos` (as ações ficam no payload da linha por campanha e hora) e regravados; os dias antigos ficam como estão.
 * Cada período pronto (hoje, ontem, 7 dias…) leva dentro da sua linha em `resumos` o bloco já calculado: a inicial não consulta nada.
 */
import { sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { db, schema, executar } from "@/db";
import { extrairNumeroWhatsapp } from "@/coletores/meta";

export const ATENDIMENTO_AVISO = 45; // amarelo
export const ATENDIMENTO_TETO = 55; // vermelho
export const ATENDIMENTO_DESDE = "2026-11-30"; // primeiro dia com ações de mensagem gravadas
const TZ = process.env.APP_TZ ?? "America/Sao_Paulo";
const JANELA_DIAS = 3; // dias relidos de `lancamentos` a cada coleta
export type NivelAtendimento = "ok" | "aviso" | "alerta";
export const nivelAtendimento = (n: number): NivelAtendimento => (n >= ATENDIMENTO_TETO ? "alerta" : n >= ATENDIMENTO_AVISO ? "aviso" : "ok");

/** O que a inicial mostra (já calculado para o período escolhido). */
export type Atendimentos = {
  dia: string; aviso: number; teto: number;
  modo?: "dia" | "media"; // dia: total de um dia; media: média por dia dos dias completos do período
  rotulo?: string; // "hoje" | "ontem" | "dd/MM" | "média por dia"
  dias?: number; // quantos dias entram (modo media)
  numeros: string[]; // números a mostrar (campanhas ativas + quem teve conversa), ordenados
  meta: Record<string, number>; // valor mostrado nas barras (total do dia ou média por dia), conversas dos anúncios
  zapdata: Record<string, number> | null; // contatos novos (idem); null = ZapData ainda não está enviando
  totalMeta?: Record<string, number>; // modo media: soma do período por número
  totalZapdata?: Record<string, number> | null;
  semNumero: number; // conversas de campanhas sem número no nome (total do período mostrado)
  desde?: string | null; // período começa antes do histórico: dia a partir do qual há dados
  indisponivel?: string; // sem dados de atendimentos nesse período
};

export type DiaAtendimento = { meta: Record<string, number>; semNumero: number; zapdata: Record<string, number> | null };
export type HistoricoAtendimentos = { dias: Record<string, DiaAtendimento>; numerosAtivos: string[]; zapdataAtivo: boolean };

const diaDe = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
export const somarDias = (dia: string, n: number): string => { const d = new Date(`${dia}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

/** Soma por número (puro, testável): linhas por campanha → conversas por número. */
export function somarPorNumero(linhas: { nome: string; numero: string | null; conversas: number }[]): { porNumero: Record<string, number>; semNumero: number } {
  const porNumero: Record<string, number> = {}; let semNumero = 0;
  for (const l of linhas) {
    const n = extrairNumeroWhatsapp(l.nome) ?? l.numero; // o nome atual manda; a coluna numero_whatsapp cobre campanha sem número no nome
    if (n) porNumero[n] = (porNumero[n] ?? 0) + Math.round(l.conversas); else semNumero += Math.round(l.conversas);
  }
  return { porNumero, semNumero };
}

/**
 * Lê (e, com `gravar`, atualiza) o histórico. Consultas: 1 agregada de `lancamentos` nos 3 últimos dias, 1 de upsert, e 3 minúsculas
 * (dias antigos da tabela, contatos novos por dia, números ativos).
 */
export async function carregarAtendimentos(agora = new Date(), opcoes: { gravar?: boolean } = {}): Promise<HistoricoAtendimentos> {
  const gravar = opcoes.gravar ?? true;
  const hoje = diaDe(agora);
  const primeiroFresco = [somarDias(hoje, -(JANELA_DIAS - 1)), ATENDIMENTO_DESDE].sort().at(-1)!; // não antes de 30/11
  const ini = fromZonedTime(`${primeiroFresco}T00:00:00`, TZ), fim = fromZonedTime(`${somarDias(hoje, 1)}T00:00:00`, TZ);
  const rows = await executar((d) => d.execute(sql`
    select to_char(l.instante at time zone ${TZ}, 'YYYY-MM-DD') as dia, l.campanha_id, max(l.descricao) as nome, max(c.numero_whatsapp) as numero,
           coalesce(sum(case when t.a > 0 then t.a else t.b end), 0)::float as conversas
    from lancamentos l
    left join campanhas c on c.conta_id = l.conta_id and c.campanha_id = l.campanha_id
    cross join lateral (
      select coalesce(sum((x->>'value')::numeric) filter (where x->>'action_type' = 'onsite_conversion.messaging_conversation_started_7d'), 0) as a,
             coalesce(sum((x->>'value')::numeric) filter (where x->>'action_type' = 'onsite_conversion.total_messaging_connection'), 0) as b
      from jsonb_array_elements(case when jsonb_typeof(l.payload->'actions') = 'array' then l.payload->'actions' else '[]'::jsonb end) x) t
    where l.fonte = 'meta' and l.tipo = 'gasto_anuncio' and l.instante >= ${ini.toISOString()}::timestamptz and l.instante < ${fim.toISOString()}::timestamptz
    group by 1, l.campanha_id`), 12000, "atendimentos (Meta)") as unknown as { dia: string; nome: string; numero: string | null; conversas: number }[];
  const porDia = new Map<string, { nome: string; numero: string | null; conversas: number }[]>();
  for (const r of rows) porDia.set(r.dia, [...(porDia.get(r.dia) ?? []), r]);
  const dias: Record<string, DiaAtendimento> = {};
  const upserts: { dia: string; numero: string; meta: number }[] = [];
  for (const [dia, linhas] of porDia) {
    const { porNumero, semNumero } = somarPorNumero(linhas);
    dias[dia] = { meta: porNumero, semNumero, zapdata: null };
    for (const [numero, meta] of Object.entries(porNumero)) if (meta > 0) upserts.push({ dia, numero, meta }); // zero não vira linha: a tabela fica do tamanho dos dias com atendimento
    if (semNumero) upserts.push({ dia, numero: "?", meta: semNumero });
  }
  if (gravar && upserts.length) {
    try {
      await executar((d) => d.insert(schema.atendimentosDia).values(upserts.map((u) => ({ ...u, atualizadoEm: new Date() }))).onConflictDoUpdate({ target: [schema.atendimentosDia.dia, schema.atendimentosDia.numero], set: { meta: sql`excluded.meta`, atualizadoEm: sql`excluded.atualizado_em` }, setWhere: sql`${schema.atendimentosDia.meta} is distinct from excluded.meta` }), 15000, "gravar atendimentos");
    } catch (e) { console.warn("[atendimentos] histórico não gravado:", e instanceof Error ? e.message : e); }
  }
  // dias mais antigos que a janela: o que ficou gravado
  try {
    const antigos = await executar((d) => d.execute(sql`select dia::text as dia, numero, meta from atendimentos_dia where dia >= ${ATENDIMENTO_DESDE}::date and dia < ${primeiroFresco}::date`), 8000, "histórico de atendimentos") as unknown as { dia: string; numero: string; meta: number }[];
    for (const a of antigos) { const x = (dias[a.dia] ??= { meta: {}, semNumero: 0, zapdata: null }); if (a.numero === "?") x.semNumero = a.meta; else x.meta[a.numero] = a.meta; }
  } catch { /* tabela ainda não criada: só os dias da janela */ }
  // ZapData: contatos novos por dia e número (só quando já está enviando: algum contato nos últimos 7 dias)
  let zapdataAtivo = false;
  try {
    const z = await executar((d) => d.execute(sql`select dia::text as dia, numero, count(*)::int as n from contatos_novos where dia >= ${ATENDIMENTO_DESDE}::date group by 1, 2`), 8000, "contatos novos") as unknown as { dia: string; numero: string; n: number }[];
    zapdataAtivo = z.some((r) => r.dia >= somarDias(hoje, -7));
    if (zapdataAtivo) {
      for (const dia of Object.keys(dias)) dias[dia].zapdata = {};
      for (const r of z) { const x = (dias[r.dia] ??= { meta: {}, semNumero: 0, zapdata: {} }); (x.zapdata ??= {})[r.numero] = r.n; }
    }
  } catch { /* contatos_novos ainda não existe */ }
  const ativos = await executar((d) => d.execute(sql`select distinct numero_whatsapp as n, nome from campanhas where status = 'ACTIVE' and conta_id like 'act_%'`), 8000, "números ativos") as unknown as { n: string | null; nome: string }[];
  const numerosAtivos = [...new Set(ativos.map((a) => extrairNumeroWhatsapp(a.nome) ?? a.n).filter((n): n is string => !!n))];
  return { dias, numerosAtivos, zapdataAtivo };
}

/** O bloco para um período (puro): hoje/ontem/dia único → total do dia; vários dias → média por dia dos dias COMPLETOS (hoje fica de fora quando há outros). */
export function blocoAtendimentos(h: HistoricoAtendimentos, periodo: { inicio: Date; fim: Date }, agora: Date): Atendimentos {
  const hoje = diaDe(agora), ontem = somarDias(hoje, -1);
  const primeiro = diaDe(periodo.inicio), ultimo = diaDe(new Date(Math.max(periodo.inicio.getTime(), periodo.fim.getTime() - 1)));
  const todos: string[] = []; for (let d = primeiro; d <= ultimo && todos.length < 400; d = somarDias(d, 1)) todos.push(d);
  const vazio = (msg: string): Atendimentos => ({ dia: hoje, aviso: ATENDIMENTO_AVISO, teto: ATENDIMENTO_TETO, numeros: [], meta: {}, zapdata: null, semNumero: 0, indisponivel: msg });
  const comDados = todos.filter((d) => d >= ATENDIMENTO_DESDE && d <= hoje);
  const desde = primeiro < ATENDIMENTO_DESDE ? ATENDIMENTO_DESDE : null;
  const rotuloDe = (d: string) => (d === hoje ? "hoje" : d === ontem ? "ontem" : d.slice(8, 10) + "/" + d.slice(5, 7));
  const numerosDe = (usar: string[]) => {
    const s = new Set<string>(h.numerosAtivos);
    for (const d of usar) { for (const n of Object.keys(h.dias[d]?.meta ?? {})) s.add(n); for (const n of Object.keys(h.dias[d]?.zapdata ?? {})) s.add(n); }
    return [...s].sort();
  };
  if (!comDados.length) return vazio(`sem histórico de atendimentos antes de ${ATENDIMENTO_DESDE.slice(8, 10)}/${ATENDIMENTO_DESDE.slice(5, 7)}`);
  if (todos.length === 1) {
    const d = comDados[0]; const x = h.dias[d] ?? { meta: {}, semNumero: 0, zapdata: h.zapdataAtivo ? {} : null };
    return { dia: d, aviso: ATENDIMENTO_AVISO, teto: ATENDIMENTO_TETO, modo: "dia", rotulo: rotuloDe(d), numeros: numerosDe([d]), meta: x.meta, zapdata: h.zapdataAtivo ? (x.zapdata ?? {}) : null, semNumero: x.semNumero };
  }
  const usar = comDados.length > 1 && comDados.includes(hoje) ? comDados.filter((d) => d !== hoje) : comDados;
  const N = usar.length;
  const totalMeta: Record<string, number> = {}, totalZap: Record<string, number> = {}; let semNumero = 0;
  for (const d of usar) {
    const x = h.dias[d]; if (!x) continue;
    for (const [n, v] of Object.entries(x.meta)) totalMeta[n] = (totalMeta[n] ?? 0) + v;
    for (const [n, v] of Object.entries(x.zapdata ?? {})) totalZap[n] = (totalZap[n] ?? 0) + v;
    semNumero += x.semNumero;
  }
  const media = (t: Record<string, number>) => Object.fromEntries(Object.entries(t).map(([n, v]) => [n, Math.round(v / N)]));
  return { dia: usar[N - 1], aviso: ATENDIMENTO_AVISO, teto: ATENDIMENTO_TETO, modo: "media", rotulo: "média por dia", dias: N, numeros: numerosDe(usar), meta: media(totalMeta), zapdata: h.zapdataAtivo ? media(totalZap) : null, totalMeta, totalZapdata: h.zapdataAtivo ? totalZap : null, semNumero, desde };
}

/** Compatível com o pedido 7: o bloco de HOJE (sem gravar). */
export async function atendimentosHoje(agora = new Date()): Promise<Atendimentos> {
  const h = await carregarAtendimentos(agora, { gravar: false });
  const dia = diaDe(agora); const ini = fromZonedTime(`${dia}T00:00:00`, TZ);
  return blocoAtendimentos(h, { inicio: ini, fim: agora }, agora);
}
export { db };
