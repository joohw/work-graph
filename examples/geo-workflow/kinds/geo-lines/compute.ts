interface LinesData {
  value?: unknown;
}

export default function compute(data: LinesData): string {
  return typeof data.value === 'string' ? data.value : '';
}
