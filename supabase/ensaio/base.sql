-- Esqueleto mínimo do projeto Supabase para o ensaio em PGlite (fora de produção):
-- papéis da API, auth.uid(), tabelas e get_user_access do HUB (iguais a produção em 02/12/2026)
-- e o schema financeiro com os privilégios padrão lidos de produção (só service_role).

CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;

CREATE SCHEMA auth;
CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
  $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
GRANT USAGE ON SCHEMA auth TO anon, authenticated;
GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated;

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

CREATE TABLE public.hub_profiles (
  id uuid PRIMARY KEY,
  email text,
  ativo boolean NOT NULL DEFAULT true,
  must_change_password boolean NOT NULL DEFAULT false
);
CREATE TABLE public.hub_apps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text UNIQUE NOT NULL,
  nome text NOT NULL,
  descricao text DEFAULT '',
  url text DEFAULT '',
  icone text DEFAULT 'AppWindow',
  cor text DEFAULT '#6366f1',
  ativo boolean NOT NULL DEFAULT true,
  ordem integer NOT NULL DEFAULT 0
);
CREATE TABLE public.hub_app_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app_id uuid NOT NULL REFERENCES public.hub_apps(id) ON DELETE CASCADE,
  slug text NOT NULL,
  nome text NOT NULL,
  descricao text NOT NULL DEFAULT '',
  nivel integer NOT NULL DEFAULT 10,
  UNIQUE (app_id, slug)
);
CREATE TABLE public.user_app_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  app_role_id uuid NOT NULL REFERENCES public.hub_app_roles(id) ON DELETE CASCADE,
  concedido_por uuid,
  UNIQUE (user_id, app_role_id)
);
ALTER TABLE public.user_app_roles ENABLE ROW LEVEL SECURITY;
CREATE POLICY "user_app_roles: usuario ve proprios" ON public.user_app_roles FOR SELECT TO authenticated USING (user_id = auth.uid());
ALTER TABLE public.hub_profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY "hub_profiles: usuario ve proprio" ON public.hub_profiles FOR SELECT TO authenticated USING (id = auth.uid());
GRANT SELECT ON public.user_app_roles, public.hub_apps, public.hub_app_roles, public.hub_profiles TO authenticated;

-- Igual a produção (pg_get_functiondef em 02/12/2026) e a HUB/supabase/hub_migration_kpviq.sql.
CREATE OR REPLACE FUNCTION public.get_user_access(_user_id uuid)
 RETURNS TABLE(app_slug text, app_nome text, app_url text, app_icone text, app_cor text, role_slug text, role_nome text, role_nivel integer)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT a.slug, a.nome, a.url, a.icone, a.cor, har.slug, har.nome, har.nivel
  FROM public.user_app_roles uar
  JOIN public.hub_app_roles har ON har.id = uar.app_role_id
  JOIN public.hub_apps a ON a.id = har.app_id
  WHERE uar.user_id = _user_id AND a.ativo = true
  ORDER BY a.ordem, a.nome
$$;

-- Apps já existentes (ordem 0 a 10), para o cartão novo conviver com eles.
INSERT INTO public.hub_apps (slug, nome, url, ordem) VALUES
  ('hub', 'Hub de Acesso', '/', 0),
  ('fluxo-caixa', 'Fluxo de Caixa', 'https://fluxo-caixa-theta.vercel.app', 6),
  ('contratos', 'Gestão de Contratos', 'https://gestao-contratos-ashy.vercel.app', 9);

CREATE SCHEMA financeiro;
GRANT USAGE ON SCHEMA financeiro TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA financeiro GRANT ALL ON TABLES TO service_role;
