import { ArrowRight, Columns3 } from 'lucide-react';
import type { RecommendationBatchVM } from '@/lib/types';
import { ProductCard } from './ProductCard';

export function RecommendationBatch({ batch, selected, busy, onToggle, onCompare, onMore }: {
  batch: RecommendationBatchVM; selected: string[]; busy: boolean;
  onToggle: (id: string) => void; onCompare: () => void; onMore: () => void;
}) {
  return <section className="batch" data-testid="recommendation-batch">
    {batch.change_notice && <p className="change-notice">{batch.change_notice}</p>}
    <div className="batch-title"><h3>适合你的机型</h3><span>第 {batch.batch_index} 批 · 共 {batch.total_qualified_count} 款符合条件</span></div>
    <p className="batch-summary">{batch.batch_header_summary}</p>
    <div className="cards-grid">{batch.cards.map((card, i) =>
      <ProductCard key={card.sku_id} card={card} position={i + 1} checked={selected.includes(card.sku_id)} busy={busy} onToggle={() => onToggle(card.sku_id)} />
    )}</div>
    <div className="batch-actions">
      <button type="button" className="primary-btn" disabled={busy || selected.length < 2 || selected.length > 3} onClick={onCompare} data-testid="compare-submit-btn"><Columns3 size={15} aria-hidden />对比机型（{selected.length}/3）</button>
      <button type="button" className="secondary-btn" disabled={busy} onClick={onMore} data-testid="load-more-btn">查看更多<ArrowRight size={15} aria-hidden /></button>
    </div>
  </section>;
}
