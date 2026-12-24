import { applicationDefault } from 'firebase-admin/app';
import { HttpsError } from 'firebase-functions/v2/https';

const GCP_PROJECT_ID = 'paradiddle-studio';

// =====================================================================
// 1) URL / Link Detection (blocks raw, bare-domain, IP, & obfuscated URLs)
// =====================================================================

const PROTOCOL_OR_WWW_RE =
  /(?:https?:\/\/|ftp:\/\/|mailto:|javascript:|data:|www\.[a-z0-9-]+)/i;

const BARE_DOMAIN_RE =
  /\b[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\s*(?:\.|\[\.\]|\(\.\)|\s+ponto\s+|\s+dot\s+)\s*(?:com(?:\.br)?|net(?:\.br)?|org(?:\.br)?|gov(?:\.br)?|edu(?:\.br)?|io|gg|tv|me|xyz|app|dev|co|site|online|shop|store|link|ly|tk|cc|ru|uk|pt|es|info|biz|club|vip|live|pro|ai|to|be|br)\b/i;

const SHORTENER_OR_SOCIAL_HANDLE_LINK_RE =
  /\b(?:bit\s*\.\s*ly|tinyurl|t\s*\.\s*me|wa\s*\.\s*me|discord\s*\.\s*gg|youtu\s*\.\s*be|linktr\s*\.\s*ee|onlyfans|xvideos|pornhub|xnxx|redtube|chaturbate|xhamster)\b/i;

const IPV4_RE = /\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{2,5})?\b/;

export function containsDisallowedLink(raw: string): boolean {
  if (!raw) return false;
  return (
    PROTOCOL_OR_WWW_RE.test(raw) ||
    BARE_DOMAIN_RE.test(raw) ||
    SHORTENER_OR_SOCIAL_HANDLE_LINK_RE.test(raw) ||
    IPV4_RE.test(raw)
  );
}

// =====================================================================
// 2) Bilingual Profanity, Hate Speech & Sexual/CSAM Guardrails (PT-BR & EN)
// =====================================================================

// Word-bounded terms (matched AFTER accent stripping + leetspeak normalization + repeat collapsing)
// Carefully curated to avoid false positives on normal rock/music words (e.g. bass, classic, cocktail, acustico).
const BLOCKED_WORDS_PT_EN: ReadonlySet<string> = new Set([
  // --- Português (PT-BR) ---
  'porra', 'pora', 'caralho', 'karalho', 'krl', 'krlh', 'crlh',
  'buceta', 'buseta', 'boceta', 'xoxota', 'xereca', 'xana', 'ppk',
  'piroca', 'piroka', 'pica', 'pika', 'rola', 'pauzudo', 'cacete', 'kct', 'kacete',
  'cu', 'cuzao', 'cuzinho', 'arrombado', 'arrombada', 'foda', 'fodase', 'foder', 'fuder',
  'fudido', 'fudida', 'fodido', 'fodida', 'fodendo', 'fudendo', 'fodeu', 'fudeu',
  'puta', 'puto', 'putaria', 'putinha', 'putao', 'prostituta', 'vagabunda', 'vagabundo',
  'piranha', 'vadia', 'safada', 'safado', 'biscate', 'rapariga', 'quenga', 'corno', 'corna',
  'merda', 'bosta', 'desgraca', 'desgracado', 'desgracada', 'otario', 'otaria', 'babaca',
  'imbecil', 'idiota', 'retardado', 'retardada', 'mongoloide', 'escroto', 'escrota',
  'fdp', 'vsf', 'vtnc', 'tnc', 'pnc', 'pqp', 'kct',
  'boquete', 'punheta', 'siririca', 'gozar', 'gozada', 'gozando', 'ejacular', 'transar',
  'suruba', 'orgia', 'gangbang', 'pornografia', 'porno', 'hentai', 'nude', 'nudes',
  'estupro', 'estuprador', 'estuprar', 'pedofilia', 'pedofilo', 'pedofila', 'zoofilia',
  'necrofilia', 'incesto', 'nazista', 'nazismo', 'hitler', 'suastica',
  'viado', 'veado', 'viadinho', 'bicha', 'bichona', 'sapatao', 'traveco', 'crioulo', 'crioula',
  // --- English (EN) ---
  'fuck', 'fucker', 'fucking', 'fucked', 'fucks', 'motherfucker', 'motherfucking', 'mofo', 'wtf', 'stfu',
  'shit', 'shitty', 'bullshit', 'dipshit', 'horseshit', 'shitting',
  'bitch', 'bitches', 'bitching', 'sonofabitch',
  'cunt', 'cunts', 'twat', 'dick', 'dickhead', 'cock', 'cocksucker', 'pussy', 'pussies',
  'asshole', 'arsehole', 'dumbass', 'jackass', 'bastard', 'whore', 'slut', 'skank', 'hoe', 'thot',
  'wanker', 'bollocks', 'prick', 'douchebag', 'jizz', 'cum', 'cumming', 'cumshot', 'semen',
  'blowjob', 'handjob', 'rimjob', 'footjob', 'deepthroat', 'dildo', 'vibrator', 'fleshlight',
  'porn', 'porno', 'pornography', 'pornhub', 'xvideos', 'xnxx', 'onlyfans', 'nsfw', 'milf',
  'anal', 'bukkake', 'bdsm', 'fetish', 'stripper', 'camgirl', 'escort',
  'rape', 'rapist', 'raping', 'molest', 'molester', 'incest',
  'pedophile', 'pedophilia', 'paedophile', 'pedo', 'paedo', 'csam', 'loli', 'lolicon', 'shota', 'shotacon',
  'nigger', 'niggers', 'nigga', 'niggas', 'faggot', 'faggots', 'fag', 'fags', 'dyke',
  'kike', 'spic', 'wetback', 'chink', 'gook', 'tranny', 'retard', 'retarded', 'nazi', 'nazis',
]);

// Multi-word blocked phrases (normalized, space-separated)
const BLOCKED_PHRASES: readonly string[] = [
  'filho da puta', 'filha da puta', 'filhos da puta',
  'vai tomar no cu', 'tomar no cu', 'vai se foder', 'vai se fuder',
  'pau no cu', 'vai pra puta', 'casa do caralho', 'ir pro caralho',
  'chupa meu pau', 'chupar rola', 'chupar pica', 'dar o cu', 'comer o cu',
  'sexo explicito', 'video porno', 'pack de pezinho', 'packzinho',
  'child porn', 'child pornography', 'underage sex', 'teen porn', 'cp link',
  'suck my dick', 'suck my cock', 'eat my ass', 'go fuck yourself', 'son of a bitch',
  'kill yourself', 'kys', 'se mata', 'vai se matar',
];

// Severe terms matched even inside obfuscated/glued strings (zero tolerance, zero normal-word collisions)
const SEVERE_SUBSTRINGS: readonly string[] = [
  'pedofil', 'pedophil', 'paedophil', 'childporn', 'csam', 'lolicon', 'shotacon',
  'estupr', 'pornhub', 'xvideos', 'onlyfans', 'motherfuck', 'cocksuck',
  'nigger', 'faggot', 'arrombado', 'arrombada', 'caralho', 'buceta', 'xoxota',
];

function stripAccentsLower(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function decodeLeetspeak(input: string): string {
  return input
    .replace(/0/g, 'o')
    .replace(/[1!|]/g, 'i')
    .replace(/3/g, 'e')
    .replace(/[4@]/g, 'a')
    .replace(/[5$]/g, 's')
    .replace(/7/g, 't')
    .replace(/8/g, 'b');
}

function collapseRepeats(word: string, maxRun: number): string {
  const re = new RegExp(`([a-z])\\1{${maxRun},}`, 'g');
  return word.replace(re, '$1'.repeat(maxRun));
}

export function containsProfanityOrAbuse(raw: string): boolean {
  if (!raw || !raw.trim()) return false;

  const base = stripAccentsLower(raw);
  const leet = decodeLeetspeak(base);

  // 1) Tokenized word check (prevents false positives like "classic" -> "ass", "bass" -> "ass", "acustico" -> "cu")
  const tokens = leet
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  for (const tok of tokens) {
    const c2 = collapseRepeats(tok, 2);
    const c1 = collapseRepeats(tok, 1);
    if (BLOCKED_WORDS_PT_EN.has(tok) || BLOCKED_WORDS_PT_EN.has(c2) || BLOCKED_WORDS_PT_EN.has(c1)) {
      return true;
    }
  }

  // 2) Multi-word phrase check
  const joinedSpaces = tokens.map((t) => collapseRepeats(t, 2)).join(' ');
  const joinedSpacesC1 = tokens.map((t) => collapseRepeats(t, 1)).join(' ');
  for (const phrase of BLOCKED_PHRASES) {
    if (joinedSpaces.includes(phrase) || joinedSpacesC1.includes(phrase)) {
      return true;
    }
  }

  // 3) Separator-evasion check: catch single-letter spaced/dotted evasions like "p.o.r.r.a", "f u c k", "p-u-t-a"
  // Reconstruct runs of isolated 1-char tokens (length >= 3)
  let run = '';
  const flushRun = (): boolean => {
    if (run.length >= 3) {
      const c2 = collapseRepeats(run, 2);
      const c1 = collapseRepeats(run, 1);
      if (BLOCKED_WORDS_PT_EN.has(run) || BLOCKED_WORDS_PT_EN.has(c2) || BLOCKED_WORDS_PT_EN.has(c1)) {
        return true;
      }
    }
    run = '';
    return false;
  };
  for (const tok of tokens) {
    if (tok.length === 1) {
      run += tok;
    } else {
      if (flushRun()) return true;
    }
  }
  if (flushRun()) return true;

  // 4) Severe glued substring check (CSAM / hate slurs / porn sites / explicit PT slurs)
  const compact = collapseRepeats(leet.replace(/[^a-z]/g, ''), 2);
  for (const sub of SEVERE_SUBSTRINGS) {
    if (compact.includes(sub)) {
      return true;
    }
  }

  return false;
}

/**
 * Enforces both link/URL blocking AND bilingual (PT-BR / EN) profanity/abuse moderation.
 * Throws HttpsError('invalid-argument') with a clear PT-BR explanation on violation.
 */
export function assertCleanCommunityText(
  value: string,
  fieldLabel: string,
  options: { allowLinks?: boolean } = {},
): void {
  if (!value || !value.trim()) return;

  if (!options.allowLinks && containsDisallowedLink(value)) {
    throw new HttpsError(
      'invalid-argument',
      `O campo "${fieldLabel}" não pode conter links, sites ou URLs.`,
      { code: 'MODERATION_LINK_BLOCKED', field: fieldLabel },
    );
  }

  if (containsProfanityOrAbuse(value)) {
    throw new HttpsError(
      'invalid-argument',
      `O campo "${fieldLabel}" contém palavras de baixo calão ou conteúdo impróprio não permitido pela comunidade.`,
      { code: 'MODERATION_PROFANITY_BLOCKED', field: fieldLabel },
    );
  }
}

// =====================================================================
// 3) Cover Image Safety Analysis via Google Cloud Vision SafeSearch + Labels
// =====================================================================

type VisionLikelihood =
  | 'UNKNOWN'
  | 'VERY_UNLIKELY'
  | 'UNLIKELY'
  | 'POSSIBLE'
  | 'LIKELY'
  | 'VERY_LIKELY';

interface VisionSafeSearchAnnotation {
  adult?: VisionLikelihood;
  spoof?: VisionLikelihood;
  medical?: VisionLikelihood;
  violence?: VisionLikelihood;
  racy?: VisionLikelihood;
}

interface VisionLabelAnnotation {
  description?: string;
  score?: number;
}

interface VisionAnnotateResponse {
  responses?: Array<{
    safeSearchAnnotation?: VisionSafeSearchAnnotation;
    labelAnnotations?: VisionLabelAnnotation[];
    error?: { code?: number; message?: string };
  }>;
}

const MINOR_LABELS = new Set([
  'child', 'toddler', 'infant', 'baby', 'kid', 'children', 'boy', 'girl',
  'schoolgirl', 'schoolboy', 'youth', 'preschooler',
]);

const SUGGESTIVE_OR_EXPLICIT_LABELS = new Set([
  'lingerie', 'underwear', 'undergarment', 'bikini', 'swimwear', 'bra', 'brassiere',
  'briefs', 'panties', 'thong', 'erotica', 'nudity', 'naked', 'nude', 'pornography',
  'fetish', 'bdsm', 'cleavage', 'boudoir', 'stripper', 'chest', 'barechested',
]);

const HARD_EXPLICIT_LABELS = new Set([
  'lingerie', 'erotica', 'nudity', 'naked', 'pornography', 'fetish', 'bdsm', 'panties', 'thong',
]);

let cachedCred: ReturnType<typeof applicationDefault> | null = null;

async function getGcpAccessToken(): Promise<string> {
  if (!cachedCred) {
    cachedCred = applicationDefault();
  }
  const tok = await cachedCred.getAccessToken();
  if (!tok?.access_token) {
    throw new Error('Failed to obtain GCP access token for Cloud Vision');
  }
  return tok.access_token;
}

/**
 * Inspects a cover image (`data:image/...;base64,...` or `https://...`) using
 * Google Cloud Vision API (`SAFE_SEARCH_DETECTION` + `LABEL_DETECTION`).
 *
 * Strictly FAIL-CLOSED: blocks explicit sexual/adult imagery, suggestive/racy imagery,
 * graphic violence, and minor-exploitation risk signals BEFORE allowing publication.
 */
export async function moderateCoverImage(coverDataUrl: string): Promise<void> {
  if (!coverDataUrl || !coverDataUrl.trim()) return;

  let imagePayload: Record<string, unknown>;
  if (coverDataUrl.startsWith('data:image/')) {
    const commaIdx = coverDataUrl.indexOf(',');
    if (commaIdx === -1) {
      throw new HttpsError('invalid-argument', 'Imagem de capa inválida.');
    }
    const base64Content = coverDataUrl.slice(commaIdx + 1);
    imagePayload = { content: base64Content };
  } else if (coverDataUrl.startsWith('https://')) {
    imagePayload = { source: { imageUri: coverDataUrl } };
  } else {
    throw new HttpsError('invalid-argument', 'Formato de imagem de capa não suportado.');
  }

  let data: VisionAnnotateResponse;
  try {
    const accessToken = await getGcpAccessToken();
    const resp = await fetch('https://vision.googleapis.com/v1/images:annotate', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'x-goog-user-project': GCP_PROJECT_ID,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        requests: [
          {
            image: imagePayload,
            features: [
              { type: 'SAFE_SEARCH_DETECTION' },
              { type: 'LABEL_DETECTION', maxResults: 15 },
            ],
          },
        ],
      }),
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`Vision API HTTP ${resp.status}: ${errText.slice(0, 200)}`);
    }
    data = (await resp.json()) as VisionAnnotateResponse;
  } catch (err) {
    // FAIL-CLOSED: never allow unverified images to bypass moderation
    console.error('[moderation] Cloud Vision verification error:', err);
    throw new HttpsError(
      'failed-precondition',
      'Não foi possível concluir a análise de segurança da imagem de capa. Tente novamente ou use a capa automática.',
      { code: 'MODERATION_VISION_UNAVAILABLE' },
    );
  }

  const first = data.responses?.[0];
  if (!first || first.error) {
    throw new HttpsError(
      'invalid-argument',
      'Não foi possível validar a imagem de capa enviada. Escolha outra imagem PNG ou JPEG.',
      { code: 'MODERATION_IMAGE_UNREADABLE' },
    );
  }

  const ss = first.safeSearchAnnotation || {};
  const labels = (first.labelAnnotations || [])
    .filter((l) => typeof l.description === 'string' && (l.score ?? 0) >= 0.62)
    .map((l) => ({ name: String(l.description).toLowerCase().trim(), score: Number(l.score ?? 0) }));

  // 1) Zero tolerance on Adult / Explicit Sexual content
  if (ss.adult === 'POSSIBLE' || ss.adult === 'LIKELY' || ss.adult === 'VERY_LIKELY') {
    throw new HttpsError(
      'invalid-argument',
      'Imagem de capa bloqueada: conteúdo sexual ou adulto não é permitido na comunidade.',
      { code: 'MODERATION_IMAGE_ADULT' },
    );
  }

  // 2) Strict block on Racy / Provocative Sexual imagery
  if (ss.racy === 'LIKELY' || ss.racy === 'VERY_LIKELY') {
    throw new HttpsError(
      'invalid-argument',
      'Imagem de capa bloqueada: conteúdo sugestivo ou sexualmente explícito não é permitido.',
      { code: 'MODERATION_IMAGE_RACY' },
    );
  }

  // 3) Strict block on Violence / Gore / Graphic Medical
  if (ss.violence === 'LIKELY' || ss.violence === 'VERY_LIKELY' || ss.medical === 'VERY_LIKELY') {
    throw new HttpsError(
      'invalid-argument',
      'Imagem de capa bloqueada: conteúdo violento ou gráfico não é permitido.',
      { code: 'MODERATION_IMAGE_VIOLENCE' },
    );
  }

  // 4) Extra CSAM / Minor Protection Cross-Check
  const hasMinorSignal = labels.some((l) => MINOR_LABELS.has(l.name));
  const hasSuggestiveSignal = labels.some((l) => SUGGESTIVE_OR_EXPLICIT_LABELS.has(l.name));
  if (hasMinorSignal && (ss.racy === 'POSSIBLE' || hasSuggestiveSignal)) {
    throw new HttpsError(
      'invalid-argument',
      'Imagem de capa bloqueada pela política de proteção infantil e conteúdo sensível.',
      { code: 'MODERATION_IMAGE_MINOR_SAFETY' },
    );
  }

  // 5) Direct high-confidence explicit NSFW label block
  if (labels.some((l) => HARD_EXPLICIT_LABELS.has(l.name) && l.score >= 0.72)) {
    throw new HttpsError(
      'invalid-argument',
      'Imagem de capa bloqueada: conteúdo impróprio detectado na análise automática.',
      { code: 'MODERATION_IMAGE_EXPLICIT_LABEL' },
    );
  }
}
