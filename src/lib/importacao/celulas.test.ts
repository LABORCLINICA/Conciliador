import { describe, expect, it } from "vitest";
import { dataDaCelula, serialExcelParaISO, textoDaCelula, valorDaCelula } from "./celulas";

const ok = <T,>(valor: T) => ({ ok: true, valor });

describe("serialExcelParaISO", () => {
  it.each([
    [46023, "2026-01-01"],
    [46053, "2026-01-31"],
    [46247, "2026-08-13"],
    [46812, "2028-02-29"],
    [46082, "2026-03-01"],
    [46024.75, "2026-01-02"], // a fração é hora
    [1, "1900-01-01"],
    [59, "1900-02-28"],
    [61, "1900-03-01"],
  ])("serial %d → %s", (serial, iso) => {
    expect(serialExcelParaISO(serial)).toBe(iso);
  });

  it("serial 60 é o 29/02/1900 que não existe", () => {
    expect(serialExcelParaISO(60)).toBeNull();
  });

  it("serial acima de 31/12/9999 (ex.: um Nº colado na coluna de data) é recusado sem estourar", () => {
    expect(serialExcelParaISO(2958465)).toBe("9999-12-31");
    expect(serialExcelParaISO(2958466)).toBeNull();
    expect(serialExcelParaISO(2025000000943)).toBeNull();
    expect(dataDaCelula(2025000000943).ok).toBe(false);
  });

  it("sistema 1904", () => {
    expect(serialExcelParaISO(0, true)).toBe("1904-01-01");
    expect(serialExcelParaISO(44561, true)).toBe("2026-01-01");
  });
});

describe("dataDaCelula", () => {
  it("texto dd/mm/aaaa com dia acima de 12 nunca é lido como mm/dd", () => {
    expect(dataDaCelula("31/01/2026")).toEqual(ok("2026-01-31"));
    expect(dataDaCelula("13/08/2026")).toEqual(ok("2026-08-13"));
    expect(dataDaCelula("02/01/2026")).toEqual(ok("2026-01-02"));
    expect(dataDaCelula("2/1/2026")).toEqual(ok("2026-01-02"));
  });

  it("29/02 só em ano bissexto", () => {
    expect(dataDaCelula("29/02/2026")).toEqual({ ok: false, erro: 'data inválida: "29/02/2026"' });
    expect(dataDaCelula("29/02/2028")).toEqual(ok("2028-02-29"));
  });

  it("recusa mês 13, mm/dd invertido e formatos ambíguos", () => {
    expect(dataDaCelula("08/13/2026").ok).toBe(false);
    expect(dataDaCelula("2026/08/13").ok).toBe(false);
    expect(dataDaCelula("13-08-2026").ok).toBe(false);
  });

  it("aceita aaaa-mm-dd (sem ambiguidade)", () => {
    expect(dataDaCelula("2026-08-13")).toEqual(ok("2026-08-13"));
    expect(dataDaCelula("2026-13-08").ok).toBe(false);
  });

  it("serial do Excel", () => {
    expect(dataDaCelula(46053)).toEqual(ok("2026-01-31"));
    expect(dataDaCelula(46247)).toEqual(ok("2026-08-13"));
  });

  it("Date usa o dia do calendário local", () => {
    expect(dataDaCelula(new Date(2026, 7, 13))).toEqual(ok("2026-08-13"));
  });

  it("vazio é 'sem data'; número que não é data plausível é recusado", () => {
    expect(dataDaCelula(null)).toEqual({ ok: false, erro: "sem data" });
    expect(dataDaCelula("\u00a0")).toEqual({ ok: false, erro: "sem data" });
    expect(dataDaCelula(2782.24).ok).toBe(false); // valor colado na coluna de data → 1907
  });
});

describe("valorDaCelula", () => {
  it("número do Excel: ruído de float não conta como arredondamento", () => {
    expect(valorDaCelula(5807.990000000001)).toEqual(ok({ centavos: 580799, arredondado: false }));
    expect(valorDaCelula(887865.4700000002)).toEqual(ok({ centavos: 88786547, arredondado: false }));
    expect(valorDaCelula(2782.24)).toEqual(ok({ centavos: 278224, arredondado: false }));
  });

  it("fração de centavo de verdade é arredondada meio-para-cima e sinalizada", () => {
    expect(valorDaCelula(1012.7654)).toEqual(ok({ centavos: 101277, arredondado: true }));
    expect(valorDaCelula(1.005)).toEqual(ok({ centavos: 101, arredondado: true }));
    expect(valorDaCelula(-10.125)).toEqual(ok({ centavos: -1013, arredondado: true }));
  });

  it("texto em formato brasileiro; inteiro sem vírgula é reais, não centavos", () => {
    expect(valorDaCelula("1.234,56")).toEqual(ok({ centavos: 123456, arredondado: false }));
    expect(valorDaCelula("1234")).toEqual(ok({ centavos: 123400, arredondado: false }));
    expect(valorDaCelula("R$ 10,5")).toEqual(ok({ centavos: 1050, arredondado: false }));
    expect(valorDaCelula("-25,00")).toEqual(ok({ centavos: -2500, arredondado: false }));
  });

  it("nada vira zero em silêncio", () => {
    expect(valorDaCelula(null)).toEqual({ ok: false, erro: "sem valor" });
    expect(valorDaCelula("")).toEqual({ ok: false, erro: "sem valor" });
    expect(valorDaCelula("#N/A")).toEqual({ ok: false, erro: 'valor inválido: "#N/A"' });
    expect(valorDaCelula("1234.56")).toEqual({ ok: false, erro: 'valor inválido: "1234.56"' });
    expect(valorDaCelula(true).ok).toBe(false);
  });

  it("zero explícito é aceito", () => {
    expect(valorDaCelula(0)).toEqual(ok({ centavos: 0, arredondado: false }));
    expect(valorDaCelula("0,00")).toEqual(ok({ centavos: 0, arredondado: false }));
  });
});

describe("textoDaCelula", () => {
  it("NBSP e espaços repetidos", () => {
    expect(textoDaCelula("\u00a0")).toBe("");
    expect(textoDaCelula("  ÁGUA   E  ESGOTO ")).toBe("ÁGUA E ESGOTO");
    expect(textoDaCelula(12345)).toBe("12345");
  });

  it("Date inválido (SheetJS em abas de resumo) vira texto vazio, sem exceção", () => {
    expect(textoDaCelula(new Date(Number.NaN))).toBe("");
  });
});
