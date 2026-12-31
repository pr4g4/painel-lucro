-- Pedido 20: compras da Meta por campanha e dia (Insights, sem quebra por hora).
CREATE TABLE IF NOT EXISTS meta_compras_dia (conta_id text NOT NULL, campanha_id text NOT NULL, dia date NOT NULL, compras numeric NOT NULL DEFAULT 0, atualizado_em timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (conta_id, campanha_id, dia));
ALTER TABLE meta_compras_dia ENABLE ROW LEVEL SECURITY;
