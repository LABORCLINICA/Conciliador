/** Exportação de correções para o Shift com dados SINTÉTICOS (O.S., EC, NSU, autorização e DOC fictícios). */
import { describe, expect, it } from "vitest";
import { COLUNAS_CORRECAO, correcoesParaShift, diferencaDoMotivo, montarPlanilhaCorrecoes } from "./correcoesShift";
import type { LinhaShiftView, LinhaTransacaoView } from "@/lib/consultas";

const UNI = "UNIDADE A - CNES 0000001";
function shift(id: string, p: Partial<LinhaShiftView>): LinhaShiftView {
  return {
    id, data_venda: "2026-11-19", os: `990-${id}`, descricao: "", unidade: UNI, pagamento: "VISA - DEBITO", modalidade: "debito", bandeira: "VISA",
    parcelas: 1, valor: "100.00", lote_id: "l", linha: 2, vinculo_id: `v-${id}`, status_conciliacao: "divergente", origem_vinculo: "automatico",
    criterio: null, diferencas: [], transacao_id: "t1", estabelecimento: "0012345678", maquina: null, nsu: "000123", autorizacao: "0A0B01", id_pix: null,
    status_recebimento: null, doc_ted: "000777", ...p,
  };
}
function trans(id: string, p: Partial<LinhaTransacaoView>): LinhaTransacaoView {
  return {
    id, chave: id, estabelecimento: "0012345678", cnpj: null, data_venda: "2026-11-19", hora_venda: "10:00", forma_pagamento: "Crédito à vista",
    modalidade: "credito", bandeira: "VISA", parcelas: 1, valor: "100.00", status_venda: "Aprovada", motivo: null, maquina: "00000041", nsu: "000123",
    autorizacao: "0A0B01", codigo_venda: null, id_pix: null, evento: null, fonte_vendas: true, fonte_recebiveis: false, divergencia_origem: null,
    vinculo_id: "v", status_conciliacao: "divergente", shift_id: null, parcelas_liquidadas: null, parcelas_previstas: null, bruto_liquidado: null,
    taxa_liquidada: null, liquido_liquidado: null, bruto_previsto: null, ultima_liquidacao: null, proxima_previsao: null, status_recebimento: null, ...p,
  } as LinhaTransacaoView;
}

// Casos dos tipos observados em 19/11 (identificadores fictícios):
//  A: Visa débito no Shift × Visa crédito à vista na Cielo (modalidade);
//  B: Visa crédito 3x no Shift × Mastercard crédito 3x na Cielo (bandeira), já confirmado como conciliado;
//  C: grupo de duas O.S. cuja única diferença é R$ 0,50 a menor na Cielo (fica fora).
const tA = trans("tA", {});
const tB = trans("tB", { forma_pagamento: "Crédito parcelado loja", bandeira: "MASTERCARD", parcelas: 3, valor: "300.00", nsu: "000456", autorizacao: "0C0D02" });
const tC = trans("tC", { forma_pagamento: "Débito à vista", modalidade: "debito", bandeira: "ELO", valor: "116.00", nsu: "000789" });
const linhas: LinhaShiftView[] = [
  shift("a", { transacao_id: "tA", diferencas: ["modalidade: Shift débito × Cielo crédito"] }),
  shift("b", { transacao_id: "tB", pagamento: "VISA - 3X CREDITO", modalidade: "credito", parcelas: 3, valor: "300.00", status_conciliacao: "conciliada",
    diferencas: ["bandeira: Shift VISA × Cielo MASTERCARD"], nsu: "000456", autorizacao: "0C0D02" }),
  shift("c1", { transacao_id: "tC", pagamento: "ELO - DEBITO", bandeira: "ELO", valor: "89.50", origem_vinculo: "manual", grupo_id: "g1",
    diferencas: ["valor: Shift R$ 116,50 × Cielo R$ 116,00 (diferença de R$ 0,50 a menor na Cielo)"] }),
  shift("c2", { transacao_id: "tC", pagamento: "ELO - DEBITO", bandeira: "ELO", valor: "27.00", origem_vinculo: "manual", grupo_id: "g1",
    diferencas: ["valor: Shift R$ 116,50 × Cielo R$ 116,00 (diferença de R$ 0,50 a menor na Cielo)"] }),
];
const mapa = (...ts: LinhaTransacaoView[]) => new Map(ts.map((t) => [t.id, t]));

describe("correções para o Shift", () => {
  it("modalidade (Visa débito → crédito) e bandeira (Visa → Mastercard 3x, já confirmada); o grupo só com R$ 0,50 fica fora", () => {
    const r = correcoesParaShift(linhas, mapa(tA, tB, tC));
    expect(r.linhas.map((l) => [l.os, l.campos, l.situacao, l.forma_shift, l.forma_cielo])).toEqual([
      ["990-a", "modalidade: Shift débito → Cielo crédito", "Divergência a conferir", "VISA - DEBITO", "Crédito à vista · VISA"],
      ["990-b", "bandeira: Shift VISA → Cielo MASTERCARD", "Divergência confirmada (conciliada)", "VISA - 3X CREDITO", "Crédito parcelado loja · MASTERCARD · 3x"],
    ]);
    expect(r.linhas[1]).toMatchObject({ valor: 30000, estabelecimento: "0012345678", nsu: "000456", autorizacao: "0C0D02", doc_ted: "000777", base: "valores originais" });
  });

  it("confirmar a divergência não tira a linha da planilha; só muda a situação", () => {
    const confirmada = linhas.map((s) => (s.id === "a" ? { ...s, status_conciliacao: "conciliada" as const } : s));
    expect(correcoesParaShift(confirmada, mapa(tA, tB, tC)).linhas.map((l) => [l.os, l.situacao])).toEqual([
      ["990-a", "Divergência confirmada (conciliada)"], ["990-b", "Divergência confirmada (conciliada)"],
    ]);
    // Vínculo manual antigo sem motivo gravado: a diferença é reconstruída dos valores originais.
    const manual = [shift("m", { transacao_id: "tA", status_conciliacao: "conciliada", origem_vinculo: "manual", diferencas: [] })];
    expect(correcoesParaShift(manual, mapa(tA)).linhas).toEqual([expect.objectContaining({ os: "990-m", situacao: "Conciliada manualmente", campos: "modalidade: Shift débito → Cielo crédito" })]);
  });

  it("grupo com forma divergente E diferença de valor: entra, uma linha por lançamento, com o valor individual e sem repetir", () => {
    const tG = trans("tG", { valor: "116.00" });
    const g = [shift("g1", { transacao_id: "tG", valor: "89.50", grupo_id: "gg" }), shift("g2", { transacao_id: "tG", valor: "27.00", grupo_id: "gg" })];
    const r = correcoesParaShift([...g, g[0]], mapa(tG));
    expect(r.linhas.map((l) => [l.os, l.valor])).toEqual([["990-g1", 8950], ["990-g2", 2700]]);
  });

  it("fica fora: só valor, só unidade (de-para), campo ausente, vínculo não gravado e transação sem evidência", () => {
    const tU = trans("tU", { modalidade: "debito", forma_pagamento: "Débito à vista" });
    const tSemBandeira = trans("tS", { modalidade: "debito", bandeira: "" });
    const fora = [
      shift("u", { transacao_id: "tU", diferencas: ["unidade: UNIDADE A - CNES 0000001 fora do de-para confirmado do EC 0012345678"] }),
      shift("s", { transacao_id: "tS" }),
      shift("n", { vinculo_id: null, status_conciliacao: null, transacao_id: null }),
      shift("x", { transacao_id: "tX", diferencas: [] }),
    ];
    const r = correcoesParaShift(fora, mapa(tU, tSemBandeira));
    expect(r.linhas).toEqual([]);
    expect(r.semEvidencia).toBe(1);
  });

  it("transação fora do alcance: usa o motivo gravado; '?' (campo ausente) não vira sugestão", () => {
    const s = [shift("f", { transacao_id: "tFora", diferencas: ["bandeira: Shift VISA × Cielo MASTERCARD", "modalidade: Shift débito × Cielo ?"] })];
    expect(correcoesParaShift(s, new Map()).linhas).toEqual([expect.objectContaining({ campos: "bandeira: Shift VISA → Cielo MASTERCARD", base: "motivo gravado" })]);
    expect(diferencaDoMotivo("valor: Shift R$ 1,00 × Cielo R$ 2,00")).toBeNull();
  });

  it("XLSX: identificadores como texto com zeros à esquerda; valor numérico; aba de leitura", async () => {
    const { linhas: ls } = correcoesParaShift(linhas, mapa(tA, tB, tC));
    const { XLSX, wb } = await montarPlanilhaCorrecoes(ls, { de: "2026-11-19", ate: "2026-11-19" });
    const relido = XLSX.read(XLSX.write(wb, { type: "array", bookType: "xlsx" }), { type: "array" });
    expect(relido.SheetNames).toEqual(["Correções", "Leia-me"]);
    const ws = relido.Sheets["Correções"];
    expect(XLSX.utils.sheet_to_json(ws, { header: 1 })[0]).toEqual([...COLUNAS_CORRECAO]);
    const cel = (ref: string) => ws[ref] as { t: string; v: unknown };
    expect(cel("D2")).toMatchObject({ t: "s", v: "000777" }); // DOC TED
    expect(cel("I2")).toMatchObject({ t: "s", v: "0012345678" }); // EC
    expect(cel("J2")).toMatchObject({ t: "s", v: "000123" }); // NSU
    expect(cel("K2")).toMatchObject({ t: "s", v: "0A0B01" }); // autorização
    expect(cel("E2")).toMatchObject({ t: "n", v: 100 });
    expect(cel("E3")).toMatchObject({ t: "n", v: 300 });
    expect(cel("A2")).toMatchObject({ t: "s", v: "19/11/2026" });
    expect(XLSX.utils.sheet_to_json(relido.Sheets["Leia-me"], { header: 1 }).flat().join(" ")).toMatch(/não comprova que o lançamento foi corrigido no Shift/);
  });
});
