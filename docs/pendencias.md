# Pendências (dependem do Erick)

Atualizado em 04/10/2026. Nada aqui bloqueia o que já está pronto; cada item destrava uma fonte real.

## Urgente
0. **Trocar a senha do banco** (foi colada por engano no chat em 04/10). Supabase → Settings → Database → "Reset database password" → Generate → Update. Depois, na Vercel → Settings → Environment Variables → edite `DATABASE_URL` com a nova senha → Deployments → Redeploy. Depois rode de novo `supabase/agendador.sql`? Não precisa: o agendador chama a URL do site, não o banco.

## Bloqueiam fontes reais
1. **Zenith — webhook pronto (contrato oficial implementado em 04/10).** Falta você: (a) rodar `drizzle/0001_zenith_eventos.sql` no Supabase; (b) cadastrar o endpoint na Zenith com os 6 eventos; (c) colar o segredo em `ZENITH_WEBHOOK_SECRET` na Vercel e dar Redeploy. Passo a passo em `docs/como-publicar.md`, Parte 4. Dúvidas que só o payload real responde: se vem `referenceId` em todos os eventos (dedup depende dele), se vem produto/descrição (para "Vendas por produto") e o campo de data (usei createdAt/capturedAt/creditedAt/paidAt, senão o timestamp do header). Eventos com formato diferente ficam guardados em `zenith_eventos` e abrem aviso "formato desconhecido".
2. **Meta — token de usuário de sistema** com escopo `ads_read` (longa duração), colar em `META_TOKEN` na Vercel. Depois eu testo se as contas 00 e 01 entregam hora (síncrono ou assíncrono) ou só dia.
3. **OpenAI — chave de administrador** (`sk-admin-…`, somente leitura de uso/custos) em `OPENAI_ADMIN_KEY`, e o id do projeto "Cenas Ligeras" em `OPENAI_PROJECT_ID`.
4. **kie.ai — histórico que a API não entrega.** A API só expõe o saldo; o app mede o uso pela queda de saldo entre leituras (a cada 10 min) e infere recargas por pacotes de 1.000 créditos. O que aconteceu ANTES da primeira leitura (23:30 de 04/10) não é recuperável pela API. Lance manualmente em **Lançamentos manuais** (tipo saída, moeda **USD**, categoria **IA**, frequência única, "começa em" = meio-dia do dia):
   - 03/10/2026 12:00 → 17,28 (kie.ai 03/10, do painel kie.ai/usage)
   - 04/10/2026 12:00 → o valor que o painel kie.ai/usage mostrar para 04/10 amanhã (as 3 recargas de 1.000 somem até saldo 0, então deve ser ≥ US$ 15)
   01/10 e 02/10 são anteriores ao marco zero (só se quiser histórico). A partir de 05/10 a coleta cobre sozinha.

## Backfill da Zenith (vendas de 03/10 em diante que o webhook não pegou)
- **Caminho:** Zenith → Vendas → Conciliação em CSV → Baixar CSV → tela **Importar CSV** do app (sem editar o arquivo). Não duplica, nem com o webhook depois (mesmo `id_venda`; a `referencia` fica como id alternativo).
- A API pública da Zenith não tem listagem (só GET /integrations/checkouts/:id etc.), então a rota de backfill por API foi removida.
- Fim de semana/feriado usa a última PTAX até a data. Se a importação disser "sem câmbio", é porque não há NENHUMA taxa MXN gravada: clique "Atualizar agora" no painel (coleta de câmbio) e importe de novo.

## Agendador: como conferir que roda a cada 10 min
- No painel, o selo **"agendador: há N min"** usa a coleta de câmbio como batimento (ela roda sempre). Mais de 15 min = parado.
- No Supabase → SQL Editor: `select start_time, status, return_message from cron.job_run_details order by start_time desc limit 10;` Se `status = failed`, cole o `return_message` para mim. Fontes sem chave (Meta/OpenAI/kie) agora mostram "sem chave (tentou HH:MM)" em vez de uma hora antiga.

## Após o deploy de 05/10 (desempenho e correções)
- Índices 0002: feitos em 05/10. Parâmetros novos: criados sozinhos pela coleta de 10 em 10 min (`garantirBasico`), sem abrir `/api/seed`.
- Aba do navegador em segundo plano: o Chrome pausa animações, temporizadores e parte do JavaScript em abas ocultas; a página pode chegar e só "aparecer"/responder quando a aba volta à frente. Removi a animação de entrada (era o que deixava o conteúdo invisível). Se os botões ainda não responderem em aba oculta, é limitação do navegador: traga a aba para a frente antes de clicar.
- Produto nas vendas: o CSV de Conciliação da Zenith NÃO traz produto. O webhook preenche se o payload tiver `productName`, `product.name/title`, `checkout.name/title`, `items[0].name`, `metadata.product`/`plan`, `infoproduct`, `description`. Se /produtos continuar vazio, abra uma linha de `zenith_eventos` e me diga quais campos o `data` tem.
- Conta Meta 01 (act_210256430938513): a tela Campanhas agora mostra, por conta, quantas linhas a última coleta trouxe. "0 linhas" sem erro = a Meta não devolveu gasto (campanhas pausadas/sem veiculação); com erro = problema de acesso.

## Alertas no WhatsApp — ativação (só o Erick, com o celular na mão)
O app usa o CallMeBot (grátis, sem conta). Leva 3 minutos:
1. No celular, **salve o contato** +34 644 71 81 99 (nome: CallMeBot).
2. Abra o WhatsApp e **mande para esse contato exatamente**: `I allow callmebot to send me messages`
3. Em até 2 minutos o CallMeBot responde com uma mensagem contendo **"your apikey is 123456"** (um número). Anote esse número.
4. Na Vercel → projeto `painel-lucro` → Settings → Environment Variables → **Add**:
   - `WHATSAPP_ALERTA_FONE` = `5547991498006` (seu número com DDI 55 e DDD, só dígitos)
   - `CALLMEBOT_APIKEY` = o número do passo 3
   → Save → Deployments → **Redeploy** (último deploy, "Redeploy").
5. No Supabase → SQL Editor → cole e rode `drizzle/0003_alertas.sql` (raw: https://raw.githubusercontent.com/pr4g4/painel-lucro/main/drizzle/0003_alertas.sql).
6. Teste: logado no app, abra `https://painel-lucro.vercel.app/api/alertas/teste`. Deve chegar "✅ Painel de Lucro: teste de alerta…" no seu WhatsApp. Se a resposta disser `não configurado`, falta uma variável; se disser erro do CallMeBot, confira a apikey.
O que dispara (1 mensagem por tipo a cada `alerta_repeticao_h` = 3 h, e um "✅ Resolvido" quando normaliza): saldo kie.ai/OpenAI abaixo de `alerta_saldo_horas` (6 h) ou de `alerta_saldo_usd` (US$ 3); fonte com 3 coletas seguidas falhando (Meta, Zenith, OpenAI, kie, câmbio); webhook da Zenith rejeitado; agendador parado há mais de 30 min (detectado quando alguém abre o app, já que parado ele não roda nada).
Alternativa pela API do ZapData: `WHATSAPP_PROVEDOR=zapdata`, `ZAPDATA_ALERTA_URL` (endpoint que aceita POST JSON `{ phone, message }`) e, se precisar, `ZAPDATA_ALERTA_TOKEN`. Me passe a URL da doc do ZapData se quiser esse caminho.

## Decisões a confirmar
5. **Teste de sanidade do ZapData (R$ 126,68).** Pela fórmula 4 (ciclo dia 2 → dia 1), 12/09–02/10 dá R$ 83,17. O valor 126,68 = 33 dias × R$ 119 ÷ 31, ou seja, uma janela de 33 dias (ex.: 31/08–02/10). Divergência maior que R$ 1,00; implementei a fórmula 4 como escrita. Confirmar qual janela foi usada ou aceitar 83,17 como o número correto para 12/09–02/10.
6. **Reembolso de venda histórica (anterior ao marco zero).** Hoje fica fora da receita (começamos do zero). Se quiser que apareça como linha negativa mesmo assim, é um ajuste de 1 linha.
7. **Imposto Meta: 1 ÷ 0,8785 ou × 1,1383?** Uso o exato (1 ÷ (1 − 12,15%)); diferença de 1 centavo em R$ 315,29 (358,90 vs 358,89). Teste de sanidade passa nos dois.
8. **Vencimento das taxas (reserva, etc.)**: a reserva retida usa o valor que a Zenith informar por venda; o parâmetro `reserva_zenith_pct` (10%) só vale quando a fonte não informar.

## Fase 1.5 (anotado, não fazer agora)
9. Alerta no WhatsApp **+55 47 99149-8006** quando o lucro das últimas horas cair abaixo de um limite, e meta mensal com barra de progresso. O endpoint `/api/resumo` já devolve a linha pronta para mandar.

## Verificar no iPhone (não tenho Safari aqui)
- Menu hambúrguer, atalhos de período, botão "Opções" do seletor e tema: testados em Chromium emulando iPhone 13 (toque), não em Safari real. Se algum botão ainda não responder no iPhone, me diga qual e em qual tela.

## Observações do ambiente desta noite
- O container onde desenvolvi bloqueia saída para Banco Central (PTAX), Meta e OpenAI; as chamadas reais só puderam ser escritas, não executadas. Primeira coleta real acontece na Vercel.
- Senhas iniciais do banco local de desenvolvimento: só existem no `.env.local` deste container (não commitado). Em produção, as senhas vêm de `SEED_SENHA_ERICK` / `SEED_SENHA_IAN` e podem ser trocadas na tela Parâmetros.

## Visual novo (fase 3, 05/10 de madrugada) — o que mudou e o que conferir
- Painel: um destaque só (Lucro líquido do período, com comparação e minilinha), fileira de 4 números (Receita líquida, Meta c/ imposto, IA, Nº de vendas) e o resto em seções recolhíveis (Indicadores, Custos detalhados, Vendas e pendentes, Por número de WhatsApp, Gráficos, Projeção e ponto de equilíbrio, Créditos das IAs, Fontes e atualização). As seções lembram se ficaram abertas ou fechadas neste navegador.
- Seletor de período: só as fichas de período; fuso, moeda, gráfico por hora/dia, histórico, manuais, copiar link e salvar visão ficaram no botão **Opções ▾** (à direita da linha do período).
- DRE: cabeçalho da tabela fica fixo ao rolar; a coluna "vs. anterior" some quando não há base de comparação.
- Prints de referência em `docs/prints/` (painel, DRE e campanhas; computador e celular; claro e escuro).
- Nenhum cálculo mudou: o lucro do painel continua igual ao da DRE ao centavo (teste automático confere).
- Conferir no iPhone real: abrir/fechar seções, botão Opções e a barra "Hoje" fixa sob o cabeçalho.

## Incidente 05/10 14:53 — "Dado indisponível" ao trocar de período (corrigido)
- Causa: a revalidação do cache de parâmetros estourou um statement_timeout de 8 s no banco (57014); o código devolvia lista vazia e o cálculo quebrava com "parâmetro sem vigência".
- Correção: memória da instância com "último valor bom" (parâmetros, categorias, lançamentos manuais, câmbio: 10 min; vendas/lançamentos/coletas: sempre consulta, mas em erro mantém o último bom). O cache nunca guarda vazio nem erro. Rejeições em segundo plano viram log. Consultas acima de 3 s e falhas ficam no log com duração e rótulo.
- Quem impõe os 8 s: o app não define statement_timeout. Abra `/api/diagnostico` logado: mostra `current_user` e o `statement_timeout` que a sessão do app recebe do pooler, as roles com configuração, as sessões ativas/esperando e, se a extensão `pg_stat_statements` estiver ligada (Supabase → Database → Extensions), as consultas mais lentas. Se vier 8s, é a role usada na DATABASE_URL (ou o pooler) que impõe.
- Coleta: nenhuma etapa segura transação aberta enquanto chama API externa (só a troca de parâmetros usa transação, e sem rede dentro). Todas as chamadas externas agora têm prazo de 20 s. Cada fonte da coleta registra `duracaoMs` em `coletas.detalhe` para cruzar com os picos.

## Check de 10/10 — o que mudou
- **Fonte atrasada fica visível**: Meta sem coleta ok há mais de 30 min (IAs: 60 min) → faixa vermelha na barra HOJE, no Painel e no topo da DRE ("Meta sem atualizar desde HH:MM — lucro de hoje está incompleto") e selo INCOMPLETO no lucro. Zenith entra na faixa só quando o webhook está sendo rejeitado.
- **Erro "API access blocked" da Meta** vira instrução em Avisos: "Entre em developers.facebook.com e confirme a conta de desenvolvedor; depois a coleta volta sozinha e refaz hoje e ontem". Token expirado (190) e limite de chamadas também têm texto em português.
- **Chamadas à Meta por ciclo de 10 min** (2 contas): antes 6 (fuso + insights + campanhas por conta; até ~26 quando caía no relatório assíncrono). Agora 2 (1 insights de hoje por conta); +2 no primeiro ciclo de cada hora (campanhas); fuso da conta fica 24 h em memória; "relatório ainda em preparo" (2637) espera e tenta de novo sem contar falha.
- **Ontem é refeito** às 06h e às 12h (Brasília) e no primeiro ciclo depois de uma falha. Hoje é refeito inteiro a cada ciclo (dia todo, por hora).
- **OpenAI**: estimativa abaixo de zero mostra "conferir saldo (provável recarga não registrada)" em vez de número negativo, e não dispara alerta. Registre a recarga no cartão para a estimativa voltar.
- **Alertas**: sem WhatsApp configurado nada conta como envio. Configurado: no máximo 1 tentativa a cada 3 h por alerta (mesmo falhando) e 1 ao resolver.
- **/importar aceita o CSV novo "Exportar"** da Zenith (referencia, status, valor): concilia status pela referência (pendente → aprovada) e lista as referências que o painel não tem. Avisa quando o arquivo tem exatamente 200 linhas (corte da Zenith: exporte dia por dia). Para criar vendas continua sendo preciso o CSV de Conciliação (tem data e taxas).
- **Câmbio**: Frankfurter na URL nova (api.frankfurter.dev/v1); se o PTAX falhar (ex.: HTTP 403), USD→BRL vem do ECB nos dias sem PTAX (fonte "ecb_usd"). **OpenAI costs**: 1 chamada por ciclo, sem paginação.

## Estilo Profitfy (15/10) — o que entrou e o que ficou de fora
- Entrou: cinco cards (Lucro Líquido, Receita Líquida, Custo dos Produtos = IA, Marketing, Taxas e Impostos) com variação % em /detalhes; ROI e CPA nos Indicadores; blocos por forma de pagamento (OXXO/SPEI/outros) com conversão; metas do mês (parâmetros meta_receita_mes e meta_lucro_mes) com barra e ritmo por dia; aporte de sócio nos lançamentos manuais (fora do lucro); página Pedidos; Gerenciador de Ads com orçamento diário, impressões, CTR, CPC e CPM (a partir da próxima coleta da Meta).
- Ficou de fora, por decisão: receita, lucro e ROAS por campanha (a Zenith não liga venda a campanha). Ranking de produtos por lucro também (sem receita por campanha, o rateio daria a mesma ordem da receita). Categoria com cor: não há coluna; o grupo é a linha da DRE.
- **PRECISA DO ERICK:** rodar `drizzle/0004_aporte_e_ads.sql` no Supabase (aporte + orçamento diário). Sem ela, o tipo "aporte" e o orçamento não gravam.

## Incidente 14/10 → 01/11 — Meta zerada por migração não aplicada (corrigido em 02/11)
- Causa: a migração 0004 (colunas de orçamento em `campanhas`) não foi rodada no Supabase; o upsert de campanhas falhava e derrubava a coleta inteira, inclusive o gasto. 18 dias com Meta = R$ 0 e lucro falso.
- O que mudou: (1) o gasto é gravado ANTES dos metadados das campanhas, e falha de metadado vira aviso separado, nunca derruba a coleta; (2) toda coleta começa checando o esquema e aplica sozinha os comandos idempotentes das migrações; se o banco não deixar, abre aviso "migracao_pendente" e faixa vermelha em todas as páginas; (3) a faixa de fonte parada mostra data e "há N dias" quando não for hoje; (4) fonte não configurada não conta falha nem alerta; (5) rota de recuperação `/api/coleta/meta/recuperar?de=AAAA-MM-DD&ate=AAAA-MM-DD` (logado como editor), dia a dia, idempotente, que continua pela URL devolvida em `continuar`.
- Regra para mim: todo deploy com migração nova termina a resposta com "PRECISA DO ERICK: rodar migração X" em destaque.
- Frente "Daniela Cruz" (regra `Dani\s*Cruz|Daniela`, ordem 0) é criada sozinha na próxima coleta e as campanhas já gravadas são reatribuídas.

## Fluidez (03/11) — por que o painel demorava 9–16 s e o que mudou

**Gargalo real (medido localmente com 1 s de ida e volta ao banco por consulta, imitando o Supabase lento):**
- o layout esperava duas consultas em série (avisos e barra "Hoje") antes de mandar o primeiro byte: nada aparecia até o banco responder;
- as páginas faziam consultas diretas sem cache, com prazos de 8–15 s: cada abertura refazia tudo, e um banco lento virava 9–16 s de tela em branco;
- no /campanhas a consulta de impressões/cliques falhava sempre (data passada crua ao SQL) e era repetida a cada abertura;
- a inicial fazia três idas em série (contexto → créditos/avisos).

**O que mudou (sem mexer em fórmulas, números, rotas, coleta ou login):**
- casca (menu + faixa Hoje) sai sem banco; avisos e faixa entram por streaming (Suspense);
- toda leitura de tela passa pela memória com "stale-while-revalidate": devolve o último valor bom na hora e atualiza por trás (30–60 s); erro ou vazio nunca apaga o valor bom;
- prazo das consultas de tela caiu para 6 s; passou disso, mostra o último valor bom;
- créditos, avisos e contexto da inicial carregam em paralelo; /campanhas usa os mesmos caches do cálculo;
- esqueletos com brilho, bonecos de palito brigando após 3 s de espera (com frases), erro re-tenta 2 vezes sozinho e mostra o último dado salvo + "Tentar de novo";
- pré-carrega as outras páginas quando o navegador está ocioso.

**Medições locais (iPhone 13 emulado, 1 s por consulta; "frio" = servidor recém-ligado, "quente" = memória cheia), em ms:**

| rota | antes casca | antes números | depois casca (frio) | depois números (frio) | depois números (quente) |
|---|---|---|---|---|---|
| / | 1146 | 1171 | 123 | 1442 | 482 |
| /dre | 2126 | 2147 | 175 | 1484 | 435 |
| /avisos | 2093 | 2113 | 158 | 2473 | 106 |
| /campanhas | 2122 | 3434 | 164 | 2486 | 197 |
| /detalhes | 2171 | 2378 | 142 | 3481 | 204 |

"Antes" era quase igual frio ou quente (nada tinha cache). Em produção cada ida ao banco costuma ser bem menor que 1 s, então os tempos reais devem ficar abaixo disso; o /detalhes frio ainda faz três idas em série (contexto → créditos/câmbio/48 h) e é a página "sob demanda".

Como medir de novo: `SIMULAR_LATENCIA_DB_MS=1000 npm start` e `node scripts/medir.mjs` (ou `ROTAS=/,/dre node scripts/medir.mjs`).

## 05/11 — venda da Zenith faltando (FERNANDO SALAZAR BRAVO, MX$ 80, 00:13)

**Causa mais provável (pelo código; não dá para ler os logs da Vercel daqui):** a regra que junta "deposit.credited" e "payment.captured" do mesmo pagamento (mesmo valor, mesma moeda, até 10 min, famílias diferentes) engoliu uma venda de outro cliente com o mesmo valor nos mesmos minutos. O evento chegou, foi gravado em `zenith_eventos` com o resultado "já registrada como … família diferente; não somou de novo", e por isso não há linha nova em /lancamentos nem pendente. A outra hipótese (webhook nem chegou, por timeout do banco ou 401) deixa rastro diferente: nenhum evento no horário, ou evento em vermelho/laranja.

**Como confirmar em 1 minuto:** logado como Erick, abra `/api/zenith/eventos?dia=2026-11-05`. A página lista todos os eventos do dia (hora, valor, pagador quando a Zenith manda, o que o painel fez) e as vendas gravadas.
- Evento roxo às 00:13 de MX$ 80 → é a mesclagem; clique **criar venda** na linha (não duplica: se o webhook reenviar, cai na mesma dedup por id).
- Nenhum evento às 00:13 → o webhook não entregou; importe o CSV de Conciliação do dia (Zenith → Vendas → Conciliação em CSV) em /importar.

**O que mudou para não repetir:**
- Um depósito por pagamento: a venda que já absorveu um evento da outra família não absorve outro.
- Pagador conferido: se os dois eventos trazem nome/e-mail e são diferentes, não mescla (o nome fica guardado na venda, coluna "pagador" da conferência).
- Com várias vendas de mesmo valor no mesmo minuto, o par escolhido é o mais próximo no tempo.
- A varredura de duplicadas (`/api/zenith/reprocessar?dedup=1`) segue as mesmas regras.
- Conferência contra perda: o CSV "Exportar" da Zenith em /importar abre o aviso **vendas_faltando** em /avisos com as referências que o painel não tem (fecha sozinho quando zerar). A Zenith não tem API de listagem, então essa conferência não roda sozinha a cada coleta: é o CSV do dia (1 minuto) ou a página de conferência acima.

## 05/11 (tarde) — métricas das campanhas e inicial fria

**Impressões/CTR/CPC/CPM em só 8 de 89 campanhas.** Os campos de entrega (impressões e cliques) passaram a ser pedidos à Meta em 02/11; os lançamentos gravados antes não os têm, e a tela soma só o que está no lançamento. Campanhas que gastaram antes de 02/11 (ex.: "(6699) - 17 - … TOTAL 14D") ficam sem métricas até os lançamentos antigos serem refeitos. Correção: a coleta horária da Meta repõe sozinha 2 dias por hora, do mais antigo (4 chamadas à Meta por hora; chave natural igual, nada duplica). Desde 03/10 são ~34 dias → cerca de 17 horas até completar. Para acelerar, logado como editor: `/api/coleta/meta/recuperar?de=2026-10-03&ate=2026-11-05` e clicar no link "continuar" até terminar.

**Orçamento/dia faltando.** A Meta só devolve `daily_budget` na campanha quando o orçamento é centralizado (Advantage+/CBO). Nas outras o orçamento fica nos conjuntos de anúncios. Agora a coleta horária lê os conjuntos (1 chamada por conta) e usa a soma dos conjuntos ativos (ou de todos, se nenhum ativo). Campanha só com orçamento vitalício continua "—".

**Inicial fria em 10,5 s.** Na Vercel cada função nasce com a memória vazia, e a coleta de 10 em 10 min invalida o cache compartilhado; a primeira abertura depois disso ia ao banco frio. Agora: (1) créditos e avisos também ficam no cache compartilhado (Data Cache, 60 s, tag "dados"); (2) ao fim de cada coleta e de cada webhook da Zenith, o app chama `/api/aquecer` por trás, que refaz as leituras da inicial (marco zero, hoje, créditos, avisos, barra Hoje) para o cache compartilhado. Medido localmente: processo novo (memória vazia) com cache aquecido abre a inicial em 442 ms e faz ZERO consultas ao banco; o que sobra na Vercel é só o tempo de subir a função (normalmente 1–2 s). Quem está logado pode abrir `/api/aquecer` para ver os tempos de cada leitura.

## 06/11 — orçamento "—" em 4 campanhas ativas da Meta 00

**Causa:** essas campanhas usam **orçamento total** (vitalício), não por dia: os nomes "TOTAL 14D" e "TOTAL 30D" dizem isso. A coleta só pedia à Meta o `daily_budget`, da campanha e dos conjuntos, e ignorava o `lifetime_budget`. Correção: a coleta horária lê os dois nos dois níveis; sem orçamento diário em lugar nenhum, usa o total (da campanha, ou a soma dos conjuntos ativos/todos) e grava o tipo na coluna nova `campanhas.orcamento_tipo` (migração 0005, aplicada sozinha pelo app na próxima coleta). A tela mostra o valor com a etiqueta "vitalício". Se a leitura dos conjuntos falhar, as campanhas continuam sendo gravadas e o erro vai para o aviso `metadados_campanhas`. O resumo da coleta (`detalhe[conta].orcamentos`) conta quantas ficaram por dia, vitalício e sem orçamento.

## 10/11 — e-mail do Supabase: saída de rede 17 GB (limite 5,5 GB) e corte em 12/11

**Causa:** cada leitura do painel trazia do banco a coluna `payload` dos lançamentos e das vendas (a linha bruta da Meta por hora de campanha e o evento inteiro da Zenith), o maior campo das tabelas, e o período padrão vai desde o marco zero (03/10). Desde 05/11 o aquecimento refazia essa leitura inteira a cada coleta (144 vezes por dia) e a cada webhook, somando ao que cada abertura de página já puxava. Resultado: gigabytes por dia saindo do Supabase.

**Correção (sem mexer em cálculo nenhum):**
- Leituras de vendas e lançamentos trazem só as colunas que o cálculo usa (o método de pagamento é extraído no próprio banco); nada de `payload`, chave natural ou datas de coleta. Localmente a leitura inteira caiu de 1,2 MB para 0,57 MB; em produção, onde o payload é maior, a redução é maior.
- Lançamentos em pedaços no cache compartilhado: blocos de 7 dias inteiramente passados e dias soltos do bloco atual ficam 6 h sem voltar ao banco (tag `dados-historico`, derrubada só por importação de CSV ou recuperação da Meta); só hoje e ontem são relidos a cada coleta. Antes, cada coleta relia ~38 dias; agora, 2 dias. Medido localmente: cache vazio = 18 consultas pequenas em paralelo (0,5 s); depois de uma coleta, só 4 consultas de lançamentos.
- Cada pedaço fica pequeno, o que também garante que o Data Cache da Vercel consiga guardá-lo (ele descarta itens grandes, e aí toda abertura ia ao banco).

**Como acompanhar:** Supabase → Painel de Uso → "Egress" deve cair para poucos MB por dia a partir do deploy. Se a Supabase mantiver a restrição após 12/11 por causa do consumo já feito neste ciclo, a saída é responder ao e-mail dizendo que a causa foi corrigida ou passar para o plano Pro.

## 13/11 — banco novo
Supabase cortou o projeto antigo por saída de rede (23 GB). Mudança para o projeto novo `speijoncbtkhyqigebrc` (us-east-1) concluída; funções da Vercel movidas para `iad1` (mesma região do banco). Detalhes em docs/mudanca-de-banco.md. Acompanhar o "Egress" do projeto novo nos primeiros dias: esperado poucos MB por dia.

## 13/11 (tarde) — consumo do banco novo e painel enxuto

**Medido pelo Erick no pg_stat_statements:** a leitura de vendas (sem filtro, 2.809 linhas) rodava 8 vezes por coleta: ~650 MB/dia só do agendador, estourando os 5 GB em uma semana. Causas: a cláusula de "reserva retida" trazia todas as aprovadas; a janela mudava a cada 10 min (chave de cache nova a cada coleta); cada tela/aquecimento lia a própria janela.

**Correção:** `src/lib/agregados.ts` lê vendas e lançamentos já somados no SQL (count/sum por pedaço de 1 h nas últimas 48 h e de 1 dia antes disso), e `montarEntradaAmpla` usa uma janela única (marco zero → agora) para todas as telas. O motor de cálculo recebe linhas com `quantidade` e não mudou de fórmula: `tests/agregados.test.ts` prova que lucro, receita, Meta, IA, nº de vendas, pendentes, reembolsos, reserva, funil e gráfico acumulado batem com o cálculo linha a linha nos períodos hoje, ontem, 7 dias e marco zero. Precisão: período personalizado que comece no meio de um dia com mais de 48 h fica com precisão de dia.

**Linhas lidas por coleta (produção, estimativa com ~40 dias desde o marco):** vendas agregadas ~200–250, lançamentos agregados ~500–550, parâmetros ~25, lançamentos manuais ~10, câmbio ~45, coletas 6, avisos abertos ≤100, créditos ~300 (OpenAI 7 dias por hora + kie.ai 24 h), alertas ~5. Total ≈ 1.200 linhas pequenas (≈ 100 KB) por coleta → ≈ 15 MB/dia. Conferir no pg_stat_statements: a consulta `select status, moeda, historico, fonte, (case when criada_em ...` deve aparecer 1 vez por coleta.

**Painel enxuto:** apagadas as telas Detalhes, DRE, Campanhas, Custos, Por produto, Pedidos, Lançamentos, Lançamentos manuais, Venda manual, Resumo e Gráficos, e os módulos de cálculo que só elas usavam (Profitfy, IA por venda, operação). Lançamentos manuais e créditos da OpenAI foram para /parametros. A coleta da Meta por campanha continua igual (custo e frente). Menu: Início · Avisos · Importar · Parâmetros.

**Funil na inicial:** geradas (criadas no período, qualquer status, sem as duplicadas anuladas), pendentes (criadas no período e ainda pendentes: quantidade · líquido) e conversão (aprovadas ÷ geradas), todos com comparação com o período anterior.

## 13/11 (noite) — pedido 4: resumo pronto na coleta

**Medição do Erick após o 7e3db70:** ~240 MB/dia (limite ~165). As leituras agregadas rodavam ~30 vezes por hora em vez de 6: cada abertura de tela, a barra Hoje, o aquecimento e o /api/vivo (a cada 45 s) refaziam o cálculo desde o marco zero.

**Agora:** `src/lib/resumos.ts` calcula tudo UMA vez no fim de cada coleta (`coletarTudo`) e grava na tabela `resumos` (migração 0006, auto-aplicada): 7 períodos prontos + `vivo:hoje`. As telas só leem a linha (memória 20 s + Data Cache 60 s). Webhook não recalcula; "Atualizar agora" e as gravações que mudam o lucro recalculam uma vez. O aquecimento (`/api/aquecer`) e o pré-carregamento ocioso foram removidos (o pré-carregamento executava a página de parâmetros a cada abertura: 3 leituras escondidas).

**Leituras medidas localmente (consultas ao banco):**
- 1 coleta: 18 consultas pequenas (vendas agregadas 1, lançamentos agregados 1, parâmetros 4, créditos 2, referências 2, coletas 2, avisos 2, manuais 1, câmbio 1, gravação dos resumos 1) → ~6 coletas/hora ≈ 110 consultas/hora, ≈ 100 KB por coleta.
- Abrir a inicial (hoje, 7 dias, marco zero): 0 ou 1 consulta (a linha pronta, ≈ 8 KB).
- `/api/vivo` (aba aberta, a cada 45 s): 1 consulta de ~120 bytes.
- /avisos: 3 consultas; /parametros: 5 (telas raras).

**O que esperar no pg_stat_statements por hora:** `select status, moeda, historico, fonte, (case when criada_em …` = 6; `select fonte, tipo, moeda, historico, estimado, conta_id …` = 6; `select … from resumos where chave = $1` = 1 por abertura de tela (+ 80/h se a aba ficar aberta, pela linha `vivo:hoje`); `insert into resumos …` = 6. Saída esperada: bem abaixo de 40 MB/dia.

## 16/11 — pedido 5 (inicial)
- **Custo por venda** = anúncios com imposto ÷ vendas aprovadas; **empate** = (receita líquida − IA − ZapData − operação) ÷ vendas. Verde abaixo do empate, vermelho acima; comparação com o período anterior (custo menor = melhor). Sem vendas: "—". Tudo vem da linha pronta (totais), sem leitura extra.
- Selos: kie.ai só aparece se teve consumo nos últimos 7 dias (`kieUso7dUsd` na linha pronta; segue em /avisos); o selo da OpenAI mostra o gasto do período em R$ (saldo estimado no título ao tocar).
- Gráfico acumulado: tocar (fica fixo até o próximo toque) ou passar o mouse mostra valor e hora num balão; linha do zero com "R$ 0,00".
- Técnico: `fetch_types: false` no postgres.js (acaba com o `select b.oid, b.typarray …` a cada conexão); `taxaDoDia` fica 10 min em memória por (par, dia) e a coleta de câmbio esquece ao gravar (acaba com um select de câmbio por lançamento).

## 22/11 — pedido 6: vendas em outros países (moeda ignorada)

**Causa:** o interpretador do webhook só reconhecia BRL; qualquer outra moeda (ARS, COP) virava MXN, e o câmbio MXN→BRL era aplicado ao valor. ARS 6.900 virou R$ 2.131 (o certo é ~R$ 30); COP 19.900 virou R$ 6.146 (~R$ 27).

**Correção:**
- **Moeda:** vem de `data.currency` (qualquer código de 3 letras). Sem moeda válida o evento NÃO vira venda (aviso de formato desconhecido); nunca se assume MXN. CSV: usa a coluna de moeda; só o CSV nativo antigo, sem coluna, segue como MX$.
- **Câmbio por moeda:** `MOEDABRL` na tabela `cambio`. A coleta de câmbio (10 min) busca ARS, COP e toda moeda que aparecer em `vendas`: primeiro PTAX do BCB (`CotacaoMoedaPeriodo`), depois fonte alternativa sem chave (currency-api, via jsDelivr, com histórico por dia), gravada como **provisória/estimada** (`fonte` = `currency_api`; a venda ganha `cambioEstimado` no payload). Chegando uma venda de moeda sem taxa, o app tenta buscar na hora. Sem taxa: a venda **não entra** na receita, abre o aviso **sem_cambio** em /avisos e o evento é reprocessado a cada coleta de câmbio até a taxa chegar (aviso fecha sozinho).
- **Deduções:** se o evento trouxer `deducoes_totais` (também aceita `deducoesTotais`, `totalDeductions`, `feesTotal`…), em centavos, entre 1% e 40% do bruto, vale mais que os parâmetros (a venda registra `deducoes: "evento"` no payload). Fora disso usa os parâmetros em % e, para moedas além de MXN/BRL, taxa fixa só se existir o parâmetro `taxa_zenith_fixa_<moeda>` (ex.: `taxa_zenith_fixa_ars`); senão zero. **Não consegui ver um payload real da Argentina/Colômbia daqui:** o nome do campo de deduções é suposição. Conferir na página `/api/zenith/eventos?dia=2026-11-22` (mostra o payload) e, se o campo tiver outro nome, é uma linha para ajustar.
- **Vendas já gravadas:** `corrigirMoedasVendas` roda na coleta (e em `/api/zenith/reprocessar?moedas=1`): refaz moeda, câmbio, deduções e reserva das vendas cuja moeda difere de `data.currency`. Sem taxa: ficam fora da receita (`historico = true`, "aguardando câmbio") com aviso. Idempotente: depois de corrigidas não voltam a ser selecionadas. Os resumos são recalculados no fim da mesma coleta.
- **Inicial:** sempre em R$ (a opção MX$ foi removida) e uma linha "por país" (MX 30 · AR 1 …, com pendentes entre parênteses) quando houver mais de um país no período, lida da linha pronta.

## 30/11 — pedido 7: atendimentos por número hoje (inicial)
- **Bloco** "Atendimentos por número hoje": uma barra "X de 55" por número de WhatsApp (verde até 44, amarelo a partir de 45, vermelho com ⚠ a partir de 55). O dia vira à meia-noite de Brasília. Lido da linha pronta (`resumos`, campo `atendimentos`); a inicial não consulta nada para isso. Vale para hoje, qualquer que seja o período escolhido no seletor.
- **Fonte Meta (aproximação):** a chamada de insights por campanha (a mesma do gasto, 1 chamada por conta, sem chamada extra) agora também pede `actions`; ficam gravadas só as ações de mensagem no `payload`. Conversas = `onsite_conversion.messaging_conversation_started_7d` (ou `onsite_conversion.total_messaging_connection`, se for a que a conta usa), somadas por número no dia. Número = 4 dígitos do nome da campanha: `(6699)`, `MX | 6699 | …` (novo), `N3 6699` (antigo), os conhecidos 9302/8699/6699, e por último qualquer grupo de 4 dígitos que não seja ano; senão a coluna `numero_whatsapp`. Conversas de campanha sem número aparecem numa nota pequena. Aparecem barras para números com campanha ativa ou com conversa hoje. Limites 45 e 55 são constantes em `src/lib/atendimentos.ts`.
- **Ressalva:** o teto de 55 foi medido em contatos NOVOS do dia (primeira mensagem), não em conversas iniciadas pelos anúncios; por isso o texto na tela diz "conversas dos anúncios · fonte Meta (aproximação)". Só as linhas de hoje já gravadas depois do deploy têm `actions` (a coleta refaz hoje a cada 10 min); o que foi gravado antes não conta.
- **ZapData (preparado, desligado):** `POST /api/zapdata/contato-novo` com o cabeçalho `X-ZapData-Secret`; responde 503 enquanto não existir a variável `ZAPDATA_WEBHOOK_SECRET` na Vercel. Corpo: `{ "numero": "6699" (ou o telefone: valem os 4 últimos dígitos), "contato": "id no ZapData" (opcional; evita contar o mesmo contato duas vezes no dia), "instante": ISO (opcional) }`. Grava em `contatos_novos` (migração 0007, auto-aplicada). Quando houver contatos nos últimos 7 dias, a inicial mostra duas barras por número (Meta e ZapData, esta é a base do teto). Para ativar: criar a variável na Vercel (sem me passar o valor), configurar no ZapData um webhook/automação que chame essa URL a cada contato novo, e redeploy.

## 01/12 — pedido 8: atendimentos seguem o período e guardam histórico
- **O bloco segue o seletor:** Hoje = total de hoje; Ontem = total de ontem (mesma barra X de 55); 7 dias, mês e outros períodos = **média por dia** dos dias completos de cada número (hoje fica de fora quando há outros dias, por estar incompleto), com uma linha pequena de total do período. Período que começa antes de 30/11 avisa "histórico a partir de 30/11"; só antes de 30/11 mostra "sem histórico", sem inventar números. Cada linha pronta de `resumos` já traz o bloco do seu período: a abertura da inicial não faz consulta.
- **Histórico:** tabela `atendimentos_dia` (migração 0008, auto-aplicada), 1 linha por dia e número (`?` = campanhas sem número no nome). As ações de mensagem já ficavam no payload de cada linha de gasto por campanha e hora; a cada coleta só os 3 últimos dias são relidos desses lançamentos (1 consulta agregada, ~100 linhas pequenas) e regravados; dias antigos ficam como estão na tabela. ZapData: contatos novos por dia vêm de `contatos_novos`, agrupados.
- **Recuperar dias gravados antes das ações:** linhas de 30/11 em diante sem o campo `actions` são refeitas pela Meta automaticamente (2 dias por hora, mesma rotina da reposição de impressões). Para forçar já: `/api/coleta/meta/recuperar?de=2026-11-30&ate=2026-11-30` logado como editor.
- **Conferência de 30/11 (23:50):** painel 3583 = 48, 6699 = 67, 9302 = 51; ZapData 48, 66, 47. O teste do bloco usa exatamente esses números (Ontem mostra 48/67/51 na Meta e 48/66/47 no ZapData).

## 10/12 — pedido 9: caixa e custos fixos reais
**Custos fixos recorrentes** (tabela `custos_fixos`, migração 0009 auto-aplicada; editáveis em /parametros → "Custos fixos recorrentes"): nome, valor, moeda (BRL/USD), mensal ou anual, dia da cobrança, início, fim, ativo. Diluídos **por dia** (ciclo mensal = do dia da cobrança ao mesmo dia do mês seguinte; dia 31 em mês curto vira o último dia; anual = aniversário do início); um período que corta o dia leva só a fração. USD = câmbio USDBRL do próprio dia × (1 + `iof_cartao_pct` 3,5 %, parâmetro com vigência). Entram no lucro (linha "Custos fixos" na DRE; `custosFixos` nos totais e em `custosTotais`) e a inicial mostra "Custos fixos do período · já descontados do lucro", com a comparação com o período anterior e o aviso "preencher valor: …". O "empate" do cartão de custo por venda também desconta os custos fixos.
- **Semente (uma vez, marca `custos_fixos_semeado`):** ZapData migrado do lançamento manual "ZapData mensalidade" (mesmo valor R$ 119, mesmo início e dia; o manual foi PAUSADO para não contar duas vezes, então o lucro passado não muda); Claude Max 20x US$ 200/mês e Claude Max 5x US$ 100/mês com início na data do primeiro ciclo de coleta após o deploy (não mexe no lucro passado; ajuste o início em /parametros se quiser retroagir); Cloudflare, HeyGen e ElevenLabs com valor 0 e aviso "preencher valor" em /avisos até alguém preencher. Apagar um item não o recria.
**Caixa** (bloco "Caixa" na inicial; cálculo na coleta, dentro da linha pronta, sem consulta na abertura):
- Zenith: cada venda aprovada gera o líquido sem a reserva (`liquido_brl − reserva_brl`), disponível `zenith_repasse_dias_spei/oxxo/outros` dias depois da aprovação, e a reserva, liberada em `reserva_liberada_em` ou `zenith_reserva_dias` depois. Reembolso/chargeback tira o líquido na data do reembolso. Tudo em R$ (ARS e COP já convertidas) e em MX$ pela taxa MXN atual. Mostra disponível, retido/em processamento e liberações de hoje, amanhã e de 2 a 7 dias.
- **Os prazos de repasse e de reserva (SPEI 1 dia, OXXO 2, outros 2, reserva 30) são SUPOSIÇÕES iniciais**, editáveis em /parametros (parâmetros com vigência). Calibrar com a conferência abaixo.
- Conferência (em /parametros → Caixa): "saque da Zenith" (valor, MXN ou BRL, data), "saldo conferido na Zenith" (disponível e em processamento, MXN, data), "fora da Zenith" (conta da empresa + crédito no cartão, R$, data; vale o último). O painel parte do último saldo conferido, soma o que liberou depois, tira saques e reembolsos registrados depois e mostra a diferença em MX$: retido calculado × em processamento conferido (na data do conferido) e, com 2 ou mais conferidos, o disponível calculado entre eles × o conferido.
- Livre agora = disponível da Zenith + fora da Zenith; Preso = retido da Zenith; Total = os dois.

## 10/12 (tarde) — pedido 10: retido ancorado no conferido, antecipações, saques com câmbio, taxas por classe
- **Retido ancorado no saldo conferido** (src/lib/caixa.ts; tudo em MX$ nativo, R$ = MX$ × taxa atual): depois do último conferido, retido = em processamento conferido + líquido das vendas aprovadas depois − liberações depois − bruto antecipado depois; disponível = conferido + liberações depois + antecipações (bruto − taxa) − saques − reembolsos. A agenda de liberações só tem o que está preso: o **a liberar** conferido é distribuído pelas vendas que ainda não tinham liberado na data da conferência (data de cada uma = aprovação + prazo de saldo) e ajustado ao total conferido (a tela mostra "a liberar conferido × vendas que ainda não tinham liberado"); a **reserva** conferida cai na data informada; vendas novas seguem a regra. Antecipação reduz proporcionalmente toda a agenda futura.
- **Registro do saldo conferido** passou a ter: disponível, a liberar (+ até), reserva (+ até); em processamento = a liberar + reserva (migração 0010). O registro antigo (sem o detalhe) continua valendo: todo o em processamento vira "a liberar". Recomendo registrar de novo com o detalhe (a liberar e reserva, cada um com a data da última liberação).
- **Antecipação** (data, bruto MX$, taxa MX$): a taxa entra no lucro como custo "taxas financeiras" (taxa × câmbio MXN do dia). **Saque** (MX$ debitado, R$ recebido no PIX): "câmbio no saque" = MX$ × câmbio MXN→BRL do dia − R$ recebido (se a Zenith já desconta a tarifa de R$ 10 do PIX, ela está dentro dessa diferença). Ambos entram em `custosTotais` e nas linhas da DRE; o R$ recebido soma em "Recebido em PIX no período" (inicial, dentro do cartão Caixa).
- **Histórico por colagem** (nada de valor pessoal no código): /parametros → Caixa → "Importar histórico de antecipações e saques". Uma linha por registro, `data; bruto MX$; taxa MX$` (antecipações) e `data; MX$ debitado; R$ recebido` (saques); horário de Brasília; linha repetida não duplica e uma linha inválida cancela tudo.
- **Taxas por classe** (parâmetros `<chave>_<classe>` com vigência; sem a da classe vale a genérica): SPEI e OXXO 5,99% + MX$ 5, sem câmbio de 2%, reserva 5% a partir de **10/12/2026 (data ASSUMIDA; corrija a vigência em /parametros se a regra nova começou antes)**; CBU (ARS) 7,99% + ARS 1.400, sem câmbio, reserva 10% em D+60, desde 01/11. Vendas antigas ficam com 7,99% + 2% + reserva 10%. As regras antigas reproduzem exatamente o que a Zenith listou (MX$ 149 → 114,22; 99 → 74,21; 199 → 154,22), e uma venda de MX$ 87 daria 64,61, o crédito de SPEI "+ MX$ 64,61" de Movimentações (indício de que aquele crédito ainda era da regra antiga; confira o bruto). O 2% de câmbio por venda era desconto em MX$ da própria Zenith, separado do custo de converter MX$ em R$ no saque: por isso NÃO é contado em dobro com o "câmbio no saque"; ele some só nas classes novas.
- **Efeito no lucro:** o lucro desde o marco zero passa a descontar taxas de antecipação e o câmbio dos saques; o valor depende do câmbio MXN→BRL que o painel tem para cada dia (tabela `cambio`).
- Prazos de saldo: os `zenith_repasse_dias_*` = 30 do Erick valem; COP é D+180 e cartão tem regra própria (ajuste `zenith_repasse_dias_outros` ou crie `zenith_repasse_dias_cartao`).

## 11/12 — pedido 11: "livre agora" em tempo real (fora da Zenith como saldo corrente)
- **Fora da Zenith = saldo corrente** (src/lib/caixa.ts → `gastosDesde`): último saldo informado (conta + cartão, com data e hora) − **anúncios COM imposto** desde então (Meta ÷ (1 − imposto_meta_pct) e TikTok com imposto_tiktok_pct, lidos dos lançamentos por hora da coleta de 10 min; a hora que contém o momento do saldo entra proporcional) − **custos fixos cobrados** depois (no dia da cobrança, não diluídos; dólar pelo câmbio do dia × (1 + IOF); a cobrança do próprio dia do saldo já estava nele) − **recargas de IA** registradas depois (OpenAI em US$ e kie.ai em créditos × `kie_usd_por_credito`, em R$ com câmbio do dia e IOF) + **R$ recebido nos saques** da Zenith registrados depois do saldo (o PIX vai para a conta e o cartão).
- **Livre agora** = disponível da Zenith + esse saldo corrente, com "gasto desde dd/MM hh:mm: R$ X" ao lado. O total também usa o saldo corrente.
- **Aviso:** saldo corrente abaixo de `alerta_saldo_cartao_brl` (padrão R$ 300, editável em /parametros) = faixa amarela no cartão Caixa e aviso "saldo_cartao" em /avisos; negativo = faixa vermelha "cartão provavelmente sem crédito". O aviso abre e fecha sozinho a cada coleta.
- Tudo é calculado na coleta e gravado na linha pronta de `resumos` (campo `caixa.fora`); a abertura da inicial não consulta nada. Na coleta entram 3 consultas pequenas: gasto de anúncios agregado por fonte e dia, recargas desde o saldo e o que já existia.
- Limites: a kie.ai só tem recarga INFERIDA pela coleta (pacotes de 1.000 créditos); o gasto do cartão com apps que não estão na lista de custos fixos (ou com anúncios em outra conta) não aparece até o próximo saldo informado. Informe o saldo de novo sempre que conferir o cartão: ele vira a nova base.

## 12/12 — pedido 12: previsão de liberações recalibrada com as duas conferências
- **Por que errava:** o painel espalhava o "a liberar" conferido sobre TODAS as vendas dos últimos 30 dias (fator ~9%). Mas as antecipações levam os recebíveis mais novos; o que sobra "a liberar" na Zenith são as vendas **mais antigas** (as que vencem primeiro). Por isso a Zenith liberou ~MX$ 5.172 em 2,7 dias e o painel só enxergava ~MX$ 367.
- **Modelo novo** (src/lib/caixa.ts): o "a liberar" conferido vira uma **fila das vendas aprovadas mais antigas ainda sem liberar** (a data de cada uma = aprovação + prazo da classe). Entre as duas últimas conferências a fila libera **pela hora do dia** e é recalibrada para o total conferido da segunda; depois da última conferência o painel segue a fila + a reserva conferida (na data informada) + as vendas novas pela regra. Antecipação continua tirando o bruto do retido e pondo bruto − taxa no disponível.
- **Na inicial (card Caixa):** "liberado desde a última conferência (de → até): MX$ X (calculado Y) · MX$ Z por dia · o painel acertou N% do real", e a agenda "libera hoje · amanhã · 2 a 7 dias" ganhou o rótulo **(estimativa)**. Substitui a linha antiga "disponível calculado até…" (que mostrava a data um dia errada). Sem duas conferências não há comparação.
- **Limite:** o modelo só usa as DUAS últimas conferências (é o que as vendas carregadas cobrem: prazo + 3 dias antes da penúltima). A taxa observada é só mostrada (precisão), não vira multiplicador. A suposição "antecipação leva as mais novas" precisa ser confirmada na próxima conferência: compare "calculado" × "real".
- Testes com números fictícios redondos (`tests/fixos-caixa.test.ts`, bloco do pedido 12). Nada de valor real no repositório.
- **Ajuste (12/12, noite): previsão no ritmo observado.** O "a liberar" da Zenith é reabastecido todo dia pelas vendas novas, então a fila conferida sozinha se esgota e subestimava. Agora, com duas conferências: **amanhã = ritmo observado por dia** e **2 a 7 dias = ritmo × 6**, em R$ e MX$, com "(estimativa, no ritmo observado de MX$ X/dia)". Sem duas conferências: estimativa pelas vendas aprovadas 30 dias antes (D+prazo de cada classe), encolhida se houver antecipação. "Libera hoje" não mudou.

## 21/12 — pedido 13: caixa automático, venda faltando, geradas, lentidão
**1. Caixa automático — o que existe e o que falta.** A API pública da Zenith (documentação que o painel já usa) **não tem** endpoint de saldo da carteira (disponível / a liberar / reserva), de saques nem de antecipações (só consultas por id de checkout). Não consegui abrir a documentação completa da Z Payments por aqui. Então:
- **Saque e antecipação:** o único caminho automático é o **webhook**. Foi implementado (`src/coletores/zenith-caixa.ts`): se a Zenith enviar eventos de saque/antecipação (nome com *withdraw/payout/saque* ou *advance/anticip*, status concluído), o painel registra sozinho em `caixa_registros`, **sem duplicar** o que foi lançado à mão (chave `auto:<id>` ou mesmo tipo + valor + data ±10 min). Saque sem o R$ recebido no evento entra com R$ estimado pelo câmbio do dia (marcado na observação). **Os nomes/campos exatos desses eventos NÃO estão confirmados**: todo evento já fica guardado em `zenith_eventos`, então basta marcar esses eventos na Zenith e ver o que chega.
- **Saldo conferido (disponível/a liberar/reserva):** não há como obter por API nem por webhook conhecido; continua sendo lançamento manual em /parametros até a Zenith expor um endpoint ou evento de saldo.
**2. Venda faltando em 20/12.** Sem acesso ao banco de produção não dá para apontar QUAL das 25 faltou, mas a causa provável está no código: a dedup por valor/hora tomava uma venda como cópia de outra (mesmo valor, família diferente, até 10 min, pagador desconhecido) — os pares de MX$ 80 de 20/12 (13:05/13:06, 19:50/19:51) se encaixam. Corrigido a causa: (a) OXXO × depósito/SPEI nunca mescla; (b) sem pagador conhecido dos dois lados só vale a janela de 2 min; (c) ids genéricos (comerciante, produto, carteira, loja…) não ligam vendas; (d) a cada coleta o painel REVÊ os eventos dos últimos 5 dias que foram absorvidos pela heurística e recria como venda própria os que não passam nas regras novas (aviso "mesclas_recuperadas" em /avisos lista o que recriou). Se depois disso ainda faltar, o evento está em zenith_eventos (não chegou) — me diga a hora/valor.
**3. Geradas.** A Zenith conta como tentativa também a que expira/falha. O painel passa a registrar eventos `payment.failed/expired/canceled/declined` (e `checkout.*`) como tentativa cancelada: entra nas geradas, não na receita, e uma pendente que expira vira cancelada. **Precisa marcar esses eventos em Integrações → Webhooks da Zenith** (se a Zenith não os enviar, a diferença de 3–4 tentativas por dia continua).
**4. Lentidão.** Migração 0012 (auto-aplicada): coluna calculada `vendas.classe_pagto` (o caixa não lê mais o payload de cada venda), índices em vendas (Zenith por aprovação), avisos (data; abertos) e caixa_registros (data). Gravar atendimentos só escreve o que mudou. Gravar saque/saldo em /parametros devolve a resposta na hora e recalcula os resumos em segundo plano (`after`). Todas as páginas e rotas fixadas em `iad1` (`preferredRegion`) além do `vercel.json` — se a Vercel ainda mostrar lhr1/gru1, conferir Settings → Functions → Function Region.
**5. Alerta de cartão.** Era falso por faltarem os saques (o dinheiro entrou no cartão e o saldo não os somava); com saques registrados (à mão ou pelo webhook) não se repete.

## 21/12 (noite) — pedido 14: conferência do deploy 8602e23 e eventos reais da Zenith
- **(c) custos fixos:** o erro "e.toISOString is not a function" não se reproduz localmente; a leitura agora usa SQL direto (datas em texto, sem o decodificador do drizzle). O pior estava escondido: o `catch` engolia QUALQUER erro como "tabela ainda não criada" (o texto da consulta contém `custos_fixos`) e devolvia lista vazia — os custos fixos sumiam do lucro naquela coleta sem aviso. Agora só a tabela inexistente (42P01) vira vazio; qualquer outro erro sobe e a coleta mantém o resumo anterior em vez de gravar lucro sem custos fixos.
- **(b) região:** o código já fixa `iad1` em `vercel.json` (`regions`) e em `preferredRegion` (layout e rotas). O `middleware` roda na borda (região mais próxima de quem acessa, ex. gru1) e é só o login/cookie, sem banco — o log "GET / region=gru1" pode ser ele. Para conferir a região REAL da função: abrir `/api/saude` (agora devolve `regiao`, `pingMs` até o banco e o estado da 0012); os avisos `[db] … falhou` também trazem a região. Se `regiao` não for `iad1`, a configuração do projeto manda: Vercel → Project → Settings → Functions → **Function Region = Washington, D.C., USA (East) — iad1**, e refazer o deploy.
- **(d) migração 0012:** é aplicada pelo app na primeira coleta depois do deploy (IF NOT EXISTS); `/api/saude` mostra `migracao0012.completa`. Se vier `false`, SQL manual: `drizzle/0012_leveza.sql` no SQL Editor do Supabase.
- **Eventos reais (aba Exemplos):** saque = `payout.*` (só `payout.paid` registra; `payout.rejected/canceled` desfazem o registro automático daquele saque; `requested/processing` esperam). Antecipação: não existe `advance.*`; um `merchant.financial_adjustment` cujo texto (tipo/motivo/descrição) fale em antecipação vira antecipação (bruto + taxa); qualquer outro ajuste NÃO é registrado e abre o aviso "caixa_evento_a_conferir" com o payload bruto. `checkout.created` = tentativa gerada (marcador que o `payment.pending/captured` do mesmo checkout aproveita, sem contar duas vezes); `payment.failed`, `payment.canceled`, `checkout.canceled` = tentativa cancelada; um pagamento aprovado depois de falhar reabre a venda.

## Pedido 15 — lucro que realmente sobra (câmbio do saque, lucro sacável, dólar do cartão)

**O que mudou, em português simples**

1. **Câmbio do saque agora é descontado em cada venda.** Antes, a perda de câmbio (e a tarifa de R$ 10) só entrava quando você sacava; o dinheiro parado na Zenith aparecia "inteiro". Agora cada venda aprovada já leva um desconto de X% do líquido. O X é calculado sozinho pelos saques que você registrou (perda real ÷ MX$ debitado × câmbio do dia). No saque entra só a diferença entre o que foi perdido de verdade e o que já estava provisionado — nunca conta duas vezes. Em /parametros, `cambio_saque_provisao_pct` = "auto" (calcula) ou um número (fixa). Na inicial, no cartão de custos, aparece o percentual usado. Atenção: os parâmetros `cambio_zenith_pct_*` por venda continuam em 0 de propósito; se algum dia usar, não use a provisão ao mesmo tempo.
2. **Lucro sacável** na inicial, logo abaixo do lucro líquido: lucro líquido − reserva da Zenith ainda presa (valor da última conferência × câmbio de hoje), com a frase "R$ X do lucro está preso na reserva até dd/mm/aaaa".
3. **Dólar do cartão.** Novo parâmetro `spread_cartao_pct` ("auto" = calibrado pelas duas cobranças reais do banco, R$ 6,041/US$ em 14/12 e R$ 6,026/US$ em 20/12, contra a PTAX desses dias; ou um número fixo). Aplicado aos custos fixos em dólar e às recargas, junto com o IOF (fica (1 + spread) × (1 + IOF)).

**Para conferir:** depois de uma coleta, a inicial mostra o novo "Lucro sacável" e o percentual de provisão. Se a PTAX desses dois dias não estiver na tabela de câmbio, o spread calibra com 0% (sem estimar no escuro).

## Pedido 16 — conferência profunda de 30/12 (só exatidão)

**1. Taxa da Zenith por venda.** O extrato da carteira (bruto × 0,8701 − 5) mostra 5,99% + **2% de câmbio** + reserva 5% + MX$ 5 em SPEI e OXXO. O câmbio de 2% por venda existe e é um custo DIFERENTE da perda do saque (4,95%): os dois contam. Regra nova vale desde **01/12 00:00** (antes era 10/12): 5,99% + 2% + reserva 5% em D+30. Antes de 01/12: 7,99% + 2% + reserva 10% em D+180. Na próxima coleta o painel ajusta as vigências, põe `cambio_zenith_pct_spei/oxxo` = 2 e recalcula as vendas de SPEI/OXXO desde 01/12 que foram calculadas por parâmetro (as com líquido exato do CSV/evento não são tocadas). O CSV de Conciliação continua usando valor_liquido e retenção do arquivo, venda a venda. A provisão do saque continua ligada.

**2. Reserva em duas partes.** O "Lucro sacável" agora diz: antiga (10%, vendas até 30/11, D+180) volta de uma vez entre o fim de março e a data conferida (23/05/2027); nova (5%, D+30) gira e libera todo dia a de 30 dias antes. O total é o conferido na Zenith; o painel só reparte pela proporção das vendas.

**3. Vendas faltando.** Causas encontradas: (a) a revisão de vendas "tomadas como duplicadas" olhava só os últimos 5 dias, então as de 02, 04, 08 e 12/12 e as de novembro (anteriores à regra estrita do pedido 13) nunca foram revistas — agora uma vez por hora olha 120 dias; (b) o webhook de 27/12 estourou o tempo ao gravar o evento e a venda se perdeu. O webhook agora tenta 3 vezes (6 s cada) e, se o banco continuar fora, responde 503 para a Zenith reenviar e abre aviso. Para o evento de 27/12 que já se perdeu: importar o CSV de Conciliação do dia.

**4. Pendentes inflados.** Taxa de ARS/COP/INR fora de uma faixa plausível agora é recusada (a venda espera a taxa certa), taxas absurdas são apagadas da tabela de câmbio e as vendas afetadas são reescaladas pela taxa certa. `/api/saude` ganhou `pendentesPorMoeda` (qtd, bruto, taxa mín/máx, R$) para confirmar a causa exata.

**5. Anúncios de 15 e 16/11.** Lançamentos "por dia" da Meta que coexistiam com os "por hora" do mesmo dia e campanha (soma em dobro) são removidos uma vez. Se ainda sobrar diferença, falta ver a conta 01 (moeda).

**6. Lentidão.** No máximo 4 consultas simultâneas por instância (o resto espera), e a inicial com período personalizado usa uma conta pesada por vez, compartilhada entre pedidos iguais e válida por 60 s.

**7. Retirada de sócio.** Novo tipo de lançamento: sai do saldo fora da Zenith, não entra no lucro. A pizza de 04/12 é movida para esse tipo automaticamente.

## Pedido 17 — pendentes em MXN, diagnóstico de anúncios e vendas por mês

- **Pendentes**: a faixa plausível agora vale também para MXN (R$ 0,10 a 0,60 por MX$). Vendas com taxa absurda (ex.: 1322) são recalculadas na próxima coleta pela taxa certa do dia; o BRL estimado de um CSV só vale se a taxa implícita for plausível.
- **/api/saude** ganhou: `vendasZenithPorMesStatus` (vendas por mês e status), `anunciosPorDiaContaGranularidade_13a18nov`, `anunciosPorCampanha_14a17nov` e `diasComHoraEDia` (qualquer dia em que a Meta tem linhas por hora e por dia ao mesmo tempo, com a soma de cada uma).

## Pedido 18 — resumo no WhatsApp, faixa mês a mês, meta do dia, Gelatinas (parte 1)

**Resumo e alertas no WhatsApp (substitui o CallMeBot).** Em /parametros → "WhatsApp" (só o Erick vê e edita): cole a URL do webhook do fluxo "PAINEL - Resumo diário (webhook)" (fica guardada no banco, mascarada, nunca em log nem na tela), confira os telefones (começa com 5547991498006) e use "Enviar teste agora". O painel faz POST JSON com `telefone`, `phone` e `mensagem` para cada número. Envios: resumo às 22h (o dia: lucro, vendas e conversão, anúncio e custo por venda contra o empate, lucro do mês e média por dia, caixa livre e dias de anúncio que aguenta, um aviso) e às 9h (fechamento de ontem). Alertas (respeitam `alerta_repeticao_h`): fonte parada há mais de 30 min, saldo fora da Zenith que não aguenta 2 dias de anúncio, número de WhatsApp chegando a 45 de 55, venda sem câmbio. Tudo calculado na coleta, lendo só os resumos prontos.

**Inicial.** Seções compactas e recolhíveis: *Mês a mês* (lucro de cada mês desde o marco zero, as duas quinzenas do mês atual, média por dia dos últimos 7 e 15 dias completos) e *Meta do dia* (no período Hoje: faltam N vendas para pagar o anúncio de hoje + fixos do dia, pelo líquido médio por venda dos últimos 7 dias, com barra). **Gelatinas:** campanhas com "gelatina" no nome saem do lucro das restaurações e aparecem numa linha "Investido em outros negócios (Gelatinas)"; continuam saindo do caixa.

**Limpeza.** /api/saude: saíram os diagnósticos de anúncios; ficam vendas por mês e pendentes por moeda; entrou `vendasAprovadasPorDiaNov` (dia, quantidade, bruto).


## Pedido 18 — parte 2 (B3, B4, B5, B6)

Tudo na inicial, em seções recolhíveis, calculado na coleta (tabela `resumos`); abrir a tela não faz conta nova.

- **Para onde vai cada venda:** uma venda média do período em barras: valor bruto, taxa da Zenith, câmbio 2%, taxa fixa, perda no saque, anúncio, custos fixos, outros (IA, reembolsos, taxas), imposto e o que sobra. A reserva aparece em cinza, só como informação (volta depois, não é custo). As barras fecham: bruto − custos = sobra.
- **Retirada dos sócios:** em /parametros, a "Retirada de sócio" ganhou o campo **Sócio** (Erick, Ian ou os dois, metade cada). A inicial mostra quanto cada um já retirou e quanto pode retirar agora = metade do lucro sacável (lucro líquido desde o marco zero − reserva presa na Zenith) menos o que já retirou. Se o sacável estiver negativo, mostra zero e a data estimada em que volta a liberar.
- **Campanhas e números (7 dias):** só campanhas com gasto (Gelatinas ficam de fora): gasto com imposto, compras vistas pela Meta, custo por compra e selo vermelho "acima do empate". Subtotal por número tirado do nome (`MX | 9302 | …` ou `(9302) …`). Aviso na tela: a Meta enxerga só ~70% das vendas. As compras (`purchase` do Insights) passam a ser guardadas a cada coleta e os últimos 9 dias são repostos aos poucos (2 dias por ciclo), então a coluna enche em algumas horas.
- **Pendentes:** dos últimos 8 dias fechados, quantos pendentes viraram venda e quantos expiraram sem pagar (taxa de recuperação), e a idade dos pendentes ainda abertos de hoje e de ontem (menos de 1 h, 1–6 h, 6–24 h, mais de 24 h).

## Pedido 19 — ajustes da conferência do pedido 18

- **Campanhas:** as compras da Meta agora seguem a regra: se vier `omni_purchase`, usa ele; senão o MAIOR entre os tipos de compra (purchase, onsite_conversion.purchase, offsite_conversion.fb_pixel_purchase, os de mensagem com purchase) — nunca soma tipos, para não contar em dobro. Os últimos 8 dias são repostos pela coleta (2 dias por ciclo, algumas horas). O selo vermelho só aparece com compra (custo por compra acima do empate) ou, sem nenhuma, quando o gasto já passou de 2× o empate; sem dado de compras da Meta ainda, não marca. Se o tipo de ação for outro, `/api/saude` traz `acoesCampanha03_7dias` (tipo de ação e total, campanha 03, últimos 7 dias; só mostra os tipos de compra depois da reposição).
- **Para onde vai cada venda:** a linha "Sobra" mostra o sinal e a cor certos (negativo em vermelho com "−"). Com menos de 5 vendas no período usa a venda média dos últimos 7 dias, com aviso na tela.
- **Pendentes:** as faixas de idade ficaram separadas, uma por item.

## Pedido 20 — compras por dia, eventos reais da Zenith, saque de 31/12

- **Campanhas (compras de 7 dias):** a coleta agora pergunta à Meta, a cada ciclo e por conta, as compras por campanha e por dia dos últimos 8 dias (uma chamada por conta) e regrava numa tabela própria (`meta_compras_dia`, criada sozinha). A conta de 7 dias soma essa tabela. Enquanto algum dia com gasto da campanha não tiver o dado, a linha mostra as compras com asterisco, **sem custo por compra e sem selo**. Isso corrige as compras que só vinham de hoje.
- **Eventos da Zenith:** `merchant.financial_adjustment.created` segue tratado como o ajuste (antecipação, se o texto disser; senão avisa para conferir). `payout.approved` não registra saque (é só aprovação; o saque vale em `payout.paid`). `merchant.retention.released` já está pronto: procura a venda pelos ids do evento e marca a reserva dela como liberada (o "preso na reserva" e o caixa passam a refletir); se não achar a venda, não inventa — abre um aviso com o evento para conferir. Disputa e reembolso seguem o caminho de antes.
- **Saque lançado à mão:** o `payout.paid` com o mesmo valor em até 3 dias do lançamento manual é reconhecido como o mesmo saque: não duplica, mantém o R$ lançado à mão e anota o id da Zenith no registro (reenvios também não duplicam).
