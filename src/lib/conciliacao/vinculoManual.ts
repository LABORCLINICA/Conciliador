/**
 * Resumo do vínculo manual antes de gravar: O.S. selecionadas, soma no Shift, bruto da Cielo e diferença.
 * O status segue a mesma regra do banco (conc_vincular_manual_grupo): soma = bruto em centavos → conciliada;
 * senão → divergente, com justificativa obrigatória.
 */
import { formatarBRL, paraCentavos, type Centavos } from "@/lib/moeda";

export interface LinhaSelecionada {
  os: string;
  valor: string | number;
}

export interface ResumoVinculoManual {
  oss: string[];
  somaShift: Centavos;
  brutoCielo: Centavos;
  /** Shift − Cielo, em centavos. Positivo: a Cielo recebeu a menos. */
  diferenca: Centavos;
  status: "conciliada" | "divergente";
  /** "sem diferença" | "R$ 0,50 a menor na Cielo" | "R$ 0,50 a maior na Cielo" */
  textoDiferenca: string;
}

export function resumirVinculoManual(linhas: readonly LinhaSelecionada[], brutoCielo: string | number): ResumoVinculoManual {
  const somaShift = linhas.reduce((t, l) => t + paraCentavos(l.valor), 0);
  const cielo = paraCentavos(brutoCielo);
  const diferenca = somaShift - cielo;
  return {
    oss: linhas.map((l) => l.os || "—"),
    somaShift,
    brutoCielo: cielo,
    diferenca,
    status: diferenca === 0 ? "conciliada" : "divergente",
    textoDiferenca: diferenca === 0 ? "sem diferença" : `${formatarBRL(Math.abs(diferenca))} ${diferenca > 0 ? "a menor" : "a maior"} na Cielo`,
  };
}
