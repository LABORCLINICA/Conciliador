import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter } from "react-router-dom";
import { TooltipProvider } from "@/components/ui/tooltip";
import { GuardaAcesso } from "@/components/GuardaAcesso";
import { Rotas } from "@/Rotas";

const queryClient = new QueryClient();

const App = () => (
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <BrowserRouter>
        <GuardaAcesso>
          <Rotas />
        </GuardaAcesso>
      </BrowserRouter>
    </TooltipProvider>
  </QueryClientProvider>
);

export default App;
