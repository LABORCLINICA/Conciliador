import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";
import { supabase } from "@/integrations/supabase/client";
import { irParaHub } from "@/lib/navegacao";
import { iniciarSessao } from "@/lib/sessaoHub";

function voltarAoHub() {
  if (irParaHub(true)) return;
  // Sem VITE_HUB_URL não há para onde mandar o usuário; mostra o problema em vez de uma tela branca.
  document.getElementById("root")!.textContent = "Sessão não encontrada e VITE_HUB_URL não configurada.";
}

async function init() {
  // Lê os tokens, limpa a URL e valida a sessão antes de montar o React.
  const resultado = await iniciarSessao({
    auth: supabase.auth,
    location: window.location,
    history: window.history,
    redirecionarAoHub: voltarAoHub,
  });
  if (!resultado.ok) return;

  // Logout no HUB (signOut global) ou refresh token revogado: a sessão some aqui também.
  supabase.auth.onAuthStateChange((evento) => {
    if (evento === "SIGNED_OUT") voltarAoHub();
  });

  createRoot(document.getElementById("root")!).render(<App />);
}

init();
