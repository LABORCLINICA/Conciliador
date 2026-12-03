/**
 * Conciliação de vendas Shift × Cielo. Duas regras, nesta ordem:
 *
 * 1. Código de autorização (cartão). A exportação nova do Shift traz "Numero DOC TED"; no cartão ele
 *    coincide com o código de autorização da Cielo (amostras de 19/11/2026). As linhas do Shift com o
 *    mesmo DOC, data, modalidade e unidade formam um grupo (uma venda Cielo pode quitar várias linhas).
 *    Vínculo automático só com:
 *      - uma única venda Cielo com a mesma data, modalidade e autorização;
 *      - unidade do Shift entre as unidades CONFIRMADAS do EC (ou EC + máquina) dessa venda;
 *      - soma do grupo igual ao valor bruto da venda, em centavos;
 *      - nenhum vínculo já gravado na venda Cielo ou em linhas do Shift com o mesmo DOC.
 *    Mais de um candidato, soma diferente, EC sem de-para confirmado ou conflito → pendente.
 *    O DOC do Pix não é usado (nenhum campo Cielo equivalente comprovado) e o NSU nunca é usado.
 *
 * 2. Atributos (arquivos sem DOC, Pix, e linhas cujo DOC não acha autorização): data + unidade (por
 *    estabelecimento com uma única unidade confirmada) + modalidade + bandeira + parcelas + valor bruto,
 *    com candidato único nos dois lados. Data e valor, sozinhos, nunca bastam. Mais de um candidato →
 *    pendente. Candidato único que bate em data, unidade e valor mas diverge na forma → divergência.
 */
import type { Centavos } from "@/lib/moeda";
import { MODALIDADES_CONCILIAVEIS, autorizacaoComparavel, docComparavel, semAcento, unidadeComparavel, type Modalidade } from "@/lib/dominio/normalizacao";

export interface VendaShift {
  id: string;
  data_venda: string;
  unidade: string;
  modalidade: Modalidade;
  bandeira: string;
  parcelas: number;
  valor: Centavos;
  /** "Numero DOC TED" como veio; null/ausente no leiaute antigo. */
  doc_ted?: string | null;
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
  autorizacao?: string | null;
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
  /** Linhas do Shift que quitam juntas a mesma venda Cielo têm o mesmo grupo. */
  grupo?: string;
}

export interface Pendencia {
  shift_id: string;
  candidatos: string[];
  motivo: string;
  /** Pendência da regra do código de autorização: linhas com o mesmo DOC. */
  grupo?: string;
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

/** Registros já vinculados (não entram na conciliação, mas revelam conflitos da regra do DOC). */
export interface JaVinculados {
  shift: readonly VendaShift[];
  transacoes: readonly TransacaoCielo[];
}

export const CRITERIO_AUTOMATICO =
  "data, unidade (estabelecimento confirmado), modalidade, bandeira, parcelas e valor bruto iguais; candidato único nos dois lados";
export const CRITERIO_DIVERGENTE =
  "data, unidade (estabelecimento confirmado) e valor bruto iguais, candidato único nos dois lados, com diferença de forma de pagamento";
export const CRITERIO_DOC =
  "Numero DOC TED do Shift = código de autorização Cielo; data, modalidade e unidade (EC confirmado) compatíveis; soma das linhas = valor bruto; candidato único";

const NOME_MODALIDADE: Record<Modalidade, string> = {
  credito: "crédito", debito: "débito", pix: "Pix", dinheiro: "dinheiro", outro: "outra",
};

const MODALIDADES_DOC: readonly Modalidade[] = ["credito", "debito"];

function reais(c: Centavos): string {
  return `R$ ${(c / 100).toFixed(2).replace(".", ",")}`;
}

/**
 * Unidades confirmadas para a transação: as cadastradas para a máquina, se houver; senão as do EC
 * (máquina ""). Um EC pode atender várias unidades.
 */
export function unidadesDaTransacao(t: TransacaoCielo, vinculos: readonly VinculoEstabelecimento[]): string[] {
  const ec = t.estabelecimento.replace(/\D/g, "");
  const confirmados = vinculos.filter((v) => v.confirmado && v.estabelecimento.replace(/\D/g, "") === ec);
  const porMaquina = t.maquina ? confirmados.filter((v) => v.maquina && v.maquina === t.maquina) : [];
  const nivel = porMaquina.length ? porMaquina : confirmados.filter((v) => !v.maquina);
  return [...new Set(nivel.map((v) => unidadeComparavel(v.unidade)))];
}

/** Unidade única da transação (regra por atributos). Mais de uma unidade confirmada → null (ambíguo). */
export function unidadeDaTransacao(t: TransacaoCielo, vinculos: readonly VinculoEstabelecimento[]): string | null {
  const u = unidadesDaTransacao(t, vinculos);
  return u.length === 1 ? u[0] : null;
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

interface ResultadoDoc {
  propostas: Proposta[];
  pendentes: Pendencia[];
  /** Linhas do Shift resolvidas pela regra do DOC (vínculo ou pendência). */
  shiftsTratadas: Set<string>;
  /** Transações usadas em vínculo ou envolvidas em pendência. */
  tUsadas: Set<string>;
  tPendentes: Set<string>;
}

/** Regra 1: código de autorização (DOC TED) nas vendas de cartão. */
function conciliarPorDoc(
  shifts: readonly VendaShift[],
  elegiveis: readonly TransacaoCielo[],
  vinculos: readonly VinculoEstabelecimento[],
  ja: JaVinculados,
): ResultadoDoc {
  const r: ResultadoDoc = { propostas: [], pendentes: [], shiftsTratadas: new Set(), tUsadas: new Set(), tPendentes: new Set() };
  const chaveT = (data: string, mod: string, aut: string) => `${data}|${mod}|${aut}`;
  const indexar = (ts: readonly TransacaoCielo[]) => {
    const m = new Map<string, TransacaoCielo[]>();
    for (const t of ts) {
      const aut = autorizacaoComparavel(t.autorizacao ?? "");
      if (!aut || !MODALIDADES_DOC.includes(t.modalidade)) continue;
      const k = chaveT(t.data_venda, t.modalidade, aut);
      m.set(k, [...(m.get(k) ?? []), t]);
    }
    return m;
  };
  const porAut = indexar(elegiveis);
  const porAutVinculadas = indexar(ja.transacoes);

  // Grupos de linhas do Shift: data + modalidade + unidade + DOC.
  const grupos = new Map<string, VendaShift[]>();
  const chaveG = (s: VendaShift, doc: string) => `${s.data_venda}|${s.modalidade}|${unidadeComparavel(s.unidade)}|${doc}`;
  for (const s of shifts) {
    const doc = docComparavel(s.doc_ted);
    if (!doc || !MODALIDADES_DOC.includes(s.modalidade)) continue;
    const k = chaveG(s, doc);
    grupos.set(k, [...(grupos.get(k) ?? []), s]);
  }
  const gruposVinculados = new Set<string>();
  for (const s of ja.shift) {
    const doc = docComparavel(s.doc_ted);
    if (doc && MODALIDADES_DOC.includes(s.modalidade)) gruposVinculados.add(chaveG(s, doc));
  }

  type Decisao = { linhas: VendaShift[]; t?: TransacaoCielo; motivo?: string; candidatos: TransacaoCielo[]; chave: string };
  const decisoes: Decisao[] = [];
  for (const [chave, linhas] of grupos) {
    const [data, mod, unidade, doc] = chave.split("|");
    const cands = porAut.get(chaveT(data, mod, doc)) ?? [];
    const candsVinc = (porAutVinculadas.get(chaveT(data, mod, doc)) ?? [])
      .filter((t) => { const u = unidadesDaTransacao(t, vinculos); return u.length === 0 || u.includes(unidade); });
    const compat = cands.filter((t) => unidadesDaTransacao(t, vinculos).includes(unidade));
    const semDePara = cands.filter((t) => unidadesDaTransacao(t, vinculos).length === 0);
    const relevantes = [...compat, ...semDePara];
    if (relevantes.length === 0 && candsVinc.length === 0) continue; // sem autorização compatível: regra por atributos
    const soma = linhas.reduce((s, l) => s + l.valor, 0);
    const descr = `DOC ${doc}: ${linhas.length} linha(s) somando ${reais(soma)}`;
    if (candsVinc.length > 0 || gruposVinculados.has(chave)) {
      decisoes.push({ chave, linhas, candidatos: relevantes, motivo: `${descr}; conflito com vínculo já gravado (venda Cielo ou linha do Shift com o mesmo código)` });
    } else if (relevantes.length > 1) {
      decisoes.push({ chave, linhas, candidatos: relevantes, motivo: `${descr}; ${relevantes.length} vendas Cielo com o mesmo código de autorização` });
    } else if (compat.length === 0) {
      decisoes.push({ chave, linhas, candidatos: relevantes, motivo: `${descr}; EC ${relevantes[0].estabelecimento} sem de-para confirmado para esta unidade` });
    } else if (compat[0].valor !== soma) {
      decisoes.push({ chave, linhas, candidatos: compat, motivo: `${descr} × venda Cielo de ${reais(compat[0].valor)} (diferença de ${reais(soma - compat[0].valor)})` });
    } else {
      decisoes.push({ chave, linhas, candidatos: compat, t: compat[0] });
    }
  }

  // Uma venda Cielo disputada por mais de um grupo vira pendência para todos eles.
  const disputa = new Map<string, number>();
  for (const d of decisoes) for (const t of d.candidatos) disputa.set(t.id, (disputa.get(t.id) ?? 0) + 1);
  for (const d of decisoes) {
    d.linhas.forEach((s) => r.shiftsTratadas.add(s.id));
    if (d.t && disputa.get(d.t.id) === 1) {
      const t = d.t;
      const difs = [...new Set(d.linhas.flatMap((s) => diferencas(s, t)))];
      const grupo = `doc:${t.id}`;
      for (const s of d.linhas) {
        r.propostas.push({
          shift_id: s.id, transacao_id: t.id, status: difs.length ? "divergente" : "conciliada", criterio: CRITERIO_DOC, diferencas: difs,
          grupo: d.linhas.length > 1 ? grupo : undefined,
        });
      }
      r.tUsadas.add(t.id);
    } else {
      const motivo = d.motivo ?? `a venda Cielo de ${reais(d.t!.valor)} também casa com outro grupo de linhas do Shift`;
      for (const s of d.linhas) r.pendentes.push({ shift_id: s.id, candidatos: d.candidatos.map((t) => t.id), motivo, grupo: `doc:${d.chave}` });
      d.candidatos.forEach((t) => r.tPendentes.add(t.id));
    }
  }
  return r;
}

export function conciliar(
  vendasShift: readonly VendaShift[],
  transacoes: readonly TransacaoCielo[],
  vinculos: readonly VinculoEstabelecimento[],
  ja: JaVinculados = { shift: [], transacoes: [] },
): Resultado {
  const foraShift = vendasShift.filter((s) => !MODALIDADES_CONCILIAVEIS.includes(s.modalidade)).map((s) => s.id);
  const todasShift = vendasShift.filter((s) => MODALIDADES_CONCILIAVEIS.includes(s.modalidade));
  const foraCielo = transacoes.filter((t) => !transacaoConciliavel(t)).map((t) => t.id);
  const todasElegiveis = transacoes.filter(transacaoConciliavel);

  const doc = conciliarPorDoc(todasShift, todasElegiveis, vinculos, ja);
  const shifts = todasShift.filter((s) => !doc.shiftsTratadas.has(s.id));
  const elegiveis = todasElegiveis.filter((t) => !doc.tUsadas.has(t.id) && !doc.tPendentes.has(t.id));

  const unidadeT = new Map<string, string | null>();
  for (const t of todasElegiveis) unidadeT.set(t.id, unidadeDaTransacao(t, vinculos));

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

  const propostas: Proposta[] = [...doc.propostas];
  const pendentes: Pendencia[] = [...doc.pendentes];
  const semCorrespondenciaShift: string[] = [];
  const tUsadas = new Set<string>(doc.tUsadas);
  const tPendentes = new Set<string>(doc.tPendentes);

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

  const semCorrespondenciaCielo = todasElegiveis
    .filter((t) => !tUsadas.has(t.id))
    .map((t) => ({
      id: t.id,
      motivo: (tPendentes.has(t.id) ? "pendente" : unidadesDaTransacao(t, vinculos).length === 0 ? "estabelecimento_sem_unidade" : "sem_candidato") as MotivoSemCielo,
    }));

  return { propostas, pendentes, semCorrespondenciaShift, semCorrespondenciaCielo, foraShift, foraCielo };
}
