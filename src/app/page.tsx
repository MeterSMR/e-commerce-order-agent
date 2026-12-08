import Image from 'next/image';
import { Laptop } from 'lucide-react';
import { ShoppingWidget } from '@/components/ShoppingWidget';
import { loadProducts } from '@/lib/data-loader';
import { formatDisplayName, formatPrice, formatStorage } from '@/lib/formatters';

export default function HomePage() {
  const catalog = loadProducts();
  const preview = catalog.items.slice(0, 6);

  return (
    <main className="storefront">
      <header className="storebar">
        <div className="storebar-inner">
          <span className="store-name"><Laptop aria-hidden size={24} /> 笔记本频道</span>
          <span className="demo-badge">V1.0 Demo 模拟电商宿主页，数据非实时</span>
        </div>
      </header>
      <div className="store-content">
        <section className="channel-hero" aria-labelledby="channel-title">
          <Image src="/channel-hero.png" alt="" fill priority sizes="(max-width: 1200px) 100vw, 1160px" />
          <div className="hero-copy">
            <h1 id="channel-title">游戏本选购</h1>
            <p>按预算、配置与想玩的游戏，<br />找到适合的笔记本。</p>
          </div>
        </section>
        <section className="catalog" aria-labelledby="catalog-title">
          <div className="catalog-heading">
            <h2 id="catalog-title">机型目录节选</h2>
            <span>参考价采集于 {catalog.meta.price_captured_at}</span>
          </div>
          <div className="catalog-list">
            {preview.map(item => (
              <article className="catalog-item" key={item.sku_id}>
                <span className="catalog-type">{item.catalog_type}</span>
                <h3>{formatDisplayName(item)}</h3>
                <p>{item.specs.cpu_model} · {formatStorage(item.specs.storage_gb)}</p>
                <strong>{formatPrice(item.price)}</strong>
                {item.price.price_conditions && <small>{item.price.price_conditions}</small>}
              </article>
            ))}
          </div>
        </section>
      </div>
      <ShoppingWidget priceDate={catalog.meta.price_captured_at} />
    </main>
  );
}
