import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Carregando, Falha, Pagina, Situacao } from "@/components/comum";
import { supabase } from "@/integrations/supabase/client";
import { formatarBRL, somarCentavos } from "@/lib/moeda";
import { formatarData, formatarDataHora } from "@/lib/datas";
import { hashConteudo, lerGrade } from "@/lib/importacao/arquivo";
import { lerConteudo } from "@/lib/importacao/leitores";
import { gravarLeitura, type ResultadoGravacao } from "@/lib/importacao/gravacao";
import { NOME_TIPO, type LeituraQualquer, type TipoArquivo } from "@/lib/importacao/tipos";

interface Lote {
  id: string;
  tipo: TipoArquivo;
  nome_arquivo: string;
  hash_arquivo: string;
  periodo_inicio: string | null;
  periodo_fim: string | null;
  linhas_validas: number;
  linhas_erro: number;
  novos: number;
  existentes: number;
  atualizados: number;
  status: string;
  importado_em: string;
}

function totalDaLeitura(l: LeituraQualquer): number {
  switch (l.tipo) {
    case "shift_vendas":
    case "cielo_vendas":
      return somarCentavos(l.registros.map((r) => r.valor));
    case "cielo_recebiveis":
      return somarCentavos(l.registros.map((r) => r.liquido));
  }
}

function Amostra({ leitura }: { leitura: LeituraQualquer }) {
  const linhas = leitura.registros.slice(0, 8);
  if (leitura.tipo === "shift_vendas") {
    return (
      <Table>
        <TableHeader><TableRow><TableHead>Linha</TableHead><TableHead>Data</TableHead><TableHead>O.S.</TableHead><TableHead>Unidade</TableHead><TableHead>Pagamento</TableHead><TableHead className="text-right">Valor</TableHead></TableRow></TableHeader>
        <TableBody>
          {leitura.registros.slice(0, 8).map((r) => (
            <TableRow key={r.chave}><TableCell>{r.linha}</TableCell><TableCell>{formatarData(r.data_venda)}</TableCell><TableCell>{r.os}</TableCell><TableCell>{r.unidade}</TableCell><TableCell>{r.pagamento}</TableCell><TableCell className="text-right tabular-nums">{formatarBRL(r.valor)}</TableCell></TableRow>
          ))}
        </TableBody>
      </Table>
    );
  }
  if (leitura.tipo === "cielo_vendas") {
    return (
      <Table>
        <TableHeader><TableRow><TableHead>Linha</TableHead><TableHead>Data</TableHead><TableHead>Estabelecimento</TableHead><TableHead>Forma</TableHead><TableHead>NSU/DOC</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Valor bruto</TableHead></TableRow></TableHeader>
        <TableBody>
          {leitura.registros.slice(0, 8).map((r) => (
            <TableRow key={r.chave_transacao}><TableCell>{r.linha}</TableCell><TableCell>{formatarData(r.data_venda)} {r.hora_venda}</TableCell><TableCell>{r.estabelecimento}</TableCell><TableCell>{r.forma_pagamento} {r.bandeira} {r.parcelas > 1 ? `${r.parcelas}x` : ""}</TableCell><TableCell>{r.nsu}</TableCell><TableCell>{r.status_venda}</TableCell><TableCell className="text-right tabular-nums">{formatarBRL(r.valor)}</TableCell></TableRow>
          ))}
        </TableBody>
      </Table>
    );
  }
  return (
    <Table>
      <TableHeader><TableRow><TableHead>Linha</TableHead><TableHead>Pagamento</TableHead><TableHead>Tipo</TableHead><TableHead>Venda</TableHead><TableHead>Parcela</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Bruto</TableHead><TableHead className="text-right">Taxa</TableHead><TableHead className="text-right">Líquido</TableHead></TableRow></TableHeader>
      <TableBody>
        {leitura.registros.slice(0, linhas.length).map((r) => (
          <TableRow key={r.chave}><TableCell>{r.linha}</TableCell><TableCell>{formatarData(r.data_pagamento ?? r.data_prevista)}</TableCell><TableCell>{r.tipo_lancamento}</TableCell><TableCell>{r.data_venda ? formatarData(r.data_venda) : "—"} {r.nsu}</TableCell><TableCell>{r.numero_parcela ? `${r.numero_parcela}/${r.total_parcelas}` : "—"}</TableCell><TableCell>{r.status_pagamento}</TableCell><TableCell className="text-right tabular-nums">{formatarBRL(r.bruto)}</TableCell><TableCell className="text-right tabular-nums">{formatarBRL(r.taxa)}</TableCell><TableCell className="text-right tabular-nums">{formatarBRL(r.liquido)}</TableCell></TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export default function Importacao() {
  const qc = useQueryClient();
  const [arquivo, setArquivo] = useState<{ nome: string; hash: string } | null>(null);
  const [leitura, setLeitura] = useState<LeituraQualquer | null>(null);
  const [erroLeitura, setErroLeitura] = useState<string | null>(null);
  const [gravando, setGravando] = useState(false);
  const [progresso, setProgresso] = useState(0);
  const [resultado, setResultado] = useState<ResultadoGravacao | null>(null);
  const [erroGravacao, setErroGravacao] = useState<string | null>(null);

  const lotes = useQuery({
    queryKey: ["lotes"],
    queryFn: async () => {
      const { data, error } = await supabase.from("conc_lotes").select("*").order("importado_em", { ascending: false }).limit(100);
      if (error) throw new Error(error.message);
      return (data ?? []) as Lote[];
    },
  });
  const jaImportado = arquivo && lotes.data?.find((l) => l.hash_arquivo === arquivo.hash && l.status === "concluido");

  async function aoEscolher(f: File | undefined) {
    setLeitura(null); setErroLeitura(null); setResultado(null); setErroGravacao(null); setArquivo(null); setProgresso(0);
    if (!f) return;
    try {
      const conteudo = await f.arrayBuffer();
      const [grade, hash] = await Promise.all([lerGrade(f.name, conteudo), hashConteudo(conteudo)]);
      setLeitura(lerConteudo(grade));
      setArquivo({ nome: f.name, hash });
    } catch (e) {
      setErroLeitura(e instanceof Error ? e.message : String(e));
    }
  }

  async function confirmar() {
    if (!leitura || !arquivo) return;
    setGravando(true); setErroGravacao(null); setProgresso(0);
    try {
      const r = await gravarLeitura(supabase, leitura, arquivo, (g, t) => setProgresso(Math.round((g / t) * 100)));
      setResultado(r);
      setLeitura(null);
      await qc.invalidateQueries();
    } catch (e) {
      setErroGravacao(e instanceof Error ? e.message : String(e));
    } finally {
      setGravando(false);
    }
  }

  return (
    <Pagina
      titulo="Importação"
      descricao="Envie a exportação de vendas do Shift (.csv), o Detalhado de vendas Cielo (.xlsx) ou o Recebíveis Detalhado - Lançamentos (.xlsx). O tipo é reconhecido pelo cabeçalho. Reimportar o mesmo arquivo ou períodos sobrepostos não duplica registros nem altera vínculos."
    >
      <Card>
        <CardHeader><CardTitle className="text-base">Arquivo</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-1 max-w-md">
            <Label htmlFor="arquivo">Arquivo .csv ou .xlsx</Label>
            <Input id="arquivo" type="file" accept=".csv,.xlsx" disabled={gravando} onChange={(e) => aoEscolher(e.target.files?.[0])} />
          </div>
          {erroLeitura && <p className="text-sm text-destructive" role="alert">{erroLeitura}</p>}
        </CardContent>
      </Card>

      {leitura && arquivo && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Prévia: {NOME_TIPO[leitura.tipo]}</CardTitle>
            <CardDescription>{arquivo.nome}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <dl className="grid grid-cols-2 md:grid-cols-5 gap-3 text-sm">
              <div><dt className="text-muted-foreground">Período ({leitura.campoPeriodo})</dt><dd className="font-medium">{leitura.periodo ? `${formatarData(leitura.periodo.inicio)} a ${formatarData(leitura.periodo.fim)}` : "—"}</dd></div>
              {leitura.periodoVendas && <div><dt className="text-muted-foreground">Vendas de origem</dt><dd className="font-medium">{formatarData(leitura.periodoVendas.inicio)} a {formatarData(leitura.periodoVendas.fim)}</dd></div>}
              <div><dt className="text-muted-foreground">Linhas válidas</dt><dd className="font-medium tabular-nums">{leitura.registros.length}</dd></div>
              <div><dt className="text-muted-foreground">Linhas com erro</dt><dd className={`font-medium tabular-nums ${leitura.erros.length ? "text-destructive" : ""}`}>{leitura.erros.length}</dd></div>
              <div><dt className="text-muted-foreground">{leitura.tipo === "cielo_recebiveis" ? "Total líquido" : "Total bruto"}</dt><dd className="font-medium tabular-nums">{formatarBRL(totalDaLeitura(leitura))}</dd></div>
            </dl>
            {jaImportado && (
              <p className="text-sm rounded-md border border-amber-200 bg-amber-50 p-2">
                Este arquivo já foi importado em {formatarDataHora(jaImportado.importado_em)}. Importar de novo só registra o novo lote: nenhum registro é duplicado.
              </p>
            )}
            {leitura.avisos.length > 0 && (
              <ul className="text-sm list-disc pl-5 space-y-1">{leitura.avisos.map((a) => <li key={a}>{a}</li>)}</ul>
            )}
            {leitura.erros.length > 0 && (
              <div>
                <h3 className="text-sm font-medium mb-1">Erros (as linhas com erro não são importadas)</h3>
                <Table>
                  <TableHeader><TableRow><TableHead className="w-20">Linha</TableHead><TableHead>Motivo</TableHead></TableRow></TableHeader>
                  <TableBody>{leitura.erros.slice(0, 200).map((e) => <TableRow key={e.linha}><TableCell>{e.linha}</TableCell><TableCell>{e.motivo}</TableCell></TableRow>)}</TableBody>
                </Table>
              </div>
            )}
            <div>
              <h3 className="text-sm font-medium mb-1">Primeiras linhas</h3>
              <Amostra leitura={leitura} />
            </div>
            {gravando && <Progress value={progresso} aria-label="Progresso da gravação" />}
            {erroGravacao && <p className="text-sm text-destructive" role="alert">{erroGravacao}</p>}
            <div className="flex gap-2">
              <Button onClick={confirmar} disabled={gravando || leitura.registros.length === 0}>
                {gravando ? "Gravando…" : `Confirmar importação de ${leitura.registros.length} linha(s)`}
              </Button>
              <Button variant="ghost" disabled={gravando} onClick={() => { setLeitura(null); setArquivo(null); }}>Cancelar</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {resultado && (
        <Card className="border-emerald-200">
          <CardHeader><CardTitle className="text-base">Importação confirmada pelo banco</CardTitle></CardHeader>
          <CardContent className="text-sm">
            {resultado.linhas_validas} linha(s): {resultado.novos} nova(s), {resultado.existentes} já existente(s), {resultado.atualizados} atualizada(s).
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader><CardTitle className="text-base">Lotes importados</CardTitle><CardDescription>Cada registro guarda o lote e a linha de origem.</CardDescription></CardHeader>
        <CardContent>
          {lotes.isLoading ? <Carregando /> : lotes.error ? <Falha erro={lotes.error} /> : (
            <Table>
              <TableHeader><TableRow><TableHead>Importado em</TableHead><TableHead>Tipo</TableHead><TableHead>Arquivo</TableHead><TableHead>Período</TableHead><TableHead className="text-right">Válidas</TableHead><TableHead className="text-right">Erros</TableHead><TableHead className="text-right">Novos</TableHead><TableHead className="text-right">Existentes</TableHead><TableHead className="text-right">Atualizados</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
              <TableBody>
                {(lotes.data ?? []).map((l) => (
                  <TableRow key={l.id}>
                    <TableCell>{formatarDataHora(l.importado_em)}</TableCell><TableCell>{NOME_TIPO[l.tipo]}</TableCell><TableCell className="max-w-[260px] truncate" title={l.nome_arquivo}>{l.nome_arquivo}</TableCell>
                    <TableCell>{l.periodo_inicio ? `${formatarData(l.periodo_inicio)} a ${formatarData(l.periodo_fim)}` : "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{l.linhas_validas}</TableCell><TableCell className="text-right tabular-nums">{l.linhas_erro}</TableCell>
                    <TableCell className="text-right tabular-nums">{l.novos}</TableCell><TableCell className="text-right tabular-nums">{l.existentes}</TableCell><TableCell className="text-right tabular-nums">{l.atualizados}</TableCell>
                    <TableCell><Situacao valor={l.status} /></TableCell>
                  </TableRow>
                ))}
                {lotes.data?.length === 0 && <TableRow><TableCell colSpan={10} className="text-muted-foreground">Nenhum arquivo importado.</TableCell></TableRow>}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </Pagina>
  );
}
