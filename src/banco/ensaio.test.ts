// @vitest-environment node
/// <reference types="node" />
/**
 * Ensaio do banco em PGlite (Postgres em memória, fora de produção).
 *
 * Aplica supabase/ensaio/base.sql (esqueleto do projeto, com get_user_access do HUB), a migration
 * do Conciliador e supabase/sql/registro_hub_conciliador.sql. Depois exercita, como usuários
 * `authenticated` com auth.uid() simulado, o mesmo código de gravação do app (gravarLeitura) e o motor.
 *
 * Dados: as amostras REAIS, quando estão na máquina (testes marcados "real"), e casos SINTÉTICOS
 * montados aqui (marcados "sintético").
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { gravarLeitura, type ClienteRpc } from "@/lib/importacao/gravacao";
import { lerGrade } from "@/lib/importacao/arquivo";
import { lerConteudo } from "@/lib/importacao/leitores";
import { lerAmostra, temAmostras, temShiftDoc, temVendasHistorico } from "@/lib/importacao/amostrasReais";
import { CRITERIO_DOC } from "@/lib/conciliacao/motor";
import { FILTRO_PADRAO, resumirOcorrencias } from "@/lib/conciliacao/ocorrencias";
import { FILTROS_VAZIOS, filtrarRecebimentos, type LancamentoFiltravel } from "@/lib/recebimentos/filtros";
import { paraCentavos } from "@/lib/moeda";
import type { Leitura, LeituraQualquer, RegistroCieloVenda, RegistroRecebivel, RegistroShift } from "@/lib/importacao/tipos";
import { conciliar } from "@/lib/conciliacao/motor";
import { correcoesParaShift } from "@/lib/conciliacao/correcoesShift";
import type { LinhaShiftView, LinhaTransacaoView } from "@/lib/consultas";
import { transacaoDaLinha, vendaShiftDaLinha, vinculoDaLinha, type LinhaEstabelecimento, type LinhaShift, type LinhaTransacao } from "@/lib/conciliacao/mapeamento";

const RAIZ = join(__dirname, "..", "..");
const ler = (p: string) => readFileSync(join(RAIZ, p), "utf8");

const U = {
  admin1: "00000000-0000-0000-0000-0000000000a1",
  admin2: "00000000-0000-0000-0000-0000000000a2",
  operador: "00000000-0000-0000-0000-0000000000b1",
  leitor: "00000000-0000-0000-0000-0000000000c1",
  bloqueado: "00000000-0000-0000-0000-0000000000d1",
  semPapel: "00000000-0000-0000-0000-0000000000e1",
};

let db: PGlite;

/** Executa como authenticated com auth.uid() = uid (anon se uid for null), confirmando a transação. */
async function como<T>(uid: string | null, fn: () => Promise<T>): Promise<T> {
  await db.exec("BEGIN");
  try {
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [uid ?? ""]);
    await db.exec(uid ? "SET LOCAL ROLE authenticated" : "SET LOCAL ROLE anon");
    const r = await fn();
    await db.exec("COMMIT");
    return r;
  } catch (e) {
    await db.exec("ROLLBACK");
    throw e;
  }
}

async function consulta<T = Record<string, unknown>>(uid: string | null, sql: string, params: unknown[] = []): Promise<T[]> {
  return como(uid, async () => (await db.query<T>(sql, params)).rows);
}

async function erroDe(uid: string | null, sql: string, params: unknown[] = []): Promise<string> {
  try {
    await consulta(uid, sql, params);
    return "";
  } catch (e) {
    return (e as Error).message;
  }
}

/** Adaptador do supabase.rpc para o PGlite, como o usuário informado. */
function clienteComo(uid: string): ClienteRpc {
  return {
    async rpc(fn, args) {
      const nomes = Object.keys(args);
      const valores = nomes.map((k) => {
        const v = args[k];
        // Lista de valores simples vira array do Postgres (como o PostgREST faz para uuid[]); objetos, jsonb.
        if (Array.isArray(v) && v.every((x) => x === null || typeof x !== "object")) return v;
        return v !== null && typeof v === "object" ? JSON.stringify(v) : v;
      });
      try {
        const rows = await consulta<{ r: unknown }>(
          uid,
          `SELECT financeiro.${fn}(${nomes.map((k, i) => `${k} => $${i + 1}`).join(", ")}) AS r`,
          valores,
        );
        return { data: rows[0]?.r ?? null, error: null };
      } catch (e) {
        return { data: null, error: { message: (e as Error).message } };
      }
    },
  };
}

async function contar(tabela: string): Promise<number> {
  const r = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM financeiro.${tabela}`);
  return r.rows[0].n;
}

/** Roda o motor sobre o que está no banco (sem vínculo) e grava as propostas, como a tela faz. */
async function conciliarNoBanco(uid: string) {
  const shift = await consulta<LinhaShift & { vinculo_id: string | null }>(uid, "SELECT * FROM financeiro.conc_v_shift");
  const trans = await consulta<LinhaTransacao & { vinculo_id: string | null }>(uid, "SELECT * FROM financeiro.conc_v_transacoes");
  const est = await consulta<LinhaEstabelecimento>(uid, "SELECT * FROM financeiro.conc_estabelecimentos");
  // Como a tela: sem vínculo entram no motor; os já vinculados só revelam conflitos da regra do DOC.
  const r = conciliar(
    shift.filter((s) => !s.vinculo_id).map(vendaShiftDaLinha), trans.filter((t) => !t.vinculo_id).map(transacaoDaLinha), est.map(vinculoDaLinha),
    { shift: shift.filter((s) => s.vinculo_id).map(vendaShiftDaLinha), transacoes: trans.filter((t) => t.vinculo_id).map(transacaoDaLinha) },
  );
  const { data, error } = await clienteComo(uid).rpc("conc_gravar_vinculos", {
    p_vinculos: r.propostas.map((p) => ({ ...p })),
  });
  if (error) throw new Error(error.message);
  return { resultado: r, gravacao: data as { gravados: number; ignorados: number } };
}

/** "Exportar correções para o Shift" sobre as views, como a tela: período por data da venda; transação fora dele, por id. */
async function correcoesDoBanco(uid: string, de: string, ate: string) {
  // PGlite devolve date como Date; o PostgREST, como texto "aaaa-mm-dd" (o que o app recebe).
  const comoApi = <T extends { data_venda: unknown }>(r: T): T =>
    ({ ...r, data_venda: r.data_venda instanceof Date ? r.data_venda.toISOString().slice(0, 10) : r.data_venda });
  const shift = (await consulta<LinhaShiftView>(uid, "SELECT * FROM financeiro.conc_v_shift WHERE data_venda BETWEEN $1 AND $2", [de, ate])).map(comoApi);
  const trans = (await consulta<LinhaTransacaoView>(uid, "SELECT * FROM financeiro.conc_v_transacoes WHERE data_venda BETWEEN $1 AND $2", [de, ate])).map(comoApi);
  const porId = new Map(trans.map((t) => [t.id, t]));
  const faltam = [...new Set(shift.filter((x) => x.transacao_id && !porId.has(x.transacao_id)).map((x) => x.transacao_id!))];
  if (faltam.length) for (const t of await consulta<LinhaTransacaoView>(uid, "SELECT * FROM financeiro.conc_v_transacoes WHERE id = ANY ($1::uuid[])", [faltam])) porId.set(t.id, comoApi(t));
  return correcoesParaShift(shift, porId);
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(ler("supabase/ensaio/base.sql"));
  for (const [k, id] of Object.entries(U)) {
    const email = k === "admin1" ? "claudinei.rodrigues@laborclinica.com" : k === "admin2" ? "informatica@laboratoriolaborclinica.com.br" : `${k}@teste.local`;
    await db.query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [id, email]);
    await db.query("INSERT INTO public.hub_profiles (id, email, ativo) VALUES ($1, $2, $3)", [id, email, k !== "bloqueado"]);
  }
  await db.exec(ler("supabase/migrations/20261202150000_conciliador_base.sql"));
  await db.exec(ler("supabase/migrations/20261203120000_conciliador_doc_ted_vinculo_agrupado.sql"));
  await db.exec(ler("supabase/migrations/20261203180000_conciliador_vinculo_manual_grupo.sql"));
  await db.exec(ler("supabase/sql/registro_hub_conciliador.sql"));
  // Papéis dos usuários de teste (o HUB faz isso pela tela /admin/usuarios).
  for (const [uid, papel] of [[U.operador, "operador"], [U.leitor, "leitor"], [U.bloqueado, "leitor"]] as const) {
    await db.query(
      `INSERT INTO public.user_app_roles (user_id, app_role_id)
       SELECT $1, har.id FROM public.hub_app_roles har JOIN public.hub_apps a ON a.id = har.app_id
       WHERE a.slug = 'conciliador' AND har.slug = $2`,
      [uid, papel],
    );
  }
}, 60_000);

describe("registro no HUB e acesso", () => {
  it("cartão inativo com 3 papéis; os 2 administradores recebem admin", async () => {
    const app = (await db.query("SELECT url, ativo, icone, cor, ordem FROM public.hub_apps WHERE slug = 'conciliador'")).rows;
    expect(app).toEqual([{ url: "", ativo: false, icone: "ArrowLeftRight", cor: "#7c3aed", ordem: 11 }]);
    const admins = await db.query<{ email: string }>(
      `SELECT u.email FROM public.user_app_roles uar JOIN public.hub_app_roles har ON har.id = uar.app_role_id
       JOIN public.hub_apps a ON a.id = har.app_id JOIN auth.users u ON u.id = uar.user_id
       WHERE a.slug = 'conciliador' AND har.slug = 'admin' ORDER BY 1`,
    );
    expect(admins.rows.map((r) => r.email)).toEqual(["claudinei.rodrigues@laborclinica.com", "informatica@laboratoriolaborclinica.com.br"]);
  });

  it("registro idempotente: rodar de novo não muda URL, ativo nem concessões", async () => {
    await db.query("UPDATE public.hub_apps SET url = 'https://conciliador.teste', ativo = true WHERE slug = 'conciliador'");
    await db.exec(ler("supabase/sql/registro_hub_conciliador.sql"));
    const app = (await db.query("SELECT url, ativo FROM public.hub_apps WHERE slug = 'conciliador'")).rows;
    expect(app).toEqual([{ url: "https://conciliador.teste", ativo: true }]);
    expect((await db.query("SELECT count(*)::int n FROM public.user_app_roles")).rows[0]).toEqual({ n: 5 });
  });

  it("cartão ativo aparece (get_user_access) para quem tem papel e não para quem não tem", async () => {
    const cartoes = async (uid: string) =>
      (await db.query<{ app_slug: string }>("SELECT app_slug FROM public.get_user_access($1)", [uid])).rows.map((r) => r.app_slug);
    expect(await cartoes(U.admin2)).toContain("conciliador");
    expect(await cartoes(U.leitor)).toContain("conciliador");
    expect(await cartoes(U.semPapel)).not.toContain("conciliador");
  });

  it("papéis conferidos pelo banco: sem papel e bloqueado ficam sem acesso", async () => {
    const papeis = async (uid: string) => (await consulta<{ p: string[] }>(uid, "SELECT financeiro.conc_meus_papeis() AS p"))[0].p;
    expect(await papeis(U.admin1)).toEqual(["admin"]);
    expect(await papeis(U.operador)).toEqual(["operador"]);
    expect(await papeis(U.leitor)).toEqual(["leitor"]);
    expect(await papeis(U.bloqueado)).toEqual([]);
    expect(await papeis(U.semPapel)).toEqual([]);
  });

  it("acesso direto sem papel: nenhuma linha visível e nenhuma escrita", async () => {
    await clienteComo(U.operador).rpc("conc_salvar_estabelecimento", {
      p_estabelecimento: "999", p_maquina: "", p_unidade: "UNIDADE TESTE", p_confirmado: false, p_observacao: "",
    });
    expect(await consulta(U.operador, "SELECT 1 FROM financeiro.conc_estabelecimentos WHERE estabelecimento = '999'")).toHaveLength(1);
    expect(await consulta(U.semPapel, "SELECT 1 FROM financeiro.conc_estabelecimentos")).toHaveLength(0);
    expect(await consulta(U.bloqueado, "SELECT 1 FROM financeiro.conc_estabelecimentos")).toHaveLength(0);
    expect(await erroDe(U.semPapel, "SELECT financeiro.conc_iniciar_lote('shift_vendas', 'x', 'h', null, null, 0, '[]', '[]')")).toMatch(/Sem permissão/);
    expect(await erroDe(null, "SELECT 1 FROM financeiro.conc_estabelecimentos")).toMatch(/permission denied/);
    expect(await erroDe(null, "SELECT financeiro.conc_meus_papeis()")).toMatch(/permission denied/);
    await clienteComo(U.operador).rpc("conc_remover_estabelecimento", {
      p_id: (await db.query<{ id: string }>("SELECT id FROM financeiro.conc_estabelecimentos WHERE estabelecimento = '999'")).rows[0].id,
    });
  });

  it("leitor lê, mas não importa nem grava direto na tabela", async () => {
    expect(await erroDe(U.leitor, "SELECT financeiro.conc_iniciar_lote('shift_vendas', 'x', 'h', null, null, 0, '[]', '[]')")).toMatch(/Sem permissão/);
    expect(await erroDe(U.operador, "INSERT INTO financeiro.conc_estabelecimentos (estabelecimento, unidade_shift) VALUES ('1', 'X')")).toMatch(/permission denied/);
    expect(await erroDe(U.operador, "DELETE FROM financeiro.conc_lotes")).toMatch(/permission denied/);
  });
});

// ---------------------------------------------------------------------------------------------
// Dados sintéticos
// ---------------------------------------------------------------------------------------------

type ShiftSintetico = Omit<RegistroShift, "linha" | "chave" | "doc_ted" | "doc_confirmavel"> & Partial<Pick<RegistroShift, "doc_ted" | "doc_confirmavel" | "chave">>;
function leituraShift(registros: ShiftSintetico[]): Leitura<"shift_vendas"> {
  return {
    tipo: "shift_vendas", erros: [], avisos: [], campoPeriodo: "data da venda", periodoVendas: null,
    periodo: { inicio: registros[0].data_venda, fim: registros[0].data_venda },
    registros: registros.map((r, i) => ({
      doc_ted: null, doc_confirmavel: false, ...r, linha: i + 2, chave: r.chave ?? `SINT|${r.data_venda}|${r.os}|${r.valor}|#1`,
    })),
  };
}

function venda(p: Partial<RegistroCieloVenda> & { nsu: string }): RegistroCieloVenda {
  const base: RegistroCieloVenda = {
    linha: 11, chave_transacao: "", estabelecimento: "1000000001", cnpj: "00.000.000/0001-00", data_venda: "2026-12-01",
    hora_venda: "10:00", forma_pagamento: "Débito à vista", modalidade: "debito", bandeira: "VISA", parcelas: 1, valor: 8950,
    status_venda: "Aprovada", motivo: "", canal: "Máquina", captura: "Contactless", maquina: "00000001", nsu: p.nsu,
    autorizacao: `A${p.nsu}`, cartao: "", pedido: "", tid: "", id_pix: "", txid: "", evento: null,
  };
  const v = { ...base, ...p };
  return { ...v, chave_transacao: `${v.estabelecimento}|${v.data_venda}|${v.nsu}|${v.autorizacao}` };
}

function leituraVendas(registros: RegistroCieloVenda[]): Leitura<"cielo_vendas"> {
  return {
    tipo: "cielo_vendas", erros: [], avisos: [], campoPeriodo: "data da venda", periodoVendas: null,
    periodo: { inicio: "2026-12-01", fim: "2026-12-01" }, registros: registros.map((r, i) => ({ ...r, linha: i + 11 })),
  };
}

function parcela(t: RegistroCieloVenda, n: number, situacao: "liquidado" | "previsto", pagoEm: string | null, previstaPara: string): RegistroRecebivel {
  const bruto = Math.round(t.valor / t.parcelas);
  return {
    linha: 10 + n, chave: `${t.chave_transacao}|P${n}|VENDA PARCELADA`, chave_transacao: t.chave_transacao,
    estabelecimento: t.estabelecimento, data_pagamento: pagoEm, data_lancamento: t.data_venda, data_prevista: previstaPara,
    tipo_lancamento: "Venda parcelada", forma_pagamento: "Crédito parcelado loja", modalidade: "credito", bandeira: t.bandeira,
    bruto, taxa: -Math.round(bruto * 0.0259), liquido: bruto - Math.round(bruto * 0.0259),
    status_pagamento: situacao === "liquidado" ? "Pago" : "Previsto", situacao, data_venda: t.data_venda, hora_venda: "10:00",
    autorizacao: t.autorizacao, nsu: t.nsu, codigo_venda: `CV${t.nsu}`, tid: "", id_pix: "", txid: "", id_pagamento_pix: "",
    cartao: "", numero_parcela: n, total_parcelas: t.parcelas, valor_total_transacao: t.valor, maquina: t.maquina,
    lote_cielo: "", chave_ur: "", banco: "", agencia: "", conta: "", eh_ajuste: false, evento: null,
  };
}

function leituraRecebiveis(registros: RegistroRecebivel[]): Leitura<"cielo_recebiveis"> {
  const datas = registros.map((r) => r.data_pagamento ?? r.data_prevista!).sort();
  return {
    tipo: "cielo_recebiveis", erros: [], avisos: [], campoPeriodo: "data de pagamento (ou prevista)",
    periodo: { inicio: datas[0], fim: datas[datas.length - 1] }, periodoVendas: null, registros,
  };
}

const hash = (s: string) => ({ nome: `${s}.xlsx`, hash: `hash-${s}` });

describe("importação, conciliação e recebimento (sintético)", () => {
  const UNI = "UNIDADE SINTETICA - CNES 0000001";
  const parcelada = venda({ nsu: "500001", modalidade: "credito", forma_pagamento: "Crédito parcelado loja", parcelas: 3, valor: 30000, bandeira: "MASTERCARD" });
  const ambigua1 = venda({ nsu: "500002" });
  const ambigua2 = venda({ nsu: "500003" });

  it("importa vendas Shift e Cielo; reimportar não duplica", async () => {
    const shift = leituraShift([
      { data_venda: "2026-12-01", os: "900-1", descricao: "Recebimento da O.S.: 900-1", unidade: UNI, pagamento: "Master-3x Crédito", modalidade: "credito", bandeira: "MASTERCARD", parcelas: 3, valor: 30000 },
      { data_venda: "2026-12-01", os: "900-2", descricao: "Recebimento da O.S.: 900-2", unidade: UNI, pagamento: "VISA - DEBITO", modalidade: "debito", bandeira: "VISA", parcelas: 1, valor: 8950 },
      { data_venda: "2026-12-01", os: "900-3", descricao: "Recebimento da O.S.: 900-3", unidade: UNI, pagamento: "VISA - DEBITO", modalidade: "debito", bandeira: "VISA", parcelas: 1, valor: 8950 },
    ]);
    const c = clienteComo(U.operador);
    expect(await gravarLeitura(c, shift, hash("shift-sint"))).toMatchObject({ status: "concluido", novos: 3, existentes: 0 });
    expect(await gravarLeitura(c, shift, hash("shift-sint"))).toMatchObject({ status: "concluido", novos: 0, existentes: 3 });
    const vendas = leituraVendas([parcelada, ambigua1, ambigua2]);
    expect(await gravarLeitura(c, vendas, hash("vendas-sint"))).toMatchObject({ novos: 3 });
    expect(await gravarLeitura(c, vendas, hash("vendas-sint"))).toMatchObject({ novos: 0, existentes: 3 });
    expect(await contar("conc_shift_vendas")).toBe(3);
    expect(await contar("conc_cielo_transacoes")).toBe(3);
  });

  it("sem vínculo de estabelecimento confirmado, nada concilia", async () => {
    const { resultado } = await conciliarNoBanco(U.operador);
    expect(resultado.propostas).toEqual([]);
  });

  it("vínculo inequívoco grava conciliada; o caso ambíguo (2 × 2 débitos iguais) fica pendente", async () => {
    await clienteComo(U.operador).rpc("conc_salvar_estabelecimento", {
      p_estabelecimento: "1000000001", p_maquina: "", p_unidade: UNI, p_confirmado: true, p_observacao: "ensaio",
    });
    const { resultado, gravacao } = await conciliarNoBanco(U.operador);
    expect(resultado.propostas).toHaveLength(1);
    expect(resultado.propostas[0].status).toBe("conciliada");
    expect(resultado.pendentes).toHaveLength(2);
    expect(gravacao).toMatchObject({ gravados: 1, ignorados: 0 });
    const v = await consulta<{ os: string; status_conciliacao: string }>(U.leitor, "SELECT os, status_conciliacao FROM financeiro.conc_v_shift ORDER BY os");
    expect(v).toEqual([
      { os: "900-1", status_conciliacao: "conciliada" },
      { os: "900-2", status_conciliacao: null },
      { os: "900-3", status_conciliacao: null },
    ]);
  });

  it("vínculo manual resolve o ambíguo; regravar propostas não sobrescreve vínculo existente", async () => {
    const ids = await consulta<{ id: string; os?: string; nsu?: string }>(U.operador,
      `SELECT (SELECT id FROM financeiro.conc_shift_vendas WHERE os = '900-2') AS s, (SELECT id FROM financeiro.conc_cielo_transacoes WHERE nsu = '500002') AS t`);
    const { s, t } = ids[0] as unknown as { s: string; t: string };
    const sem = await clienteComo(U.operador).rpc("conc_vincular_manual", { p_shift: s, p_transacao: t, p_observacao: "" });
    expect(sem.error?.message).toMatch(/motivo/);
    const ok = await clienteComo(U.operador).rpc("conc_vincular_manual", { p_shift: s, p_transacao: t, p_observacao: "conferido no comprovante" });
    expect(ok.error).toBeNull();
    const dup = await clienteComo(U.operador).rpc("conc_vincular_manual", { p_shift: s, p_transacao: t, p_observacao: "de novo" });
    expect(dup.error?.message).toMatch(/já tem vínculo/);
    const { resultado, gravacao } = await conciliarNoBanco(U.operador);
    // Restou um par (900-3 × 500003): agora é inequívoco.
    expect(resultado.propostas).toHaveLength(1);
    expect(gravacao.gravados).toBe(1);
    expect(await contar("conc_vinculos")).toBe(3);
  });

  it("recebimento parcial e total da venda parcelada (3x), previsto × liquidado", async () => {
    const c = clienteComo(U.operador);
    const status = async () =>
      (await consulta<{ status_recebimento: string; parcelas_liquidadas: number; parcelas_previstas: number; liquido_liquidado: string }>(
        U.leitor,
        `SELECT status_recebimento, parcelas_liquidadas::int, parcelas_previstas::int, liquido_liquidado::text
         FROM financeiro.conc_v_transacoes WHERE nsu = '500001'`,
      ))[0];

    // Agenda: 3 parcelas previstas. Nenhuma liquidada.
    await gravarLeitura(c, leituraRecebiveis([
      parcela(parcelada, 1, "previsto", null, "2026-12-31"),
      parcela(parcelada, 2, "previsto", null, "2027-01-30"),
      parcela(parcelada, 3, "previsto", null, "2027-03-01"),
    ]), hash("agenda"));
    expect(await status()).toMatchObject({ status_recebimento: "prevista", parcelas_liquidadas: 0, parcelas_previstas: 3, liquido_liquidado: "0.00" });

    // 1ª parcela paga: parcial. O lançamento previsto vira liquidado (mesmo registro, atualizado).
    const r1 = await gravarLeitura(c, leituraRecebiveis([parcela(parcelada, 1, "liquidado", "2026-12-31", "2026-12-31")]), hash("pago-1"));
    expect(r1).toMatchObject({ novos: 0, atualizados: 1 });
    expect(await status()).toMatchObject({ status_recebimento: "parcial", parcelas_liquidadas: 1, parcelas_previstas: 2, liquido_liquidado: "97.41" });

    // Arquivo antigo (agenda) reimportado não desfaz a liquidação.
    await gravarLeitura(c, leituraRecebiveis([parcela(parcelada, 1, "previsto", null, "2026-12-31")]), hash("agenda-de-novo"));
    expect((await status()).parcelas_liquidadas).toBe(1);

    // Demais parcelas pagas: recebida.
    await gravarLeitura(c, leituraRecebiveis([
      parcela(parcelada, 2, "liquidado", "2027-01-30", "2027-01-30"),
      parcela(parcelada, 3, "liquidado", "2027-03-01", "2027-03-01"),
    ]), hash("pago-2-3"));
    expect(await status()).toMatchObject({ status_recebimento: "recebida", parcelas_liquidadas: 3, parcelas_previstas: 0 });
    expect(await contar("conc_cielo_recebiveis")).toBe(3);

    // A venda conciliada aparece na visão de baixa, separada do status de conciliação.
    const baixa = await consulta<{ os: string; status_recebimento: string; total_parcelas: number }>(U.leitor,
      "SELECT os, status_recebimento, total_parcelas FROM financeiro.conc_v_baixa_erp WHERE os = '900-1'");
    expect(baixa).toEqual([{ os: "900-1", status_recebimento: "recebida", total_parcelas: 3 }]);
  });

  it("desfazer vínculo guarda o histórico e libera os dois lados", async () => {
    const v = (await consulta<{ id: string }>(U.operador, "SELECT vinculo_id AS id FROM financeiro.conc_v_shift WHERE os = '900-3'"))[0];
    const r = await clienteComo(U.operador).rpc("conc_desfazer_vinculo", { p_id: v.id, p_motivo: "ensaio" });
    expect(r.error).toBeNull();
    expect(await contar("conc_vinculos_desfeitos")).toBe(1);
    expect(await contar("conc_vinculos")).toBe(2);
  });

  it("divergência: confirmar passa a conciliada", async () => {
    const shift = leituraShift([
      { data_venda: "2026-12-02", os: "901-1", descricao: "", unidade: UNI, pagamento: "VISA - DEBITO", modalidade: "debito", bandeira: "VISA", parcelas: 1, valor: 4900 },
    ]);
    const c = clienteComo(U.operador);
    await gravarLeitura(c, shift, hash("shift-div"));
    await gravarLeitura(c, leituraVendas([venda({ nsu: "600001", data_venda: "2026-12-02", modalidade: "credito", forma_pagamento: "Crédito à vista", valor: 4900 })]), hash("vendas-div"));
    const { resultado } = await conciliarNoBanco(U.operador);
    const div = resultado.propostas.find((p) => p.status === "divergente");
    expect(div?.diferencas).toEqual(["modalidade: Shift débito × Cielo crédito"]);
    const id = (await consulta<{ id: string }>(U.operador, "SELECT vinculo_id AS id FROM financeiro.conc_v_shift WHERE os = '901-1'"))[0].id;
    expect((await c.rpc("conc_confirmar_vinculo", { p_id: id })).error).toBeNull();
    expect((await consulta<{ s: string }>(U.leitor, "SELECT status_conciliacao AS s FROM financeiro.conc_v_shift WHERE os = '901-1'"))[0].s).toBe("conciliada");
  });
});

describe("Numero DOC TED e vínculo agrupado (sintético)", () => {
  // Identificadores fictícios. Data, EC e unidades próprios, para não interferir nos outros blocos.
  const DIA = "2026-12-05";
  const EC = "1000000002";
  const UNI_D = "UNIDADE DOC - CNES 0000003";
  const UNI_E = "UNIDADE DOC E - CNES 0000004";
  const deb = { data_venda: DIA, unidade: UNI_D, pagamento: "VISA - DEBITO", modalidade: "debito", bandeira: "VISA", parcelas: 1 } as const;
  const linha = (os: string, valor: number, extra: Partial<ShiftSintetico> = {}): ShiftSintetico =>
    ({ ...deb, os, descricao: `Recebimento da O.S.: ${os}`, valor, ...extra });
  /** Mesmas linhas nos dois leiautes: o antigo sem DOC, o novo com DOC. 910-3 aparece 2× com DOC diferente. */
  const shiftComDoc = (doc5: string) => leituraShift([
    linha("910-1", 2550, { doc_ted: "900001", doc_confirmavel: true }),
    linha("910-2", 8950, { doc_ted: "900001", doc_confirmavel: true }),
    linha("910-3", 5000, { doc_ted: "900003", doc_confirmavel: false, chave: `SINT|${DIA}|910-3|5000|#1` }),
    linha("910-3", 5000, { doc_ted: "900004", doc_confirmavel: false, chave: `SINT|${DIA}|910-3|5000|#2` }),
    linha("910-5", 4000, { doc_ted: doc5, doc_confirmavel: true }),
  ]);
  const shiftAntigo = () => {
    const l = shiftComDoc("");
    return { ...l, registros: l.registros.map((r) => ({ ...r, doc_ted: null, doc_confirmavel: false })) };
  };
  const cielo = (nsu: string, autorizacao: string, valor: number, p: Partial<RegistroCieloVenda> = {}) =>
    venda({ nsu, autorizacao, valor, data_venda: DIA, estabelecimento: EC, maquina: "00000021", ...p });
  const t115 = cielo("700001", "900001", 11500);
  const t40 = cielo("700005", "900005", 4000);
  const tDiv = cielo("700020", "900020", 5000);
  const tAmb1 = cielo("700030", "900030", 6000);
  const tAmb2 = cielo("700031", "900030", 6000, { maquina: "00000022" });
  const tDif = cielo("700040", "900040", 1500);

  const idShift = async (os: string, chave?: string) =>
    (await consulta<{ id: string }>(U.operador, `SELECT id FROM financeiro.conc_shift_vendas WHERE os = $1 AND ($2::text IS NULL OR chave = $2) LIMIT 1`, [os, chave ?? null]))[0].id;
  const idTrans = async (nsu: string) =>
    (await consulta<{ id: string }>(U.operador, "SELECT id FROM financeiro.conc_cielo_transacoes WHERE nsu = $1", [nsu]))[0].id;
  const docs = async () =>
    (await consulta<{ os: string; doc_ted: string | null }>(U.leitor,
      `SELECT os, doc_ted FROM financeiro.conc_shift_vendas WHERE data_venda = $1 AND os LIKE '910-%' ORDER BY chave`, [DIA]));

  it("reimportar o leiaute novo sobre o antigo complementa o DOC só onde a identidade é confirmada, sem duplicar nem mexer em vínculo", async () => {
    const c = clienteComo(U.operador);
    expect(await gravarLeitura(c, shiftAntigo(), hash("doc-antigo"))).toMatchObject({ novos: 5, existentes: 0, atualizados: 0 });
    await gravarLeitura(c, leituraVendas([t115, t40, tDiv, tAmb1, tAmb2, tDif]), hash("doc-vendas"));
    // Vínculo manual anterior (leiaute antigo): deve sobreviver à reimportação.
    const manual = await c.rpc("conc_vincular_manual", { p_shift: await idShift("910-5"), p_transacao: await idTrans("700005"), p_observacao: "conferido" });
    expect(manual.error).toBeNull();
    const vinculosAntes = await consulta(U.leitor, "SELECT id, shift_id, transacao_id, status FROM financeiro.conc_vinculos ORDER BY id");
    const totalAntes = await contar("conc_shift_vendas");

    expect(await gravarLeitura(c, shiftComDoc("900005"), hash("doc-novo"))).toMatchObject({ novos: 0, existentes: 2, atualizados: 3 });
    expect(await contar("conc_shift_vendas")).toBe(totalAntes);
    expect(await docs()).toEqual([
      { os: "910-1", doc_ted: "900001" },
      { os: "910-2", doc_ted: "900001" },
      { os: "910-3", doc_ted: null }, // repetida com DOC diferente: identidade não confirmável
      { os: "910-3", doc_ted: null },
      { os: "910-5", doc_ted: "900005" },
    ]);
    // Um DOC diferente num arquivo posterior não sobrescreve o já gravado.
    expect(await gravarLeitura(c, shiftComDoc("900006"), hash("doc-novo-2"))).toMatchObject({ novos: 0, existentes: 5, atualizados: 0 });
    expect((await docs())[4]).toEqual({ os: "910-5", doc_ted: "900005" });
    expect(await consulta(U.leitor, "SELECT id, shift_id, transacao_id, status FROM financeiro.conc_vinculos ORDER BY id")).toEqual(vinculosAntes);
  });

  it("EC com duas unidades confirmadas; edição pelo id não cria outro registro", async () => {
    const c = clienteComo(U.operador);
    for (const u of [UNI_D, UNI_E]) {
      expect((await c.rpc("conc_salvar_estabelecimento", { p_estabelecimento: EC, p_maquina: "", p_unidade: u, p_confirmado: true, p_observacao: "ensaio" })).error).toBeNull();
    }
    const id = (await consulta<{ id: string }>(U.operador, "SELECT id FROM financeiro.conc_estabelecimentos WHERE estabelecimento = $1 AND unidade_shift = $2", [EC, UNI_E]))[0].id;
    expect((await c.rpc("conc_salvar_estabelecimento", { p_estabelecimento: EC, p_maquina: "", p_unidade: UNI_E, p_confirmado: true, p_observacao: "editado", p_id: id })).error).toBeNull();
    expect(await consulta(U.leitor, "SELECT unidade_shift, observacao FROM financeiro.conc_estabelecimentos WHERE estabelecimento = $1 ORDER BY unidade_shift", [EC]))
      .toEqual([{ unidade_shift: UNI_D, observacao: "ensaio" }, { unidade_shift: UNI_E, observacao: "editado" }]);
  });

  it("25,50 + 89,50 com o mesmo DOC = venda Cielo de 115,00: um vínculo agrupado; ambíguo e diferença de valor ficam pendentes", async () => {
    const c = clienteComo(U.operador);
    await gravarLeitura(c, leituraShift([
      linha("920-1", 3000, { bandeira: "MASTERCARD", pagamento: "MASTERCARD - DEBITO", doc_ted: "900020", doc_confirmavel: true }),
      linha("920-2", 2000, { bandeira: "MASTERCARD", pagamento: "MASTERCARD - DEBITO", doc_ted: "900020", doc_confirmavel: true }),
      linha("930-1", 6000, { doc_ted: "900030", doc_confirmavel: true }),
      linha("940-1", 1000, { doc_ted: "900040", doc_confirmavel: true }),
    ]), hash("doc-casos"));
    const { resultado, gravacao } = await conciliarNoBanco(U.operador);
    expect(gravacao).toMatchObject({ gravados: 4, ignorados: 0 });

    const v = await consulta<{ os: string; grupo_id: string | null; status_conciliacao: string; grupo_linhas: number; grupo_valor: string; valor_cielo: string; nsu: string }>(U.leitor,
      `SELECT os, grupo_id, status_conciliacao, grupo_linhas, grupo_valor::text, valor_cielo::text, nsu FROM financeiro.conc_v_shift
       WHERE data_venda = $1 AND os IN ('910-1', '910-2') ORDER BY os`, [DIA]);
    expect(v.map((x) => ({ ...x, grupo_id: undefined }))).toEqual([
      { os: "910-1", status_conciliacao: "conciliada", grupo_linhas: 2, grupo_valor: "115.00", valor_cielo: "115.00", nsu: "700001" },
      { os: "910-2", status_conciliacao: "conciliada", grupo_linhas: 2, grupo_valor: "115.00", valor_cielo: "115.00", nsu: "700001" },
    ]);
    expect(v[0].grupo_id).not.toBeNull();
    expect(v[1].grupo_id).toBe(v[0].grupo_id);
    // Uma linha por transação, com as duas linhas do Shift.
    const t = await consulta<{ shift_ids: string[]; grupo_id: string }>(U.leitor, "SELECT shift_ids, grupo_id FROM financeiro.conc_v_transacoes WHERE nsu = '700001'");
    expect(t).toHaveLength(1);
    expect(t[0].shift_ids).toEqual([await idShift("910-1"), await idShift("910-2")]);
    expect(t[0].grupo_id).toBe(v[0].grupo_id);

    // Bandeira diferente: grupo divergente. Ambíguo (2 vendas com o mesmo código) e soma diferente: pendentes.
    expect((await consulta<{ os: string; s: string }>(U.leitor, "SELECT os, status_conciliacao AS s FROM financeiro.conc_v_shift WHERE os LIKE '920-%' ORDER BY os")).map((x) => x.s))
      .toEqual(["divergente", "divergente"]);
    const pend = new Map(resultado.pendentes.map((p) => [p.shift_id, p.motivo]));
    expect(pend.get(await idShift("930-1"))).toMatch(/2 vendas Cielo com o mesmo código/);
    expect(pend.get(await idShift("940-1"))).toMatch(/R\$ 10,00 × venda Cielo de R\$ 15,00/);
    expect(await consulta(U.leitor, "SELECT 1 FROM financeiro.conc_v_shift WHERE os IN ('930-1', '940-1') AND vinculo_id IS NOT NULL")).toEqual([]);
    // 910-3 (sem DOC confiável) fica fora: sem venda Cielo de 50,00.
    expect(await consulta(U.leitor, "SELECT 1 FROM financeiro.conc_v_shift WHERE os = '910-3' AND vinculo_id IS NOT NULL")).toEqual([]);
  });

  it("Recebimentos e Baixa: um recebimento por parcela, as duas linhas do Shift, liquidação só na 1ª linha", async () => {
    await gravarLeitura(clienteComo(U.operador), leituraRecebiveis([parcela(t115, 1, "liquidado", DIA, DIA)]), hash("doc-receb"));
    const rt = await consulta<{ status_recebimento: string; bruto_liquidado: string }>(U.leitor,
      `SELECT status_recebimento, bruto_liquidado::text FROM financeiro.conc_v_recebimento_transacao WHERE transacao_id = $1`, [await idTrans("700001")]);
    expect(rt).toEqual([{ status_recebimento: "recebida", bruto_liquidado: "115.00" }]);
    expect(await consulta(U.leitor, "SELECT 1 FROM financeiro.conc_cielo_recebiveis WHERE nsu = '700001'")).toHaveLength(1);

    const baixa = await consulta<{ os: string; valor_shift: string; grupo_ordem: number; grupo_linhas: number; bruto_liquidado: string | null; status_recebimento: string; doc_ted: string; valor_cielo: string }>(U.leitor,
      `SELECT os, valor_shift::text, grupo_ordem, grupo_linhas, bruto_liquidado::text, status_recebimento, doc_ted, valor_cielo::text
       FROM financeiro.conc_v_baixa_erp WHERE nsu = '700001' ORDER BY grupo_ordem`);
    expect(baixa).toEqual([
      { os: "910-1", valor_shift: "25.50", grupo_ordem: 1, grupo_linhas: 2, bruto_liquidado: "115.00", status_recebimento: "recebida", doc_ted: "900001", valor_cielo: "115.00" },
      { os: "910-2", valor_shift: "89.50", grupo_ordem: 2, grupo_linhas: 2, bruto_liquidado: null, status_recebimento: "recebida", doc_ted: "900001", valor_cielo: "115.00" },
    ]);
    // Somando a coluna de liquidação da Baixa, a venda entra uma vez só.
    const soma = await consulta<{ s: string }>(U.leitor, "SELECT sum(bruto_liquidado)::text AS s FROM financeiro.conc_v_baixa_erp WHERE nsu = '700001'");
    expect(soma[0].s).toBe("115.00");
  });

  it("o banco recusa grupo com soma diferente e vínculo avulso numa transação já agrupada", async () => {
    const c = clienteComo(U.operador);
    const r = await c.rpc("conc_gravar_vinculos", { p_vinculos: [
      { shift_id: await idShift("940-1"), transacao_id: await idTrans("700040"), status: "conciliada", criterio: "teste", diferencas: [], grupo: "g" },
      { shift_id: await idShift("910-3", `SINT|${DIA}|910-3|5000|#1`), transacao_id: await idTrans("700040"), status: "conciliada", criterio: "teste", diferencas: [], grupo: "g" },
    ] });
    expect(r.data).toMatchObject({ gravados: 0, ignorados: 2 });
    const m = await c.rpc("conc_vincular_manual", { p_shift: await idShift("930-1"), p_transacao: await idTrans("700001"), p_observacao: "teste" });
    expect(m.error?.message).toMatch(/já tem vínculo/);
    // Grupo que inclui linha já vinculada: nada é gravado.
    const g = await c.rpc("conc_gravar_vinculos", { p_vinculos: [
      { shift_id: await idShift("910-1"), transacao_id: await idTrans("700030"), status: "conciliada", criterio: "teste", diferencas: [], grupo: "h" },
      { shift_id: await idShift("930-1"), transacao_id: await idTrans("700030"), status: "conciliada", criterio: "teste", diferencas: [], grupo: "h" },
    ] });
    expect(g.data).toMatchObject({ gravados: 0 });
  });

  it("confirmar e desfazer agem no grupo inteiro; sem o de-para, o grupo volta pelos novos vínculos", async () => {
    const c = clienteComo(U.operador);
    const ids = await consulta<{ id: string }>(U.operador, "SELECT vinculo_id AS id FROM financeiro.conc_v_shift WHERE os LIKE '920-%' ORDER BY os");
    expect((await c.rpc("conc_confirmar_vinculo", { p_id: ids[0].id })).error).toBeNull();
    expect((await consulta<{ s: string }>(U.leitor, "SELECT status_conciliacao AS s FROM financeiro.conc_v_shift WHERE os LIKE '920-%'")).map((x) => x.s))
      .toEqual(["conciliada", "conciliada"]);
    const desfeitosAntes = await contar("conc_vinculos_desfeitos");
    expect((await c.rpc("conc_desfazer_vinculo", { p_id: ids[1].id, p_motivo: "ensaio" })).error).toBeNull();
    expect(await consulta(U.leitor, "SELECT 1 FROM financeiro.conc_vinculos v JOIN financeiro.conc_shift_vendas s ON s.id = v.shift_id WHERE s.os LIKE '920-%'")).toEqual([]);
    const desf = await consulta<{ grupo_id: string }>(U.leitor, "SELECT grupo_id FROM financeiro.conc_vinculos_desfeitos ORDER BY desfeito_em DESC, id LIMIT 2");
    expect(await contar("conc_vinculos_desfeitos")).toBe(desfeitosAntes + 2);
    expect(desf[0].grupo_id).not.toBeNull();
    expect(desf[1].grupo_id).toBe(desf[0].grupo_id);

    // Sem de-para do EC fictício, o grupo desfeito volta pelos "Novos vínculos" (o código não exige de-para):
    // continua divergente pela bandeira e, gravado, não duplica nem mexe nos outros vínculos.
    for (const e of await consulta<{ id: string }>(U.operador, "SELECT id FROM financeiro.conc_estabelecimentos WHERE estabelecimento = $1", [EC])) {
      await c.rpc("conc_remover_estabelecimento", { p_id: e.id });
    }
    const vinculosAntes = await contar("conc_vinculos");
    const { resultado, gravacao } = await conciliarNoBanco(U.operador);
    const [id9201, id9202] = [await idShift("920-1"), await idShift("920-2")];
    expect(resultado.propostas.filter((p) => p.shift_id === id9201 || p.shift_id === id9202).map((p) => p.status)).toEqual(["divergente", "divergente"]);
    expect(gravacao.gravados).toBe(2);
    expect(await contar("conc_vinculos")).toBe(vinculosAntes + 2);
    // Os pendentes (dois candidatos; soma diferente) seguem pendentes.
    expect(resultado.pendentes.map((p) => p.shift_id)).toEqual(expect.arrayContaining([await idShift("930-1"), await idShift("940-1")]));
  });
});

describe("vínculo manual de várias linhas com uma venda Cielo (sintético)", () => {
  // Fictício: duas O.S. (89,50 + 27,00) pagas numa venda Cielo de 116,00, com o mesmo DOC = autorização.
  const DIA = "2026-12-06";
  const EC = "1000000003";
  const UNI = "UNIDADE MANUAL - CNES 0000005";
  const linha = (os: string, valor: number, doc: string): ShiftSintetico => ({
    data_venda: DIA, os, descricao: `Recebimento da O.S.: ${os}`, unidade: UNI, pagamento: "ELO - DEBITO", modalidade: "debito",
    bandeira: "ELO", parcelas: 1, valor, doc_ted: doc, doc_confirmavel: true,
  });
  const cielo = (nsu: string, autorizacao: string, valor: number) =>
    venda({ nsu, autorizacao, valor, data_venda: DIA, estabelecimento: EC, maquina: "00000031", bandeira: "ELO" });
  const t116 = cielo("800001", "900050", 11600);
  const tOutra = cielo("800002", "900060", 3000);
  const tExata = cielo("800003", "900070", 5000);
  const id = async (os: string) => (await consulta<{ id: string }>(U.operador, "SELECT id FROM financeiro.conc_shift_vendas WHERE os = $1", [os]))[0].id;
  const idT = async (nsu: string) => (await consulta<{ id: string }>(U.operador, "SELECT id FROM financeiro.conc_cielo_transacoes WHERE nsu = $1", [nsu]))[0].id;
  const manual = async (uid: string, nsu: string, oss: string[], motivo: string) =>
    clienteComo(uid).rpc("conc_vincular_manual_grupo", { p_transacao: await idT(nsu), p_shifts: await Promise.all(oss.map(id)), p_observacao: motivo });
  const vinculos = () => consulta<{ os: string; status: string; origem: string; grupo: boolean; diferencas: string[] }>(U.leitor,
    `SELECT s.os, v.status, v.origem, v.grupo_id IS NOT NULL AS grupo, v.diferencas FROM financeiro.conc_vinculos v
     JOIN financeiro.conc_shift_vendas s ON s.id = v.shift_id WHERE s.data_venda = $1 ORDER BY s.os`, [DIA]);

  it("vínculo manual existente (1 O.S.) + inclusão da 2ª O.S.: um grupo divergente com R$ 0,50 a menor na Cielo", async () => {
    const c = clienteComo(U.operador);
    await gravarLeitura(c, leituraShift([linha("960-1", 8950, "900050"), linha("960-2", 2700, "900050"), linha("960-3", 3000, ""),
      linha("960-4", 2000, ""), linha("960-5", 3000, "")]), hash("manual-shift"));
    await gravarLeitura(c, leituraVendas([t116, tOutra, tExata]), hash("manual-vendas"));
    // Situação de partida (como em produção): vínculo manual avulso da 1ª O.S., gravado pela função antiga.
    expect((await c.rpc("conc_vincular_manual", { p_shift: await id("960-1"), p_transacao: await idT("800001"), p_observacao: "duas O.S. num pagamento" })).error).toBeNull();

    // A 2ª O.S. fica pendente por conflito, com a venda já vinculada como candidata (para complementar).
    const { resultado } = await conciliarNoBanco(U.operador);
    const id2 = await id("960-2");
    expect(resultado.pendentes.find((x) => x.shift_id === id2)).toMatchObject({ candidatos: [await idT("800001")] });

    // Sem justificativa: recusado.
    expect((await manual(U.operador, "800001", ["960-2"], " ")).error?.message).toMatch(/motivo/);
    // Leitor não grava.
    expect((await manual(U.leitor, "800001", ["960-2"], "x")).error?.message).toMatch(/Sem permissão/);

    const r = await manual(U.operador, "800001", ["960-2"], "desconto de R$ 0,50 no caixa");
    expect(r.error).toBeNull();
    expect(r.data).toMatchObject({ status: "divergente", linhas: 2, incluidas: 1 });
    const v = await vinculos();
    const dif = ["valor: Shift R$ 116,50 × Cielo R$ 116,00 (diferença de R$ 0,50 a menor na Cielo)"];
    expect(v.filter((x) => x.os.startsWith("960-1") || x.os.startsWith("960-2"))).toEqual([
      { os: "960-1", status: "divergente", origem: "manual", grupo: true, diferencas: dif },
      { os: "960-2", status: "divergente", origem: "manual", grupo: true, diferencas: dif },
    ]);
    // Valores originais preservados.
    expect(await consulta(U.leitor, "SELECT valor::text FROM financeiro.conc_shift_vendas WHERE os IN ('960-1', '960-2') ORDER BY os"))
      .toEqual([{ valor: "89.50" }, { valor: "27.00" }]);
    expect(await consulta(U.leitor, "SELECT valor::text FROM financeiro.conc_cielo_transacoes WHERE nsu = '800001'")).toEqual([{ valor: "116.00" }]);
    // Uma linha na visão de transações, com as duas O.S.
    const t = await consulta<{ shift_ids: string[]; status_conciliacao: string }>(U.leitor, "SELECT shift_ids, status_conciliacao FROM financeiro.conc_v_transacoes WHERE nsu = '800001'");
    expect(t).toEqual([{ shift_ids: [await id("960-1"), id2], status_conciliacao: "divergente" }]);
    // O motor não propõe nada para o grupo (as duas linhas e a venda estão vinculadas).
    const depois = await conciliarNoBanco(U.operador);
    expect(depois.resultado.pendentes.some((x) => x.shift_id === id2)).toBe(false);
  });

  it("atômico: linha já vinculada a outra transação impede a inclusão e nada é gravado", async () => {
    const c = clienteComo(U.operador);
    expect((await c.rpc("conc_vincular_manual_grupo", { p_transacao: await idT("800002"), p_shifts: [await id("960-3")], p_observacao: "comprovante" })).data)
      .toMatchObject({ status: "conciliada", linhas: 1 });
    const antes = await vinculos();
    // 960-3 (já na venda 800002) junto com uma linha livre (960-4) → erro; 960-4 continua sem vínculo.
    const r = await manual(U.operador, "800001", ["960-4", "960-3"], "teste");
    expect(r.error?.message).toMatch(/O\.S\. 960-3 já tem vínculo com outra transação Cielo/);
    expect(await vinculos()).toEqual(antes);
    // Linhas que já estão no vínculo não são "incluídas" de novo.
    expect((await manual(U.operador, "800001", ["960-1"], "de novo")).error?.message).toMatch(/já estão neste vínculo/);
  });

  it("soma exata no vínculo manual de várias linhas: grava como conciliada", async () => {
    const r = await manual(U.operador, "800003", ["960-4", "960-5"], "duas O.S. num pagamento");
    expect(r.data).toMatchObject({ status: "conciliada", linhas: 2, diferenca: 0 });
    expect((await vinculos()).filter((x) => x.os === "960-4" || x.os === "960-5").map((x) => [x.status, x.grupo, x.diferencas])).toEqual([
      ["conciliada", true, []], ["conciliada", true, []],
    ]);
  });

  it("Recebimentos e Baixa: o grupo divergente fica fora da Baixa até ser confirmado; depois, liquidação contada uma vez", async () => {
    await gravarLeitura(clienteComo(U.operador), leituraRecebiveis([parcela(t116, 1, "liquidado", DIA, DIA)]), hash("manual-receb"));
    // Recebimento: um lançamento só, a venda inteira recebida.
    expect(await consulta(U.leitor, "SELECT bruto_liquidado::text, status_recebimento FROM financeiro.conc_v_recebimento_transacao WHERE transacao_id = $1", [await idT("800001")]))
      .toEqual([{ bruto_liquidado: "116.00", status_recebimento: "recebida" }]);
    expect(await consulta(U.leitor, "SELECT 1 FROM financeiro.conc_cielo_recebiveis WHERE nsu = '800001'")).toHaveLength(1);
    // Divergência: não aparece para baixa (tratamento atual de divergências).
    expect(await consulta(U.leitor, "SELECT 1 FROM financeiro.conc_v_baixa_erp WHERE nsu = '800001'")).toEqual([]);
    // Confirmada a divergência (grupo inteiro), as duas O.S. vão para a baixa e a liquidação aparece só na 1ª linha.
    const vid = (await consulta<{ id: string }>(U.operador, "SELECT vinculo_id AS id FROM financeiro.conc_v_shift WHERE os = '960-2'"))[0].id;
    expect((await clienteComo(U.operador).rpc("conc_confirmar_vinculo", { p_id: vid })).error).toBeNull();
    const baixa = await consulta<{ os: string; grupo_ordem: number; grupo_linhas: number; bruto_liquidado: string | null; valor_cielo: string }>(U.leitor,
      "SELECT os, grupo_ordem, grupo_linhas, bruto_liquidado::text, valor_cielo::text FROM financeiro.conc_v_baixa_erp WHERE nsu = '800001' ORDER BY grupo_ordem");
    expect(baixa).toEqual([
      { os: "960-1", grupo_ordem: 1, grupo_linhas: 2, bruto_liquidado: "116.00", valor_cielo: "116.00" },
      { os: "960-2", grupo_ordem: 2, grupo_linhas: 2, bruto_liquidado: null, valor_cielo: "116.00" },
    ]);
  });
  it("Exportar correções para o Shift: bandeira divergente entra antes e depois de confirmar; grupo só com R$ 0,50 fica fora", async () => {
    const vinculosAntes = await consulta(U.leitor, "SELECT id, status FROM financeiro.conc_vinculos ORDER BY id");
    const antes = await correcoesDoBanco(U.leitor, "2026-12-05", "2026-12-06");
    expect(antes.linhas.map((l) => [l.os, l.valor, l.campos, l.situacao])).toEqual([
      ["920-1", 3000, "bandeira: Shift MASTERCARD → Cielo VISA", "Divergência a conferir"],
      ["920-2", 2000, "bandeira: Shift MASTERCARD → Cielo VISA", "Divergência a conferir"],
    ]);
    expect(antes.linhas[0]).toMatchObject({ doc_ted: "900020", estabelecimento: "1000000002", nsu: "700020", autorizacao: "900020" });
    // Somente leitura: nada mudou.
    expect(await consulta(U.leitor, "SELECT id, status FROM financeiro.conc_vinculos ORDER BY id")).toEqual(vinculosAntes);
    // Confirmada a divergência (grupo inteiro), as linhas continuam na planilha: o Shift ainda precisa ser corrigido.
    const vid = (await consulta<{ id: string }>(U.operador, "SELECT vinculo_id AS id FROM financeiro.conc_v_shift WHERE os = '920-1'"))[0].id;
    expect((await clienteComo(U.operador).rpc("conc_confirmar_vinculo", { p_id: vid })).error).toBeNull();
    const depois = await correcoesDoBanco(U.leitor, "2026-12-05", "2026-12-06");
    expect(depois.linhas.map((l) => [l.os, l.situacao])).toEqual([["920-1", "Divergência confirmada (conciliada)"], ["920-2", "Divergência confirmada (conciliada)"]]);
    expect(depois.linhas.some((l) => l.os.startsWith("960-"))).toBe(false);
  });
});

describe.skipIf(!temAmostras)("amostras reais no banco", () => {
  async function leitura(nome: "shift" | "vendas" | "recebiveis" | "vendasHistorico" | "shiftDoc"): Promise<LeituraQualquer> {
    const a = lerAmostra(nome);
    return lerConteudo(await lerGrade(a.nome, a.conteudo));
  }

  it("importa as 3 amostras, rastreia cada registro até o lote/linha e reimporta sem duplicar", async () => {
    const c = clienteComo(U.admin2);
    const antesT = await contar("conc_cielo_transacoes");
    const shift = await leitura("shift");
    const vendas = await leitura("vendas");
    const rec = await leitura("recebiveis");
    expect(await gravarLeitura(c, shift, hash("real-shift"))).toMatchObject({ status: "concluido", linhas_validas: 167, novos: 167 });
    expect(await gravarLeitura(c, vendas, hash("real-vendas"))).toMatchObject({ status: "concluido", linhas_validas: 92, novos: 92 });
    expect(await gravarLeitura(c, rec, hash("real-rec"))).toMatchObject({ status: "concluido", linhas_validas: 126, novos: 126 });
    // 111 lançamentos de venda → 111 transações (2 Pix + 109 de cartão; nenhuma coincide com as vendas de 01/12).
    const transReceb = await db.query<{ n: number }>("SELECT count(*)::int n FROM financeiro.conc_cielo_transacoes WHERE fonte_recebiveis AND chave NOT LIKE '100000000_|%'");
    expect(transReceb.rows[0].n).toBe(111);
    expect(await contar("conc_cielo_transacoes")).toBe(antesT + 92 + 111);
    // Reimportação: nada novo, nada atualizado.
    expect(await gravarLeitura(c, shift, hash("real-shift"))).toMatchObject({ novos: 0, existentes: 167, atualizados: 0 });
    expect(await gravarLeitura(c, vendas, hash("real-vendas"))).toMatchObject({ novos: 0, existentes: 92, atualizados: 0 });
    expect(await gravarLeitura(c, rec, hash("real-rec"))).toMatchObject({ novos: 0, existentes: 126, atualizados: 0 });
    // Rastreio: cada registro aponta para os 2 lotes (original e reimportação) com a linha do arquivo.
    const origem = await consulta<{ nome_arquivo: string; linha: number; resultado: string }>(U.leitor,
      `SELECT l.nome_arquivo, o.linha, o.resultado FROM financeiro.conc_origens o JOIN financeiro.conc_lotes l ON l.id = o.lote_id
       JOIN financeiro.conc_shift_vendas s ON s.id = o.registro_id
       WHERE s.id = (SELECT o2.registro_id FROM financeiro.conc_origens o2 JOIN financeiro.conc_lotes l2 ON l2.id = o2.lote_id
                     WHERE l2.nome_arquivo = 'real-shift.xlsx' AND o2.linha = 2 LIMIT 1) ORDER BY o.resultado DESC`);
    expect(origem).toEqual([
      { nome_arquivo: "real-shift.xlsx", linha: 2, resultado: "novo" },
      { nome_arquivo: "real-shift.xlsx", linha: 2, resultado: "existente" },
    ]);
    // Ajustes (cessão) sem venda e parcelas pagas ligadas à transação.
    const aj = await db.query<{ n: number }>("SELECT count(*)::int n FROM financeiro.conc_cielo_recebiveis WHERE eh_ajuste AND transacao_id IS NULL");
    expect(aj.rows[0].n).toBe(15);
    const parc = await consulta<{ status_recebimento: string; parcelas_liquidadas: number; total_parcelas: number }>(U.leitor,
      `SELECT status_recebimento, parcelas_liquidadas::int, total_parcelas FROM financeiro.conc_v_recebimento_transacao rt
       WHERE rt.transacao_id = (SELECT r.transacao_id FROM financeiro.conc_cielo_recebiveis r WHERE r.numero_parcela = 9 AND r.total_parcelas = 10 LIMIT 1)`);
    // Parcela 9 de 10 paga em 19/11: as outras não estão no recorte → parcial.
    expect(parc).toEqual([{ status_recebimento: "parcial", parcelas_liquidadas: 1, total_parcelas: 10 }]);
    const debito = await consulta<{ status_recebimento: string }>(U.leitor,
      `SELECT rt.status_recebimento FROM financeiro.conc_v_recebimento_transacao rt JOIN financeiro.conc_cielo_transacoes t ON t.id = rt.transacao_id
       WHERE t.modalidade = 'debito' AND t.fonte_recebiveis LIMIT 1`);
    expect(debito).toEqual([{ status_recebimento: "recebida" }]);
  });

  it("com o EC 3004441413 confirmado como Eldorado II (HIPÓTESE do ensaio), os 2 Pix reais conciliam e aparecem como recebidos", async () => {
    await clienteComo(U.admin2).rpc("conc_salvar_estabelecimento", {
      p_estabelecimento: "3004441413", p_maquina: "", p_unidade: "UNIDADE ELDORADO II - CNES 0394947", p_confirmado: true, p_observacao: "hipótese do ensaio",
    });
    const { gravacao } = await conciliarNoBanco(U.admin2);
    expect(gravacao.gravados).toBe(2);
    const baixa = await consulta<{ unidade: string; status_recebimento: string; liquido_liquidado: string; ultima_liquidacao: string }>(U.leitor,
      "SELECT unidade, status_recebimento, liquido_liquidado::text, ultima_liquidacao::text FROM financeiro.conc_v_baixa_erp WHERE estabelecimento = '3004441413' ORDER BY valor_shift DESC");
    expect(baixa).toEqual([
      { unidade: "UNIDADE ELDORADO II - CNES 0394947", status_recebimento: "recebida", liquido_liquidado: "167.00", ultima_liquidacao: "2026-11-19" },
      { unidade: "UNIDADE ELDORADO II - CNES 0394947", status_recebimento: "recebida", liquido_liquidado: "40.00", ultima_liquidacao: "2026-11-19" },
    ]);
    // Reimportar Shift e recebíveis depois dos vínculos preserva os vínculos.
    const c = clienteComo(U.admin2);
    await gravarLeitura(c, await leitura("shift"), hash("real-shift-3"));
    await gravarLeitura(c, await leitura("recebiveis"), hash("real-rec-3"));
    expect((await consulta(U.leitor, "SELECT 1 FROM financeiro.conc_v_baixa_erp WHERE estabelecimento = '3004441413'"))).toHaveLength(2);
  });

  it.skipIf(!temVendasHistorico)("vendas históricas de 19/11: importar e reimportar mantém os vínculos, não duplica ocorrências nem marca recebimentos", async () => {
    const c = clienteComo(U.admin2);
    const fotografia = async () => ({
      transacoes: await contar("conc_cielo_transacoes"),
      recebiveis: await contar("conc_cielo_recebiveis"),
      vinculos: await consulta<{ id: string; shift_id: string; transacao_id: string; status: string }>(U.leitor,
        "SELECT id, shift_id, transacao_id, status FROM financeiro.conc_vinculos ORDER BY id"),
      liquidados: await consulta(U.leitor, "SELECT transacao_id, status_recebimento, parcelas_liquidadas FROM financeiro.conc_v_recebimento_transacao ORDER BY transacao_id"),
    });
    const antes = await fotografia();
    expect(antes.vinculos.filter((v) => v.status === "conciliada").length).toBeGreaterThanOrEqual(2);

    // 1ª importação: os 2 Pix já existiam (vieram dos recebíveis) e só ganham o status do relatório de vendas.
    const hist = await leitura("vendasHistorico");
    expect(await gravarLeitura(c, hist, hash("real-vendas-hist"))).toMatchObject({ status: "concluido", linhas_validas: 88, novos: 86, atualizados: 2 });
    const depois1 = await fotografia();
    expect(depois1.transacoes).toBe(antes.transacoes + 86);
    expect(depois1.vinculos).toEqual(antes.vinculos);
    expect(depois1.recebiveis).toBe(antes.recebiveis);
    // 2ª importação do mesmo arquivo: nada novo, nada atualizado, nada muda.
    expect(await gravarLeitura(c, hist, hash("real-vendas-hist-2"))).toMatchObject({ novos: 0, existentes: 88, atualizados: 0 });
    const depois2 = await fotografia();
    expect(depois2).toEqual(depois1);
    // Os vínculos dos Pix seguem conciliados e recebidos.
    expect(await consulta(U.leitor, "SELECT status_recebimento FROM financeiro.conc_v_baixa_erp WHERE estabelecimento = '3004441413'"))
      .toEqual([{ status_recebimento: "recebida" }, { status_recebimento: "recebida" }]);

    // Ocorrências pela mesma view e regra da tela: 2, ambas "Não aprovada", sem duplicar.
    const linhas = await consulta<LinhaTransacao & { fonte_vendas: boolean; status_venda: string | null; valor: string; vinculo_id: string | null }>(U.leitor,
      "SELECT * FROM financeiro.conc_v_transacoes WHERE data_venda = '2026-11-19' AND fonte_vendas");
    expect(linhas).toHaveLength(88);
    const r = resumirOcorrencias(linhas.map((t) => ({ ...t, valor: paraCentavos(t.valor) })), { estabelecimento: "", status: FILTRO_PADRAO });
    expect(r.lista.map((t) => t.status_venda)).toEqual(["Não aprovada", "Não aprovada"]);
    expect(r.lista.every((t) => t.vinculo_id === null)).toBe(true);
  });

  it("tela Recebimentos, 19/11 real: EC 3004441413 + NSU 276664 acham o mesmo lançamento por bruto 614,00 ou líquido 605,16", async () => {
    // Mesma condição de período da tela (pagamento, ou previsão quando ainda não pago), datas inclusivas.
    const de = "2026-11-19", ate = "2026-11-19";
    const banco = await consulta<LancamentoFiltravel & { id: string }>(U.leitor,
      `SELECT id, estabelecimento, nsu, bruto, taxa, liquido, situacao, eh_ajuste FROM financeiro.conc_cielo_recebiveis
       WHERE (data_pagamento BETWEEN $1 AND $2) OR (data_pagamento IS NULL AND data_prevista BETWEEN $1 AND $2)`, [de, ate]);
    // PostgREST entrega numeric como número JSON; o PGlite, como texto. Os dois caminhos dão o mesmo resultado.
    for (const linhas of [banco, banco.map((r) => ({ ...r, bruto: Number(r.bruto), taxa: Number(r.taxa), liquido: Number(r.liquido) }))]) {
      const semFiltro = filtrarRecebimentos(linhas, FILTROS_VAZIOS, "todos");
      expect(semFiltro.cards.todos).toEqual({ quantidade: 126, bruto: 710_211, taxa: -21_603, liquido: 688_608 });
      expect(semFiltro.cards.liquidado.quantidade).toBe(111);
      expect(semFiltro.cards.previsto.quantidade).toBe(0);
      expect(semFiltro.cards.ajuste).toMatchObject({ quantidade: 15, liquido: -511_376 });

      const base = { ...FILTROS_VAZIOS, ec: "3004441413", nsu: "276664" };
      const porBruto = filtrarRecebimentos(linhas, { ...base, valor: "614,00" }, "todos");
      const porLiquido = filtrarRecebimentos(linhas, { ...base, campoValor: "liquido", valor: "605,16" }, "todos");
      expect(porBruto.tabela).toHaveLength(1);
      expect(porLiquido.tabela.map((r) => r.id)).toEqual(porBruto.tabela.map((r) => r.id));
      expect(porBruto.tabela[0]).toMatchObject({ estabelecimento: "3004441413", nsu: "276664", situacao: "liquidado", eh_ajuste: false });
      // Cards pelo recorte: só o liquidado; com outro card selecionado a tabela esvazia e os totais ficam.
      expect(porBruto.cards.liquidado).toEqual({ quantidade: 1, bruto: 61_400, taxa: -884, liquido: 60_516 });
      const noAjuste = filtrarRecebimentos(linhas, { ...base, valor: "614,00" }, "ajuste");
      expect(noAjuste.tabela).toEqual([]);
      expect(noAjuste.cards).toEqual(porBruto.cards);
      // Sem resultado: líquido 614,00, ou bruto 605,16.
      expect(filtrarRecebimentos(linhas, { ...base, campoValor: "liquido", valor: "614,00" }, "todos").tabela).toEqual([]);
      expect(filtrarRecebimentos(linhas, { ...base, valor: "605,16" }, "todos").cards.todos.quantidade).toBe(0);
      // O filtro de EC usa o código do lançamento, independente do cadastro EC → unidade (EC sem vínculo: teste sintético).
      expect(filtrarRecebimentos(linhas, { ...FILTROS_VAZIOS, ec: "3004441413" }, "todos").cards.todos.quantidade).toBe(6);
    }
  });

  it.skipIf(!temShiftDoc || !temVendasHistorico)("Shift 158710 (leiaute novo) sobre o lote antigo e cobertura pelo DOC sem de-para", async () => {
    const c = clienteComo(U.admin2);
    const doc = (await leitura("shiftDoc")) as Leitura<"shift_vendas">;
    expect(doc.erros).toEqual([]);
    expect(doc.registros).toHaveLength(167);
    expect(doc.registros.reduce((s, r) => s + r.valor, 0)).toBe(2_294_606);
    const comDoc = doc.registros.filter((r) => r.doc_ted !== null && r.doc_confirmavel).length;

    const vinculosAntes = await consulta(U.leitor, "SELECT id, shift_id, transacao_id, status FROM financeiro.conc_vinculos ORDER BY id");
    const shiftAntes = await contar("conc_shift_vendas");
    expect(await gravarLeitura(c, doc, hash("real-shift-doc"))).toMatchObject({ novos: 0, atualizados: comDoc, existentes: 167 - comDoc });
    expect(await gravarLeitura(c, doc, hash("real-shift-doc-2"))).toMatchObject({ novos: 0, atualizados: 0, existentes: 167 });
    expect(await contar("conc_shift_vendas")).toBe(shiftAntes);
    expect(await consulta(U.leitor, "SELECT id, shift_id, transacao_id, status FROM financeiro.conc_vinculos ORDER BY id")).toEqual(vinculosAntes);

    // Sem de-para (como em produção: o de-para aguarda o Financeiro), pela regra do código.
    for (const e of await consulta<{ id: string }>(U.admin2, "SELECT id FROM financeiro.conc_estabelecimentos")) {
      await c.rpc("conc_remover_estabelecimento", { p_id: e.id });
    }
    const { resultado, gravacao } = await conciliarNoBanco(U.admin2);
    const porDoc = resultado.propostas.filter((p) => p.criterio === CRITERIO_DOC);
    const grupos = new Map<string, number>();
    for (const p of porDoc) grupos.set(p.grupo ?? p.shift_id, (grupos.get(p.grupo ?? p.shift_id) ?? 0) + 1);
    const motivos: Record<string, number> = {};
    for (const p of resultado.pendentes) {
      const m = p.motivo.replace(/^DOC \S+:/, "DOC x:").replace(/R\$ [\d.,-]+/g, "R$ x").replace(/EC \d+/, "EC x").replace(/^\d+/, "n");
      motivos[m] = (motivos[m] ?? 0) + 1;
    }
    const cobertura = {
      gravados: gravacao.gravados, linhasPorDoc: porDoc.length, vendasPorDoc: grupos.size,
      agrupadas: [...grupos.values()].filter((n) => n > 1).length,
      conciliadas: porDoc.filter((p) => p.status === "conciliada").length, divergentes: porDoc.filter((p) => p.status === "divergente").length,
      outrasRegras: resultado.propostas.length - porDoc.length, pendentes: resultado.pendentes.length, motivos,
      divergencias: porDoc.filter((p) => p.status === "divergente").flatMap((p) => p.diferencas.map((d) => d.split(":")[0])),
    };
    console.log("COBERTURA", JSON.stringify(cobertura));
    expect(gravacao.gravados).toBe(resultado.propostas.length);
    // 95 linhas de cartão com DOC, sem nenhum de-para: 80 vinculadas pelo código a 71 vendas Cielo (8 vendas quitam
    // 2 ou 3 linhas); 78 conciliadas e 2 divergentes; 2 linhas (um grupo) com soma diferente da venda ficam pendentes.
    expect(cobertura).toMatchObject({ gravados: 80, linhasPorDoc: 80, vendasPorDoc: 71, agrupadas: 8, conciliadas: 78, divergentes: 2 });
    expect(resultado.pendentes.filter((p) => /diferença de R\$/.test(p.motivo) && !p.motivo.startsWith("DOC 9000"))).toHaveLength(2);
    // Depois de gravados ("Novos vínculos"), aparecem como conciliadas/divergentes na conc_v_shift.
    const gravadas = new Map((await consulta<{ id: string; status_conciliacao: string; criterio: string }>(U.leitor,
      "SELECT id, status_conciliacao, criterio FROM financeiro.conc_v_shift WHERE vinculo_id IS NOT NULL")).map((x) => [x.id, x]));
    for (const p of porDoc) expect(gravadas.get(p.shift_id)).toMatchObject({ status_conciliacao: p.status, criterio: CRITERIO_DOC });

    // Caso real conferido à mão, sem versionar os identificadores: CONCILIADOR_CASO_REAL="data|DOC|EC|centavos".
    const caso = process.env.CONCILIADOR_CASO_REAL?.split("|");
    if (caso) {
      const [data, docReal, ec, centavos] = caso;
      const linhaCaso = await consulta<{ status_conciliacao: string; criterio: string; estabelecimento: string; valor: string; valor_cielo: string }>(U.leitor,
        "SELECT status_conciliacao, criterio, estabelecimento, valor::text, valor_cielo::text FROM financeiro.conc_v_shift WHERE data_venda = $1 AND doc_ted = $2", [data, docReal]);
      console.log("CASO_REAL", JSON.stringify({ linhas: linhaCaso.length, ...linhaCaso[0], estabelecimento: linhaCaso[0]?.estabelecimento === ec ? "igual" : "DIFERENTE" }));
      expect(linhaCaso).toEqual([expect.objectContaining({ status_conciliacao: "conciliada", criterio: CRITERIO_DOC, estabelecimento: ec })]);
      expect(paraCentavos(linhaCaso[0].valor)).toBe(Number(centavos));
      expect(paraCentavos(linhaCaso[0].valor_cielo)).toBe(Number(centavos));
      expect(await consulta(U.leitor, "SELECT 1 FROM financeiro.conc_estabelecimentos WHERE estabelecimento = $1", [ec])).toEqual([]);
    }

    // Exportar correções (19/11 real): as 2 divergências de forma (Visa débito → crédito à vista; Visa → Mastercard 3x),
    // antes e depois de confirmar.
    const corr = await correcoesDoBanco(U.leitor, "2026-11-19", "2026-11-19");
    console.log("CORRECOES", JSON.stringify(corr.linhas.map((l) => [l.forma_shift, l.forma_cielo, l.campos, l.situacao])));
    expect(corr.linhas.map((l) => [l.campos, l.forma_cielo]).sort()).toEqual([
      ["bandeira: Shift VISA → Cielo MASTERCARD", "Crédito parcelado loja · MASTERCARD · 3x"],
      ["modalidade: Shift débito → Cielo crédito", "Crédito à vista · VISA"],
    ]);
    for (const l of corr.linhas) {
      const vid = (await consulta<{ id: string }>(U.admin2, "SELECT vinculo_id AS id FROM financeiro.conc_v_shift WHERE id = $1", [l.shift_id]))[0].id;
      expect((await c.rpc("conc_confirmar_vinculo", { p_id: vid })).error).toBeNull();
    }
    expect((await correcoesDoBanco(U.leitor, "2026-11-19", "2026-11-19")).linhas.map((l) => [l.shift_id, l.situacao]))
      .toEqual(corr.linhas.map((l) => [l.shift_id, "Divergência confirmada (conciliada)"]));

    // Caso manual real, sem versionar identificadores: CONCILIADOR_CASO_MANUAL="data|O.S. já vinculada|O.S. a incluir|autorização".
    const manualReal = process.env.CONCILIADOR_CASO_MANUAL?.split("|");
    if (manualReal) {
      const [data, os1, os2, aut] = manualReal;
      const idS = async (os: string) => (await consulta<{ id: string }>(U.admin2, "SELECT id FROM financeiro.conc_shift_vendas WHERE data_venda = $1 AND os = $2", [data, os]))[0].id;
      const tId = (await consulta<{ id: string }>(U.admin2, "SELECT id FROM financeiro.conc_cielo_transacoes WHERE data_venda = $1 AND autorizacao = $2 AND status_venda = 'Aprovada'", [data, aut]))[0].id;
      // Como em produção: vínculo manual avulso da 1ª O.S. (função antiga), depois a inclusão da 2ª.
      expect((await c.rpc("conc_vincular_manual", { p_shift: await idS(os1), p_transacao: tId, p_observacao: "duas O.S. num pagamento" })).error).toBeNull();
      const r = await c.rpc("conc_vincular_manual_grupo", { p_transacao: tId, p_shifts: [await idS(os2)], p_observacao: "inclusão da 2ª O.S. (ensaio)" });
      expect(r.error).toBeNull();
      const grupo = await consulta<{ os: string; status_conciliacao: string; grupo_linhas: number; grupo_valor: string; valor_cielo: string; diferencas: string[] }>(U.leitor,
        "SELECT os, status_conciliacao, grupo_linhas, grupo_valor::text, valor_cielo::text, diferencas FROM financeiro.conc_v_shift WHERE transacao_id = $1 ORDER BY os", [tId]);
      console.log("CASO_MANUAL", JSON.stringify({ resultado: r.data, linhas: grupo.map((g) => ({ ...g, os: g.os === os1 ? "os1" : g.os === os2 ? "os2" : "outra" })) }));
      expect(grupo.map((g) => g.os)).toEqual([os1, os2].sort());
      expect(grupo.every((g) => g.status_conciliacao === "divergente" && g.grupo_linhas === 2)).toBe(true);
      expect(grupo[0].diferencas[0]).toMatch(/diferença de R\$ 0,50 a menor na Cielo/);
      expect(await consulta(U.leitor, "SELECT 1 FROM financeiro.conc_v_transacoes WHERE id = $1", [tId])).toHaveLength(1);
      expect(await consulta(U.leitor, "SELECT 1 FROM financeiro.conc_v_baixa_erp WHERE transacao_id = $1", [tId])).toEqual([]);
      // Grupo só com diferença de valor: fora da exportação de correções.
      const ids = new Set(grupo.map((g) => g.os));
      expect((await correcoesDoBanco(U.leitor, data, data)).linhas.some((l) => ids.has(l.os))).toBe(false);
    }

    // Baixa no ERP: a soma da liquidação por linha do Shift é a das transações (nada replicado).
    const [b] = await consulta<{ linhas: number; transacoes: number; soma_baixa: string; soma_transacoes: string }>(U.leitor,
      `SELECT count(*)::int AS linhas, count(DISTINCT transacao_id)::int AS transacoes, coalesce(sum(bruto_liquidado), 0)::text AS soma_baixa,
              (SELECT coalesce(sum(rt.bruto_liquidado), 0)::text FROM financeiro.conc_v_recebimento_transacao rt
               WHERE rt.transacao_id IN (SELECT transacao_id FROM financeiro.conc_v_baixa_erp)) AS soma_transacoes
       FROM financeiro.conc_v_baixa_erp`);
    expect(b.soma_baixa).toBe(b.soma_transacoes);
    console.log("BAIXA", JSON.stringify(b));
  });
});
