-- Pedido 13 (21/12): consultas leves. O app aplica isto sozinho (src/db/esquema.ts); esta é a versão manual.
ALTER TABLE vendas ADD COLUMN IF NOT EXISTS classe_pagto text GENERATED ALWAYS AS (
  case when lower(coalesce(payload->>'metodo_pagamento', payload->>'metodo', payload->'data'->>'paymentMethod', payload->'data'->>'method', '')) like '%oxxo%' then 'oxxo'
  when moeda = 'ARS' or lower(coalesce(payload->>'metodo_pagamento', payload->>'metodo', payload->'data'->>'paymentMethod', payload->'data'->>'method', '')) ~ 'cbu|bank_transfer' then 'cbu'
  when lower(coalesce(payload->>'metodo_pagamento', payload->>'metodo', payload->'data'->>'paymentMethod', payload->'data'->>'method', '')) ~ 'spei|clabe' then 'spei'
  when lower(coalesce(payload->>'metodo_pagamento', payload->>'metodo', payload->'data'->>'paymentMethod', payload->'data'->>'method', '')) ~ 'card|tarjeta|credit|debit' then 'cartao' else 'outros' end) STORED;
CREATE INDEX IF NOT EXISTS vendas_zenith_aprovada ON vendas (aprovada_em) WHERE fonte = 'zenith' AND aprovada_em IS NOT NULL;
CREATE INDEX IF NOT EXISTS avisos_criado ON avisos (criado_em DESC);
CREATE INDEX IF NOT EXISTS avisos_abertos ON avisos (tipo, fonte) WHERE resolvido_em IS NULL;
CREATE INDEX IF NOT EXISTS caixa_registros_data ON caixa_registros (data);
