-- Pedido 18 (B4): de qual sócio é a retirada (erick | ian | null = os dois). Lida por SQL direto, fora do schema do drizzle.
ALTER TABLE lancamentos_manuais ADD COLUMN IF NOT EXISTS socio text;
