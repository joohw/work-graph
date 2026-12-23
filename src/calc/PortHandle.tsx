import { useContext, useEffect } from 'react';
import * as Tooltip from '@radix-ui/react-tooltip';
import { Handle, useEdges, useNodes, useUpdateNodeInternals, type HandleProps } from '@xyflow/react';
import type { PortType } from '../../engine/types';
import { CalcContext } from './context';
import { buildPortHoverInfo } from './portPopover';

export interface PortHandleProps extends Omit<HandleProps, 'id'> {
  id?: string;
  nodeId: string;
  nodeType?: string;
  portLabel?: string;
  portKey?: string;
  portType?: PortType;
  className?: string;
  style?: React.CSSProperties;
  title?: string;
}

// Data port handle wrapped with a concise hover popover showing port type, connection, value, and errors.
export function PortHandle({
  id,
  nodeId,
  nodeType: _nodeType,
  portLabel,
  portKey,
  portType,
  type,
  position,
  ...rest
}: PortHandleProps) {
  const { kinds, values, errors } = useContext(CalcContext);
  const nodes = useNodes();
  const edges = useEdges();
  const updateNodeInternals = useUpdateNodeInternals();

  // Re-measure the node's handles whenever this handle mounts, unmounts, or changes id/position
  // (for example, when project kinds or interfaces finish loading and replace an UnknownNode).
  useEffect(() => {
    updateNodeInternals(nodeId);
    return () => updateNodeInternals(nodeId);
  }, [nodeId, id, type, position, updateNodeInternals]);

  const info = buildPortHoverInfo({
    nodeId,
    direction: type === 'source' ? 'out' : 'in',
    handleId: id,
    portLabel,
    portKey,
    portType,
    nodes,
    edges,
    kinds,
    values,
    errors,
  });

  return (
    <Tooltip.Root delayDuration={220} disableHoverableContent>
      <Tooltip.Trigger asChild>
        <Handle id={id} type={type} position={position} {...rest} />
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          className="port-popover"
          side={type === 'source' ? 'right' : 'left'}
          align="center"
          sideOffset={8}
          collisionPadding={12}
        >
          <div className="port-popover-head">
            <span className="port-popover-name">{info.portLabel}</span>
            <code className="port-popover-type">
              {info.directionText} {info.portType}
            </code>
          </div>
          <div className="port-popover-peer">
            {info.connected ? `${info.direction === 'in' ? '←' : '→'} ${info.peers.join('、')}` : '未连接'}
          </div>
          {info.value && (
            <div className="port-popover-section">
              <div className="port-popover-row">
                <span className="port-popover-label">值</span>
                <span className="port-popover-text">{info.value.summary}</span>
              </div>
              {info.value.detail && <pre className="port-popover-pre">{info.value.detail}</pre>}
            </div>
          )}
          {info.error !== undefined && (
            <div className="port-popover-section port-popover-error">
              <span className="port-popover-label">{info.direction === 'in' ? '上游错误' : '错误'}</span>
              <pre className="port-popover-pre">{info.error}</pre>
            </div>
          )}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
