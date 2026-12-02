import { describe, expect, it } from "vitest";
import {
  centavosDePlanilha, centavosParaDecimal, formatarBRL, formatarNumero, formatarNumeroSemCasas, paraCentavos, somarCentavos, textoBRParaCentavos,
} from "./moeda";

describe("paraCentavos (valor do banco)", () => {
  it("converte número e texto com ponto decimal", () => {
    expect(paraCentavos(1234.56)).toBe(123456);
    expect(paraCentavos("1234.56")).toBe(123456);
    expect(paraCentavos("1234.5")).toBe(123450);
    expect(paraCentavos(10)).toBe(1000);
    expect(paraCentavos("-0.01")).toBe(-1);
    expect(paraCentavos("-0.00")).toBe(0);
    expect(Object.is(paraCentavos("-0.00"), -0)).toBe(false);
  });

  it("não sofre com o erro binário do float (0.1, 1.005, 4.35)", () => {
    expect(paraCentavos(0.1)).toBe(10);
    expect(paraCentavos(4.35)).toBe(435); // 4.35 * 100 = 434.99999999999994
    expect(paraCentavos(1.15)).toBe(115); // 1.15 * 100 = 114.99999999999999
  });

  it("aceita o maior valor de numeric(18,2) que cabe em inteiro seguro", () => {
    expect(paraCentavos("90071992547409.91")).toBe(9007199254740991);
  });

  it("recusa mais de 2 casas, formato pt-BR, notação científica e estouro", () => {
    expect(() => paraCentavos("1.005")).toThrow(RangeError);
    expect(() => paraCentavos("1.234,56")).toThrow(RangeError);
    expect(() => paraCentavos(1e21)).toThrow(RangeError);
    expect(() => paraCentavos(Number.NaN)).toThrow(RangeError);
    expect(() => paraCentavos("9999999999999999.99")).toThrow(RangeError);
  });
});

describe("textoBRParaCentavos (valor digitado)", () => {
  it.each([
    ["1.234,56", 123456],
    ["1234,56", 123456],
    ["1234,5", 123450],
    ["1234", 123400],
    ["R$ 1.234,56", 123456],
    [`R$${String.fromCharCode(160)}1.234,56`, 123456],
    ["-R$ 10,00", -1000],
    ["R$ -10,00", -1000],
    ["0,01", 1],
  ])("%s → %i", (texto, esperado) => {
    expect(textoBRParaCentavos(texto)).toBe(esperado);
  });

  it.each(["", "abc", "1.23", "1,234", "12.34,56", "--1,00", "-R$ -1,00"])("recusa %j", (texto) => {
    expect(textoBRParaCentavos(texto)).toBeNull();
  });
});

describe("centavosDePlanilha (double do Excel)", () => {
  it("ruído de float some sem contar como arredondamento", () => {
    expect(centavosDePlanilha(5807.990000000001)).toEqual({ centavos: 580799, arredondado: false });
    expect(centavosDePlanilha(0.1 + 0.2)).toEqual({ centavos: 30, arredondado: false });
    expect(centavosDePlanilha(4.35)).toEqual({ centavos: 435, arredondado: false });
  });

  it("fração de centavo: meio-para-cima, sinalizado", () => {
    expect(centavosDePlanilha(4479449.924333333)).toEqual({ centavos: 447944992, arredondado: true });
    expect(centavosDePlanilha(0.125)).toEqual({ centavos: 13, arredondado: true });
    expect(centavosDePlanilha(-0.004)).toEqual({ centavos: 0, arredondado: true });
  });

  it("recusa não finito e valores absurdos", () => {
    expect(() => centavosDePlanilha(Number.NaN)).toThrow(RangeError);
    expect(() => centavosDePlanilha(1e12)).toThrow(RangeError);
  });
});

describe("somarCentavos", () => {
  it("soma em inteiros: 0,10 + 0,20 = 0,30 exatos", () => {
    const total = somarCentavos([paraCentavos(0.1), paraCentavos(0.2)]);
    expect(total).toBe(30);
    expect(centavosParaDecimal(total)).toBe("0.30");
  });

  it("soma lista vazia como zero e aceita negativos", () => {
    expect(somarCentavos([])).toBe(0);
    expect(somarCentavos([1000, -250, -750])).toBe(0);
  });

  it("recusa valor não inteiro e estouro", () => {
    expect(() => somarCentavos([10, 0.5])).toThrow(RangeError);
    expect(() => somarCentavos([Number.MAX_SAFE_INTEGER, 1])).toThrow(RangeError);
  });
});

describe("formatação", () => {
  it("formatarBRL", () => {
    expect(formatarBRL(123456)).toBe("R$ 1.234,56");
    expect(formatarBRL(0)).toBe("R$ 0,00");
    expect(formatarBRL(5)).toBe("R$ 0,05");
    expect(formatarBRL(-500)).toBe("-R$ 5,00");
    expect(formatarBRL(123456789012)).toBe("R$ 1.234.567.890,12");
  });

  it("formatarNumero", () => {
    expect(formatarNumero(100000)).toBe("1.000,00");
    expect(formatarNumero(-99)).toBe("-0,99");
  });

  it("formatarNumeroSemCasas: reais inteiros, metade para longe do zero, milhar com ponto, sem -0", () => {
    expect(formatarNumeroSemCasas(123450)).toBe("1.235");
    expect(formatarNumeroSemCasas(123449)).toBe("1.234");
    expect(formatarNumeroSemCasas(-123450)).toBe("-1.235");
    expect(formatarNumeroSemCasas(-150)).toBe("-2");
    expect(formatarNumeroSemCasas(0)).toBe("0");
    expect(formatarNumeroSemCasas(49)).toBe("0");
    expect(formatarNumeroSemCasas(-49)).toBe("0");
    expect(formatarNumeroSemCasas(50)).toBe("1");
    expect(formatarNumeroSemCasas(-1_000_000_099)).toBe("-10.000.001");
  });

  it("centavosParaDecimal (para gravar em numeric)", () => {
    expect(centavosParaDecimal(123456)).toBe("1234.56");
    expect(centavosParaDecimal(-5)).toBe("-0.05");
    expect(centavosParaDecimal(0)).toBe("0.00");
  });

  it("ida e volta texto → centavos → texto", () => {
    expect(formatarBRL(textoBRParaCentavos("38.962,18")!)).toBe("R$ 38.962,18");
  });
});
