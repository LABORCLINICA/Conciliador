-- =====================================================================================
-- Registro do app Conciliador no HUB (projeto Supabase kpviqtmujnslcybglcym)
-- =====================================================================================
--
-- Segue o roteiro de HUB/docs/contrato-hub-fluxo-caixa.md ("registrar um novo app"), como
-- registro_hub_fluxo_caixa.sql e registro_hub_contratos.sql. Idempotente: pode rodar de novo.
--
-- Execução:  supabase db query --linked -f supabase/sql/registro_hub_conciliador.sql
--
-- O cartão nasce INATIVO e sem URL definitiva. Depois da publicação na Vercel, rode o bloco 5
-- (fora deste arquivo) com a URL de produção.
-- =====================================================================================

BEGIN;

-- 1. Cartão em public.hub_apps -------------------------------------------------------
-- icone: nome de ícone do lucide-react; cor: #RRGGBB (o HUB concatena "18" como alfa).
-- Em conflito, atualiza só nome, descrição, ícone e cor: não desfaz URL, ativo nem ordem.
INSERT INTO public.hub_apps (slug, nome, descricao, url, icone, cor, ativo, ordem)
VALUES (
  'conciliador',
  'Conciliador',
  'Conciliação Shift × Cielo: vendas, recebimentos e orientação para a baixa no ERP',
  '',
  'ArrowLeftRight',
  '#7c3aed',
  false,
  11
)
ON CONFLICT (slug) DO UPDATE SET
  nome      = EXCLUDED.nome,
  descricao = EXCLUDED.descricao,
  icone     = EXCLUDED.icone,
  cor       = EXCLUDED.cor;

-- 2. Papéis em public.hub_app_roles --------------------------------------------------
-- Interpretados pelo app (src/lib/acesso.ts) e pelo banco (financeiro.conc_tem_papel).
INSERT INTO public.hub_app_roles (app_id, slug, nome, descricao, nivel)
SELECT a.id, r.slug, r.nome, r.descricao, r.nivel
FROM public.hub_apps a
CROSS JOIN (VALUES
  ('leitor',   'Leitor',        'Consulta vendas, conciliação, recebimentos e a visão de baixa',                           10),
  ('operador', 'Operador',      'Leitor + importa arquivos, concilia, confirma ou desfaz vínculos e cadastra estabelecimentos', 50),
  ('admin',    'Administrador', 'Acesso total ao Conciliador',                                                             100)
) AS r(slug, nome, descricao, nivel)
WHERE a.slug = 'conciliador'
ON CONFLICT (app_id, slug) DO UPDATE SET
  nome      = EXCLUDED.nome,
  descricao = EXCLUDED.descricao,
  nivel     = EXCLUDED.nivel;

-- 3. Administradores (mesmos do Gestão de Contratos) ------------------------------------
-- Um papel por app por usuário (regra do HUB): apaga outro papel do app antes de inserir.
-- Os demais acessos são concedidos pela tela /admin/usuarios/$id do HUB.
DO $$
DECLARE
  v_email   text;
  v_user_id uuid;
  v_role_id uuid;
BEGIN
  SELECT har.id INTO v_role_id
  FROM public.hub_app_roles har JOIN public.hub_apps a ON a.id = har.app_id
  WHERE a.slug = 'conciliador' AND har.slug = 'admin';

  FOREACH v_email IN ARRAY ARRAY['claudinei.rodrigues@laborclinica.com', 'informatica@laboratoriolaborclinica.com.br'] LOOP
    SELECT id INTO v_user_id FROM auth.users WHERE lower(email) = lower(v_email);
    IF v_user_id IS NULL THEN
      RAISE EXCEPTION 'Usuário % não encontrado em auth.users.', v_email;
    END IF;
    DELETE FROM public.user_app_roles uar
    USING public.hub_app_roles har
    WHERE uar.app_role_id = har.id AND har.app_id = (SELECT app_id FROM public.hub_app_roles WHERE id = v_role_id)
      AND uar.user_id = v_user_id AND har.id <> v_role_id;
    INSERT INTO public.user_app_roles (user_id, app_role_id, concedido_por)
    VALUES (v_user_id, v_role_id, NULL)
    ON CONFLICT (user_id, app_role_id) DO NOTHING;
  END LOOP;
END
$$;

-- 4. Trava: URL sem ? nem # (o HUB concatena "?access_token=…") ----------------------
DO $$
BEGIN
  IF (SELECT url FROM public.hub_apps WHERE slug = 'conciliador') ~ '[?#]' THEN
    RAISE EXCEPTION 'hub_apps.url do conciliador não pode conter ? nem #';
  END IF;
END
$$;

COMMIT;

-- 5. Ativação, depois de publicar e conferir a URL (rodar à parte):
--   UPDATE public.hub_apps SET url = '<url da Vercel, https, sem barra final>', ativo = true WHERE slug = 'conciliador';
--
-- Reversão:
--   Esconder:  UPDATE public.hub_apps SET ativo = false WHERE slug = 'conciliador';
--   Apagar:    DELETE FROM public.hub_apps WHERE slug = 'conciliador';  -- leva papéis e concessões; dados conc_* ficam.
