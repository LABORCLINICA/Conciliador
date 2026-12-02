import { describe, expect, it } from "vitest";
import { dataISOEmSaoPaulo, formatarData, formatarDataHora, parseDataBR } from "./datas";

describe("formatarData", () => {
  it("coluna date (aaaa-mm-dd) é formatada sem conversão de fuso", () => {
    // new Date("2026-01-01") seria meia-noite UTC = 31/12/2025 21:00 em São Paulo.
    expect(formatarData("2026-01-01")).toBe("01/01/2026");
    expect(formatarData("2026-10-23")).toBe("23/10/2026");
  });

  it("instante é convertido para America/Sao_Paulo", () => {
    expect(formatarData(new Date("2026-10-24T02:30:00Z"))).toBe("23/10/2026");
    expect(formatarData("2026-10-24T03:00:00Z")).toBe("24/10/2026");
  });

  it("vazio ou inválido vira texto vazio", () => {
    expect(formatarData(null)).toBe("");
    expect(formatarData(undefined)).toBe("");
    expect(formatarData("")).toBe("");
    expect(formatarData("não é data")).toBe("");
  });
});

describe("formatarDataHora", () => {
  it("mostra a hora de São Paulo (UTC-3, sem horário de verão)", () => {
    expect(formatarDataHora("2026-10-23T18:04:00Z")).toBe("23/10/2026 15:04");
    expect(formatarDataHora("2026-01-15T03:00:00Z")).toBe("15/01/2026 00:00");
  });

  it("inválido vira texto vazio", () => {
    expect(formatarDataHora("x")).toBe("");
  });
});

describe("dataISOEmSaoPaulo", () => {
  it("usa o dia de São Paulo, não o de UTC", () => {
    expect(dataISOEmSaoPaulo(new Date("2026-10-24T01:00:00Z"))).toBe("2026-10-23");
    expect(dataISOEmSaoPaulo(new Date("2026-10-24T03:00:00Z"))).toBe("2026-10-24");
  });
});

describe("parseDataBR", () => {
  it("converte dd/mm/aaaa para aaaa-mm-dd", () => {
    expect(parseDataBR("23/10/2026")).toBe("2026-10-23");
    expect(parseDataBR(" 29/02/2028 ")).toBe("2028-02-29");
  });

  it("recusa datas inexistentes e outros formatos", () => {
    expect(parseDataBR("31/02/2026")).toBeNull();
    expect(parseDataBR("29/02/2026")).toBeNull();
    expect(parseDataBR("2026-10-23")).toBeNull();
    expect(parseDataBR("1/1/2026")).toBeNull();
  });
});
