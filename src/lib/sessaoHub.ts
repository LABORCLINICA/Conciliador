/**
 * Entrada pelo HUB. O botão "Abrir" chama `url?access_token=…&refresh_token=…&expires_in=…&token_type=bearer`
 * (contrato em HUB/docs/contrato-hub-fluxo-caixa.md, seção 1). Estas funções rodam em main.tsx,
 * antes de montar o React.
 */

/** Parâmetros que o HUB coloca na query e que precisam sair da URL. */
export const PARAMETROS_DO_HUB = ["access_token", "refresh_token", "expires_in", "token_type"] as const;

export interface TokensHub {
  access_token: string;
  refresh_token: string;
}

/** Lê o par de tokens da query string. Devolve null se faltar qualquer um dos dois. */
export function lerTokensDaUrl(search: string): TokensHub | null {
  const params = new URLSearchParams(search);
  const access_token = params.get("access_token");
  const refresh_token = params.get("refresh_token");
  if (!access_token || !refresh_token) return null;
  return { access_token, refresh_token };
}

/**
 * Tira os parâmetros do HUB da URL com history.replaceState (sem recarregar a página),
 * para os tokens não ficarem no histórico nem irem no Referer. Outros parâmetros e o hash ficam.
 */
export function limparUrl(loc: Pick<Location, "pathname" | "search" | "hash">, history: Pick<History, "replaceState" | "state">): void {
  const params = new URLSearchParams(loc.search);
  if (!PARAMETROS_DO_HUB.some((p) => params.has(p))) return;
  for (const p of PARAMETROS_DO_HUB) params.delete(p);
  const query = params.toString();
  history.replaceState(history.state, "", `${loc.pathname}${query ? `?${query}` : ""}${loc.hash}`);
}

/** O pedaço do supabase.auth que a entrada usa (facilita o teste). */
export interface AuthEntrada {
  setSession(tokens: TokensHub): Promise<{ data: { session: unknown }; error: unknown }>;
  getSession(): Promise<{ data: { session: unknown }; error: unknown }>;
}

export interface DependenciasEntrada {
  auth: AuthEntrada;
  location: Pick<Location, "pathname" | "search" | "hash">;
  history: Pick<History, "replaceState" | "state">;
  /** Chamado quando não há sessão válida. Em produção, location.replace(VITE_HUB_URL). */
  redirecionarAoHub: (motivo: MotivoRedirecionamento) => void;
}

export type MotivoRedirecionamento = "sem-sessao" | "set-session-falhou";

export type ResultadoEntrada = { ok: true } | { ok: false; motivo: MotivoRedirecionamento };

/**
 * 1. Lê os tokens da query e limpa a URL logo em seguida (antes de qualquer await).
 * 2. Com tokens: setSession. Erro ou sessão nula → redireciona ao HUB.
 * 3. Sem tokens: usa a sessão já guardada (recarregar a página, abrir outra aba). Sem sessão → HUB.
 */
export async function iniciarSessao(dep: DependenciasEntrada): Promise<ResultadoEntrada> {
  const tokens = lerTokensDaUrl(dep.location.search);
  limparUrl(dep.location, dep.history);

  let motivo: MotivoRedirecionamento | null = null;
  if (tokens) {
    try {
      const { data, error } = await dep.auth.setSession(tokens);
      if (error || !data.session) motivo = "set-session-falhou";
    } catch {
      motivo = "set-session-falhou";
    }
  } else {
    try {
      const { data, error } = await dep.auth.getSession();
      if (error || !data.session) motivo = "sem-sessao";
    } catch {
      motivo = "sem-sessao";
    }
  }

  if (motivo) {
    dep.redirecionarAoHub(motivo);
    return { ok: false, motivo };
  }
  return { ok: true };
}
