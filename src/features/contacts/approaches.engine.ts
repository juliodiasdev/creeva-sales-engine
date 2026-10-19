import type { ServiceKey } from "../services/services.service";
import type { ServiceMatch } from "../services/offers.engine";
import type { SignalType } from "../signals/signals.engine";
import type { ChannelKind } from "./channels.engine";

export type ApproachChannel =
  | "WHATSAPP"
  | "INSTAGRAM"
  | "EMAIL"
  | "PHONE"
  | "LINKEDIN";

export interface Approach {
  channel: ApproachChannel;
  service_key: ServiceKey | null;
  angle: string;
  message: string;
  evidence_used: SignalType[];
}

export const APPROACH_CHANNELS: ApproachChannel[] = [
  "WHATSAPP",
  "INSTAGRAM",
  "EMAIL",
  "PHONE",
  "LINKEDIN",
];

/** Observação em linguagem natural por sinal (só quando há evidência). */
const OBSERVATION: Partial<Record<SignalType, string>> = {
  NO_WEBSITE: "não encontrei um site da empresa",
  BROKEN_LINK: "o site da empresa não abriu quando tentei acessar",
  NO_HTTPS: "o site abre sem o cadeado de segurança (HTTPS)",
  NO_MOBILE_SIGNAL: "o site pode não estar bem adaptado ao celular",
  OUTDATED_COPYRIGHT: "o rodapé do site mostra um ano de copyright antigo",
  // Leitura automática da página inicial: dizemos o que apareceu nela, não que a empresa "não tem".
  WEAK_CONVERSION_PATH: "na página inicial do site não apareceu um caminho claro até o contato ou o agendamento",
  NO_CLEAR_CTA: "na página inicial do site não apareceu um botão claro de agendamento ou orçamento",
  NO_FORM: "na página inicial do site não apareceu um formulário de contato",
  NO_WHATSAPP: "na página inicial do site não apareceu um link de WhatsApp",
  NO_BANNERS: "não encontrei banners ou artes de divulgação no Instagram de vocês",
  OLD_BANNERS: "as artes de divulgação do Instagram de vocês parecem ter ficado para trás",
  WEAK_SITE_BANNER: "o banner principal do site de vocês poderia comunicar melhor a oferta",
  DATED_SITE: "o site parece ter ficado com o visual de alguns anos atrás",
  LEGACY_CODE: "o site parece usar uma estrutura técnica antiga",
  SLOW_SITE: "o teste do Google indicou que o site demora para carregar no celular",
  WEAK_SOCIAL_PROFILE: "o perfil de vocês no Instagram ou no WhatsApp poderia passar mais profissionalismo",
};

const OFFER: Record<ServiceKey, { angle: string; pitch: string }> = {
  LANDING_PAGE: {
    angle: "Captar mais contatos com uma página focada em conversão",
    pitch: "criamos páginas objetivas que transformam visitas em contatos e apoiam campanhas",
  },
  SITE_LOJA: {
    angle: "Presença digital profissional (site ou loja virtual)",
    pitch: "fazemos sites e lojas virtuais rápidos, seguros e preparados para vender",
  },
  SOFTWARE_APP: {
    angle: "Software ou aplicativo sob medida para a operação",
    pitch: "desenvolvemos softwares e aplicativos sob medida para o jeito que a sua empresa trabalha",
  },
  SISTEMA_AUTOMACAO: {
    angle: "Sistema/automação para reduzir tarefas manuais",
    pitch: "montamos sistemas e automações que tiram do braço tarefas repetitivas (agenda, cobrança, atendimento, relatórios)",
  },
  SUPORTE: {
    angle: "Suporte contínuo para manter tudo atualizado",
    pitch: "cuidamos de ajustes, atualizações e acompanhamento depois da entrega",
  },
  DESIGN_SOCIAL: {
    angle: "Banners e redes sociais com cara de empresa profissional",
    pitch: "criamos banners, artes e a identidade visual do Instagram e do WhatsApp Business para a sua empresa passar a imagem que ela merece",
  },
};

function observationFor(match: ServiceMatch | undefined): {
  text: string | null;
  used: SignalType[];
} {
  if (!match) return { text: null, used: [] };

  for (const signal of match.signals) {
    const text = OBSERVATION[signal];

    if (text) return { text, used: [signal] };
  }

  return { text: null, used: [] };
}

export interface ApproachInput {
  companyName: string;
  segment: string | null;
  matches: ServiceMatch[];
  availableChannels: ChannelKind[];
  agency: string;
  seller: string;
}

/**
 * Abordagens por canal geradas por TEMPLATE (sem IA). Só cita uma
 * observação quando existe sinal com evidência; caso contrário a
 * mensagem é neutra. O usuário revisa antes de enviar.
 */
export function buildTemplateApproaches(input: ApproachInput): Approach[] {
  const top = input.matches[0];
  const offer = top ? OFFER[top.key] : null;
  const { text: observation, used } = observationFor(top);

  const sender = input.seller
    ? `${input.seller}, da ${input.agency}`
    : `da ${input.agency}`;

  const hook = observation
    ? `Dei uma olhada na presença digital da ${input.companyName} e ${observation}.`
    : `Estou entrando em contato com a ${input.companyName} para me apresentar.`;

  const pitch = offer
    ? `Na ${input.agency}, ${offer.pitch}.`
    : `Na ${input.agency}, desenvolvemos soluções digitais sob medida para empresas.`;

  const angle = offer?.angle ?? "Apresentação geral das soluções digitais";

  const base = (greeting: string, closing: string) =>
    [greeting, "", hook, pitch, "", closing].join("\n");

  const has = (k: ChannelKind) => input.availableChannels.includes(k);
  const out: Approach[] = [];

  const push = (channel: ApproachChannel, message: string) =>
    out.push({
      channel,
      service_key: top?.key ?? null,
      angle,
      message,
      evidence_used: used,
    });

  if (has("WHATSAPP")) {
    push(
      "WHATSAPP",
      base(
        `Olá! Tudo bem? Aqui é ${sender}.`,
        "Posso te mostrar rapidamente como isso poderia funcionar para vocês?",
      ),
    );
  }

  if (has("INSTAGRAM")) {
    push(
      "INSTAGRAM",
      base(
        "Olá! Tudo bem?",
        "Se fizer sentido, te explico em poucas linhas por aqui. 🙂",
      ),
    );
  }

  if (has("EMAIL")) {
    push(
      "EMAIL",
      base(
        input.seller
          ? `Olá, tudo bem? Meu nome é ${input.seller} e escrevo em nome da ${input.agency}.`
          : `Olá, tudo bem? Escrevo em nome da ${input.agency}.`,
        "Se houver interesse, posso agendar uma conversa de 15 minutos. Fico à disposição.",
      ),
    );
  }

  if (has("PHONE")) {
    push(
      "PHONE",
      [
        `Roteiro de ligação — ${input.companyName}`,
        `1. Apresentação: "Olá, aqui é ${sender}."`,
        `2. Motivo: ${observation ? `"Fiz uma checagem rápida e ${observation}."` : '"Queria me apresentar e entender como vocês captam clientes hoje."'}`,
        `3. Oferta: "${pitch}"`,
        '4. Pergunta: "Quem cuida disso por aí? Posso enviar mais detalhes pelo WhatsApp?"',
      ].join("\n"),
    );
  }

  if (has("LINKEDIN")) {
    push(
      "LINKEDIN",
      base(
        `Olá! Gostaria de me conectar com a ${input.companyName}.`,
        "Podemos trocar uma ideia rápida?",
      ),
    );
  }

  return out;
}
