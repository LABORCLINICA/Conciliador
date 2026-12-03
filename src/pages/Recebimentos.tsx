import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Carregando, Falha, FiltroPeriodo, Indicador, Pagina, Situacao } from "@/components/comum";
import { brl, periodoPadrao } from "@/lib/formato";
import { supabase } from "@/integrations/supabase/client";
import { buscarTudo, type Periodo } from "@/lib/consultas";
import { formatarBRL } from "@/lib/moeda";
import {
  FILTROS_VAZIOS, estabelecimentosDoPeriodo, filtrarRecebimentos, type CampoValor, type FiltrosRecebimento, type SelecaoCard,
} from "@/lib/recebimentos/filtros";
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

/** Vínculos da transação: um, ou vários quando linhas do Shift quitam juntas a mesma venda Cielo. */
function vinculosDe(r: Recebivel) {
  const v = r.conc_cielo_transacoes?.conc_vinculos;
  return (Array.isArray(v) ? v : v ? [v] : []).filter((x) => x.conc_shift_vendas);
}

export default function Recebimentos() {
  const [periodoInicial] = useState<Periodo>(() => periodoPadrao());
  const [periodo, setPeriodo] = useState<Periodo>(periodoInicial);
  const [filtro, setFiltro] = useState<SelecaoCard>("todos");
  const [filtros, setFiltros] = useState<FiltrosRecebimento>(FILTROS_VAZIOS);
  // Muda a cada "Limpar filtros" para o FiltroPeriodo descartar datas digitadas e não aplicadas.
  const [limpezas, setLimpezas] = useState(0);
  const mudar = (p: Partial<FiltrosRecebimento>) => setFiltros((f) => ({ ...f, ...p }));
  const limpar = () => { setPeriodo(periodoInicial); setFiltros(FILTROS_VAZIOS); setFiltro("todos"); setLimpezas((n) => n + 1); };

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

  const linhas = useMemo(() => rec.data ?? [], [rec.data]);
  const ecs = useMemo(() => estabelecimentosDoPeriodo(linhas), [linhas]);
  const { tabela: visiveis, cards, erros } = useMemo(() => filtrarRecebimentos(linhas, filtros, filtro), [linhas, filtros, filtro]);
  const { liquidado: liq, previsto: prev, ajuste: aj, todos } = cards;
  const comFiltro = Boolean(filtros.ec || filtros.nsu.trim() || filtros.valor.trim());

  return (
    <Pagina
      titulo="Recebimentos"
      descricao='Lançamentos dos recebíveis Cielo. Só o status "Pago" comprova a liquidação; os demais ficam como previstos. O andamento de cada venda considera todas as parcelas: recebida só com todas liquidadas.'
    >
      <div className="flex flex-wrap items-end gap-3 rounded-lg border p-3" role="search" aria-label="Filtros de recebimentos">
        <FiltroPeriodo key={`${periodo.de}|${periodo.ate}|${limpezas}`} valor={periodo} onChange={setPeriodo} rotulo="Pagamento (ou previsão)" />
        <div className="grid gap-1">
          <Label htmlFor="rec-ec">EC</Label>
          <select id="rec-ec" className="h-10 rounded-md border bg-background px-3 text-sm" value={filtros.ec} onChange={(e) => mudar({ ec: e.target.value })}>
            <option value="">Todos</option>
            {ecs.map((ec) => <option key={ec} value={ec}>{ec}</option>)}
            {filtros.ec && !ecs.includes(filtros.ec) && <option value={filtros.ec}>{filtros.ec}</option>}
          </select>
        </div>
        <div className="grid gap-1">
          <Label htmlFor="rec-nsu">NSU</Label>
          <Input id="rec-nsu" inputMode="numeric" className="w-32" value={filtros.nsu} onChange={(e) => mudar({ nsu: e.target.value })} aria-invalid={Boolean(erros.nsu)} />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="rec-campo">Valor</Label>
          <div className="flex gap-1">
            <select id="rec-campo" aria-label="Tipo de valor" className="h-10 rounded-md border bg-background px-2 text-sm" value={filtros.campoValor} onChange={(e) => mudar({ campoValor: e.target.value as CampoValor })}>
              <option value="bruto">Bruto</option>
              <option value="liquido">Líquido</option>
            </select>
            <Input id="rec-valor" aria-label="Valor em reais" placeholder="614,00" inputMode="decimal" className="w-32" value={filtros.valor} onChange={(e) => mudar({ valor: e.target.value })} aria-invalid={Boolean(erros.valor)} />
          </div>
        </div>
        <Button type="button" variant="outline" onClick={limpar}>Limpar filtros</Button>
        {(erros.nsu || erros.valor) && <p className="w-full text-sm text-destructive" role="alert">{[erros.nsu, erros.valor].filter(Boolean).join(" ")}</p>}
      </div>
      {rec.isLoading && <Carregando />}
      {rec.error && <Falha erro={rec.error} />}
      {rec.data && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
            <Indicador titulo="Liquidado (líquido)" valor={formatarBRL(liq.liquido)} detalhe={`bruto ${formatarBRL(liq.bruto)} · taxa ${formatarBRL(liq.taxa)} · ${liq.quantidade} lanç.`} ativo={filtro === "liquidado"} onClick={() => setFiltro("liquidado")} />
            <Indicador titulo="Previsto (bruto)" valor={formatarBRL(prev.bruto)} detalhe={`${prev.quantidade} lançamento(s)`} ativo={filtro === "previsto"} onClick={() => setFiltro("previsto")} />
            <Indicador titulo="Ajustes sem venda" valor={formatarBRL(aj.liquido)} detalhe={`${aj.quantidade} lançamento(s), ex.: valor cedido em negociação`} ativo={filtro === "ajuste"} onClick={() => setFiltro("ajuste")} />
            <Indicador titulo="Todos" valor={todos.quantidade} detalhe={`líquido total ${formatarBRL(todos.liquido)}`} ativo={filtro === "todos"} onClick={() => setFiltro("todos")} />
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
                    const vs = vinculosDe(r);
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
                        <TableCell className="text-sm">{vs.length ? <>{vs.map((v) => <div key={v.conc_shift_vendas!.os + v.conc_shift_vendas!.unidade}>O.S. {v.conc_shift_vendas!.os}</div>)}{vs.length > 1 && <div className="text-xs text-muted-foreground">{vs.length} linhas do Shift, um recebimento</div>}<div className="text-muted-foreground"><Situacao valor={vs[0].status} /></div></> : <span className="text-muted-foreground">sem vínculo</span>}</TableCell>
                      </TableRow>
                    );
                  })}
                  {visiveis.length === 0 && <TableRow><TableCell colSpan={10} className="text-muted-foreground">{comFiltro ? "Nenhum lançamento com esses filtros." : "Nenhum lançamento no período."}</TableCell></TableRow>}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </>
      )}
    </Pagina>
  );
}
