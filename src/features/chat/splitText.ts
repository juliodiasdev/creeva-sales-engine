export interface TextPart {
  kind: "text" | "link" | "bold" | "italic" | "strike";
  text: string;
}

const TOKEN =
  /(https?:\/\/[^\s<>]+[^\s<>.,;:!?)\]'"])|(?<![\p{L}\p{N}])(?:\*([^\s*](?:[^*\n]*[^\s*])?)\*|_([^\s_](?:[^_\n]*[^\s_])?)_|~([^\s~](?:[^~\n]*[^\s~])?)~)(?![\p{L}\p{N}])/gu;

export function splitRichText(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let end = 0;

  for (const m of text.matchAll(TOKEN)) {
    if (m.index > end) parts.push({ kind: "text", text: text.slice(end, m.index) });

    if (m[1]) parts.push({ kind: "link", text: m[1] });
    else if (m[2]) parts.push({ kind: "bold", text: m[2] });
    else if (m[3]) parts.push({ kind: "italic", text: m[3] });
    else parts.push({ kind: "strike", text: m[4] });

    end = m.index + m[0].length;
  }

  if (end < text.length) parts.push({ kind: "text", text: text.slice(end) });

  return parts;
}
