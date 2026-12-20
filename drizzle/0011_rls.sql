-- Liga a segurança em nível de linha (RLS) em todas as tabelas do schema public, SEM políticas: a API pública do Supabase (chave anon) deixa de
-- enxergar qualquer dado. O painel acessa o banco pela conexão direta do servidor (papel dono das tabelas), que ignora o RLS.
-- O app aplica isto sozinho (src/db/esquema.ts); este arquivo é só a versão manual (SQL Editor do Supabase).
DO $$ DECLARE t text; BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND NOT rowsecurity LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;
