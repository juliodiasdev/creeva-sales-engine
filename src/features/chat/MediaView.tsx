import { useEffect, useRef, useState } from "react";
import { Contact as ContactIcon, FileText, Image, MapPin, Mic, Sticker, Video } from "lucide-react";

import { errorMessage } from "../../lib/format";

import { RichText } from "./RichText";
import type { Media, Message } from "./chat.types";
import { fetchMedia } from "./server.client";

const LABEL: Record<Media, string> = {
  audio: "Áudio",
  image: "Foto",
  video: "Vídeo",
  document: "Documento",
  sticker: "Figurinha",
  location: "Localização",
  contact: "Contato",
  other: "Arquivo",
};

const ICON = { audio: Mic, image: Image, video: Video, document: FileText, sticker: Sticker, location: MapPin, contact: ContactIcon, other: FileText };
const ACTION: Partial<Record<Media, string>> = { audio: "Ouvir", image: "Ver", video: "Ver", sticker: "Ver", document: "Baixar" };

interface Loaded {
  url: string;
  name: string;
}

/** Arquivos já baixados nesta sessão: trocar de conversa não baixa de novo. */
const cache = new Map<number, Loaded>();

export function MediaView({ message }: { message: Message }) {
  const media = message.media!;
  const [file, setFile] = useState<Loaded | null>(cache.get(message.id) ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(true);
  const Icon = ICON[media];
  const caption = message.body !== LABEL[media] ? message.body : "";

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
    };
  }, []);

  async function load() {
    setBusy(true);
    setError("");

    try {
      const data = await fetchMedia(message.id);
      const bytes = Uint8Array.from(atob(data.base64), (c) => c.charCodeAt(0));
      const loaded = { url: URL.createObjectURL(new Blob([bytes], { type: data.mimetype })), name: data.fileName ?? (caption || LABEL[media]) };

      cache.set(message.id, loaded);

      if (media === "document") save(loaded);
      if (mounted.current) setFile(loaded);
    } catch (err) {
      if (mounted.current) setError(errorMessage(err, "Não foi possível abrir o arquivo."));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  const visual = file && media !== "document";

  return (
    <div className="media">
      {visual && (media === "image" || media === "sticker") && <img src={file.url} alt={caption || LABEL[media]} />}
      {visual && media === "video" && <video src={file.url} controls />}
      {visual && media === "audio" && <audio src={file.url} controls />}

      {!visual && (
        <div className="media-card">
          <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
          <span>{media === "document" && caption ? caption : LABEL[media]}</span>
          {ACTION[media] && (
            <button type="button" className="button small" disabled={busy} onClick={() => (file ? save(file) : void load())}>
              {busy ? "Abrindo…" : ACTION[media]}
            </button>
          )}
        </div>
      )}

      {caption && media !== "document" && <RichText text={caption} />}
      {error && <p className="error-text" role="alert">{error}</p>}
    </div>
  );
}

function save(file: Loaded) {
  const a = document.createElement("a");

  a.href = file.url;
  a.download = file.name;
  a.click();
}
