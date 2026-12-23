import type { NodeContentProps } from 'work-graph/ui';

// The report node's height comes from its kind manifest (`ui.height: "auto"`): NodeShell grows it with the number
// of connected answer evaluations so the variadic handles stay apart.
export default function GeoReportView({ value }: NodeContentProps) {
  const hasReport = typeof value === 'string' && value.length > 0;
  return (
    <div
      style={{
        display: 'flex',
        flex: 1,
        flexDirection: 'column',
        justifyContent: 'center',
        gap: '4px',
        fontSize: '12px',
        lineHeight: '1.55',
        color: 'var(--muted-foreground)',
      }}
    >
      <span style={{ color: 'var(--card-foreground)', fontWeight: 600 }}>
        {hasReport ? 'Report ready' : 'Waiting for engine evaluations'}
      </span>
      <span>
        {hasReport
          ? 'Open GEO Report Preview on the right to read the full HTML report.'
          : 'Summarizes 3 engines × 3 questions into one HTML report.'}
      </span>
    </div>
  );
}
