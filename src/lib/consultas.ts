/**
 * Consultas às views e funções conc_* (schema financeiro). Leituras paginadas: o PostgREST
 * devolve no máximo 1000 linhas por chamada.
 */
import { supabase } from "@/integrations/supabase/client";

const PAGINA = 1000;

/** Busca todas as páginas de uma consulta (a fábrica recebe o intervalo from/to). */
export async function buscarTudo<T>(
  consulta: (de: number, ate: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const todas: T[] = [];
  for (let de = 0; ; de += PAGINA) {
    const { data, error } = await consulta(de, de + PAGINA - 1);
    if (error) throw new Error(error.message);
    todas.push(...(data ?? []));
    if (!data || data.length < PAGINA) return todas;
  }
}

export async function rpc<T = unknown>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

export interface Periodo {
  de: string;
  ate: string;
}

export interface LinhaShiftView {
  id: string;
  data_venda: string;
  os: string;
  descricao: string;
  unidade: string;
  pagamento: string;
  modalidade: string;
  bandeira: string;
  parcelas: number;
  valor: string | number;
  lote_id: string;
  linha: number;
  vinculo_id: string | null;
  status_conciliacao: "conciliada" | "divergente" | null;
  origem_vinculo: "automatico" | "manual" | null;
  criterio: string | null;
  diferencas: string[] | null;
  transacao_id: string | null;
  estabelecimento: string | null;
  maquina: string | null;
  nsu: string | null;
  autorizacao: string | null;
  id_pix: string | null;
  status_recebimento: string | null;
  /** "Numero DOC TED" como veio; null no leiaute antigo. */
  doc_ted?: string | null;
  grupo_id?: string | null;
  grupo_linhas?: number | null;
  grupo_valor?: string | number | null;
  valor_cielo?: string | number | null;
}

export interface LinhaTransacaoView {
  id: string;
  chave: string;
  estabelecimento: string;
  cnpj: string | null;
  data_venda: string;
  hora_venda: string | null;
  forma_pagamento: string;
  modalidade: string;
  bandeira: string;
  parcelas: number;
  valor: string | number;
  status_venda: string | null;
  motivo: string | null;
  maquina: string | null;
  nsu: string | null;
  autorizacao: string | null;
  codigo_venda: string | null;
  id_pix: string | null;
  evento: string | null;
  fonte_vendas: boolean;
  fonte_recebiveis: boolean;
  divergencia_origem: string | null;
  vinculo_id: string | null;
  status_conciliacao: string | null;
  shift_id: string | null;
  parcelas_liquidadas: number | null;
  parcelas_previstas: number | null;
  bruto_liquidado: string | number | null;
  taxa_liquidada: string | number | null;
  liquido_liquidado: string | number | null;
  bruto_previsto: string | number | null;
  ultima_liquidacao: string | null;
  proxima_previsao: string | null;
  status_recebimento: string | null;
  grupo_id?: string | null;
  /** Linhas do Shift vinculadas (mais de uma = vínculo agrupado). */
  shift_ids?: string[];
}

export interface LinhaEstabelecimentoCadastro {
  id: string;
  estabelecimento: string;
  maquina: string;
  unidade_shift: string;
  confirmado: boolean;
  observacao: string | null;
  atualizado_em: string;
}

export function buscarShift(p: Periodo) {
  return buscarTudo<LinhaShiftView>((de, ate) =>
    supabase.from("conc_v_shift").select("*").gte("data_venda", p.de).lte("data_venda", p.ate)
      .order("data_venda").order("unidade").order("id").range(de, ate),
  );
}

/** Transações por id (ex.: vínculo cuja venda Cielo está fora do período filtrado). */
export async function buscarTransacoesPorIds(ids: readonly string[]): Promise<LinhaTransacaoView[]> {
  const saida: LinhaTransacaoView[] = [];
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase.from("conc_v_transacoes").select("*").in("id", ids.slice(i, i + 200));
    if (error) throw new Error(error.message);
    saida.push(...((data ?? []) as LinhaTransacaoView[]));
  }
  return saida;
}

export function buscarTransacoes(p: Periodo) {
  return buscarTudo<LinhaTransacaoView>((de, ate) =>
    supabase.from("conc_v_transacoes").select("*").gte("data_venda", p.de).lte("data_venda", p.ate)
      .order("data_venda").order("estabelecimento").order("id").range(de, ate),
  );
}

export function buscarEstabelecimentos() {
  return buscarTudo<LinhaEstabelecimentoCadastro>((de, ate) =>
    supabase.from("conc_estabelecimentos").select("*").order("estabelecimento").order("maquina").range(de, ate),
  );
}
