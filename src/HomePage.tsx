import { EXAMPLES } from './examples';

interface HomePageProps {
  loading: boolean;
  error: string | null;
  onOpenFolder: () => void;
  onOpenExample: (folder: string) => void;
  onClearError: () => void;
}

const EXAMPLE_SUMMARIES: Record<string, string> = {
  'cellular-automaton-art': 'Voter 模型元胞自动机、众数平滑、高斯柔化与调色板生成艺术',
  'geo-workflow': '多引擎回答采样、品牌提及与引用分析、竞品声量及 GEO 行动建议',
  'llm-benchmark': '多模型并行调用、答案评分与排行榜汇总（含子图复用）',
  'neural-network': '基础标量加权、激活与格式化计算流',
  'matrix-network': '多层矩阵运算与激活函数数据流',
  mnist: '手写数字画板与两层 MLP 推理识别',
};

export function HomePage({ loading, error, onOpenFolder, onOpenExample, onClearError }: HomePageProps) {
  return (
    <main className="home-page">
      <div className="home-shell">
        <section className="home-hero">
          <h1 className="home-heading">work-graph</h1>
          <p className="home-subtitle">极简可视化数据流图编辑器与本地运行台</p>
          <div className="home-actions">
            <button type="button" className="home-primary-btn" onClick={onOpenFolder} disabled={loading}>
              打开本地项目文件夹…
            </button>
          </div>
          {error && (
            <div className="home-error" role="alert">
              <span>{error}</span>
              <button type="button" className="home-error-close" onClick={onClearError} aria-label="关闭错误提示">
                ×
              </button>
            </div>
          )}
        </section>

        <section className="home-section" aria-label="内置示例">
          <div className="home-section-head">
            <h2>内置示例</h2>
            <span>{loading ? '正在打开…' : '点击直接打开对应示例路由'}</span>
          </div>
          <div className="home-grid">
            {EXAMPLES.map((ex) => (
              <button
                key={ex.folder}
                type="button"
                className="home-card"
                disabled={loading}
                onClick={() => onOpenExample(ex.folder)}
              >
                <div className="home-card-top">
                  <strong>{ex.label}</strong>
                  <span className="home-card-route">/examples/{ex.folder}</span>
                </div>
                <p className="home-card-desc">{EXAMPLE_SUMMARIES[ex.folder] ?? `打开 ${ex.folder} 示例`}</p>
              </button>
            ))}
          </div>
        </section>
      </div>
    </main>
  );
}
