import { Minus, RotateCcw, Sparkles } from 'lucide-react';
import type { UiTaskBadge } from '@/lib/types';

const badgeLabels: Record<Exclude<UiTaskBadge, 'idle'>, string> = {
  processing: '处理中…',
  waiting_user: '等待补充/确认',
  unable_to_recommend: '当前无法推荐',
  execution_error: '执行异常',
};

export function WidgetHeader({ badge, started, onReset, onCollapse }: {
  badge: UiTaskBadge;
  started: boolean;
  onReset: () => void;
  onCollapse: () => void;
}) {
  return <header className="widget-header">
    <div className="header-title"><span className="brand-mark"><Sparkles size={20} aria-hidden /></span><h2 id="widget-title">游戏本 AI 导购</h2></div>
    {started && badge !== 'idle' && <span className={'status-badge ' + badge} role="status" data-testid="task-status-badge">{badgeLabels[badge]}</span>}
    <div className="header-actions">
      {started && <button type="button" className="text-btn" data-testid="widget-reset-btn" onClick={onReset}><RotateCcw size={15} aria-hidden />重新开始</button>}
      <button type="button" className="icon-btn" aria-label="收起导购窗口" data-testid="widget-collapse-btn" onClick={onCollapse}><Minus size={20} aria-hidden /></button>
    </div>
  </header>;
}
