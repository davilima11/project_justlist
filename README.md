# JustList

Lista pessoal multiusuário para organizar séries, filmes e animes. Cada conta autenticada tem sua própria lista: os registros de uma pessoa não aparecem para outra.

Publicado em **https://justlist.dearkon.site/**.

## Recursos

- busca e filtros por conteúdo, origem, gênero e plataforma;
- visualização em grade ou lista e sorteio entre os resultados filtrados;
- importação de metadados do TMDB para séries, filmes e animes, com as plataformas disponíveis no Brasil marcadas automaticamente;
- busca de reserva quando o TMDB não encontra o título: AniList para animes e TVmaze para séries (nesses casos as plataformas são marcadas manualmente);
- trailer do YouTube: preenchido na importação do TMDB ou do AniList, ou colado à mão no formulário, e tocado nos detalhes (o player só carrega no clique);
- origem (país) para séries, filmes e animes, exibida no card, nos detalhes e nos filtros;
- pôster por arquivo ou URL, com validação, redimensionamento e conversão para WebP;
- tema claro/escuro, layout responsivo e navegação por teclado;
- filtros recolhíveis, ordenados alfabeticamente e idioma português/inglês (português por padrão);
- login com Google ou por link mágico no e-mail, sem senha;
- sessão persistida no navegador;
- isolamento por usuário usando Supabase RLS;
- build e deploy automatizados no GitHub Pages.

## Stack

- HTML, CSS e JavaScript modular;
- Vite 8;
- Supabase JS 2;
- Node.js 20.19+ na linha 20, ou 22.12+;
- pnpm 11.

## Desenvolvimento local

```bash
pnpm install
pnpm dev
```

Verificações antes de enviar uma mudança:

```bash
pnpm run check
pnpm run build
```

`pnpm run check` valida a sintaxe e executa os testes unitários. O build de produção é gerado em `dist/`.

## Estrutura

```text
index.html                    marcação e componentes da interface
src/app.js                    estado, autenticação, renderização e integrações
src/styles.css                estilos e responsividade
src/utils.js                  normalização, sanitização e utilitários puros
test/utils.test.js            testes unitários
public/                       logos, robots.txt e sitemap.xml
supabase/functions/tmdb-proxy/  Edge Function que esconde a chave do TMDB
supabase/multi-user-rls.sql   migração e políticas privadas por usuário
supabase/year-filter.sql      coluna e índice opcionais para o filtro por ano
supabase/trailer.sql          coluna trailer_key para o trailer de cada título
supabase/remove-unused-series-columns.sql  limpeza opcional de colunas antigas
.github/workflows/            build e deploy do GitHub Pages
```

## Configuração do Supabase — passo a passo

A chave `anon` aparece no navegador por definição. A proteção dos dados vem das políticas Row Level Security (RLS), não de esconder essa chave.

### 1. Criar ou confirmar o projeto

Use o projeto Supabase já configurado no `src/app.js`. Não troque a URL ou a chave sem atualizar o arquivo e fazer um novo build.

### 2. Ativar login por e-mail

1. Abra **Authentication → Providers**.
2. Ative o provedor **Email**.
3. Mantenha o login por link mágico habilitado.
4. Permita novos cadastros, pois cada visitante poderá criar a própria conta pelo e-mail.

### 3. Ativar login com Google (opcional)

O botão **Continuar com Google** já está disponível no modal de login. Para ativá-lo:

1. No [Google Cloud Console](https://console.cloud.google.com/), selecione o mesmo projeto usado pelo JustList.
2. Abra **Google Auth Platform → Branding** e configure o nome do app e o email de suporte.
3. Em **Audience**, escolha **External** e adicione seu email em **Test users** enquanto o app estiver em teste.
4. Em **Clients**, crie um cliente **Web application**.
5. Em **Authorized JavaScript origins**, adicione `https://davilima11.github.io`.
6. Em **Authorized redirect URIs**, cole o Callback URL mostrado em **Supabase → Authentication → Providers → Google**. Ele tem o formato `https://SEU_PROJETO.supabase.co/auth/v1/callback`.
7. Copie o **Client ID** e o **Client Secret** gerados pelo Google.
8. No Supabase, ative **Authentication → Providers → Google**, cole os dois valores e salve.

O endereço de retorno do Google deve ser o Callback URL do Supabase, não a URL do GitHub Pages. Se o site também for acessado por um domínio próprio, adicione a origem desse domínio nas origens JavaScript autorizadas.

### 4. Configurar as URLs

Em **Authentication → URL Configuration**:

**Site URL**

```text
https://davilima11.github.io/project_justlist/
```

Adicione às **Redirect URLs**:

```text
https://justlist.dearkon.site/
https://davilima11.github.io/project_justlist/
http://localhost:5173/
```

Se o site principal for o domínio próprio, use `https://justlist.dearkon.site/` também como **Site URL**.

### 5. Escolher a conta dona dos registros antigos

Antes de executar o SQL, abra **Authentication → Users** e crie ou confirme a conta que ficará com os registros antigos da lista original.

Anote o e-mail exatamente como aparece no Supabase.

### 6. Preparar a migração RLS

Abra [`supabase/multi-user-rls.sql`](supabase/multi-user-rls.sql) e substitua:

```text
SEU_EMAIL@EXEMPLO.COM
```

pelo e-mail real da conta dona dos registros antigos.

### 7. Executar a migração

1. No Supabase, abra **SQL Editor**.
2. Clique em **New query**.
3. Cole o conteúdo completo de `supabase/multi-user-rls.sql`.
4. Clique em **Run**.

O script:

- adiciona `user_id` à tabela `public.series`;
- associa registros antigos à conta escolhida;
- impede registros sem proprietário;
- remove políticas antigas da tabela;
- permite somente usuários autenticados lerem suas próprias linhas;
- permite inserir, editar e excluir somente as próprias linhas;
- cria um índice para acelerar a busca por usuário.

Se o script disser que o usuário não existe, pare, crie a conta em **Authentication → Users**, confira o e-mail no arquivo e execute novamente.

### 8. Conferir os registros

Abra **Table Editor → series** e confirme que a coluna `user_id` foi criada e que os registros antigos receberam o ID da conta dona.

### 8.1. Ativar o filtro por ano

No **Table Editor → series**, confirme se existe a coluna `year` do tipo `int4`/`integer`. Se ela não existir:

1. Abra **SQL Editor → New query**.
2. Cole o conteúdo de [`supabase/year-filter.sql`](supabase/year-filter.sql).
3. Clique em **Run**.
4. Volte à tabela `series` e confirme a coluna `year`.

Essa alteração não muda as políticas RLS: o `user_id` continua separando as listas de cada conta.

### 8.1.1. Ativar os trailers

Para salvar trailers, a tabela `series` precisa da coluna `trailer_key` (texto com a chave de 11 caracteres
do vídeo no YouTube). Execute o conteúdo de [`supabase/trailer.sql`](supabase/trailer.sql) no **SQL Editor**.
A coluna é opcional e nula: sem ela o site continua funcionando, só não salva trailer. As políticas RLS não mudam.

O proxy do TMDB também precisa estar na versão que repassa `append_to_response=videos`; publique de novo
`supabase/functions/tmdb-proxy` depois de atualizar o código.

### 8.2. Remover colunas antigas não utilizadas

O site utiliza apenas `id`, `name`, `type` (origem), `genres`, `platform`, `synopsis`, `poster`, `created_at`,
`content_type`, `year`, `trailer_key` e `user_id`. As colunas `tmdb_id`, `author`, `chapters`, `current_chapter`,
`reading_status` e `publication_status` não são usadas.

Antes de remover qualquer coluna, faça um backup da tabela `public.series`. Depois, execute o conteúdo de
[`supabase/remove-unused-series-columns.sql`](supabase/remove-unused-series-columns.sql) no **SQL Editor**.

### 9. Publicar a atualização

Depois de aplicar o SQL:

1. Faça merge da branch para `main`.
2. Em **Settings → Pages**, selecione **GitHub Actions** como origem.
3. Em **Actions**, aguarde o workflow `Deploy JustList to GitHub Pages` terminar com sucesso.

O workflow publica o diretório `dist/`, que é o build correto do Vite.

## Como cada pessoa usa o site

1. A pessoa abre o site.
2. Clica em **Entrar**.
3. Escolhe **Continuar com Google** ou informa o próprio e-mail.
4. Se escolher email, abre o link mágico recebido.
5. O Supabase cria ou recupera a conta.
6. O site consulta apenas as linhas cujo `user_id` pertence àquela conta.
7. Ao adicionar um título, o site grava automaticamente o `user_id` do usuário atual.

Visitantes sem login não visualizam a lista privada. Ao sair da conta, os títulos desaparecem da tela até que outra conta faça login; eles continuam salvos no banco.

## Sessão persistente

O login fica persistido no navegador e continua ativo após recarregar a página, até o usuário sair ou a sessão expirar. Como o GitHub Pages usa a origem compartilhada `davilima11.github.io`, prefira acessar pelo domínio próprio `justlist.dearkon.site`, que isola melhor o armazenamento da sessão.

## Projeto Supabase pausado

No plano gratuito, o Supabase pausa projetos após 7 dias sem atividade. Os sintomas são a lista vazia e erros de rede ao entrar. Para reativar, abra o projeto no painel do Supabase e clique em **Restore project**; os dados são mantidos e a restauração leva alguns minutos.

## GitHub Pages

O workflow publica `dist/` após cada push na branch `main`. Em **Settings → Pages → Build and deployment**, selecione **GitHub Actions** como origem. Isso é necessário porque o Vite precisa executar o build antes da publicação.

O domínio próprio `justlist.dearkon.site` é configurado em **Settings → Pages → Custom domain**.

## Integrações e chaves públicas

As chamadas ao TMDB são repassadas por uma Edge Function do Supabase
(`supabase/functions/tmdb-proxy/`), que injeta a `TMDB_API_KEY` no servidor. A
chave nunca fica exposta no bundle do navegador. A URL da função está em
`src/app.js` (constante `TMDB_PROXY_URL`) e pode ser sobrescrita via
`VITE_TMDB_PROXY_URL` em `.env.local`.

Para configurar o proxy, veja
[`supabase/functions/tmdb-proxy/README.md`](supabase/functions/tmdb-proxy/README.md).
URLs de pôster continuam sendo carregadas diretamente do `image.tmdb.org`; somente
as chamadas à API (`/search`, `/tv/{id}`, `/movie/{id}`, `/watch/providers`) passam
pelo proxy.

A busca de reserva chama direto do navegador o AniList (`https://graphql.anilist.co`)
e o TVmaze (`https://api.tvmaze.com`), que não exigem chave. Esses dois hosts são os
únicos liberados, além do Supabase, no `connect-src` da Content Security Policy do
`index.html`. Se o AniList limitar as buscas (HTTP 429), o app espera o tempo indicado
antes de tentar de novo.

O trailer é tocado num `<iframe>` de `https://www.youtube-nocookie.com`, o único host liberado em
`frame-src`. O player só é criado quando a pessoa clica na miniatura (`https://i.ytimg.com`) e é removido
ao fechar os detalhes.

Conteúdo dinâmico de todas as fontes é escapado antes de entrar no HTML e a página
aplica uma Content Security Policy restritiva.
