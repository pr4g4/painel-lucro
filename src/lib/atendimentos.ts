/**
 * Atendimentos por número de WhatsApp no dia (pedido 7, 30/11). Existe um teto de ~55 atendimentos por número por dia.
 * Fonte agora: Meta — conversas iniciadas pelos anúncios (action onsite_conversion.messaging_conversation_started_7d, ou
 * total_messaging_connection quando a conta usa essa), somadas por número (4 dígitos do nome da campanha) no dia de Brasília.
 * É uma APROXIMAÇÃO: o teto foi medido em contatos novos do dia (primeira mensagem), que o ZapData conta. Fonte futura: ZapData
 * por webhook (/api/zapdata/contato-novo), gravada em `contatos_novos`; quando houver, as duas contagens aparecem lado a lado.
 * Calculado na coleta e gravado no resumo pronto: a inicial não consulta nada para isto.
 */
import { sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { executar } from "@/db";
import { extrairNumeroWhatsapp } from "@/coletores/meta";

export const ATENDIMENTO_AVISO = 45; // amarelo
export const ATENDIMENTO_TETO = 55; // vermelho
const TZ = process.env.APP_TZ ?? "America/Sao_Paulo";
export type NivelAtendimento = "ok" | "aviso" | "alerta";
export const nivelAtendimento = (n: number): NivelAtendimento => (n >= ATENDIMENTO_TETO ? "alerta" : n >= ATENDIMENTO_AVISO ? "aviso" : "ok");

export type Atendimentos = {
  dia: string; aviso: number; teto: number;
  numeros: string[]; // todos os números a mostrar (campanhas ativas + quem teve conversa hoje), ordenados
  meta: Record<string, number>; // conversas iniciadas pelos anúncios hoje, por número
  semNumero: number; // conversas de campanhas cujo nome não traz número
  zapdata: Record<string, number> | null; // contatos novos hoje por número (null = ZapData ainda não está enviando)
};
const diaDe = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

/** Soma por número (puro, testável): linhas por campanha → conversas por número. */
export function somarPorNumero(linhas: { nome: string; numero: string | null; conversas: number }[]): { porNumero: Record<string, number>; semNumero: number } {
  const porNumero: Record<string, number> = {}; let semNumero = 0;
  for (const l of linhas) {
    const n = extrairNumeroWhatsapp(l.nome) ?? l.numero; // o nome atual manda; a coluna numero_whatsapp cobre campanha sem número no nome
    if (n) porNumero[n] = (porNumero[n] ?? 0) + Math.round(l.conversas); else semNumero += Math.round(l.conversas);
  }
  return { porNumero, semNumero };
}

/** UMA consulta agregada no banco (some só as linhas de hoje, devolve ~1 linha por campanha) + 2 minúsculas. */
export async function atendimentosHoje(agora = new Date()): Promise<Atendimentos> {
  const dia = diaDe(agora);
  const ini = fromZonedTime(`${dia}T00:00:00`, TZ), fim = new Date(ini.getTime() + 86_400_000);
  const rows = await executar((d) => d.execute(sql`
    select l.campanha_id, max(l.descricao) as nome, max(c.numero_whatsapp) as numero,
           coalesce(sum(case when t.a > 0 then t.a else t.b end), 0)::float as conversas
    from lancamentos l
    left join campanhas c on c.conta_id = l.conta_id and c.campanha_id = l.campanha_id
    cross join lateral (
      select coalesce(sum((x->>'value')::numeric) filter (where x->>'action_type' = 'onsite_conversion.messaging_conversation_started_7d'), 0) as a,
             coalesce(sum((x->>'value')::numeric) filter (where x->>'action_type' = 'onsite_conversion.total_messaging_connection'), 0) as b
      from jsonb_array_elements(case when jsonb_typeof(l.payload->'actions') = 'array' then l.payload->'actions' else '[]'::jsonb end) x) t
    where l.fonte = 'meta' and l.tipo = 'gasto_anuncio' and l.instante >= ${ini.toISOString()}::timestamptz and l.instante < ${fim.toISOString()}::timestamptz
    group by l.campanha_id`), 12000, "atendimentos (Meta)") as unknown as { nome: string; numero: string | null; conversas: number }[];
  const { porNumero, semNumero } = somarPorNumero(rows);
  const ativos = await executar((d) => d.execute(sql`select distinct numero_whatsapp as n, nome from campanhas where status = 'ACTIVE' and conta_id like 'act_%'`), 8000, "números ativos") as unknown as { n: string | null; nome: string }[];
  const numeros = new Set<string>(Object.keys(porNumero));
  for (const a of ativos) { const n = extrairNumeroWhatsapp(a.nome) ?? a.n; if (n) numeros.add(n); }
  let zapdata: Record<string, number> | null = null;
  try {
    const z = await executar((d) => d.execute(sql`select numero, count(*) filter (where dia = ${dia}::date)::int as hoje, count(*)::int as total from contatos_novos where dia >= (${dia}::date - 7) group by numero`), 8000, "contatos novos") as unknown as { numero: string; hoje: number; total: number }[];
    if (z.length) { zapdata = {}; for (const r of z) { zapdata[r.numero] = r.hoje; numeros.add(r.numero); } }
  } catch { /* tabela ainda não existe ou ZapData não configurado: só Meta */ }
  return { dia, aviso: ATENDIMENTO_AVISO, teto: ATENDIMENTO_TETO, numeros: [...numeros].sort(), meta: porNumero, semNumero, zapdata };
}
