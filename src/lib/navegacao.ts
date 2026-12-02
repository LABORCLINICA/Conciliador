import { HUB_URL } from "@/lib/config";

/**
 * Sai do app para o HUB. `substituir` usa location.replace, para o botão Voltar não trazer
 * o usuário de volta a uma tela sem sessão. Devolve false quando VITE_HUB_URL não está configurada.
 */
export function irParaHub(substituir = false): boolean {
  if (!HUB_URL) return false;
  if (substituir) window.location.replace(HUB_URL);
  else window.location.assign(HUB_URL);
  return true;
}
