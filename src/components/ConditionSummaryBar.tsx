import type { ConditionSummaryVM } from '@/lib/types';

export function ConditionSummaryBar({ summary }: { summary: ConditionSummaryVM | null }) {
  if (!summary?.visible) return null;
  const labels = [
    summary.budget_label, ...summary.required_games.map(name => '必玩 ' + name),
    ...summary.optional_games.map(name => '附加 ' + name), ...summary.hardware_constraints,
    ...summary.soft_preferences,
  ].filter(Boolean);
  return <div className="conditions" data-testid="condition-summary" aria-label="当前条件">
    <strong>当前条件</strong>
    {labels.length ? labels.map((label, i) => <span key={i}>{label}</span>) : <span>等待补充</span>}
  </div>;
}
