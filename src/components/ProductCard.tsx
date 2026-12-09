import { ChevronDown } from 'lucide-react';
import type { ProductCardVM } from '@/lib/types';

export function ProductCard({ card, position, checked, busy, onToggle }: {
  card: ProductCardVM; position: number; checked: boolean; busy: boolean; onToggle: () => void;
}) {
  const specs = [
    ['完整型号', card.display_name], ['处理器', card.specs.cpu], ['显卡', card.specs.gpu_with_vram],
    ['内存', card.specs.ram], ['存储', card.specs.storage], ['屏幕', card.specs.screen], ['重量', card.specs.weight],
  ];
  return <article className="product-card" data-testid={'product-card-' + card.sku_id}>
    <div className="card-toolbar"><span>候选 {position}</span>
      <label className="compare-choice"><input type="checkbox" aria-label={'选择对比 ' + card.display_name} data-testid={'compare-checkbox-' + card.sku_id}
        checked={checked} disabled={busy} onChange={onToggle} />{checked ? '已加入对比' : '加入对比'}</label>
    </div>
    <div className="product-heading">
      <h4 className="line-clamp-2" title={card.display_name}>{card.display_name}</h4>
    </div>
    <p className="product-price">{card.price_label}</p>
    {card.price_condition_note && <p className="price-note">{card.price_condition_note}</p>}
    <p className="core-specs"><strong>{card.specs.gpu_with_vram}</strong>{card.specs.ram} 内存 · {card.specs.storage} 存储</p>
    {card.game_suitability_note && <p className="game-note">{card.game_suitability_note}</p>}
    <div className="product-copy"><h5>推荐理由</h5><ul>{card.highlights.map((v, i) => <li key={i}>{v}</li>)}</ul></div>
    {card.limitations.length > 0 && <div className="product-copy"><h5>使用限制</h5><ul>{card.limitations.map((v, i) => <li key={i}>{v}</li>)}</ul></div>}
    <details className="card-specs">
      <summary>查看配置<ChevronDown size={15} aria-hidden /></summary>
      <dl className="specs">{specs.map(([label, value]) => value && <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    </details>
  </article>;
}
