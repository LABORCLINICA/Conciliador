# Conciliador

App da Laborclínica para conciliar as vendas do Shift com a Cielo e acompanhar os recebimentos.
Abre pelo cartão **Conciliador** em **Meus Aplicativos** do HUB e usa o mesmo projeto Supabase
(`kpviqtmujnslcybglcym`), no schema `financeiro`, com objetos de prefixo `conc_`.

Stack: React 18 + TypeScript + Vite, Supabase JS, TanStack Query, shadcn/ui + Tailwind, Vitest, PGlite (ensaio do banco).
A base (entrada pelo HUB, guarda de acesso, leitura de planilhas, centavos) veio do Fluxo de Caixa.

## O que faz (primeira versão)

| Tela | Papel | Conteúdo |
|---|---|---|
| Importação | operador, admin | Vendas do Shift (.csv), Detalhado de vendas Cielo (.xlsx) e Recebíveis Cielo (.xlsx). Prévia com tipo, período, linhas válidas, erros e avisos antes de confirmar. Histórico de lotes. |
| Conciliação de vendas | todos | Vínculo pelo "Numero DOC TED" do Shift = autorização Cielo (cartão), inclusive várias linhas numa venda, e pelos atributos. Conciliadas, divergências, novos vínculos calculados, pendentes (vários candidatos), sem correspondência de cada lado e fora da conciliação. Confirmar, desfazer e vincular manualmente (com motivo), inclusive várias O.S. numa venda Cielo ou incluir uma O.S. num vínculo existente; o diálogo mostra soma no Shift, bruto da Cielo e diferença antes de gravar. **Exportar correções para o Shift** (XLSX, só leitura): lançamentos com vínculo gravado no período cuja modalidade, bandeira ou parcelas diferem da Cielo, para correção manual no Shift. Visão **Ocorrências da Cielo** (só leitura): vendas com "Status da venda" diferente de Aprovada, contagem por status, filtros de período, estabelecimento e status, e o vínculo com o Shift. |
| Recebimentos | todos | Lançamentos liquidados × previstos, bruto/taxa/líquido, ajustes sem venda (cessão), andamento por parcela e vínculo com o Shift. Filtros de pagamento (ou previsão), EC, NSU exato (com ou sem zeros à esquerda) e valor bruto ou líquido em pt-BR; os cards somam o recorte filtrado. |
| Baixa no ERP | todos | Vendas conciliadas com o status do recebimento (recebida, parcial, prevista), para a baixa manual no Shift. Exporta CSV. |
| Estabelecimentos | todos (edição: operador, admin) | Vínculo EC Cielo (e máquina) → unidade do Shift; um EC pode atender várias unidades. Só vínculo confirmado concilia. |

Regras e decisões: [docs/AMOSTRAS.md](docs/AMOSTRAS.md). Coleta por API e EDI ficam para depois.

## Rodar

```bash
npm ci
cp .env.example .env.local   # VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY (anon), VITE_HUB_URL
npm run dev                  # http://localhost:8080
```

Sem tela de login: a sessão vem do HUB (`?access_token=…&refresh_token=…`). Para testar local, abra
`http://localhost:8080/?access_token=…&refresh_token=…` com tokens de uma sessão válida do HUB.

## Testar

```bash
npm run typecheck
npm run lint
npm test          # inclui o ensaio do banco em PGlite (src/banco/ensaio.test.ts)
npm run build
```

- Testes com as **amostras reais** rodam só se os arquivos estiverem em `CONCILIADOR_AMOSTRAS` (ou em Downloads);
  caso contrário são pulados. As amostras nunca entram no repositório.
- `src/banco/ensaio.test.ts` aplica `supabase/ensaio/base.sql`, a migration e o registro do cartão num Postgres
  em memória e confere papéis, RLS, importação, reimportação, vínculos e recebimento parcelado.

## Banco

- Migrations (bloco ROLLBACK no cabeçalho de cada uma):
  - `supabase/migrations/20261202150000_conciliador_base.sql`;
  - `supabase/migrations/20261203120000_conciliador_doc_ted_vinculo_agrupado.sql`: coluna `doc_ted`, vínculo
    agrupado (várias linhas do Shift numa venda Cielo) e de-para EC × várias unidades;
  - `supabase/migrations/20261203180000_conciliador_vinculo_manual_grupo.sql`: vínculo manual de várias linhas
    numa venda Cielo, criando ou complementando o grupo de forma atômica (soma diferente → divergente).
- Cartão e papéis no HUB: `supabase/sql/registro_hub_conciliador.sql` (idempotente; nasce inativo).
- Aplicação e publicação: [docs/PUBLICACAO.md](docs/PUBLICACAO.md).

## Estrutura

```
src/
  main.tsx, App.tsx, Rotas.tsx     entrada pelo HUB, guarda de acesso, rotas
  hooks/useAcesso.ts               papéis via financeiro.conc_meus_papeis()
  lib/importacao/                  leitura de .csv/.xlsx, leitores dos 3 leiautes, gravação em blocos
  lib/dominio/normalizacao.ts      bandeira, modalidade, NSU, eventos
  lib/conciliacao/motor.ts         regra de vínculo Shift × Cielo
  pages/                           Vendas, Recebimentos, Baixa, Importacao, Estabelecimentos
  banco/ensaio.test.ts             ensaio do banco em PGlite
supabase/
  migrations/                      estrutura conc_* (schema financeiro)
  sql/registro_hub_conciliador.sql cartão, papéis e administradores
  ensaio/base.sql                  esqueleto do projeto para o ensaio
```
