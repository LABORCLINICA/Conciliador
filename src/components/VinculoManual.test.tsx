/** Diálogo de vínculo manual com várias linhas, dados SINTÉTICOS (O.S., autorização e valores fictícios). */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DialogoVinculoManual } from "./VinculoManual";
import { resumirVinculoManual } from "@/lib/conciliacao/vinculoManual";
import type { LinhaShiftView, LinhaTransacaoView } from "@/lib/consultas";

const shift = (id: string, os: string, valor: string, vinculo: string | null, data = "2026-11-19"): LinhaShiftView => ({
  id, data_venda: data, os, descricao: "", unidade: "UNIDADE A - CNES 0000001", pagamento: "ELO - DEBITO", modalidade: "debito", bandeira: "ELO",
  parcelas: 1, valor, lote_id: "l", linha: 2, vinculo_id: vinculo, status_conciliacao: vinculo ? "conciliada" : null, origem_vinculo: vinculo ? "manual" : null,
  criterio: null, diferencas: null, transacao_id: vinculo === "v1" ? "t1" : vinculo ? "t9" : null, estabelecimento: null, maquina: null, nsu: null, autorizacao: null, id_pix: null,
  status_recebimento: null, doc_ted: "900050",
});
const t1 = {
  id: "t1", chave: "t1", estabelecimento: "1000000001", cnpj: null, data_venda: "2026-11-19", hora_venda: "10:00", forma_pagamento: "Débito à vista",
  modalidade: "debito", bandeira: "ELO", parcelas: 1, valor: "116.00", status_venda: "Aprovada", motivo: null, maquina: "00000031", nsu: "800001",
  autorizacao: "900050", codigo_venda: null, id_pix: null, evento: null, fonte_vendas: true, fonte_recebiveis: false, divergencia_origem: null,
  vinculo_id: "v1", status_conciliacao: "conciliada", shift_id: "s1", parcelas_liquidadas: null, parcelas_previstas: null, bruto_liquidado: null,
  taxa_liquidada: null, liquido_liquidado: null, bruto_previsto: null, ultima_liquidacao: null, proxima_previsao: null, status_recebimento: null,
} as LinhaTransacaoView;

describe("resumo do vínculo manual", () => {
  it("soma, bruto e diferença em centavos; sem diferença = conciliada", () => {
    expect(resumirVinculoManual([{ os: "970-1", valor: "89.50" }, { os: "970-2", valor: 27 }], "116.00")).toEqual({
      oss: ["970-1", "970-2"], somaShift: 11650, brutoCielo: 11600, diferenca: 50, status: "divergente", textoDiferenca: "R$ 0,50 a menor na Cielo",
    });
    expect(resumirVinculoManual([{ os: "970-1", valor: "89.50" }], "90.00")).toMatchObject({ diferenca: -50, textoDiferenca: "R$ 0,50 a maior na Cielo" });
    expect(resumirVinculoManual([{ os: "970-1", valor: "0.1" }, { os: "970-2", valor: "0.2" }], "0.30")).toMatchObject({ status: "conciliada", textoDiferenca: "sem diferença" });
  });
});

describe("diálogo de vínculo manual", () => {
  it("vínculo existente aparece fixo; incluir outra O.S. mostra soma, bruto e diferença e exige justificativa", async () => {
    const onConfirmar = vi.fn();
    const linhas = [shift("s1", "970-1", "89.50", "v1"), shift("s2", "970-2", "27.00", null), shift("s3", "970-3", "10.00", "v9"), shift("s4", "970-4", "5.00", null, "2026-11-20")];
    render(<DialogoVinculoManual aberto transacao={t1} linhas={linhas} inicial={[]} onConfirmar={onConfirmar} onFechar={() => {}} />);
    expect(screen.getByText("Incluir linhas no vínculo")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "O.S. 970-1 (já vinculada)" })).toBeDisabled();
    // Linha vinculada a outra transação e linha de outra data não são oferecidas.
    expect(screen.queryByRole("checkbox", { name: "O.S. 970-3" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "O.S. 970-4" })).toBeNull();

    await userEvent.click(screen.getByRole("checkbox", { name: "O.S. 970-2" }));
    const resumo = screen.getByTestId("resumo-vinculo-manual");
    expect(resumo).toHaveTextContent("O.S. selecionadas: 970-1, 970-2");
    expect(resumo).toHaveTextContent(/Soma no Shift: R\$\s116,50 · Bruto Cielo: R\$\s116,00/);
    expect(resumo).toHaveTextContent(/Diferença: R\$\s0,50 a menor na Cielo/);
    const gravar = screen.getByRole("button", { name: "Gravar como divergente" });
    expect(gravar).toBeDisabled();
    await userEvent.type(screen.getByLabelText("Justificativa da diferença"), "desconto no caixa");
    await userEvent.click(gravar);
    expect(onConfirmar).toHaveBeenCalledWith(["s2"], "desconto no caixa");
  });
});
