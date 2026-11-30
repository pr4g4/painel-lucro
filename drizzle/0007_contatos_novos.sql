-- Contatos novos por número (ZapData por webhook, desativado até existir ZAPDATA_WEBHOOK_SECRET). Aplicada sozinha pelo app.
CREATE TABLE IF NOT EXISTS "contatos_novos" ("id" serial PRIMARY KEY NOT NULL, "dia" date NOT NULL, "numero" text NOT NULL, "contato" text, "recebido_em" timestamp with time zone DEFAULT now() NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS "contatos_novos_dia_numero_contato" ON "contatos_novos" USING btree ("dia","numero","contato");
