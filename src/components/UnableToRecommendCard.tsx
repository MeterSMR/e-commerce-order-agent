import { CircleHelp } from 'lucide-react';
import type { UnableToRecommendVM } from '@/lib/types';

export function UnableToRecommendCard({ detail }: { detail: UnableToRecommendVM }) {
  return <section className="notice-card unable" data-testid="unable-to-recommend-card"><CircleHelp size={19} aria-hidden /><div>
    <h3>{detail.title}</h3><p>{detail.explanation}</p>
    <ul>{detail.next_steps.map((step, i) => <li key={i}>{step}</li>)}</ul>
  </div></section>;
}
