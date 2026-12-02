# Publicação (02/12/2026)

Projeto Supabase `kpviqtmujnslcybglcym`. Os comandos `supabase` rodam a partir de `C:\Projetos\Financeiro`,
que tem o projeto vinculado. Nunca use `db push`: o ledger tem migrations pendentes de outros assuntos.

## Estado aplicado em produção

| Item | Estado | Evidência |
|---|---|---|
| Migration `20261202150000_conciliador_base.sql` | **aplicada** | 34 objetos `conc_*` no schema `financeiro` (8 tabelas, 15 funções, 6 views, 8 policies). Ledger: 468 → 469 versões. |
| Registro no HUB (`supabase/sql/registro_hub_conciliador.sql`) | **aplicado** | card `conciliador` com `ativo=false` e `url=''`; papéis leitor, operador e admin; 2 administradores |
| Repositório `LABORCLINICA/Conciliador` | **pendente** | 02/12: `git ls-remote` devolve "Repository not found", e a conta lê FINANCEIRO, Fluxo-Caixa, Gestao-Contratos e HUB, então o repositório não existe. A criação pela API com a credencial do Git foi bloqueada duas vezes pela ferramenta de segurança do agente. `main` local pronta, sem credenciais nem identificadores reais. |
| Projeto na Vercel | **pendente** | depende do repositório |
| Ativação do card | **pendente** | depende da URL |

Conferência só de leitura em 02/12: card `ativo=false`, `url` vazia, 3 papéis, 2 concessões; `conc_estabelecimentos` e `conc_lotes` vazios
(o vínculo EC 3004441413 → Eldorado II **não** foi cadastrado).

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
- Registro no HUB: `DELETE FROM public.user_app_roles` e `public.hub_app_roles` do app, depois `public.hub_apps` com slug `conciliador`.
