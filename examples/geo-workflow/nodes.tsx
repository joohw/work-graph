import type { ComponentType } from 'react';
import type { NodeProps } from '@xyflow/react';

// `httpRequest` uses the built-in system component; dynamic analysis kinds compile their own view.tsx packages.
export const NODE_COMPONENTS: Record<string, ComponentType<NodeProps>> = {};
