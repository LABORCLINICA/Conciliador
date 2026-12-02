import { useState, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { Periodo } from "@/lib/consultas";

export function Pagina({ titulo, descricao, acoes, children }: { titulo: string; descricao?: ReactNode; acoes?: ReactNode; children: ReactNode }) {
  return (
    <div className="p-4 md:p-6 space-y-4 max-w-[1600px]">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">{titulo}</h1>
          {descricao && <p className="text-sm text-muted-foreground mt-1 max-w-3xl">{descricao}</p>}
        </div>
        {acoes}
      </div>
      {children}
    </div>
  );
}



export function FiltroPeriodo({ valor, onChange, rotulo = "Data da venda" }: { valor: Periodo; onChange: (p: Periodo) => void; rotulo?: string }) {
  const [rascunho, setRascunho] = useState(valor);
  const valido = rascunho.de && rascunho.ate && rascunho.de <= rascunho.ate;
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (valido) onChange(rascunho);
      }}
    >
      <div className="grid gap-1">
        <Label htmlFor="periodo-de">{rotulo}: de</Label>
        <Input id="periodo-de" type="date" value={rascunho.de} onChange={(e) => setRascunho({ ...rascunho, de: e.target.value })} className="w-40" />
      </div>
      <div className="grid gap-1">
        <Label htmlFor="periodo-ate">até</Label>
        <Input id="periodo-ate" type="date" value={rascunho.ate} onChange={(e) => setRascunho({ ...rascunho, ate: e.target.value })} className="w-40" />
      </div>
      <Button type="submit" variant="secondary" disabled={!valido}>Aplicar</Button>
    </form>
  );
}

const CORES: Record<string, string> = {
  conciliada: "bg-emerald-100 text-emerald-800 border-emerald-200",
  recebida: "bg-emerald-100 text-emerald-800 border-emerald-200",
  liquidado: "bg-emerald-100 text-emerald-800 border-emerald-200",
  concluido: "bg-emerald-100 text-emerald-800 border-emerald-200",
  divergente: "bg-amber-100 text-amber-900 border-amber-200",
  parcial: "bg-amber-100 text-amber-900 border-amber-200",
  pendente: "bg-amber-100 text-amber-900 border-amber-200",
  incompleto: "bg-red-100 text-red-800 border-red-200",
  prevista: "bg-sky-100 text-sky-800 border-sky-200",
  previsto: "bg-sky-100 text-sky-800 border-sky-200",
};

const ROTULOS: Record<string, string> = {
  conciliada: "Conciliada", divergente: "Divergente", pendente: "Pendente", recebida: "Recebida", parcial: "Parcial",
  prevista: "Prevista", sem_recebivel: "Sem recebível", liquidado: "Liquidado", previsto: "Previsto",
  concluido: "Concluído", incompleto: "Incompleto", em_andamento: "Em andamento",
};

export function Situacao({ valor }: { valor: string | null | undefined }) {
  if (!valor) return <span className="text-muted-foreground">—</span>;
  return (
    <Badge variant="outline" className={CORES[valor] ?? ""}>
      {ROTULOS[valor] ?? valor}
    </Badge>
  );
}

export function Carregando() {
  return <p className="text-sm text-muted-foreground" role="status">Carregando…</p>;
}

export function Falha({ erro }: { erro: unknown }) {
  return <p className="text-sm text-destructive" role="alert">Falha ao consultar o banco: {erro instanceof Error ? erro.message : String(erro)}</p>;
}

export function Indicador({ titulo, valor, detalhe, ativo, onClick }: { titulo: string; valor: ReactNode; detalhe?: ReactNode; ativo?: boolean; onClick?: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-lg border p-3 text-left transition-colors ${ativo ? "border-primary bg-primary/5" : "hover:bg-muted/50"}`}
    >
      <div className="text-xs text-muted-foreground">{titulo}</div>
      <div className="text-2xl font-semibold tabular-nums">{valor}</div>
      {detalhe && <div className="text-xs text-muted-foreground mt-0.5">{detalhe}</div>}
    </button>
  );
}

/** Pede um texto obrigatório (motivo) antes de confirmar uma ação. */
export function DialogoMotivo({
  aberto, titulo, descricao, rotuloBotao, onConfirmar, onFechar,
}: {
  aberto: boolean; titulo: string; descricao: string; rotuloBotao: string;
  onConfirmar: (motivo: string) => void; onFechar: () => void;
}) {
  const [motivo, setMotivo] = useState("");
  return (
    <Dialog open={aberto} onOpenChange={(o) => { if (!o) { setMotivo(""); onFechar(); } }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{titulo}</DialogTitle>
          <DialogDescription>{descricao}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-1">
          <Label htmlFor="motivo">Motivo</Label>
          <Input id="motivo" value={motivo} onChange={(e) => setMotivo(e.target.value)} autoFocus />
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => { setMotivo(""); onFechar(); }}>Cancelar</Button>
          <Button disabled={!motivo.trim()} onClick={() => { onConfirmar(motivo.trim()); setMotivo(""); }}>{rotuloBotao}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

