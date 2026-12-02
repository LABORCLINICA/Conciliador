/**
 * Texto de erro para o usuário. Sem throwOnError, o supabase-js devolve o erro como objeto simples
 * ({ message, details, hint, code }), que não é instanceof Error e vira "[object Object]" em String().
 * A causa técnica fica sempre no texto: é ela que permite diagnosticar a falha depois.
 */
interface ErroComCampos {
  message?: unknown;
  details?: unknown;
  code?: unknown;
}

const texto = (v: unknown) => (typeof v === "string" ? v.trim() : "");

function explicar(codigo: string, mensagem: string): string | null {
  if (codigo === "42501") return "o banco recusou a gravação por falta de permissão.";
  if (codigo === "25006") return "o banco está em modo somente leitura.";
  if (codigo.startsWith("PGRST30") || /jwt/i.test(mensagem)) return "a sessão expirou. Entre novamente pelo HUB.";
  if (/failed to fetch|networkerror|load failed/i.test(mensagem)) {
    return "o servidor não respondeu e a gravação pode ter ocorrido ou não. Confira a célula antes de tentar de novo.";
  }
  return null;
}

export function mensagemDeErro(erro: unknown): string {
  if (typeof erro !== "object" || erro === null) return String(erro);
  const e = erro as ErroComCampos;
  const mensagem = texto(e.message);
  const codigo = texto(e.code);
  // Sem código não houve resposta do banco: nesse caso, details traz a pilha de chamadas do navegador.
  const detalhes = codigo ? texto(e.details) : "";
  if (!mensagem && !codigo) return erro instanceof Error ? String(erro) : "erro sem descrição.";
  const tecnico = [codigo, mensagem, detalhes].filter(Boolean).join(" · ");
  const explicacao = explicar(codigo, mensagem);
  return explicacao ? `${explicacao} (${tecnico})` : tecnico;
}
