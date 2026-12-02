/**
 * Motor de conciliação. Casos SINTÉTICOS (montados aqui) e, no fim, um caso com as amostras REAIS
 * (pulado se elas não estiverem na máquina).
 */
import { describe, expect, it } from "vitest";
import { conciliar, unidadeDaTransacao, type TransacaoCielo, type VendaShift, type VinculoEstabelecimento } from "./motor";
import { lerGrade } from "@/lib/importacao/arquivo";
import { lerConteudo } from "@/lib/importacao/leitores";
import { lerAmostra, temAmostras } from "@/lib/importacao/amostrasReais";
import type { Leitura } from "@/lib/importacao/tipos";

const UNI_A = "UNIDADE A - CNES 0000001";
const UNI_B = "UNIDADE B - CNES 0000002";
const VINCULOS: VinculoEstabelecimento[] = [
  { estabelecimento: "1000000001", maquina: "", unidade: UNI_A, confirmado: true },
  { estabelecimento: "1000000002", maquina: "", unidade: UNI_B, confirmado: true },
  { estabelecimento: "1000000003", maquina: "", unidade: UNI_A, confirmado: false },
];

let seq = 0;
function shift(p: Partial<VendaShift>): VendaShift {
  return { id: `s${++seq}`, data_venda: "2026-12-01", unidade: UNI_A, modalidade: "debito", bandeira: "VISA", parcelas: 1, valor: 8950, ...p };
}
function cielo(p: Partial<TransacaoCielo>): TransacaoCielo {
  return {
    id: `t${++seq}`, estabelecimento: "1000000001", maquina: "00000011", data_venda: "2026-12-01", modalidade: "debito",
    bandeira: "VISA", parcelas: 1, valor: 8950, status_venda: "Aprovada", evento: null, ...p,
  };
}

describe("conciliar (sintético)", () => {
  it("vínculo inequívoco: todos os atributos iguais e candidato único nos dois lados", () => {
    const s = shift({ modalidade: "credito", bandeira: "MASTERCARD", parcelas: 3, valor: 28300 });
    const t = cielo({ modalidade: "credito", bandeira: "MASTERCARD", parcelas: 3, valor: 28300 });
    const r = conciliar([s], [t], VINCULOS);
    expect(r.propostas).toEqual([expect.objectContaining({ shift_id: s.id, transacao_id: t.id, status: "conciliada", diferencas: [] })]);
    expect(r.pendentes).toEqual([]);
    expect(r.semCorrespondenciaCielo).toEqual([]);
  });

  it("caso ambíguo: duas vendas iguais nos dois lados ficam pendentes, sem vínculo automático", () => {
    const s1 = shift({});
    const s2 = shift({});
    const t1 = cielo({});
    const t2 = cielo({ maquina: "00000012" });
    const r = conciliar([s1, s2], [t1, t2], VINCULOS);
    expect(r.propostas).toEqual([]);
    expect(r.pendentes.map((p) => p.shift_id)).toEqual([s1.id, s2.id]);
    expect(r.pendentes[0].candidatos).toEqual([t1.id, t2.id]);
    expect(r.semCorrespondenciaCielo.map((x) => x.motivo)).toEqual(["pendente", "pendente"]);
  });

  it("uma transação que atende a duas vendas do Shift também fica pendente", () => {
    const s1 = shift({});
    const s2 = shift({});
    const t = cielo({});
    const r = conciliar([s1, s2], [t], VINCULOS);
    expect(r.propostas).toEqual([]);
    expect(r.pendentes).toHaveLength(2);
  });

  it("data e valor iguais não bastam: unidade diferente não vincula", () => {
    const s = shift({ unidade: UNI_B });
    const t = cielo({ estabelecimento: "1000000001" });
    const r = conciliar([s], [t], VINCULOS);
    expect(r.propostas).toEqual([]);
    expect(r.semCorrespondenciaShift).toEqual([s.id]);
    expect(r.semCorrespondenciaCielo).toEqual([{ id: t.id, motivo: "sem_candidato" }]);
  });

  it("estabelecimento com vínculo não confirmado não concilia", () => {
    const s = shift({});
    const t = cielo({ estabelecimento: "1000000003" });
    const r = conciliar([s], [t], VINCULOS);
    expect(r.propostas).toEqual([]);
    expect(r.semCorrespondenciaCielo).toEqual([{ id: t.id, motivo: "estabelecimento_sem_unidade" }]);
  });

  it("divergência: candidato único com forma de pagamento diferente vira divergente, não conciliada", () => {
    const s = shift({ modalidade: "debito", bandeira: "VISA" });
    const t = cielo({ modalidade: "credito", bandeira: "VISA", parcelas: 1 });
    const r = conciliar([s], [t], VINCULOS);
    expect(r.propostas).toEqual([
      expect.objectContaining({ status: "divergente", diferencas: ["modalidade: Shift débito × Cielo crédito"] }),
    ]);
  });

  it("parcelas diferentes também são divergência", () => {
    const s = shift({ modalidade: "credito", bandeira: "VISA", parcelas: 2 });
    const t = cielo({ modalidade: "credito", bandeira: "VISA", parcelas: 3 });
    expect(conciliar([s], [t], VINCULOS).propostas[0]).toMatchObject({ status: "divergente", diferencas: ["parcelas: Shift 2x × Cielo 3x"] });
  });

  it("venda não aprovada, cancelada ou contestada e pagamento em dinheiro ficam fora", () => {
    const s = shift({ modalidade: "dinheiro", bandeira: "" });
    const t1 = cielo({ status_venda: "Não aprovada" });
    const t2 = cielo({ evento: "cancelamento" });
    const t3 = cielo({ evento: "chargeback" });
    const r = conciliar([s], [t1, t2, t3], VINCULOS);
    expect(r.foraShift).toEqual([s.id]);
    expect(r.foraCielo).toEqual([t1.id, t2.id, t3.id]);
    expect(r.propostas).toEqual([]);
  });

  it("vínculo por máquina tem precedência sobre o vínculo geral do estabelecimento", () => {
    const vinculos: VinculoEstabelecimento[] = [
      { estabelecimento: "1000000001", maquina: "", unidade: UNI_A, confirmado: true },
      { estabelecimento: "1000000001", maquina: "00000013", unidade: UNI_B, confirmado: true },
    ];
    expect(unidadeDaTransacao(cielo({ maquina: "00000013" }), vinculos)).toBe("UNIDADE B - CNES 0000002");
    expect(unidadeDaTransacao(cielo({ maquina: "00000011" }), vinculos)).toBe("UNIDADE A - CNES 0000001");
  });
});

describe.skipIf(!temAmostras)("conciliar (amostras reais: Shift 19/11 × recebíveis pagos em 19/11)", () => {
  it("os 2 Pix de 19/11 do EC 3004441413 vinculam a 2 vendas Pix de Eldorado II (R$ 167,00 e R$ 40,00) SE o EC for confirmado como Eldorado II", async () => {
    const a = lerAmostra("shift");
    const b = lerAmostra("recebiveis");
    const shiftL = lerConteudo(await lerGrade(a.nome, a.conteudo)) as Leitura<"shift_vendas">;
    const recL = lerConteudo(await lerGrade(b.nome, b.conteudo)) as Leitura<"cielo_recebiveis">;
    const vendas: VendaShift[] = shiftL.registros.map((r) => ({ ...r, id: r.os ? `${r.os}|${r.chave}` : r.chave }));
    const transacoes: TransacaoCielo[] = recL.registros
      .filter((r) => r.chave_transacao && r.data_venda)
      .map((r) => ({
        id: r.chave_transacao!, estabelecimento: r.estabelecimento, maquina: r.maquina || null, data_venda: r.data_venda!,
        modalidade: r.modalidade, bandeira: r.bandeira, parcelas: r.total_parcelas ?? 1,
        valor: r.valor_total_transacao ?? r.bruto, status_venda: null, evento: r.evento,
      }));
    // HIPÓTESE de teste, não confirmada: o destino do Pix (CNPJ …0003-18) e os valores apontam para Eldorado II.
    const hipotese: VinculoEstabelecimento[] = [
      { estabelecimento: "3004441413", maquina: "", unidade: "UNIDADE ELDORADO II - CNES 0394947", confirmado: true },
    ];
    const r = conciliar(vendas, transacoes, hipotese);
    const porId = new Map(vendas.map((v) => [v.id, v]));
    expect(r.propostas.map((p) => {
      const v = porId.get(p.shift_id)!;
      return [v.unidade, v.modalidade, v.valor, p.status];
    }).sort((a, b) => Number(b[2]) - Number(a[2]))).toEqual([
      ["UNIDADE ELDORADO II - CNES 0394947", "pix", 16700, "conciliada"],
      ["UNIDADE ELDORADO II - CNES 0394947", "pix", 4000, "conciliada"],
    ]);
    expect(new Set(r.propostas.map((p) => p.shift_id)).size).toBe(2);
    expect(r.propostas.every((p) => p.transacao_id.startsWith("3004441413|PIX|E"))).toBe(true);
    expect(new Set(r.propostas.map((p) => p.transacao_id)).size).toBe(2);
    // Sem o vínculo confirmado, nada concilia.
    expect(conciliar(vendas, transacoes, []).propostas).toEqual([]);
    // As parcelas e débitos pagos em 19/11 são de vendas anteriores a 19/11: não há par no Shift desse dia.
    expect(r.semCorrespondenciaCielo.length).toBe(transacoes.length - 2);
  });
});
