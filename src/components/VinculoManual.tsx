import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Situacao } from "@/components/comum";
import { brl } from "@/lib/formato";
import { formatarBRL } from "@/lib/moeda";
import { formatarData } from "@/lib/datas";
import { autorizacaoComparavel, docComparavel } from "@/lib/dominio/normalizacao";
import { resumirVinculoManual } from "@/lib/conciliacao/vinculoManual";
import type { LinhaShiftView, LinhaTransacaoView } from "@/lib/consultas";

/**
 * Vínculo manual de uma ou mais linhas do Shift com uma transação Cielo. Se a transação já tem vínculo,
 * as linhas dele aparecem marcadas e fixas: o diálogo complementa o grupo, sem desfazer o vínculo.
 */
export function DialogoVinculoManual({
  aberto, transacao, linhas, inicial, onConfirmar, onFechar,
}: {
  aberto: boolean;
  transacao: LinhaTransacaoView | undefined;
  /** Linhas do Shift do período (com o estado do vínculo de cada uma). */
  linhas: readonly LinhaShiftView[];
  /** Linhas pré-selecionadas (ex.: a pendência de onde o usuário veio). */
  inicial: readonly string[];
  onConfirmar: (shifts: string[], motivo: string) => void;
  onFechar: () => void;
}) {
  const [marcadas, setMarcadas] = useState<Set<string>>(new Set());
  const [busca, setBusca] = useState("");
  const [motivo, setMotivo] = useState("");

  useEffect(() => {
    if (aberto) { setMarcadas(new Set(inicial)); setBusca(""); setMotivo(""); }
  }, [aberto, inicial]);

  const { fixas, opcoes } = useMemo(() => {
    if (!transacao) return { fixas: [], opcoes: [] };
    const fixas = linhas.filter((s) => s.transacao_id === transacao.id);
    const aut = autorizacaoComparavel(transacao.autorizacao ?? "");
    const mesmoCodigo = (s: LinhaShiftView) => Boolean(aut) && docComparavel(s.doc_ted) === aut;
    const opcoes = linhas
      .filter((s) => !s.vinculo_id && s.modalidade !== "dinheiro" && (s.data_venda === transacao.data_venda || inicial.includes(s.id)))
      .sort((a, b) => Number(inicial.includes(b.id)) - Number(inicial.includes(a.id)) || Number(mesmoCodigo(b)) - Number(mesmoCodigo(a))
        || (a.os ?? "").localeCompare(b.os ?? ""));
    return { fixas, opcoes };
  }, [transacao, linhas, inicial]);

  if (!transacao) return null;
  const termo = busca.trim().toLowerCase();
  const visiveis = opcoes.filter((s) => marcadas.has(s.id) || !termo || `${s.os} ${s.unidade} ${s.doc_ted ?? ""} ${brl(s.valor)}`.toLowerCase().includes(termo));
  const selecionadas = [...fixas, ...opcoes.filter((s) => marcadas.has(s.id))];
  const novas = opcoes.filter((s) => marcadas.has(s.id)).map((s) => s.id);
  const resumo = resumirVinculoManual(selecionadas, transacao.valor);
  const podeGravar = novas.length > 0 && motivo.trim() !== "";
  const alternar = (id: string, sim: boolean) => setMarcadas((m) => { const n = new Set(m); if (sim) n.add(id); else n.delete(id); return n; });
  const fechar = () => { setMotivo(""); onFechar(); };

  return (
    <Dialog open={aberto} onOpenChange={(o) => { if (!o) fechar(); }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{fixas.length ? "Incluir linhas no vínculo" : "Vincular manualmente"}</DialogTitle>
          <DialogDescription>
            Transação Cielo de {formatarData(transacao.data_venda)} · {brl(transacao.valor)} · EC {transacao.estabelecimento}
            {transacao.autorizacao ? ` · Aut. ${transacao.autorizacao}` : ""}{transacao.nsu ? ` · NSU ${transacao.nsu}` : ""}.
            Selecione as linhas do Shift que essa venda quitou. O vínculo fica registrado com o seu usuário.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2 max-h-72 overflow-y-auto text-sm" data-testid="linhas-vinculo-manual">
          {fixas.map((s) => (
            <label key={s.id} className="flex items-start gap-2 opacity-80">
              <Checkbox checked disabled aria-label={`O.S. ${s.os} (já vinculada)`} />
              <span>O.S. {s.os || "—"} · {brl(s.valor)} · {s.unidade} · {s.pagamento}{s.doc_ted ? ` · DOC ${s.doc_ted}` : ""} <span className="text-muted-foreground">(já no vínculo)</span></span>
            </label>
          ))}
          <Input placeholder="Filtrar por O.S., unidade, DOC ou valor" value={busca} onChange={(e) => setBusca(e.target.value)} aria-label="Filtrar linhas do Shift" />
          {visiveis.map((s) => (
            <label key={s.id} className="flex items-start gap-2">
              <Checkbox checked={marcadas.has(s.id)} onCheckedChange={(c) => alternar(s.id, c === true)} aria-label={`O.S. ${s.os}`} />
              <span>O.S. {s.os || "—"} · {brl(s.valor)} · {s.unidade} · {s.pagamento}{s.doc_ted ? ` · DOC ${s.doc_ted}` : ""}</span>
            </label>
          ))}
          {visiveis.length === 0 && <p className="text-muted-foreground">Nenhuma linha do Shift sem vínculo nesta data.</p>}
        </div>

        <div className="rounded border p-2 text-sm space-y-1" data-testid="resumo-vinculo-manual">
          <div>O.S. selecionadas: {resumo.oss.length ? resumo.oss.join(", ") : "nenhuma"}</div>
          <div>Soma no Shift: <span className="tabular-nums">{formatarBRL(resumo.somaShift)}</span> · Bruto Cielo: <span className="tabular-nums">{formatarBRL(resumo.brutoCielo)}</span></div>
          <div>Diferença: <span className="tabular-nums">{resumo.textoDiferenca}</span> · Será gravado como <Situacao valor={resumo.status} /></div>
        </div>

        <div className="grid gap-1">
          <Label htmlFor="motivo-vinculo">{resumo.status === "divergente" ? "Justificativa da diferença" : "Motivo"}</Label>
          <Input id="motivo-vinculo" value={motivo} onChange={(e) => setMotivo(e.target.value)}
            placeholder={resumo.status === "divergente" ? "Ex.: desconto concedido no caixa" : "Ex.: comprovante da máquina conferido"} />
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={fechar}>Cancelar</Button>
          <Button disabled={!podeGravar} onClick={() => onConfirmar(novas, motivo.trim())}>
            {resumo.status === "divergente" ? "Gravar como divergente" : "Gravar como conciliada"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
