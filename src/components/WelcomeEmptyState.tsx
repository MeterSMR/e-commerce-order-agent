import { ArrowUpRight, Gamepad2 } from 'lucide-react';

export const EXAMPLE_PROMPTS = [
  '预算 10000 元以内，想玩英雄联盟，至少 16GB 内存',
  '想买台游戏本，预算 9000 左右，主要玩无畏契约，偶尔玩原神',
];

export function WelcomeEmptyState({ onExample }: { onExample: (text: string) => void }) {
  return <section className="welcome" data-testid="welcome-empty-state">
    <span className="welcome-mark"><Gamepad2 size={35} strokeWidth={1.5} aria-hidden /></span>
    <h3>你想玩什么游戏？</h3>
    <p>告诉我预算和游戏，我会从本地目录核对配置，帮你挑选和比较机型。</p>
    <div className="games" aria-label="支持的游戏">
      {['英雄联盟', '无畏契约', '原神', '黑神话：悟空'].map(name => <span key={name}>{name}</span>)}
    </div>
    <div className="examples">
      {EXAMPLE_PROMPTS.map((example, i) => <button key={example} type="button" data-testid={'example-prompt-' + i} onClick={() => onExample(example)}>{example}<ArrowUpRight size={17} aria-hidden /></button>)}
    </div>
  </section>;
}
