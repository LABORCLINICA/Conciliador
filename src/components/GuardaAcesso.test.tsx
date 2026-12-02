import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { GuardaAcesso } from "./GuardaAcesso";
import { SEM_ACESSO, acessoPorPapeis } from "@/lib/acesso";

const estado = vi.hoisted(() => ({ valor: {} as Record<string, unknown> }));
vi.mock("@/hooks/useAcesso", () => ({ useAcesso: () => estado.valor }));

describe("GuardaAcesso (acesso direto pela URL)", () => {
  beforeEach(() => {
    estado.valor = { ...SEM_ACESSO, carregando: false, erro: null };
  });

  it("usuário sem papel no conciliador vê 'Sem acesso a este app' e não o conteúdo", () => {
    render(<GuardaAcesso><p>conteúdo protegido</p></GuardaAcesso>);
    expect(screen.getByText("Sem acesso a este app")).toBeInTheDocument();
    expect(screen.queryByText("conteúdo protegido")).toBeNull();
  });

  it("falha ao consultar papéis também bloqueia", () => {
    estado.valor = { ...SEM_ACESSO, carregando: false, erro: new Error("rede") };
    render(<GuardaAcesso><p>conteúdo protegido</p></GuardaAcesso>);
    expect(screen.getByText("Não foi possível verificar o acesso")).toBeInTheDocument();
  });

  it("leitor vê o conteúdo", () => {
    estado.valor = { ...acessoPorPapeis(["leitor"]), carregando: false, erro: null };
    render(<GuardaAcesso><p>conteúdo protegido</p></GuardaAcesso>);
    expect(screen.getByText("conteúdo protegido")).toBeInTheDocument();
  });
});
