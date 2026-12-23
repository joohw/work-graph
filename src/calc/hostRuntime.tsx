import * as React from 'react';
import { Component, type ComponentType, type ReactNode } from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import * as ReactDOM from 'react-dom';
import * as xyflow from '@xyflow/react';
import type { NodeProps } from '@xyflow/react';
import { displayValue, formatElapsed, formatNumber, trimFloat } from './calc';
import { CalcContext } from './context';
import { InputHandles, NodeElapsed, NodeError, RunningBadge } from './NodeChrome';
import { NodeSelect } from './NodeSelect';
import { NodeShell, withNodeShell, type NodeContentProps } from './NodeShell';
import { PixelArt, PixelIcon } from './PixelIcon';
import { PortHandle } from './PortHandle';
import { translate, useI18n } from '../i18n';

declare global {
  // Host runtime shared with dynamically compiled view.tsx modules so React hooks and React Flow handles share one instance.
  // eslint-disable-next-line no-var
  var __WG_HOST__:
    | {
        React: typeof React;
        jsxRuntime: typeof jsxRuntime;
        ReactDOM: typeof ReactDOM;
        xyflow: typeof xyflow;
        ui: Record<string, unknown>;
      }
    | undefined;
}

export function installHostRuntime(): void {
  if (globalThis.__WG_HOST__) return;
  globalThis.__WG_HOST__ = {
    React,
    jsxRuntime,
    ReactDOM,
    xyflow,
    ui: {
      CalcContext,
      NodeShell,
      withNodeShell,
      PortHandle,
      NodeSelect,
      PixelArt,
      PixelIcon,
      RunningBadge,
      NodeElapsed,
      NodeError,
      InputHandles,
      displayValue,
      trimFloat,
      formatElapsed,
      formatNumber,
    },
  };
}

class ViewRenderBoundaryImpl extends Component<
  { children: ReactNode; formatError: (message: string) => string },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return <div className="calc-json-error">{this.props.formatError(this.state.error.message)}</div>;
    }
    return this.props.children;
  }
}

function ViewRenderBoundary({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  return (
    <ViewRenderBoundaryImpl formatError={(message) => t('calc.viewRenderFailed', { message })}>
      {children}
    </ViewRenderBoundaryImpl>
  );
}

function viewErrorComponent(message: string): ComponentType<NodeProps> {
  return function BrokenKindView({ id, type, data }: NodeProps) {
    return (
      <NodeShell id={id} type={type} data={(data ?? {}) as Record<string, unknown>}>
        <div className="calc-json-error">{message}</div>
      </NodeShell>
    );
  };
}

export async function loadKindViewComponent(type: string, viewUrl: string): Promise<ComponentType<NodeProps>> {
  installHostRuntime();
  try {
    const mod = (await import(/* @vite-ignore */ viewUrl)) as {
      default?: ComponentType<NodeContentProps> | ComponentType<NodeProps>;
      rawShell?: boolean;
    };
    const View = mod.default;
    if (typeof View !== 'function') {
      return viewErrorComponent(translate('calc.viewNoDefaultExport', { type }));
    }
    if (mod.rawShell) {
      const Raw = View as ComponentType<NodeProps>;
      return function SafeRawView(props: NodeProps) {
        return (
          <ViewRenderBoundary>
            <Raw {...props} />
          </ViewRenderBoundary>
        );
      };
    }
    const Content = View as ComponentType<NodeContentProps>;
    return withNodeShell(function SafeContentView(props: NodeContentProps) {
      return (
        <ViewRenderBoundary>
          <Content {...props} />
        </ViewRenderBoundary>
      );
    });
  } catch (err) {
    let message = err instanceof Error ? err.message : String(err);
    try {
      const res = await fetch(viewUrl);
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
        if (body && typeof body.error === 'string') message = body.error;
      }
    } catch {
      // Keep the original dynamic import failure message.
    }
    return viewErrorComponent(translate('calc.viewLoadFailed', { message }));
  }
}
