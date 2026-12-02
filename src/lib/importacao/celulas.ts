/**
 * Conversão de uma célula (xlsx lido pelo SheetJS com raw: true, ou texto de CSV) para os
 * tipos do app. Cada função devolve o valor ou um motivo de erro; nada vira 0 ou "hoje" em
 * silêncio.
 */
import { centavosDePlanilha, textoBRParaCentavos, type Centavos } from "@/lib/moeda";
import { parseDataBR } from "@/lib/datas";

/** O que o SheetJS (raw) ou o leitor de CSV entrega por célula. */
export type Celula = string | number | boolean | Date | null | undefined;

export type Conversao<T> = { ok: true; valor: T } | { ok: false; erro: string };

/** Texto limpo: NBSP vira espaço, espaços colapsados, bordas aparadas. */
export function textoDaCelula(c: Celula): string {
  if (c == null) return "";
  // O SheetJS pode entregar Date inválido em abas de resumo; isso não pode derrubar a leitura.
  if (c instanceof Date) return Number.isNaN(c.getTime()) ? "" : c.toISOString().slice(0, 10);
  return String(c).replace(/\s+/g, " ").trim();
}

export function celulaVazia(c: Celula): boolean {
  return textoDaCelula(c) === "";
}

// Serial do Excel (sistema 1900): 1 = 01/01/1900. O Excel trata 1900 como bissexto, então o
// serial 60 é um 29/02/1900 que não existe e, a partir do 61, a conta usa 30/12/1899 como dia zero.
const DIA_MS = 86_400_000;
const EPOCA_1900 = Date.UTC(1899, 11, 30);
const EPOCA_1904 = Date.UTC(1904, 0, 1);
/** Maior serial que o Excel aceita (31/12/9999). Acima disso new Date() estoura. */
const SERIAL_MAXIMO = 2_958_465;

function isoUTC(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function serialExcelParaISO(serial: number, data1904 = false): string | null {
  if (!Number.isFinite(serial)) return null;
  const dias = Math.floor(serial); // a fração é a hora
  if (dias > SERIAL_MAXIMO) return null;
  if (data1904) return dias >= 0 ? isoUTC(EPOCA_1904 + dias * DIA_MS) : null;
  if (dias < 1 || dias === 60) return null;
  return isoUTC(EPOCA_1900 + (dias < 60 ? dias + 1 : dias) * DIA_MS);
}

/** Intervalo aceito: protege contra um valor numérico na coluna de data virar 1907. */
const ANO_MIN = 2000;
const ANO_MAX = 2099;

/**
 * Data de célula → "AAAA-MM-DD".
 * - número: serial do Excel;
 * - Date: dia do calendário local (como o SheetJS monta com cellDates);
 * - texto: dd/mm/aaaa (dia e mês com 1 ou 2 dígitos) ou aaaa-mm-dd. Nunca mm/dd.
 */
export function dataDaCelula(c: Celula, data1904 = false): Conversao<string> {
  let iso: string | null = null;
  if (typeof c === "number") {
    iso = serialExcelParaISO(c, data1904);
    if (!iso) return { ok: false, erro: `data inválida (serial ${c})` };
  } else if (c instanceof Date) {
    if (Number.isNaN(c.getTime())) return { ok: false, erro: "data inválida" };
    const p = (n: number) => String(n).padStart(2, "0");
    iso = `${c.getFullYear()}-${p(c.getMonth() + 1)}-${p(c.getDate())}`;
  } else {
    const t = textoDaCelula(c);
    if (!t) return { ok: false, erro: "sem data" };
    const br = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t);
    const isoTxt = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
    if (br) iso = parseDataBR(`${br[1].padStart(2, "0")}/${br[2].padStart(2, "0")}/${br[3]}`);
    else if (isoTxt) iso = parseDataBR(`${isoTxt[3]}/${isoTxt[2]}/${isoTxt[1]}`);
    if (!iso) return { ok: false, erro: `data inválida: "${t}"` };
  }
  const ano = Number(iso.slice(0, 4));
  if (ano < ANO_MIN || ano > ANO_MAX) return { ok: false, erro: `data fora do intervalo ${ANO_MIN}–${ANO_MAX}: ${iso}` };
  return { ok: true, valor: iso };
}

/**
 * Valor de célula → centavos.
 * - número: double do Excel, arredondado no centavo (arredondado = havia fração de centavo);
 * - texto: formato brasileiro ("1.234,56", "1234,5", "R$ 10,00"). Inteiro sem vírgula é reais:
 *   "1234" = R$ 1.234,00. Ponto como decimal ("1234.56") é recusado, não adivinhado.
 * Vazio é "sem valor"; zero explícito é aceito.
 */
export function valorDaCelula(c: Celula): Conversao<{ centavos: Centavos; arredondado: boolean }> {
  if (typeof c === "number") {
    try {
      return { ok: true, valor: centavosDePlanilha(c) };
    } catch {
      return { ok: false, erro: `valor fora do intervalo: ${c}` };
    }
  }
  if (typeof c === "boolean" || c instanceof Date) return { ok: false, erro: "valor inválido" };
  const t = textoDaCelula(c);
  if (!t) return { ok: false, erro: "sem valor" };
  const centavos = textoBRParaCentavos(t);
  if (centavos === null) return { ok: false, erro: `valor inválido: "${t}"` };
  return { ok: true, valor: { centavos, arredondado: false } };
}
