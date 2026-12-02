-- =====================================================================================
-- Conciliador Shift × Cielo: estruturas no schema financeiro (prefixo conc_)
-- Projeto Supabase kpviqtmujnslcybglcym (o mesmo do HUB e do Fluxo de Caixa)
-- =====================================================================================
--
-- Por que no schema financeiro: é o schema que a API já expõe e que o Fluxo de Caixa usa
-- (tabelas fc_*, função financeiro.fc_tem_papel). Um schema próprio exigiria mudar os
-- "Exposed schemas" do PostgREST, que valem para todos os apps.
--
-- Acesso: financeiro.conc_tem_papel(...) lê public.user_app_roles do app 'conciliador'
-- (cartão registrado por supabase/sql/registro_hub_conciliador.sql). Leitura: leitor,
-- operador e admin. Escrita: só pelas funções conc_* (SECURITY DEFINER), que exigem
-- operador ou admin. Nenhum INSERT/UPDATE/DELETE direto pela API.
--
-- Só cria objetos novos com prefixo conc_. Não altera tabela, função ou policy existente.
--
-- Aplicação (padrão do projeto):
--   supabase db query --linked -f supabase/migrations/20261202150000_conciliador_base.sql
--   supabase migration repair --status applied 20261202150000 --linked
--
-- ROLLBACK
-- BEGIN;
-- DROP VIEW IF EXISTS financeiro.conc_v_estabelecimentos_vistos, financeiro.conc_v_unidades_shift, financeiro.conc_v_baixa_erp, financeiro.conc_v_transacoes, financeiro.conc_v_shift, financeiro.conc_v_recebimento_transacao;
-- DROP FUNCTION IF EXISTS financeiro.conc_iniciar_lote(text, text, text, date, date, integer, jsonb, jsonb);
-- DROP FUNCTION IF EXISTS financeiro.conc_importar_shift(uuid, jsonb);
-- DROP FUNCTION IF EXISTS financeiro.conc_importar_cielo_vendas(uuid, jsonb);
-- DROP FUNCTION IF EXISTS financeiro.conc_importar_recebiveis(uuid, jsonb);
-- DROP FUNCTION IF EXISTS financeiro.conc_finalizar_lote(uuid);
-- DROP FUNCTION IF EXISTS financeiro.conc_gravar_vinculos(jsonb);
-- DROP FUNCTION IF EXISTS financeiro.conc_vincular_manual(uuid, uuid, text);
-- DROP FUNCTION IF EXISTS financeiro.conc_confirmar_vinculo(uuid);
-- DROP FUNCTION IF EXISTS financeiro.conc_desfazer_vinculo(uuid, text);
-- DROP FUNCTION IF EXISTS financeiro.conc_salvar_estabelecimento(text, text, text, boolean, text);
-- DROP FUNCTION IF EXISTS financeiro.conc_remover_estabelecimento(uuid);
-- DROP FUNCTION IF EXISTS financeiro.conc_exigir_lote(uuid, text);
-- DROP FUNCTION IF EXISTS financeiro.conc_exigir_operador();
-- DROP TABLE IF EXISTS financeiro.conc_vinculos_desfeitos, financeiro.conc_vinculos, financeiro.conc_origens, financeiro.conc_cielo_recebiveis, financeiro.conc_cielo_transacoes, financeiro.conc_shift_vendas, financeiro.conc_estabelecimentos, financeiro.conc_lotes;
-- DROP FUNCTION IF EXISTS financeiro.conc_meus_papeis();
-- DROP FUNCTION IF EXISTS financeiro.conc_tem_papel(text[]);
-- COMMIT;
-- =====================================================================================

BEGIN;

-- -------------------------------------------------------------------------------------
-- 1. Papéis
-- -------------------------------------------------------------------------------------
-- Mesmo desenho de financeiro.fc_tem_papel: SECURITY DEFINER, search_path vazio, usa auth.uid()
-- (ninguém consulta o papel de outra pessoa) e não olha hub_apps.ativo (desativar o cartão esconde
-- o app no HUB; para revogar, remova o papel). Usuário bloqueado no HUB (hub_profiles.ativo = false)
-- perde o acesso aqui também.
CREATE OR REPLACE FUNCTION financeiro.conc_meus_papeis()
RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(array_agg(DISTINCT har.slug ORDER BY har.slug), ARRAY[]::text[])
  FROM public.user_app_roles uar
  JOIN public.hub_app_roles har ON har.id = uar.app_role_id
  JOIN public.hub_apps a        ON a.id = har.app_id
  WHERE uar.user_id = auth.uid()
    AND a.slug = 'conciliador'
    AND NOT EXISTS (SELECT 1 FROM public.hub_profiles hp WHERE hp.id = auth.uid() AND hp.ativo = false)
$$;

CREATE OR REPLACE FUNCTION financeiro.conc_tem_papel(p_papeis text[])
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT financeiro.conc_meus_papeis() && p_papeis
$$;

COMMENT ON FUNCTION financeiro.conc_meus_papeis() IS
  'Papéis de auth.uid() no app conciliador (public.user_app_roles); vazio se não tiver papel ou estiver bloqueado no HUB.';
COMMENT ON FUNCTION financeiro.conc_tem_papel(text[]) IS
  'Verdadeiro se auth.uid() tem algum dos papéis informados no app conciliador. Usada nas policies e funções conc_*.';

CREATE OR REPLACE FUNCTION financeiro.conc_exigir_operador()
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT financeiro.conc_tem_papel(ARRAY['operador', 'admin']) THEN
    RAISE EXCEPTION 'Sem permissão: é preciso o papel operador ou admin no Conciliador.' USING ERRCODE = '42501';
  END IF;
END
$$;

-- -------------------------------------------------------------------------------------
-- 2. Tabelas
-- -------------------------------------------------------------------------------------

-- Lote = um arquivo importado. Reimportar o mesmo arquivo cria outro lote, sem registros novos.
CREATE TABLE financeiro.conc_lotes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tipo            text NOT NULL CHECK (tipo IN ('shift_vendas', 'cielo_vendas', 'cielo_recebiveis')),
  nome_arquivo    text NOT NULL,
  hash_arquivo    text NOT NULL,
  periodo_inicio  date,
  periodo_fim     date,
  linhas_validas  integer NOT NULL CHECK (linhas_validas >= 0),
  linhas_erro     integer NOT NULL DEFAULT 0,
  erros           jsonb NOT NULL DEFAULT '[]'::jsonb,
  avisos          jsonb NOT NULL DEFAULT '[]'::jsonb,
  novos           integer NOT NULL DEFAULT 0,
  existentes      integer NOT NULL DEFAULT 0,
  atualizados     integer NOT NULL DEFAULT 0,
  status          text NOT NULL DEFAULT 'em_andamento' CHECK (status IN ('em_andamento', 'concluido', 'incompleto')),
  importado_por   uuid DEFAULT auth.uid(),
  importado_em    timestamptz NOT NULL DEFAULT now(),
  concluido_em    timestamptz
);
CREATE INDEX conc_lotes_hash_idx ON financeiro.conc_lotes (hash_arquivo);

-- Estabelecimento Cielo (e, opcionalmente, máquina) → unidade do Shift. Só vínculo confirmado concilia.
CREATE TABLE financeiro.conc_estabelecimentos (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  estabelecimento  text NOT NULL CHECK (estabelecimento ~ '^[0-9]+$'),
  maquina          text NOT NULL DEFAULT '',
  unidade_shift    text NOT NULL CHECK (btrim(unidade_shift) <> ''),
  confirmado       boolean NOT NULL DEFAULT false,
  observacao       text,
  atualizado_por   uuid DEFAULT auth.uid(),
  atualizado_em    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (estabelecimento, maquina)
);

CREATE TABLE financeiro.conc_shift_vendas (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chave       text NOT NULL UNIQUE,
  data_venda  date NOT NULL,
  os          text NOT NULL DEFAULT '',
  descricao   text NOT NULL DEFAULT '',
  unidade     text NOT NULL,
  pagamento   text NOT NULL,
  modalidade  text NOT NULL CHECK (modalidade IN ('credito', 'debito', 'pix', 'dinheiro', 'outro')),
  bandeira    text NOT NULL DEFAULT '',
  parcelas    integer NOT NULL DEFAULT 1,
  valor       numeric(18,2) NOT NULL,
  lote_id     uuid NOT NULL REFERENCES financeiro.conc_lotes(id),
  linha       integer NOT NULL,
  criado_em   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX conc_shift_vendas_data_idx ON financeiro.conc_shift_vendas (data_venda);

-- Transação Cielo (uma venda). Vem do relatório de vendas, dos recebíveis, ou dos dois (mesma chave).
CREATE TABLE financeiro.conc_cielo_transacoes (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chave              text NOT NULL UNIQUE,
  estabelecimento    text NOT NULL,
  cnpj               text,
  data_venda         date NOT NULL,
  hora_venda         text,
  forma_pagamento    text NOT NULL DEFAULT '',
  modalidade         text NOT NULL CHECK (modalidade IN ('credito', 'debito', 'pix', 'dinheiro', 'outro')),
  bandeira           text NOT NULL DEFAULT '',
  parcelas           integer NOT NULL DEFAULT 1,
  valor              numeric(18,2) NOT NULL,
  status_venda       text,
  motivo             text,
  canal              text,
  captura            text,
  maquina            text,
  nsu                text,
  autorizacao        text,
  codigo_venda       text,
  cartao             text,
  pedido             text,
  tid                text,
  id_pix             text,
  txid               text,
  evento             text CHECK (evento IN ('cancelamento', 'chargeback')),
  fonte_vendas       boolean NOT NULL DEFAULT false,
  fonte_recebiveis   boolean NOT NULL DEFAULT false,
  divergencia_origem text,
  lote_id            uuid NOT NULL REFERENCES financeiro.conc_lotes(id),
  linha              integer NOT NULL,
  criado_em          timestamptz NOT NULL DEFAULT now(),
  atualizado_em      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX conc_cielo_transacoes_data_idx ON financeiro.conc_cielo_transacoes (data_venda);

-- Lançamento de recebível. transacao_id nulo = ajuste sem venda (ex.: "Valor cedido em negociação").
CREATE TABLE financeiro.conc_cielo_recebiveis (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chave                 text NOT NULL UNIQUE,
  transacao_id          uuid REFERENCES financeiro.conc_cielo_transacoes(id),
  estabelecimento       text NOT NULL,
  data_pagamento        date,
  data_lancamento       date,
  data_prevista         date,
  tipo_lancamento       text NOT NULL,
  forma_pagamento       text NOT NULL DEFAULT '',
  modalidade            text NOT NULL,
  bandeira              text NOT NULL DEFAULT '',
  bruto                 numeric(18,2) NOT NULL,
  taxa                  numeric(18,2) NOT NULL,
  liquido               numeric(18,2) NOT NULL,
  status_pagamento      text NOT NULL,
  situacao              text NOT NULL CHECK (situacao IN ('liquidado', 'previsto')),
  numero_parcela        integer,
  total_parcelas        integer,
  valor_total_transacao numeric(18,2),
  data_venda            date,
  hora_venda            text,
  autorizacao           text,
  nsu                   text,
  codigo_venda          text,
  tid                   text,
  id_pix                text,
  txid                  text,
  id_pagamento_pix      text,
  cartao                text,
  maquina               text,
  lote_cielo            text,
  chave_ur              text,
  banco                 text,
  agencia               text,
  conta                 text,
  eh_ajuste             boolean NOT NULL DEFAULT false,
  evento                text CHECK (evento IN ('cancelamento', 'chargeback')),
  lote_id               uuid NOT NULL REFERENCES financeiro.conc_lotes(id),
  linha                 integer NOT NULL,
  lote_atualizacao      uuid REFERENCES financeiro.conc_lotes(id),
  criado_em             timestamptz NOT NULL DEFAULT now(),
  atualizado_em         timestamptz NOT NULL DEFAULT now(),
  CHECK (situacao = 'previsto' OR data_pagamento IS NOT NULL)
);
CREATE INDEX conc_cielo_recebiveis_transacao_idx ON financeiro.conc_cielo_recebiveis (transacao_id);
CREATE INDEX conc_cielo_recebiveis_pagamento_idx ON financeiro.conc_cielo_recebiveis (coalesce(data_pagamento, data_prevista));

-- Rastreio: cada registro, em cada lote (arquivo) e linha em que apareceu.
CREATE TABLE financeiro.conc_origens (
  lote_id      uuid NOT NULL REFERENCES financeiro.conc_lotes(id),
  tabela       text NOT NULL CHECK (tabela IN ('conc_shift_vendas', 'conc_cielo_transacoes', 'conc_cielo_recebiveis')),
  registro_id  uuid NOT NULL,
  linha        integer NOT NULL,
  resultado    text NOT NULL CHECK (resultado IN ('novo', 'existente', 'atualizado')),
  PRIMARY KEY (lote_id, tabela, registro_id)
);
CREATE INDEX conc_origens_registro_idx ON financeiro.conc_origens (registro_id);

-- Vínculo venda Shift × transação Cielo (1 para 1). Pendências não são gravadas: são recalculadas.
CREATE TABLE financeiro.conc_vinculos (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shift_id        uuid NOT NULL UNIQUE REFERENCES financeiro.conc_shift_vendas(id),
  transacao_id    uuid NOT NULL UNIQUE REFERENCES financeiro.conc_cielo_transacoes(id),
  status          text NOT NULL CHECK (status IN ('conciliada', 'divergente')),
  origem          text NOT NULL CHECK (origem IN ('automatico', 'manual')),
  criterio        text NOT NULL,
  diferencas      jsonb NOT NULL DEFAULT '[]'::jsonb,
  criado_por      uuid DEFAULT auth.uid(),
  criado_em       timestamptz NOT NULL DEFAULT now(),
  confirmado_por  uuid,
  confirmado_em   timestamptz
);

CREATE TABLE financeiro.conc_vinculos_desfeitos (
  id            uuid PRIMARY KEY,
  shift_id      uuid NOT NULL,
  transacao_id  uuid NOT NULL,
  status        text NOT NULL,
  origem        text NOT NULL,
  criterio      text NOT NULL,
  diferencas    jsonb NOT NULL,
  criado_por    uuid,
  criado_em     timestamptz NOT NULL,
  desfeito_por  uuid DEFAULT auth.uid(),
  desfeito_em   timestamptz NOT NULL DEFAULT now(),
  motivo        text
);

-- -------------------------------------------------------------------------------------
-- 3. RLS e grants: leitura para os 3 papéis; escrita só pelas funções abaixo.
-- -------------------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['conc_lotes', 'conc_estabelecimentos', 'conc_shift_vendas', 'conc_cielo_transacoes',
                           'conc_cielo_recebiveis', 'conc_origens', 'conc_vinculos', 'conc_vinculos_desfeitos'] LOOP
    EXECUTE format('ALTER TABLE financeiro.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON financeiro.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON financeiro.%I TO authenticated', t);
    EXECUTE format(
      'CREATE POLICY %I ON financeiro.%I FOR SELECT TO authenticated USING (financeiro.conc_tem_papel(ARRAY[''leitor'', ''operador'', ''admin'']))',
      t || ': leitura conciliador', t);
  END LOOP;
END
$$;

-- -------------------------------------------------------------------------------------
-- 4. Importação
-- -------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION financeiro.conc_iniciar_lote(
  p_tipo text, p_nome_arquivo text, p_hash text, p_inicio date, p_fim date,
  p_linhas_validas integer, p_erros jsonb, p_avisos jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  PERFORM financeiro.conc_exigir_operador();
  INSERT INTO financeiro.conc_lotes (tipo, nome_arquivo, hash_arquivo, periodo_inicio, periodo_fim, linhas_validas,
                                     linhas_erro, erros, avisos, importado_por)
  VALUES (p_tipo, p_nome_arquivo, p_hash, p_inicio, p_fim, p_linhas_validas,
          jsonb_array_length(coalesce(p_erros, '[]'::jsonb)), coalesce(p_erros, '[]'::jsonb),
          coalesce(p_avisos, '[]'::jsonb), auth.uid())
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;

-- Lote do tipo informado, ainda em andamento.
CREATE OR REPLACE FUNCTION financeiro.conc_exigir_lote(p_lote uuid, p_tipo text)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM financeiro.conc_lotes WHERE id = p_lote AND tipo = p_tipo AND status = 'em_andamento') THEN
    RAISE EXCEPTION 'Lote % inexistente, de outro tipo ou já finalizado.', p_lote USING ERRCODE = '22023';
  END IF;
END
$$;

-- Shift: chave = data | O.S. | unidade | pagamento | valor | ocorrência no arquivo. Registro existente não muda.
CREATE OR REPLACE FUNCTION financeiro.conc_importar_shift(p_lote uuid, p_linhas jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_novos integer;
  v_total integer;
BEGIN
  PERFORM financeiro.conc_exigir_operador();
  PERFORM financeiro.conc_exigir_lote(p_lote, 'shift_vendas');

  WITH _entrada AS (
    SELECT * FROM jsonb_to_recordset(p_linhas) AS x(
      linha integer, chave text, data_venda date, os text, descricao text, unidade text, pagamento text,
      modalidade text, bandeira text, parcelas integer, valor bigint)
  ), ins AS (
    INSERT INTO financeiro.conc_shift_vendas (chave, data_venda, os, descricao, unidade, pagamento, modalidade, bandeira,
                                              parcelas, valor, lote_id, linha)
    SELECT e.chave, e.data_venda, coalesce(e.os, ''), coalesce(e.descricao, ''), e.unidade, e.pagamento, e.modalidade,
           coalesce(e.bandeira, ''), coalesce(e.parcelas, 1), (e.valor::numeric / 100)::numeric(18,2), p_lote, e.linha
    FROM _entrada e
    ON CONFLICT (chave) DO NOTHING
    RETURNING id, chave
  ), origem AS (
    INSERT INTO financeiro.conc_origens (lote_id, tabela, registro_id, linha, resultado)
    SELECT p_lote, 'conc_shift_vendas', coalesce(i.id, s.id), e.linha, CASE WHEN i.id IS NULL THEN 'existente' ELSE 'novo' END
    FROM _entrada e
    LEFT JOIN ins i ON i.chave = e.chave
    LEFT JOIN financeiro.conc_shift_vendas s ON s.chave = e.chave
    ON CONFLICT DO NOTHING
    RETURNING resultado
  )
  SELECT count(*) FILTER (WHERE resultado = 'novo'), count(*) INTO v_novos, v_total FROM origem;

  RETURN jsonb_build_object('novos', v_novos, 'existentes', v_total - v_novos, 'atualizados', 0);
END
$$;

-- Vendas Cielo. Transação já existente (de outro arquivo de vendas ou dos recebíveis): completa os campos
-- vazios, atualiza status/evento se mudaram e marca divergência de valor entre fontes. Nunca troca a chave.
CREATE OR REPLACE FUNCTION financeiro.conc_importar_cielo_vendas(p_lote uuid, p_linhas jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  r record;
  t financeiro.conc_cielo_transacoes%ROWTYPE;
  v_valor numeric(18,2);
  v_res text;
  v_novos integer := 0;
  v_exist integer := 0;
  v_atual integer := 0;
BEGIN
  PERFORM financeiro.conc_exigir_operador();
  PERFORM financeiro.conc_exigir_lote(p_lote, 'cielo_vendas');

  FOR r IN
    SELECT * FROM jsonb_to_recordset(p_linhas) AS x(
      linha integer, chave_transacao text, estabelecimento text, cnpj text, data_venda date, hora_venda text,
      forma_pagamento text, modalidade text, bandeira text, parcelas integer, valor bigint, status_venda text, motivo text,
      canal text, captura text, maquina text, nsu text, autorizacao text, cartao text, pedido text, tid text, id_pix text,
      txid text, evento text)
  LOOP
    v_valor := (r.valor::numeric / 100)::numeric(18,2);
    SELECT * INTO t FROM financeiro.conc_cielo_transacoes WHERE chave = r.chave_transacao FOR UPDATE;
    IF NOT FOUND THEN
      INSERT INTO financeiro.conc_cielo_transacoes (
        chave, estabelecimento, cnpj, data_venda, hora_venda, forma_pagamento, modalidade, bandeira, parcelas, valor,
        status_venda, motivo, canal, captura, maquina, nsu, autorizacao, cartao, pedido, tid, id_pix, txid, evento,
        fonte_vendas, lote_id, linha)
      VALUES (
        r.chave_transacao, r.estabelecimento, nullif(r.cnpj, ''), r.data_venda, nullif(r.hora_venda, ''), coalesce(r.forma_pagamento, ''),
        r.modalidade, coalesce(r.bandeira, ''), coalesce(r.parcelas, 1), v_valor, r.status_venda, nullif(r.motivo, ''),
        nullif(r.canal, ''), nullif(r.captura, ''), nullif(r.maquina, ''), nullif(r.nsu, ''), nullif(r.autorizacao, ''),
        nullif(r.cartao, ''), nullif(r.pedido, ''), nullif(r.tid, ''), nullif(r.id_pix, ''), nullif(r.txid, ''), r.evento,
        true, p_lote, r.linha)
      RETURNING * INTO t;
      v_res := 'novo';
    ELSIF t.fonte_vendas
          AND t.status_venda IS NOT DISTINCT FROM r.status_venda
          AND t.evento IS NOT DISTINCT FROM coalesce(r.evento, t.evento) THEN
      v_res := 'existente';
    ELSE
      UPDATE financeiro.conc_cielo_transacoes SET
        fonte_vendas    = true,
        status_venda    = r.status_venda,
        motivo          = coalesce(nullif(r.motivo, ''), motivo),
        evento          = coalesce(r.evento, evento),
        cnpj            = coalesce(cnpj, nullif(r.cnpj, '')),
        hora_venda      = coalesce(hora_venda, nullif(r.hora_venda, '')),
        canal           = coalesce(canal, nullif(r.canal, '')),
        captura         = coalesce(captura, nullif(r.captura, '')),
        maquina         = coalesce(maquina, nullif(r.maquina, '')),
        cartao          = coalesce(cartao, nullif(r.cartao, '')),
        pedido          = coalesce(pedido, nullif(r.pedido, '')),
        tid             = coalesce(tid, nullif(r.tid, '')),
        txid            = coalesce(txid, nullif(r.txid, '')),
        divergencia_origem = CASE WHEN valor <> v_valor
          THEN 'valor no relatório de vendas (' || v_valor || ') difere do valor nos recebíveis (' || valor || ')'
          ELSE divergencia_origem END,
        atualizado_em   = now()
      WHERE id = t.id;
      v_res := 'atualizado';
    END IF;

    INSERT INTO financeiro.conc_origens (lote_id, tabela, registro_id, linha, resultado)
    VALUES (p_lote, 'conc_cielo_transacoes', t.id, r.linha, v_res)
    ON CONFLICT DO NOTHING;
    IF v_res = 'novo' THEN v_novos := v_novos + 1;
    ELSIF v_res = 'atualizado' THEN v_atual := v_atual + 1;
    ELSE v_exist := v_exist + 1; END IF;
  END LOOP;

  RETURN jsonb_build_object('novos', v_novos, 'existentes', v_exist, 'atualizados', v_atual);
END
$$;

-- Recebíveis Cielo. Lançamento de venda: cria a transação (se ainda não existir) e liga a ela.
-- Lançamento existente: atualiza situação, status, data de pagamento e valores se mudaram (previsto → pago).
CREATE OR REPLACE FUNCTION financeiro.conc_importar_recebiveis(p_lote uuid, p_linhas jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  r record;
  t_id uuid;
  t financeiro.conc_cielo_transacoes%ROWTYPE;
  rc financeiro.conc_cielo_recebiveis%ROWTYPE;
  v_bruto numeric(18,2);
  v_taxa numeric(18,2);
  v_liq numeric(18,2);
  v_total numeric(18,2);
  v_valor_t numeric(18,2);
  v_res text;
  v_novos integer := 0;
  v_exist integer := 0;
  v_atual integer := 0;
BEGIN
  PERFORM financeiro.conc_exigir_operador();
  PERFORM financeiro.conc_exigir_lote(p_lote, 'cielo_recebiveis');

  FOR r IN
    SELECT * FROM jsonb_to_recordset(p_linhas) AS x(
      linha integer, chave text, chave_transacao text, estabelecimento text, data_pagamento date, data_lancamento date,
      data_prevista date, tipo_lancamento text, forma_pagamento text, modalidade text, bandeira text, bruto bigint,
      taxa bigint, liquido bigint, status_pagamento text, situacao text, data_venda date, hora_venda text,
      autorizacao text, nsu text, codigo_venda text, tid text, id_pix text, txid text, id_pagamento_pix text,
      cartao text, numero_parcela integer, total_parcelas integer, valor_total_transacao bigint, maquina text,
      lote_cielo text, chave_ur text, banco text, agencia text, conta text, eh_ajuste boolean, evento text)
  LOOP
    v_bruto := (r.bruto::numeric / 100)::numeric(18,2);
    v_taxa  := (r.taxa::numeric / 100)::numeric(18,2);
    v_liq   := (r.liquido::numeric / 100)::numeric(18,2);
    v_total := (r.valor_total_transacao::numeric / 100)::numeric(18,2);
    t_id := NULL;

    IF r.chave_transacao IS NOT NULL AND r.data_venda IS NOT NULL THEN
      v_valor_t := coalesce(v_total, v_bruto);
      SELECT * INTO t FROM financeiro.conc_cielo_transacoes WHERE chave = r.chave_transacao FOR UPDATE;
      IF NOT FOUND THEN
        INSERT INTO financeiro.conc_cielo_transacoes (
          chave, estabelecimento, data_venda, hora_venda, forma_pagamento, modalidade, bandeira, parcelas, valor,
          maquina, nsu, autorizacao, codigo_venda, cartao, tid, id_pix, txid, evento, fonte_recebiveis, lote_id, linha)
        VALUES (
          r.chave_transacao, r.estabelecimento, r.data_venda, nullif(r.hora_venda, ''), coalesce(r.forma_pagamento, ''),
          r.modalidade, coalesce(r.bandeira, ''), coalesce(r.total_parcelas, 1), v_valor_t, nullif(r.maquina, ''),
          nullif(r.nsu, ''), nullif(r.autorizacao, ''), nullif(r.codigo_venda, ''), nullif(r.cartao, ''),
          nullif(r.tid, ''), nullif(r.id_pix, ''), nullif(r.txid, ''), r.evento, true, p_lote, r.linha)
        RETURNING id INTO t_id;
      ELSE
        t_id := t.id;
        UPDATE financeiro.conc_cielo_transacoes SET
          fonte_recebiveis = true,
          codigo_venda     = coalesce(codigo_venda, nullif(r.codigo_venda, '')),
          maquina          = coalesce(maquina, nullif(r.maquina, '')),
          evento           = coalesce(evento, r.evento),
          divergencia_origem = CASE WHEN fonte_vendas AND valor <> v_valor_t
            THEN 'valor nos recebíveis (' || v_valor_t || ') difere do valor no relatório de vendas (' || valor || ')'
            ELSE divergencia_origem END,
          atualizado_em    = now()
        WHERE id = t.id
          AND (NOT fonte_recebiveis OR codigo_venda IS NULL OR (r.evento IS NOT NULL AND evento IS NULL)
               OR (fonte_vendas AND valor <> v_valor_t AND divergencia_origem IS NULL));
      END IF;
    END IF;

    SELECT * INTO rc FROM financeiro.conc_cielo_recebiveis WHERE chave = r.chave FOR UPDATE;
    IF NOT FOUND THEN
      INSERT INTO financeiro.conc_cielo_recebiveis (
        chave, transacao_id, estabelecimento, data_pagamento, data_lancamento, data_prevista, tipo_lancamento,
        forma_pagamento, modalidade, bandeira, bruto, taxa, liquido, status_pagamento, situacao, numero_parcela,
        total_parcelas, valor_total_transacao, data_venda, hora_venda, autorizacao, nsu, codigo_venda, tid, id_pix,
        txid, id_pagamento_pix, cartao, maquina, lote_cielo, chave_ur, banco, agencia, conta, eh_ajuste, evento,
        lote_id, linha)
      VALUES (
        r.chave, t_id, r.estabelecimento, r.data_pagamento, r.data_lancamento, r.data_prevista, r.tipo_lancamento,
        coalesce(r.forma_pagamento, ''), r.modalidade, coalesce(r.bandeira, ''), v_bruto, v_taxa, v_liq,
        r.status_pagamento, r.situacao, r.numero_parcela, r.total_parcelas, v_total, r.data_venda,
        nullif(r.hora_venda, ''), nullif(r.autorizacao, ''), nullif(r.nsu, ''), nullif(r.codigo_venda, ''),
        nullif(r.tid, ''), nullif(r.id_pix, ''), nullif(r.txid, ''), nullif(r.id_pagamento_pix, ''),
        nullif(r.cartao, ''), nullif(r.maquina, ''), nullif(r.lote_cielo, ''), nullif(r.chave_ur, ''),
        nullif(r.banco, ''), nullif(r.agencia, ''), nullif(r.conta, ''), coalesce(r.eh_ajuste, false), r.evento,
        p_lote, r.linha)
      RETURNING * INTO rc;
      v_res := 'novo';
    ELSIF rc.situacao IS NOT DISTINCT FROM r.situacao
          AND rc.status_pagamento IS NOT DISTINCT FROM r.status_pagamento
          AND rc.data_pagamento IS NOT DISTINCT FROM r.data_pagamento
          AND rc.data_prevista IS NOT DISTINCT FROM r.data_prevista
          AND rc.bruto = v_bruto AND rc.taxa = v_taxa AND rc.liquido = v_liq
          AND (rc.transacao_id IS NOT NULL OR t_id IS NULL) THEN
      v_res := 'existente';
    ELSE
      -- Um lançamento já liquidado não volta a previsto por causa de um arquivo mais antigo.
      IF rc.situacao = 'liquidado' AND r.situacao = 'previsto' THEN
        v_res := 'existente';
        UPDATE financeiro.conc_cielo_recebiveis SET transacao_id = coalesce(transacao_id, t_id) WHERE id = rc.id;
      ELSE
        UPDATE financeiro.conc_cielo_recebiveis SET
          situacao         = r.situacao,
          status_pagamento = r.status_pagamento,
          data_pagamento   = r.data_pagamento,
          data_prevista    = coalesce(r.data_prevista, data_prevista),
          bruto            = v_bruto,
          taxa             = v_taxa,
          liquido          = v_liq,
          transacao_id     = coalesce(transacao_id, t_id),
          lote_atualizacao = p_lote,
          atualizado_em    = now()
        WHERE id = rc.id;
        v_res := 'atualizado';
      END IF;
    END IF;

    INSERT INTO financeiro.conc_origens (lote_id, tabela, registro_id, linha, resultado)
    VALUES (p_lote, 'conc_cielo_recebiveis', rc.id, r.linha, v_res)
    ON CONFLICT DO NOTHING;
    IF v_res = 'novo' THEN v_novos := v_novos + 1;
    ELSIF v_res = 'atualizado' THEN v_atual := v_atual + 1;
    ELSE v_exist := v_exist + 1; END IF;
  END LOOP;

  RETURN jsonb_build_object('novos', v_novos, 'existentes', v_exist, 'atualizados', v_atual);
END
$$;

-- Fecha o lote: confere no banco quantas linhas foram registradas contra as linhas válidas enviadas.
CREATE OR REPLACE FUNCTION financeiro.conc_finalizar_lote(p_lote uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  l financeiro.conc_lotes%ROWTYPE;
  v_novos integer;
  v_exist integer;
  v_atual integer;
BEGIN
  PERFORM financeiro.conc_exigir_operador();
  SELECT * INTO l FROM financeiro.conc_lotes WHERE id = p_lote FOR UPDATE;
  IF NOT FOUND OR l.status <> 'em_andamento' THEN
    RAISE EXCEPTION 'Lote % inexistente ou já finalizado.', p_lote USING ERRCODE = '22023';
  END IF;
  SELECT count(*) FILTER (WHERE resultado = 'novo'), count(*) FILTER (WHERE resultado = 'existente'),
         count(*) FILTER (WHERE resultado = 'atualizado')
    INTO v_novos, v_exist, v_atual
  FROM financeiro.conc_origens WHERE lote_id = p_lote;

  UPDATE financeiro.conc_lotes SET
    novos = v_novos, existentes = v_exist, atualizados = v_atual,
    status = CASE WHEN v_novos + v_exist + v_atual = l.linhas_validas THEN 'concluido' ELSE 'incompleto' END,
    concluido_em = now()
  WHERE id = p_lote
  RETURNING * INTO l;

  RETURN jsonb_build_object('status', l.status, 'linhas_validas', l.linhas_validas, 'novos', v_novos,
                            'existentes', v_exist, 'atualizados', v_atual);
END
$$;

-- -------------------------------------------------------------------------------------
-- 5. Vínculos e cadastro de estabelecimentos
-- -------------------------------------------------------------------------------------

-- Propostas do motor (src/lib/conciliacao/motor.ts). Registro já vinculado é ignorado, nunca sobrescrito.
CREATE OR REPLACE FUNCTION financeiro.conc_gravar_vinculos(p_vinculos jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_enviados integer := jsonb_array_length(coalesce(p_vinculos, '[]'::jsonb));
  v_gravados integer;
BEGIN
  PERFORM financeiro.conc_exigir_operador();
  WITH ins AS (
    INSERT INTO financeiro.conc_vinculos (shift_id, transacao_id, status, origem, criterio, diferencas, criado_por)
    SELECT x.shift_id, x.transacao_id, x.status, 'automatico', x.criterio, coalesce(x.diferencas, '[]'::jsonb), auth.uid()
    FROM jsonb_to_recordset(p_vinculos) AS x(shift_id uuid, transacao_id uuid, status text, criterio text, diferencas jsonb)
    JOIN financeiro.conc_shift_vendas s ON s.id = x.shift_id
    JOIN financeiro.conc_cielo_transacoes t ON t.id = x.transacao_id
    WHERE x.status IN ('conciliada', 'divergente')
      AND t.evento IS NULL
      AND (t.status_venda IS NULL OR t.status_venda = 'Aprovada')
    ON CONFLICT DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO v_gravados FROM ins;
  RETURN jsonb_build_object('enviados', v_enviados, 'gravados', v_gravados, 'ignorados', v_enviados - v_gravados);
END
$$;

CREATE OR REPLACE FUNCTION financeiro.conc_vincular_manual(p_shift uuid, p_transacao uuid, p_observacao text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  PERFORM financeiro.conc_exigir_operador();
  IF coalesce(btrim(p_observacao), '') = '' THEN
    RAISE EXCEPTION 'Informe o motivo do vínculo manual.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO financeiro.conc_vinculos (shift_id, transacao_id, status, origem, criterio, criado_por, confirmado_por, confirmado_em)
  VALUES (p_shift, p_transacao, 'conciliada', 'manual', 'manual: ' || btrim(p_observacao), auth.uid(), auth.uid(), now())
  RETURNING id INTO v_id;
  RETURN v_id;
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'A venda do Shift ou a transação Cielo já tem vínculo. Desfaça o vínculo atual antes.' USING ERRCODE = '23505';
END
$$;

-- Divergência conferida e aceita: passa a conciliada, com quem confirmou.
CREATE OR REPLACE FUNCTION financeiro.conc_confirmar_vinculo(p_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM financeiro.conc_exigir_operador();
  UPDATE financeiro.conc_vinculos SET status = 'conciliada', confirmado_por = auth.uid(), confirmado_em = now()
  WHERE id = p_id AND status = 'divergente';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Vínculo % inexistente ou não está divergente.', p_id USING ERRCODE = '22023';
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION financeiro.conc_desfazer_vinculo(p_id uuid, p_motivo text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM financeiro.conc_exigir_operador();
  WITH apagado AS (
    DELETE FROM financeiro.conc_vinculos WHERE id = p_id RETURNING *
  )
  INSERT INTO financeiro.conc_vinculos_desfeitos (id, shift_id, transacao_id, status, origem, criterio, diferencas,
                                                  criado_por, criado_em, desfeito_por, motivo)
  SELECT id, shift_id, transacao_id, status, origem, criterio, diferencas, criado_por, criado_em, auth.uid(), p_motivo
  FROM apagado;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Vínculo % inexistente.', p_id USING ERRCODE = '22023';
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION financeiro.conc_salvar_estabelecimento(
  p_estabelecimento text, p_maquina text, p_unidade text, p_confirmado boolean, p_observacao text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  PERFORM financeiro.conc_exigir_operador();
  INSERT INTO financeiro.conc_estabelecimentos (estabelecimento, maquina, unidade_shift, confirmado, observacao, atualizado_por)
  VALUES (btrim(p_estabelecimento), coalesce(btrim(p_maquina), ''), btrim(p_unidade), coalesce(p_confirmado, false),
          nullif(btrim(p_observacao), ''), auth.uid())
  ON CONFLICT (estabelecimento, maquina) DO UPDATE SET
    unidade_shift  = EXCLUDED.unidade_shift,
    confirmado     = EXCLUDED.confirmado,
    observacao     = EXCLUDED.observacao,
    atualizado_por = EXCLUDED.atualizado_por,
    atualizado_em  = now()
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;

CREATE OR REPLACE FUNCTION financeiro.conc_remover_estabelecimento(p_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM financeiro.conc_exigir_operador();
  DELETE FROM financeiro.conc_estabelecimentos WHERE id = p_id;
END
$$;

-- -------------------------------------------------------------------------------------
-- 6. Views (security_invoker: valem as policies de quem consulta)
-- -------------------------------------------------------------------------------------

-- Recebimento por transação: cada parcela conta uma vez; recebida só com todas as parcelas liquidadas.
CREATE VIEW financeiro.conc_v_recebimento_transacao WITH (security_invoker = true) AS
WITH parcelas AS (
  SELECT r.transacao_id, coalesce(r.numero_parcela, 1) AS parcela,
         bool_or(r.situacao = 'liquidado') AS liquidada,
         sum(r.bruto)   FILTER (WHERE r.situacao = 'liquidado') AS bruto_liq,
         sum(r.taxa)    FILTER (WHERE r.situacao = 'liquidado') AS taxa_liq,
         sum(r.liquido) FILTER (WHERE r.situacao = 'liquidado') AS liquido_liq,
         max(r.data_pagamento) FILTER (WHERE r.situacao = 'liquidado') AS pago_em,
         sum(r.bruto)   FILTER (WHERE r.situacao = 'previsto') AS bruto_prev,
         min(r.data_prevista) FILTER (WHERE r.situacao = 'previsto') AS prevista_para
  FROM financeiro.conc_cielo_recebiveis r
  WHERE r.transacao_id IS NOT NULL AND NOT r.eh_ajuste AND r.evento IS NULL
  GROUP BY r.transacao_id, coalesce(r.numero_parcela, 1)
)
SELECT
  t.id AS transacao_id,
  t.parcelas AS total_parcelas,
  count(p.parcela) FILTER (WHERE p.liquidada) AS parcelas_liquidadas,
  count(p.parcela) FILTER (WHERE NOT p.liquidada) AS parcelas_previstas,
  coalesce(sum(p.bruto_liq), 0)::numeric(18,2)   AS bruto_liquidado,
  coalesce(sum(p.taxa_liq), 0)::numeric(18,2)    AS taxa_liquidada,
  coalesce(sum(p.liquido_liq), 0)::numeric(18,2) AS liquido_liquidado,
  coalesce(sum(p.bruto_prev) FILTER (WHERE NOT p.liquidada), 0)::numeric(18,2) AS bruto_previsto,
  max(p.pago_em) AS ultima_liquidacao,
  min(p.prevista_para) FILTER (WHERE NOT p.liquidada) AS proxima_previsao,
  CASE
    WHEN count(p.parcela) FILTER (WHERE p.liquidada) >= t.parcelas THEN 'recebida'
    WHEN count(p.parcela) FILTER (WHERE p.liquidada) > 0 THEN 'parcial'
    WHEN count(p.parcela) > 0 THEN 'prevista'
    ELSE 'sem_recebivel'
  END AS status_recebimento
FROM financeiro.conc_cielo_transacoes t
LEFT JOIN parcelas p ON p.transacao_id = t.id
GROUP BY t.id, t.parcelas;

CREATE VIEW financeiro.conc_v_transacoes WITH (security_invoker = true) AS
SELECT t.*, v.id AS vinculo_id, v.status AS status_conciliacao, v.origem AS origem_vinculo, v.shift_id,
       rt.parcelas_liquidadas, rt.parcelas_previstas, rt.bruto_liquidado, rt.taxa_liquidada, rt.liquido_liquidado,
       rt.bruto_previsto, rt.ultima_liquidacao, rt.proxima_previsao, rt.status_recebimento
FROM financeiro.conc_cielo_transacoes t
LEFT JOIN financeiro.conc_vinculos v ON v.transacao_id = t.id
LEFT JOIN financeiro.conc_v_recebimento_transacao rt ON rt.transacao_id = t.id;

CREATE VIEW financeiro.conc_v_shift WITH (security_invoker = true) AS
SELECT s.*, v.id AS vinculo_id, v.status AS status_conciliacao, v.origem AS origem_vinculo, v.criterio,
       v.diferencas, v.transacao_id, t.estabelecimento, t.maquina, t.nsu, t.autorizacao, t.id_pix,
       rt.status_recebimento
FROM financeiro.conc_shift_vendas s
LEFT JOIN financeiro.conc_vinculos v ON v.shift_id = s.id
LEFT JOIN financeiro.conc_cielo_transacoes t ON t.id = v.transacao_id
LEFT JOIN financeiro.conc_v_recebimento_transacao rt ON rt.transacao_id = v.transacao_id;

-- Orientação para a baixa manual no ERP: só vendas conciliadas, com o andamento do recebimento.
CREATE VIEW financeiro.conc_v_baixa_erp WITH (security_invoker = true) AS
SELECT s.id AS shift_id, s.data_venda, s.os, s.unidade, s.pagamento, s.valor AS valor_shift,
       t.id AS transacao_id, t.estabelecimento, t.nsu, t.autorizacao, t.id_pix, t.parcelas AS total_parcelas,
       rt.parcelas_liquidadas, rt.bruto_liquidado, rt.taxa_liquidada, rt.liquido_liquidado, rt.bruto_previsto,
       rt.ultima_liquidacao, rt.proxima_previsao, rt.status_recebimento, v.origem AS origem_vinculo
FROM financeiro.conc_vinculos v
JOIN financeiro.conc_shift_vendas s ON s.id = v.shift_id
JOIN financeiro.conc_cielo_transacoes t ON t.id = v.transacao_id
JOIN financeiro.conc_v_recebimento_transacao rt ON rt.transacao_id = t.id
WHERE v.status = 'conciliada';

-- Estabelecimentos e máquinas que aparecem nos arquivos, com o vínculo cadastrado (se houver).
CREATE VIEW financeiro.conc_v_estabelecimentos_vistos WITH (security_invoker = true) AS
SELECT t.estabelecimento, coalesce(t.maquina, '') AS maquina, max(t.cnpj) AS cnpj, count(*) AS transacoes,
       min(t.data_venda) AS primeira_venda, max(t.data_venda) AS ultima_venda
FROM financeiro.conc_cielo_transacoes t
GROUP BY t.estabelecimento, coalesce(t.maquina, '');

-- Unidades como vêm no Shift (texto), para o cadastro de vínculos.
CREATE VIEW financeiro.conc_v_unidades_shift WITH (security_invoker = true) AS
SELECT s.unidade, count(*) AS vendas, max(s.data_venda) AS ultima_venda
FROM financeiro.conc_shift_vendas s
GROUP BY s.unidade;

REVOKE ALL ON financeiro.conc_v_recebimento_transacao, financeiro.conc_v_transacoes, financeiro.conc_v_shift,
              financeiro.conc_v_baixa_erp, financeiro.conc_v_estabelecimentos_vistos, financeiro.conc_v_unidades_shift
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON financeiro.conc_v_recebimento_transacao, financeiro.conc_v_transacoes, financeiro.conc_v_shift,
                financeiro.conc_v_baixa_erp, financeiro.conc_v_estabelecimentos_vistos, financeiro.conc_v_unidades_shift
  TO authenticated;

-- -------------------------------------------------------------------------------------
-- 7. Execução das funções: só authenticated (a checagem de papel fica dentro de cada uma).
-- -------------------------------------------------------------------------------------
DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'financeiro' AND p.proname LIKE 'conc\_%'
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END
$$;

COMMIT;
