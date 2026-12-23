import type { ComponentType } from 'react';
import type { NodeProps } from '@xyflow/react';

// `httpRequest` uses the built-in system component shared across all projects.
export const NODE_COMPONENTS: Record<string, ComponentType<NodeProps>> = {};
