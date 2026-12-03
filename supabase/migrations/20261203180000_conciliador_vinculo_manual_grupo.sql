-- Conciliador: vínculo manual de várias linhas do Shift com uma única transação Cielo, criando ou
-- complementando o grupo de forma atômica.
--
-- Motivo: uma venda Cielo pode quitar várias O.S. com valores que não fecham em centavos (ex.: duas O.S.
-- num pagamento com desconto de R$ 0,50). O vínculo manual só aceitava uma linha por transação, gravava
-- sempre "conciliada" e não permitia incluir outra linha sem desfazer o vínculo existente.
--
-- Mudanças (só aditivas; o app anterior continua funcionando):
--   1. conc_vincular_manual_grupo(p_transacao, p_shifts, p_observacao): inclui as linhas informadas no
--      vínculo da transação (avulso ou grupo), ou cria um, numa única transação do banco:
--        - motivo obrigatório (como no vínculo manual atual) e papel de operador/admin;
--        - linha já vinculada a OUTRA transação → erro, nada é gravado;
--        - soma das linhas = bruto da Cielo (centavos) → conciliada; diferente → divergente, com a
--          diferença registrada em `diferencas`; valores do Shift e da Cielo não são alterados;
--        - todas as linhas do grupo passam a ter o mesmo grupo_id, status e diferencas.
--   2. conc_gravar_vinculos (automático) continua exigindo soma exata: não muda.
--
-- Aplicação (padrão do projeto, a partir de C:\Projetos\Financeiro):
--   supabase db query --linked -f <este arquivo>
--   supabase migration repair --status applied 20261203180000 --linked
--
-- ROLLBACK:
--   DROP FUNCTION IF EXISTS financeiro.conc_vincular_manual_grupo(uuid, uuid[], text);
--   DROP FUNCTION IF EXISTS financeiro.conc_brl(numeric);

CREATE OR REPLACE FUNCTION financeiro.conc_brl(p numeric)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE WHEN p < 0 THEN '-' ELSE '' END || 'R$ '
      || translate(to_char(abs(p), 'FM999,999,999,990.00'), ',.', '.,')
$$;

CREATE OR REPLACE FUNCTION financeiro.conc_vincular_manual_grupo(p_transacao uuid, p_shifts uuid[], p_observacao text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  t financeiro.conc_cielo_transacoes%ROWTYPE;
  v_novas uuid[];
  v_existentes uuid[];
  v_todas uuid[];
  v_outra text;
  v_qtd integer;
  v_soma numeric(18,2);
  v_grupo uuid;
  v_status text;
  v_difs jsonb := '[]'::jsonb;
  v_obs text := btrim(coalesce(p_observacao, ''));
BEGIN
  PERFORM financeiro.conc_exigir_operador();
  IF v_obs = '' THEN
    RAISE EXCEPTION 'Informe o motivo do vínculo manual.' USING ERRCODE = '22023';
  END IF;
  SELECT array_agg(DISTINCT x) INTO v_novas FROM unnest(coalesce(p_shifts, '{}'::uuid[])) AS x WHERE x IS NOT NULL;
  IF v_novas IS NULL THEN
    RAISE EXCEPTION 'Selecione ao menos uma linha do Shift.' USING ERRCODE = '22023';
  END IF;

  -- Serializa com outras gravações na mesma transação Cielo (o trigger de grupo faz o mesmo).
  SELECT * INTO t FROM financeiro.conc_cielo_transacoes WHERE id = p_transacao FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transação Cielo % inexistente.', p_transacao USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM financeiro.conc_shift_vendas WHERE id = ANY (v_novas) FOR UPDATE;
  SELECT count(*) INTO v_qtd FROM financeiro.conc_shift_vendas WHERE id = ANY (v_novas);
  IF v_qtd <> cardinality(v_novas) THEN
    RAISE EXCEPTION 'Linha do Shift inexistente.' USING ERRCODE = '22023';
  END IF;

  SELECT string_agg(coalesce(nullif(s.os, ''), s.id::text), ', ' ORDER BY s.os) INTO v_outra
  FROM financeiro.conc_vinculos v JOIN financeiro.conc_shift_vendas s ON s.id = v.shift_id
  WHERE v.shift_id = ANY (v_novas) AND v.transacao_id <> p_transacao;
  IF v_outra IS NOT NULL THEN
    RAISE EXCEPTION 'A O.S. % já tem vínculo com outra transação Cielo. Desfaça esse vínculo antes.', v_outra USING ERRCODE = '22023';
  END IF;

  SELECT array_agg(v.shift_id), (array_agg(v.grupo_id) FILTER (WHERE v.grupo_id IS NOT NULL))[1]
  INTO v_existentes, v_grupo
  FROM financeiro.conc_vinculos v WHERE v.transacao_id = p_transacao;
  v_existentes := coalesce(v_existentes, '{}'::uuid[]);
  v_novas := ARRAY(SELECT x FROM unnest(v_novas) x WHERE NOT x = ANY (v_existentes));
  IF cardinality(v_novas) = 0 THEN
    RAISE EXCEPTION 'As linhas selecionadas já estão neste vínculo.' USING ERRCODE = '22023';
  END IF;
  v_todas := v_existentes || v_novas;

  SELECT sum(valor) INTO v_soma FROM financeiro.conc_shift_vendas WHERE id = ANY (v_todas);
  IF v_soma = t.valor THEN
    v_status := 'conciliada';
  ELSE
    v_status := 'divergente';
    v_difs := jsonb_build_array(format('valor: Shift %s × Cielo %s (diferença de %s %s na Cielo)',
      financeiro.conc_brl(v_soma), financeiro.conc_brl(t.valor), financeiro.conc_brl(abs(v_soma - t.valor)),
      CASE WHEN t.valor < v_soma THEN 'a menor' ELSE 'a maior' END));
  END IF;
  IF cardinality(v_todas) > 1 THEN
    v_grupo := coalesce(v_grupo, gen_random_uuid());
  END IF;

  -- Vínculo existente: entra no grupo; status e diferenças passam a ser os do grupo.
  UPDATE financeiro.conc_vinculos SET
    grupo_id = v_grupo, status = v_status, diferencas = v_difs,
    confirmado_por = CASE WHEN v_status = 'conciliada' THEN auth.uid() END,
    confirmado_em  = CASE WHEN v_status = 'conciliada' THEN now() END
  WHERE transacao_id = p_transacao;

  INSERT INTO financeiro.conc_vinculos (shift_id, transacao_id, status, origem, criterio, diferencas, criado_por,
                                        confirmado_por, confirmado_em, grupo_id)
  SELECT x, p_transacao, v_status, 'manual', 'manual: ' || v_obs, v_difs, auth.uid(),
         CASE WHEN v_status = 'conciliada' THEN auth.uid() END, CASE WHEN v_status = 'conciliada' THEN now() END, v_grupo
  FROM unnest(v_novas) AS x;

  RETURN jsonb_build_object('status', v_status, 'grupo_id', v_grupo, 'linhas', cardinality(v_todas),
                            'incluidas', cardinality(v_novas), 'soma_shift', v_soma, 'valor_cielo', t.valor,
                            'diferenca', v_soma - t.valor);
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'A venda do Shift ou a transação Cielo já tem vínculo. Desfaça o vínculo atual antes.' USING ERRCODE = '23505';
END
$$;

REVOKE ALL ON FUNCTION financeiro.conc_brl(numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION financeiro.conc_brl(numeric) TO authenticated;
REVOKE ALL ON FUNCTION financeiro.conc_vincular_manual_grupo(uuid, uuid[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION financeiro.conc_vincular_manual_grupo(uuid, uuid[], text) TO authenticated;
