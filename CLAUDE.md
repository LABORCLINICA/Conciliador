# CLAUDE.md: regras do projeto Conciliador

App de conciliação Shift × Cielo, aberto pelo HUB, sobre o schema `financeiro` (objetos `conc_*`) do
Supabase `kpviqtmujnslcybglcym`. Veja o README para rodar, testar e publicar.

## Forma de trabalhar

- Investigue antes de implementar: código, schema e repositórios irmãos (Fluxo-Caixa, Gestao-Contratos, HUB).
- SQL em produção só com pedido explícito. Migrations em `supabase/migrations/`, aplicadas com
  `supabase db query --linked -f` + `supabase migration repair --status applied <versão> --linked`.
  Nunca `db push` (há migrations pendentes de outros assuntos no ledger).
- Nenhuma chave no git e **nenhuma amostra real no repositório** (CSV/XLSX do Shift e da Cielo).
- Antes de entregar: `npm run typecheck`, `npm run lint`, `npm test` e `npm run build`.

## Regras de negócio

- Valores em numeric(18,2) no banco e centavos inteiros no app (`paraCentavos`, `somarCentavos`, `formatarBRL`).
- Identificadores (EC, NSU, autorização, máquina, código da venda, ID Pix) são texto: nunca converter em número.
- Conciliação de vendas: o Shift não tem NSU/autorização/ID Pix. Vínculo automático só com data + unidade
  (por estabelecimento **confirmado**) + modalidade + bandeira + parcelas + valor, candidato único nos dois lados.
  Data e valor sozinhos nunca vinculam. Vários candidatos → pendente.
- Recebimento: só "Pago" é liquidado. Status de conciliação e de recebimento são independentes.
  Parcelada só é "recebida" com todas as parcelas liquidadas.
- A baixa no Shift é manual; o app só orienta (tela Baixa no ERP).

## Acesso

- Sessão vem do HUB pela query (`src/main.tsx`, `src/lib/sessaoHub.ts`).
- Papéis do app `conciliador`: `leitor`, `operador`, `admin`. O app lê `financeiro.conc_meus_papeis()`;
  o banco protege com RLS (`financeiro.conc_tem_papel`) e só aceita escrita pelas funções `conc_*`.
