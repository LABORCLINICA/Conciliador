/** Visão "Ocorrências da Cielo" com dados SINTÉTICOS. */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { OcorrenciasCielo } from "./OcorrenciasCielo";
import type { LinhaShiftView, LinhaTransacaoView } from "@/lib/consultas";

const trans = (id: string, estabelecimento: string, status_venda: string | null, valor: string, extra: Partial<LinhaTransacaoView> = {}): LinhaTransacaoView => ({
  id, chave: id, estabelecimento, cnpj: null, data_venda: "2026-11-19", hora_venda: "10:00", forma_pagamento: "Crédito parcelado loja",
  modalidade: "credito", bandeira: "MASTERCARD", parcelas: 3, valor, status_venda, motivo: null, maquina: "00000001", nsu: "1", autorizacao: null,
  codigo_venda: null, id_pix: null, evento: null, fonte_vendas: true, fonte_recebiveis: false, divergencia_origem: null, vinculo_id: null,
  status_conciliacao: null, shift_id: null, parcelas_liquidadas: null, parcelas_previstas: null, bruto_liquidado: null, taxa_liquidada: null,
  liquido_liquidado: null, bruto_previsto: null, ultima_liquidacao: null, proxima_previsao: null, status_recebimento: null, ...extra,
});

const shift = { id: "s1", os: "900-1", unidade: "UNIDADE A - CNES 0000001" } as LinhaShiftView;

const DADOS = [
  trans("a1", "1000000001", "Aprovada", "100.00"),
  trans("n1", "1000000001", "Não aprovada", "307.40"),
  trans("n2", "1000000002", "Não aprovada", "265.00"),
  trans("p1", "1000000002", "Em processamento", "15.00"),
  trans("c1", "1000000001", "Cancelada parcial", "200.00", { vinculo_id: "v1", status_conciliacao: "conciliada", shift_id: "s1" }),
  trans("x1", "1000000002", "", "7.00"),
  trans("r1", "1000000001", null, "40.00", { fonte_vendas: false, fonte_recebiveis: true }),
];

function linhas() {
  return screen.getAllByRole("row").slice(1);
}

describe("Ocorrências da Cielo", () => {
  it("lista por padrão o que não é Aprovada, com contagem por status, vínculo e A verificar", async () => {
    render(<OcorrenciasCielo transacoes={DADOS} porShift={new Map([["s1", shift]])} />);
    expect(screen.getByTestId("oc-totais")).toHaveTextContent("6 transação(ões) no relatório · 2 contam como venda aprovada (R$ 300,00) · 5 ocorrência(s)");
    expect(linhas()).toHaveLength(5);
    const contagem = screen.getByLabelText("Contagem por status");
    expect(within(contagem).getByRole("button", { name: /Não aprovada 2/ })).toBeInTheDocument();
    expect(within(contagem).getByRole("button", { name: /Em processamento 1/ })).toBeInTheDocument();

    const cancelada = linhas().find((l) => l.textContent?.includes("Cancelada parcial"))!;
    expect(cancelada).toHaveTextContent("R$ 200,00");
    expect(cancelada).toHaveTextContent("valor do ajuste não informado");
    expect(cancelada).toHaveTextContent("O.S. 900-1");

    const vazio = linhas().find((l) => l.textContent?.includes("A verificar"))!;
    expect(vazio).toHaveTextContent("original: “(vazio)”");

    await userEvent.selectOptions(screen.getByLabelText("Estabelecimento"), "1000000002");
    expect(linhas()).toHaveLength(3);
    await userEvent.selectOptions(screen.getByLabelText("Status da venda"), "Não aprovada");
    expect(linhas()).toHaveLength(1);
    expect(linhas()[0]).toHaveTextContent("R$ 265,00");
  });
});
