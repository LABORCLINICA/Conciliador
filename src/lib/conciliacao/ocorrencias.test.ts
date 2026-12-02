/** Ocorrências da Cielo: classificação do "Status da venda" (casos SINTÉTICOS). */
import { describe, expect, it } from "vitest";
import {
  FILTRO_PADRAO, GRUPO_DA_CATEGORIA, categoriaDoStatus, contaComoVendaAprovada, ehParcial, resumirOcorrencias, statusOriginal,
  type TransacaoComStatus,
} from "./ocorrencias";

describe("categoriaDoStatus", () => {
  it("reconhece os 8 status do filtro do relatório, sem depender de acento, caixa ou espaços", () => {
    expect(categoriaDoStatus("Aprovada")).toBe("aprovada");
    expect(categoriaDoStatus("Em processamento")).toBe("em_processamento");
    expect(categoriaDoStatus("Não aprovada")).toBe("nao_aprovada");
    expect(categoriaDoStatus("NAO  APROVADA ")).toBe("nao_aprovada");
    expect(categoriaDoStatus("Desfeita")).toBe("desfeita");
    expect(categoriaDoStatus("Cancelada total")).toBe("cancelada_total");
    expect(categoriaDoStatus("Cancelada parcial")).toBe("cancelada_parcial");
    expect(categoriaDoStatus("Contestada total")).toBe("contestada_total");
    expect(categoriaDoStatus("contestada parcial")).toBe("contestada_parcial");
  });

  it("status ausente ou desconhecido vira a_verificar, preservando o texto original", () => {
    for (const s of [null, undefined, "", "  ", "Cancelada", "Pendente", "Aprovada*"]) expect(categoriaDoStatus(s)).toBe("a_verificar");
    expect(statusOriginal("")).toBe("(vazio)");
    expect(statusOriginal(null)).toBe("(vazio)");
    expect(statusOriginal("Pendente")).toBe("Pendente");
  });

  it("em processamento fica num grupo próprio, separado de não concluída, cancelamento e contestação", () => {
    expect(GRUPO_DA_CATEGORIA.em_processamento).toBe("em_processamento");
    expect(GRUPO_DA_CATEGORIA.nao_aprovada).toBe("nao_concluida");
    expect(GRUPO_DA_CATEGORIA.desfeita).toBe("nao_concluida");
    expect(GRUPO_DA_CATEGORIA.cancelada_total).toBe("cancelamento");
    expect(GRUPO_DA_CATEGORIA.contestada_parcial).toBe("contestacao");
  });

  it("não aprovada, desfeita, cancelada total, em processamento e a verificar não contam como venda aprovada", () => {
    for (const c of ["nao_aprovada", "desfeita", "cancelada_total", "em_processamento", "a_verificar"] as const) {
      expect(contaComoVendaAprovada(c)).toBe(false);
    }
    for (const c of ["aprovada", "cancelada_parcial", "contestada_parcial", "contestada_total"] as const) {
      expect(contaComoVendaAprovada(c)).toBe(true);
    }
    expect(ehParcial("cancelada_parcial") && ehParcial("contestada_parcial") && !ehParcial("cancelada_total")).toBe(true);
  });
});

describe("resumirOcorrencias", () => {
  const t = (id: string, estabelecimento: string, status_venda: string | null, valor: number, fonte_vendas = true): TransacaoComStatus =>
    ({ id, estabelecimento, status_venda, valor, fonte_vendas });
  const base = [
    t("a1", "1", "Aprovada", 10000),
    t("a2", "2", "Aprovada", 5000),
    t("n1", "1", "Não aprovada", 30740),
    t("p1", "2", "Em processamento", 1500),
    t("c1", "1", "Cancelada parcial", 20000),
    t("v1", "2", "", 700),
    t("x1", "2", "Estornada?", 900),
    t("r1", "1", null, 4000, false), // só dos recebíveis: não tem "Status da venda"
  ];

  it("padrão: lista tudo que não é Aprovada, só do relatório de vendas, e conta por status", () => {
    const r = resumirOcorrencias(base, { estabelecimento: "", status: FILTRO_PADRAO });
    expect(r.doRelatorio).toHaveLength(7);
    expect(r.lista.map((x) => x.id)).toEqual(["n1", "p1", "c1", "v1", "x1"]);
    expect(Object.fromEntries(r.porStatus.map((c) => [c.status, c.quantidade]))).toEqual({
      Aprovada: 2, "Não aprovada": 1, "Em processamento": 1, "Cancelada parcial": 1, "(vazio)": 1, "Estornada?": 1,
    });
    expect(r.porStatus.find((c) => c.status === "Estornada?")?.categoria).toBe("a_verificar");
    // Aprovadas (2) + cancelada parcial (valor do relatório, sem deduzir ajuste).
    expect(r.vendasAprovadas).toEqual({ quantidade: 3, valor: 35000 });
  });

  it("filtra por estabelecimento e por status original", () => {
    expect(resumirOcorrencias(base, { estabelecimento: "1", status: FILTRO_PADRAO }).lista.map((x) => x.id)).toEqual(["n1", "c1"]);
    expect(resumirOcorrencias(base, { estabelecimento: "", status: "(vazio)" }).lista.map((x) => x.id)).toEqual(["v1"]);
    expect(resumirOcorrencias(base, { estabelecimento: "2", status: "todos" }).lista).toHaveLength(4);
  });
});
