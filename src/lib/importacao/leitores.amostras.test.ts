/**
 * Leitores contra as três amostras reais (fora do repositório). Pulado se as amostras não existirem.
 * Números conferidos à mão nas planilhas (ver docs/AMOSTRAS.md).
 */
import { describe, expect, it } from "vitest";
import { lerGrade } from "./arquivo";
import { lerConteudo } from "./leitores";
import { lerAmostra, temAmostras, temVendasHistorico } from "./amostrasReais";
import { FILTRO_PADRAO, categoriaDoStatus, resumirOcorrencias } from "@/lib/conciliacao/ocorrencias";
import { somarCentavos } from "@/lib/moeda";
import type { Leitura } from "./tipos";

async function ler(nome: "shift" | "vendas" | "recebiveis" | "vendasHistorico") {
  const a = lerAmostra(nome);
  return lerConteudo(await lerGrade(a.nome, a.conteudo));
}

describe.skipIf(!temAmostras)("amostras reais", () => {
  it("Shift: 167 linhas de 19/11/2026, sem erros, O.S. e forma de pagamento interpretadas", async () => {
    const l = (await ler("shift")) as Leitura<"shift_vendas">;
    expect(l.tipo).toBe("shift_vendas");
    expect(l.erros).toEqual([]);
    expect(l.registros).toHaveLength(167);
    expect(l.periodo).toEqual({ inicio: "2026-11-19", fim: "2026-11-19" });
    expect(somarCentavos(l.registros.map((r) => r.valor))).toBe(2_294_606);
    const porModalidade = Object.fromEntries(
      ["pix", "debito", "credito", "dinheiro", "outro"].map((m) => [m, l.registros.filter((r) => r.modalidade === m).length]),
    );
    expect(porModalidade).toEqual({ pix: 48, debito: 43, credito: 52, dinheiro: 24, outro: 0 });
    const r = l.registros.find((x) => x.pagamento === "Master-3x Crédito")!;
    expect(r).toMatchObject({ modalidade: "credito", bandeira: "MASTERCARD", parcelas: 3 });
    expect(l.registros[0].os).toMatch(/^\d{3}-\d{5}-\d{2,3}$/);
    expect(l.registros[0].unidade).toMatch(/^UNIDADE .+ - CNES \d{7}$/);
    // Chaves únicas, inclusive nas O.S. com dois pagamentos.
    expect(new Set(l.registros.map((x) => x.chave)).size).toBe(167);
  });

  it("Vendas Cielo: 92 linhas de 01/12/2026, totalizador conferido, 5 não aprovadas, NSU como texto", async () => {
    const l = (await ler("vendas")) as Leitura<"cielo_vendas">;
    expect(l.tipo).toBe("cielo_vendas");
    expect(l.erros).toEqual([]);
    expect(l.registros).toHaveLength(92);
    expect(l.periodo).toEqual({ inicio: "2026-12-01", fim: "2026-12-01" });
    expect(somarCentavos(l.registros.map((r) => r.valor))).toBe(1_827_159);
    expect(l.avisos.some((a) => a.includes("totalizador"))).toBe(false);
    expect(l.avisos.some((a) => a.includes("Visualizar vendas Pix: Não"))).toBe(true);
    expect(l.registros.filter((r) => r.status_venda !== "Aprovada")).toHaveLength(5);
    // Máquina com zero à esquerda preservada como texto de 8 dígitos.
    expect(l.registros.some((r) => /^0\d{7}$/.test(r.maquina))).toBe(true);
    expect(l.registros.find((r) => r.forma_pagamento === "Crédito parcelado loja" && r.parcelas === 6)).toBeTruthy();
  });

  it("Recebíveis Cielo: 126 lançamentos pagos em 19/11/2026, bruto/taxa/líquido conferidos, 15 cessões", async () => {
    const l = (await ler("recebiveis")) as Leitura<"cielo_recebiveis">;
    expect(l.tipo).toBe("cielo_recebiveis");
    expect(l.erros).toEqual([]);
    expect(l.registros).toHaveLength(126);
    expect(l.periodo).toEqual({ inicio: "2026-11-19", fim: "2026-11-19" });
    expect(l.periodoVendas).toEqual({ inicio: "2026-02-19", fim: "2026-11-19" });
    expect(somarCentavos(l.registros.map((r) => r.bruto))).toBe(710_211);
    expect(somarCentavos(l.registros.map((r) => r.taxa))).toBe(-21_603);
    expect(somarCentavos(l.registros.map((r) => r.liquido))).toBe(688_608);
    expect(l.avisos.some((a) => a.includes("totalizador"))).toBe(false);
    expect(l.registros.every((r) => r.situacao === "liquidado")).toBe(true);
    const ajustes = l.registros.filter((r) => r.eh_ajuste);
    expect(ajustes).toHaveLength(15);
    expect(ajustes.every((r) => r.tipo_lancamento === "Valor cedido em negociação" && r.chave_transacao === null)).toBe(true);
    const parcela = l.registros.find((r) => r.numero_parcela === 9 && r.total_parcelas === 10)!;
    expect(parcela.bruto + parcela.taxa).toBe(parcela.liquido);
    expect(parcela.valor_total_transacao!).toBeGreaterThan(parcela.bruto);
    const pix = l.registros.filter((r) => r.modalidade === "pix");
    // Chave do Pix = EC + ID Pix (end-to-end: "E" + ISPB do pagador + data/hora + sequencial).
    expect(pix).toHaveLength(2);
    for (const r of pix) expect(r.chave_transacao).toMatch(/^3004441413\|PIX\|E\d{8}20261119[0-9A-Z]+$/);
    // Chaves únicas: 111 vendas/parcelas + 15 ajustes.
    expect(new Set(l.registros.map((r) => r.chave)).size).toBe(126);
    // NSU com 5 dígitos (zero à esquerda perdido na exportação) é preservado como veio.
    expect(l.registros.filter((r) => r.nsu.length === 5)).toHaveLength(2);
  });
});

describe.skipIf(!temVendasHistorico)("amostra real: exportação histórica de vendas Cielo de 19/11/2026", () => {
  it("88 transações (totalizador conferido), 2 ocorrências na lista padrão, ambas Não aprovada", async () => {
    const l = (await ler("vendasHistorico")) as Leitura<"cielo_vendas">;
    expect(l.tipo).toBe("cielo_vendas");
    expect(l.erros).toEqual([]);
    expect(l.registros).toHaveLength(88);
    expect(l.periodo).toEqual({ inicio: "2026-11-19", fim: "2026-11-19" });
    expect(l.avisos.some((a) => a.includes("totalizador"))).toBe(false);
    expect(somarCentavos(l.registros.map((r) => r.valor))).toBe(1_295_827);
    expect(l.registros.filter((r) => r.modalidade === "pix")).toHaveLength(2);
    const r = resumirOcorrencias(
      l.registros.map((x) => ({ id: x.chave_transacao, estabelecimento: x.estabelecimento, status_venda: x.status_venda, fonte_vendas: true, valor: x.valor })),
      { estabelecimento: "", status: FILTRO_PADRAO },
    );
    expect(r.doRelatorio).toHaveLength(88);
    expect(r.lista).toHaveLength(2);
    expect(r.lista.map((x) => [x.status_venda, categoriaDoStatus(x.status_venda)])).toEqual([
      ["Não aprovada", "nao_aprovada"], ["Não aprovada", "nao_aprovada"],
    ]);
    expect(r.porStatus.map((c) => [c.status, c.quantidade])).toEqual([["Aprovada", 86], ["Não aprovada", 2]]);
    // As 2 não aprovadas não contam como venda aprovada.
    expect(r.vendasAprovadas.quantidade).toBe(86);
    expect(r.vendasAprovadas.valor).toBe(1_295_827 - somarCentavos(r.lista.map((x) => x.valor)));
  });
});
