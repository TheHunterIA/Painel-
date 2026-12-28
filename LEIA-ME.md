# Painel do Red Leader

Recebe eventos anônimos do jogo e mostra as métricas **calculadas do jeito que a CrazyGames
descreve no Data Dictionary** (https://docs.crazygames.com/resources/data-dictionary/): total
de plays e jogadores, tempo médio por play, conversão, retenção D1/D7, jogadores que voltam,
tempo de carregamento, crashes, funil de gameplay e, além disso, o resultado de cada missão.

Nada pessoal é enviado: só códigos aleatórios (da play e do jogador), o tipo de aparelho e o que
acontece no jogo.

## O que tem aqui

| Arquivo | Para quê |
|---|---|
| `api/evento.js` | Recebe os eventos do jogo (`POST /api/evento`) |
| `api/resumo.js` | Entrega os números ao painel (`GET /api/resumo`), só com a senha |
| `lib/eventos.js` | Valida e grava cada evento |
| `lib/resumo.js` | Calcula as métricas |
| `lib/banco.js` | Escolhe o banco: Firebase, Upstash ou memória |
| `lib/firebase.js` | Firebase Realtime Database pela API REST |
| `public/index.html` | O painel do teste do Rio Dead Delivery (abre na raiz do site) |
| `public/jogos.html` | O painel dos outros jogos (`/jogos.html`) |
| `teste/` | Testes dos cálculos com dados conhecidos |
| `dev.mjs` | Servidor local para testar sem o Vercel |

No jogo, o código que envia os eventos é `src/platform/telemetry/telemetry.ts`.

## Publicar no Vercel (uma vez)

1. **Novo projeto no Vercel, a partir deste mesmo repositório:** *Add New → Project*, escolha
   `Dogfight-1940` e, em **Root Directory**, escolha a pasta **`painel`**. Clique em *Deploy*.
   (É um projeto separado do jogo; o projeto do jogo continua igual.)
2. **Banco de dados (grátis):** no projeto do painel, aba *Storage* → *Create Database*
   (ou *Marketplace*) → **Upstash** → *Redis* → plano gratuito → *Connect* ao projeto. Isso cria as
   variáveis `UPSTASH_REDIS_REST_URL` e `UPSTASH_REDIS_REST_TOKEN` (ou `KV_REST_API_URL` e
   `KV_REST_API_TOKEN`; as duas formas funcionam).
3. **Senha do painel:** *Settings → Environment Variables* → `PAINEL_SENHA` com uma senha sua.
4. **Publique de novo** (*Deployments* → *Redeploy*) para as variáveis valerem.
5. Abra o endereço do painel (ex.: `https://red-leader-painel.vercel.app`) e entre com a senha.

Sem o banco conectado o painel mostra um aviso vermelho: os números ficam só na memória e somem.

### Banco no Firebase (grátis, sem limite de operações) — recomendado

O Upstash grátis para em 500 mil comandos por mês (com o volume da CrazyGames, estoura em ~1 semana).
O **Realtime Database** do Firebase, no plano grátis (Spark), não conta operações: os limites são
1 GB guardado e 10 GB/mês baixados (cada play guarda ~0,4 KB). Se as variáveis do Firebase
existirem, o painel usa o Firebase e ignora o Upstash, e grava tudo (sem modo econômico).

1. Em <https://console.firebase.google.com>: *Criar projeto* (pode desligar o Google Analytics).
   Fica no plano **Spark** (grátis, não pede cartão).
2. *Criação → Realtime Database → Criar banco de dados*, escolha o local e **modo bloqueado**
   (as regras ficam fechadas; o painel entra com a conta de serviço, que ignora as regras).
3. Copie o endereço do banco, ex.: `https://<projeto>-default-rtdb.firebaseio.com`
   (ou `...firebasedatabase.app`).
4. *Configurações do projeto (engrenagem) → Contas de serviço → Gerar nova chave privada*. Baixa um
   arquivo `.json`.
5. No Vercel, projeto do painel → *Settings → Environment Variables*:
   - `FIREBASE_DB_URL` = o endereço do passo 3
   - `FIREBASE_SERVICE_ACCOUNT` = o conteúdo inteiro do arquivo `.json` (pode colar como está)
6. *Deployments → Redeploy*.

As variáveis do Upstash podem ficar ou sair; com o Firebase configurado elas não são usadas.

## Ligar o jogo ao painel

No **projeto do jogo** no Vercel: *Settings → Environment Variables* → `VITE_PAINEL_URL` com o
endereço do painel, **sem** `/api/evento` no fim (ex.: `https://red-leader-painel.vercel.app`).
Publique o jogo de novo e gere o build que vai para a CrazyGames com essa variável
(`VITE_PAINEL_URL=https://... npm run build`).

Sem essa variável o jogo não envia nada (por exemplo, rodando localmente). Por isso, no Vercel,
o build de **produção** do jogo falha se ela estiver faltando (ver `vite.config.ts`). Marque a
variável para o ambiente **Production**. O Vite grava o valor no código na hora do build, então
depois de criar ou mudar a variável é preciso publicar de novo.

## Como cada número é calculado

As regras abaixo seguem o Data Dictionary da CrazyGames. Onde não dá para medir igual, está dito.

- **Play:** cada abertura da página do jogo. Começa quando o carregamento termina (evento `load`
  da página) e termina quando o jogador sai da página ou depois de **30 minutos sem atividade**.
  Recarregar a página encerra a play e começa outra. Atividade depois dos 30 minutos começa uma
  play nova.
- **Tempo de play:** só conta com a aba visível (trocar de aba pausa). Parado na frente do jogo
  sem mexer continua contando, até os 30 minutos. O jogo envia o tempo a cada minuto, nos marcos
  de 1, 5, 10, 30 e 60 minutos e ao esconder ou fechar a aba; o servidor guarda sempre o maior
  valor recebido (um envio atrasado nunca diminui o tempo).
- **Dia:** o da hora em que a play começou, em UTC (o dia termina às 21h de Brasília). Uma play
  que atravessa a meia-noite conta inteira no dia em que começou.
- **Jogador:** código aleatório guardado no save do jogo (Data Module da CrazyGames). Com login
  na CrazyGames é o mesmo em vários aparelhos; sem login, outro navegador ou aba anônima conta
  como outro jogador. É o mesmo critério da CrazyGames.
- **Total plays / Total players:** plays cujo carregamento terminou (pela definição da
  CrazyGames a play só começa aí) / jogadores distintos no período. As contagens usam conjuntos
  exatos, não estimativas. O painel mostra à parte as **aberturas**: páginas do jogo abertas,
  incluindo quem saiu ou recarregou durante o carregamento.
- **Avg playtime:** soma do tempo de todas as plays ÷ número de plays (só plays cujo carregamento
  terminou; uma play sem tempo registrado conta 0 s). O painel mostra também a mediana.
- **Gameplay conversion:** jogadores com uma play de 1+ minuto ÷ jogadores que abriram o jogo.
  *Diferença:* a CrazyGames divide pelas visitas à página dela, que incluem quem saiu antes do
  jogo começar a carregar; por isso o número dela tende a ser um pouco menor que o daqui.
- **Retention D1 / D7:** dos jogadores **novos** de um dia, quantos jogaram de novo exatamente 1
  (ou 7) dias depois. Só aparece quando o dia da volta já terminou. Quem já tinha save antes da
  telemetria existir não entra como novo.
- **Returning users %:** jogadores do período que já tinham jogado num dia anterior ÷ jogadores
  do período.
- **Avg loading time:** da abertura da página do jogo até o evento `load` dela (o mesmo ponto final
  que a CrazyGames usa para jogos HTML5). *Diferença:* a CrazyGames começa a contar ao abrir a
  página dela, um pouco antes.
- **Load / Gameplay crash rate:** recargas durante o carregamento ÷ aberturas / recargas
  durante o jogo ÷ plays. A CrazyGames conta recarga como crash.
- **Funil de gameplay:** jogadores distintos que abriram o jogo, terminaram de carregar e jogaram
  1, 5, 10, 30 e 60+ minutos numa play. O 1º passo da CrazyGames ("Game visited") acontece antes
  do jogo carregar e não chega aqui.
- **Missões:** cada tentativa termina em vitória, falha (objetivo perdido), morte (morreu e saiu
  ou recomeçou) ou abandono (saiu vivo, ou fechou o jogo). O tempo da missão também só conta com
  a aba visível.
- **Origem:** *CrazyGames* (o SDK diz que está na CrazyGames), *QA Tool* (a ferramenta de teste
  da CrazyGames, separada para não misturar) e *Fora da CrazyGames* (qualquer outro endereço).

**Não medido aqui:** impressões, cliques, CTR e avaliação (likes) acontecem no site da
CrazyGames, fora do jogo. Veja esses no Developer Portal.

## Testar

```bash
cd painel && npm install && npm test
```

Os testes gravam eventos conhecidos (incluindo eventos fora de ordem, play que atravessa a
meia-noite, recarga, jogador antigo e lixo) e conferem cada número. Rodam no banco em memória e,
se houver `redis-server` instalado, também num Redis de verdade usando o cliente do Upstash, e
numa imitação da API REST do Firebase. Com o emulador do Firebase rodando
(`firebase emulators:start --only database`), `FIREBASE_EMU_URL="http://127.0.0.1:9000/?ns=demo-painel" npm test`
roda o mesmo teste nele.

Para ver o painel localmente: `npm run dev` (porta 3030, senha `teste`) e, em outro terminal,
o jogo com `VITE_PAINEL_URL=http://localhost:3030 npm run dev`.

## Limites

- Firebase grátis: 1 GB guardado e 10 GB/mês baixados. Abrir o painel baixa os dias do período
  (≈0,4 KB por play por dia, mais os 7 dias seguintes para a retenção); dias fechados ficam em
  cache enquanto a função está quente.
- Upstash grátis: 500 mil comandos/mês. Com ele o painel fica em modo econômico (só Playtime,
  conversão, carga e crashes); `PAINEL_COMPLETO=1` grava tudo (plano pago).
- O endereço de envio é público (qualquer um pode mandar eventos). Tudo é validado, mas números
  muito estranhos podem ser alguém enviando lixo.
- Se o jogador fechar o navegador de forma brusca (sem o evento de saída), perde-se no máximo o
  último minuto do tempo dessa play.
- A CrazyGames pede um aviso de privacidade se o jogo coletar dados pessoais além dos eventos do
  SDK dela. Os eventos daqui são anônimos, mas o código de jogador é um identificador
  persistente: na dúvida, inclua um aviso simples no jogo.

## Aba Five Dawns

O painel usa a mesma senha para os dois jogos. Eventos sem o campo `jogo` continuam no
histórico do Red Leader. O Five Dawns envia `jogo: "five-dawns"` e usa chaves separadas
no banco, com consulta independente e atualização da aba a cada minuto enquanto visível.

Para ativar no Five Dawns, preencha o atributo `content` da meta tag `five-dawns-painel`
no `index.html` com a URL do painel já publicado. Para testar localmente, use
`http://localhost:3030` e selecione «Fora da CrazyGames» na origem do painel. Deixe o
campo vazio para desativar os envios. O painel recebe um identificador local do navegador
e um identificador por abertura. A classificação da origem usa o host e o referenciador
disponíveis no navegador.

O Five Dawns registra a abertura, o fim do carregamento na tela inicial e o tempo em aba
visível a partir dessa tela. Envia o total a cada 15 segundos e ao sair ou ocultar a aba.
A seção Primeiros minutos mostra, para cada ação, quantos jogadores a fizeram e a mediana do
tempo em partida até a 1ª vez: matar o 1º zumbi (`abate`), pegar a pistola do policial da escola
(`pistola`), dar o 1º tiro (`atirou`), embarcar um sobrevivente (`resgate`), dirigir (`dirigiu`),
atropelar (`atropelou`), entrar na escola (`escola`), sofrer o 1º dano (`dano`) e morrer (`morte`).
`dano` e `morte` trazem `causa` (zombie, brute, fire, blast, fall, bus, hunger; outra causa vira
«Outra») e alimentam a tabela de causas. «Da pistola ao 1º tiro» compara, por aparelho, quantas
plays atiraram depois de pegar a pistola e quanto tempo levaram: serve para ver se o jogador do
computador sabe trocar de item. As comparações históricas do Basic Launch pertencem ao Red Leader.

O comparativo de aparelhos usa os mesmos filtros de período e origem. Cada aparelho tem sua
própria base de jogadores e plays. Os tempos até dirigir e embarcar são medianas do tempo jogado
desde a entrada no modo, com a aba visível. Cada play contribui com a primeira ação por modo.
Eventos antigos continuam valendo no funil, mas só a versão que envia `modo` e `ms` contribui
para essas medianas.

A faixa «Último evento recebido» mostra o horário de gravação mais novo para a origem
e o aparelho selecionados, considerando todas as datas. Ela é independente do horário da
consulta e não reconstrói horários de eventos anteriores à implementação desse registro.
No funil inicial, «Terminaram de carregar» corresponde à tela inicial pronta.

## Acessos do teste do Rio Dead Delivery

A página inicial (senha do painel) cria os códigos de acesso ao teste do Rio e mostra como cada testador jogou.
Cada código libera um navegador só. Dá para cancelar, reativar, apagar ou liberar para outro
navegador, e a página mostra quando cada pessoa entrou.

| Arquivo | Para quê |
|---|---|
| `lib/acessos.js` | As regras dos códigos |
| `api/acesso.js` | O site do teste pergunta aqui se um código vale (com a `ACESSO_CHAVE`) |
| `api/acessos.js` | Criar e mudar códigos e ler as fichas, só com a senha do painel |
| `lib/fichas.js`, `api/ficha.js` | Como cada testador jogou: tempo, progresso, mortes, erros, aparelho e o que ele contou |

Para ligar: crie a variável `ACESSO_CHAVE` neste projeto do Vercel, com um texto longo e secreto,
e use **o mesmo valor** no projeto do teste do Rio. Depois, *Deployments → Redeploy*. Os códigos
ficam no banco do painel, num espaço separado (`rio-teste`). Nunca coloque códigos neste repositório.
