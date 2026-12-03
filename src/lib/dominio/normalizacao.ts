/**
 * Normalização dos campos que entram nas chaves de identidade e na conciliação.
 * Os textos originais continuam gravados como vieram (inclusive zeros à esquerda);
 * a forma normalizada só é usada para comparar.
 */

export type Modalidade = "credito" | "debito" | "pix" | "dinheiro" | "outro";

/** Modalidades que a Cielo processa e que entram na conciliação. */
export const MODALIDADES_CONCILIAVEIS: readonly Modalidade[] = ["credito", "debito", "pix"];

/** Maiúsculas, sem acento, espaços colapsados. */
export function semAcento(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();
}

/** Bandeiras conhecidas. Texto não reconhecido volta normalizado (sem acento, maiúsculo), nunca vazio por engano. */
const BANDEIRAS: [RegExp, string][] = [
  [/^MASTER(CARD)?\b/, "MASTERCARD"],
  [/^VISA\b/, "VISA"],
  [/^ELO\b/, "ELO"],
  [/^AMEX\b|^AMERICAN EXPRESS/, "AMEX"],
  [/^HIPER(CARD)?\b/, "HIPERCARD"],
  [/^CABAL\b/, "CABAL"],
  [/^DINERS\b/, "DINERS"],
  [/^PIX\b/, "PIX"],
];

export function normalizarBandeira(texto: string): string {
  const t = semAcento(texto);
  if (!t) return "";
  for (const [re, nome] of BANDEIRAS) if (re.test(t)) return nome;
  return t;
}

export interface FormaShift {
  modalidade: Modalidade;
  bandeira: string;
  /** Crédito: 1 = à vista. Débito, Pix e dinheiro: 1. */
  parcelas: number;
}

/**
 * Forma de pagamento do Shift. Leiautes observados na amostra de 19/11/2026:
 * "VISA - DEBITO", "MASTER - DEBITO", "ELO - DEBITO", "VISA - 1X CREDITO", "AMEX - 1X CREDITO",
 * "Master-3x Crédito", "Visa-2x Crédito", "PIX", "DINHEIRO".
 * O que não se encaixar vira "outro" e fica fora da conciliação (aparece na prévia).
 */
export function interpretarFormaShift(texto: string): FormaShift {
  const t = semAcento(texto);
  if (t === "PIX") return { modalidade: "pix", bandeira: "PIX", parcelas: 1 };
  if (t === "DINHEIRO") return { modalidade: "dinheiro", bandeira: "", parcelas: 1 };
  const credito = /^(.+?)\s*-\s*(\d{1,2})\s*X\s*CREDITO$/.exec(t);
  if (credito) {
    return { modalidade: "credito", bandeira: normalizarBandeira(credito[1]), parcelas: Number(credito[2]) };
  }
  const debito = /^(.+?)\s*-\s*DEBITO$/.exec(t);
  if (debito) return { modalidade: "debito", bandeira: normalizarBandeira(debito[1]), parcelas: 1 };
  return { modalidade: "outro", bandeira: "", parcelas: 1 };
}

/**
 * "Forma de pagamento" da Cielo (vendas e recebíveis). Observados: "Débito à vista", "Débito pré-pago",
 * "Crédito à vista", "Crédito parcelado loja", "Pix". O pré-pago é débito na maquininha e
 * aparece no Shift como "… - DEBITO".
 */
export function modalidadeCielo(forma: string): Modalidade {
  const t = semAcento(forma);
  if (t.startsWith("DEBITO")) return "debito";
  if (t.startsWith("CREDITO")) return "credito";
  if (t === "PIX") return "pix";
  return "outro";
}

/** NSU/DOC comparável: só dígitos, sem zeros à esquerda ("082469" e "82469" são o mesmo). */
export function nsuComparavel(nsu: string): string {
  const d = nsu.replace(/\D/g, "").replace(/^0+/, "");
  return d === "" && /0/.test(nsu) ? "0" : d;
}

/** Código de autorização comparável: alfanumérico maiúsculo, preservando zeros à esquerda. */
export function autorizacaoComparavel(aut: string): string {
  return aut.replace(/[^0-9A-Za-z]/g, "").toUpperCase();
}

/**
 * "Numero DOC TED" do Shift para cruzamento. O texto original é gravado como veio; aqui, vazio,
 * hífen e sequências só de zeros contam como ausência (null). Comparável como a autorização Cielo:
 * alfanumérico maiúsculo, preservando zeros à esquerda.
 */
export function docComparavel(doc: string | null | undefined): string | null {
  const t = autorizacaoComparavel(doc ?? "");
  if (t === "" || /^0+$/.test(t)) return null;
  return t;
}

/** Unidade do Shift comparável ("UNIDADE ELDORADO II - CNES 0394947"). */
export function unidadeComparavel(unidade: string): string {
  return semAcento(unidade);
}

/** Inteiro de texto ("09" → 9). Vazio ou inválido → null. */
export function inteiroOuNulo(texto: string): number | null {
  const t = texto.trim();
  if (!/^\d+$/.test(t)) return null;
  return Number(t);
}

/** Sinais de cancelamento ou chargeback em status e tipos de lançamento. Não observados nas amostras. */
export type Evento = "cancelamento" | "chargeback" | null;

export function detectarEvento(...textos: string[]): Evento {
  const t = semAcento(textos.join(" "));
  if (/CHARGEBACK|CONTESTACAO|CONTESTADA/.test(t)) return "chargeback";
  if (/CANCELAD|CANCELAMENTO|ESTORNO|ESTORNAD/.test(t)) return "cancelamento";
  return null;
}
