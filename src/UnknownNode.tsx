import { useContext } from 'react';
import { type NodeProps } from '@xyflow/react';
import { CalcContext } from './calc/context';
import { NodeError, RunningBadge } from './calc/CalcNodes';
import { useI18n } from './i18n';

// A node whose kind this project does not have, e.g. a use case's node in a folder that is not that use case.
// It keeps its data in the file and computes nothing; the run reports it as an unknown kind.
export function UnknownNode({ id, type }: NodeProps) {
  const { running } = useContext(CalcContext);
  const { t } = useI18n();
  const isRunning = running.has(id);
  return (
    <div className={`calc-node calc-unknown${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <span className="calc-title">
        {t('calc.unknownNode')}
        <RunningBadge running={isRunning} />
      </span>
      <output className="calc-output">{type}</output>
      <NodeError id={id} />
    </div>
  );
}
