import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Carregando, Falha, FiltroPeriodo, Indicador, Pagina, Situacao } from "@/components/comum";
import { baixarCsv, brl, periodoPadrao } from "@/lib/formato";
import { supabase } from "@/integrations/supabase/client";
import { buscarTudo, type Periodo } from "@/lib/consultas";
import { formatarData } from "@/lib/datas";

interface LinhaBaixa {
  shift_id: string;
  data_venda: string;
  os: string;
  unidade: string;
  pagamento: string;
  valor_shift: string | number;
  estabelecimento: string;
  nsu: string | null;
  autorizacao: string | null;
  id_pix: string | null;
  total_parcelas: number;
  parcelas_liquidadas: number;
  bruto_liquidado: string | number;
  taxa_liquidada: string | number;
  liquido_liquidado: string | number;
  bruto_previsto: string | number;
  ultima_liquidacao: string | null;
  proxima_previsao: string | null;
  status_recebimento: "recebida" | "parcial" | "prevista" | "sem_recebivel";
  origem_vinculo: string;
  /** Vínculo agrupado: várias linhas do Shift, uma venda Cielo. Liquidação só na linha 1 do grupo. */
  grupo_id?: string | null;
  grupo_ordem?: number;
  grupo_linhas?: number;
  doc_ted?: string | null;
  valor_cielo?: string | number;
}

const num = (v: string | number | null | undefined) => (v == null ? "" : String(v).replace(".", ","));

type Filtro = LinhaBaixa["status_recebimento"] | "todas";

export default function Baixa() {
  const [periodo, setPeriodo] = useState<Periodo>(periodoPadrao());
  const [filtro, setFiltro] = useState<Filtro>("recebida");
  const q = useQuery({
    queryKey: ["baixa", periodo],
    queryFn: () =>
      buscarTudo<LinhaBaixa>((de, ate) =>
        supabase.from("conc_v_baixa_erp").select("*").gte("data_venda", periodo.de).lte("data_venda", periodo.ate)
          .order("data_venda").order("unidade").order("os").range(de, ate),
      ),
  });
  const linhas = q.data ?? [];
  const conta = (s: Filtro) => (s === "todas" ? linhas.length : linhas.filter((l) => l.status_recebimento === s).length);
  const visiveis = linhas.filter((l) => filtro === "todas" || l.status_recebimento === filtro);

  function exportar() {
    baixarCsv(
      `baixa-erp-${periodo.de}-a-${periodo.ate}-${filtro}.csv`,
      ["Data da venda", "O.S.", "Unidade", "Pagamento", "Valor Shift", "DOC TED", "Estabelecimento", "NSU", "Autorização", "ID Pix", "Parcelas liquidadas", "Total de parcelas", "Bruto liquidado", "Taxa", "Líquido liquidado", "Última liquidação", "Status do recebimento", "Linhas da venda Cielo", "Valor da venda Cielo"],
      visiveis.map((l) => [
        formatarData(l.data_venda), l.os, l.unidade, l.pagamento, num(l.valor_shift), l.doc_ted ?? "", l.estabelecimento, l.nsu, l.autorizacao, l.id_pix,
        l.parcelas_liquidadas, l.total_parcelas, num(l.bruto_liquidado), num(l.taxa_liquidada),
        num(l.liquido_liquidado), l.ultima_liquidacao ? formatarData(l.ultima_liquidacao) : "", l.status_recebimento,
        l.grupo_linhas ? `${l.grupo_ordem}/${l.grupo_linhas}` : "", num(l.valor_cielo),
      ]),
    );
  }

  return (
    <Pagina
      titulo="Baixa no ERP"
      descricao="Vendas do Shift conciliadas com a Cielo e o andamento do recebimento, para orientar a baixa manual no Shift. A baixa continua manual nesta versão. Vendas parceladas só aparecem como recebidas quando todas as parcelas estão liquidadas. Quando várias linhas do Shift quitam a mesma venda Cielo, cada linha aparece uma vez e os valores liquidados aparecem só na primeira."
      acoes={<FiltroPeriodo valor={periodo} onChange={setPeriodo} />}
    >
      {q.isLoading && <Carregando />}
      {q.error && <Falha erro={q.error} />}
      {q.data && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
            <Indicador titulo="Recebidas" valor={conta("recebida")} detalhe="todas as parcelas liquidadas" ativo={filtro === "recebida"} onClick={() => setFiltro("recebida")} />
            <Indicador titulo="Parcialmente recebidas" valor={conta("parcial")} ativo={filtro === "parcial"} onClick={() => setFiltro("parcial")} />
            <Indicador titulo="Só previstas" valor={conta("prevista")} ativo={filtro === "prevista"} onClick={() => setFiltro("prevista")} />
            <Indicador titulo="Sem recebível" valor={conta("sem_recebivel")} ativo={filtro === "sem_recebivel"} onClick={() => setFiltro("sem_recebivel")} />
            <Indicador titulo="Todas conciliadas" valor={conta("todas")} ativo={filtro === "todas"} onClick={() => setFiltro("todas")} />
          </div>
          <Card>
            <CardContent className="pt-4">
              <Button variant="secondary" className="mb-3" disabled={visiveis.length === 0} onClick={exportar}>Exportar CSV ({visiveis.length})</Button>
              <Table>
                <TableHeader><TableRow>
                  <TableHead>Venda</TableHead><TableHead>O.S.</TableHead><TableHead>Unidade / pagamento</TableHead><TableHead className="text-right">Valor Shift</TableHead>
                  <TableHead>Parcelas</TableHead><TableHead className="text-right">Bruto liq.</TableHead><TableHead className="text-right">Taxa</TableHead><TableHead className="text-right">Líquido liq.</TableHead><TableHead>Última liquidação</TableHead><TableHead>Recebimento</TableHead>
                </TableRow></TableHeader>
                <TableBody>
                  {visiveis.map((l) => (
                    <TableRow key={l.shift_id}>
                      <TableCell>{formatarData(l.data_venda)}</TableCell>
                      <TableCell className="font-medium">{l.os}</TableCell>
                      <TableCell className="text-sm">{l.unidade}<div className="text-muted-foreground">{l.pagamento} · EC {l.estabelecimento} · {l.id_pix ? `Pix ${l.id_pix}` : `NSU ${l.nsu}`}</div>{l.grupo_id && (l.grupo_linhas ?? 0) > 1 && <div className="text-xs">linha {l.grupo_ordem} de {l.grupo_linhas} da venda Cielo de {brl(l.valor_cielo)}{l.grupo_ordem !== 1 && " · liquidação na linha 1"}</div>}</TableCell>
                      <TableCell className="text-right tabular-nums">{brl(l.valor_shift)}</TableCell>
                      <TableCell className="tabular-nums">{l.parcelas_liquidadas}/{l.total_parcelas}</TableCell>
                      <TableCell className="text-right tabular-nums">{brl(l.bruto_liquidado)}</TableCell>
                      <TableCell className="text-right tabular-nums">{brl(l.taxa_liquidada)}</TableCell>
                      <TableCell className="text-right tabular-nums">{brl(l.liquido_liquidado)}</TableCell>
                      <TableCell>{l.ultima_liquidacao ? formatarData(l.ultima_liquidacao) : l.proxima_previsao ? <span className="text-muted-foreground">prev. {formatarData(l.proxima_previsao)}</span> : "—"}</TableCell>
                      <TableCell><Situacao valor={l.status_recebimento} /></TableCell>
                    </TableRow>
                  ))}
                  {visiveis.length === 0 && <TableRow><TableCell colSpan={10} className="text-muted-foreground">Nenhuma venda nesta situação no período.</TableCell></TableRow>}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </>
      )}
    </Pagina>
  );
}
