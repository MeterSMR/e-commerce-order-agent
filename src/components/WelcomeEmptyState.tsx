import { ArrowUpRight, Gamepad2, Layers3, Wallet } from 'lucide-react';

const examples = [
  { title: '按预算挑选', icon: Wallet, example: '预算 10000 元以内，想玩英雄联盟，至少 16GB 内存' },
  { title: '兼顾几款游戏', icon: Layers3, example: '想买台游戏本，预算 9000 左右，主要玩无畏契约，偶尔玩原神' },
];

export function WelcomeEmptyState({ onExample }: { onExample: (text: string) => void }) {
  return <section className="welcome" aria-labelledby="welcome-title" data-testid="welcome-empty-state">
    <span className="welcome-mark"><Gamepad2 size={34} strokeWidth={1.7} aria-hidden /></span>
    <h3 id="welcome-title">你想玩什么游戏？</h3>
    <p className="welcome-intro">告诉我预算和想玩的游戏，一起从本地目录里找出合适的笔记本。</p>
    <p className="games"><strong>已支持</strong>英雄联盟、无畏契约、原神、黑神话：悟空</p>
    <div className="examples">
      {examples.map(({ example, title, icon: Icon }, i) =>
        <button key={example} type="button" data-testid={'example-prompt-' + i} onClick={() => onExample(example)}>
          <span className="example-title"><Icon size={17} aria-hidden />{title}</span>
          <span className="example-text">{example}</span>
          <ArrowUpRight className="example-arrow" size={16} aria-hidden />
        </button>
      )}
    </div>
  </section>;
}
