import { ShieldOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { HUB_URL } from "@/lib/config";
import { irParaHub } from "@/lib/navegacao";

interface Props {
  titulo?: string;
  descricao?: string;
}

export function SemAcesso({
  titulo = "Sem acesso a este app",
  descricao = "Seu usuário não tem papel no Conciliador. Peça acesso ao administrador do HUB.",
}: Props) {
  return (
    <div className="min-h-screen flex items-center justify-center bg-background p-4">
      <Card className="max-w-md w-full">
        <CardHeader className="items-center text-center">
          <ShieldOff className="h-10 w-10 text-muted-foreground mb-2" aria-hidden />
          <CardTitle>{titulo}</CardTitle>
          <CardDescription>{descricao}</CardDescription>
        </CardHeader>
        <CardContent className="flex justify-center">
          <Button onClick={() => irParaHub()} disabled={!HUB_URL}>
            Voltar ao HUB
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
