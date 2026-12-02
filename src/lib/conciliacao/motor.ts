/**
 * Conciliação de vendas Shift × Cielo.
 *
 * O Shift não traz NSU, código de autorização nem ID Pix (amostra de 19/11/2026). Por isso o vínculo
 * automático usa um conjunto de atributos e exige unicidade nos dois lados:
 *
 *   data da venda + unidade (pelo estabelecimento Cielo com vínculo CONFIRMADO) + modalidade
 *   + bandeira + parcelas + valor bruto, com um único candidato para a venda do Shift e uma única
 *   venda do Shift para a transação.
 *
 * Data e valor, sozinhos, nunca bastam. Estabelecimento sem unidade confirmada não concilia.
 * Mais de um candidato → pendente (conferência manual). Um candidato que bate em data, unidade e
 * valor mas diverge em modalidade, bandeira ou parcelas → divergência (não conta como conciliada).
 */
import type { Centavos } from "@/lib/moeda";
import { MODALIDADES_CONCILIAVEIS, semAcento, unidadeComparavel, type Modalidade } from "@/lib/dominio/normalizacao";

export interface VendaShift {
  id: string;
  data_venda: string;
  unidade: string;
  modalidade: Modalidade;
  bandeira: string;
  parcelas: number;
  valor: Centavos;
}

export interface TransacaoCielo {
  id: string;
  estabelecimento: string;
  maquina: string | null;
  data_venda: string;
  modalidade: Modalidade;
  bandeira: string;
  parcelas: number;
  valor: Centavos;
  /** null quando a transação só veio dos recebíveis (venda paga, logo aprovada). */
  status_venda: string | null;
  evento: string | null;
}

export interface VinculoEstabelecimento {
  estabelecimento: string;
  /** "" = vale para todas as máquinas do estabelecimento. */
  maquina: string;
  unidade: string;
  confirmado: boolean;
}

export type StatusProposta = "conciliada" | "divergente";

export interface Proposta {
  shift_id: string;
  transacao_id: string;
  status: StatusProposta;
  criterio: string;
  diferencas: string[];
}

export interface Pendencia {
  shift_id: string;
  candidatos: string[];
  motivo: string;
}

export type MotivoSemCielo = "estabelecimento_sem_unidade" | "sem_candidato" | "pendente";

export interface Resultado {
  propostas: Proposta[];
  pendentes: Pendencia[];
  semCorrespondenciaShift: string[];
  semCorrespondenciaCielo: { id: string; motivo: MotivoSemCielo }[];
  /** Fora da conciliação: dinheiro/outras formas (Shift); não aprovadas, canceladas ou contestadas (Cielo). */
  foraShift: string[];
  foraCielo: string[];
}

export const CRITERIO_AUTOMATICO =
  "data, unidade (estabelecimento confirmado), modalidade, bandeira, parcelas e valor bruto iguais; candidato único nos dois lados";
export const CRITERIO_DIVERGENTE =
  "data, unidade (estabelecimento confirmado) e valor bruto iguais, candidato único nos dois lados, com diferença de forma de pagamento";

const NOME_MODALIDADE: Record<Modalidade, string> = {
  credito: "crédito", debito: "débito", pix: "Pix", dinheiro: "dinheiro", outro: "outra",
};

/** Unidade do Shift a que a transação pertence, só por vínculo confirmado (máquina tem precedência). */
export function unidadeDaTransacao(t: TransacaoCielo, vinculos: readonly VinculoEstabelecimento[]): string | null {
  const ec = t.estabelecimento.replace(/\D/g, "");
  const confirmados = vinculos.filter((v) => v.confirmado && v.estabelecimento.replace(/\D/g, "") === ec);
  const porMaquina = t.maquina ? confirmados.find((v) => v.maquina && v.maquina === t.maquina) : undefined;
  const geral = confirmados.find((v) => !v.maquina);
  const v = porMaquina ?? geral;
  return v ? unidadeComparavel(v.unidade) : null;
}

export function transacaoConciliavel(t: TransacaoCielo): boolean {
  if (t.evento) return false;
  if (t.status_venda !== null && semAcento(t.status_venda) !== "APROVADA") return false;
  return MODALIDADES_CONCILIAVEIS.includes(t.modalidade);
}

function diferencas(s: VendaShift, t: TransacaoCielo): string[] {
  const d: string[] = [];
  if (s.modalidade !== t.modalidade) d.push(`modalidade: Shift ${NOME_MODALIDADE[s.modalidade]} × Cielo ${NOME_MODALIDADE[t.modalidade]}`);
  if (s.modalidade !== "pix" && t.modalidade !== "pix" && s.bandeira !== t.bandeira) {
    d.push(`bandeira: Shift ${s.bandeira || "?"} × Cielo ${t.bandeira || "?"}`);
  }
  if (s.modalidade === "credito" && t.modalidade === "credito" && s.parcelas !== t.parcelas) {
    d.push(`parcelas: Shift ${s.parcelas}x × Cielo ${t.parcelas}x`);
  }
  return d;
}

export function conciliar(
  vendasShift: readonly VendaShift[],
  transacoes: readonly TransacaoCielo[],
  vinculos: readonly VinculoEstabelecimento[],
): Resultado {
  const foraShift = vendasShift.filter((s) => !MODALIDADES_CONCILIAVEIS.includes(s.modalidade)).map((s) => s.id);
  const shifts = vendasShift.filter((s) => MODALIDADES_CONCILIAVEIS.includes(s.modalidade));
  const foraCielo = transacoes.filter((t) => !transacaoConciliavel(t)).map((t) => t.id);
  const elegiveis = transacoes.filter(transacaoConciliavel);

  const unidadeT = new Map<string, string | null>();
  for (const t of elegiveis) unidadeT.set(t.id, unidadeDaTransacao(t, vinculos));

  // Índice por data + unidade + valor: a "base" que toda associação precisa ter.
  const indice = new Map<string, TransacaoCielo[]>();
  const chaveBase = (data: string, unidade: string, valor: number) => `${data}|${unidade}|${valor}`;
  for (const t of elegiveis) {
    const u = unidadeT.get(t.id);
    if (!u) continue;
    const k = chaveBase(t.data_venda, u, t.valor);
    indice.set(k, [...(indice.get(k) ?? []), t]);
  }

  const base = new Map<string, TransacaoCielo[]>();
  const completos = new Map<string, TransacaoCielo[]>();
  const shiftsPorTBase = new Map<string, string[]>();
  const shiftsPorTCompleto = new Map<string, string[]>();
  for (const s of shifts) {
    const b = indice.get(chaveBase(s.data_venda, unidadeComparavel(s.unidade), s.valor)) ?? [];
    const c = b.filter((t) => diferencas(s, t).length === 0);
    base.set(s.id, b);
    completos.set(s.id, c);
    for (const t of b) shiftsPorTBase.set(t.id, [...(shiftsPorTBase.get(t.id) ?? []), s.id]);
    for (const t of c) shiftsPorTCompleto.set(t.id, [...(shiftsPorTCompleto.get(t.id) ?? []), s.id]);
  }

  const propostas: Proposta[] = [];
  const pendentes: Pendencia[] = [];
  const semCorrespondenciaShift: string[] = [];
  const tUsadas = new Set<string>();
  const tPendentes = new Set<string>();

  for (const s of shifts) {
    const c = completos.get(s.id)!;
    const b = base.get(s.id)!;
    if (c.length === 1 && shiftsPorTCompleto.get(c[0].id)!.length === 1) {
      propostas.push({ shift_id: s.id, transacao_id: c[0].id, status: "conciliada", criterio: CRITERIO_AUTOMATICO, diferencas: [] });
      tUsadas.add(c[0].id);
    } else if (c.length >= 1) {
      const outros = new Set(c.flatMap((t) => shiftsPorTCompleto.get(t.id)!));
      pendentes.push({
        shift_id: s.id, candidatos: c.map((t) => t.id),
        motivo: c.length > 1
          ? `${c.length} transações Cielo com os mesmos atributos`
          : `a transação Cielo também atende a ${outros.size - 1} outra(s) venda(s) do Shift`,
      });
      c.forEach((t) => tPendentes.add(t.id));
    } else if (b.length === 1 && shiftsPorTBase.get(b[0].id)!.length === 1) {
      propostas.push({ shift_id: s.id, transacao_id: b[0].id, status: "divergente", criterio: CRITERIO_DIVERGENTE, diferencas: diferencas(s, b[0]) });
      tUsadas.add(b[0].id);
    } else if (b.length >= 1) {
      pendentes.push({ shift_id: s.id, candidatos: b.map((t) => t.id), motivo: "mais de um candidato com data, unidade e valor iguais e forma de pagamento diferente" });
      b.forEach((t) => tPendentes.add(t.id));
    } else {
      semCorrespondenciaShift.push(s.id);
    }
  }

  const semCorrespondenciaCielo = elegiveis
    .filter((t) => !tUsadas.has(t.id))
    .map((t) => ({
      id: t.id,
      motivo: (!unidadeT.get(t.id) ? "estabelecimento_sem_unidade" : tPendentes.has(t.id) ? "pendente" : "sem_candidato") as MotivoSemCielo,
    }));

  return { propostas, pendentes, semCorrespondenciaShift, semCorrespondenciaCielo, foraShift, foraCielo };
}
