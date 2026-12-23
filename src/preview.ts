export type PreviewFormat = 'markdown' | 'text' | 'html';

export const PREVIEW_FORMATS: readonly PreviewFormat[] = ['markdown', 'text', 'html'];

export function isPreviewFormat(value: unknown): value is PreviewFormat {
  return value === 'markdown' || value === 'text' || value === 'html';
}

// A preview whose connected text is a full http(s) URL loads that page instead. The URL is loaded inside an isolated
// frame, with enough permissions for a normal page to render.
export const URL_PREVIEW_SANDBOX = 'allow-scripts allow-forms allow-popups';

export function previewUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeUrl(url: string): string {
  const decoded = url.replace(/&amp;/g, '&');
  return /^(https?:|mailto:)/i.test(decoded) ? url : '#';
}

function inline(source: string): string {
  const codes: string[] = [];
  let text = escapeHtml(source).replace(/`([^`]+)`/g, (_match, code: string) => {
    const index = codes.push(`<code>${code}</code>`) - 1;
    return `\u0000${index}\u0000`;
  });
  text = text.replace(
    /\[([^\]]+)\]\(([^)\s]+)\)/g,
    (_match, label: string, url: string) => `<a href="${safeUrl(url)}" target="_blank" rel="noreferrer noopener">${label}</a>`,
  );
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  text = text.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  return text.replace(/\u0000(\d+)\u0000/g, (_match, index: string) => codes[Number(index)] ?? '');
}

function isTableDivider(line: string): boolean {
  return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
}

function splitTableRow(line: string): string[] {
  let text = line.trim();
  if (text.startsWith('|')) text = text.slice(1);
  if (text.endsWith('|')) text = text.slice(0, -1);
  return text.split('|').map((cell) => cell.trim());
}

const BLOCK_START = /^(\s{0,3}(#{1,6})\s+|\s*```|\s*>|\s*[-*+]\s+|\s*\d+[.)]\s+)/;

// Small, dependency-free Markdown renderer for previewing text nodes: headings, paragraphs, lists, blockquotes,
// fenced code, tables, inline code, emphasis, links, and strikethrough. Raw HTML is escaped; links are restricted to
// http(s)/mailto. HTML mode is rendered inside a sandboxed iframe by PreviewNode.
export function markdownToHtml(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    const fence = /^\s*```(\S*)\s*$/.exec(line);
    if (fence) {
      const lang = fence[1] ? ` class="language-${escapeHtml(fence[1])}"` : '';
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        code.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      out.push(`<pre><code${lang}>${escapeHtml(code.join('\n'))}</code></pre>`);
      continue;
    }

    if (/^\s*$/.test(line)) {
      i += 1;
      continue;
    }

    const heading = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }

    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push('<hr>');
      i += 1;
      continue;
    }

    if (/^\s*>/.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) {
        quote.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      out.push(`<blockquote>${markdownToHtml(quote.join('\n'))}</blockquote>`);
      continue;
    }

    if (line.includes('|') && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      out.push(
        `<table><thead><tr>${headers.map((cell) => `<th>${inline(cell)}</th>`).join('')}</tr></thead><tbody>${rows
          .map((row) => `<tr>${row.map((cell) => `<td>${inline(cell)}</td>`).join('')}</tr>`)
          .join('')}</tbody></table>`,
      );
      continue;
    }

    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ''));
        i += 1;
      }
      out.push(`<ul>${items.map((item) => `<li>${inline(item)}</li>`).join('')}</ul>`);
      continue;
    }

    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+[.)]\s+/, ''));
        i += 1;
      }
      out.push(`<ol>${items.map((item) => `<li>${inline(item)}</li>`).join('')}</ol>`);
      continue;
    }

    const paragraph: string[] = [line];
    i += 1;
    while (i < lines.length && lines[i].trim() && !BLOCK_START.test(lines[i]) && !lines[i].includes('|')) {
      paragraph.push(lines[i]);
      i += 1;
    }
    out.push(`<p>${paragraph.map(inline).join('<br>')}</p>`);
  }
  return out.join('\n');
}

const PREVIEW_CSS = `
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: transparent; }
body {
  font-family: 'Outfit Variable', 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif;
  font-size: 13px;
  line-height: 1.55;
  color: #18181b;
  overflow-wrap: anywhere;
}
@media (prefers-color-scheme: dark) {
  body { color: #fafafa; }
  code, pre { background: rgba(255,255,255,0.08); }
  th { background: rgba(255,255,255,0.06); }
  th, td { border-color: rgba(255,255,255,0.18); }
  blockquote { color: #a1a1aa; border-left-color: #52525b; }
  a { color: #7cc4ff; }
}
body > :first-child { margin-top: 0; }
body > :last-child { margin-bottom: 0; }
h1, h2, h3, h4, h5, h6 { margin: 0.75em 0 0.35em; line-height: 1.25; }
h1 { font-size: 1.5em; }
h2 { font-size: 1.3em; }
h3 { font-size: 1.15em; }
p { margin: 0.45em 0; }
ul, ol { margin: 0.45em 0; padding-left: 1.4em; }
li { margin: 0.18em 0; }
code {
  padding: 1px 4px;
  border-radius: 4px;
  background: rgba(0,0,0,0.07);
  font-family: ui-monospace, 'Cascadia Code', Consolas, monospace;
  font-size: 0.92em;
}
pre {
  margin: 0.55em 0;
  padding: 8px 10px;
  border-radius: 6px;
  background: rgba(0,0,0,0.07);
  overflow: auto;
  white-space: pre-wrap;
}
pre code { padding: 0; background: transparent; }
blockquote {
  margin: 0.55em 0;
  padding-left: 10px;
  border-left: 3px solid #d4d4d8;
  color: #71717a;
}
blockquote > p { margin: 0.2em 0; }
table { width: 100%; margin: 0.55em 0; border-collapse: collapse; }
th, td { padding: 4px 6px; border: 1px solid #d4d4d8; text-align: left; vertical-align: top; }
th { background: rgba(0,0,0,0.05); font-weight: 600; }
hr { border: 0; border-top: 1px solid #d4d4d8; margin: 0.8em 0; }
a { color: #2563eb; text-decoration: underline; }
`;

export function previewDocumentHtml(text: string, format: Exclude<PreviewFormat, 'text'>): string {
  if (format === 'html' && /^\s*(?:<!doctype\s+html|<html[\s>])/i.test(text)) return text;
  const body = format === 'html' ? text : markdownToHtml(text);
  return `<!doctype html><html><head><meta charset="utf-8"><style>${PREVIEW_CSS}</style></head><body>${body}</body></html>`;
}
