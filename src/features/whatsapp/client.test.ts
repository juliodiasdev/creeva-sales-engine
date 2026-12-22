import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();

vi.mock("../../lib/store", () => ({
  getSupabase: () => ({ functions: { invoke } }),
}));

let provider: "META" | "EVOLUTION" = "META";
vi.mock("./provider", () => ({ getWhatsAppProvider: async () => provider }));

import { checkWhatsApp, isWhatsAppReady, sendWhatsAppText } from "./whatsapp.client";

const httpError = (status: number, body?: unknown) => ({
  name: "FunctionsHttpError",
  message: "Edge Function returned a non-2xx status code",
  context: { status, json: async () => { if (body === undefined) throw new Error("sem corpo"); return body; } },
});

beforeEach(() => {
  invoke.mockReset();
  provider = "META";
});

describe("diagnóstico da conexão", () => {
  it("diz o motivo certo em cada situação, sempre em português", async () => {
    invoke.mockResolvedValueOnce({ data: { ok: true, configured: { token: true, phoneNumberId: true } }, error: null });
    expect(await checkWhatsApp()).toEqual({ kind: "ready" });

    invoke.mockResolvedValueOnce({ data: { ok: true, configured: { token: false, phoneNumberId: true } }, error: null });
    expect(await checkWhatsApp()).toEqual({ kind: "missing_secrets", missing: ["WHATSAPP_TOKEN"] });

    invoke.mockResolvedValueOnce({ data: null, error: httpError(404) });
    expect(await checkWhatsApp()).toMatchObject({ kind: "not_installed", message: expect.stringMatching(/não está instalada/) });

    invoke.mockResolvedValueOnce({ data: null, error: httpError(401) });
    expect(await checkWhatsApp()).toMatchObject({ kind: "unauthorized", message: expect.stringMatching(/Saia e entre/) });

    invoke.mockResolvedValueOnce({ data: null, error: { name: "FunctionsFetchError", message: "Failed to send a request to the Edge Function" } });
    expect(await checkWhatsApp()).toMatchObject({ kind: "network", message: expect.stringMatching(/internet/) });

    invoke.mockResolvedValueOnce({ data: null, error: httpError(500) });
    expect(await checkWhatsApp()).toMatchObject({ kind: "error", message: expect.stringMatching(/servidor do WhatsApp falhou/) });

    expect(isWhatsAppReady({ kind: "ready" })).toBe(true);
    expect(isWhatsAppReady({ kind: "network", message: "x" })).toBe(false);
  });
});

describe("envio", () => {
  it("devolve o texto de erro da função e nunca a frase em inglês", async () => {
    invoke.mockResolvedValueOnce({ data: null, error: httpError(502, { error: "Fora da janela de 24 horas." }) });
    await expect(sendWhatsAppText("5565999991111", "oi")).rejects.toThrow("Fora da janela de 24 horas.");

    invoke.mockResolvedValueOnce({ data: null, error: httpError(500) });
    await expect(sendWhatsAppText("5565999991111", "oi")).rejects.not.toThrow(/non-2xx/);

    invoke.mockResolvedValueOnce({ data: { ok: true, wamid: "wamid.1" }, error: null });
    await expect(sendWhatsAppText("5565999991111", "oi")).resolves.toEqual({ wamid: "wamid.1" });
  });
});

describe("Evolution API como WhatsApp escolhido", () => {
  const evo = (over: Record<string, unknown> = {}) => ({
    data: { ok: true, configured: { url: true, key: true, instance: true, webhookSecret: true }, state: "open", ...over },
    error: null,
  });

  it("diagnóstico: pronto só com os segredos e o número conectado; o painel da Meta continua olhando a Meta", async () => {
    provider = "EVOLUTION";

    invoke.mockResolvedValueOnce(evo());
    expect(await checkWhatsApp()).toEqual({ kind: "ready" });
    expect(invoke.mock.calls[0][0]).toBe("evolution-send");

    invoke.mockResolvedValueOnce(evo({ configured: { url: true, key: false, instance: true, webhookSecret: true } }));
    expect(await checkWhatsApp()).toEqual({ kind: "missing_secrets", missing: ["EVOLUTION_API_KEY"] });

    invoke.mockResolvedValueOnce(evo({ state: "close" }));
    expect(await checkWhatsApp()).toMatchObject({ kind: "error", message: expect.stringMatching(/desconectado.*QR Code/i) });

    invoke.mockResolvedValueOnce(evo({ state: null, error: "A Evolution API recusou a chave (apikey)." }));
    expect(await checkWhatsApp()).toEqual({ kind: "error", message: "A Evolution API recusou a chave (apikey)." });

    invoke.mockResolvedValueOnce({ data: null, error: httpError(404) });
    expect(await checkWhatsApp()).toMatchObject({ kind: "not_installed", message: expect.stringMatching(/evolution-send não está instalada/) });

    invoke.mockResolvedValueOnce({ data: { ok: true, configured: { token: true, phoneNumberId: true } }, error: null });
    expect(await checkWhatsApp("META")).toEqual({ kind: "ready" });
    expect(invoke.mock.calls.at(-1)![0]).toBe("whatsapp-send");
  });

  it("envio vai pela função da Evolution e devolve o ID da mensagem", async () => {
    provider = "EVOLUTION";

    invoke.mockResolvedValueOnce({ data: { ok: true, id: "3EB0X" }, error: null });
    await expect(sendWhatsAppText("5565999991111", "oi")).resolves.toEqual({ wamid: "3EB0X" });
    expect(invoke).toHaveBeenCalledWith("evolution-send", { body: { action: "send", to: "5565999991111", text: "oi", delayMs: undefined } });

    invoke.mockResolvedValueOnce({ data: { ok: false, error: "Este número pediu para não ser contatado." }, error: null });
    await expect(sendWhatsAppText("5565999991111", "oi")).rejects.toThrow("Este número pediu para não ser contatado.");
  });
});
