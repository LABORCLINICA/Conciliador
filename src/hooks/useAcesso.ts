import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { APP_SLUG } from "@/lib/config";
import { acessoPorPapeis, SEM_ACESSO, type Acesso } from "@/lib/acesso";

/**
 * Papéis do usuário logado no app, lidos do banco por financeiro.conc_meus_papeis(): a mesma regra
 * das policies (papel em user_app_roles e usuário não bloqueado no HUB). O HUB só esconde o cartão;
 * quem abre a URL direto passa por aqui, e os dados continuam protegidos pela RLS.
 */
export async function buscarPapeis(): Promise<string[]> {
  const { data, error } = await supabase.rpc("conc_meus_papeis");
  if (error) throw error;
  return (data as string[] | null) ?? [];
}

export function useAcesso(): Acesso & { carregando: boolean; erro: Error | null } {
  const { data, isLoading, error } = useQuery({
    queryKey: ["acesso", APP_SLUG],
    queryFn: buscarPapeis,
    staleTime: 5 * 60 * 1000,
    retry: 1,
  });
  const acesso = data ? acessoPorPapeis(data) : SEM_ACESSO;
  return { ...acesso, carregando: isLoading, erro: error ?? null };
}
