/** Renderização da tela de conciliação com dados SINTÉTICOS (consultas simuladas). */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import Vendas from "./Vendas";
import { acessoPorPapeis } from "@/lib/acesso";
import type { LinhaEstabelecimentoCadastro, LinhaShiftView, LinhaTransacaoView } from "@/lib/consultas";

const UNI = "UNIDADE A - CNES 0000001";
const shift = (id: string, os: string, pagamento: string, modalidade: string, bandeira: string, parcelas: number, valor: string): LinhaShiftView => ({
  id, data_venda: "2026-12-01", os, descricao: "", unidade: UNI, pagamento, modalidade, bandeira, parcelas, valor, lote_id: "l", linha: 2,
  vinculo_id: null, status_conciliacao: null, origem_vinculo: null, criterio: null, diferencas: null, transacao_id: null,
  estabelecimento: null, maquina: null, nsu: null, autorizacao: null, id_pix: null, status_recebimento: null,
});
const trans = (id: string, nsu: string, modalidade: string, bandeira: string, parcelas: number, valor: string): LinhaTransacaoView => ({
  id, chave: id, estabelecimento: "1000000001", cnpj: null, data_venda: "2026-12-01", hora_venda: "10:00", forma_pagamento: modalidade === "debito" ? "Débito à vista" : "Crédito parcelado loja",
  modalidade, bandeira, parcelas, valor, status_venda: "Aprovada", motivo: null, maquina: "00000001", nsu, autorizacao: "A1", codigo_venda: null, id_pix: null,
  evento: null, fonte_vendas: true, fonte_recebiveis: false, divergencia_origem: null, vinculo_id: null, status_conciliacao: null, shift_id: null,
  parcelas_liquidadas: null, parcelas_previstas: null, bruto_liquidado: null, taxa_liquidada: null, liquido_liquidado: null, bruto_previsto: null,
  ultima_liquidacao: null, proxima_previsao: null, status_recebimento: null,
});

const rpc = vi.fn(async () => ({ gravados: 1, ignorados: 0 }));
vi.mock("@/hooks/useAcesso", () => ({ useAcesso: () => ({ ...acessoPorPapeis(["operador"]), carregando: false, erro: null }) }));
vi.mock("@/lib/consultas", () => ({
  buscarShift: async () => [
    shift("s1", "900-1", "Master-3x Crédito", "credito", "MASTERCARD", 3, "300.00"),
    shift("s2", "900-2", "VISA - DEBITO", "debito", "VISA", 1, "89.50"),
    shift("s3", "900-3", "VISA - DEBITO", "debito", "VISA", 1, "89.50"),
  ],
  buscarTransacoes: async () => [
    trans("t1", "500001", "credito", "MASTERCARD", 3, "300.00"),
    trans("t2", "500002", "debito", "VISA", 1, "89.50"),
    trans("t3", "500003", "debito", "VISA", 1, "89.50"),
  ],
  buscarEstabelecimentos: async (): Promise<LinhaEstabelecimentoCadastro[]> => [
    { id: "e1", estabelecimento: "1000000001", maquina: "", unidade_shift: UNI, confirmado: true, observacao: null, atualizado_em: "2026-12-02T12:00:00Z" },
  ],
  buscarTransacoesPorIds: async () => [],
  rpc: (...a: unknown[]) => rpc(...(a as [])),
}));

describe("tela de conciliação de vendas", () => {
  it("mostra 1 novo vínculo e 2 pendentes; gravar chama conc_gravar_vinculos só com o inequívoco", async () => {
    render(<QueryClientProvider client={new QueryClient()}><Vendas /></QueryClientProvider>);
    const novos = await screen.findByRole("button", { name: /Novos vínculos/ });
    expect(within(novos).getByText("1")).toBeInTheDocument();
    expect(within(screen.getByRole("button", { name: /Pendentes/ })).getByText("2")).toBeInTheDocument();
    expect(screen.getByText(/O.S. 900-1/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Gravar 1 vínculo(s)" }));
    expect(rpc).toHaveBeenCalledWith("conc_gravar_vinculos", {
      p_vinculos: [expect.objectContaining({ shift_id: "s1", transacao_id: "t1", status: "conciliada" })],
    });
    expect(await screen.findByText("1 vínculo(s) gravado(s).")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /Pendentes/ }));
    expect(screen.getAllByRole("button", { name: "Vincular" })).toHaveLength(4);
  });

  it("Exportar correções para o Shift: só leitura; sem vínculo gravado com forma divergente, avisa e não grava nada", async () => {
    rpc.mockClear();
    render(<QueryClientProvider client={new QueryClient()}><Vendas /></QueryClientProvider>);
    await userEvent.click(await screen.findByRole("button", { name: "Exportar correções para o Shift" }));
    expect(await screen.findByText("Nenhuma correção de modalidade, bandeira ou parcelas no período.")).toBeInTheDocument();
    expect(rpc).not.toHaveBeenCalled();
  });
});
