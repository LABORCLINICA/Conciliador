/** Tela Recebimentos com dados SINTÉTICOS (consultas simuladas). */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import Recebimentos from "./Recebimentos";
import { periodoPadrao } from "@/lib/formato";

const rec = (id: string, p: Record<string, unknown>) => ({
  id, transacao_id: null, estabelecimento: "1000000001", data_pagamento: "2026-11-19", data_prevista: "2026-11-19", tipo_lancamento: "Venda débito",
  forma_pagamento: "Débito à vista", bandeira: "Visa", bruto: "614.00", taxa: "-8.84", liquido: "605.16", status_pagamento: "Pago", situacao: "liquidado",
  numero_parcela: null, total_parcelas: null, data_venda: "2026-11-18", nsu: "500777", autorizacao: "A1", eh_ajuste: false, evento: null,
  conc_cielo_transacoes: null, ...p,
});
const DADOS = [
  rec("a", {}),
  rec("b", { nsu: "082469", bruto: "50.00", taxa: "-1.00", liquido: "49.00" }),
  rec("c", { estabelecimento: "1000000002", nsu: "500777", liquido: "604.00", taxa: "-10.00", situacao: "previsto", status_pagamento: "Agendado", data_pagamento: null }),
  rec("d", { nsu: null, bruto: "-216.03", taxa: "0", liquido: "-216.03", eh_ajuste: true, tipo_lancamento: "Valor cedido em negociação" }),
];

const buscarTudo = vi.fn(async () => DADOS);
vi.mock("@/lib/consultas", () => ({ buscarTudo: (...a: unknown[]) => buscarTudo(...(a as [])) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

const linhas = () => screen.getAllByRole("row").slice(1).filter((r) => !r.textContent?.startsWith("Nenhum"));
const card = (nome: RegExp) => screen.getByRole("button", { name: nome });

describe("tela Recebimentos: filtros", () => {
  it("EC, NSU e valor combinados com os cards; Limpar filtros restaura período e Todos", async () => {
    const u = userEvent.setup();
    render(<QueryClientProvider client={new QueryClient()}><Recebimentos /></QueryClientProvider>);
    expect(await screen.findByText("Lançamentos")).toBeInTheDocument();
    expect(linhas()).toHaveLength(4);
    expect(card(/^Todos/)).toHaveTextContent("4");

    // EC do período, inclusive sem vínculo com unidade.
    expect(within(screen.getByLabelText("EC")).getAllByRole("option").map((o) => o.textContent)).toEqual(["Todos", "1000000001", "1000000002"]);
    await u.type(screen.getByLabelText("NSU"), "500777");
    await u.type(screen.getByLabelText("Valor em reais"), "614,00");
    expect(linhas()).toHaveLength(2);
    expect(card(/^Liquidado/)).toHaveTextContent("R$ 605,16");
    expect(card(/^Previsto/)).toHaveTextContent("R$ 614,00");
    expect(card(/^Ajustes/)).toHaveTextContent("0 lançamento(s)");

    // Seleção do card restringe a tabela sem zerar os outros cards.
    await u.click(card(/^Previsto/));
    expect(linhas()).toHaveLength(1);
    expect(card(/^Liquidado/)).toHaveTextContent("R$ 605,16");

    // Líquido 605,16 só acha o liquidado; com o card Previsto selecionado a tabela fica vazia.
    await u.selectOptions(screen.getByLabelText("Tipo de valor"), "liquido");
    await u.clear(screen.getByLabelText("Valor em reais"));
    await u.type(screen.getByLabelText("Valor em reais"), "605,16");
    expect(linhas()).toHaveLength(0);
    expect(screen.getByText("Nenhum lançamento com esses filtros.")).toBeInTheDocument();
    await u.click(card(/^Todos/));
    expect(linhas()).toHaveLength(1);
    await u.selectOptions(screen.getByLabelText("EC"), "1000000002");
    expect(linhas()).toHaveLength(0);
    expect(card(/^Todos/)).toHaveTextContent("líquido total R$ 0,00");

    // Valor negativo (ajuste) e NSU com zeros à esquerda.
    await u.click(screen.getByRole("button", { name: "Limpar filtros" }));
    await u.type(screen.getByLabelText("Valor em reais"), "-216,03");
    expect(linhas()).toHaveLength(1);
    await u.click(screen.getByRole("button", { name: "Limpar filtros" }));
    await u.type(screen.getByLabelText("NSU"), "0082469");
    expect(linhas()).toHaveLength(1);

    // Limpar: período inicial (inclusive datas digitadas e não aplicadas), campos vazios, Todos.
    await u.click(card(/^Ajustes/));
    const de = screen.getByLabelText(/Pagamento \(ou previsão\): de/) as HTMLInputElement;
    await u.clear(de);
    await u.type(de, "2026-01-01");
    await u.click(screen.getByRole("button", { name: "Limpar filtros" }));
    const inicial = periodoPadrao();
    expect((screen.getByLabelText(/Pagamento \(ou previsão\): de/) as HTMLInputElement).value).toBe(inicial.de);
    expect((screen.getByLabelText("até") as HTMLInputElement).value).toBe(inicial.ate);
    expect((screen.getByLabelText("NSU") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Tipo de valor") as HTMLSelectElement).value).toBe("bruto");
    expect(linhas()).toHaveLength(4);
    expect(card(/^Todos/).className).toContain("border-primary");
  });

  it("valor inválido mostra aviso em vez de ignorar o filtro", async () => {
    const u = userEvent.setup();
    render(<QueryClientProvider client={new QueryClient()}><Recebimentos /></QueryClientProvider>);
    await screen.findByText("Lançamentos");
    await u.type(screen.getByLabelText("Valor em reais"), "6,14,00");
    expect(screen.getByRole("alert")).toHaveTextContent("Valor inválido");
    expect(linhas()).toHaveLength(0);
  });
});
