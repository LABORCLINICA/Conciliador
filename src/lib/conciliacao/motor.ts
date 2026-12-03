/**
 * Conciliação de vendas Shift × Cielo. Duas regras, nesta ordem:
 *
 * 1. Código de autorização (cartão). A exportação nova do Shift traz "Numero DOC TED"; no cartão ele
 *    coincide com o código de autorização da Cielo (amostras de 19/11/2026). As linhas do Shift com o
 *    mesmo DOC e data formam o conjunto do código (uma venda Cielo pode quitar várias linhas).
 *    Vínculo automático só com:
 *      - uma única venda Cielo aprovada com a mesma data e autorização;
 *      - um único grupo de linhas (todas as do código, ou as de uma só unidade) cuja soma é igual ao
 *        valor bruto da venda, em centavos;
 *      - nenhum vínculo já gravado na venda Cielo ou em linhas do Shift com o mesmo DOC.
 *    O de-para EC → unidade NÃO é exigido. Se houver de-para confirmado sem a unidade da linha, ou
 *    modalidade, bandeira ou parcelas diferentes, o vínculo sai divergente (a conferir).
 *    Mais de um candidato, mais de um grupo válido, soma diferente ou conflito → pendente.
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
  "Numero DOC TED do Shift = código de autorização Cielo; mesma data; soma das linhas = valor bruto; candidato e grupo únicos";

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

/** Campo da forma de pagamento que difere entre a linha do Shift e a transação Cielo. */
export interface DiferencaForma {
  campo: "modalidade" | "bandeira" | "parcelas";
  shift: string;
  cielo: string;
  /** Um dos lados não informa o campo: a diferença existe, mas não indica o valor correto. */
  ausente: boolean;
}

/** Regra única de comparação da forma de pagamento (usada no vínculo e na exportação de correções). */
export function compararForma(s: VendaShift, t: TransacaoCielo): DiferencaForma[] {
  const d: DiferencaForma[] = [];
  if (s.modalidade !== t.modalidade) {
    d.push({ campo: "modalidade", shift: NOME_MODALIDADE[s.modalidade], cielo: NOME_MODALIDADE[t.modalidade], ausente: s.modalidade === "outro" || t.modalidade === "outro" });
  }
  if (s.modalidade !== "pix" && t.modalidade !== "pix" && s.bandeira !== t.bandeira) {
    d.push({ campo: "bandeira", shift: s.bandeira, cielo: t.bandeira, ausente: !s.bandeira || !t.bandeira });
  }
  if (s.modalidade === "credito" && t.modalidade === "credito" && s.parcelas !== t.parcelas) {
    d.push({ campo: "parcelas", shift: `${s.parcelas}x`, cielo: `${t.parcelas}x`, ausente: !s.parcelas || !t.parcelas });
  }
  return d;
}

function diferencas(s: VendaShift, t: TransacaoCielo): string[] {
  return compararForma(s, t).map((x) => `${x.campo}: Shift ${x.shift || "?"} × Cielo ${x.cielo || "?"}`);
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

/**
 * Regra 1: código de autorização (DOC TED) nas vendas de cartão.
 *
 * Linhas do Shift com o mesmo DOC e a mesma data formam o conjunto do código; a venda Cielo candidata é a
 * aprovada (cartão) com a mesma data e o mesmo código de autorização. Vincula quando há uma única venda
 * candidata e um único grupo de linhas cuja soma é igual ao bruto em centavos: todas as linhas do código,
 * ou as de uma única unidade (as demais linhas do código ficam pendentes). O de-para EC → unidade não é exigido; quando existe confirmado e não inclui
 * a unidade da linha, o vínculo sai divergente (a conferir). Modalidade, bandeira ou parcelas diferentes
 * também tornam o vínculo divergente.
 */
function conciliarPorDoc(
  shifts: readonly VendaShift[],
  elegiveis: readonly TransacaoCielo[],
  vinculos: readonly VinculoEstabelecimento[],
  ja: JaVinculados,
): ResultadoDoc {
  const r: ResultadoDoc = { propostas: [], pendentes: [], shiftsTratadas: new Set(), tUsadas: new Set(), tPendentes: new Set() };
  const chave = (data: string, codigo: string) => `${data}|${codigo}`;
  const indexar = (ts: readonly TransacaoCielo[]) => {
    const m = new Map<string, TransacaoCielo[]>();
    for (const t of ts) {
      const aut = autorizacaoComparavel(t.autorizacao ?? "");
      if (!aut || !MODALIDADES_DOC.includes(t.modalidade)) continue;
      const k = chave(t.data_venda, aut);
      m.set(k, [...(m.get(k) ?? []), t]);
    }
    return m;
  };
  const porAut = indexar(elegiveis);
  const porAutVinculadas = indexar(ja.transacoes);

  const grupos = new Map<string, VendaShift[]>();
  for (const s of shifts) {
    const doc = docComparavel(s.doc_ted);
    if (!doc || !MODALIDADES_DOC.includes(s.modalidade)) continue;
    const k = chave(s.data_venda, doc);
    grupos.set(k, [...(grupos.get(k) ?? []), s]);
  }
  const codigosVinculados = new Set<string>();
  for (const s of ja.shift) {
    const doc = docComparavel(s.doc_ted);
    if (doc && MODALIDADES_DOC.includes(s.modalidade)) codigosVinculados.add(chave(s.data_venda, doc));
  }

  const pendente = (linhas: readonly VendaShift[], cands: readonly TransacaoCielo[], motivo: string, k: string) => {
    for (const s of linhas) r.pendentes.push({ shift_id: s.id, candidatos: cands.map((t) => t.id), motivo, grupo: `doc:${k}` });
    cands.forEach((t) => r.tPendentes.add(t.id));
  };

  for (const [k, linhas] of grupos) {
    const cands = porAut.get(k) ?? [];
    const candsVinc = porAutVinculadas.get(k) ?? [];
    if (cands.length === 0 && candsVinc.length === 0) continue; // código sem venda Cielo: regra por atributos
    linhas.forEach((s) => r.shiftsTratadas.add(s.id));
    const doc = k.slice(k.indexOf("|") + 1);
    const soma = linhas.reduce((x, l) => x + l.valor, 0);
    const descr = `DOC ${doc}: ${linhas.length} linha(s) somando ${reais(soma)}`;
    if (candsVinc.length > 0 || codigosVinculados.has(k)) {
      // A venda já vinculada entra como candidata: o usuário pode incluir a linha no vínculo existente.
      pendente(linhas, [...cands, ...candsVinc], `${descr}; conflito com vínculo já gravado (venda Cielo ou linha do Shift com o mesmo código)`, k);
      continue;
    }
    if (cands.length > 1) {
      pendente(linhas, cands, `${descr}; ${cands.length} vendas Cielo com o mesmo código de autorização e data`, k);
      continue;
    }
    const t = cands[0];
    // Grupos possíveis: todas as linhas do código e, se houver mais de uma unidade, as de cada unidade.
    const porUnidade = new Map<string, VendaShift[]>();
    for (const s of linhas) {
      const u = unidadeComparavel(s.unidade);
      porUnidade.set(u, [...(porUnidade.get(u) ?? []), s]);
    }
    const opcoes = porUnidade.size > 1 ? [linhas, ...porUnidade.values()] : [linhas];
    const validos = opcoes.filter((g) => g.reduce((x, l) => x + l.valor, 0) === t.valor);
    if (validos.length === 0) {
      pendente(linhas, cands, `${descr} × venda Cielo de ${reais(t.valor)} (diferença de ${reais(soma - t.valor)})`, k);
      continue;
    }
    if (validos.length > 1) {
      pendente(linhas, cands, `${descr}; mais de um grupo de linhas fecha com a venda Cielo de ${reais(t.valor)}`, k);
      continue;
    }
    const g = validos[0];
    const fora = linhas.filter((s) => !g.includes(s));
    if (fora.length > 0) {
      // Linhas de outra unidade com o mesmo código: ficam para revisão; a venda já tem o seu grupo.
      for (const s of fora) {
        r.pendentes.push({ shift_id: s.id, candidatos: [t.id], grupo: `doc:${k}`,
          motivo: `DOC ${doc}: a venda Cielo de ${reais(t.valor)} fecha com ${g.length} linha(s) de outra unidade; esta linha tem o mesmo código` });
      }
    }
    const unidadesEc = unidadesDaTransacao(t, vinculos);
    const difs = [...new Set(g.flatMap((s) => [
      ...diferencas(s, t),
      ...(unidadesEc.length > 0 && !unidadesEc.includes(unidadeComparavel(s.unidade))
        ? [`unidade: ${s.unidade} fora do de-para confirmado do EC ${t.estabelecimento}`] : []),
    ]))];
    for (const s of g) {
      r.propostas.push({
        shift_id: s.id, transacao_id: t.id, status: difs.length ? "divergente" : "conciliada", criterio: CRITERIO_DOC, diferencas: difs,
        grupo: g.length > 1 ? `doc:${t.id}` : undefined,
      });
    }
    r.tUsadas.add(t.id);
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
