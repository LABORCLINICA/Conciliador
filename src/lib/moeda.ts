/**
 * Dinheiro em centavos inteiros.
 *
 * Regras (ver CLAUDE.md):
 * - No banco os valores são numeric(18,2). No app, todo valor vira centavos (inteiro) assim que chega.
 * - Somas e diferenças são feitas em centavos, nunca em reais com ponto flutuante.
 * - A conversão texto → centavos passa pelos dígitos, sem multiplicar float por 100.
 * - Formatação (R$ 1.234,56) só na exibição.
 */

/** Valor em centavos. Sempre inteiro seguro (Number.isSafeInteger). */
export type Centavos = number;

function exigirCentavos(valor: number): Centavos {
  if (!Number.isSafeInteger(valor)) {
    throw new RangeError(`Centavos inválidos: ${valor}`);
  }
  return valor === 0 ? 0 : valor; // evita -0
}

function montarCentavos(sinal: string, inteiro: string, fracao: string): Centavos {
  const centavos = Number(inteiro) * 100 + Number(fracao.padEnd(2, "0"));
  return exigirCentavos(sinal === "-" ? -centavos : centavos);
}

/**
 * Valor vindo do banco ou da API (numeric(18,2)): número JS ou texto com ponto decimal,
 * como "1234.56" ou "-0.5". Mais de duas casas decimais é erro, não arredondamento.
 */
export function paraCentavos(valor: number | string): Centavos {
  if (typeof valor === "number" && !Number.isFinite(valor)) {
    throw new RangeError(`Valor inválido: ${valor}`);
  }
  // String(número) devolve a menor representação decimal exata (0.1 → "0.1"), então dá para ler os dígitos.
  const texto = String(valor).trim();
  const m = /^([+-]?)(\d+)(?:\.(\d{1,2}))?$/.exec(texto);
  if (!m) throw new RangeError(`Valor fora do formato numeric(18,2): ${valor}`);
  return montarCentavos(m[1], m[2], m[3] ?? "");
}

/**
 * Valor digitado em pt-BR: "1.234,56", "1234,5", "R$ 1.234,56", "-R$ 10,00".
 * Ponto só como separador de milhar (em grupos de 3). Fora do formato → null.
 */
export function textoBRParaCentavos(texto: string): Centavos | null {
  // trim() e \s do regex já tratam o espaço sem quebra (NBSP) que o Intl e o Excel usam.
  const s = texto.trim();
  const m = /^(-?)\s*(?:R\$\s*)?(-?)\s*(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?$/i.exec(s);
  if (!m || (m[1] && m[2])) return null;
  try {
    return montarCentavos(m[1] || m[2], m[3].replace(/\./g, ""), m[4] ?? "");
  } catch {
    return null;
  }
}

/**
 * Número de célula de planilha (double do Excel) → centavos, arredondando meio-para-cima no
 * centavo. O Excel guarda 5807,99 como 5807.990000000001: isso é ruído e não conta como
 * arredondamento. `arredondado` só é true quando havia fração de centavo de verdade
 * (ex.: 1012,7654 de uma fórmula), para a tela avisar.
 * Usa a representação decimal do número (toFixed), não multiplicação de float por 100.
 */
export function centavosDePlanilha(valor: number): { centavos: Centavos; arredondado: boolean } {
  if (!Number.isFinite(valor) || Math.abs(valor) >= 1e11) {
    throw new RangeError(`Valor de planilha fora do intervalo: ${valor}`);
  }
  const [inteiro, fracao] = Math.abs(valor).toFixed(10).split(".");
  const resto = Number(fracao.slice(2)); // fração de centavo, em 1e-8 centavo
  let centavos = Number(inteiro) * 100 + Number(fracao.slice(0, 2));
  if (resto >= 50_000_000) centavos += 1;
  const ruido = resto <= 1_000 || resto >= 99_999_000;
  return { centavos: exigirCentavos(valor < 0 ? -centavos : centavos), arredondado: !ruido };
}

/** Soma em centavos inteiros. Recusa valores não inteiros e estouro do inteiro seguro. */
export function somarCentavos(valores: Iterable<Centavos>): Centavos {
  let total = 0;
  for (const v of valores) total = exigirCentavos(total + exigirCentavos(v));
  return total;
}

/** Centavos → texto decimal para gravar em numeric(18,2): 123456 → "1234.56". */
export function centavosParaDecimal(centavos: Centavos): string {
  const c = exigirCentavos(centavos);
  const abs = Math.abs(c);
  const fracao = String(abs % 100).padStart(2, "0");
  return `${c < 0 ? "-" : ""}${Math.trunc(abs / 100)}.${fracao}`;
}

/** 123456 → "1.234,56" (sem símbolo). */
export function formatarNumero(centavos: Centavos): string {
  const c = exigirCentavos(centavos);
  const abs = Math.abs(c);
  const inteiro = String(Math.trunc(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const fracao = String(abs % 100).padStart(2, "0");
  return `${c < 0 ? "-" : ""}${inteiro},${fracao}`;
}

/**
 * Só para exibição: centavos → reais inteiros com separador de milhar, arredondando a metade para
 * longe do zero (123450 → "1.235"; -150 → "-2"). Valor que arredonda para zero sai "0", sem sinal.
 */
export function formatarNumeroSemCasas(centavos: Centavos): string {
  const c = exigirCentavos(centavos);
  const reais = Math.floor((Math.abs(c) + 50) / 100);
  const inteiro = String(reais).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${c < 0 && reais > 0 ? "-" : ""}${inteiro}`;
}

/** 123456 → "R$ 1.234,56"; -500 → "-R$ 5,00". Espaço comum, não o NBSP do Intl. */
export function formatarBRL(centavos: Centavos): string {
  const numero = formatarNumero(centavos);
  return numero.startsWith("-") ? `-R$ ${numero.slice(1)}` : `R$ ${numero}`;
}
