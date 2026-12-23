import { useContext } from 'react';
import { Position, type NodeProps } from '@xyflow/react';
import { CalcContext } from './calc/context';
import { displayValue, PREVIEW, type PreviewData, type PreviewFormat } from './calc/calc';
import { NodeElapsed, NodeError, RunningBadge } from './calc/CalcNodes';
import { PixelIcon } from './calc/PixelIcon';
import { PortHandle } from './calc/PortHandle';
import { isPreviewFormat, previewDocumentHtml } from './preview';

// 预览: renders a text input as Markdown, plain text, or HTML. It is a sink node (no output handle) and uses a
// sandboxed iframe for Markdown/HTML so scripts and page styles stay isolated.
export function PreviewNode({ id, data }: NodeProps) {
  const { values, running, updateNode } = useContext(CalcContext);
  const d = data as Partial<PreviewData>;
  const format: PreviewFormat = isPreviewFormat(d.format) ? d.format : 'markdown';
  const raw = values[id];
  const text = raw === undefined ? undefined : typeof raw === 'string' ? raw : displayValue(raw);
  const isRunning = running.has(id);

  return (
    <div className={`calc-node preview-node${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <PortHandle
        nodeId={id}
        nodeType={PREVIEW}
        id="in"
        type="target"
        position={Position.Left}
        portLabel="in"
        portType="text"
      />
      <div className="preview-head">
        <span className="calc-title">
          <PixelIcon kind={PREVIEW} />
          {d.label ?? '预览'}
        </span>
        <RunningBadge running={isRunning} />
        <NodeElapsed id={id} />
        <select
          className="nodrag calc-input preview-format"
          aria-label="预览格式"
          value={format}
          onChange={(event) => updateNode(id, { format: event.target.value })}
        >
          <option value="markdown">Markdown</option>
          <option value="text">纯文本</option>
          <option value="html">HTML</option>
        </select>
      </div>
      {text === undefined || text === '' ? (
        <div className="preview-empty">{text === '' ? '（空）' : '连接文本节点后显示预览'}</div>
      ) : format === 'text' ? (
        <pre className="preview-text">{text}</pre>
      ) : (
        <iframe
          className="preview-frame"
          title={`${d.label ?? '预览'}内容`}
          sandbox=""
          srcDoc={previewDocumentHtml(text, format)}
        />
      )}
      <NodeError id={id} />
    </div>
  );
}
