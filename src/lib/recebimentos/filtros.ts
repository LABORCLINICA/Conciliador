/**
 * Filtros da tela Recebimentos (EC, NSU e valor), aplicados no navegador sobre TODOS os lançamentos
 * do período já carregados (a consulta pagina no servidor e traz tudo). O período continua na consulta.
 *
 * - EC: igualdade com o código do estabelecimento Cielo, vinculado ou não a uma unidade do Shift.
 * - NSU: correspondência exata pelo NSU comparável (sem zeros à esquerda): "082469" acha "82469".
 * - Valor: bruto (padrão) ou líquido, digitado em pt-BR ("614,00", "-216,03"), comparado em centavos.
 *
 * Os cards somam o recorte (EC, NSU, valor); a seleção do card só restringe a tabela.
 */
import { nsuComparavel } from "@/lib/dominio/normalizacao";
import { paraCentavos, textoBRParaCentavos, type Centavos } from "@/lib/moeda";

export type CampoValor = "bruto" | "liquido";
export type SelecaoCard = "todos" | "liquidado" | "previsto" | "ajuste";

export interface FiltrosRecebimento {
  ec: string;
  nsu: string;
  campoValor: CampoValor;
  valor: string;
}

export const FILTROS_VAZIOS: FiltrosRecebimento = { ec: "", nsu: "", campoValor: "bruto", valor: "" };

export interface LancamentoFiltravel {
  estabelecimento: string;
  nsu: string | null;
  bruto: string | number;
  taxa: string | number;
  liquido: string | number;
  situacao: "liquidado" | "previsto";
  eh_ajuste: boolean;
}

export interface ErrosFiltro {
  nsu?: string;
  valor?: string;
}

/** Interpreta os campos digitados. Campo inválido gera erro e recorte vazio (nunca é ignorado em silêncio). */
export function interpretarFiltros(f: FiltrosRecebimento): { nsu: string | null; valor: Centavos | null; erros: ErrosFiltro } {
  const erros: ErrosFiltro = {};
  let nsu: string | null = null;
  if (f.nsu.trim()) {
    if (!/^\d+$/.test(f.nsu.trim())) erros.nsu = "NSU deve ter só dígitos.";
    else nsu = nsuComparavel(f.nsu.trim());
  }
  let valor: Centavos | null = null;
  if (f.valor.trim()) {
    valor = textoBRParaCentavos(f.valor);
    if (valor === null) erros.valor = "Valor inválido. Use o formato 614,00 ou -216,03.";
  }
  return { nsu, valor, erros };
}

export function noCard(r: LancamentoFiltravel, card: SelecaoCard): boolean {
  if (card === "todos") return true;
  if (card === "ajuste") return r.eh_ajuste;
  return !r.eh_ajuste && r.situacao === card;
}

export interface Totais {
  quantidade: number;
  bruto: Centavos;
  taxa: Centavos;
  liquido: Centavos;
}

function totalizar(rs: LancamentoFiltravel[]): Totais {
  let bruto = 0, taxa = 0, liquido = 0;
  for (const r of rs) { bruto += paraCentavos(r.bruto); taxa += paraCentavos(r.taxa); liquido += paraCentavos(r.liquido); }
  return { quantidade: rs.length, bruto, taxa, liquido };
}

export interface ResultadoFiltro<T> {
  /** Lançamentos do período que passam por EC, NSU e valor. */
  recorte: T[];
  /** Recorte restrito pela seleção do card (o que a tabela mostra). */
  tabela: T[];
  cards: Record<SelecaoCard, Totais>;
  erros: ErrosFiltro;
}

export function filtrarRecebimentos<T extends LancamentoFiltravel>(linhas: T[], f: FiltrosRecebimento, card: SelecaoCard): ResultadoFiltro<T> {
  const { nsu, valor, erros } = interpretarFiltros(f);
  const invalido = Boolean(erros.nsu || erros.valor);
  const recorte = invalido ? [] : linhas.filter((r) =>
    (!f.ec || r.estabelecimento === f.ec)
    && (nsu === null || (r.nsu !== null && r.nsu.trim() !== "" && nsuComparavel(r.nsu) === nsu))
    && (valor === null || paraCentavos(r[f.campoValor]) === valor));
  const cards = {
    todos: totalizar(recorte),
    liquidado: totalizar(recorte.filter((r) => noCard(r, "liquidado"))),
    previsto: totalizar(recorte.filter((r) => noCard(r, "previsto"))),
    ajuste: totalizar(recorte.filter((r) => noCard(r, "ajuste"))),
  };
  return { recorte, tabela: recorte.filter((r) => noCard(r, card)), cards, erros };
}

/** ECs dos lançamentos do período (inclusive sem unidade vinculada), em ordem. */
export function estabelecimentosDoPeriodo(linhas: { estabelecimento: string }[]): string[] {
  return [...new Set(linhas.map((r) => r.estabelecimento).filter(Boolean))].sort();
}
