import { describe, expect, it } from "vitest";

import { connectionProblem } from "./connection";

const url = "https://abcd.supabase.co";
const jwt = (claims: object) =>
  `h.${btoa(JSON.stringify(claims)).replace(/=+$/, "")}.s`;

describe("connectionProblem", () => {
  it("aceita as chaves públicas do projeto", () => {
    expect(connectionProblem(url, jwt({ role: "anon", ref: "abcd" }))).toBeNull();
    expect(connectionProblem(url, "sb_publishable_teste")).toBeNull();
  });

  it("recusa chaves secretas", () => {
    expect(
      connectionProblem(url, jwt({ role: "service_role", ref: "abcd" })),
    ).toMatch(/secreta/);
    expect(connectionProblem(url, "sb_secret_teste")).toMatch(/secreta/);
  });

  it("recusa chave de outro projeto", () => {
    expect(connectionProblem(url, jwt({ role: "anon", ref: "outro" }))).toMatch(
      /outro projeto/,
    );
  });

  it("recusa URL ou chave inválida ou vazia", () => {
    expect(connectionProblem("", "")).toMatch(/URL/);
    expect(connectionProblem(url, "")).toMatch(/anon/);
    expect(connectionProblem(url, "texto-qualquer")).toMatch(/anon/);
  });
});
