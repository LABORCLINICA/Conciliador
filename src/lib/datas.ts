/**
 * Datas em pt-BR (dd/mm/aaaa) no fuso America/Sao_Paulo.
 *
 * - Coluna `date` do Postgres chega como "aaaa-mm-dd" e não tem fuso: é formatada direto,
 *   sem passar por `new Date`, que leria o texto como meia-noite UTC e mostraria o dia anterior.
 * - `timestamptz` (ou Date) é convertido para o horário de São Paulo antes de formatar.
 */

export const FUSO = "America/Sao_Paulo";

const RE_DATA_ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

const PARTES_SP = new Intl.DateTimeFormat("en-CA", {
  timeZone: FUSO,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function partesEmSaoPaulo(instante: Date) {
  const p = Object.fromEntries(PARTES_SP.formatToParts(instante).map((x) => [x.type, x.value]));
  return { ano: p.year, mes: p.month, dia: p.day, hora: p.hour, minuto: p.minute };
}

function paraInstante(valor: Date | string): Date | null {
  const d = valor instanceof Date ? valor : new Date(valor);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "2026-10-23" → "23/10/2026"; Date/timestamp → dia em São Paulo. Inválido ou vazio → "". */
export function formatarData(valor: Date | string | null | undefined): string {
  if (valor == null || valor === "") return "";
  if (typeof valor === "string") {
    const m = RE_DATA_ISO.exec(valor);
    if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  }
  const d = paraInstante(valor);
  if (!d) return "";
  const p = partesEmSaoPaulo(d);
  return `${p.dia}/${p.mes}/${p.ano}`;
}

/** Instante → "23/10/2026 15:04" no horário de São Paulo. Inválido ou vazio → "". */
export function formatarDataHora(valor: Date | string | null | undefined): string {
  if (valor == null || valor === "") return "";
  const d = paraInstante(valor);
  if (!d) return "";
  const p = partesEmSaoPaulo(d);
  return `${p.dia}/${p.mes}/${p.ano} ${p.hora}:${p.minuto}`;
}

/** Dia corrente em São Paulo, como "aaaa-mm-dd" (formato da coluna `date`). */
export function dataISOEmSaoPaulo(instante: Date = new Date()): string {
  const p = partesEmSaoPaulo(instante);
  return `${p.ano}-${p.mes}-${p.dia}`;
}

/** "23/10/2026" → "2026-10-23". Data inexistente (31/02) ou fora do formato → null. */
export function parseDataBR(texto: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(texto.trim());
  if (!m) return null;
  const [, dia, mes, ano] = m;
  const d = new Date(Date.UTC(Number(ano), Number(mes) - 1, Number(dia)));
  if (d.getUTCFullYear() !== Number(ano) || d.getUTCMonth() !== Number(mes) - 1 || d.getUTCDate() !== Number(dia)) {
    return null;
  }
  return `${ano}-${mes}-${dia}`;
}
