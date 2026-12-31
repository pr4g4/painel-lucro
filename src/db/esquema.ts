/**
 * Verifica, no início de cada coleta, se o banco tem tudo o que o código usa (colunas/tabelas/valores de enum das migrações).
 * O que faltar é aplicado com comandos idempotentes (IF NOT EXISTS). Se o banco não deixar, abre aviso "migracao_pendente"
 * (faixa vermelha em todas as páginas) com o arquivo a rodar. Resultado fica 1 h em memória.
 */
import { sql } from "drizzle-orm";
import { db } from "./index";
import { CLASSE_SQL } from "@/lib/caixa";

type Pendencia = { migracao: string; item: string; comando: string };

/** Cada item: como detectar e o comando idempotente que o cria. Toda migração nova entra aqui. */
const ITENS: { migracao: string; item: string; existe: string; comando: string }[] = [
  { migracao: "0001_zenith_eventos.sql", item: "tabela zenith_eventos", existe: "select 1 from information_schema.tables where table_name = 'zenith_eventos'", comando: `CREATE TABLE IF NOT EXISTS zenith_eventos (id serial PRIMARY KEY NOT NULL, evento_id text NOT NULL, tipo text NOT NULL, timestamp_zenith timestamp with time zone, recebido_em timestamp with time zone DEFAULT now() NOT NULL, assinatura_ok boolean DEFAULT false NOT NULL, processado boolean DEFAULT false NOT NULL, resultado text, venda_id_origem text, payload jsonb NOT NULL, CONSTRAINT zenith_eventos_evento_id_unique UNIQUE(evento_id)); CREATE INDEX IF NOT EXISTS zenith_eventos_recebido ON zenith_eventos USING btree (recebido_em)` },
  { migracao: "0003_alertas.sql", item: "tabela alertas", existe: "select 1 from information_schema.tables where table_name = 'alertas'", comando: `CREATE TABLE IF NOT EXISTS alertas (id serial PRIMARY KEY NOT NULL, chave text NOT NULL, tipo text NOT NULL, estado text DEFAULT 'aberto' NOT NULL, mensagem text NOT NULL, aberto_em timestamp with time zone DEFAULT now() NOT NULL, ultimo_envio_em timestamp with time zone, resolvido_em timestamp with time zone, envios integer DEFAULT 0 NOT NULL, ultimo_erro text, CONSTRAINT alertas_chave_unique UNIQUE(chave))` },
  { migracao: "0004_aporte_e_ads.sql", item: "coluna campanhas.orcamento_diario", existe: "select 1 from information_schema.columns where table_name = 'campanhas' and column_name = 'orcamento_diario'", comando: "ALTER TABLE campanhas ADD COLUMN IF NOT EXISTS orcamento_diario numeric(14, 2)" },
  { migracao: "0004_aporte_e_ads.sql", item: "coluna campanhas.orcamento_moeda", existe: "select 1 from information_schema.columns where table_name = 'campanhas' and column_name = 'orcamento_moeda'", comando: "ALTER TABLE campanhas ADD COLUMN IF NOT EXISTS orcamento_moeda text" },
  { migracao: "0005_orcamento_tipo.sql", item: "coluna campanhas.orcamento_tipo", existe: "select 1 from information_schema.columns where table_name = 'campanhas' and column_name = 'orcamento_tipo'", comando: "ALTER TABLE campanhas ADD COLUMN IF NOT EXISTS orcamento_tipo text" },
  { migracao: "0006_resumos.sql", item: "tabela resumos", existe: "select 1 from information_schema.tables where table_name = 'resumos'", comando: "CREATE TABLE IF NOT EXISTS resumos (chave text PRIMARY KEY NOT NULL, calculado_em timestamp with time zone DEFAULT now() NOT NULL, dados jsonb NOT NULL)" },
  { migracao: "0007_contatos_novos.sql", item: "tabela contatos_novos", existe: "select 1 from information_schema.tables where table_name = 'contatos_novos'", comando: "CREATE TABLE IF NOT EXISTS contatos_novos (id serial PRIMARY KEY NOT NULL, dia date NOT NULL, numero text NOT NULL, contato text, recebido_em timestamp with time zone DEFAULT now() NOT NULL); CREATE UNIQUE INDEX IF NOT EXISTS contatos_novos_dia_numero_contato ON contatos_novos USING btree (dia, numero, contato)" },
  { migracao: "0008_atendimentos_dia.sql", item: "tabela atendimentos_dia", existe: "select 1 from information_schema.tables where table_name = 'atendimentos_dia'", comando: "CREATE TABLE IF NOT EXISTS atendimentos_dia (id serial PRIMARY KEY NOT NULL, dia date NOT NULL, numero text NOT NULL, meta integer DEFAULT 0 NOT NULL, atualizado_em timestamp with time zone DEFAULT now() NOT NULL); CREATE UNIQUE INDEX IF NOT EXISTS atendimentos_dia_dia_numero ON atendimentos_dia USING btree (dia, numero)" },
  { migracao: "0009_custos_fixos_e_caixa.sql", item: "tabela custos_fixos", existe: "select 1 from information_schema.tables where table_name = 'custos_fixos'", comando: "CREATE TABLE IF NOT EXISTS custos_fixos (id serial PRIMARY KEY NOT NULL, nome text NOT NULL, valor numeric(18, 6) DEFAULT '0' NOT NULL, moeda text DEFAULT 'BRL' NOT NULL, periodicidade text DEFAULT 'mensal' NOT NULL, dia_cobranca integer DEFAULT 1 NOT NULL, inicio date NOT NULL, fim date, ativo boolean DEFAULT true NOT NULL, criado_em timestamp with time zone DEFAULT now() NOT NULL); CREATE UNIQUE INDEX IF NOT EXISTS custos_fixos_nome ON custos_fixos USING btree (nome)" },
  { migracao: "0009_custos_fixos_e_caixa.sql", item: "tabela caixa_registros", existe: "select 1 from information_schema.tables where table_name = 'caixa_registros'", comando: "CREATE TABLE IF NOT EXISTS caixa_registros (id serial PRIMARY KEY NOT NULL, tipo text NOT NULL, data timestamp with time zone NOT NULL, valor numeric(18, 2) NOT NULL, valor2 numeric(18, 2), moeda text DEFAULT 'BRL' NOT NULL, observacao text, criado_em timestamp with time zone DEFAULT now() NOT NULL)" },
  { migracao: "0010_caixa_detalhe.sql", item: "colunas caixa_registros.a_liberar/reserva", existe: "select 1 from information_schema.columns where table_name = 'caixa_registros' and column_name = 'reserva_ate'", comando: "ALTER TABLE caixa_registros ADD COLUMN IF NOT EXISTS a_liberar numeric(18, 2); ALTER TABLE caixa_registros ADD COLUMN IF NOT EXISTS a_liberar_ate date; ALTER TABLE caixa_registros ADD COLUMN IF NOT EXISTS reserva numeric(18, 2); ALTER TABLE caixa_registros ADD COLUMN IF NOT EXISTS reserva_ate date" },
  { migracao: "0016_meta_compras_dia.sql", item: "tabela meta_compras_dia", existe: "select 1 from information_schema.tables where table_name = 'meta_compras_dia'", comando: "CREATE TABLE IF NOT EXISTS meta_compras_dia (conta_id text NOT NULL, campanha_id text NOT NULL, dia date NOT NULL, compras numeric NOT NULL DEFAULT 0, atualizado_em timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (conta_id, campanha_id, dia))" },
  { migracao: "0016b_meta_compras_dia_rls.sql", item: "RLS meta_compras_dia", existe: "select 1 from pg_tables where tablename = 'meta_compras_dia' and rowsecurity", comando: "ALTER TABLE meta_compras_dia ENABLE ROW LEVEL SECURITY" },
  { migracao: "0015_socio_retirada.sql", item: "coluna lancamentos_manuais.socio", existe: "select 1 from information_schema.columns where table_name = 'lancamentos_manuais' and column_name = 'socio'", comando: "ALTER TABLE lancamentos_manuais ADD COLUMN IF NOT EXISTS socio text" },
  { migracao: "0014_config_segura.sql", item: "tabela config_segura", existe: "select 1 from information_schema.tables where table_name = 'config_segura'", comando: "CREATE TABLE IF NOT EXISTS config_segura (chave text PRIMARY KEY NOT NULL, valor text NOT NULL, atualizado_em timestamptz NOT NULL DEFAULT now())" },
  { migracao: "0013_retirada.sql", item: "valor 'retirada' no enum tipo_manual", existe: "select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'tipo_manual' and e.enumlabel = 'retirada'", comando: "ALTER TYPE tipo_manual ADD VALUE IF NOT EXISTS 'retirada'" },
  { migracao: "0004_aporte_e_ads.sql", item: "valor 'aporte' no enum tipo_manual", existe: "select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'tipo_manual' and e.enumlabel = 'aporte'", comando: "ALTER TYPE tipo_manual ADD VALUE IF NOT EXISTS 'aporte'" },
  // 0012 (pedido 13, 21/12): consultas leves. A classe de pagamento vira coluna calculada (o caixa não lê mais o payload de cada venda) e índices.
  { migracao: "0012_leveza.sql", item: "coluna vendas.classe_pagto", existe: "select 1 from information_schema.columns where table_name = 'vendas' and column_name = 'classe_pagto'", comando: `ALTER TABLE vendas ADD COLUMN IF NOT EXISTS classe_pagto text GENERATED ALWAYS AS (${CLASSE_SQL.replace(/\s+/g, " ")}) STORED` },
  { migracao: "0012_leveza.sql", item: "índice vendas_zenith_aprovada", existe: "select 1 from pg_indexes where indexname = 'vendas_zenith_aprovada'", comando: "CREATE INDEX IF NOT EXISTS vendas_zenith_aprovada ON vendas (aprovada_em) WHERE fonte = 'zenith' AND aprovada_em IS NOT NULL" },
  { migracao: "0012_leveza.sql", item: "índice avisos_criado", existe: "select 1 from pg_indexes where indexname = 'avisos_criado'", comando: "CREATE INDEX IF NOT EXISTS avisos_criado ON avisos (criado_em DESC)" },
  { migracao: "0012_leveza.sql", item: "índice avisos_abertos", existe: "select 1 from pg_indexes where indexname = 'avisos_abertos'", comando: "CREATE INDEX IF NOT EXISTS avisos_abertos ON avisos (tipo, fonte) WHERE resolvido_em IS NULL" },
  { migracao: "0012_leveza.sql", item: "índice caixa_registros_data", existe: "select 1 from pg_indexes where indexname = 'caixa_registros_data'", comando: "CREATE INDEX IF NOT EXISTS caixa_registros_data ON caixa_registros (data)" },
];

const g = globalThis as unknown as { __esquemaOk?: number };

export type ResultadoEsquema = { ok: boolean; aplicados: string[]; pendentes: Pendencia[]; erro?: string };

export async function verificarEsquema(forcar = false): Promise<ResultadoEsquema> {
  if (!forcar && g.__esquemaOk && Date.now() - g.__esquemaOk < 3_600_000) return { ok: true, aplicados: [], pendentes: [] };
  const aplicados: string[] = []; const pendentes: Pendencia[] = [];
  try {
    for (const it of ITENS) {
      const r = (await db.execute(sql.raw(it.existe))) as unknown as unknown[];
      if (r.length) continue;
      if (it.comando) {
        try {
          for (const cmd of it.comando.split(";").map((c) => c.trim()).filter(Boolean)) await db.execute(sql.raw(cmd));
          // confere de verdade (não confia no sucesso do comando)
          const r2 = (await db.execute(sql.raw(it.existe))) as unknown as unknown[];
          if (r2.length) { aplicados.push(it.item); console.warn(`[esquema] aplicado sozinho: ${it.item} (${it.migracao})`); continue; }
        } catch (e) { console.error(`[esquema] não consegui aplicar "${it.item}" (${it.migracao}):`, e instanceof Error ? `${e.message} ${(e as { cause?: Error }).cause?.message ?? ""}` : e); }
      }
      pendentes.push({ migracao: it.migracao, item: it.item, comando: it.comando });
    }
    // Segurança (alerta do Supabase, 12/12): tabelas do schema public sem RLS ficam abertas pela API pública (URL + chave anon). O app só acessa o banco
    // pela conexão direta do servidor (papel dono das tabelas, que ignora RLS), então ligar RLS SEM políticas fecha a API pública sem afetar o painel.
    try {
      const abertas = (await db.execute(sql.raw("select tablename from pg_tables where schemaname = 'public' and not rowsecurity"))) as unknown as { tablename: string }[];
      for (const t of abertas) { await db.execute(sql.raw(`ALTER TABLE public."${t.tablename.replace(/"/g, '""')}" ENABLE ROW LEVEL SECURITY`)); aplicados.push(`RLS em ${t.tablename}`); console.warn(`[esquema] RLS ligado em ${t.tablename}`); }
    } catch (e) { console.error("[esquema] não consegui ligar o RLS:", e instanceof Error ? e.message : e); }
  } catch (e) { return { ok: false, aplicados, pendentes, erro: e instanceof Error ? e.message : String(e) }; }
  if (!pendentes.length) g.__esquemaOk = Date.now();
  return { ok: pendentes.length === 0, aplicados, pendentes };
}

/** Texto da faixa/aviso: "Migração 0004 pendente: rode drizzle/0004_aporte_e_ads.sql no Supabase (faltam: …)". */
export function mensagemMigracao(p: Pendencia[]): string {
  const porArquivo = new Map<string, string[]>();
  for (const x of p) porArquivo.set(x.migracao, [...(porArquivo.get(x.migracao) ?? []), x.item]);
  return [...porArquivo.entries()].map(([arq, itens]) => `Migração ${arq.slice(0, 4)} pendente: rode drizzle/${arq} no SQL Editor do Supabase (faltam: ${itens.join(", ")})`).join(" · ");
}
