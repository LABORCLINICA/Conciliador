/**
 * Papéis do app conciliador em public.hub_app_roles. O HUB não interpreta o slug; o que cada
 * papel pode fazer é decidido aqui e, no banco, por financeiro.conc_tem_papel.
 */
export const PAPEIS = ["leitor", "operador", "admin"] as const;
export type Papel = (typeof PAPEIS)[number];

export interface Acesso {
  papeis: Papel[];
  /** Qualquer papel do app: vê as telas de consulta. */
  podeLer: boolean;
  /** operador ou admin: importa, concilia, confirma/desfaz vínculos, cadastra estabelecimentos. */
  podeOperar: boolean;
  isAdmin: boolean;
}

export const SEM_ACESSO: Acesso = { papeis: [], podeLer: false, podeOperar: false, isAdmin: false };

function ehPapel(slug: string): slug is Papel {
  return (PAPEIS as readonly string[]).includes(slug);
}

/** Slugs desconhecidos são ignorados: um papel criado no HUB e não tratado aqui não dá acesso. */
export function acessoPorPapeis(slugs: readonly string[]): Acesso {
  const papeis = [...new Set(slugs.filter(ehPapel))];
  if (papeis.length === 0) return SEM_ACESSO;
  const isAdmin = papeis.includes("admin");
  return { papeis, podeLer: true, podeOperar: isAdmin || papeis.includes("operador"), isAdmin };
}
