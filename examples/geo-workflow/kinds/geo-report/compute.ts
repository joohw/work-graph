interface Cell {
  brand: string;
  domain: string;
  engine: string;
  model: string;
  query: string;
  mentioned: boolean;
  cited: boolean;
  competitors: string[];
  externalDomains: string[];
  excerpt: string;
}

interface Group {
  key: string;
  cells: Cell[];
}

const STYLES = `
<style>
.geo-report{--geo-ink:#172033;--geo-muted:#5c6b82;--geo-line:#dce4ef;--geo-card:#ffffff;--geo-good:#0f8a67;--geo-warn:#c46a16;--geo-bad:#b83b4a;--geo-accent:#3158d6;box-sizing:border-box;max-width:1120px;margin:0 auto;padding:28px;border-radius:0;background:#f3f6fb;color:var(--geo-ink);font-family:"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;font-size:14px;line-height:1.6}
.geo-report *{box-sizing:border-box}
.geo-report .geo-hero{padding:4px 4px 20px}
.geo-report .geo-eyebrow{margin:0 0 6px;color:var(--geo-accent);font-size:11px;font-weight:700;letter-spacing:.14em}
.geo-report h2{margin:0;font-size:30px;line-height:1.25;letter-spacing:-.02em}
.geo-report .geo-lede{margin:10px 0 0;color:var(--geo-muted)}
.geo-report .geo-lede strong{color:var(--geo-ink)}
.geo-report .geo-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin-bottom:18px}
.geo-report .geo-kpi{display:flex;flex-direction:column;gap:2px;padding:18px 18px 16px;border:1px solid var(--geo-line);border-radius:14px;background:var(--geo-card)}
.geo-report .geo-kpi-label{color:var(--geo-muted);font-size:12px;font-weight:600}
.geo-report .geo-kpi-value{font-size:30px;font-weight:750;line-height:1.25;letter-spacing:-.03em;color:var(--geo-accent)}
.geo-report .geo-kpi-sub{color:var(--geo-muted);font-size:11px}
.geo-report .geo-grid{display:grid;grid-template-columns:minmax(0,1.08fr) minmax(0,.92fr);gap:16px;margin-bottom:16px}
.geo-report .geo-card{padding:20px;border:1px solid var(--geo-line);border-radius:14px;background:var(--geo-card)}
.geo-report .geo-card h3{margin:0 0 4px;font-size:16px;line-height:1.4}
.geo-report .geo-card .geo-hint{margin:0 0 14px;color:var(--geo-muted);font-size:12px}
.geo-report table{width:100%;border-collapse:collapse;font-size:13px}
.geo-report th{padding:8px 10px;border-bottom:1px solid var(--geo-line);color:var(--geo-muted);font-size:11px;font-weight:700;text-align:left;white-space:nowrap}
.geo-report td{padding:10px 10px;border-bottom:1px solid #edf1f7;vertical-align:top}
.geo-report tbody tr:last-child td{border-bottom:0}
.geo-report td.geo-num,.geo-report th.geo-num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.geo-report .geo-strong{font-weight:650}
.geo-report .geo-muted{color:var(--geo-muted)}
.geo-report .geo-bar-row{display:grid;grid-template-columns:minmax(90px,150px) 1fr 36px;align-items:center;gap:10px;padding:5px 0}
.geo-report .geo-bar-name{font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.geo-report .geo-bar-name em{margin-left:4px;color:var(--geo-accent);font-size:10px;font-style:normal;font-weight:700}
.geo-report .geo-bar-track{height:8px;border-radius:99px;background:#e8eef7;overflow:hidden}
.geo-report .geo-bar-track span{display:block;height:100%;border-radius:99px;background:#a9b7d0}
.geo-report .geo-bar-brand .geo-bar-track span{background:linear-gradient(90deg,#3158d6,#5e8cff)}
.geo-report .geo-bar-brand .geo-bar-name{font-weight:700}
.geo-report .geo-bar-count{text-align:right;color:var(--geo-muted);font-size:12px;font-variant-numeric:tabular-nums}
.geo-report .geo-chips{display:flex;flex-wrap:wrap;gap:8px}
.geo-report .geo-chip{padding:5px 10px;border:1px solid var(--geo-line);border-radius:99px;background:#f8faff;font-size:12px}
.geo-report .geo-chip b{color:var(--geo-accent);font-weight:700}
.geo-report .geo-actions{margin:0;padding-left:22px}
.geo-report .geo-actions li{padding:5px 0 5px 4px}
.geo-report .geo-actions li::marker{color:var(--geo-accent);font-weight:700}
.geo-report .geo-badge{display:inline-block;margin:0 4px 3px 0;padding:1px 7px;border-radius:99px;font-size:11px;font-weight:650;white-space:nowrap}
.geo-report .geo-yes{background:#e5f6ef;color:var(--geo-good)}
.geo-report .geo-no{background:#fdecef;color:var(--geo-bad)}
.geo-report .geo-wait{background:#fff3e3;color:var(--geo-warn)}
.geo-report .geo-samples{margin-bottom:16px}
.geo-report .geo-samples summary{cursor:pointer;color:var(--geo-accent);font-size:13px;font-weight:650}
.geo-report .geo-samples .geo-sample-wrap{margin-top:12px;overflow-x:auto}
.geo-report .geo-sample-excerpt{max-width:420px;color:var(--geo-muted);font-size:12px}
.geo-report .geo-foot{padding:2px 4px 0;color:var(--geo-muted);font-size:11px}
.geo-report .geo-foot strong{color:var(--geo-ink)}
@media (max-width:820px){.geo-report{padding:18px}.geo-report .geo-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}.geo-report .geo-grid{grid-template-columns:1fr}}
</style>`;

function esc(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (character) => {
    const map: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return map[character] ?? character;
  });
}

function parseCells(inputs: unknown[]): Cell[] {
  const cells: Cell[] = [];
  for (let index = 0; index < inputs.length; index += 1) {
    const input = inputs[index];
    if (typeof input !== 'string' || input.trim() === '') continue;
    let value: unknown;
    try {
      value = JSON.parse(input);
    } catch {
      throw new Error(`GEO evaluation result ${index + 1} is not valid JSON`);
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`GEO evaluation result ${index + 1} must be an object`);
    }
    const record = value as Record<string, unknown>;
    const engine = typeof record.engine === 'string' ? record.engine.trim() : '';
    const query = typeof record.query === 'string' ? record.query.trim() : '';
    if (!engine || !query) throw new Error(`GEO evaluation result ${index + 1} is missing engine or query`);
    const citations = record.citations && typeof record.citations === 'object' ? (record.citations as Record<string, unknown>) : {};
    cells.push({
      brand: typeof record.brand === 'string' ? record.brand.trim() : '',
      domain: typeof record.domain === 'string' ? record.domain.trim() : '',
      engine,
      model: typeof record.model === 'string' ? record.model.trim() : '',
      query,
      mentioned: record.mentioned === true,
      cited: record.cited === true,
      competitors: Array.isArray(record.competitors)
        ? [...new Set(record.competitors.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map((item) => item.trim()))]
        : [],
      externalDomains: Array.isArray(citations.externalDomains)
        ? [...new Set(citations.externalDomains.filter((item): item is string => typeof item === 'string' && item.trim() !== ''))]
        : [],
      excerpt: typeof record.excerpt === 'string' ? record.excerpt : '',
    });
  }
  if (cells.length === 0) throw new Error('No GEO evaluation results to summarize');
  return cells;
}

function groupBy(cells: Cell[], pick: (cell: Cell) => string): Group[] {
  const groups = new Map<string, Cell[]>();
  for (const cell of cells) {
    const key = pick(cell);
    groups.set(key, [...(groups.get(key) ?? []), cell]);
  }
  return [...groups].map(([key, grouped]) => ({ key, cells: grouped }));
}

function percentage(part: number, total: number): number {
  return total > 0 ? (part / total) * 100 : 0;
}

function visibility(cells: Cell[]): number {
  if (cells.length === 0) return 0;
  return cells.reduce((sum, cell) => sum + (cell.mentioned ? 70 : 0) + (cell.cited ? 30 : 0), 0) / cells.length;
}

function fmtRate(part: number, total: number): string {
  return `${percentage(part, total).toFixed(1)}%`;
}

function kpi(metric: string, label: string, value: string, sub: string): string {
  return `<div class="geo-kpi"><span class="geo-kpi-label">${esc(label)}</span><span class="geo-kpi-value" data-metric="${esc(metric)}">${esc(value)}</span><span class="geo-kpi-sub">${esc(sub)}</span></div>`;
}

export default function compute(_data: Record<string, unknown>, inputs: unknown[]): string {
  const cells = parseCells(inputs);
  const total = cells.length;
  const mentionedCount = cells.filter((cell) => cell.mentioned).length;
  const citedCount = cells.filter((cell) => cell.cited).length;
  const mentionRate = percentage(mentionedCount, total);
  const citationRate = percentage(citedCount, total);
  const visibilityIndex = visibility(cells);
  const brand = cells.find((cell) => cell.brand !== '')?.brand ?? 'Unnamed brand';
  const domain = cells.find((cell) => cell.domain !== '')?.domain ?? 'No domain provided';

  const engineGroups = groupBy(cells, (cell) => cell.engine);
  const queryGroups = groupBy(cells, (cell) => cell.query);

  const competitorCounts = new Map<string, number>();
  for (const cell of cells) {
    for (const competitor of cell.competitors) {
      competitorCounts.set(competitor, (competitorCounts.get(competitor) ?? 0) + 1);
    }
  }
  const competitorRows = [...competitorCounts]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const brandCount = mentionedCount;
  const presenceTotal = brandCount + competitorRows.reduce((sum, row) => sum + row.count, 0);
  const voiceShare = percentage(brandCount, presenceTotal);

  const domainCounts = new Map<string, number>();
  for (const cell of cells) {
    for (const external of cell.externalDomains) {
      domainCounts.set(external, (domainCounts.get(external) ?? 0) + 1);
    }
  }
  const topDomains = [...domainCounts]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, 6);

  const engineRows = engineGroups
    .map((group) => ({
      engine: group.key,
      count: group.cells.length,
      mentionRate: percentage(group.cells.filter((cell) => cell.mentioned).length, group.cells.length),
      citationRate: percentage(group.cells.filter((cell) => cell.cited).length, group.cells.length),
      index: visibility(group.cells),
    }));
  const queryRows = queryGroups
    .map((group) => ({
      query: group.key,
      count: group.cells.length,
      mentionRate: percentage(group.cells.filter((cell) => cell.mentioned).length, group.cells.length),
      citationRate: percentage(group.cells.filter((cell) => cell.cited).length, group.cells.length),
      index: visibility(group.cells),
      missed: engineGroups
        .filter((engine) => !engine.cells.some((cell) => cell.query === group.key && cell.mentioned))
        .map((engine) => engine.key),
    }));

  const engineHtml = engineRows
    .map(
      (row) =>
        `<tr><td class="geo-strong">${esc(row.engine)}</td><td class="geo-num">${row.count}</td><td class="geo-num">${row.mentionRate.toFixed(1)}%</td><td class="geo-num">${row.citationRate.toFixed(1)}%</td><td class="geo-num geo-strong">${row.index.toFixed(1)}</td></tr>`,
    )
    .join('');
  const queryHtml = queryRows
    .map((row) => {
      const missed = row.missed.length === 0 ? '<span class="geo-muted">—</span>' : row.missed.map((name) => esc(name)).join(', ');
      return `<tr><td>${esc(row.query)}</td><td class="geo-num">${row.mentionRate.toFixed(1)}%</td><td class="geo-num">${row.citationRate.toFixed(1)}%</td><td class="geo-num geo-strong">${row.index.toFixed(1)}</td><td class="geo-muted">${missed}</td></tr>`;
    })
    .join('');

  const voiceRows = [{ name: brand, count: brandCount, brand: true }, ...competitorRows.map((row) => ({ ...row, brand: false }))];
  const maxPresence = Math.max(1, ...voiceRows.map((row) => row.count));
  const voiceHtml = voiceRows
    .map(
      (row) =>
        `<div class="geo-bar-row${row.brand ? ' geo-bar-brand' : ''}"><span class="geo-bar-name" title="${esc(row.name)}">${esc(row.name)}${row.brand ? '<em>This brand</em>' : ''}</span><span class="geo-bar-track"><span style="width:${((row.count / maxPresence) * 100).toFixed(1)}%"></span></span><span class="geo-bar-count">${row.count}</span></div>`,
    )
    .join('');

  const externalHtml =
    topDomains.length > 0
      ? `<div class="geo-chips">${topDomains.map((item) => `<span class="geo-chip">${esc(item.name)} <b>×${item.count}</b></span>`).join('')}</div><p class="geo-hint" style="margin:12px 0 0">Non-owned domains that appear in answer sources, counted by how many answers cite them.</p>`
      : '<p class="geo-muted">No external citation links appeared in this round of answers.</p>';

  const recommendations: string[] = [];
  const weakQueries = queryRows.filter((row) => row.index < 50).sort((a, b) => a.index - b.index || a.query.localeCompare(b.query));
  if (weakQueries.length > 0) {
    recommendations.push(
      `Improve low-visibility questions: ${weakQueries.slice(0, 3).map((row) => `"${esc(row.query)}"`).join(', ')} have a visibility index below 50. Create answer-first pages for each question: lead with the conclusion, then add comparison tables, steps and an FAQ, and mention the brand name and domain naturally in the answer.`,
    );
  }
  const mentionedNotCited = cells.filter((cell) => cell.mentioned && !cell.cited).length;
  if (mentionedNotCited > 0) {
    recommendations.push(
      `Turn mentions into citations: ${mentionedNotCited} answers mention the brand but do not link to the owned domain. Add verifiable data, definitions, steps and clear attribution to key pages, along with clear heading hierarchy and FAQ / Article structured data.`,
    );
  }
  if (topDomains.length > 0) {
    recommendations.push(
      `Work with highly cited sources: the most frequent external citations are ${topDomains.slice(0, 3).map((item) => `<strong>${esc(item.name)}</strong>`).join(', ')}. First check whether the brand information on those sources is accurate, then prioritize getting listed on similar highly cited pages.`,
    );
  }
  if (competitorRows.length > 0 && competitorRows[0].count > 0) {
    recommendations.push(
      `Benchmark against the most visible competitor "${esc(competitorRows[0].name)}": it is mentioned in ${competitorRows[0].count}/${total} answer samples. Map the scenarios where it gets recommended, add comparison and alternative pages, and help third-party reviews describe what sets you apart.`,
    );
  }
  if (citationRate < mentionRate) {
    recommendations.push(
      `Raise the citation rate: the current mention rate of ${mentionRate.toFixed(1)}% is higher than the citation rate of ${citationRate.toFixed(1)}%. Add original data, methodology, expert attribution and update dates to core pages to increase the chance of being cited by generative engines.`,
    );
  }
  if (recommendations.length === 0) {
    recommendations.push(
      'Brand mentions and citations perform well in this sample. Keep content fresh and continue monitoring by question.',
    );
  }
  const actionsHtml = recommendations.map((item) => `<li>${item}</li>`).join('');

  const samplesHtml = cells
    .map(
      (cell) =>
        `<tr><td class="geo-strong">${esc(cell.engine)}</td><td>${esc(cell.query)}</td><td><span class="geo-badge ${cell.mentioned ? 'geo-yes' : 'geo-no'}">${cell.mentioned ? 'Mentioned' : 'Not mentioned'}</span><span class="geo-badge ${cell.cited ? 'geo-yes' : 'geo-no'}">${cell.cited ? 'Cited' : 'Not cited'}</span></td><td class="geo-sample-excerpt">${esc(cell.excerpt)}</td></tr>`,
    )
    .join('');

  const engineCount = engineRows.length;
  const queryCount = queryRows.length;
  const voiceValue = presenceTotal > 0 ? `${voiceShare.toFixed(1)}%` : '—';
  const voiceSub = presenceTotal > 0 ? `Brand ${brandCount} / all entities ${presenceTotal}` : 'No entities appeared';

  return `${STYLES}
<article class="geo-report">
  <header class="geo-hero">
    <p class="geo-eyebrow">GEO · GENERATIVE ENGINE OPTIMIZATION</p>
    <h2>GEO Visibility Audit</h2>
    <p class="geo-lede">Brand <strong>${esc(brand)}</strong> · Domain <strong>${esc(domain)}</strong> · ${queryCount} questions × ${engineCount} engines = ${total} answers</p>
  </header>
  <section class="geo-kpis" aria-label="Key metrics">
    ${kpi('visibility-index', 'GEO visibility index', visibilityIndex.toFixed(1), 'Mention 70 points + citation 30 points')}
    ${kpi('mention-rate', 'Brand mention rate', `${mentionRate.toFixed(1)}%`, `${mentionedCount}/${total} answers`)}
    ${kpi('citation-rate', 'Owned-domain citation rate', `${citationRate.toFixed(1)}%`, `${citedCount}/${total} answers`)}
    ${kpi('voice-share', 'Competitor share of voice', voiceValue, voiceSub)}
  </section>
  <section class="geo-grid">
    <div class="geo-card">
      <h3>By engine</h3>
      <p class="geo-hint">One sample answer per engine; checks whether the brand appears and whether it links to the owned domain.</p>
      <table>
        <thead><tr><th>Engine</th><th class="geo-num">Samples</th><th class="geo-num">Mention rate</th><th class="geo-num">Citation rate</th><th class="geo-num">Visibility</th></tr></thead>
        <tbody>${engineHtml}</tbody>
      </table>
    </div>
    <div class="geo-card">
      <h3>Entity share of voice (deduplicated by answer)</h3>
      <p class="geo-hint">How many answer samples mention the brand and each competitor.</p>
      ${voiceHtml}
    </div>
  </section>
  <section class="geo-card" style="margin-bottom:16px">
    <h3>By question</h3>
    <p class="geo-hint">Prioritize content for the lowest-visibility questions; engines not mentioned are those that did not recommend the brand in this round.</p>
    <div style="overflow-x:auto">
      <table>
        <thead><tr><th>Target query</th><th class="geo-num">Mention rate</th><th class="geo-num">Citation rate</th><th class="geo-num">Visibility</th><th>Engines not mentioning</th></tr></thead>
        <tbody>${queryHtml}</tbody>
      </table>
    </div>
  </section>
  <section class="geo-grid">
    <div class="geo-card">
      <h3>${topDomains.length > 0 ? `Cited sources Top ${topDomains.length}` : 'Cited sources'}</h3>
      <p class="geo-hint">External websites cited by generative engines in their answers.</p>
      ${externalHtml}
    </div>
    <div class="geo-card">
      <h3>Priority actions</h3>
      <p class="geo-hint">Generated from the gaps in this round's sample; start with the two highest-impact items.</p>
      <ol class="geo-actions">${actionsHtml}</ol>
    </div>
  </section>
  <details class="geo-card geo-samples">
    <summary>View ${total} answer samples and verdicts</summary>
    <div class="geo-sample-wrap">
      <table>
        <thead><tr><th>Engine</th><th>Question</th><th>Verdict</th><th>Answer excerpt</th></tr></thead>
        <tbody>${samplesHtml}</tbody>
      </table>
    </div>
  </details>
  <footer class="geo-foot">
    <p><strong>Method:</strong> GEO visibility index = the average of "70 points for mentioning the brand + 30 points for citing the owned domain" per answer (0–100). Competitor share of voice = answers mentioning the brand ÷ all brand and competitor mentions. Mentions and citations are judged by lexical matching and URL domains in the answers.</p>
    <p><strong>Limits:</strong> These results reflect only this round's questions, model and answer samples, not full search-engine coverage or rankings. Before a real campaign, expand the sample using the target engine's search/answer API and review the results manually.</p>
  </footer>
</article>`;
}
