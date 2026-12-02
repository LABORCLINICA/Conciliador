import type { ReactNode } from "react";
import { useAcesso } from "@/hooks/useAcesso";
import { atendeRequisito, type Requisito } from "@/lib/menu";

/** Bloqueia a rota (não só o item do menu) para quem não tem o papel exigido. */
export function ExigePapel({ requer, children }: { requer: Requisito; children: ReactNode }) {
  const acesso = useAcesso();
  if (!atendeRequisito(acesso, requer)) {
    return (
      <div className="p-6">
        <h1 className="text-xl font-semibold">Sem permissão</h1>
        <p className="text-muted-foreground mt-1">Esta tela é restrita aos papéis operador e admin.</p>
      </div>
    );
  }
  return <>{children}</>;
}
