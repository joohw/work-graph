interface GeoProfile {
  brand: string;
  domain: string;
  competitors: string[];
}

interface Evaluation {
  brand: string;
  domain: string;
  engine: string;
  model: string;
  query: string;
  mentioned: boolean;
  cited: boolean;
  brandHits: number;
  domainHits: number;
  competitors: string[];
  citations: {
    own: number;
    total: number;
    externalDomains: string[];
  };
  excerpt: string;
}

const URL_RE = /https?:\/\/[^\s<>"'`)\]}]+/gi;
const TRAILING_PUNCTUATION_RE = /[.,;:!?，。；：！？、）】》]+$/;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function countTerm(haystack: string, term: string): number {
  const needle = term.trim();
  if (!needle) return 0;
  // ASCII product names should match as whole words so "Make" does not match inside "makeover". Non-ASCII terms
  // (for example Chinese brand names) have no word delimiters and use plain substring counting.
  if (/^[\x20-\x7e]+$/.test(needle) && /[a-z0-9]/i.test(needle)) {
    const pattern = new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(needle)}(?![A-Za-z0-9])`, 'gi');
    return (haystack.match(pattern) ?? []).length;
  }
  const lowerHaystack = haystack.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  let count = 0;
  let index = 0;
  while ((index = lowerHaystack.indexOf(lowerNeedle, index)) >= 0) {
    count += 1;
    index += lowerNeedle.length;
  }
  return count;
}

export function parseEngineLine(raw: string): { label: string; model: string } {
  const line = raw.trim();
  const bar = line.indexOf('|');
  if (bar < 0) return { label: line, model: line };
  return { label: line.slice(0, bar).trim(), model: line.slice(bar + 1).trim() };
}

function parseProfile(raw: string): GeoProfile {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error('Brand profile is not valid JSON');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Brand profile must be an object');
  const record = value as Record<string, unknown>;
  return {
    brand: typeof record.brand === 'string' ? record.brand.trim() : '',
    domain: typeof record.domain === 'string' ? record.domain.trim().toLowerCase().replace(/^www\./, '') : '',
    competitors: Array.isArray(record.competitors)
      ? record.competitors.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map((item) => item.trim())
      : [],
  };
}

function textOfContent(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
          return (part as { text: string }).text;
        }
        return '';
      })
      .join('\n');
  }
  return '';
}

function urlsInExtra(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const urls: string[] = [];
  for (const item of value) {
    if (typeof item === 'string') {
      urls.push(...(item.match(URL_RE) ?? []));
    } else if (item && typeof item === 'object') {
      const record = item as Record<string, unknown>;
      const url = typeof record.url === 'string' ? record.url : typeof record.link === 'string' ? record.link : '';
      if (url) urls.push(url);
    }
  }
  return urls;
}

// Accepts an OpenAI-compatible chat completion (string or content-part array), a few common answer shapes, or plain
// text. Extra citations arrays are read when a gateway returns them.
export function responseContent(raw: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return raw;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return raw;
  const record = parsed as Record<string, unknown>;
  const choices = Array.isArray(record.choices) ? record.choices : [];
  const choice = choices[0] && typeof choices[0] === 'object' ? (choices[0] as Record<string, unknown>) : undefined;
  const message = choice?.message && typeof choice.message === 'object' ? (choice.message as Record<string, unknown>) : undefined;
  const content = textOfContent(message?.content ?? choice?.text ?? record.output_text ?? record.content ?? record.answer);
  const extra = [
    ...urlsInExtra(record.citations),
    ...urlsInExtra(record.sources),
    ...urlsInExtra(message?.citations),
    ...urlsInExtra(choice?.citations),
  ];
  return extra.length > 0 ? `${content}\n${extra.join('\n')}` : content;
}

function urlsIn(content: string): string[] {
  const found = (content.match(URL_RE) ?? []).map((url) => url.replace(TRAILING_PUNCTUATION_RE, '')).filter(Boolean);
  return [...new Set(found)];
}

function hostOf(raw: string): string {
  try {
    return new URL(raw).hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  } catch {
    return '';
  }
}

export default function compute(_data: Record<string, unknown>, inputs: unknown[]): string {
  const engine = parseEngineLine(typeof inputs[0] === 'string' ? inputs[0] : '');
  const query = typeof inputs[1] === 'string' ? inputs[1].trim() : '';
  const response = typeof inputs[2] === 'string' ? inputs[2] : '';
  const profile = parseProfile(typeof inputs[3] === 'string' ? inputs[3] : '');
  const content = responseContent(response);

  const urls = urlsIn(content);
  const own = urls.filter((url) => {
    const host = hostOf(url);
    return host !== '' && profile.domain !== '' && (host === profile.domain || host.endsWith(`.${profile.domain}`));
  });
  const externalDomains: string[] = [];
  for (const url of urls) {
    const host = hostOf(url);
    if (!host || host === profile.domain || host.endsWith(`.${profile.domain}`)) continue;
    if (!externalDomains.includes(host)) externalDomains.push(host);
  }
  const brandHits = countTerm(content, profile.brand);
  const domainHits = countTerm(content, profile.domain);
  const competitors = profile.competitors.filter((competitor) => countTerm(content, competitor) > 0);
  const evaluation: Evaluation = {
    brand: profile.brand,
    domain: profile.domain,
    engine: engine.label,
    model: engine.model,
    query,
    mentioned: brandHits > 0 || domainHits > 0,
    cited: own.length > 0,
    brandHits,
    domainHits,
    competitors,
    citations: { own: own.length, total: urls.length, externalDomains },
    excerpt: content.replace(/\s+/g, ' ').trim().slice(0, 280),
  };
  return JSON.stringify(evaluation);
}
