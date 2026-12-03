/**
 * Gravação de uma leitura no banco, em blocos, pelas funções financeiro.conc_*:
 * conc_iniciar_lote → conc_importar_* (blocos de TAMANHO_BLOCO linhas) → conc_finalizar_lote.
 *
 * Cada bloco é idempotente (chave única por registro), então repetir um bloco não duplica nada.
 * Sucesso só com a confirmação do banco: o lote fica "concluido" quando o número de linhas
 * registradas é igual ao de linhas válidas enviadas.
 */
import type { Leitura, LeituraQualquer, RegistroCieloVenda, RegistroRecebivel, RegistroShift, TipoArquivo } from "./tipos";

export const TAMANHO_BLOCO = 400;

/** O pedaço do cliente Supabase usado aqui (permite testar contra o PGlite). */
export interface ClienteRpc {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string } | null }>;
}

const FUNCAO: Record<TipoArquivo, string> = {
  shift_vendas: "conc_importar_shift",
  cielo_vendas: "conc_importar_cielo_vendas",
  cielo_recebiveis: "conc_importar_recebiveis",
};

function linhaShift(r: RegistroShift) {
  return {
    linha: r.linha, chave: r.chave, data_venda: r.data_venda, os: r.os, descricao: r.descricao, unidade: r.unidade,
    pagamento: r.pagamento, modalidade: r.modalidade, bandeira: r.bandeira, parcelas: r.parcelas, valor: r.valor,
    doc_ted: r.doc_ted, doc_confirmavel: r.doc_confirmavel,
  };
}

function linhaVenda(r: RegistroCieloVenda) {
  return { ...r };
}

function linhaRecebivel(r: RegistroRecebivel) {
  return { ...r };
}

export function linhasParaGravar(leitura: LeituraQualquer): Record<string, unknown>[] {
  switch (leitura.tipo) {
    case "shift_vendas":
      return leitura.registros.map(linhaShift);
    case "cielo_vendas":
      return leitura.registros.map(linhaVenda);
    case "cielo_recebiveis":
      return leitura.registros.map(linhaRecebivel);
  }
}

export interface ResultadoGravacao {
  loteId: string;
  status: "concluido" | "incompleto";
  linhas_validas: number;
  novos: number;
  existentes: number;
  atualizados: number;
}

export class ErroGravacao extends Error {}

async function chamar<T>(cliente: ClienteRpc, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await cliente.rpc(fn, args);
  if (error) throw new ErroGravacao(error.message);
  return data as T;
}

export async function gravarLeitura(
  cliente: ClienteRpc,
  leitura: Leitura | LeituraQualquer,
  arquivo: { nome: string; hash: string },
  aoProgredir?: (gravadas: number, total: number) => void,
): Promise<ResultadoGravacao> {
  const l = leitura as LeituraQualquer;
  const linhas = linhasParaGravar(l);
  const loteId = await chamar<string>(cliente, "conc_iniciar_lote", {
    p_tipo: l.tipo,
    p_nome_arquivo: arquivo.nome,
    p_hash: arquivo.hash,
    p_inicio: l.periodo?.inicio ?? null,
    p_fim: l.periodo?.fim ?? null,
    p_linhas_validas: linhas.length,
    p_erros: l.erros,
    p_avisos: l.avisos,
  });
  for (let i = 0; i < linhas.length; i += TAMANHO_BLOCO) {
    const bloco = linhas.slice(i, i + TAMANHO_BLOCO);
    await chamar(cliente, FUNCAO[l.tipo], { p_lote: loteId, p_linhas: bloco });
    aoProgredir?.(Math.min(i + TAMANHO_BLOCO, linhas.length), linhas.length);
  }
  const fim = await chamar<Omit<ResultadoGravacao, "loteId">>(cliente, "conc_finalizar_lote", { p_lote: loteId });
  if (fim.status !== "concluido") {
    throw new ErroGravacao(
      `O banco registrou ${fim.novos + fim.existentes + fim.atualizados} de ${fim.linhas_validas} linha(s). ` +
        "O lote ficou incompleto: importe o arquivo de novo (nada é duplicado).",
    );
  }
  return { loteId, ...fim };
}
