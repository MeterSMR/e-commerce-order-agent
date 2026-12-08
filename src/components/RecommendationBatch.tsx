import { ArrowRight, Columns3 } from 'lucide-react';
import type { RecommendationBatchVM } from '@/lib/types';
import { ProductCard } from './ProductCard';

export function RecommendationBatch({ batch, selected, busy, onToggle, onCompare, onMore }: {
  batch: RecommendationBatchVM; selected: string[]; busy: boolean;
  onToggle: (id: string) => void; onCompare: () => void; onMore: () => void;
}) {
  return <section className="batch" data-testid="recommendation-batch">
    {batch.change_notice && <p className="change-notice">{batch.change_notice}</p>}
    <h3>第 {batch.batch_index} 批推荐</h3>
    <p className="batch-summary">{batch.batch_header_summary}</p>
    <div className="cards-grid">{batch.cards.map(card =>
      <ProductCard key={card.sku_id} card={card} checked={selected.includes(card.sku_id)} busy={busy} onToggle={() => onToggle(card.sku_id)} />
    )}</div>
    <div className="batch-actions">
      <button type="button" className="primary-btn" disabled={busy || selected.length < 2 || selected.length > 3} onClick={onCompare} data-testid="compare-submit-btn"><Columns3 size={15} aria-hidden />对比（已选 {selected.length}/3）</button>
      <button type="button" className="secondary-btn" disabled={busy} onClick={onMore} data-testid="load-more-btn">查看更多<ArrowRight size={15} aria-hidden /></button>
    </div>
  </section>;
}
