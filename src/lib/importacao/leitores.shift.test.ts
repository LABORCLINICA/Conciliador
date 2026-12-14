/** Leitor do Shift nos dois leiautes, com CSV SINTÉTICO (O.S., unidades e códigos fictícios). */
import { describe, expect, it } from "vitest";
import { lerGrade } from "./arquivo";
import { lerConteudo } from "./leitores";
import type { Leitura } from "./tipos";
import { docComparavel } from "@/lib/dominio/normalizacao";

/** Texto → bytes Windows-1252 (só Latin-1 aqui), como a exportação do Shift. */
function win1252(texto: string): ArrayBuffer {
  const b = new Uint8Array(texto.length);
  for (let i = 0; i < texto.length; i++) b[i] = texto.charCodeAt(i);
  return b.buffer;
}

async function ler(texto: string) {
  return lerConteudo(await lerGrade("shift.csv", win1252(texto))) as Leitura<"shift_vendas">;
}

const NOVO = [
  "",
  "Data;Descricao;Unidade de coleta;Pagamento;Valor;Numero DOC TED",
  '"19/11/2026";"Recebimento da O.S.: 900-00001-01";"UNIDADE A - CNES 0000001";"VISA - DEBITO";"25,5";"900001"',
  '"19/11/2026";"Recebimento da O.S.: 900-00002-01";"UNIDADE A - CNES 0000001";"VISA - DEBITO";"89,5";"900001"',
  '"19/11/2026";"Recebimento da O.S.: 900-00003-01";"UNIDADE B - CNES 0000002";"Master-3x Crédito";"300";"0A1B2C"',
  '"19/11/2026";"Recebimento da O.S.: 900-00004-01";"UNIDADE B - CNES 0000002";"PIX";"40";"00000"',
  '"19/11/2026";"Recebimento da O.S.: 900-00005-01";"UNIDADE B - CNES 0000002";"PIX";"10";"-"',
  '"19/11/2026";"Recebimento da O.S.: 900-00006-01";"UNIDADE B - CNES 0000002";"DINHEIRO";"7";""',
  // Mesma O.S., pagamento e valor duas vezes, com DOC diferente: identidade não confirmável.
  '"19/11/2026";"Recebimento da O.S.: 900-00007-01";"UNIDADE A - CNES 0000001";"VISA - DEBITO";"50";"111111"',
  '"19/11/2026";"Recebimento da O.S.: 900-00007-01";"UNIDADE A - CNES 0000001";"VISA - DEBITO";"50";"222222"',
].join("\n");

const ANTIGO = [
  "Data;Descrição;Uni. de coleta;Pagamento;Valor",
  "19/11/2026;Recebimento da O.S.: 900-00001-01;UNIDADE A - CNES 0000001;VISA - DEBITO;25,5",
  "19/11/2026;Recebimento da O.S.: 900-00002-01;UNIDADE A - CNES 0000001;VISA - DEBITO;89,5",
].join("\r\n");

describe("leitor do Shift", () => {
  it("leiaute novo: linha vazia antes do cabeçalho, Windows-1252, DOC preservado como texto", async () => {
    const l = await ler(NOVO);
    expect(l.tipo).toBe("shift_vendas");
    expect(l.erros).toEqual([]);
    expect(l.registros).toHaveLength(8);
    expect(l.registros.map((r) => r.doc_ted)).toEqual(["900001", "900001", "0A1B2C", "00000", "-", "", "111111", "222222"]);
    expect(l.registros[2]).toMatchObject({ pagamento: "Master-3x Crédito", modalidade: "credito", parcelas: 3, valor: 30000 });
    expect(l.registros.map((r) => docComparavel(r.doc_ted))).toEqual(["900001", "900001", "0A1B2C", null, null, null, "111111", "222222"]);
  });

  it("identidade confirmável só para linha única ou repetições com o mesmo DOC", async () => {
    const l = await ler(NOVO);
    expect(l.registros.map((r) => r.doc_confirmavel)).toEqual([true, true, true, true, true, true, false, false]);
    expect(l.avisos.join(" ")).toMatch(/2 linha\(s\) repetidas com DOC diferente/);
    expect(l.avisos.join(" ")).toMatch(/5 linha\(s\) de cartão com código/);
  });

  it("leiaute antigo continua aceito, sem DOC (null), e as chaves são as mesmas do novo", async () => {
    const antigo = await ler(ANTIGO);
    const novo = await ler(NOVO);
    expect(antigo.erros).toEqual([]);
    expect(antigo.registros.map((r) => [r.doc_ted, r.doc_confirmavel])).toEqual([[null, false], [null, false]]);
    expect(antigo.registros.map((r) => r.chave)).toEqual(novo.registros.slice(0, 2).map((r) => r.chave));
    expect(antigo.avisos.join(" ")).not.toMatch(/DOC/);
  });

  /** Uma linha do leiaute antigo por valor, todas iguais exceto o Valor. */
  function comValores(valores: string[]) {
    return [
      "Data;Descrição;Uni. de coleta;Pagamento;Valor",
      ...valores.map((v) => `04/12/2026;Recebimento da O.S.: 900-00001-01;UNIDADE A - CNES 0000001;DINHEIRO;${v}`),
    ].join("\r\n");
  }

  it("valor sem a parte inteira: ',95' = 0,95 e ',05' = 0,05, com a mesma chave da forma completa", async () => {
    const curto = await ler(comValores([",95", ",05"]));
    const completo = await ler(comValores(["0,95", "0,05"]));
    expect(curto.erros).toEqual([]);
    expect(curto.registros.map((r) => r.valor)).toEqual([95, 5]);
    expect(completo.registros.map((r) => r.valor)).toEqual([95, 5]);
    expect(curto.registros.map((r) => r.chave)).toEqual(completo.registros.map((r) => r.chave));
    // Também entre aspas (leiaute novo) e com sinal ou "R$", como o parser comum já aceita.
    const variantes = await ler(comValores(['",95"', "-,95", "R$ ,05", ",5"]));
    expect(variantes.erros).toEqual([]);
    expect(variantes.registros.map((r) => r.valor)).toEqual([95, -95, 5, 50]);
  });

  it("formatos já aceitos continuam iguais e vazios ou malformados continuam recusados", async () => {
    const aceitos = await ler(comValores(["1.234,56", "1234,5", "300", "0,95", "R$ 10,00"]));
    expect(aceitos.erros).toEqual([]);
    expect(aceitos.registros.map((r) => r.valor)).toEqual([123456, 123450, 30000, 95, 1000]);

    const recusados = [",", ",955", ",,95", "1,95,", "x,95", ".95", "0.95", ",9a", ", 95", "--,95"];
    const l = await ler(comValores([...recusados, ""]));
    expect(l.registros).toEqual([]);
    expect(l.erros.map((e) => e.motivo)).toEqual([
      ...recusados.map((v) => `Valor: valor inválido: "${v}"`),
      "Valor: sem valor",
    ]);
  });
});
