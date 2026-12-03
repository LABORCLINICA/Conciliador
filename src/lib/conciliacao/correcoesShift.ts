/**
 * "Exportar correções para o Shift": linhas do Shift com vínculo gravado (em Divergências ou já confirmado
 * como conciliado) cuja forma de pagamento difere da transação Cielo em modalidade, bandeira ou parcelas.
 *
 * - A diferença é recalculada a partir dos valores originais de Shift e Cielo com a mesma regra do vínculo
 *   (`compararForma`); a confirmação guarda o motivo original em `diferencas`, que só é usado quando a
 *   transação não pôde ser carregada.
 * - Campo ausente em um dos lados não vira sugestão de correção.
 * - Diferença só de valor ou de estabelecimento/unidade não entra. Sugestões não gravadas não entram.
 * - Somente leitura: não altera conciliação, baixa nem ERP.
 */
import type { LinhaShiftView, LinhaTransacaoView } from "@/lib/consultas";
import { formatarData } from "@/lib/datas";
import { paraCentavos, type Centavos } from "@/lib/moeda";
import { compararForma, type DiferencaForma } from "./motor";
import { transacaoDaLinha, vendaShiftDaLinha } from "./mapeamento";

export interface LinhaCorrecao {
  shift_id: string;
  data_venda: string;
  os: string;
  unidade: string;
  doc_ted: string;
  valor: Centavos;
  forma_shift: string;
  forma_cielo: string;
  campos: string;
  estabelecimento: string;
  nsu: string;
  autorizacao: string;
  situacao: string;
  /** "valores originais" ou "motivo gravado" (transação fora do alcance da consulta). */
  base: string;
}

const CAMPOS = new Set(["modalidade", "bandeira", "parcelas"]);

/** Motivo gravado ("bandeira: Shift VISA × Cielo MASTERCARD") → diferença estruturada, só de forma. */
export function diferencaDoMotivo(texto: string): DiferencaForma | null {
  const m = /^(modalidade|bandeira|parcelas): Shift (.*) × Cielo (.*)$/.exec(texto.trim());
  if (!m || !CAMPOS.has(m[1])) return null;
  const [shift, cielo] = [m[2].trim(), m[3].trim()];
  return { campo: m[1] as DiferencaForma["campo"], shift, cielo, ausente: !shift || !cielo || shift === "?" || cielo === "?" };
}

export function situacaoDoVinculo(s: Pick<LinhaShiftView, "status_conciliacao" | "origem_vinculo" | "diferencas">): string {
  if (s.status_conciliacao === "divergente") return "Divergência a conferir";
  if ((s.diferencas ?? []).length > 0) return "Divergência confirmada (conciliada)";
  return s.origem_vinculo === "manual" ? "Conciliada manualmente" : "Conciliada";
}

export function formaCielo(t: Pick<LinhaTransacaoView, "forma_pagamento" | "bandeira" | "parcelas" | "modalidade">): string {
  return [t.forma_pagamento, t.bandeira, t.modalidade === "credito" && t.parcelas > 1 ? `${t.parcelas}x` : ""].filter(Boolean).join(" · ");
}

const texto = (v: string | null | undefined) => (v == null ? "" : String(v));

export function correcoesParaShift(
  linhas: readonly LinhaShiftView[],
  transacoes: ReadonlyMap<string, LinhaTransacaoView>,
): { linhas: LinhaCorrecao[]; semEvidencia: number } {
  const vistas = new Set<string>();
  const saida: LinhaCorrecao[] = [];
  let semEvidencia = 0;
  for (const s of linhas) {
    if (vistas.has(s.id) || !s.vinculo_id || !s.transacao_id) continue;
    if (s.status_conciliacao !== "divergente" && s.status_conciliacao !== "conciliada") continue;
    vistas.add(s.id);
    const t = transacoes.get(s.transacao_id);
    let difs: DiferencaForma[];
    let base: string;
    if (t) {
      difs = compararForma(vendaShiftDaLinha(s), transacaoDaLinha(t));
      base = "valores originais";
    } else {
      difs = (s.diferencas ?? []).map(diferencaDoMotivo).filter((d): d is DiferencaForma => d !== null);
      base = "motivo gravado";
      if (difs.length === 0 && (s.diferencas ?? []).length === 0) semEvidencia++;
    }
    difs = difs.filter((d) => !d.ausente);
    if (difs.length === 0) continue;
    saida.push({
      shift_id: s.id,
      data_venda: s.data_venda,
      os: texto(s.os),
      unidade: texto(s.unidade),
      doc_ted: texto(s.doc_ted),
      valor: paraCentavos(s.valor),
      forma_shift: texto(s.pagamento),
      forma_cielo: t ? formaCielo(t) : difs.map((d) => `${d.campo} ${d.cielo}`).join(" · "),
      campos: difs.map((d) => `${d.campo}: Shift ${d.shift} → Cielo ${d.cielo}`).join("; "),
      estabelecimento: texto(t?.estabelecimento ?? s.estabelecimento),
      nsu: texto(t?.nsu ?? s.nsu),
      autorizacao: texto(t?.autorizacao ?? s.autorizacao),
      situacao: situacaoDoVinculo(s),
      base,
    });
  }
  saida.sort((a, b) => a.data_venda.localeCompare(b.data_venda) || a.unidade.localeCompare(b.unidade) || a.os.localeCompare(b.os));
  return { linhas: saida, semEvidencia };
}

export const COLUNAS_CORRECAO = [
  "Data da venda", "O.S.", "Unidade", "DOC TED", "Valor do lançamento (Shift)", "Forma registrada no Shift",
  "Forma identificada na Cielo", "Campos divergentes", "EC", "NSU", "Autorização", "Situação do vínculo no Conciliador",
  "Base da comparação",
] as const;

/** Planilha: identificadores como texto (zeros à esquerda preservados), valor como número com 2 casas. */
export async function montarPlanilhaCorrecoes(linhas: readonly LinhaCorrecao[], periodo: { de: string; ate: string }) {
  const XLSX = await import("xlsx");
  const ws = XLSX.utils.aoa_to_sheet([[...COLUNAS_CORRECAO]]);
  linhas.forEach((l, i) => {
    const r = i + 1;
    const valores: (string | number)[] = [formatarData(l.data_venda), l.os, l.unidade, l.doc_ted, l.valor / 100, l.forma_shift, l.forma_cielo,
      l.campos, l.estabelecimento, l.nsu, l.autorizacao, l.situacao, l.base];
    valores.forEach((v, c) => {
      ws[XLSX.utils.encode_cell({ r, c })] = typeof v === "number" ? { t: "n", v, z: "#,##0.00" } : { t: "s", v };
    });
  });
  ws["!ref"] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: linhas.length, c: COLUNAS_CORRECAO.length - 1 } });
  ws["!cols"] = [12, 16, 34, 10, 14, 22, 32, 44, 12, 10, 12, 32, 18].map((wch) => ({ wch }));
  ws["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(linhas.length, 1), c: COLUNAS_CORRECAO.length - 1 } }) };

  const leia = XLSX.utils.aoa_to_sheet([
    ["Correções para o Shift"],
    [`Período (data da venda): ${formatarData(periodo.de)} a ${formatarData(periodo.ate)}`],
    [`Linhas: ${linhas.length}`],
    ["Inclui vínculos gravados em Divergências e divergências já confirmadas como conciliadas, com diferença de modalidade, bandeira ou parcelas."],
    ["Não inclui diferenças só de valor ou de estabelecimento, nem sugestões de vínculo não gravadas."],
    ["A confirmação no Conciliador não comprova que o lançamento foi corrigido no Shift: confira no Shift após a correção."],
    ["Exportação somente de leitura: não altera a conciliação, a baixa nem o ERP."],
  ]);
  leia["!cols"] = [{ wch: 120 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Correções");
  XLSX.utils.book_append_sheet(wb, leia, "Leia-me");
  return { XLSX, wb };
}

export async function baixarPlanilhaCorrecoes(linhas: readonly LinhaCorrecao[], periodo: { de: string; ate: string }) {
  const { XLSX, wb } = await montarPlanilhaCorrecoes(linhas, periodo);
  XLSX.writeFile(wb, `correcoes-shift_${periodo.de}_${periodo.ate}.xlsx`, { compression: true });
}
