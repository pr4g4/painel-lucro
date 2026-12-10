-- Saldo conferido na Zenith com o detalhe do que está em processamento (a liberar × reserva) e antecipações/saques (pedido 10, 10/12). Aplicada sozinha pelo app.
ALTER TABLE "caixa_registros" ADD COLUMN IF NOT EXISTS "a_liberar" numeric(18, 2);
ALTER TABLE "caixa_registros" ADD COLUMN IF NOT EXISTS "a_liberar_ate" date;
ALTER TABLE "caixa_registros" ADD COLUMN IF NOT EXISTS "reserva" numeric(18, 2);
ALTER TABLE "caixa_registros" ADD COLUMN IF NOT EXISTS "reserva_ate" date;
