import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Carregando, Falha, Pagina } from "@/components/comum";
import { useAcesso } from "@/hooks/useAcesso";
import { supabase } from "@/integrations/supabase/client";
import { buscarEstabelecimentos, buscarTudo, rpc } from "@/lib/consultas";
import { formatarData, formatarDataHora } from "@/lib/datas";

interface Visto {
  estabelecimento: string;
  maquina: string;
  cnpj: string | null;
  transacoes: number;
  primeira_venda: string;
  ultima_venda: string;
}

interface Unidade {
  unidade: string;
  vendas: number;
}

interface Rascunho {
  /** Preenchido ao editar um vínculo existente. */
  id?: string;
  estabelecimento: string;
  maquina: string;
  unidade: string;
  confirmado: boolean;
  observacao: string;
}

const VAZIO: Rascunho = { estabelecimento: "", maquina: "", unidade: "", confirmado: false, observacao: "" };

export default function Estabelecimentos() {
  const { podeOperar } = useAcesso();
  const qc = useQueryClient();
  const [rascunho, setRascunho] = useState<Rascunho>(VAZIO);
  const [mensagem, setMensagem] = useState<string | null>(null);

  const cadastro = useQuery({ queryKey: ["estabelecimentos"], queryFn: buscarEstabelecimentos });
  const vistos = useQuery({
    queryKey: ["estabelecimentos-vistos"],
    queryFn: () => buscarTudo<Visto>((de, ate) => supabase.from("conc_v_estabelecimentos_vistos").select("*").order("estabelecimento").order("maquina").range(de, ate)),
  });
  const unidades = useQuery({
    queryKey: ["unidades-shift"],
    queryFn: () => buscarTudo<Unidade>((de, ate) => supabase.from("conc_v_unidades_shift").select("unidade, vendas").order("unidade").range(de, ate)),
  });

  async function salvar(r: Rascunho) {
    setMensagem(null);
    try {
      await rpc("conc_salvar_estabelecimento", {
        p_estabelecimento: r.estabelecimento.replace(/\D/g, ""), p_maquina: r.maquina.trim(), p_unidade: r.unidade.trim(),
        p_confirmado: r.confirmado, p_observacao: r.observacao, p_id: r.id ?? null,
      });
      setRascunho(VAZIO);
      setMensagem("Vínculo salvo. Vínculos de venda já gravados não mudam; a próxima conciliação usa o cadastro novo.");
      await qc.invalidateQueries();
    } catch (e) {
      setMensagem(`Erro: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const cadastrados = new Set((cadastro.data ?? []).map((c) => `${c.estabelecimento}|${c.maquina}`));
  const valido = /^\d+$/.test(rascunho.estabelecimento.replace(/\D/g, "")) && rascunho.unidade.trim() !== "";

  return (
    <Pagina
      titulo="Estabelecimentos"
      descricao="Vínculo entre o estabelecimento Cielo (EC) e a unidade do Shift. Os arquivos não trazem um campo comum entre os dois lados, por isso o vínculo é cadastrado aqui e só é usado na conciliação depois de confirmado. Um vínculo por máquina tem precedência sobre o vínculo geral do estabelecimento. Um EC (ou máquina) pode ter mais de uma unidade: o vínculo pelos atributos só usa EC com uma única unidade. O vínculo pelo código de autorização (DOC TED) não depende deste cadastro; quando há vínculo confirmado sem a unidade da linha, ele sai como divergência a conferir."
    >
      {podeOperar && (
        <Card>
          <CardHeader><CardTitle className="text-base">Cadastrar ou alterar vínculo</CardTitle></CardHeader>
          <CardContent>
            <form className="grid md:grid-cols-6 gap-3 items-end" onSubmit={(e) => { e.preventDefault(); if (valido) salvar(rascunho); }}>
              <div className="grid gap-1"><Label htmlFor="ec">Estabelecimento (EC)</Label><Input id="ec" value={rascunho.estabelecimento} onChange={(e) => setRascunho({ ...rascunho, estabelecimento: e.target.value })} /></div>
              <div className="grid gap-1"><Label htmlFor="maq">Máquina (opcional)</Label><Input id="maq" value={rascunho.maquina} onChange={(e) => setRascunho({ ...rascunho, maquina: e.target.value })} /></div>
              <div className="grid gap-1 md:col-span-2">
                <Label htmlFor="uni">Unidade do Shift</Label>
                <Input id="uni" list="unidades-shift" value={rascunho.unidade} onChange={(e) => setRascunho({ ...rascunho, unidade: e.target.value })} />
                <datalist id="unidades-shift">{(unidades.data ?? []).map((u) => <option key={u.unidade} value={u.unidade} />)}</datalist>
              </div>
              <div className="grid gap-1"><Label htmlFor="obs">Observação</Label><Input id="obs" value={rascunho.observacao} onChange={(e) => setRascunho({ ...rascunho, observacao: e.target.value })} /></div>
              <div className="flex items-center gap-2 pb-2">
                <Checkbox id="conf" checked={rascunho.confirmado} onCheckedChange={(c) => setRascunho({ ...rascunho, confirmado: c === true })} />
                <Label htmlFor="conf">Confirmado</Label>
              </div>
              <Button type="submit" disabled={!valido} className="md:col-span-1">{rascunho.id ? "Salvar alteração" : "Salvar"}</Button>
            </form>
            {mensagem && <p className="text-sm mt-3" role="status">{mensagem}</p>}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader><CardTitle className="text-base">Vínculos cadastrados</CardTitle></CardHeader>
        <CardContent>
          {cadastro.isLoading ? <Carregando /> : cadastro.error ? <Falha erro={cadastro.error} /> : (
            <Table>
              <TableHeader><TableRow><TableHead>EC</TableHead><TableHead>Máquina</TableHead><TableHead>Unidade do Shift</TableHead><TableHead>Situação</TableHead><TableHead>Observação</TableHead><TableHead>Atualizado</TableHead>{podeOperar && <TableHead />}</TableRow></TableHeader>
              <TableBody>
                {(cadastro.data ?? []).map((c) => (
                  <TableRow key={c.id}>
                    <TableCell>{c.estabelecimento}</TableCell><TableCell>{c.maquina || "todas"}</TableCell><TableCell>{c.unidade_shift}</TableCell>
                    <TableCell>{c.confirmado ? <span className="text-emerald-700">Confirmado</span> : <span className="text-amber-800">Não confirmado (não concilia)</span>}</TableCell>
                    <TableCell className="text-sm">{c.observacao}</TableCell><TableCell className="text-sm">{formatarDataHora(c.atualizado_em)}</TableCell>
                    {podeOperar && (
                      <TableCell className="text-right space-x-1 whitespace-nowrap">
                        <Button size="sm" variant="outline" onClick={() => setRascunho({ id: c.id, estabelecimento: c.estabelecimento, maquina: c.maquina, unidade: c.unidade_shift, confirmado: c.confirmado, observacao: c.observacao ?? "" })}>Editar</Button>
                        <Button size="sm" variant="ghost" onClick={async () => { await rpc("conc_remover_estabelecimento", { p_id: c.id }); await qc.invalidateQueries(); }}>Remover</Button>
                      </TableCell>
                    )}
                  </TableRow>
                ))}
                {cadastro.data?.length === 0 && <TableRow><TableCell colSpan={7} className="text-muted-foreground">Nenhum vínculo cadastrado: nenhuma venda concilia automaticamente.</TableCell></TableRow>}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Estabelecimentos e máquinas nos arquivos Cielo</CardTitle><CardDescription>Ainda sem vínculo aparecem destacados.</CardDescription></CardHeader>
        <CardContent>
          {vistos.isLoading ? <Carregando /> : vistos.error ? <Falha erro={vistos.error} /> : (
            <Table>
              <TableHeader><TableRow><TableHead>EC</TableHead><TableHead>CNPJ</TableHead><TableHead>Máquina</TableHead><TableHead className="text-right">Transações</TableHead><TableHead>Vendas de</TableHead><TableHead>Vínculo</TableHead>{podeOperar && <TableHead />}</TableRow></TableHeader>
              <TableBody>
                {(vistos.data ?? []).map((v) => {
                  const temVinculo = cadastrados.has(`${v.estabelecimento}|${v.maquina}`) || cadastrados.has(`${v.estabelecimento}|`);
                  return (
                    <TableRow key={`${v.estabelecimento}|${v.maquina}`} className={temVinculo ? "" : "bg-amber-50/60"}>
                      <TableCell>{v.estabelecimento}</TableCell><TableCell>{v.cnpj ?? "—"}</TableCell><TableCell>{v.maquina || "—"}</TableCell>
                      <TableCell className="text-right tabular-nums">{v.transacoes}</TableCell>
                      <TableCell className="text-sm">{formatarData(v.primeira_venda)} a {formatarData(v.ultima_venda)}</TableCell>
                      <TableCell className="text-sm">{temVinculo ? "cadastrado" : "sem vínculo"}</TableCell>
                      {podeOperar && <TableCell><Button size="sm" variant="outline" onClick={() => setRascunho({ ...VAZIO, estabelecimento: v.estabelecimento })}>Vincular</Button></TableCell>}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </Pagina>
  );
}
