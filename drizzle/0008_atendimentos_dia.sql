-- Histórico diário de atendimentos por número (pedido 8, 01/12). Aplicada sozinha pelo app.
CREATE TABLE IF NOT EXISTS "atendimentos_dia" ("id" serial PRIMARY KEY NOT NULL, "dia" date NOT NULL, "numero" text NOT NULL, "meta" integer DEFAULT 0 NOT NULL, "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS "atendimentos_dia_dia_numero" ON "atendimentos_dia" USING btree ("dia","numero");
