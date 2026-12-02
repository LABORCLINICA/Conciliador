/**
 * Ocorrências da Cielo: transações do "Detalhado de vendas Cielo" cujo "Status da venda" não é "Aprovada".
 *
 * Status aceitos pelo filtro do próprio relatório (exportação histórica de 19/11/2026): Aprovada,
 * Cancelada parcial, Cancelada total, Contestada parcial, Contestada total, Desfeita, Em processamento,
 * Não aprovada. Status vazio ou fora dessa lista → "A verificar", sempre mostrando o texto original.
 *
 * A lista só lê: não grava vínculo nem recebimento. Para cancelamentos e contestações parciais o app
 * mostra o status e os valores como vieram do relatório; o arquivo não informa o valor do ajuste e o
 * app não o deduz.
 */
import { semAcento } from "@/lib/dominio/normalizacao";

export type CategoriaStatus =
  | "aprovada"
  | "em_processamento"
  | "nao_aprovada"
  | "desfeita"
  | "cancelada_total"
  | "cancelada_parcial"
  | "contestada_total"
  | "contestada_parcial"
  | "a_verificar";

const POR_TEXTO: Record<string, CategoriaStatus> = {
  APROVADA: "aprovada",
  "EM PROCESSAMENTO": "em_processamento",
  "NAO APROVADA": "nao_aprovada",
  DESFEITA: "desfeita",
  "CANCELADA TOTAL": "cancelada_total",
  "CANCELADA PARCIAL": "cancelada_parcial",
  "CONTESTADA TOTAL": "contestada_total",
  "CONTESTADA PARCIAL": "contestada_parcial",
};

/** Classifica o texto do "Status da venda" (sem acento, maiúsculas e espaços simples). */
export function categoriaDoStatus(status: string | null | undefined): CategoriaStatus {
  const t = semAcento(status ?? "").replace(/\s+/g, " ").trim();
  return POR_TEXTO[t] ?? "a_verificar";
}

export const ROTULO_CATEGORIA: Record<CategoriaStatus, string> = {
  aprovada: "Aprovada",
  em_processamento: "Em processamento",
  nao_aprovada: "Não aprovada",
  desfeita: "Desfeita",
  cancelada_total: "Cancelada total",
  cancelada_parcial: "Cancelada parcial",
  contestada_total: "Contestada total",
  contestada_parcial: "Contestada parcial",
  a_verificar: "A verificar",
};

/** Grupos mostrados na tela: em processamento é separado do que não se concretizou ou foi revertido. */
export type GrupoOcorrencia = "aprovada" | "em_processamento" | "nao_concluida" | "cancelamento" | "contestacao" | "a_verificar";

export const GRUPO_DA_CATEGORIA: Record<CategoriaStatus, GrupoOcorrencia> = {
  aprovada: "aprovada",
  em_processamento: "em_processamento",
  nao_aprovada: "nao_concluida",
  desfeita: "nao_concluida",
  cancelada_total: "cancelamento",
  cancelada_parcial: "cancelamento",
  contestada_total: "contestacao",
  contestada_parcial: "contestacao",
  a_verificar: "a_verificar",
};

export const ROTULO_GRUPO: Record<GrupoOcorrencia, string> = {
  aprovada: "Aprovada",
  em_processamento: "Em processamento (ainda sem resultado)",
  nao_concluida: "Não concluída (não aprovada ou desfeita)",
  cancelamento: "Cancelamento",
  contestacao: "Contestação",
  a_verificar: "A verificar (status ausente ou desconhecido)",
};

/**
 * Conta como venda aprovada? Não: não aprovada, desfeita, cancelada total, em processamento (ainda
 * sem aprovação) e a verificar. Sim: aprovada e as que foram aprovadas e depois sofreram cancelamento
 * parcial ou contestação; essas mantêm o valor do relatório e continuam fora do vínculo automático.
 */
export function contaComoVendaAprovada(c: CategoriaStatus): boolean {
  return c === "aprovada" || c === "cancelada_parcial" || c === "contestada_parcial" || c === "contestada_total";
}

/** Parcial: o relatório não informa o valor do ajuste; o app mostra os valores como vieram. */
export function ehParcial(c: CategoriaStatus): boolean {
  return c === "cancelada_parcial" || c === "contestada_parcial";
}

/** Texto do status como veio no arquivo; vazio vira "(vazio)" para ficar visível. */
export function statusOriginal(status: string | null | undefined): string {
  return status && status.trim() ? status : "(vazio)";
}

export interface TransacaoComStatus {
  id: string;
  estabelecimento: string;
  status_venda: string | null;
  /** true quando veio do Detalhado de vendas (só aí existe "Status da venda"). */
  fonte_vendas: boolean;
  valor: number;
}

export const FILTRO_PADRAO = "nao_aprovadas" as const;
/** "nao_aprovadas" (padrão), "todos" ou o texto original de um status. */
export type FiltroStatus = typeof FILTRO_PADRAO | "todos" | string;

export interface ContagemStatus {
  status: string;
  categoria: CategoriaStatus;
  quantidade: number;
  valor: number;
}

export interface ResumoOcorrencias<T> {
  /** Transações do relatório de vendas no período e estabelecimento filtrados. */
  doRelatorio: T[];
  /** Contagem por status original (todos os status, inclusive Aprovada). */
  porStatus: ContagemStatus[];
  vendasAprovadas: { quantidade: number; valor: number };
  /** Lista conforme o filtro de status. */
  lista: T[];
}

/** Filtra e conta. Período já vem aplicado na consulta; valores em centavos. */
export function resumirOcorrencias<T extends TransacaoComStatus>(
  transacoes: T[],
  filtro: { estabelecimento: string; status: FiltroStatus },
): ResumoOcorrencias<T> {
  const doRelatorio = transacoes.filter((t) => t.fonte_vendas && (!filtro.estabelecimento || t.estabelecimento === filtro.estabelecimento));
  const contagem = new Map<string, ContagemStatus>();
  let qAprov = 0;
  let vAprov = 0;
  for (const t of doRelatorio) {
    const status = statusOriginal(t.status_venda);
    const categoria = categoriaDoStatus(t.status_venda);
    const c = contagem.get(status) ?? { status, categoria, quantidade: 0, valor: 0 };
    c.quantidade += 1;
    c.valor += t.valor;
    contagem.set(status, c);
    if (contaComoVendaAprovada(categoria)) { qAprov += 1; vAprov += t.valor; }
  }
  const lista = doRelatorio.filter((t) => {
    if (filtro.status === "todos") return true;
    if (filtro.status === FILTRO_PADRAO) return categoriaDoStatus(t.status_venda) !== "aprovada";
    return statusOriginal(t.status_venda) === filtro.status;
  });
  const porStatus = [...contagem.values()].sort((a, b) => b.quantidade - a.quantidade || a.status.localeCompare(b.status));
  return { doRelatorio, porStatus, vendasAprovadas: { quantidade: qAprov, valor: vAprov }, lista };
}
