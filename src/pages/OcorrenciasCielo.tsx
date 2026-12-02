/**
 * Visão "Ocorrências da Cielo" da tela Conciliação de vendas. Só leitura: usa as transações já
 * carregadas (mesmo período) e não grava vínculo nem recebimento.
 */
import { useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Situacao } from "@/components/comum";
import { formatarBRL, paraCentavos } from "@/lib/moeda";
import { formatarData } from "@/lib/datas";
import type { LinhaShiftView, LinhaTransacaoView } from "@/lib/consultas";
import {
  FILTRO_PADRAO, GRUPO_DA_CATEGORIA, ROTULO_CATEGORIA, ROTULO_GRUPO, categoriaDoStatus, ehParcial, resumirOcorrencias,
  statusOriginal, type CategoriaStatus, type FiltroStatus, type GrupoOcorrencia,
} from "@/lib/conciliacao/ocorrencias";

const COR_GRUPO: Record<GrupoOcorrencia, string> = {
  aprovada: "bg-emerald-100 text-emerald-800 border-emerald-200",
  em_processamento: "bg-sky-100 text-sky-800 border-sky-200",
  nao_concluida: "bg-slate-100 text-slate-800 border-slate-300",
  cancelamento: "bg-red-100 text-red-800 border-red-200",
  contestacao: "bg-orange-100 text-orange-900 border-orange-200",
  a_verificar: "bg-amber-100 text-amber-900 border-amber-200",
};

export function SeloStatus({ status }: { status: string | null }) {
  const categoria: CategoriaStatus = categoriaDoStatus(status);
  const grupo = GRUPO_DA_CATEGORIA[categoria];
  const original = statusOriginal(status);
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <Badge variant="outline" className={COR_GRUPO[grupo]} title={ROTULO_GRUPO[grupo]}>
        {categoria === "a_verificar" ? "A verificar" : ROTULO_CATEGORIA[categoria]}
      </Badge>
      {categoria === "a_verificar" && <span className="text-xs text-muted-foreground">original: “{original}”</span>}
    </span>
  );
}

type Linha = LinhaTransacaoView & { valorCentavos: number };

export function OcorrenciasCielo({ transacoes, porShift }: { transacoes: LinhaTransacaoView[]; porShift: Map<string, LinhaShiftView> }) {
  const [estabelecimento, setEstabelecimento] = useState("");
  const [status, setStatus] = useState<FiltroStatus>(FILTRO_PADRAO);

  const linhas = useMemo<Linha[]>(() => transacoes.map((t) => ({ ...t, valorCentavos: paraCentavos(t.valor) })), [transacoes]);
  const estabelecimentos = useMemo(
    () => [...new Set(linhas.filter((t) => t.fonte_vendas).map((t) => t.estabelecimento))].sort(),
    [linhas],
  );
  const resumo = useMemo(
    () => resumirOcorrencias(linhas.map((t) => ({ ...t, valor: t.valorCentavos })), { estabelecimento, status }),
    [linhas, estabelecimento, status],
  );
  const ocorrencias = resumo.porStatus.filter((c) => c.categoria !== "aprovada").reduce((s, c) => s + c.quantidade, 0);

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Transações do Detalhado de vendas Cielo pelo “Status da venda”. A lista só consulta: não altera vínculos nem
        recebimentos. Em cancelamentos e contestações parciais, os valores são os do relatório; o arquivo não informa o
        valor do ajuste.
      </p>

      <div className="flex flex-wrap items-end gap-3">
        <div className="grid gap-1">
          <Label htmlFor="oc-estabelecimento">Estabelecimento</Label>
          <select id="oc-estabelecimento" className="h-10 rounded-md border bg-background px-3 text-sm" value={estabelecimento} onChange={(e) => setEstabelecimento(e.target.value)}>
            <option value="">Todos</option>
            {estabelecimentos.map((ec) => <option key={ec} value={ec}>{ec}</option>)}
          </select>
        </div>
        <div className="grid gap-1">
          <Label htmlFor="oc-status">Status da venda</Label>
          <select id="oc-status" className="h-10 rounded-md border bg-background px-3 text-sm" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value={FILTRO_PADRAO}>Diferente de “Aprovada”</option>
            <option value="todos">Todos</option>
            {resumo.porStatus.map((c) => <option key={c.status} value={c.status}>{c.status}</option>)}
          </select>
        </div>
        <div className="text-sm text-muted-foreground pb-2" data-testid="oc-totais">
          {resumo.doRelatorio.length} transação(ões) no relatório · {resumo.vendasAprovadas.quantidade} contam como venda aprovada
          ({formatarBRL(resumo.vendasAprovadas.valor)}) · {ocorrencias} ocorrência(s)
        </div>
      </div>

      <div className="flex flex-wrap gap-2" aria-label="Contagem por status">
        {resumo.porStatus.map((c) => (
          <button
            key={c.status}
            type="button"
            onClick={() => setStatus(c.status)}
            className={`rounded-md border px-2 py-1 text-xs ${status === c.status ? "border-primary bg-primary/5" : "hover:bg-muted/50"}`}
          >
            <SeloStatus status={c.status === "(vazio)" ? "" : c.status} /> <span className="font-semibold tabular-nums">{c.quantidade}</span>
            <span className="text-muted-foreground"> · {formatarBRL(c.valor)}</span>
          </button>
        ))}
        {resumo.porStatus.length === 0 && <span className="text-sm text-muted-foreground">Nenhuma venda do relatório Cielo no período.</span>}
      </div>

      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Data</TableHead>
            <TableHead>Estabelecimento</TableHead>
            <TableHead>Modalidade</TableHead>
            <TableHead className="text-right">Valor bruto</TableHead>
            <TableHead>Status da venda</TableHead>
            <TableHead>Vínculo com o Shift</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {resumo.lista.map((t) => {
            const categoria = categoriaDoStatus(t.status_venda);
            const s = t.shift_id ? porShift.get(t.shift_id) : undefined;
            return (
              <TableRow key={t.id}>
                <TableCell className="whitespace-nowrap">{formatarData(t.data_venda)} {t.hora_venda ?? ""}</TableCell>
                <TableCell>{t.estabelecimento}{t.maquina ? <div className="text-xs text-muted-foreground">máq. {t.maquina}</div> : null}</TableCell>
                <TableCell className="text-sm">{t.forma_pagamento} {t.bandeira}{t.parcelas > 1 ? ` ${t.parcelas}x` : ""}</TableCell>
                <TableCell className="text-right tabular-nums">{formatarBRL(t.valorCentavos)}</TableCell>
                <TableCell className="text-sm">
                  <SeloStatus status={t.status_venda} />
                  {categoria !== "a_verificar" && <div className="text-xs text-muted-foreground mt-1">original: “{statusOriginal(t.status_venda)}”</div>}
                  {t.motivo && <div className="text-xs mt-1">Motivo: {t.motivo}</div>}
                  {ehParcial(categoria) && <div className="text-xs text-amber-800 mt-1">Parcial: valor do ajuste não informado no arquivo.</div>}
                </TableCell>
                <TableCell className="text-sm">
                  {t.vinculo_id ? (
                    <>
                      <Situacao valor={t.status_conciliacao} />
                      <div className="text-xs mt-1">{s ? `O.S. ${s.os || "—"} · ${s.unidade}` : "venda do Shift fora do período"}</div>
                    </>
                  ) : <span className="text-muted-foreground">sem vínculo</span>}
                </TableCell>
              </TableRow>
            );
          })}
          {resumo.lista.length === 0 && (
            <TableRow><TableCell colSpan={6} className="text-muted-foreground">Nenhuma ocorrência com esses filtros.</TableCell></TableRow>
          )}
        </TableBody>
      </Table>
    </div>
  );
}
