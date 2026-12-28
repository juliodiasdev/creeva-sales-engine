import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  verifyOtp: vi.fn(),
  setSession: vi.fn(),
  updateUser: vi.fn(),
}));
const signIn = vi.hoisted(() => vi.fn());

vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ auth }) }));
vi.mock("./auth", () => ({ signIn }));
vi.mock("./supabase", async (original) => ({
  ...(await original<typeof import("./supabase")>()),
  loadConfig: () => ({ url: "https://x.supabase.co", anonKey: "k" }),
}));

import { parseRecoveryLink, resetPassword } from "./recovery";
import { isPublicKey } from "./supabase";

const LINK = "https://x.supabase.co/auth/v1/verify?token=abc&type=recovery&redirect_to=http://localhost:3000";

beforeEach(() => {
  vi.resetAllMocks();
  auth.verifyOtp.mockResolvedValue({ error: null });
  auth.setSession.mockResolvedValue({ error: null });
  auth.updateUser.mockResolvedValue({ data: { user: { email: "a@b.c" } }, error: null });
});

describe("parseRecoveryLink", () => {
  it("lê o link do botão e o endereço aberto depois do clique", () => {
    expect(parseRecoveryLink(` ${LINK}\n`)).toEqual({ kind: "hash", tokenHash: "abc" });
    expect(
      parseRecoveryLink("http://localhost:3000/#access_token=a&refresh_token=r&type=recovery"),
    ).toEqual({ kind: "session", accessToken: "a", refreshToken: "r" });
  });

  it("reconhece link vencido e recusa o que não é recuperação", () => {
    expect(parseRecoveryLink("http://localhost:3000/#error=access_denied")).toEqual({ kind: "expired" });
    expect(parseRecoveryLink(LINK.replace("recovery", "signup"))).toBeNull();
    expect(parseRecoveryLink("123456")).toBeNull();
  });
});

describe("resetPassword", () => {
  it("salva a senha nova e só então entra no app", async () => {
    await resetPassword(LINK, "senha-nova");

    expect(auth.verifyOtp).toHaveBeenCalledWith({ token_hash: "abc", type: "recovery" });
    expect(signIn).toHaveBeenCalledWith("a@b.c", "senha-nova");
  });

  it("senha recusada: não entra e deixa tentar outra com o mesmo link", async () => {
    auth.updateUser.mockResolvedValueOnce({ data: {}, error: { code: "weak_password" } });

    await expect(resetPassword(LINK, "123456")).rejects.toThrow("Senha fraca");
    expect(signIn).not.toHaveBeenCalled();

    await resetPassword(LINK, "senha-melhor-1");
    expect(auth.verifyOtp).toHaveBeenCalledTimes(1);
    expect(signIn).toHaveBeenCalledTimes(1);
  });

  it("senha curta não gasta o link; link usado pede outro e-mail", async () => {
    await expect(resetPassword(LINK, "123")).rejects.toThrow("pelo menos 6");
    expect(auth.verifyOtp).not.toHaveBeenCalled();

    auth.verifyOtp.mockResolvedValueOnce({ error: { status: 403 } });
    await expect(resetPassword(LINK, "senha-nova")).rejects.toThrow("venceu");
  });
});

describe("isPublicKey", () => {
  const jwt = (role: string) => `x.${btoa(JSON.stringify({ role }))}.y`;

  it("aceita só a chave pública", () => {
    expect(isPublicKey(jwt("anon"))).toBe(true);
    expect(isPublicKey("sb_publishable_abc")).toBe(true);
    expect(isPublicKey(jwt("service_role"))).toBe(false);
    expect(isPublicKey("sb_secret_abc")).toBe(false);
    expect(isPublicKey("qualquer coisa")).toBe(false);
  });
});
