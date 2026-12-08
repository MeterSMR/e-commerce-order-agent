import type { ProductCardVM } from '@/lib/types';

export function ProductCard({ card, checked, busy, onToggle }: {
  card: ProductCardVM; checked: boolean; busy: boolean; onToggle: () => void;
}) {
  const specs = [
    ['处理器', card.specs.cpu], ['显卡', card.specs.gpu_with_vram],
    ['内存', card.specs.ram], ['存储', card.specs.storage], ['屏幕', card.specs.screen], ['重量', card.specs.weight],
  ];
  return <article className="product-card" data-testid={'product-card-' + card.sku_id}>
    <div className="product-heading">
      <h4 className="line-clamp-2" title={card.display_name}>{card.display_name}</h4>
      <label><input type="checkbox" aria-label={'选择对比 ' + card.display_name} data-testid={'compare-checkbox-' + card.sku_id}
        checked={checked} disabled={busy} onChange={onToggle} /></label>
    </div>
    <p className="product-price">{card.price_label}</p>
    {card.price_condition_note && <p className="price-note">{card.price_condition_note}</p>}
    <dl className="specs">{specs.map(([label, value]) => value && <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    {card.game_suitability_note && <p className="game-note">{card.game_suitability_note}</p>}
    <div className="product-copy"><h5>亮点</h5><ul>{card.highlights.map((v, i) => <li key={i}>{v}</li>)}</ul></div>
    {card.limitations.length > 0 && <div className="product-copy"><h5>限制</h5><ul>{card.limitations.map((v, i) => <li key={i}>{v}</li>)}</ul></div>}
  </article>;
}
