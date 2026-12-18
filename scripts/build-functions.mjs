// Gera as Edge Functions da Evolution API a partir do código do app (uma única fonte de verdade).
// Uso: npm run build:functions   (escreve em supabase/functions/<nome>/index.ts)
// Cada arquivo gerado é autossuficiente: cole no editor de Edge Functions do Supabase.
import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const FUNCTIONS = [
  {
    name: "evolution-webhook",
    entry: "scripts/functions/evolution-webhook.entry.ts",
    verifyJwt: false,
    note:
      "Recebe os eventos da Evolution API e roda o bot de respostas.\n" +
      "// Desligue \"Verify JWT\" (a Evolution não faz login; a proteção é o segredo EVOLUTION_WEBHOOK_SECRET).",
    secrets: ["EVOLUTION_WEBHOOK_SECRET", "EVOLUTION_API_URL", "EVOLUTION_API_KEY", "EVOLUTION_INSTANCE"],
  },
  {
    name: "evolution-send",
    entry: "scripts/functions/evolution-send.entry.ts",
    verifyJwt: true,
    note: "Envia mensagens e administra a Evolution API (conectar, webhook). Deixe \"Verify JWT\" LIGADO.",
    secrets: ["EVOLUTION_API_URL", "EVOLUTION_API_KEY", "EVOLUTION_INSTANCE", "EVOLUTION_WEBHOOK_SECRET"],
  },
];

/** Troca os módulos do app que só existem no navegador/Tauri pelos equivalentes do servidor. */
const serverShims = {
  name: "server-shims",
  setup(b) {
    const map = new Map([
      [path.join(root, "src/lib/supabase"), path.join(root, "scripts/functions/shims/supabase.ts")],
      [path.join(root, "src/lib/http"), path.join(root, "scripts/functions/shims/http.ts")],
    ]);

    b.onResolve({ filter: /^\.\.?\// }, (args) => {
      const abs = path.resolve(args.resolveDir, args.path).replace(/\.(ts|tsx)$/, "");

      return map.has(abs) ? { path: map.get(abs) } : undefined;
    });
  },
};

export function header(fn) {
  return [
    `// ${fn.note}`,
    "//",
    "// ARQUIVO GERADO por `npm run build:functions` a partir do código do app: não edite aqui.",
    "// Autossuficiente: cole no editor de Edge Functions do Supabase.",
    `// Segredos (Edge Functions → Secrets): ${fn.secrets.join(", ")}`,
    "// O Supabase já injeta SUPABASE_URL, SUPABASE_ANON_KEY e SUPABASE_SERVICE_ROLE_KEY.",
    "",
  ].join("\n");
}

export async function bundle(fn) {
  const result = await build({
    entryPoints: [path.join(root, fn.entry)],
    bundle: true,
    write: false,
    format: "esm",
    platform: "neutral",
    target: "esnext",
    treeShaking: true,
    legalComments: "none",
    logLevel: "silent",
    external: ["npm:*"],
    plugins: [serverShims],
    metafile: true,
  });

  return { code: header(fn) + result.outputFiles[0].text, inputs: Object.keys(result.metafile.inputs) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const fn of FUNCTIONS) {
    const { code, inputs } = await bundle(fn);
    const out = path.join(root, "supabase/functions", fn.name, "index.ts");

    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, code);

    const third = inputs.filter((i) => i.includes("node_modules"));

    console.log(`${fn.name}: ${(code.length / 1024).toFixed(0)} KB, ${inputs.length} módulos` + (third.length ? ` (de terceiros: ${third.length})` : ""));
  }
}
