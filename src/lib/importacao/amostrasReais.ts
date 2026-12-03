/// <reference types="node" />
/**
 * Localiza as amostras reais (fora do repositório). Os testes que as usam são pulados quando
 * os arquivos não estão na máquina. Pasta: CONCILIADOR_AMOSTRAS ou a pasta Downloads do usuário.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const AMOSTRAS = {
  shift: "EXPORTACAODADOS_FYv1py1SH0 (1).csv",
  vendas: "Vendas_cielo_hoje_detalhe-20261201-1-1-xlsx.xlsx",
  recebiveis: "Recebiveis_cielo_detalhe-20261119-20261119-1-1-xlsx.xlsx",
  /** Exportação histórica do Detalhado de vendas, 19/11/2026, com todos os status e Pix. */
  vendasHistorico: "Vendas_cielo_historico_detalhe-20261119-20261119-1-1-xlsx.xlsx",
  /** Shift no leiaute novo (linha vazia inicial, "Unidade de coleta", "Numero DOC TED"), mesmo dia 19/11. */
  shiftDoc: "158710.csv",
} as const;

const PASTA = process.env.CONCILIADOR_AMOSTRAS ?? join(homedir(), "Downloads");

export function caminhoAmostra(nome: keyof typeof AMOSTRAS): string | null {
  const p = join(PASTA, AMOSTRAS[nome]);
  return existsSync(p) ? p : null;
}

export function lerAmostra(nome: keyof typeof AMOSTRAS): { nome: string; conteudo: ArrayBuffer } {
  const p = caminhoAmostra(nome);
  if (!p) throw new Error(`amostra ausente: ${AMOSTRAS[nome]}`);
  const b = readFileSync(p);
  return { nome: AMOSTRAS[nome], conteudo: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer };
}

export const temAmostras = Boolean(caminhoAmostra("shift") && caminhoAmostra("vendas") && caminhoAmostra("recebiveis"));
export const temVendasHistorico = Boolean(caminhoAmostra("vendasHistorico"));
export const temShiftDoc = Boolean(caminhoAmostra("shiftDoc"));
