import { Route, Routes } from "react-router-dom";
import { AppLayout } from "@/components/AppLayout";
import { ExigePapel } from "@/components/ExigePapel";
import Baixa from "@/pages/Baixa";
import Estabelecimentos from "@/pages/Estabelecimentos";
import Importacao from "@/pages/Importacao";
import NaoEncontrada from "@/pages/NaoEncontrada";
import Recebimentos from "@/pages/Recebimentos";
import Vendas from "@/pages/Vendas";

export function Rotas() {
  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route path="/" element={<Vendas />} />
        <Route path="/recebimentos" element={<Recebimentos />} />
        <Route path="/baixa" element={<Baixa />} />
        <Route path="/importacao" element={<ExigePapel requer="operar"><Importacao /></ExigePapel>} />
        <Route path="/estabelecimentos" element={<Estabelecimentos />} />
        <Route path="*" element={<NaoEncontrada />} />
      </Route>
    </Routes>
  );
}
