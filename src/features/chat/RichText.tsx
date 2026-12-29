import { Fragment } from "react";

import { openExternal } from "../../lib/opener";

import { splitRichText } from "./splitText";

/** Texto do WhatsApp: links, *negrito*, _itálico_ e ~riscado~. */
export function RichText({ text }: { text: string }) {
  return (
    <p className="text">
      {splitRichText(text).map((part, i) => {
        switch (part.kind) {
          case "link":
            return (
              <a key={i} href={part.text} onClick={(e) => { e.preventDefault(); void openExternal(part.text); }}>
                {part.text}
              </a>
            );
          case "bold": return <strong key={i}>{part.text}</strong>;
          case "italic": return <em key={i}>{part.text}</em>;
          case "strike": return <s key={i}>{part.text}</s>;
          default: return <Fragment key={i}>{part.text}</Fragment>;
        }
      })}
    </p>
  );
}
