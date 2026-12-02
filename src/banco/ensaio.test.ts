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
import { lerAmostra, temAmostras, temVendasHistorico } from "@/lib/importacao/amostrasReais";
import { FILTRO_PADRAO, resumirOcorrencias } from "@/lib/conciliacao/ocorrencias";
import { FILTROS_VAZIOS, filtrarRecebimentos, type LancamentoFiltravel } from "@/lib/recebimentos/filtros";
import { paraCentavos } from "@/lib/moeda";
import type { Leitura, LeituraQualquer, RegistroCieloVenda, RegistroRecebivel, RegistroShift } from "@/lib/importacao/tipos";
import { conciliar } from "@/lib/conciliacao/motor";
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
  const shift = await consulta<LinhaShift>(uid, "SELECT * FROM financeiro.conc_v_shift WHERE vinculo_id IS NULL");
  const trans = await consulta<LinhaTransacao>(uid, "SELECT * FROM financeiro.conc_v_transacoes WHERE vinculo_id IS NULL");
  const est = await consulta<LinhaEstabelecimento>(uid, "SELECT * FROM financeiro.conc_estabelecimentos");
  const r = conciliar(shift.map(vendaShiftDaLinha), trans.map(transacaoDaLinha), est.map(vinculoDaLinha));
  const { data, error } = await clienteComo(uid).rpc("conc_gravar_vinculos", {
    p_vinculos: r.propostas.map((p) => ({ ...p })),
  });
  if (error) throw new Error(error.message);
  return { resultado: r, gravacao: data as { gravados: number; ignorados: number } };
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

function leituraShift(registros: Omit<RegistroShift, "linha" | "chave">[]): Leitura<"shift_vendas"> {
  return {
    tipo: "shift_vendas", erros: [], avisos: [], campoPeriodo: "data da venda", periodoVendas: null,
    periodo: { inicio: registros[0].data_venda, fim: registros[0].data_venda },
    registros: registros.map((r, i) => ({ ...r, linha: i + 2, chave: `SINT|${r.data_venda}|${r.os}|${r.valor}|#1` })),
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

describe.skipIf(!temAmostras)("amostras reais no banco", () => {
  async function leitura(nome: "shift" | "vendas" | "recebiveis" | "vendasHistorico"): Promise<LeituraQualquer> {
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
    const transReceb = await db.query<{ n: number }>("SELECT count(*)::int n FROM financeiro.conc_cielo_transacoes WHERE fonte_recebiveis AND chave NOT LIKE '1000000001|%'");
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
});
