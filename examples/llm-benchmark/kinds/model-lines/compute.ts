export default function compute(data: { value?: unknown }) {
  const raw = typeof data.value === 'string' ? data.value : '';
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
}