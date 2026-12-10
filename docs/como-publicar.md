# Como publicar de graça (passo a passo para leigo)

Tempo: ~40 minutos. Custo: R$ 0. Você vai criar duas contas entrando com o GitHub: **Supabase** (banco) e **Vercel** (site). Nunca cole senha ou chave em chat; só nos lugares indicados.

Antes de começar, tenha à mão: seu login do GitHub (onde está o repositório `pr4g4/painel-lucro`).

---

## Parte 1 — Banco no Supabase (10 min)

1. Abra **https://supabase.com** → **Start your project** → **Continue with GitHub** → autorize.
2. Clique **New project**.
   - Organization: a sua (já vem criada).
   - Name: `painel-lucro`
   - Database Password: clique **Generate a password** e **copie para um lugar seguro** (Notas do celular, por exemplo). Você vai usar daqui a pouco.
   - Region: a mesma da Vercel. Desde 13/11 o banco é o projeto `speijoncbtkhyqigebrc` em **us-east-1 (Virgínia)** e as funções da Vercel rodam em `iad1` (vercel.json), na mesma região: consulta não cruza continente.
   - Plan: **Free**.
   - Clique **Create new project** e espere 1–2 minutos.
3. Pegar a **URL de conexão**:
   - No topo da tela do projeto clique **Connect** (botão perto do nome do projeto).
   - Em **Connection string**, escolha **Transaction pooler** (porta 6543) e **URI**.
   - Copie o texto que começa com `postgresql://postgres.xxxx:[YOUR-PASSWORD]@...`.
   - Troque `[YOUR-PASSWORD]` pela senha gerada no passo 2. Guarde essa linha inteira: ela é a sua **DATABASE_URL**.
4. Criar as tabelas: no menu esquerdo clique **SQL Editor** → **New query** → abra no GitHub o arquivo `drizzle/0000_smiling_darkhawk.sql` do repositório, clique **Raw**, copie TUDO, cole no editor e clique **Run**. Deve aparecer "Success".

## Parte 2 — Site na Vercel (10 min)

5. Abra **https://vercel.com** → **Sign Up** → **Continue with GitHub** → autorize. Plano **Hobby** (grátis).
6. Clique **Add New…** → **Project** → ao lado de `pr4g4/painel-lucro` clique **Import**.
   - Se o repositório não aparecer: **Adjust GitHub App Permissions** → marque o repositório → Save.
7. Antes de clicar Deploy, abra **Environment Variables** e adicione uma por uma (nome à esquerda, valor à direita, **Add** depois de cada):

   | Nome | Valor |
   |---|---|
   | `DATABASE_URL` | a linha do passo 3 |
   | `SESSION_SECRET` | 40 letras/números aleatórios (digite qualquer coisa longa, ex.: bata no teclado 40 vezes) |
   | `CRON_SECRET` | outra sequência longa aleatória (anote: vai usar na Parte 3) |
   | `APP_TZ` | `America/Sao_Paulo` |
   | `META_ACT_00` | `act_240727500555671` |
   | `META_ACT_01` | `act_210256430938513` |
   | `SEED_SENHA_ERICK` | a senha que VOCÊ vai usar para entrar no app |
   | `SEED_SENHA_IAN` | a senha do Ian |

   As chaves das fontes (`META_TOKEN`, `OPENAI_ADMIN_KEY`, `OPENAI_PROJECT_ID`, `KIE_API_KEY`, `ZENITH_WEBHOOK_SECRET`) você adiciona depois, quando tiver (Settings → Environment Variables → Add → depois **Redeploy**).
8. Clique **Deploy**. Espere 2–3 minutos até "Congratulations". Clique **Continue to Dashboard** e copie o endereço do site (algo como `https://painel-lucro-xxxx.vercel.app`).

## Parte 3 — Criar os usuários e o agendador (10 min)

9. **Usuários, parâmetros, frentes, categorias e ZapData (seed).** Sem instalar nada:
   - Abra no navegador: `https://SEU-SITE.vercel.app/api/seed?segredo=SEU_CRON_SECRET` (troque pelos seus valores). Deve responder `{"ok":true,...}`. Essa rota só funciona com o segredo e só cria o que ainda não existe.
10. **Agendador (coleta a cada 10 min, grátis).** No Supabase → **SQL Editor** → New query → abra `supabase/agendador.sql` do repositório, cole, troque `<SEU-APP>` pelo endereço do site e `<MESMO VALOR DE CRON_SECRET DA VERCEL>` pelo valor do passo 7, e clique **Run**.
    - Para conferir: nova query com `select * from cron.job;` → deve listar `painel-coleta-10min`.
11. Entre no site com `erick` e a senha de `SEED_SENHA_ERICK`. Vá em **Parâmetros** e troque as senhas se quiser. Depois pode apagar `SEED_SENHA_*` da Vercel.

## Migrações posteriores (o app aplica sozinho; rodar à mão só se a faixa vermelha pedir)
- 0005 (06/11): coluna `campanhas.orcamento_tipo` ("dia" ou "vitalicio").
- 0006 (13/11): tabela `resumos` (resumos prontos da inicial).
- 0010 (10/12): colunas `a_liberar`, `a_liberar_ate`, `reserva`, `reserva_ate` em `caixa_registros`.
- 0009 (10/12): tabelas `custos_fixos` e `caixa_registros`.
- 0008 (01/12): tabela `atendimentos_dia` (histórico diário de atendimentos por número, Meta).
- 0007 (30/11): tabela `contatos_novos` (contatos novos por número, ZapData por webhook; desligado até existir `ZAPDATA_WEBHOOK_SECRET`).
Desde 02/11 toda coleta começa conferindo o banco e aplica sozinha o que faltar (CREATE TABLE / ALTER ... IF NOT EXISTS). Só se o banco recusar aparece a faixa "Migração X pendente"; aí sim rode o arquivo abaixo no SQL Editor.
- `drizzle/0001_zenith_eventos.sql` (tabela de eventos do webhook) — já rodou se o webhook funciona.
- `drizzle/0002_indices_desempenho.sql` (índices; deixa as páginas rápidas): raw https://raw.githubusercontent.com/pr4g4/painel-lucro/main/drizzle/0002_indices_desempenho.sql → cole → Run.
- `drizzle/0003_alertas.sql` (estado dos alertas de WhatsApp).
- `drizzle/0004_aporte_e_ads.sql` (aporte de sócio nos lançamentos manuais; orçamento diário das campanhas): raw https://raw.githubusercontent.com/pr4g4/painel-lucro/main/drizzle/0004_aporte_e_ads.sql → cole → Run.
- Depois de qualquer deploy que crie parâmetros novos, abra `https://SEU-SITE.vercel.app/api/seed?segredo=…` (cria só o que falta).

## Parte 4 — Ligar cada fonte (quando tiver a chave)

- **Meta:** Business Manager → Configurações → Usuários do sistema → criar usuário "painel" → **Gerar token** com permissão `ads_read` nas duas contas → colar em `META_TOKEN` na Vercel → Redeploy. No site, **Atualizar agora**; em **Avisos** aparece se a conta entregou dados por hora ou só por dia.
- **OpenAI:** platform.openai.com → Settings → Organization → **Admin keys** → Create → colar em `OPENAI_ADMIN_KEY`. Em Settings → Projects, copie o ID do projeto "Cenas Ligeras" para `OPENAI_PROJECT_ID`.
- **kie.ai:** painel do Ian → API Keys → copiar a "Default" → `KIE_API_KEY`. No site, **Parâmetros** → `kie_usd_por_credito` → preço real por crédito.
- **Saldos das IAs (cartões no topo do Painel e do Resumo):** kie.ai é lido da API a cada 10 min. OpenAI não tem endpoint de saldo: o cartão mostra saldo ESTIMADO = último "saldo conferido" + recargas registradas − consumo desde então. Sempre que recarregar, clique **Registrar recarga / saldo conferido** no cartão (tipo Recarga, valor, hora). De vez em quando, abra platform.openai.com → Billing, leia o "credit balance" e registre como **Saldo conferido**: isso zera a diferença do estimado. Alertas (parâmetros `alerta_saldo_horas` = 6 e `alerta_saldo_usd` = 3) aparecem em Avisos e no cartão em vermelho. Rode `/api/seed?segredo=…` uma vez após publicar para gravar a referência inicial (US$ 8,03 em 04/10 23:48).
- **Zenith (webhook oficial):**
  1. **Tabela nova no banco (uma vez):** Supabase → SQL Editor → New query → cole o conteúdo de `drizzle/0001_zenith_eventos.sql` (raw: https://raw.githubusercontent.com/pr4g4/painel-lucro/main/drizzle/0001_zenith_eventos.sql) → Run.
  2. Na Zenith → Integrações → Webhooks → **Adicionar endpoint**: URL `https://SEU-SITE.vercel.app/api/zenith/webhook`. Marque os eventos: `deposit.credited`, `payment.captured`, `checkout.succeeded`, `payment.pending`, `payment.refunded`, `payment.chargeback`. Copie o **segredo de assinatura** que a Zenith mostrar.
  3. Vercel → Settings → Environment Variables → `ZENITH_WEBHOOK_SECRET` = esse segredo → Redeploy.
  4. Teste: faça uma venda de teste (ou use "enviar evento de teste" na Zenith) e veja em **Lançamentos** (fonte Zenith) e em **Avisos**. Todo evento recebido fica guardado na tabela `zenith_eventos` (Supabase → Table Editor) para auditoria.
  5. Vendas anteriores ao webhook: Zenith → Vendas → Conciliação em CSV → Baixar CSV → app → **Importar CSV**.
  6. Venda duplicada (o mesmo pagamento SPEI chega como `deposit.credited` e `payment.captured`/`checkout.succeeded` com ids diferentes): o app liga os dois por qualquer id em comum no payload e, se não houver, por mesmo valor + moeda + famílias diferentes em até 10 min. Para achar duplicadas antigas: `https://SEU-SITE.vercel.app/api/zenith/reprocessar?dedup=1` (só lista) e depois `…?dedup=aplicar` (anula a sobra como `cancelada`, com observação; nada é apagado).
  7. Se algum evento do webhook falhar por falta de câmbio (fim de semana sem PTAX), ele é reprocessado sozinho na próxima coleta de câmbio (a cada 10 min). Para forçar agora e ver os números, abra logado: `https://SEU-SITE.vercel.app/api/zenith/reprocessar?cambio=1` (mostra quantas taxas PTAX há por moeda, a data da última e o que foi reprocessado).
  Regra: a mesma venda pode chegar como `deposit.credited` e também `payment.captured`/`checkout.succeeded`; o app conta a receita **uma vez por `referenceId`** (sem referenceId, por `data.id`). Reembolso entra como linha negativa na data do reembolso. Reserva retida = 10% do bruto (parâmetro).

## O que o painel tem (enxuto desde 13/11)
Erick e Ian usam só a **inicial**: período (Hoje · Ontem · 7 dias · Mais), lucro líquido, metade por sócio, comparação com o período anterior, receita líquida, Meta (ou Meta + TikTok) com imposto, IA, nº de vendas, **funil** (vendas geradas no período, pendentes em quantidade e valor, conversão = aprovadas ÷ geradas, como a "Taxa de aprovação" da Zenith), gráfico do lucro acumulado e saldos das IAs.
As outras telas foram apagadas. Ficaram só as necessárias para os dados continuarem certos:
- **/avisos** — estado das fontes e avisos (webhook rejeitado, migração, vendas faltando…).
- **/importar** — CSV da Zenith (conciliação e exportação) e do TikTok.
- **/parametros** — parâmetros com vigência, frentes, **lançamentos manuais** (ZapData, operação, entradas, aportes) e categorias, **créditos da OpenAI** (recarga / saldo conferido), usuários; no celular, tema e Sair ficam aqui.
- Rotas de API: coleta, webhook e conferência da Zenith (`/api/zenith/eventos`), recuperação da Meta, `/api/resumo`, `/api/saude`, `/api/diagnostico`, `/api/aquecer`.

## Consumo do banco (por que o painel lê pouco)
Desde 13/11 (pedido 4) o cálculo da inicial acontece **só na coleta** (a cada 10 min, no "Atualizar agora" e nas gravações que mudam o lucro: lançamento manual, parâmetro, CSV, venda criada na conferência da Zenith) e fica gravado na tabela `resumos`: uma linha por período pronto (hoje, ontem, 7 dias, marco zero, mês atual, últimas 6 h, últimas 24 h) com totais, comparação, funil, gráfico, saldos das IAs e estado das coletas, mais uma linha minúscula `vivo:hoje`. A inicial, a barra Hoje, o `/api/vivo` e o `/api/resumo` só leem essa linha (≈ 8 KB). O webhook da Zenith não recalcula nada: a próxima coleta faz. Período personalizado, fuso do México ou opções fora do padrão calculam na hora (raro).
Na coleta, vendas e lançamentos são lidos **agregados no banco** (count/sum por hora nas últimas 48 h e por dia antes disso), uma vez cada, sem a coluna `payload`.

## Conferir a Zenith (venda que falta)
- `/api/zenith/eventos?dia=AAAA-MM-DD` (logado como editor): eventos recebidos no dia, o que o painel fez com cada um, vendas gravadas e o botão **criar venda** para um evento que foi mesclado por engano. Sem evento no horário = webhook não chegou → CSV de Conciliação em /importar.
- CSV "Exportar" em /importar: além de atualizar status, abre o aviso **vendas_faltando** com as referências que o painel não tem.

## Se algo der errado
- Site abre mas dá erro 500: quase sempre `DATABASE_URL` errada (senha ou `[YOUR-PASSWORD]` não trocado). Corrija em Settings → Environment Variables → Redeploy.
- "Fonte X não configurada" em Avisos: falta a chave daquela fonte; normal até você colar.
- Projeto do Supabase "paused": clique **Restore project** (acontece se ficar 7 dias sem uso).

## TikTok Ads (gasto de anúncios)
Dois jeitos de o gasto do TikTok entrar no painel. Nenhum muda a Meta.

**A) Pela API (automático, a cada 10 min)** — precisa de um token do Marketing API:
1. Entre em https://business-api.tiktok.com/portal/ com a conta do TikTok for Business → **My Apps** → **Create an App** (nome "Painel de Lucro", tipo Marketing API). Em "Scope of permission" marque **Ad Account Management → Read** e **Reporting → Read**.
2. Depois de criado, abra o app → **Authorization**: copie a *authorization URL*, abra no navegador, escolha a conta de anúncios e autorize. Na página de retorno aparece o **auth_code**; no app, use "Generate Access Token" com esse código (ou a tela "Get Long-term Access Token"). O token de longa duração não expira sozinho.
3. Anote o **Advertiser ID** (Ads Manager → canto superior, ao lado do nome da conta).
4. Na Vercel: Settings → Environment Variables → `TIKTOK_ACCESS_TOKEN` (o token) e `TIKTOK_ADVERTISER_IDS` (um ou mais ids separados por vírgula) → Redeploy.
5. Em 10 min a fonte "TikTok Ads" aparece em Avisos → Estado das fontes. Erro de token ou permissão vem explicado em português.

**B) Sem API (manual)** — Ads Manager → Relatórios → exportar por campanha com as colunas Nome da campanha, Data (por dia ou por hora) e Custo → em **/importar**, bloco "TikTok Ads (CSV)", escolha a moeda da conta e suba o arquivo. Importar de novo não duplica.

Conta atual: Advertiser ID `7685204406018605072` (moeda BRL, fuso de Brasília). Se o mesmo dia tiver sido importado por CSV antes de a API ligar, a API substitui o CSV daquela campanha naquele dia (não soma); um CSV importado depois é ignorado para os dias/campanhas que a API já cobriu.

Na DRE o TikTok tem linhas próprias ("TikTok exibido" e "Imposto TikTok"); o imposto é o parâmetro **imposto_tiktok_pct** (padrão 0 — ajuste em /parametros se a fatura do TikTok tiver imposto como a da Meta). ROAS, custo por venda e "Anúncios" somam Meta + TikTok. As campanhas do TikTok entram em /campanhas e seguem a mesma regra de frente e de número de WhatsApp pelo nome.
