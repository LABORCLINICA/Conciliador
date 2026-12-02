/** Filtros da tela Recebimentos (casos SINTÉTICOS). */
import { describe, expect, it } from "vitest";
import { FILTROS_VAZIOS, estabelecimentosDoPeriodo, filtrarRecebimentos, interpretarFiltros, type LancamentoFiltravel } from "./filtros";

type L = LancamentoFiltravel & { id: string };
const l = (id: string, p: Partial<L>): L => ({
  id, estabelecimento: "1000000001", nsu: "100001", bruto: "614.00", taxa: "-8.84", liquido: "605.16", situacao: "liquidado", eh_ajuste: false, ...p,
});
const LINHAS: L[] = [
  l("a", {}),
  l("b", { nsu: "082469", bruto: "50.00", taxa: "-1.00", liquido: "49.00" }),
  l("c", { estabelecimento: "1000000002", nsu: "100001", bruto: "614.00", taxa: "-10.00", liquido: "604.00", situacao: "previsto" }),
  l("d", { nsu: null, bruto: "-216.03", taxa: "0", liquido: "-216.03", eh_ajuste: true }),
  l("e", { estabelecimento: "9999999999", nsu: "7", bruto: "10.00", taxa: "0", liquido: "10.00" }), // EC sem unidade vinculada
];
const ids = (rs: L[]) => rs.map((r) => r.id);

describe("filtrarRecebimentos", () => {
  it("sem filtros: tudo, e cards somando o período inteiro", () => {
    const r = filtrarRecebimentos(LINHAS, FILTROS_VAZIOS, "todos");
    expect(ids(r.tabela)).toEqual(["a", "b", "c", "d", "e"]);
    expect(r.cards.todos).toEqual({ quantidade: 5, bruto: 107_197, taxa: -1_984, liquido: 105_213 });
    expect(r.cards.liquidado.quantidade).toBe(3);
    expect(r.cards.previsto.quantidade).toBe(1);
    expect(r.cards.ajuste).toEqual({ quantidade: 1, bruto: -21_603, taxa: 0, liquido: -21_603 });
  });

  it("EC, inclusive sem unidade vinculada; lista de ECs do período", () => {
    expect(ids(filtrarRecebimentos(LINHAS, { ...FILTROS_VAZIOS, ec: "9999999999" }, "todos").tabela)).toEqual(["e"]);
    expect(estabelecimentosDoPeriodo(LINHAS)).toEqual(["1000000001", "1000000002", "9999999999"]);
  });

  it("NSU exato, com ou sem zeros à esquerda; não acha por pedaço", () => {
    const f = (nsu: string) => ids(filtrarRecebimentos(LINHAS, { ...FILTROS_VAZIOS, nsu }, "todos").tabela);
    expect(f("82469")).toEqual(["b"]);
    expect(f("0082469")).toEqual(["b"]);
    expect(f("8246")).toEqual([]);
    expect(f("100001")).toEqual(["a", "c"]);
  });

  it("valor bruto (padrão) ou líquido em pt-BR, inclusive negativo, comparado em centavos", () => {
    const f = (valor: string, campoValor: "bruto" | "liquido" = "bruto") => ids(filtrarRecebimentos(LINHAS, { ...FILTROS_VAZIOS, valor, campoValor }, "todos").tabela);
    expect(f("614,00")).toEqual(["a", "c"]);
    expect(f("614")).toEqual(["a", "c"]);
    expect(f("R$ 614,00")).toEqual(["a", "c"]);
    expect(f("605,16", "liquido")).toEqual(["a"]);
    expect(f("605,16")).toEqual([]);
    expect(f("-216,03")).toEqual(["d"]);
    expect(f("-216,03", "liquido")).toEqual(["d"]);
  });

  it("combina filtros entre si e com o card; o card não zera os totais dos outros", () => {
    const f = { ...FILTROS_VAZIOS, nsu: "100001", valor: "614,00" };
    const todos = filtrarRecebimentos(LINHAS, f, "todos");
    const prev = filtrarRecebimentos(LINHAS, f, "previsto");
    expect(ids(todos.tabela)).toEqual(["a", "c"]);
    expect(ids(prev.tabela)).toEqual(["c"]);
    expect(prev.cards).toEqual(todos.cards);
    expect(prev.cards.liquidado.quantidade).toBe(1);
    // Combinação sem resultado.
    const vazio = filtrarRecebimentos(LINHAS, { ...f, ec: "1000000002", campoValor: "liquido", valor: "605,16" }, "todos");
    expect(vazio.tabela).toEqual([]);
    expect(vazio.cards.todos).toEqual({ quantidade: 0, bruto: 0, taxa: 0, liquido: 0 });
  });

  it("campo inválido mostra erro e não é ignorado", () => {
    expect(interpretarFiltros({ ...FILTROS_VAZIOS, valor: "6,14,00" }).erros.valor).toMatch(/inválido/);
    expect(interpretarFiltros({ ...FILTROS_VAZIOS, nsu: "12a" }).erros.nsu).toMatch(/dígitos/);
    expect(filtrarRecebimentos(LINHAS, { ...FILTROS_VAZIOS, valor: "abc" }, "todos").tabela).toEqual([]);
  });
});
