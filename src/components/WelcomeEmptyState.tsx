import Image from 'next/image';
import { ArrowUpLeft, ArrowUpRight, Layers3, Wallet } from 'lucide-react';
import type { SupportedGameId } from '@/lib/types';

const examples = [
  { title: '按预算挑选', icon: Wallet, example: '预算 10000 元以内，想玩英雄联盟，至少 16GB 内存' },
  { title: '兼顾几款游戏', icon: Layers3, example: '想买台游戏本，预算 9000 左右，主要玩无畏契约，偶尔玩原神' },
];

export interface GuideGame {
  id: SupportedGameId;
  name: string;
}

export function WelcomeEmptyState({ games, onGame, onExample }: {
  games: GuideGame[];
  onGame: (name: string) => void;
  onExample: (text: string) => void;
}) {
  return <section className="welcome" aria-labelledby="welcome-title" data-testid="welcome-empty-state">
    <h3 id="welcome-title">你想玩什么游戏？</h3>
    <p className="welcome-intro">点选游戏填入需求，再告诉我预算。我会帮你核对配置，比较合适的机型。</p>
    <div className="game-shelf" role="group" aria-label="可核对配置的游戏">
      {games.map(game => <button type="button" key={game.id} onClick={() => onGame(game.name)} aria-label={'填入游戏：' + game.name}>
        <span className="game-cover"><Image src={'/images/advisor/' + game.id + '.webp'} alt="" fill sizes="(max-width: 720px) 45vw, 200px" /></span>
        <span className="game-caption">{game.name}<ArrowUpLeft size={16} aria-hidden /></span>
      </button>)}
    </div>
    <h4 className="example-heading">试试这样问</h4>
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
