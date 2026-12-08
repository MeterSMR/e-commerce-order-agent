'use client';

import Image from 'next/image';
import { ChevronDown, Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { formatDisplayName, formatGpu, formatPrice, formatRam, formatScreen, formatStorage, formatWeight } from '@/lib/formatters';
import type { ProductItem } from '@/lib/types';
import './catalog.css';

type CatalogItem = Pick<ProductItem, 'sku_id' | 'brand' | 'model_name' | 'catalog_type' | 'specs' | 'price'>;
type CatalogFilter = '全部机型' | CatalogItem['catalog_type'];

const filters: CatalogFilter[] = ['全部机型', '游戏本', '办公/轻薄本'];
const filterLabels: Record<CatalogFilter, string> = {
  '全部机型': '全部机型',
  '游戏本': '游戏本',
  '办公/轻薄本': '轻薄办公本',
};

// The opening shelf samples two types and three configurations. The rest stay in catalog order.
const openingShelf = ['ZOL-2165921', 'ZOL-2139965', 'ZOL-2127515'];
const pageSize = 6;

function illustration(item: CatalogItem) {
  if (item.catalog_type === '办公/轻薄本') return '/images/catalog-light.webp';
  if (/5070|5080/.test(item.specs.gpu_model)) return '/images/catalog-performance.webp';
  return '/images/catalog-gaming.webp';
}

function CatalogCard({ item }: { item: CatalogItem }) {
  const { specs, price } = item;
  const fullName = formatDisplayName(item);
  // Configuration suffixes in this catalog start with a CPU followed by memory/storage.
  const family = fullName.split(/\s+(?:Ultra\s*\d|[URi]\d[-\s]|A\d|Core\d|Ryzen|锐龙\d|麒麟|酷睿Ultra)/iu)[0];
  const gpu = specs.gpu_model.replace(/^NVIDIA GeForce /, '').replace(/ Laptop GPU$/, '');
  const priceLabel = formatPrice(price).replace('（参考价）', '');

  return (
    <article className="lc-card">
      <div className="lc-image">
        <Image src={illustration(item)} alt="" fill sizes="(max-width: 599px) 100vw, (max-width: 899px) 50vw, 390px" />
        <span className="lc-kind">{filterLabels[item.catalog_type]}</span>
      </div>
      <div className="lc-info">
        <h3 id={`catalog-${item.sku_id}`} tabIndex={-1} title={fullName}>{family}</h3>
        <p className="lc-specs">{gpu} · {formatRam(specs.ram_gb)} 内存 · {formatStorage(specs.storage_gb)}</p>
        <div className="lc-price"><span>参考价</span><strong>{priceLabel}</strong></div>
        {price.price_conditions && <p className="lc-condition">{price.price_conditions}</p>}
        <details className="lc-details">
          <summary aria-label={`${fullName}的详细参数`}>详细参数 <ChevronDown size={16} aria-hidden="true" /></summary>
          <dl>
            <div><dt>完整型号</dt><dd>{fullName}</dd></div>
            <div><dt>处理器</dt><dd>{specs.cpu_model}</dd></div>
            <div><dt>显卡</dt><dd>{formatGpu(specs)}</dd></div>
            <div><dt>屏幕</dt><dd>{formatScreen(specs)}</dd></div>
            <div><dt>重量</dt><dd>{formatWeight(specs.weight_kg)}</dd></div>
          </dl>
        </details>
      </div>
    </article>
  );
}

export function LaptopCatalog({ items, priceDate }: { items: CatalogItem[]; priceDate: string }) {
  const [filter, setFilter] = useState<CatalogFilter>('全部机型');
  const [limit, setLimit] = useState(pageSize);
  const nextHeading = useRef<string | null>(null);

  useEffect(() => {
    if (!nextHeading.current) return;
    document.getElementById(nextHeading.current)?.focus();
    nextHeading.current = null;
  }, [limit]);

  const featured = openingShelf.flatMap(id => items.filter(item => item.sku_id === id));
  const filtered = filter === '全部机型'
    ? [...featured, ...items.filter(item => !openingShelf.includes(item.sku_id))]
    : items.filter(item => item.catalog_type === filter);
  const visible = filtered.slice(0, limit);

  return (
    <section id="catalog" className="lab-catalog" aria-labelledby="catalog-title">
      <div className="lc-heading">
        <div>
          <div className="lc-title"><h2 id="catalog-title">机型目录</h2><span>{filtered.length} 款</span></div>
          <p className="lc-meta">参考价采集于 <time dateTime={priceDate}>{priceDate}</time><span aria-hidden="true"> · </span>机型配图为示意</p>
        </div>
        <div className="lc-filters" role="group" aria-label="筛选机型类别">
          {filters.map(option => (
            <button key={option} type="button" aria-pressed={filter === option} aria-controls="catalog-results"
              onClick={() => { setFilter(option); setLimit(pageSize); }}>
              {filterLabels[option]}
            </button>
          ))}
        </div>
      </div>
      <p className="sr-only" role="status">{filterLabels[filter]}，共 {filtered.length} 款，已显示 {visible.length} 款。</p>
      <div id="catalog-results" className="lc-grid">
        {visible.map(item => <CatalogCard key={item.sku_id} item={item} />)}
      </div>
      {limit < filtered.length && (
        <div className="lc-more">
          <button type="button" aria-controls="catalog-results" onClick={() => {
            const next = filtered[visible.length];
            if (next) nextHeading.current = `catalog-${next.sku_id}`;
            setLimit(limit + pageSize);
          }}>
            <Plus size={16} aria-hidden="true" /> 查看更多机型
          </button>
          <span>已显示 {visible.length} / {filtered.length} 款</span>
        </div>
      )}
    </section>
  );
}
