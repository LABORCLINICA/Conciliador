import { describe, expect, it } from "vitest";
import { acessoPorPapeis, SEM_ACESSO } from "./acesso";
import { itensVisiveis } from "./menu";

describe("acessoPorPapeis", () => {
  it("sem papel ou papel desconhecido: sem acesso", () => {
    expect(acessoPorPapeis([])).toEqual(SEM_ACESSO);
    expect(acessoPorPapeis(["gestor"])).toEqual(SEM_ACESSO);
  });
  it("leitor lê e não opera; operador e admin operam", () => {
    expect(acessoPorPapeis(["leitor"])).toMatchObject({ podeLer: true, podeOperar: false });
    expect(acessoPorPapeis(["operador"])).toMatchObject({ podeLer: true, podeOperar: true, isAdmin: false });
    expect(acessoPorPapeis(["admin"])).toMatchObject({ podeOperar: true, isAdmin: true });
  });
  it("menu do leitor não tem Importação", () => {
    expect(itensVisiveis(acessoPorPapeis(["leitor"])).map((i) => i.rota)).not.toContain("/importacao");
    expect(itensVisiveis(acessoPorPapeis(["operador"])).map((i) => i.rota)).toContain("/importacao");
  });
});
