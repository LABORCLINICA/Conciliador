import type { ReactNode } from "react";
import { useAcesso } from "@/hooks/useAcesso";
import { SemAcesso } from "@/components/SemAcesso";

/** Só renderiza o app para quem tem algum papel no conciliador. */
export function GuardaAcesso({ children }: { children: ReactNode }) {
  const { podeLer, carregando, erro } = useAcesso();

  if (carregando) {
    return (
      <div className="min-h-screen flex items-center justify-center text-muted-foreground" role="status">
        Verificando acesso…
      </div>
    );
  }
  if (erro) {
    return (
      <SemAcesso
        titulo="Não foi possível verificar o acesso"
        descricao="A consulta de papéis falhou. Tente abrir o app de novo pelo HUB."
      />
    );
  }
  if (!podeLer) return <SemAcesso />;
  return <>{children}</>;
}
