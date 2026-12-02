/**
 * Arquivo enviado → grade de células (primeira aba do .xlsx, ou o .csv inteiro).
 *
 * - .xlsx: SheetJS com cellDates: false. Texto chega como texto (NSU "082469" continua com o zero);
 *   datas, se vierem como serial, são convertidas por dataDaCelula, nunca pelo SheetJS.
 * - .csv: leitor próprio (csv.ts), só texto. UTF-8 ou Windows-1252 (exportação do Shift).
 */
import { lerCsv } from "./csv";
import type { Celula } from "./celulas";

export class ErroArquivo extends Error {}

export interface Grade {
  /** Nome da aba (xlsx) ou do arquivo (csv). */
  nome: string;
  linhas: Celula[][];
}

export async function lerPlanilha(conteudo: ArrayBuffer): Promise<Grade[]> {
  const XLSX = await import("xlsx");
  // Uint8Array: o SheetJS não reconhece um ArrayBuffer de outro "realm" (Node/jsdom).
  const wb = XLSX.read(new Uint8Array(conteudo), { type: "array", cellDates: false, cellNF: false, cellText: false });
  return wb.SheetNames.map((nome): Grade => {
    const ws = wb.Sheets[nome];
    const ref = ws["!ref"];
    if (!ref) return { nome, linhas: [] };
    const area = XLSX.utils.decode_range(ref);
    const linhas: Celula[][] = [];
    // A grade começa na linha 1 da planilha, para o número da linha mostrado ser o do Excel.
    for (let r = 0; r <= area.e.r; r++) {
      const linha: Celula[] = [];
      for (let c = 0; c <= area.e.c; c++) {
        const cel = ws[XLSX.utils.encode_cell({ r, c })];
        if (!cel || cel.t === "z" || cel.t === "e") linha.push(null);
        else linha.push(cel.v as Celula);
      }
      linhas.push(linha);
    }
    return { nome, linhas };
  });
}

/** CSV em UTF-8; se aparecer caractere inválido, relê como Windows-1252 (exportação do Shift). */
export function decodificarCsv(conteudo: ArrayBuffer): string {
  const utf8 = new TextDecoder("utf-8").decode(conteudo);
  if (!utf8.includes("�")) return utf8;
  return new TextDecoder("windows-1252").decode(conteudo);
}

export async function lerGrade(nomeArquivo: string, conteudo: ArrayBuffer): Promise<Grade> {
  if (/\.xlsx$/i.test(nomeArquivo)) {
    const abas = await lerPlanilha(conteudo);
    const aba = abas.find((a) => a.linhas.length > 0);
    if (!aba) throw new ErroArquivo("A planilha está vazia.");
    return aba;
  }
  if (/\.csv$/i.test(nomeArquivo)) {
    return { nome: nomeArquivo, linhas: lerCsv(decodificarCsv(conteudo)) };
  }
  throw new ErroArquivo("Formato não suportado: envie .xlsx ou .csv.");
}

/** SHA-256 do conteúdo, em hexadecimal. Identifica a reimportação do mesmo arquivo. */
export async function hashConteudo(conteudo: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", conteudo);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
