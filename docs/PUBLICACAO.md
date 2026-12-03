# Publicação (02/12/2026)

Projeto Supabase `kpviqtmujnslcybglcym`. Os comandos `supabase` rodam a partir de `C:\Projetos\Financeiro`,
que tem o projeto vinculado. Nunca use `db push`: o ledger tem migrations pendentes de outros assuntos.

## Estado aplicado em produção

| Item | Estado | Evidência |
|---|---|---|
| Migration `20261202150000_conciliador_base.sql` | **aplicada** | 34 objetos `conc_*` no schema `financeiro` (8 tabelas, 15 funções, 6 views, 8 policies). Ledger: 468 → 469 versões. |
| Registro no HUB (`supabase/sql/registro_hub_conciliador.sql`) | **aplicado** | card `conciliador` com `ativo=false` e `url=''`; papéis leitor, operador e admin; 2 administradores |
| Repositório `LABORCLINICA/Conciliador` | **publicado** | https://github.com/LABORCLINICA/Conciliador, `main` em `a01b92e` (SHA remoto = local) |
| Projeto na Vercel | **publicado** | https://conciliador-mu-nine.vercel.app — bundle idêntico ao build local de `a01b92e` com as 3 variáveis; chave no formato `sb_publishable_` |
| Migration `20261203120000_conciliador_doc_ted_vinculo_agrupado.sql` | **não aplicada** (aguarda autorização) | ensaio PGlite; compatível com o app publicado. O app que lê `doc_ted`/grupos só pode ir para `main` depois dela. |
| Migration `20261203180000_conciliador_vinculo_manual_grupo.sql` | **não aplicada** (aguarda autorização) | ensaio PGlite; só aditiva (2 funções novas). O app que usa `conc_vincular_manual_grupo` só pode ir para `main` depois dela. |
| Ativação do card | **ativo** | `UPDATE` com checagem de exatamente 1 registro; `get_user_access` devolve o card (admin) para os 2 administradores |

Verificação em produção, dentro de transação desfeita (ROLLBACK):
- Com o card ativado na simulação, `get_user_access` mostra "Conciliador (admin)" para o admin e nada para um usuário sem papel.
- Usuário sem papel: `conc_meus_papeis()` = {}, 0 lotes visíveis, `conc_iniciar_lote` → "Sem permissão", INSERT direto → "permission denied".
- API REST com a chave anon (acesso direto, sem sessão): `GET conc_v_shift` e `RPC conc_iniciar_lote` → 42501 "permission denied for schema financeiro".

## Passos que dependem de quem administra GitHub e Vercel

1. Criar o repositório **privado e vazio** `LABORCLINICA/Conciliador` (sem README, sem .gitignore).
2. Criar o projeto na Vercel a partir dele:
   - Framework Vite; instalação `npm ci`; build `npm run build`; saída `dist`.
   - Variáveis (Production e Preview):
     - `VITE_SUPABASE_URL=https://kpviqtmujnslcybglcym.supabase.co`
     - `VITE_SUPABASE_PUBLISHABLE_KEY=<chave anon, a mesma do Fluxo de Caixa>`
     - `VITE_HUB_URL=https://hub.laborclinica.com`

## Passos executados depois

```bash
git remote add origin https://github.com/LABORCLINICA/Conciliador.git
git push -u origin main
```

Com a URL da Vercel (sem `?` nem `#`), a partir de `C:\Projetos\Financeiro`:

```sql
UPDATE public.hub_apps SET url = '<url>', ativo = true WHERE slug = 'conciliador';
```

Conferência:
- o card aparece em **Meus Aplicativos** para os administradores e abre o app com sessão;
- a URL aberta direto, sem sessão, volta ao HUB; com sessão de usuário sem papel, mostra "Sem acesso";
- conceder papéis aos usuários do financeiro em **Acessos** do HUB (`leitor` consulta; `operador` importa e concilia).

## Reversão

- Card: `UPDATE public.hub_apps SET ativo = false WHERE slug = 'conciliador';` (some do HUB; dados preservados).
- Estrutura: bloco ROLLBACK no cabeçalho da migration, depois
  `supabase migration repair --status reverted 20261202150000 --linked`. Apaga os dados importados.
- DOC TED / vínculo agrupado: bloco ROLLBACK da migration 20261203120000 (exige não haver grupos gravados),
  depois `supabase migration repair --status reverted 20261203120000 --linked`.
- Vínculo manual agrupado: `DROP FUNCTION financeiro.conc_vincular_manual_grupo(uuid, uuid[], text); DROP FUNCTION financeiro.conc_brl(numeric);`
  e `supabase migration repair --status reverted 20261203180000 --linked` (os vínculos gravados continuam válidos).
- Registro no HUB: `DELETE FROM public.user_app_roles` e `public.hub_app_roles` do app, depois `public.hub_apps` com slug `conciliador`.
