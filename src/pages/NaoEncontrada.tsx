import { Link } from "react-router-dom";

export default function NaoEncontrada() {
  return (
    <div className="p-6">
      <h1 className="text-xl font-semibold">Página não encontrada</h1>
      <Link to="/" className="text-primary underline mt-2 inline-block">
        Ir para a conciliação
      </Link>
    </div>
  );
}
