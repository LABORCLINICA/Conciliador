-- Conciliador: "Numero DOC TED" do Shift, vínculo agrupado (várias linhas do Shift → uma venda Cielo)
-- e de-para com mais de uma unidade do Shift por estabelecimento Cielo.
--
-- Motivo (amostras reais de 19/11/2026, ver docs/AMOSTRAS.md):
--   * a exportação nova do Shift traz "Numero DOC TED", que no cartão coincide com o código de autorização
--     Cielo; uma venda Cielo pode quitar várias linhas do Shift (ex.: R$ 25,50 + R$ 89,50 = R$ 115,00);
--   * a mesma máquina Cielo atende mais de uma unidade do Shift (ex.: Call Center), então o de-para
--     EC/máquina → unidade precisa aceitar mais de uma unidade confirmada.
--
-- Mudanças:
--   1. conc_shift_vendas.doc_ted (texto como veio; null = arquivo sem a coluna).
--   2. conc_importar_shift grava o DOC e, na reimportação, só complementa um registro sem DOC quando a
--      identidade da linha é confirmada (doc_confirmavel); DOC diferente já gravado não é sobrescrito.
--   3. conc_vinculos.grupo_id; transacao_id deixa de ser único: só um vínculo avulso por transação
--      (índice parcial) e, se agrupado, todas as linhas no mesmo grupo (trigger). shift_id segue único.
--   4. conc_gravar_vinculos grava um grupo inteiro ou nada, conferindo a soma; confirmar e desfazer agem
--      no grupo inteiro.
--   5. conc_estabelecimentos: único por (EC, máquina, unidade); salvar com p_id para editar.
--   6. Views: conc_v_transacoes com uma linha por transação (lista das linhas do Shift); conc_v_shift com
--      doc_ted e o grupo; conc_v_baixa_erp com uma linha por linha do Shift e a liquidação só na 1ª linha
--      do grupo (não replica o valor recebido).
--
-- Compatível com o app anterior: o payload antigo (sem doc_ted/grupo) continua aceito.
--
-- ROLLBACK (só se nenhum vínculo agrupado e nenhum EC com mais de uma unidade tiverem sido gravados):
--   DROP VIEW IF EXISTS financeiro.conc_v_baixa_erp, financeiro.conc_v_shift, financeiro.conc_v_transacoes;
--   -- recriar as 3 views e as funções conc_importar_shift, conc_gravar_vinculos, conc_confirmar_vinculo,
--   -- conc_desfazer_vinculo e conc_salvar_estabelecimento como em 20261202150000_conciliador_base.sql;
--   DROP TRIGGER IF EXISTS conc_vinculos_grupo ON financeiro.conc_vinculos;
--   DROP FUNCTION IF EXISTS financeiro.conc_vinculos_checar_grupo();
--   DROP INDEX IF EXISTS financeiro.conc_vinculos_transacao_avulso, financeiro.conc_vinculos_transacao_idx;
--   ALTER TABLE financeiro.conc_vinculos ADD CONSTRAINT conc_vinculos_transacao_id_key UNIQUE (transacao_id);
--   ALTER TABLE financeiro.conc_vinculos DROP COLUMN grupo_id;
--   ALTER TABLE financeiro.conc_vinculos_desfeitos DROP COLUMN grupo_id;
--   ALTER TABLE financeiro.conc_estabelecimentos DROP CONSTRAINT conc_estabelecimentos_ec_maquina_unidade_key;
--   ALTER TABLE financeiro.conc_estabelecimentos ADD CONSTRAINT conc_estabelecimentos_estabelecimento_maquina_key UNIQUE (estabelecimento, maquina);
--   ALTER TABLE financeiro.conc_shift_vendas DROP COLUMN doc_ted;

-- 1. DOC TED --------------------------------------------------------------------------------------------
ALTER TABLE financeiro.conc_shift_vendas ADD COLUMN doc_ted text;

-- 2. Importação do Shift -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION financeiro.conc_importar_shift(p_lote uuid, p_linhas jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  r record;
  s financeiro.conc_shift_vendas%ROWTYPE;
  v_res text;
  v_novos integer := 0;
  v_exist integer := 0;
  v_atual integer := 0;
  v_conflitos integer := 0;
BEGIN
  PERFORM financeiro.conc_exigir_operador();
  PERFORM financeiro.conc_exigir_lote(p_lote, 'shift_vendas');

  FOR r IN
    SELECT * FROM jsonb_to_recordset(p_linhas) AS x(
      linha integer, chave text, data_venda date, os text, descricao text, unidade text, pagamento text,
      modalidade text, bandeira text, parcelas integer, valor bigint, doc_ted text, doc_confirmavel boolean)
  LOOP
    SELECT * INTO s FROM financeiro.conc_shift_vendas WHERE chave = r.chave FOR UPDATE;
    IF NOT FOUND THEN
      INSERT INTO financeiro.conc_shift_vendas (chave, data_venda, os, descricao, unidade, pagamento, modalidade, bandeira,
                                                parcelas, valor, doc_ted, lote_id, linha)
      VALUES (r.chave, r.data_venda, coalesce(r.os, ''), coalesce(r.descricao, ''), r.unidade, r.pagamento, r.modalidade,
              coalesce(r.bandeira, ''), coalesce(r.parcelas, 1), (r.valor::numeric / 100)::numeric(18,2), r.doc_ted,
              p_lote, r.linha)
      RETURNING * INTO s;
      v_res := 'novo';
    ELSIF s.doc_ted IS NULL AND r.doc_ted IS NOT NULL AND coalesce(r.doc_confirmavel, false) THEN
      -- Registro do leiaute antigo: complementa o DOC (vínculos não mudam).
      UPDATE financeiro.conc_shift_vendas SET doc_ted = r.doc_ted WHERE id = s.id;
      v_res := 'atualizado';
    ELSE
      IF s.doc_ted IS NOT NULL AND r.doc_ted IS NOT NULL AND s.doc_ted IS DISTINCT FROM r.doc_ted THEN
        v_conflitos := v_conflitos + 1;  -- DOC já gravado é preservado
      END IF;
      v_res := 'existente';
    END IF;

    INSERT INTO financeiro.conc_origens (lote_id, tabela, registro_id, linha, resultado)
    VALUES (p_lote, 'conc_shift_vendas', s.id, r.linha, v_res)
    ON CONFLICT DO NOTHING;
    IF v_res = 'novo' THEN v_novos := v_novos + 1;
    ELSIF v_res = 'atualizado' THEN v_atual := v_atual + 1;
    ELSE v_exist := v_exist + 1; END IF;
  END LOOP;

  RETURN jsonb_build_object('novos', v_novos, 'existentes', v_exist, 'atualizados', v_atual, 'doc_conflitos', v_conflitos);
END
$$;

-- 3. Vínculo agrupado -----------------------------------------------------------------------------------
ALTER TABLE financeiro.conc_vinculos ADD COLUMN grupo_id uuid;
ALTER TABLE financeiro.conc_vinculos_desfeitos ADD COLUMN grupo_id uuid;
ALTER TABLE financeiro.conc_vinculos DROP CONSTRAINT conc_vinculos_transacao_id_key;
CREATE INDEX conc_vinculos_transacao_idx ON financeiro.conc_vinculos (transacao_id);
CREATE UNIQUE INDEX conc_vinculos_transacao_avulso ON financeiro.conc_vinculos (transacao_id) WHERE grupo_id IS NULL;
CREATE INDEX conc_vinculos_grupo_idx ON financeiro.conc_vinculos (grupo_id) WHERE grupo_id IS NOT NULL;

-- Uma transação tem um vínculo avulso OU um único grupo; um grupo aponta para uma única transação.
CREATE OR REPLACE FUNCTION financeiro.conc_vinculos_checar_grupo()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  -- Serializa gravações concorrentes na mesma transação Cielo.
  PERFORM 1 FROM financeiro.conc_cielo_transacoes WHERE id = NEW.transacao_id FOR UPDATE;
  IF EXISTS (
    SELECT 1 FROM financeiro.conc_vinculos v
    WHERE v.transacao_id = NEW.transacao_id AND v.id <> NEW.id
      AND (NEW.grupo_id IS NULL OR v.grupo_id IS DISTINCT FROM NEW.grupo_id)
  ) THEN
    RAISE EXCEPTION 'A transação Cielo já tem vínculo.' USING ERRCODE = '23505';
  END IF;
  IF NEW.grupo_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM financeiro.conc_vinculos v
    WHERE v.grupo_id = NEW.grupo_id AND v.id <> NEW.id AND v.transacao_id <> NEW.transacao_id
  ) THEN
    RAISE EXCEPTION 'Um grupo de vínculos aponta para uma única transação Cielo.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER conc_vinculos_grupo
BEFORE INSERT OR UPDATE OF transacao_id, grupo_id ON financeiro.conc_vinculos
FOR EACH ROW EXECUTE FUNCTION financeiro.conc_vinculos_checar_grupo();

-- 4. Funções de vínculo ----------------------------------------------------------------------------------
-- Itens com o mesmo "grupo" (texto livre do app) e a mesma transação formam um grupo: grava todos ou
-- nenhum, e só se a soma das linhas do Shift for igual ao valor bruto da transação. Item sem grupo é avulso.
CREATE OR REPLACE FUNCTION financeiro.conc_gravar_vinculos(p_vinculos jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  g record;
  t financeiro.conc_cielo_transacoes%ROWTYPE;
  v_enviados integer := jsonb_array_length(coalesce(p_vinculos, '[]'::jsonb));
  v_gravados integer := 0;
  v_soma numeric(18,2);
  v_qtd_shift integer;
  v_grupo uuid;
BEGIN
  PERFORM financeiro.conc_exigir_operador();
  FOR g IN
    SELECT coalesce(x.grupo, x.shift_id::text) AS chave_grupo, x.grupo IS NOT NULL AS agrupado, x.transacao_id,
           array_agg(DISTINCT x.shift_id) AS shifts,
           CASE WHEN bool_or(x.status = 'divergente') THEN 'divergente' ELSE 'conciliada' END AS status,
           bool_and(x.status IN ('conciliada', 'divergente')) AS status_ok,
           min(x.criterio) AS criterio,
           coalesce(jsonb_agg(DISTINCT d.item) FILTER (WHERE d.item IS NOT NULL), '[]'::jsonb) AS diferencas
    FROM jsonb_to_recordset(p_vinculos) AS x(shift_id uuid, transacao_id uuid, status text, criterio text, diferencas jsonb, grupo text)
    LEFT JOIN LATERAL jsonb_array_elements(coalesce(x.diferencas, '[]'::jsonb)) AS d(item) ON true
    GROUP BY 1, 2, 3
  LOOP
    CONTINUE WHEN NOT g.status_ok;
    SELECT * INTO t FROM financeiro.conc_cielo_transacoes WHERE id = g.transacao_id FOR UPDATE;
    CONTINUE WHEN NOT FOUND OR t.evento IS NOT NULL OR (t.status_venda IS NOT NULL AND t.status_venda <> 'Aprovada');
    -- Conflito com vínculo existente (transação ou qualquer linha do grupo): nada é gravado.
    CONTINUE WHEN EXISTS (SELECT 1 FROM financeiro.conc_vinculos v WHERE v.transacao_id = g.transacao_id OR v.shift_id = ANY (g.shifts));
    SELECT count(*), sum(s.valor) INTO v_qtd_shift, v_soma FROM financeiro.conc_shift_vendas s WHERE s.id = ANY (g.shifts);
    CONTINUE WHEN v_qtd_shift <> cardinality(g.shifts);
    IF g.agrupado AND cardinality(g.shifts) > 1 THEN
      CONTINUE WHEN v_soma IS DISTINCT FROM t.valor;
      v_grupo := gen_random_uuid();
    ELSE
      CONTINUE WHEN cardinality(g.shifts) <> 1;
      v_grupo := NULL;
    END IF;
    INSERT INTO financeiro.conc_vinculos (shift_id, transacao_id, status, origem, criterio, diferencas, criado_por, grupo_id)
    SELECT sid, g.transacao_id, g.status, 'automatico', g.criterio, g.diferencas, auth.uid(), v_grupo
    FROM unnest(g.shifts) AS sid;
    v_gravados := v_gravados + cardinality(g.shifts);
  END LOOP;
  RETURN jsonb_build_object('enviados', v_enviados, 'gravados', v_gravados, 'ignorados', v_enviados - v_gravados);
END
$$;

CREATE OR REPLACE FUNCTION financeiro.conc_confirmar_vinculo(p_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM financeiro.conc_exigir_operador();
  UPDATE financeiro.conc_vinculos v SET status = 'conciliada', confirmado_por = auth.uid(), confirmado_em = now()
  FROM financeiro.conc_vinculos alvo
  WHERE alvo.id = p_id AND alvo.status = 'divergente'
    AND (v.id = alvo.id OR (alvo.grupo_id IS NOT NULL AND v.grupo_id = alvo.grupo_id));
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
  -- Num grupo, desfaz todas as linhas: um grupo pela metade não fecharia com a venda Cielo.
  WITH alvo AS (
    SELECT id, grupo_id FROM financeiro.conc_vinculos WHERE id = p_id
  ), apagado AS (
    DELETE FROM financeiro.conc_vinculos v USING alvo
    WHERE v.id = alvo.id OR (alvo.grupo_id IS NOT NULL AND v.grupo_id = alvo.grupo_id)
    RETURNING v.*
  )
  INSERT INTO financeiro.conc_vinculos_desfeitos (id, shift_id, transacao_id, status, origem, criterio, diferencas,
                                                  criado_por, criado_em, desfeito_por, motivo, grupo_id)
  SELECT id, shift_id, transacao_id, status, origem, criterio, diferencas, criado_por, criado_em, auth.uid(), p_motivo, grupo_id
  FROM apagado;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Vínculo % inexistente.', p_id USING ERRCODE = '22023';
  END IF;
END
$$;

-- 5. De-para com várias unidades ------------------------------------------------------------------------
ALTER TABLE financeiro.conc_estabelecimentos DROP CONSTRAINT conc_estabelecimentos_estabelecimento_maquina_key;
ALTER TABLE financeiro.conc_estabelecimentos
  ADD CONSTRAINT conc_estabelecimentos_ec_maquina_unidade_key UNIQUE (estabelecimento, maquina, unidade_shift);

DROP FUNCTION financeiro.conc_salvar_estabelecimento(text, text, text, boolean, text);
CREATE FUNCTION financeiro.conc_salvar_estabelecimento(
  p_estabelecimento text, p_maquina text, p_unidade text, p_confirmado boolean, p_observacao text, p_id uuid DEFAULT NULL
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
  IF p_id IS NOT NULL THEN
    UPDATE financeiro.conc_estabelecimentos SET
      estabelecimento = btrim(p_estabelecimento), maquina = coalesce(btrim(p_maquina), ''), unidade_shift = btrim(p_unidade),
      confirmado = coalesce(p_confirmado, false), observacao = nullif(btrim(p_observacao), ''),
      atualizado_por = auth.uid(), atualizado_em = now()
    WHERE id = p_id
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      RAISE EXCEPTION 'Vínculo de estabelecimento % inexistente.', p_id USING ERRCODE = '22023';
    END IF;
    RETURN v_id;
  END IF;
  INSERT INTO financeiro.conc_estabelecimentos (estabelecimento, maquina, unidade_shift, confirmado, observacao, atualizado_por)
  VALUES (btrim(p_estabelecimento), coalesce(btrim(p_maquina), ''), btrim(p_unidade), coalesce(p_confirmado, false),
          nullif(btrim(p_observacao), ''), auth.uid())
  ON CONFLICT (estabelecimento, maquina, unidade_shift) DO UPDATE SET
    confirmado     = EXCLUDED.confirmado,
    observacao     = EXCLUDED.observacao,
    atualizado_por = EXCLUDED.atualizado_por,
    atualizado_em  = now()
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;
REVOKE ALL ON FUNCTION financeiro.conc_salvar_estabelecimento(text, text, text, boolean, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION financeiro.conc_salvar_estabelecimento(text, text, text, boolean, text, uuid) TO authenticated;

-- 6. Views ----------------------------------------------------------------------------------------------
DROP VIEW financeiro.conc_v_baixa_erp;
DROP VIEW financeiro.conc_v_shift;
DROP VIEW financeiro.conc_v_transacoes;

-- Uma linha por transação; vínculo agrupado aparece com a lista das linhas do Shift (shift_ids).
CREATE VIEW financeiro.conc_v_transacoes WITH (security_invoker = true) AS
SELECT t.*, g.vinculo_id, g.status AS status_conciliacao, g.origem AS origem_vinculo, g.shift_id,
       rt.parcelas_liquidadas, rt.parcelas_previstas, rt.bruto_liquidado, rt.taxa_liquidada, rt.liquido_liquidado,
       rt.bruto_previsto, rt.ultima_liquidacao, rt.proxima_previsao, rt.status_recebimento,
       g.grupo_id, coalesce(g.shift_ids, '{}'::uuid[]) AS shift_ids
FROM financeiro.conc_cielo_transacoes t
LEFT JOIN LATERAL (
  SELECT (array_agg(v.id ORDER BY s.linha, v.id))[1] AS vinculo_id,
         max(v.status) AS status, max(v.origem) AS origem,
         (array_agg(v.shift_id ORDER BY s.linha, v.id))[1] AS shift_id,
         max(v.grupo_id::text)::uuid AS grupo_id,
         array_agg(v.shift_id ORDER BY s.linha, v.id) AS shift_ids
  FROM financeiro.conc_vinculos v
  JOIN financeiro.conc_shift_vendas s ON s.id = v.shift_id
  WHERE v.transacao_id = t.id
  HAVING count(*) > 0
) g ON true
LEFT JOIN financeiro.conc_v_recebimento_transacao rt ON rt.transacao_id = t.id;

CREATE VIEW financeiro.conc_v_shift WITH (security_invoker = true) AS
SELECT s.*, v.id AS vinculo_id, v.status AS status_conciliacao, v.origem AS origem_vinculo, v.criterio,
       v.diferencas, v.transacao_id, t.estabelecimento, t.maquina, t.nsu, t.autorizacao, t.id_pix,
       rt.status_recebimento, v.grupo_id, g.linhas AS grupo_linhas, g.valor AS grupo_valor, t.valor AS valor_cielo
FROM financeiro.conc_shift_vendas s
LEFT JOIN financeiro.conc_vinculos v ON v.shift_id = s.id
LEFT JOIN financeiro.conc_cielo_transacoes t ON t.id = v.transacao_id
LEFT JOIN financeiro.conc_v_recebimento_transacao rt ON rt.transacao_id = v.transacao_id
LEFT JOIN LATERAL (
  SELECT count(*)::integer AS linhas, sum(s2.valor)::numeric(18,2) AS valor
  FROM financeiro.conc_vinculos v2 JOIN financeiro.conc_shift_vendas s2 ON s2.id = v2.shift_id
  WHERE v.grupo_id IS NOT NULL AND v2.grupo_id = v.grupo_id
  HAVING count(*) > 0
) g ON true;

-- Baixa manual no ERP: uma linha por linha do Shift conciliada (cada uma é baixada uma vez). Num grupo,
-- os valores de liquidação da transação aparecem só na 1ª linha (grupo_ordem = 1), para não replicar.
CREATE VIEW financeiro.conc_v_baixa_erp WITH (security_invoker = true) AS
WITH base AS (
  SELECT v.*, s.linha AS linha_shift,
         row_number() OVER (PARTITION BY v.transacao_id ORDER BY s.linha, v.id) AS ordem,
         count(*) OVER (PARTITION BY v.transacao_id) AS linhas
  FROM financeiro.conc_vinculos v
  JOIN financeiro.conc_shift_vendas s ON s.id = v.shift_id
  WHERE v.status = 'conciliada'
)
SELECT s.id AS shift_id, s.data_venda, s.os, s.unidade, s.pagamento, s.valor AS valor_shift,
       t.id AS transacao_id, t.estabelecimento, t.nsu, t.autorizacao, t.id_pix, t.parcelas AS total_parcelas,
       rt.parcelas_liquidadas,
       CASE WHEN b.ordem = 1 THEN rt.bruto_liquidado END AS bruto_liquidado,
       CASE WHEN b.ordem = 1 THEN rt.taxa_liquidada END AS taxa_liquidada,
       CASE WHEN b.ordem = 1 THEN rt.liquido_liquidado END AS liquido_liquidado,
       CASE WHEN b.ordem = 1 THEN rt.bruto_previsto END AS bruto_previsto,
       rt.ultima_liquidacao, rt.proxima_previsao, rt.status_recebimento, b.origem AS origem_vinculo,
       b.grupo_id, b.ordem::integer AS grupo_ordem, b.linhas::integer AS grupo_linhas, s.doc_ted, t.valor AS valor_cielo
FROM base b
JOIN financeiro.conc_shift_vendas s ON s.id = b.shift_id
JOIN financeiro.conc_cielo_transacoes t ON t.id = b.transacao_id
JOIN financeiro.conc_v_recebimento_transacao rt ON rt.transacao_id = t.id;

REVOKE ALL ON financeiro.conc_v_transacoes, financeiro.conc_v_shift, financeiro.conc_v_baixa_erp FROM PUBLIC, anon, authenticated;
GRANT SELECT ON financeiro.conc_v_transacoes, financeiro.conc_v_shift, financeiro.conc_v_baixa_erp TO authenticated;

REVOKE ALL ON FUNCTION financeiro.conc_vinculos_checar_grupo() FROM PUBLIC, anon, authenticated;
