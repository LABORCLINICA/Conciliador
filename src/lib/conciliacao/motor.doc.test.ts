/**
 * Regra do código de autorização ("Numero DOC TED" do Shift = autorização Cielo). Casos SINTÉTICOS,
 * com identificadores fictícios. O caso real que inspirou o primeiro teste (duas linhas do Shift que
 * somam uma venda Cielo) está descrito em docs/AMOSTRAS.md.
 */
import { describe, expect, it } from "vitest";
import { CRITERIO_DOC, conciliar, unidadeDaTransacao, unidadesDaTransacao, type TransacaoCielo, type VendaShift, type VinculoEstabelecimento } from "./motor";

const UNI_A = "UNIDADE A - CNES 0000001";
const UNI_B = "UNIDADE B - CNES 0000002";
const EC = "1000000001";
const EC_SEM = "1000000009";
const DEPARA: VinculoEstabelecimento[] = [
  { estabelecimento: EC, maquina: "", unidade: UNI_A, confirmado: true },
  { estabelecimento: EC, maquina: "", unidade: UNI_B, confirmado: true },
];

let seq = 0;
function shift(p: Partial<VendaShift>): VendaShift {
  return { id: `s${++seq}`, data_venda: "2026-11-19", unidade: UNI_A, modalidade: "debito", bandeira: "VISA", parcelas: 1, valor: 2550, doc_ted: "900001", ...p };
}
function cielo(p: Partial<TransacaoCielo>): TransacaoCielo {
  return {
    id: `t${++seq}`, estabelecimento: EC, maquina: "00000011", data_venda: "2026-11-19", modalidade: "debito", bandeira: "VISA",
    parcelas: 1, valor: 11500, status_venda: "Aprovada", evento: null, autorizacao: "900001", ...p,
  };
}

describe("regra do código de autorização (sintético)", () => {
  it("duas linhas do Shift (25,50 + 89,50) com o mesmo DOC quitam uma venda Cielo de 115,00: vínculo agrupado", () => {
    const s1 = shift({ valor: 2550 });
    const s2 = shift({ valor: 8950 });
    const t = cielo({ valor: 11500 });
    const r = conciliar([s1, s2], [t], DEPARA);
    expect(r.propostas).toEqual([
      { shift_id: s1.id, transacao_id: t.id, status: "conciliada", criterio: CRITERIO_DOC, diferencas: [], grupo: `doc:${t.id}` },
      { shift_id: s2.id, transacao_id: t.id, status: "conciliada", criterio: CRITERIO_DOC, diferencas: [], grupo: `doc:${t.id}` },
    ]);
    expect(r.pendentes).toEqual([]);
    expect(r.semCorrespondenciaCielo).toEqual([]);
  });

  it("linha única com DOC = autorização: vínculo avulso (sem grupo); letras e zeros à esquerda são preservados", () => {
    const s = shift({ valor: 4000, doc_ted: "0a1b2c" });
    const t = cielo({ valor: 4000, autorizacao: "0A1B2C" });
    const r = conciliar([s], [t], DEPARA);
    expect(r.propostas).toEqual([expect.objectContaining({ shift_id: s.id, transacao_id: t.id, status: "conciliada", grupo: undefined })]);
    // "A1B2C" (sem o zero) não é o mesmo código.
    expect(conciliar([shift({ valor: 4000, doc_ted: "A1B2C" })], [cielo({ valor: 4000, autorizacao: "0A1B2C" })], DEPARA).propostas).toEqual([]);
  });

  it("caso ambíguo: duas vendas Cielo com o mesmo código, data e modalidade → pendente, sem vínculo", () => {
    const s1 = shift({ valor: 2550 });
    const s2 = shift({ valor: 8950 });
    const t1 = cielo({});
    const t2 = cielo({ maquina: "00000012" });
    const r = conciliar([s1, s2], [t1, t2], DEPARA);
    expect(r.propostas).toEqual([]);
    expect(r.pendentes.map((p) => p.shift_id)).toEqual([s1.id, s2.id]);
    expect(r.pendentes[0].motivo).toMatch(/2 vendas Cielo com o mesmo código de autorização e data/);
    expect(r.pendentes[0].candidatos).toEqual([t1.id, t2.id]);
    expect(r.semCorrespondenciaCielo.map((x) => x.motivo)).toEqual(["pendente", "pendente"]);
  });

  it("diferença de valor: soma do grupo ≠ venda Cielo → pendente com a diferença", () => {
    const s1 = shift({ valor: 2550 });
    const s2 = shift({ valor: 8900 });
    const r = conciliar([s1, s2], [cielo({ valor: 11500 })], DEPARA);
    expect(r.propostas).toEqual([]);
    expect(r.pendentes[0].motivo).toMatch(/2 linha\(s\) somando R\$ 114,50 × venda Cielo de R\$ 115,00 \(diferença de R\$ -0,50\)/);
  });

  it("sem de-para do EC (nenhum ou só não confirmado): o código, a data e o valor bastam para vincular", () => {
    const s = shift({ valor: 5020 });
    const t = cielo({ estabelecimento: EC_SEM, valor: 5020 });
    for (const depara of [[], [{ estabelecimento: EC_SEM, maquina: "", unidade: UNI_B, confirmado: false }]] as VinculoEstabelecimento[][]) {
      const r = conciliar([s], [t], depara);
      expect(r.propostas).toEqual([{ shift_id: s.id, transacao_id: t.id, status: "conciliada", criterio: CRITERIO_DOC, diferencas: [], grupo: undefined }]);
      expect(r.pendentes).toEqual([]);
      expect(r.semCorrespondenciaCielo).toEqual([]);
    }
  });

  it("de-para confirmado que não inclui a unidade da linha: vínculo divergente (a conferir), não pendente", () => {
    const soA: VinculoEstabelecimento[] = [{ estabelecimento: EC, maquina: "", unidade: UNI_A, confirmado: true }];
    const s = shift({ unidade: UNI_B, valor: 11500 });
    const r = conciliar([s], [cielo({})], soA);
    expect(r.propostas).toEqual([expect.objectContaining({ shift_id: s.id, status: "divergente", criterio: CRITERIO_DOC })]);
    expect(r.propostas[0].diferencas).toEqual([`unidade: ${UNI_B} fora do de-para confirmado do EC ${EC}`]);
  });

  it("mesmo código em duas unidades e cada uma fecha sozinha com a venda: dois grupos válidos → pendente", () => {
    const sa = shift({ unidade: UNI_A, valor: 11500 });
    const sb = shift({ unidade: UNI_B, valor: 11500 });
    const r = conciliar([sa, sb], [cielo({})], []);
    expect(r.propostas).toEqual([]);
    expect(r.pendentes.map((p) => p.shift_id)).toEqual([sa.id, sb.id]);
    expect(r.pendentes[0].motivo).toMatch(/mais de um grupo de linhas fecha com a venda Cielo de R\$ 115,00/);
  });

  it("mesmo código em duas unidades: só as linhas de uma unidade fecham → vínculo dessas; a outra linha fica pendente", () => {
    const a1 = shift({ unidade: UNI_A, valor: 2550 });
    const a2 = shift({ unidade: UNI_A, valor: 8950 });
    const b = shift({ unidade: UNI_B, valor: 4000 });
    const t = cielo({});
    const r = conciliar([a1, a2, b], [t], []);
    expect(r.propostas.map((p) => [p.shift_id, p.grupo])).toEqual([[a1.id, `doc:${t.id}`], [a2.id, `doc:${t.id}`]]);
    expect(r.pendentes).toEqual([expect.objectContaining({ shift_id: b.id, candidatos: [t.id] })]);
    expect(r.pendentes[0].motivo).toMatch(/fecha com 2 linha\(s\) de outra unidade/);
  });

  it("linhas de unidades diferentes cuja soma fecha com a venda: um vínculo agrupado", () => {
    const sa = shift({ unidade: UNI_A, valor: 2550 });
    const sb = shift({ unidade: UNI_B, valor: 8950 });
    const r = conciliar([sa, sb], [cielo({})], []);
    expect(r.propostas.map((p) => p.shift_id)).toEqual([sa.id, sb.id]);
    expect(r.pendentes).toEqual([]);
  });

  it("modalidade diferente com o mesmo código, data e valor: divergente", () => {
    const r = conciliar([shift({ valor: 11500, modalidade: "credito" })], [cielo({})], []);
    expect(r.propostas[0]).toMatchObject({ status: "divergente", criterio: CRITERIO_DOC, diferencas: ["modalidade: Shift crédito × Cielo débito"] });
  });

  it("bandeira diferente com o mesmo código e valor: vínculo divergente (a conferir), não conciliado", () => {
    const r = conciliar([shift({ valor: 11500, bandeira: "MASTERCARD" })], [cielo({})], DEPARA);
    expect(r.propostas[0]).toMatchObject({ status: "divergente", diferencas: ["bandeira: Shift MASTERCARD × Cielo VISA"] });
  });

  it("DOC vazio, hífen ou só zeros = sem identificador; NSU igual ao DOC não vincula", () => {
    for (const doc of ["", "-", "000000", null]) {
      const r = conciliar([shift({ valor: 11500, doc_ted: doc })], [cielo({ autorizacao: "000000" })], [{ estabelecimento: EC, maquina: "", unidade: UNI_A, confirmado: true }]);
      // Sem DOC, vale a regra por atributos (data, unidade, modalidade, bandeira, parcelas e valor): vincula, mas não pelo código.
      expect(r.propostas.every((p) => p.criterio !== CRITERIO_DOC)).toBe(true);
    }
    // DOC igual ao NSU (não à autorização) e atributos ambíguos (2 vendas iguais): nada vincula.
    const s = shift({ valor: 11500, doc_ted: "123456" });
    const t1 = cielo({ autorizacao: "AAA111" });
    const t2 = cielo({ autorizacao: "BBB222" });
    const comNsu = { ...t1, nsu: "123456" } as TransacaoCielo;
    const r = conciliar([s], [comNsu, t2], [{ estabelecimento: EC, maquina: "", unidade: UNI_A, confirmado: true }]);
    expect(r.propostas).toEqual([]);
    expect(r.pendentes[0].motivo).toMatch(/mesmos atributos/);
  });

  it("Pix: o DOC não é usado; vale a regra por atributos como antes", () => {
    const soA: VinculoEstabelecimento[] = [{ estabelecimento: EC, maquina: "", unidade: UNI_A, confirmado: true }];
    const s = shift({ modalidade: "pix", bandeira: "", valor: 16700, doc_ted: "E00000000202611190000ABCDEFGHIJ" });
    const t = cielo({ modalidade: "pix", bandeira: "", valor: 16700, autorizacao: "E00000000202611190000ABCDEFGHIJ" });
    const r = conciliar([s], [t], soA);
    expect(r.propostas).toEqual([expect.objectContaining({ shift_id: s.id, transacao_id: t.id, status: "conciliada" })]);
    expect(r.propostas[0].criterio).not.toBe(CRITERIO_DOC);
  });

  it("EC com várias unidades: a regra por atributos não usa o EC (unidade ambígua); a do código usa", () => {
    const t = cielo({});
    expect(unidadesDaTransacao(t, DEPARA)).toEqual([UNI_A, UNI_B]);
    expect(unidadeDaTransacao(t, DEPARA)).toBeNull();
    const semDoc = shift({ valor: 11500, doc_ted: null });
    expect(conciliar([semDoc], [t], DEPARA).propostas).toEqual([]);
    expect(conciliar([shift({ valor: 11500 })], [cielo({})], DEPARA).propostas).toHaveLength(1);
  });
});
