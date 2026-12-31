CREATE TABLE IF NOT EXISTS config_segura (chave text PRIMARY KEY NOT NULL, valor text NOT NULL, atualizado_em timestamptz NOT NULL DEFAULT now());
ALTER TABLE config_segura ENABLE ROW LEVEL SECURITY;
