export const SYSTEM_PROMPT =
  "You are a generative search and answer engine. Answer the user's question directly and objectively in English, cover the mainstream options, and provide verifiable source URLs when mentioning specific products, tools or data. Do not invent sources.";

export interface GeoEngineLine {
  label: string;
  model: string;
}

// An engine line is either "display name|model ID" or just "model ID". The display name only labels report rows; the model ID is
// what the OpenAI-compatible endpoint receives.
export function parseEngineLine(raw: string): GeoEngineLine {
  const line = raw.trim();
  const bar = line.indexOf('|');
  if (bar < 0) return { label: line, model: line };
  return { label: line.slice(0, bar).trim(), model: line.slice(bar + 1).trim() };
}

export default function compute(_data: Record<string, unknown>, inputs: unknown[]): string {
  const engine = parseEngineLine(typeof inputs[0] === 'string' ? inputs[0] : '');
  const query = typeof inputs[1] === 'string' ? inputs[1].trim() : '';
  if (!engine.model) throw new Error('Engine line is missing a model ID');
  if (!query) throw new Error('Target query cannot be empty');
  return JSON.stringify({
    model: engine.model,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: query },
    ],
    temperature: 0,
    stream: false,
  });
}
