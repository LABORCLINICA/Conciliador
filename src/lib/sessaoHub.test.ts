import { beforeEach, describe, expect, it, vi } from "vitest";
import { iniciarSessao, lerTokensDaUrl, limparUrl, type AuthEntrada } from "./sessaoHub";

const URL_DO_HUB =
  "/?access_token=jwt.de.acesso&refresh_token=rt123&expires_in=3600&token_type=bearer";

function authFalso(over: Partial<AuthEntrada> = {}): AuthEntrada {
  return {
    setSession: vi.fn().mockResolvedValue({ data: { session: { user: { id: "u1" } } }, error: null }),
    getSession: vi.fn().mockResolvedValue({ data: { session: null }, error: null }),
    ...over,
  };
}

function dependencias(auth: AuthEntrada) {
  const redirecionarAoHub = vi.fn();
  return { auth, location: window.location, history: window.history, redirecionarAoHub };
}

beforeEach(() => {
  window.history.replaceState(null, "", "/");
});

describe("lerTokensDaUrl", () => {
  it("lê access_token e refresh_token da query", () => {
    expect(lerTokensDaUrl("?access_token=a&refresh_token=r&expires_in=3600&token_type=bearer")).toEqual({
      access_token: "a",
      refresh_token: "r",
    });
  });

  it("devolve null se faltar um dos dois tokens", () => {
    expect(lerTokensDaUrl("?access_token=a")).toBeNull();
    expect(lerTokensDaUrl("?refresh_token=r")).toBeNull();
    expect(lerTokensDaUrl("")).toBeNull();
  });
});

describe("limparUrl", () => {
  it("remove os quatro parâmetros do HUB e mantém o caminho, outros parâmetros e o hash", () => {
    window.history.replaceState(null, "", "/resumo?mes=2026-10&access_token=a&refresh_token=r&expires_in=1&token_type=bearer#topo");
    limparUrl(window.location, window.history);
    expect(window.location.pathname).toBe("/resumo");
    expect(window.location.search).toBe("?mes=2026-10");
    expect(window.location.hash).toBe("#topo");
  });

  it("não mexe no histórico quando não há tokens na URL", () => {
    window.history.replaceState(null, "", "/saldos?x=1");
    const history = { state: null, replaceState: vi.fn() };
    limparUrl(window.location, history);
    expect(history.replaceState).not.toHaveBeenCalled();
  });
});

describe("iniciarSessao", () => {
  it("chama setSession com os tokens e limpa a URL antes do setSession terminar", async () => {
    window.history.replaceState(null, "", URL_DO_HUB);
    let urlDuranteSetSession = "";
    const auth = authFalso({
      setSession: vi.fn().mockImplementation(async () => {
        urlDuranteSetSession = window.location.href;
        return { data: { session: { user: { id: "u1" } } }, error: null };
      }),
    });
    const dep = dependencias(auth);

    const resultado = await iniciarSessao(dep);

    expect(resultado).toEqual({ ok: true });
    expect(auth.setSession).toHaveBeenCalledWith({ access_token: "jwt.de.acesso", refresh_token: "rt123" });
    expect(urlDuranteSetSession).not.toContain("token");
    expect(window.location.search).toBe("");
    expect(dep.redirecionarAoHub).not.toHaveBeenCalled();
  });

  it("redireciona ao HUB quando setSession devolve erro (e a URL já está limpa)", async () => {
    window.history.replaceState(null, "", URL_DO_HUB);
    const auth = authFalso({
      setSession: vi.fn().mockResolvedValue({ data: { session: null }, error: new Error("Invalid Refresh Token") }),
    });
    const dep = dependencias(auth);

    const resultado = await iniciarSessao(dep);

    expect(resultado).toEqual({ ok: false, motivo: "set-session-falhou" });
    expect(dep.redirecionarAoHub).toHaveBeenCalledWith("set-session-falhou");
    expect(window.location.search).toBe("");
  });

  it("redireciona ao HUB quando setSession lança exceção", async () => {
    window.history.replaceState(null, "", URL_DO_HUB);
    const dep = dependencias(authFalso({ setSession: vi.fn().mockRejectedValue(new Error("rede")) }));
    expect(await iniciarSessao(dep)).toEqual({ ok: false, motivo: "set-session-falhou" });
    expect(dep.redirecionarAoHub).toHaveBeenCalledOnce();
  });

  it("sem tokens e sem sessão guardada, redireciona ao HUB", async () => {
    const auth = authFalso();
    const dep = dependencias(auth);

    const resultado = await iniciarSessao(dep);

    expect(resultado).toEqual({ ok: false, motivo: "sem-sessao" });
    expect(auth.getSession).toHaveBeenCalled();
    expect(auth.setSession).not.toHaveBeenCalled();
    expect(dep.redirecionarAoHub).toHaveBeenCalledWith("sem-sessao");
  });

  it("sem tokens mas com sessão guardada (recarregar a página), segue sem redirecionar", async () => {
    const auth = authFalso({
      getSession: vi.fn().mockResolvedValue({ data: { session: { user: { id: "u1" } } }, error: null }),
    });
    const dep = dependencias(auth);
    expect(await iniciarSessao(dep)).toEqual({ ok: true });
    expect(dep.redirecionarAoHub).not.toHaveBeenCalled();
  });

  it("getSession com erro conta como sem sessão", async () => {
    const dep = dependencias(
      authFalso({ getSession: vi.fn().mockResolvedValue({ data: { session: null }, error: new Error("x") }) }),
    );
    expect(await iniciarSessao(dep)).toEqual({ ok: false, motivo: "sem-sessao" });
  });
});
