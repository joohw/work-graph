export const SYSTEM_PROMPT =
  '你是一个生成式搜索与回答引擎。请用简体中文直接、客观地回答用户问题，覆盖主流的可选方案，并在提到具体产品、工具或数据时给出可核验的来源 URL，不要编造来源。';

export interface GeoEngineLine {
  label: string;
  model: string;
}

// An engine line is either "显示名|模型ID" or just "模型ID". The display name only labels report rows; the model ID is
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
  if (!engine.model) throw new Error('引擎行缺少模型 ID');
  if (!query) throw new Error('目标问题不能为空');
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
