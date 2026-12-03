import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Carregando, DialogoMotivo, Falha, FiltroPeriodo, Indicador, Pagina, Situacao } from "@/components/comum";
import { brl, periodoPadrao } from "@/lib/formato";
import { useAcesso } from "@/hooks/useAcesso";
import { buscarEstabelecimentos, buscarShift, buscarTransacoes, buscarTransacoesPorIds, rpc, type LinhaShiftView, type LinhaTransacaoView, type Periodo } from "@/lib/consultas";
import { CRITERIO_DOC, conciliar, type Proposta } from "@/lib/conciliacao/motor";
import { docComparavel } from "@/lib/dominio/normalizacao";
import { formatarBRL, paraCentavos } from "@/lib/moeda";
import { transacaoDaLinha, vendaShiftDaLinha, vinculoDaLinha } from "@/lib/conciliacao/mapeamento";
import { formatarData } from "@/lib/datas";
import { OcorrenciasCielo } from "./OcorrenciasCielo";
import { DialogoVinculoManual } from "@/components/VinculoManual";
import { baixarPlanilhaCorrecoes, correcoesParaShift } from "@/lib/conciliacao/correcoesShift";
import { categoriaDoStatus } from "@/lib/conciliacao/ocorrencias";

const SEM_LINHAS: string[] = [];

type Aba = "conciliadas" | "divergentes" | "propostas" | "pendentes" | "sem_shift" | "sem_cielo" | "fora" | "ocorrencias";

const MOTIVO_CIELO: Record<string, string> = {
  estabelecimento_sem_unidade: "Estabelecimento sem unidade confirmada",
  sem_candidato: "Nenhuma venda do Shift correspondente",
  pendente: "Mais de um candidato (ver Pendentes)",
};

function DadosShift({ s }: { s: LinhaShiftView }) {
  return (
    <div className="text-sm">
      <div className="font-medium">{formatarData(s.data_venda)} · O.S. {s.os || "—"} · <span className="tabular-nums">{brl(s.valor)}</span></div>
      <div className="text-muted-foreground">
        {s.unidade} · {s.pagamento}
        {s.doc_ted != null && s.doc_ted !== "" && <> · DOC {s.doc_ted}{!docComparavel(s.doc_ted) && " (sem identificador)"}</>}
      </div>
    </div>
  );
}

/** Proposta avulsa ou grupo de linhas do Shift que quitam a mesma venda Cielo. */
function agruparPropostas(propostas: Proposta[]): Proposta[][] {
  const blocos = new Map<string, Proposta[]>();
  for (const p of propostas) {
    const k = p.grupo ?? `avulsa:${p.shift_id}`;
    blocos.set(k, [...(blocos.get(k) ?? []), p]);
  }
  return [...blocos.values()];
}

function ComposicaoGrupo({ linhas, valorCielo }: { linhas: LinhaShiftView[]; valorCielo: string | number | null | undefined }) {
  const soma = linhas.reduce((t, l) => t + paraCentavos(l.valor), 0);
  const cielo = valorCielo == null ? null : paraCentavos(valorCielo);
  return (
    <div className="text-xs mt-1 rounded border border-dashed p-1.5" data-testid="composicao-grupo">
      Vínculo agrupado: {linhas.length} linhas do Shift ({linhas.map((l) => `O.S. ${l.os || "—"} ${brl(l.valor)}`).join(" + ")}) = {formatarBRL(soma)}
      {cielo !== null && <> · venda Cielo {formatarBRL(cielo)}{cielo === soma ? " ✓" : " (diferente)"}</>}
    </div>
  );
}

/** Um bloco por vínculo gravado: a linha avulsa, ou todas as linhas do grupo (mesma transação Cielo). */
function agruparVinculos(linhas: LinhaShiftView[]): LinhaShiftView[][] {
  const blocos = new Map<string, LinhaShiftView[]>();
  for (const s of linhas) {
    const k = s.grupo_id ?? s.id;
    blocos.set(k, [...(blocos.get(k) ?? []), s]);
  }
  return [...blocos.values()];
}

function DadosCielo({ t }: { t: LinhaTransacaoView }) {
  const id = t.modalidade === "pix" ? `ID Pix ${t.id_pix ?? "—"}` : `NSU ${t.nsu ?? "—"} · Aut. ${t.autorizacao ?? "—"}`;
  return (
    <div className="text-sm">
      <div className="font-medium">{formatarData(t.data_venda)} {t.hora_venda ?? ""} · <span className="tabular-nums">{brl(t.valor)}</span></div>
      <div className="text-muted-foreground">
        EC {t.estabelecimento}{t.maquina ? ` · máq. ${t.maquina}` : ""} · {t.forma_pagamento} {t.bandeira}{t.parcelas > 1 ? ` ${t.parcelas}x` : ""} · {id}
      </div>
      {(t.status_venda && t.status_venda !== "Aprovada") && <div className="text-destructive">{t.status_venda}{t.motivo ? `: ${t.motivo}` : ""}</div>}
      {t.evento && <div className="text-destructive">Sinalizada: {t.evento}</div>}
      {t.divergencia_origem && <div className="text-amber-800">{t.divergencia_origem}</div>}
    </div>
  );
}

export default function Vendas() {
  const { podeOperar } = useAcesso();
  const qc = useQueryClient();
  const [periodo, setPeriodo] = useState<Periodo>(periodoPadrao());
  const [aba, setAba] = useState<Aba>("propostas");
  const [mensagem, setMensagem] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [dialogo, setDialogo] = useState<{ tipo: "desfazer"; vinculo: string } | { tipo: "vincular"; transacao: string; shifts: string[] } | null>(null);

  const shift = useQuery({ queryKey: ["shift", periodo], queryFn: () => buscarShift(periodo) });
  const trans = useQuery({ queryKey: ["transacoes", periodo], queryFn: () => buscarTransacoes(periodo) });
  const est = useQuery({ queryKey: ["estabelecimentos"], queryFn: buscarEstabelecimentos });

  const dados = useMemo(() => {
    if (!shift.data || !trans.data || !est.data) return null;
    const porShift = new Map(shift.data.map((s) => [s.id, s]));
    const porTrans = new Map(trans.data.map((t) => [t.id, t]));
    const porGrupo = new Map<string, LinhaShiftView[]>();
    for (const s of shift.data) if (s.grupo_id) porGrupo.set(s.grupo_id, [...(porGrupo.get(s.grupo_id) ?? []), s]);
    const resultado = conciliar(
      shift.data.filter((s) => !s.vinculo_id).map(vendaShiftDaLinha),
      trans.data.filter((t) => !t.vinculo_id).map(transacaoDaLinha),
      est.data.map(vinculoDaLinha),
      // Já vinculados: só para a regra do DOC detectar conflito.
      { shift: shift.data.filter((s) => s.vinculo_id).map(vendaShiftDaLinha), transacoes: trans.data.filter((t) => t.vinculo_id).map(transacaoDaLinha) },
    );
    return {
      porShift, porTrans, porGrupo, resultado, blocos: agruparPropostas(resultado.propostas),
      conciliadas: shift.data.filter((s) => s.status_conciliacao === "conciliada"),
      divergentes: shift.data.filter((s) => s.status_conciliacao === "divergente"),
      vinculosConciliados: agruparVinculos(shift.data.filter((s) => s.status_conciliacao === "conciliada")),
      vinculosDivergentes: agruparVinculos(shift.data.filter((s) => s.status_conciliacao === "divergente")),
      ocorrencias: trans.data.filter((t) => t.fonte_vendas && categoriaDoStatus(t.status_venda) !== "aprovada").length,
    };
  }, [shift.data, trans.data, est.data]);

  async function executar(acao: () => Promise<string>) {
    setOcupado(true); setMensagem(null);
    try {
      setMensagem(await acao());
      await qc.invalidateQueries();
    } catch (e) {
      setMensagem(`Erro: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setOcupado(false); setDialogo(null);
    }
  }

  const gravarPropostas = () => executar(async () => {
    const r = await rpc<{ gravados: number; ignorados: number }>("conc_gravar_vinculos", { p_vinculos: dados!.resultado.propostas });
    return `${r.gravados} vínculo(s) gravado(s)${r.ignorados ? `; ${r.ignorados} ignorado(s): um dos lados já tinha vínculo ou o grupo não fechou com a venda Cielo` : ""}.`;
  });

  /** Somente leitura: todas as linhas do período (não só a aba ativa), sem gravar nada. */
  const exportarCorrecoes = async () => {
    if (!shift.data || !dados) return;
    setOcupado(true); setMensagem(null);
    try {
      const porTrans = new Map(dados.porTrans);
      const faltam = [...new Set(shift.data.filter((s) => s.vinculo_id && s.transacao_id && !porTrans.has(s.transacao_id)).map((s) => s.transacao_id!))];
      if (faltam.length) for (const t of await buscarTransacoesPorIds(faltam)) porTrans.set(t.id, t);
      const { linhas, semEvidencia } = correcoesParaShift(shift.data, porTrans);
      if (linhas.length === 0) {
        setMensagem("Nenhuma correção de modalidade, bandeira ou parcelas no período.");
      } else {
        await baixarPlanilhaCorrecoes(linhas, periodo);
        setMensagem(`Planilha gerada com ${linhas.length} lançamento(s) do Shift para corrigir.${semEvidencia ? ` ${semEvidencia} vínculo(s) sem dados suficientes para comparar ficaram de fora.` : ""}`);
      }
    } catch (e) {
      setMensagem(`Erro: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setOcupado(false);
    }
  };

  const carregando = shift.isLoading || trans.isLoading || est.isLoading;
  const erro = shift.error ?? trans.error ?? est.error;
  const r = dados?.resultado;

  return (
    <Pagina
      titulo="Conciliação de vendas"
      descricao="Pagamentos do Shift em crédito, débito e Pix × transações Cielo. No cartão, o vínculo automático usa o DOC TED do Shift = código de autorização Cielo, com a mesma data e soma igual ao bruto em centavos; sem DOC, exige data, unidade (por estabelecimento confirmado), modalidade, bandeira, parcelas e valor bruto iguais. Candidato único dos dois lados; data e valor sozinhos não vinculam. O vínculo manual aceita várias linhas do Shift numa venda Cielo e grava divergência quando a soma não fecha."
      acoes={
        <div className="flex flex-wrap items-end gap-2">
          <FiltroPeriodo valor={periodo} onChange={setPeriodo} />
          <Button variant="secondary" disabled={!dados || ocupado} onClick={exportarCorrecoes}
            title="XLSX com os lançamentos do Shift cuja modalidade, bandeira ou parcelas diferem da Cielo (vínculos gravados do período). Não altera nada.">
            Exportar correções para o Shift
          </Button>
        </div>
      }
    >
      {carregando && <Carregando />}
      {erro && <Falha erro={erro} />}
      {dados && r && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-2">
            <Indicador titulo="Conciliadas" valor={dados.conciliadas.length} detalhe={dados.vinculosConciliados.length !== dados.conciliadas.length ? `${dados.vinculosConciliados.length} venda(s) Cielo` : undefined} ativo={aba === "conciliadas"} onClick={() => setAba("conciliadas")} />
            <Indicador titulo="Divergências" valor={dados.divergentes.length} detalhe={dados.vinculosDivergentes.length !== dados.divergentes.length ? `${dados.vinculosDivergentes.length} venda(s) Cielo; a conferir` : "gravadas, a conferir"} ativo={aba === "divergentes"} onClick={() => setAba("divergentes")} />
            <Indicador titulo="Novos vínculos" valor={r.propostas.length} detalhe={dados.blocos.length !== r.propostas.length ? `${dados.blocos.length} venda(s) Cielo; calculados, não gravados` : "calculados, não gravados"} ativo={aba === "propostas"} onClick={() => setAba("propostas")} />
            <Indicador titulo="Pendentes" valor={r.pendentes.length} detalhe="vários candidatos" ativo={aba === "pendentes"} onClick={() => setAba("pendentes")} />
            <Indicador titulo="Shift sem par" valor={r.semCorrespondenciaShift.length} ativo={aba === "sem_shift"} onClick={() => setAba("sem_shift")} />
            <Indicador titulo="Cielo sem par" valor={r.semCorrespondenciaCielo.length} ativo={aba === "sem_cielo"} onClick={() => setAba("sem_cielo")} />
            <Indicador titulo="Fora da conciliação" valor={r.foraShift.length + r.foraCielo.length} detalhe="dinheiro, não aprovadas, sinalizadas" ativo={aba === "fora"} onClick={() => setAba("fora")} />
            <Indicador titulo="Ocorrências da Cielo" valor={dados.ocorrencias} detalhe="status diferente de Aprovada" ativo={aba === "ocorrencias"} onClick={() => setAba("ocorrencias")} />
          </div>

          {mensagem && <p className="text-sm rounded-md border p-2" role="status">{mensagem}</p>}

          <Card>
            <CardContent className="pt-4">
              {aba === "propostas" && (
                <>
                  {podeOperar && r.propostas.length > 0 && (
                    <Button className="mb-3" disabled={ocupado} onClick={gravarPropostas}>Gravar {r.propostas.length} vínculo(s)</Button>
                  )}
                  <Table>
                    <TableHeader><TableRow><TableHead>Shift</TableHead><TableHead>Cielo</TableHead><TableHead>Resultado</TableHead></TableRow></TableHeader>
                    <TableBody>
                      {dados.blocos.map((bloco) => {
                        const p = bloco[0];
                        const t = dados.porTrans.get(p.transacao_id)!;
                        const linhas = bloco.map((x) => dados.porShift.get(x.shift_id)!);
                        return (
                          <TableRow key={p.grupo ?? p.shift_id}>
                            <TableCell className="space-y-2">
                              {linhas.map((l) => <DadosShift key={l.id} s={l} />)}
                              {bloco.length > 1 && <ComposicaoGrupo linhas={linhas} valorCielo={t.valor} />}
                            </TableCell>
                            <TableCell><DadosCielo t={t} /></TableCell>
                            <TableCell>
                              <Situacao valor={p.status} />
                              <div className="text-xs text-muted-foreground mt-1">{p.criterio === CRITERIO_DOC ? "pelo código de autorização (DOC TED)" : "pelos atributos"}</div>
                              {p.diferencas.map((d) => <div key={d} className="text-xs text-amber-800 mt-1">{d}</div>)}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                      {r.propostas.length === 0 && <TableRow><TableCell colSpan={3} className="text-muted-foreground">Nenhum vínculo novo no período.</TableCell></TableRow>}
                    </TableBody>
                  </Table>
                </>
              )}

              {(aba === "conciliadas" || aba === "divergentes") && (
                <Table>
                  <TableHeader><TableRow><TableHead>Shift</TableHead><TableHead>Cielo</TableHead><TableHead>Vínculo</TableHead><TableHead>Recebimento</TableHead>{podeOperar && <TableHead />}</TableRow></TableHeader>
                  <TableBody>
                    {(aba === "conciliadas" ? dados.vinculosConciliados : dados.vinculosDivergentes).map((bloco) => {
                      const s = bloco[0];
                      const t = s.transacao_id ? dados.porTrans.get(s.transacao_id) : undefined;
                      const linhasGrupo = s.grupo_id ? dados.porGrupo.get(s.grupo_id) ?? bloco : bloco;
                      const criterios = [...new Set(linhasGrupo.filter((l) => l.origem_vinculo === "manual").map((l) => l.criterio))];
                      return (
                        <TableRow key={s.grupo_id ?? s.id}>
                          <TableCell className="space-y-2">{linhasGrupo.map((l) => <DadosShift key={l.id} s={l} />)}</TableCell>
                          <TableCell>{t ? <DadosCielo t={t} /> : <span className="text-sm text-muted-foreground">EC {s.estabelecimento} · NSU {s.nsu ?? s.id_pix} (fora do período)</span>}</TableCell>
                          <TableCell className="text-xs max-w-xs">
                            <Situacao valor={s.status_conciliacao} /> <span className="text-muted-foreground">{linhasGrupo.some((l) => l.origem_vinculo === "manual") ? "manual" : "automático"}</span>
                            {(s.diferencas ?? []).map((d) => <div key={d} className="text-amber-800 mt-1">{d}</div>)}
                            {criterios.map((c) => <div key={c} className="text-muted-foreground mt-1">{c}</div>)}
                            {linhasGrupo.length > 1 && <ComposicaoGrupo linhas={linhasGrupo} valorCielo={s.valor_cielo} />}
                          </TableCell>
                          <TableCell><Situacao valor={s.status_recebimento} /></TableCell>
                          {podeOperar && (
                            <TableCell className="text-right space-x-1 whitespace-nowrap">
                              {s.status_conciliacao === "divergente" && (
                                <Button size="sm" disabled={ocupado} onClick={() => executar(async () => { await rpc("conc_confirmar_vinculo", { p_id: s.vinculo_id }); return "Divergência confirmada como conciliada."; })}>Confirmar</Button>
                              )}
                              {t && <Button size="sm" variant="outline" disabled={ocupado} onClick={() => setDialogo({ tipo: "vincular", transacao: t.id, shifts: [] })}>Incluir linha</Button>}
                              <Button size="sm" variant="outline" disabled={ocupado} onClick={() => setDialogo({ tipo: "desfazer", vinculo: s.vinculo_id! })}>Desfazer</Button>
                            </TableCell>
                          )}
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}

              {aba === "pendentes" && (
                <Table>
                  <TableHeader><TableRow><TableHead>Shift</TableHead><TableHead>Candidatos Cielo</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {r.pendentes.map((p) => (
                      <TableRow key={p.shift_id}>
                        <TableCell className="align-top"><DadosShift s={dados.porShift.get(p.shift_id)!} /><div className="text-xs text-amber-800 mt-1">{p.motivo}</div></TableCell>
                        <TableCell className="space-y-2">
                          {p.candidatos.map((id) => (
                            <div key={id} className="flex items-start justify-between gap-2 border-b last:border-0 pb-2">
                              <DadosCielo t={dados.porTrans.get(id)!} />
                              {podeOperar && (
                                <Button size="sm" variant="outline" disabled={ocupado} onClick={() => setDialogo({ tipo: "vincular", transacao: id, shifts: [p.shift_id] })}>
                                  {dados.porTrans.get(id)?.vinculo_id ? "Incluir no vínculo" : "Vincular"}
                                </Button>
                              )}
                            </div>
                          ))}
                        </TableCell>
                      </TableRow>
                    ))}
                    {r.pendentes.length === 0 && <TableRow><TableCell colSpan={2} className="text-muted-foreground">Nenhuma pendência.</TableCell></TableRow>}
                  </TableBody>
                </Table>
              )}

              {aba === "sem_shift" && (
                <Table>
                  <TableHeader><TableRow><TableHead>Venda do Shift sem transação Cielo correspondente</TableHead></TableRow></TableHeader>
                  <TableBody>{r.semCorrespondenciaShift.map((id) => <TableRow key={id}><TableCell><DadosShift s={dados.porShift.get(id)!} /></TableCell></TableRow>)}</TableBody>
                </Table>
              )}

              {aba === "sem_cielo" && (
                <Table>
                  <TableHeader><TableRow><TableHead>Transação Cielo</TableHead><TableHead>Motivo</TableHead></TableRow></TableHeader>
                  <TableBody>{r.semCorrespondenciaCielo.map((x) => <TableRow key={x.id}><TableCell><DadosCielo t={dados.porTrans.get(x.id)!} /></TableCell><TableCell className="text-sm">{MOTIVO_CIELO[x.motivo]}</TableCell></TableRow>)}</TableBody>
                </Table>
              )}

              {aba === "ocorrencias" && trans.data && <OcorrenciasCielo transacoes={trans.data} porShift={dados.porShift} />}

              {aba === "fora" && (
                <Table>
                  <TableHeader><TableRow><TableHead>Registro</TableHead><TableHead>Por quê</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {r.foraShift.map((id) => <TableRow key={id}><TableCell><DadosShift s={dados.porShift.get(id)!} /></TableCell><TableCell className="text-sm">Forma de pagamento fora da Cielo</TableCell></TableRow>)}
                    {r.foraCielo.map((id) => { const t = dados.porTrans.get(id)!; return <TableRow key={id}><TableCell><DadosCielo t={t} /></TableCell><TableCell className="text-sm">{t.evento ? `Sinalizada: ${t.evento}` : t.status_venda && t.status_venda !== "Aprovada" ? `Venda ${t.status_venda}` : "Modalidade fora da conciliação"}</TableCell></TableRow>; })}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </>
      )}

      <DialogoMotivo
        aberto={dialogo?.tipo === "desfazer"}
        titulo="Desfazer vínculo"
        descricao="O vínculo vai para o histórico e os registros voltam para a conciliação. Num vínculo agrupado, todas as linhas do Shift do grupo são desfeitas juntas."
        rotuloBotao="Desfazer"
        onFechar={() => setDialogo(null)}
        onConfirmar={(motivo) => dialogo?.tipo === "desfazer" && executar(async () => { await rpc("conc_desfazer_vinculo", { p_id: dialogo.vinculo, p_motivo: motivo }); return "Vínculo desfeito."; })}
      />
      <DialogoVinculoManual
        aberto={dialogo?.tipo === "vincular"}
        transacao={dialogo?.tipo === "vincular" ? dados?.porTrans.get(dialogo.transacao) : undefined}
        linhas={shift.data ?? []}
        inicial={dialogo?.tipo === "vincular" ? dialogo.shifts : SEM_LINHAS}
        onFechar={() => setDialogo(null)}
        onConfirmar={(shifts, motivo) => dialogo?.tipo === "vincular" && executar(async () => {
          const r = await rpc<{ status: string; linhas: number; diferenca: number }>("conc_vincular_manual_grupo", { p_transacao: dialogo.transacao, p_shifts: shifts, p_observacao: motivo });
          return r.status === "divergente"
            ? `Vínculo manual gravado como divergente (${r.linhas} linha(s) do Shift); confira em Divergências.`
            : `Vínculo manual gravado como conciliado (${r.linhas} linha(s) do Shift).`;
        })}
      />
    </Pagina>
  );
}
