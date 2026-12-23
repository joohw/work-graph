export interface McpResourceEntry {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
  text: string;
}

export const MCP_INSTRUCTIONS = [
  'work-graph MCP 提供项目编排、自定义节点热加载（kind.create/update/test）与图运行调试能力。',
  '1. 读取项目状态优先调用 project.state、secrets.list、graph.open、kind.list、runs.list。',
  '2. 编写或修改自定义 kind（kind.json / compute.ts / view.tsx / tests.json）前，请先调用 kind.guide 或读取资源 work-graph://docs/kind-authoring 获取宿主白名单、React 组件 props 与 manifest 完整契约。',
  '3. 调试下游节点时，优先使用 run.node（可传 fromRunId: "latest" 复用上次运行的上游输出，或传 mock inputs）或 run.play({ baseRunId: "latest" }) 进行增量运行，避免重复触发上游耗时或付费的 HTTP/API 节点。',
].join('\n');

export const KIND_GUIDE_DATA = {
  roles: [
    { role: 'compute', description: '普通计算节点（默认值），需提供 compute.ts 或声明式 ui.controls' },
    {
      role: 'preview',
      description: '预览/展示节点，带底边高度拖拽手柄；若省略 compute.ts 则自动透传 inputs[0]',
    },
    { role: 'connector', description: '外部连接器节点' },
    { role: 'load', description: '权重/数据加载节点' },
    { role: 'block', description: '子图/集群容器节点' },
    { role: 'boundaryIn', description: '子图入口节点' },
    { role: 'boundaryOut', description: '子图出口节点' },
    { role: 'testInput', description: '测试输入节点' },
  ],
  portTypes: ['number', 'text', 'matrix', 'any'],
  manifestSchema: {
    required: ['type'],
    fields: {
      type: 'string（唯一节点类型名，如 paintingFrame）',
      version: 'number | string（默认 1）',
      label: 'string（画布显示的中文/可读标题）',
      role: 'Role（默认 "compute"，展示类建议 "preview"）',
      icon: 'string[7]（7x7 ASCII 像素图标，# 为前景，. 为透明）',
      inputs: 'Array<{ id: string, type: "number"|"text"|"matrix"|"any" }>（固定命名端口）',
      variadic: '"number"|"text"|"matrix"|"any"（可变数量输入端口，自动生成 in-0, in-1...）',
      output: '"number"|"text"|"matrix"|"any"（省略则无输出端口）',
      defaultData: 'Record<string, unknown>（节点初始 data 字段）',
      timeoutMs: 'number（100..120000，默认 10000）',
      compute: 'string（可选 compute 文件名，默认 compute.ts / compute.js）',
      view: 'string（可选 view 文件名，默认 view.tsx / view.jsx）',
      tests: 'string | Array<TestCase>（可选测试文件名或内联用例数组，默认 tests.json）',
      ui: {
        width: '"default" | "wide"',
        height: 'number | "auto"（项目自定义节点默认 180，画布上限 960，支持底边拖拽）',
        showOutput: 'boolean',
        controls:
          '声明式控件数组，type 支持: number | slider | segmented | select | text | textarea | checkbox | output | markdown | html | json',
      },
    },
  },
  computeContract: {
    signature:
      'export default function compute(data: Record<string, unknown>, inputs: unknown[], ctx?: { timeoutMs: number; log: (...args: unknown[]) => void }): Value | Promise<Value>',
    allowedReturnTypes: ['number (finite)', 'string', 'number[][] (non-empty rectangular finite matrix)'],
    notes: [
      'compute.ts 在隔离的 Node worker 中执行，不能访问 DOM 或直接调用 runExec/runConnector。',
      '返回值必须是 number、string 或矩形 number[][]；返回对象请 JSON.stringify 后作为 string 返回。',
    ],
  },
  viewContract: {
    hostExternals: {
      react: 'React 19 hooks & APIs (useState, useEffect, useMemo, useRef, useContext, ...)',
      'react/jsx-runtime': 'jsx, jsxs, Fragment',
      'react/jsx-dev-runtime': 'jsxDEV, Fragment',
      'react-dom': 'createPortal, flushSync（可用 createPortal(..., document.body) 做全屏灯箱/浮层）',
      '@xyflow/react': 'Handle, Position, useEdges, useNodes, useReactFlow, ...',
      'work-graph/ui': [
        'CalcContext',
        'NodeShell',
        'withNodeShell',
        'NodeSelect',
        'PixelArt',
        'PixelIcon',
        'RunningBadge',
        'NodeElapsed',
        'NodeError',
        'InputHandles',
        'displayValue',
        'trimFloat',
        'formatElapsed',
        'formatNumber',
      ],
    },
    disallowThirdPartyNpm: true,
    nodeContentProps: {
      id: 'string',
      type: 'string',
      data: 'Record<string, unknown>',
      value: 'number | string | number[][] | undefined（当前节点计算结果）',
      error: 'string | undefined',
      duration: 'number | undefined（耗时毫秒）',
      running: 'boolean',
      updateNode: '(patch: Record<string, unknown>) => void（浅合并更新节点 data）',
      kind: 'KindSpec | undefined',
    },
    canvasConventions: [
      '所有可点击/输入/拖拽的交互元素务必添加 className="nodrag nokey"，并按需调用 e.stopPropagation()，避免被 React Flow 节点拖拽拦截。',
      '通过 createPortal(..., document.body) 渲染全屏模态框/灯箱时，zIndex 建议 >= 1000（宿主内置 dialog z-index 为 50），并监听 Escape 键关闭。',
      '可复用宿主 CSS 变量：--card, --card-foreground, --border, --input, --secondary, --foreground, --muted-foreground, --ring, --destructive, --accent；以及类名 .calc-input, .calc-clear, .preview-empty。',
      '导出 export const rawShell = true 可接管完整节点外壳；默认无需设置，宿主自动用 withNodeShell 包裹标题栏、端口与错误 footer。',
    ],
  },
  testsContract: {
    caseShape: {
      name: 'string（可选）',
      data: 'Record<string, unknown>（可选，会与 defaultData 浅合并）',
      inputs: 'unknown[]（可选，默认 []）',
      expected: 'number | string | number[][]（与 expectError 二选一）',
      expectError: '{ code?: string, messageContains?: string }',
    },
    notes: 'kind.test 会校验 manifest 合法性、esbuild 编译 view.tsx，并在隔离 worker 中运行全部 compute 单测用例。',
  },
  builtinNodes: {
    calcExec: {
      description: '在隔离异步函数中执行 JS 代码：async function(inputs, config)',
      inputs: '通过 inputs[0], inputs[1]... 按端口顺序读取上游输入',
      secrets: '项目密钥可通过 process.env.<SECRET_KEY> 读取',
      returnRule: '必须显式 return number / string / number[][]（返回 JSON 字符串需 JSON.stringify）',
    },
    httpRequest: {
      description: 'HTTP 连接器（独立 worker 执行）',
      secrets: '在 secretRefs 声明密钥名，并在 url/headers/body 中用 {{secret:KEY}} 占位',
      bodyRule: '非 GET/HEAD 请求若 data.body 为空，则自动使用 inputs[0] 作为请求体',
    },
    preview: {
      description: '内置只读预览节点（markdown / text / html 或 http(s) URL）',
      limitation: 'HTML 模式运行在 <iframe sandbox=""> 中，脚本与对外弹窗被禁用；需要复杂点击交互请自定义 role="preview" 的 view.tsx kind。',
    },
  },
  debuggingTips: [
    '修改下游节点后：优先调用 run.node({ nodeId, fromRunId: "latest" }) 单节点复跑（直接取上次运行的上游输出），或 run.play({ baseRunId: "latest" }) 增量复用未改动上游节点结果，避免重复调用付费 API。',
    '单测自定义节点：调用 kind.test({ type })，可传入临时 cases 覆盖 tests.json。',
  ],
};

const KIND_AUTHORING_MD = `# work-graph 自定义 Kind 开发契约

## 1. 文件结构（kinds/<dir>/）
- \`kind.json\`：节点契约与 UI 元数据
- \`compute.ts\`：节点计算逻辑（在隔离 worker 中执行；\`role: "preview"\` 若省略则自动透传 \`inputs[0]\`）
- \`view.tsx\`：节点画布 UI（由 esbuild 编译为浏览器 ESM，默认被 \`NodeShell\` 包裹）
- \`tests.json\`：\`compute.ts\` 单测用例数组

## 2. \`view.tsx\` 宿主允许导入的白名单（禁止第三方 npm 包）
- \`react\`
- \`react/jsx-runtime\` / \`react/jsx-dev-runtime\`
- \`react-dom\`（支持 \`createPortal\`, \`flushSync\`）
- \`@xyflow/react\`
- \`work-graph/ui\`（或 \`@work-graph/ui\`）：\`CalcContext\`, \`NodeShell\`, \`withNodeShell\`, \`NodeSelect\`, \`PixelArt\`, \`PixelIcon\`, \`RunningBadge\`, \`NodeElapsed\`, \`NodeError\`, \`InputHandles\`, \`displayValue\`, \`trimFloat\`, \`formatElapsed\`, \`formatNumber\`

## 3. \`NodeContentProps\` 与画布交互约定
\`\`\`ts
interface NodeContentProps {
  id: string;
  type: string;
  data: Record<string, unknown>;
  value: number | string | number[][] | undefined;
  error?: string;
  duration?: number;
  running: boolean;
  updateNode: (patch: Record<string, unknown>) => void;
  kind?: KindSpec;
}
\`\`\`
- 可点击/输入的控件必须加 \`className="nodrag nokey"\`，否则会被 React Flow 当作节点拖拽。
- 全屏灯箱 / 浮层请用 \`createPortal(modal, document.body)\` 并设置 \`zIndex >= 1000\`（内置弹窗为 50）。
`;

const BUILTIN_KINDS_MD = `# work-graph 内置节点与安全调试约定

## 内置核心节点
- \`calcExec\`：执行 \`async function(inputs, config)\`。通过 \`inputs[i]\` 读取输入，通过 \`process.env.<SECRET>\` 读取项目密钥，必须 \`return\` \`number | string | number[][]\`。
- \`httpRequest\`：支持 \`secretRefs\` 与 \`{{secret:KEY}}\` 占位符；非 GET/HEAD 且 \`data.body\` 为空时使用 \`inputs[0]\` 作为请求体。
- \`preview\`：HTML 模式使用 \`<iframe sandbox="">\` 隔离，禁用脚本与对外弹窗；需要交互请使用自定义 \`role: "preview"\` kind。

## 安全增量调试
- \`run.node\`：在隔离上下文中仅执行单个节点，可通过 \`fromRunId: "latest"\` 自动读取上次运行的上游端口结果，或通过 \`inputs\` 传入 mock 数据。
- \`run.play\` / \`run.test\`：支持 \`baseRunId: "latest"\`（或 \`reuseLatest: true\`）增量复用未失效上游节点结果，避免重跑耗时或计费节点。
`;

export const MCP_RESOURCES: McpResourceEntry[] = [
  {
    uri: 'work-graph://docs/kind-authoring',
    name: 'Kind Authoring Contract',
    description: '自定义 kind 的 kind.json / compute.ts / view.tsx 宿主白名单与交互规范',
    mimeType: 'text/markdown',
    text: KIND_AUTHORING_MD,
  },
  {
    uri: 'work-graph://docs/builtin-kinds',
    name: 'Built-in Nodes & Debugging Contract',
    description: 'calcExec / httpRequest / preview 运行契约及增量调试指南',
    mimeType: 'text/markdown',
    text: BUILTIN_KINDS_MD,
  },
];

export function findMcpResource(uri: string): McpResourceEntry | undefined {
  return MCP_RESOURCES.find((item) => item.uri === uri);
}
