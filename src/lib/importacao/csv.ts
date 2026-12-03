/**
 * Leitor de CSV sem dependências: aspas duplas (com "" escapado), separador `;` ou `,`
 * (detectado na primeira linha) e quebra de linha CRLF ou LF. Devolve só texto: a
 * interpretação de datas e números fica com quem lê, nunca com o leitor
 * (o importador antigo do Financeiro gravou datas como AAAA-DD-MM por confiar no parser).
 *
 * Sem imports de propósito: o gerador de cargas (scripts/cargas) roda este arquivo direto no Node.
 */
export function detectarSeparador(primeiraLinha: string): ";" | "," {
  const pontoVirgula = primeiraLinha.split(";").length;
  const virgula = primeiraLinha.split(",").length;
  return pontoVirgula >= virgula ? ";" : ",";
}

export function lerCsv(texto: string, separador?: ";" | ","): string[][] {
  const conteudo = texto.replace(/^\uFEFF/, "");
  // Primeira linha com conteúdo: a exportação nova do Shift começa com uma linha vazia.
  const sep = separador ?? detectarSeparador(conteudo.split(/\r?\n/).find((l) => l.trim() !== "") ?? "");
  const linhas: string[][] = [];
  let linha: string[] = [];
  let campo = "";
  let entreAspas = false;

  for (let i = 0; i < conteudo.length; i++) {
    const c = conteudo[i];
    if (entreAspas) {
      if (c === '"' && conteudo[i + 1] === '"') {
        campo += '"';
        i++;
      } else if (c === '"') {
        entreAspas = false;
      } else {
        campo += c;
      }
    } else if (c === '"') {
      entreAspas = true;
    } else if (c === sep) {
      linha.push(campo);
      campo = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && conteudo[i + 1] === "\n") i++;
      linha.push(campo);
      linhas.push(linha);
      linha = [];
      campo = "";
    } else {
      campo += c;
    }
  }
  if (campo !== "" || linha.length > 0) {
    linha.push(campo);
    linhas.push(linha);
  }
  return linhas;
}
