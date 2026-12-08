import { useEffect, useRef } from 'react';
import type { ComparisonTableVM, ExecutionErrorVM, RecommendationBatchVM, UnableToRecommendVM } from '@/lib/types';
import { ClarificationCard } from './ClarificationCard';
import { ComparisonTable } from './ComparisonTable';
import { ExecutionErrorCard } from './ExecutionErrorCard';
import { RecommendationBatch } from './RecommendationBatch';
import { UnableToRecommendCard } from './UnableToRecommendCard';

export type TimelineEntry = { id: string } & (
  | { kind: 'user' | 'answer' | 'clarification'; text: string }
  | { kind: 'batch'; value: RecommendationBatchVM }
  | { kind: 'comparison'; value: ComparisonTableVM }
  | { kind: 'unable'; value: UnableToRecommendVM }
  | { kind: 'error'; value: ExecutionErrorVM }
);

export function MessageTimeline({ entries, busy, selected, onToggle, onCompare, onMore, onRetry }: {
  entries: TimelineEntry[]; busy: boolean; selected: string[];
  onToggle: (id: string) => void; onCompare: () => void; onMore: () => void; onRetry: (id: string) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = scrollRef.current;
    const last = container?.lastElementChild;
    if (container && last instanceof HTMLElement) container.scrollTop = last.offsetTop - 12;
  }, [entries, busy]);

  return <div className="timeline" ref={scrollRef} role="log" aria-label="本次选购对话" aria-relevant="additions">
    {entries.map(entry => {
      switch (entry.kind) {
        case 'batch': return <RecommendationBatch key={entry.id} batch={entry.value} selected={selected} busy={busy} onToggle={onToggle} onCompare={onCompare} onMore={onMore} />;
        case 'comparison': return <ComparisonTable key={entry.id} table={entry.value} />;
        case 'unable': return <UnableToRecommendCard key={entry.id} detail={entry.value} />;
        case 'error': return <ExecutionErrorCard key={entry.id} detail={entry.value} busy={busy} onRetry={() => onRetry(entry.value.failed_request_id)} />;
        case 'clarification': return <ClarificationCard key={entry.id} question={entry.text} />;
        default: return <p key={entry.id} className={'bubble ' + entry.kind}>{entry.text}</p>;
      }
    })}
    {busy && <div className="working" role="status"><span />正在核对选购需求与本地资料…</div>}
  </div>;
}
