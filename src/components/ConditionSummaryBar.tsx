import { ChevronDown, SlidersHorizontal } from 'lucide-react';
import type { ConditionSummaryVM } from '@/lib/types';

export function ConditionSummaryBar({ summary }: { summary: ConditionSummaryVM | null }) {
  if (!summary?.visible) return null;
  const groups = [
    { name: '预算', values: summary.budget_label ? [summary.budget_label] : [] },
    { name: '必玩游戏', values: summary.required_games },
    { name: '其他游戏', values: summary.optional_games },
    { name: '配置要求', values: summary.hardware_constraints },
    { name: '个人偏好', values: summary.soft_preferences },
  ].filter(group => group.values.length);
  if (!groups.length) return <p className="conditions conditions-empty" data-testid="condition-summary">选购条件待补充</p>;
  return <details className="conditions" data-testid="condition-summary">
    <summary>
      <SlidersHorizontal size={16} aria-hidden /><strong>选购条件</strong>
      <span className="condition-preview">{groups.map(group => group.values[0]).join(' · ')}</span>
      <ChevronDown size={16} className="condition-chevron" aria-hidden />
    </summary>
    <dl>{groups.map(group => <div key={group.name}><dt>{group.name}</dt><dd>{group.values.join('、')}</dd></div>)}</dl>
  </details>;
}
