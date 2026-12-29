import { describe, expect, it } from "vitest";

import { dayLabel, fold, initials, tagList } from "./display";
import { contactKey, formatPhone, parseTypedPhone } from "./phone";
import { splitRichText } from "./splitText";

describe("telefone", () => {
  it("o mesmo celular com e sem o 9 é um contato só; fixo e exterior não mudam", () => {
    expect(contactKey("556592250342")).toBe("5565992250342");
    expect(contactKey("5565992250342")).toBe("5565992250342");
    expect(contactKey("556533221100")).toBe("556533221100");
    expect(contactKey("351912345678")).toBe("351912345678");
    expect(contactKey("9988@lid")).toBe("9988@lid");
  });

  it("número digitado: completa o 55, aceita +país e recusa o que não é telefone", () => {
    expect(parseTypedPhone("(65) 99225-0342")).toBe("5565992250342");
    expect(parseTypedPhone("065 9225-0342")).toBe("5565992250342");
    expect(parseTypedPhone("+55 65 99225-0342")).toBe("5565992250342");
    expect(parseTypedPhone("+1 415 555 2671")).toBe("14155552671");
    expect(parseTypedPhone("99225-0342")).toBeNull();
    expect(parseTypedPhone("abc")).toBeNull();
  });

  it("mostra no formato brasileiro", () => {
    expect(formatPhone("5565992250342")).toBe("+55 (65) 99225-0342");
    expect(formatPhone("14155552671")).toBe("+14155552671");
    expect(formatPhone("9988@lid")).toMatch(/oculto/);
  });
});

describe("texto do WhatsApp", () => {
  it("separa links e formatação sem quebrar o texto comum", () => {
    expect(splitRichText("Oi *Ana*, veja https://x.com/a_b_c. Tchau")).toEqual([
      { kind: "text", text: "Oi " },
      { kind: "bold", text: "Ana" },
      { kind: "text", text: ", veja " },
      { kind: "link", text: "https://x.com/a_b_c" },
      { kind: "text", text: ". Tchau" },
    ]);
    expect(splitRichText("2*3*4 e nome_de_arquivo")).toEqual([{ kind: "text", text: "2*3*4 e nome_de_arquivo" }]);
  });
});

describe("exibição", () => {
  it("iniciais, etiquetas, busca e dia", () => {
    expect(initials("Ana Paula Souza")).toBe("AS");
    expect(initials("+55 (65) 99225-0342")).toBe("");
    expect(tagList(" vip, vip ,,novo")).toEqual(["vip", "novo"]);
    expect(fold("São José")).toBe("sao jose");

    const now = new Date(2026, 11, 28, 10);
    expect(dayLabel(new Date(2026, 11, 28, 0, 1).toISOString(), now)).toBe("Hoje");
    expect(dayLabel(new Date(2026, 11, 27, 23, 59).toISOString(), now)).toBe("Ontem");
    expect(dayLabel(new Date(2026, 10, 1).toISOString(), now)).toBe("01/11/2026");
  });
});
