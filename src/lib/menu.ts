import { ArrowLeftRight, Building2, ClipboardCheck, Landmark, Upload, type LucideIcon } from "lucide-react";
import type { Acesso } from "@/lib/acesso";

export type Requisito = "ler" | "operar";

export interface ItemMenu {
  rota: string;
  titulo: string;
  icone: LucideIcon;
  requer: Requisito;
}

/** Rotas do app, na ordem do menu. `requer` vale para o menu e para a rota (ExigePapel). */
export const ITENS_MENU: ItemMenu[] = [
  { rota: "/", titulo: "Conciliação de vendas", icone: ArrowLeftRight, requer: "ler" },
  { rota: "/recebimentos", titulo: "Recebimentos", icone: Landmark, requer: "ler" },
  { rota: "/baixa", titulo: "Baixa no ERP", icone: ClipboardCheck, requer: "ler" },
  { rota: "/importacao", titulo: "Importação", icone: Upload, requer: "operar" },
  { rota: "/estabelecimentos", titulo: "Estabelecimentos", icone: Building2, requer: "ler" },
];

type Permissoes = Pick<Acesso, "podeLer" | "podeOperar">;

export function atendeRequisito(acesso: Permissoes, requer: Requisito): boolean {
  return requer === "operar" ? acesso.podeOperar : acesso.podeLer;
}

export function itensVisiveis(acesso: Permissoes): ItemMenu[] {
  return ITENS_MENU.filter((i) => atendeRequisito(acesso, i.requer));
}
