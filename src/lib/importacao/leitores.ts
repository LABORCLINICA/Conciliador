/**
 * Leitores dos três leiautes observados nas exportações (amostras de 19/11/2026 e 01/12/2026):
 *
 * - Shift (CSV, ";", Windows-1252): Data; Descrição; Uni. de coleta; Pagamento; Valor.
 * - Vendas Cielo ("Detalhado de vendas Cielo", xlsx): cabeçalho na linha 10, totalizador nas linhas 7–8.
 * - Recebíveis Cielo ("Recebíveis Detalhado - Lançamentos", xlsx): idem.
 *
 * Os identificadores (estabelecimento, NSU/DOC, autorização, código da venda, ID Pix) são lidos como
 * texto e gravados como vieram. Valores viram centavos na chegada.
 */
import { celulaVazia, dataDaCelula, textoDaCelula, valorDaCelula, type Celula } from "./celulas";
import type { Grade } from "./arquivo";
import {
  autorizacaoComparavel, detectarEvento, docComparavel, inteiroOuNulo, interpretarFormaShift, modalidadeCielo,
  normalizarBandeira, nsuComparavel, semAcento, unidadeComparavel,
} from "@/lib/dominio/normalizacao";
import { NOME_TIPO } from "./tipos";
import type {
  ErroLinha, Leitura, LeituraQualquer, Periodo, RegistroCieloVenda, RegistroRecebivel, RegistroShift, TipoArquivo,
} from "./tipos";
import type { Centavos } from "@/lib/moeda";
import { formatarBRL, somarCentavos } from "@/lib/moeda";

/** Colunas do Shift com nomes diferentes conforme a exportação (o primeiro presente vale). */
const COLUNA_UNIDADE_SHIFT = ["UNI. DE COLETA", "UNIDADE DE COLETA"];
/** Coluna opcional da exportação nova do Shift (158710.csv, 03/12/2026). */
const COLUNA_DOC_SHIFT = "NUMERO DOC TED";

/**
 * Colunas que identificam cada leiaute (normalizadas por semAcento). Uma lista dentro da lista
 * são nomes alternativos da mesma coluna.
 */
const ASSINATURAS: Record<TipoArquivo, (string | string[])[]> = {
  shift_vendas: ["DATA", "DESCRICAO", COLUNA_UNIDADE_SHIFT, "PAGAMENTO", "VALOR"],
  cielo_vendas: ["DATA DA VENDA", "ESTABELECIMENTO", "VALOR BRUTO", "STATUS DA VENDA", "NSU/DOC"],
  cielo_recebiveis: ["DATA DE PAGAMENTO", "ESTABELECIMENTO", "TIPO DE LANCAMENTO", "VALOR LIQUIDO", "STATUS DE PAGAMENTO"],
};

const LINHAS_BUSCA_CABECALHO = 40;

export class ErroLeiaute extends Error {}

interface Cabecalho {
  tipo: TipoArquivo;
  indice: number;
  colunas: Map<string, number>;
}

function mapaColunas(linha: Celula[]): Map<string, number> {
  const m = new Map<string, number>();
  linha.forEach((c, i) => {
    const nome = semAcento(textoDaCelula(c));
    if (nome && !m.has(nome)) m.set(nome, i);
  });
  return m;
}

/** Procura, nas primeiras linhas, um cabeçalho com todas as colunas de algum leiaute. */
export function localizarCabecalho(grade: Grade): Cabecalho | null {
  const limite = Math.min(grade.linhas.length, LINHAS_BUSCA_CABECALHO);
  for (let i = 0; i < limite; i++) {
    const colunas = mapaColunas(grade.linhas[i]);
    for (const tipo of Object.keys(ASSINATURAS) as TipoArquivo[]) {
      const temTodas = ASSINATURAS[tipo].every((c) => (Array.isArray(c) ? c.some((a) => colunas.has(a)) : colunas.has(c)));
      if (temTodas) return { tipo, indice: i, colunas };
    }
  }
  return null;
}

function leitorDeLinha(linha: Celula[], colunas: Map<string, number>) {
  const cel = (nome: string): Celula => {
    const i = colunas.get(nome);
    return i === undefined ? null : linha[i];
  };
  return { cel, txt: (nome: string) => textoDaCelula(cel(nome)) };
}

function periodoDe(datas: (string | null)[]): Periodo | null {
  const validas = datas.filter((d): d is string => Boolean(d)).sort();
  if (validas.length === 0) return null;
  return { inicio: validas[0], fim: validas[validas.length - 1] };
}

/** Data obrigatória; acumula o erro e devolve null quando falta ou é inválida. */
function dataObrigatoria(c: Celula, rotulo: string, motivos: string[]): string | null {
  const r = dataDaCelula(c);
  if (r.ok) return r.valor;
  motivos.push(`${rotulo}: ${r.erro}`);
  return null;
}

function dataOpcional(c: Celula, rotulo: string, motivos: string[]): string | null {
  if (celulaVazia(c)) return null;
  return dataObrigatoria(c, rotulo, motivos);
}

function valorObrigatorio(c: Celula, rotulo: string, motivos: string[]): Centavos | null {
  const r = valorDaCelula(c);
  if (r.ok) return r.valor.centavos;
  motivos.push(`${rotulo}: ${r.erro}`);
  return null;
}

/**
 * O Shift exporta valores abaixo de R$ 1,00 sem o zero da parte inteira: ",95" é R$ 0,95 e ",05"
 * é R$ 0,05 (exportação de 01–11/12/2026). Só aqui o zero é completado; o
 * resto (sinal, "R$", 1 ou 2 casas) continua a cargo do parser comum, e o que ele recusar
 * mantém a mensagem com o texto original.
 */
function valorObrigatorioShift(c: Celula, motivos: string[]): Centavos | null {
  if (typeof c === "string") {
    const completo = textoDaCelula(c).replace(/^([^\d,]*),(?=\d{1,2}$)/, (_, antes: string) => `${antes}0,`);
    const r = valorDaCelula(completo);
    if (r.ok) return r.valor.centavos;
  }
  return valorObrigatorio(c, "Valor", motivos);
}

function linhaVazia(linha: Celula[]): boolean {
  return linha.every(celulaVazia);
}

/** Ordinal de ocorrência de uma chave base dentro do mesmo arquivo (linhas idênticas são registros distintos). */
function contadorOrdinal() {
  const vistos = new Map<string, number>();
  return (base: string) => {
    const n = (vistos.get(base) ?? 0) + 1;
    vistos.set(base, n);
    return `${base}|#${n}`;
  };
}

// ---------------------------------------------------------------------------------------------
// Shift
// ---------------------------------------------------------------------------------------------

export function lerShift(grade: Grade, cab: Cabecalho): Leitura<"shift_vendas"> {
  const registros: RegistroShift[] = [];
  const erros: ErroLinha[] = [];
  const ordinal = contadorOrdinal();
  const formasFora = new Map<string, number>();
  const colunaUnidade = COLUNA_UNIDADE_SHIFT.find((c) => cab.colunas.has(c))!;
  const temDoc = cab.colunas.has(COLUNA_DOC_SHIFT);

  for (let i = cab.indice + 1; i < grade.linhas.length; i++) {
    const linha = grade.linhas[i];
    if (linhaVazia(linha)) continue;
    const numero = i + 1;
    const { cel, txt } = leitorDeLinha(linha, cab.colunas);
    const motivos: string[] = [];
    const data = dataObrigatoria(cel("DATA"), "Data", motivos);
    const valor = valorObrigatorioShift(cel("VALOR"), motivos);
    const descricao = txt("DESCRICAO");
    const unidade = txt(colunaUnidade);
    const pagamento = txt("PAGAMENTO");
    if (!unidade) motivos.push("Uni. de coleta vazia");
    if (!pagamento) motivos.push("Pagamento vazio");
    if (motivos.length || data === null || valor === null) {
      erros.push({ linha: numero, motivo: motivos.join("; ") });
      continue;
    }
    const os = /O\.S\.:?\s*([0-9][0-9-]*)/i.exec(descricao)?.[1] ?? "";
    const forma = interpretarFormaShift(pagamento);
    if (forma.modalidade === "outro") formasFora.set(pagamento, (formasFora.get(pagamento) ?? 0) + 1);
    // A chave não inclui o DOC: a mesma linha reimportada no leiaute novo casa com o lote antigo.
    const base = [data, os || semAcento(descricao), unidadeComparavel(unidade), semAcento(pagamento), valor].join("|");
    registros.push({
      linha: numero, chave: ordinal(base), data_venda: data, os, descricao, unidade, pagamento,
      modalidade: forma.modalidade, bandeira: forma.bandeira, parcelas: forma.parcelas, valor,
      // Texto como veio (zeros à esquerda, letras, "-"); null = coluna ausente (leiaute antigo).
      doc_ted: temDoc ? textoDaCelula(cel(COLUNA_DOC_SHIFT)) : null,
      doc_confirmavel: false,
    });
  }

  // Identidade confirmada para complementar o DOC num registro já gravado: a chave sem o ordinal é
  // única no arquivo, ou todas as linhas que a repetem têm o mesmo DOC (a ordem não importa).
  const docsPorBase = new Map<string, Set<string | null>>();
  for (const r of registros) {
    const b = r.chave.replace(/\|#\d+$/, "");
    docsPorBase.set(b, (docsPorBase.get(b) ?? new Set()).add(r.doc_ted));
  }
  for (const r of registros) {
    r.doc_confirmavel = r.doc_ted !== null && docsPorBase.get(r.chave.replace(/\|#\d+$/, ""))!.size === 1;
  }

  const avisos: string[] = [];
  if (temDoc) {
    const cartaoComDoc = registros.filter((r) => (r.modalidade === "credito" || r.modalidade === "debito") && docComparavel(r.doc_ted)).length;
    const pixComDoc = registros.filter((r) => r.modalidade === "pix" && docComparavel(r.doc_ted)).length;
    avisos.push(`Numero DOC TED: ${cartaoComDoc} linha(s) de cartão com código (cruzado com a autorização Cielo).`);
    if (pixComDoc) avisos.push(`Numero DOC TED: ${pixComDoc} linha(s) de Pix com identificador, gravado mas sem uso no vínculo automático (não há campo Cielo equivalente comprovado).`);
    const naoConfirmaveis = registros.filter((r) => r.doc_ted !== null && !r.doc_confirmavel).length;
    if (naoConfirmaveis) avisos.push(`${naoConfirmaveis} linha(s) repetidas com DOC diferente: se já existirem de um arquivo anterior, o DOC não é complementado.`);
  }
  const dinheiro = registros.filter((r) => r.modalidade === "dinheiro").length;
  if (dinheiro) avisos.push(`${dinheiro} pagamento(s) em dinheiro: importados, mas fora da conciliação com a Cielo.`);
  for (const [forma, n] of formasFora) {
    avisos.push(`Forma de pagamento não reconhecida "${forma}" (${n} linha(s)): importada, mas fora da conciliação.`);
  }
  return {
    tipo: "shift_vendas", registros, erros, periodo: periodoDe(registros.map((r) => r.data_venda)),
    campoPeriodo: "data da venda", periodoVendas: null, avisos,
  };
}

// ---------------------------------------------------------------------------------------------
// Cielo: totalizador (linhas acima do cabeçalho)
// ---------------------------------------------------------------------------------------------

interface Totalizador {
  quantidade: number | null;
  bruto: Centavos | null;
}

/** Lê "Quantidade de …" e "Valor bruto" da linha logo abaixo dos rótulos do totalizador. */
export function lerTotalizador(grade: Grade, ateLinha: number): Totalizador | null {
  for (let i = 0; i < ateLinha - 1; i++) {
    const rotulos = grade.linhas[i].map((c) => semAcento(textoDaCelula(c)));
    const iQtd = rotulos.findIndex((r) => r.startsWith("QUANTIDADE DE"));
    const iBruto = rotulos.indexOf("VALOR BRUTO");
    if (iQtd < 0 || iBruto < 0) continue;
    const valores = grade.linhas[i + 1] ?? [];
    const qtdTxt = textoDaCelula(valores[iQtd]).replace(/\D/g, "");
    const bruto = valorDaCelula(valores[iBruto]);
    return { quantidade: qtdTxt ? Number(qtdTxt) : null, bruto: bruto.ok ? bruto.valor.centavos : null };
  }
  return null;
}

function conferirTotalizador(tot: Totalizador | null, linhasLidas: number, bruto: Centavos, avisos: string[]) {
  if (!tot) {
    avisos.push("Totalizador do relatório não encontrado: a conferência de quantidade e valor não foi feita.");
    return;
  }
  if (tot.quantidade !== null && tot.quantidade !== linhasLidas) {
    avisos.push(`O totalizador informa ${tot.quantidade} linha(s), mas foram lidas ${linhasLidas}.`);
  }
  if (tot.bruto !== null && tot.bruto !== bruto) {
    avisos.push(`O totalizador informa ${formatarBRL(tot.bruto)} de valor bruto, mas as linhas somam ${formatarBRL(bruto)}.`);
  }
}

/** Chave da transação Cielo. Pix: ID Pix (end-to-end do Bacen); cartão: EC + data + NSU + autorização. */
export function chaveTransacao(p: {
  estabelecimento: string; data_venda: string | null; nsu: string; autorizacao: string; id_pix: string; modalidade: string;
}): string | null {
  const ec = p.estabelecimento.replace(/\D/g, "");
  if (p.modalidade === "pix" && p.id_pix) return `${ec}|PIX|${p.id_pix.trim().toUpperCase()}`;
  const nsu = nsuComparavel(p.nsu);
  if (!ec || !p.data_venda || !nsu) return null;
  return `${ec}|${p.data_venda}|${nsu}|${autorizacaoComparavel(p.autorizacao)}`;
}

// ---------------------------------------------------------------------------------------------
// Vendas Cielo
// ---------------------------------------------------------------------------------------------

export function lerCieloVendas(grade: Grade, cab: Cabecalho): Leitura<"cielo_vendas"> {
  const registros: RegistroCieloVenda[] = [];
  const erros: ErroLinha[] = [];
  const chaves = new Map<string, number>();

  for (let i = cab.indice + 1; i < grade.linhas.length; i++) {
    const linha = grade.linhas[i];
    if (linhaVazia(linha)) continue;
    const numero = i + 1;
    const { cel, txt } = leitorDeLinha(linha, cab.colunas);
    const motivos: string[] = [];
    const data = dataObrigatoria(cel("DATA DA VENDA"), "Data da venda", motivos);
    const valor = valorObrigatorio(cel("VALOR BRUTO"), "Valor bruto", motivos);
    const estabelecimento = txt("ESTABELECIMENTO");
    const nsu = txt("NSU/DOC");
    if (!estabelecimento) motivos.push("Estabelecimento vazio");
    const forma = txt("FORMA DE PAGAMENTO");
    const modalidade = modalidadeCielo(forma);
    const id_pix = txt("ID PIX");
    const autorizacao = txt("CODIGO DE AUTORIZACAO");
    const chave = chaveTransacao({ estabelecimento, data_venda: data, nsu, autorizacao, id_pix, modalidade });
    if (!chave && motivos.length === 0) motivos.push("Sem NSU/DOC nem ID Pix: a venda não pode ser identificada");
    if (motivos.length || data === null || valor === null || !chave) {
      erros.push({ linha: numero, motivo: motivos.join("; ") });
      continue;
    }
    const repetida = chaves.get(chave);
    if (repetida) {
      erros.push({ linha: numero, motivo: `mesma venda da linha ${repetida} (estabelecimento, data, NSU e autorização iguais)` });
      continue;
    }
    chaves.set(chave, numero);
    const parcelasTxt = inteiroOuNulo(txt("QUANTIDADE TOTAL DE PARCELAS"));
    const status = txt("STATUS DA VENDA");
    registros.push({
      linha: numero, chave_transacao: chave, estabelecimento, cnpj: txt("CPF/CNPJ DO ESTABELECIMENTO"), data_venda: data,
      hora_venda: txt("HORA DA VENDA"), forma_pagamento: forma, modalidade, bandeira: normalizarBandeira(txt("BANDEIRA")),
      parcelas: parcelasTxt && parcelasTxt > 0 ? parcelasTxt : 1, valor, status_venda: status, motivo: txt("MOTIVO"),
      canal: txt("CANAL DA VENDA"), captura: txt("TIPO DE CAPTURA"), maquina: txt("NUMERO DA MAQUINA"), nsu, autorizacao,
      cartao: txt("NUMERO DO CARTAO"), pedido: txt("NUMERO DO PEDIDO"), tid: txt("TID"), id_pix, txid: txt("TXID"),
      evento: detectarEvento(status),
    });
  }

  const avisos: string[] = [];
  conferirTotalizador(
    lerTotalizador(grade, cab.indice), registros.length + erros.length, somarCentavos(registros.map((r) => r.valor)), avisos,
  );
  const naoAprovadas = registros.filter((r) => semAcento(r.status_venda) !== "APROVADA").length;
  if (naoAprovadas) avisos.push(`${naoAprovadas} venda(s) com status diferente de "Aprovada": importadas e sinalizadas, fora da conciliação.`);
  const filtroPix = grade.linhas.slice(0, cab.indice).map((l) => l.map(textoDaCelula).join(" ")).join(" ");
  if (/Visualizar vendas Pix:\s*N[ãa]o/i.test(filtroPix)) {
    avisos.push('O relatório foi exportado com "Visualizar vendas Pix: Não": as vendas Pix deste dia não estão no arquivo.');
  }
  return {
    tipo: "cielo_vendas", registros, erros, periodo: periodoDe(registros.map((r) => r.data_venda)),
    campoPeriodo: "data da venda", periodoVendas: null, avisos,
  };
}

// ---------------------------------------------------------------------------------------------
// Recebíveis Cielo
// ---------------------------------------------------------------------------------------------

/**
 * Situação do lançamento. Só "Pago" comprova a liquidação (único status observado na amostra, com data de
 * pagamento preenchida). Qualquer outro status fica como previsto: o leiaute não comprova a liquidação.
 */
export function situacaoDoStatus(status: string): "liquidado" | "previsto" {
  return semAcento(status) === "PAGO" ? "liquidado" : "previsto";
}

export function lerCieloRecebiveis(grade: Grade, cab: Cabecalho): Leitura<"cielo_recebiveis"> {
  const registros: RegistroRecebivel[] = [];
  const erros: ErroLinha[] = [];
  const chaves = new Map<string, number>();
  const ordinal = contadorOrdinal();

  for (let i = cab.indice + 1; i < grade.linhas.length; i++) {
    const linha = grade.linhas[i];
    if (linhaVazia(linha)) continue;
    const numero = i + 1;
    const { cel, txt } = leitorDeLinha(linha, cab.colunas);
    const motivos: string[] = [];
    const data_pagamento = dataOpcional(cel("DATA DE PAGAMENTO"), "Data de pagamento", motivos);
    const data_prevista = dataOpcional(cel("DATA PREVISTA DE PAGAMENTO"), "Data prevista de pagamento", motivos);
    const data_lancamento = dataOpcional(cel("DATA DO LANCAMENTO"), "Data do lançamento", motivos);
    const data_venda = dataOpcional(cel("DATA DA VENDA"), "Data da venda", motivos);
    const bruto = valorObrigatorio(cel("VALOR BRUTO"), "Valor bruto", motivos);
    const liquido = valorObrigatorio(cel("VALOR LIQUIDO"), "Valor líquido", motivos);
    const taxaCel = cel("TAXA/TARIFA");
    const taxa = celulaVazia(taxaCel) ? 0 : valorObrigatorio(taxaCel, "Taxa/tarifa", motivos);
    const estabelecimento = txt("ESTABELECIMENTO");
    const status = txt("STATUS DE PAGAMENTO");
    const tipo = txt("TIPO DE LANCAMENTO");
    if (!estabelecimento) motivos.push("Estabelecimento vazio");
    if (!status) motivos.push("Status de pagamento vazio");
    if (!data_pagamento && !data_prevista && motivos.length === 0) motivos.push("Sem data de pagamento nem data prevista");
    const situacao = situacaoDoStatus(status);
    if (situacao === "liquidado" && !data_pagamento && motivos.length === 0) motivos.push('Status "Pago" sem data de pagamento');
    if (bruto !== null && liquido !== null && taxa !== null && bruto + taxa !== liquido) {
      motivos.push(`bruto (${formatarBRL(bruto)}) + taxa (${formatarBRL(taxa)}) difere do líquido (${formatarBRL(liquido)})`);
    }
    if (motivos.length || bruto === null || liquido === null || taxa === null) {
      erros.push({ linha: numero, motivo: motivos.join("; ") });
      continue;
    }

    const forma = txt("FORMA DE PAGAMENTO");
    const modalidade = modalidadeCielo(forma);
    const nsu = txt("NSU/DOC");
    const autorizacao = txt("CODIGO DA AUTORIZACAO");
    const id_pix = txt("ID PIX");
    const ehVenda = semAcento(tipo).startsWith("VENDA");
    const chave_transacao = ehVenda
      ? chaveTransacao({ estabelecimento, data_venda, nsu, autorizacao, id_pix, modalidade })
      : null;
    const numero_parcela = inteiroOuNulo(txt("NUMERO DA PARCELA"));
    const total_parcelas = inteiroOuNulo(txt("QUANTIDADE TOTAL DE PARCELAS"));
    const totalCel = cel("VALOR TOTAL DA TRANSACAO");
    const totalConv = celulaVazia(totalCel) ? null : valorDaCelula(totalCel);
    const valor_total_transacao = totalConv && totalConv.ok && totalConv.valor.centavos !== 0 ? totalConv.valor.centavos : null;
    const chave_ur = txt("CODIGO DA CHAVE UR");

    let chave: string;
    if (chave_transacao) {
      chave = `${chave_transacao}|P${numero_parcela ?? 1}|${semAcento(tipo)}`;
      const repetida = chaves.get(chave);
      if (repetida) {
        erros.push({ linha: numero, motivo: `mesmo lançamento da linha ${repetida} (venda, parcela e tipo iguais)` });
        continue;
      }
      chaves.set(chave, numero);
    } else {
      // Lançamento sem venda identificável (cessão, tarifa, ajuste): identidade pelo conteúdo.
      chave = ordinal(
        [estabelecimento, "AJ", semAcento(tipo), data_lancamento, data_pagamento ?? data_prevista, normalizarBandeira(txt("BANDEIRA")), bruto, chave_ur].join("|"),
      );
    }

    registros.push({
      linha: numero, chave, chave_transacao, estabelecimento, data_pagamento, data_lancamento, data_prevista,
      tipo_lancamento: tipo, forma_pagamento: forma, modalidade, bandeira: normalizarBandeira(txt("BANDEIRA")),
      bruto, taxa, liquido, status_pagamento: status, situacao, data_venda, hora_venda: txt("HORA DA VENDA"),
      autorizacao, nsu, codigo_venda: txt("CODIGO DA VENDA"), tid: txt("TID"), id_pix, txid: txt("TXID"),
      id_pagamento_pix: txt("ID DE PAGAMENTO PIX"), cartao: txt("NUMERO DO CARTAO"), numero_parcela, total_parcelas,
      valor_total_transacao, maquina: txt("NUMERO DA MAQUINA"), lote_cielo: txt("NUMERO DO LOTE"), chave_ur,
      banco: txt("BANCO"), agencia: txt("AGENCIA"), conta: txt("CONTA"), eh_ajuste: !chave_transacao,
      evento: detectarEvento(tipo, status, txt("DESCRICAO")),
    });
  }

  const avisos: string[] = [];
  conferirTotalizador(
    lerTotalizador(grade, cab.indice), registros.length + erros.length, somarCentavos(registros.map((r) => r.bruto)), avisos,
  );
  const ajustes = registros.filter((r) => r.eh_ajuste);
  if (ajustes.length) {
    const tipos = [...new Set(ajustes.map((r) => r.tipo_lancamento))].join(", ");
    avisos.push(
      `${ajustes.length} lançamento(s) sem venda identificável (${tipos}), total ${formatarBRL(somarCentavos(ajustes.map((r) => r.liquido)))}: ` +
        "importados como ajustes, sem vínculo com venda.",
    );
  }
  const previstos = registros.filter((r) => r.situacao === "previsto").length;
  if (previstos) avisos.push(`${previstos} lançamento(s) sem status "Pago": ficam como previstos, não como liquidados.`);
  return {
    tipo: "cielo_recebiveis", registros, erros,
    periodo: periodoDe(registros.map((r) => r.data_pagamento ?? r.data_prevista)),
    campoPeriodo: "data de pagamento (ou prevista)",
    periodoVendas: periodoDe(registros.map((r) => r.data_venda)), avisos,
  };
}

export function lerConteudo(grade: Grade, tipoEsperado?: TipoArquivo): LeituraQualquer {
  const cab = localizarCabecalho(grade);
  if (!cab) {
    throw new ErroLeiaute(
      "Leiaute não reconhecido. Envie a exportação do Shift (Data; Descrição; Uni. de coleta; Pagamento; Valor), " +
        'o "Detalhado de vendas Cielo" ou o "Recebíveis Detalhado - Lançamentos".',
    );
  }
  if (tipoEsperado && cab.tipo !== tipoEsperado) {
    throw new ErroLeiaute(`O arquivo tem o leiaute de "${NOME_TIPO[cab.tipo]}", não o de "${NOME_TIPO[tipoEsperado]}".`);
  }
  switch (cab.tipo) {
    case "shift_vendas":
      return lerShift(grade, cab);
    case "cielo_vendas":
      return lerCieloVendas(grade, cab);
    case "cielo_recebiveis":
      return lerCieloRecebiveis(grade, cab);
  }
}
