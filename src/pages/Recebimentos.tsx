import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Carregando, Falha, FiltroPeriodo, Indicador, Pagina, Situacao } from "@/components/comum";
import { brl, periodoPadrao } from "@/lib/formato";
import { supabase } from "@/integrations/supabase/client";
import { buscarTudo, type Periodo } from "@/lib/consultas";
import { formatarBRL, paraCentavos, somarCentavos } from "@/lib/moeda";
import { formatarData } from "@/lib/datas";

interface Recebivel {
  id: string;
  transacao_id: string | null;
  estabelecimento: string;
  data_pagamento: string | null;
  data_prevista: string | null;
  tipo_lancamento: string;
  forma_pagamento: string;
  bandeira: string;
  bruto: string | number;
  taxa: string | number;
  liquido: string | number;
  status_pagamento: string;
  situacao: "liquidado" | "previsto";
  numero_parcela: number | null;
  total_parcelas: number | null;
  data_venda: string | null;
  nsu: string | null;
  autorizacao: string | null;
  eh_ajuste: boolean;
  evento: string | null;
  conc_cielo_transacoes: {
    parcelas: number;
    conc_vinculos: { status: string; conc_shift_vendas: { os: string; unidade: string } | null } | { status: string; conc_shift_vendas: { os: string; unidade: string } | null }[] | null;
  } | null;
}

interface Andamento {
  transacao_id: string;
  total_parcelas: number;
  parcelas_liquidadas: number;
  status_recebimento: string;
}

type Filtro = "todos" | "liquidado" | "previsto" | "ajuste";

function vinculoDe(r: Recebivel) {
  const v = r.conc_cielo_transacoes?.conc_vinculos;
  return Array.isArray(v) ? v[0] ?? null : v ?? null;
}

export default function Recebimentos() {
  const [periodo, setPeriodo] = useState<Periodo>(periodoPadrao());
  const [filtro, setFiltro] = useState<Filtro>("todos");

  const rec = useQuery({
    queryKey: ["recebiveis", periodo],
    queryFn: () =>
      buscarTudo<Recebivel>((de, ate) =>
        supabase
          .from("conc_cielo_recebiveis")
          .select("*, conc_cielo_transacoes(parcelas, conc_vinculos(status, conc_shift_vendas(os, unidade)))")
          .or(`and(data_pagamento.gte.${periodo.de},data_pagamento.lte.${periodo.ate}),and(data_pagamento.is.null,data_prevista.gte.${periodo.de},data_prevista.lte.${periodo.ate})`)
          .order("data_pagamento", { nullsFirst: false }).order("id").range(de, ate),
      ),
  });

  const idsTrans = useMemo(() => [...new Set((rec.data ?? []).map((r) => r.transacao_id).filter((x): x is string => Boolean(x)))], [rec.data]);
  const andamento = useQuery({
    queryKey: ["andamento", idsTrans],
    enabled: idsTrans.length > 0,
    queryFn: async () => {
      const todos: Andamento[] = [];
      for (let i = 0; i < idsTrans.length; i += 200) {
        const { data, error } = await supabase.from("conc_v_recebimento_transacao").select("transacao_id, total_parcelas, parcelas_liquidadas, status_recebimento").in("transacao_id", idsTrans.slice(i, i + 200));
        if (error) throw new Error(error.message);
        todos.push(...((data ?? []) as Andamento[]));
      }
      return new Map(todos.map((a) => [a.transacao_id, a]));
    },
  });

  const linhas = rec.data ?? [];
  const soma = (rs: Recebivel[], campo: "bruto" | "taxa" | "liquido") => somarCentavos(rs.map((r) => paraCentavos(r[campo])));
  const liq = linhas.filter((r) => r.situacao === "liquidado" && !r.eh_ajuste);
  const prev = linhas.filter((r) => r.situacao === "previsto");
  const aj = linhas.filter((r) => r.eh_ajuste);
  const visiveis = linhas.filter((r) => filtro === "todos" || (filtro === "ajuste" ? r.eh_ajuste : r.situacao === filtro && !r.eh_ajuste));

  return (
    <Pagina
      titulo="Recebimentos"
      descricao='Lançamentos dos recebíveis Cielo. Só o status "Pago" comprova a liquidação; os demais ficam como previstos. O andamento de cada venda considera todas as parcelas: recebida só com todas liquidadas.'
      acoes={<FiltroPeriodo valor={periodo} onChange={setPeriodo} rotulo="Pagamento (ou previsão)" />}
    >
      {rec.isLoading && <Carregando />}
      {rec.error && <Falha erro={rec.error} />}
      {rec.data && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
            <Indicador titulo="Liquidado (líquido)" valor={formatarBRL(soma(liq, "liquido"))} detalhe={`bruto ${formatarBRL(soma(liq, "bruto"))} · taxa ${formatarBRL(soma(liq, "taxa"))} · ${liq.length} lanç.`} ativo={filtro === "liquidado"} onClick={() => setFiltro("liquidado")} />
            <Indicador titulo="Previsto (bruto)" valor={formatarBRL(soma(prev, "bruto"))} detalhe={`${prev.length} lançamento(s)`} ativo={filtro === "previsto"} onClick={() => setFiltro("previsto")} />
            <Indicador titulo="Ajustes sem venda" valor={formatarBRL(soma(aj, "liquido"))} detalhe={`${aj.length} lançamento(s), ex.: valor cedido em negociação`} ativo={filtro === "ajuste"} onClick={() => setFiltro("ajuste")} />
            <Indicador titulo="Todos" valor={linhas.length} detalhe={`líquido total ${formatarBRL(soma(linhas, "liquido"))}`} ativo={filtro === "todos"} onClick={() => setFiltro("todos")} />
          </div>
          <Card>
            <CardHeader><CardTitle className="text-base">Lançamentos</CardTitle><CardDescription>Vínculo com o Shift pela venda Cielo conciliada.</CardDescription></CardHeader>
            <CardContent>
              <Table>
                <TableHeader><TableRow>
                  <TableHead>Pagamento</TableHead><TableHead>Situação</TableHead><TableHead>Lançamento</TableHead><TableHead>Venda</TableHead><TableHead>Parcela</TableHead>
                  <TableHead className="text-right">Bruto</TableHead><TableHead className="text-right">Taxa</TableHead><TableHead className="text-right">Líquido</TableHead><TableHead>Venda recebida</TableHead><TableHead>Shift</TableHead>
                </TableRow></TableHeader>
                <TableBody>
                  {visiveis.map((r) => {
                    const v = vinculoDe(r);
                    const a = r.transacao_id ? andamento.data?.get(r.transacao_id) : undefined;
                    return (
                      <TableRow key={r.id}>
                        <TableCell>{r.data_pagamento ? formatarData(r.data_pagamento) : <span className="text-muted-foreground">prev. {formatarData(r.data_prevista)}</span>}</TableCell>
                        <TableCell><Situacao valor={r.eh_ajuste ? null : r.situacao} />{r.eh_ajuste && <span className="text-xs">ajuste</span>}{r.evento && <div className="text-xs text-destructive">{r.evento}</div>}</TableCell>
                        <TableCell className="text-sm">{r.tipo_lancamento}<div className="text-muted-foreground">EC {r.estabelecimento} · {r.forma_pagamento} {r.bandeira}</div></TableCell>
                        <TableCell className="text-sm">{r.data_venda ? formatarData(r.data_venda) : "—"}<div className="text-muted-foreground">{r.nsu ? `NSU ${r.nsu}` : ""}</div></TableCell>
                        <TableCell className="tabular-nums">{r.numero_parcela ? `${r.numero_parcela}/${r.total_parcelas}` : r.eh_ajuste ? "—" : "1/1"}</TableCell>
                        <TableCell className="text-right tabular-nums">{brl(r.bruto)}</TableCell>
                        <TableCell className="text-right tabular-nums">{brl(r.taxa)}</TableCell>
                        <TableCell className="text-right tabular-nums">{brl(r.liquido)}</TableCell>
                        <TableCell>{a ? <><Situacao valor={a.status_recebimento} /> <span className="text-xs tabular-nums">{a.parcelas_liquidadas}/{a.total_parcelas}</span></> : "—"}</TableCell>
                        <TableCell className="text-sm">{v?.conc_shift_vendas ? <>O.S. {v.conc_shift_vendas.os}<div className="text-muted-foreground"><Situacao valor={v.status} /></div></> : <span className="text-muted-foreground">sem vínculo</span>}</TableCell>
                      </TableRow>
                    );
                  })}
                  {visiveis.length === 0 && <TableRow><TableCell colSpan={10} className="text-muted-foreground">Nenhum lançamento no período.</TableCell></TableRow>}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </>
      )}
    </Pagina>
  );
}
