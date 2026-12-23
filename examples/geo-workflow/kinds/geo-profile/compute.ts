interface GeoProfile {
  brand: string;
  domain: string;
  competitors: string[];
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

// Accepts a bare host, a full URL, or a host with a port/path. The rest of the workflow compares registrable hosts
// without a leading www, so a user can paste whatever form they copied from a browser.
export function normalizeDomain(raw: string): string {
  let value = raw.trim().toLowerCase();
  value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  value = value.split(/[/?#]/, 1)[0] ?? '';
  value = value.replace(/:\d+$/, '');
  value = value.replace(/^www\./, '');
  return value.replace(/\.$/, '');
}

export default function compute(_data: Record<string, unknown>, inputs: unknown[]): string {
  const brand = text(inputs[0]);
  const domain = normalizeDomain(text(inputs[1]));
  const seen = new Set<string>();
  const competitors = text(inputs[2])
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => {
      if (!line) return false;
      const key = line.toLowerCase();
      if (key === brand.toLowerCase() || normalizeDomain(line) === domain) return false;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  const profile: GeoProfile = { brand, domain, competitors };
  return JSON.stringify(profile);
}
