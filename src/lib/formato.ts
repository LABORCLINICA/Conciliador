import { formatarBRL, paraCentavos } from "@/lib/moeda";
import { dataISOEmSaoPaulo } from "@/lib/datas";
import type { Periodo } from "@/lib/consultas";

/** Valor numeric(18,2) vindo do banco → "R$ 1.234,56". */
export function brl(valor: string | number | null | undefined): string {
  if (valor === null || valor === undefined || valor === "") return "—";
  return formatarBRL(paraCentavos(valor));
}

export function periodoPadrao(dias = 30): Periodo {
  const ate = dataISOEmSaoPaulo();
  const d = new Date(`${ate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - dias);
  return { de: d.toISOString().slice(0, 10), ate };
}

/** Baixa um CSV (";" e BOM, para abrir no Excel em pt-BR). */
export function baixarCsv(nome: string, cabecalho: string[], linhas: (string | number | null)[][]) {
  const esc = (v: string | number | null) => {
    const t = v === null ? "" : String(v);
    return /[;"\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const texto = "﻿" + [cabecalho, ...linhas].map((l) => l.map(esc).join(";")).join("\r\n");
  const url = URL.createObjectURL(new Blob([texto], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = nome;
  a.click();
  URL.revokeObjectURL(url);
}
