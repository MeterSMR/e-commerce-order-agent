import Image from 'next/image';
import { ArrowRight, ChevronRight, Crosshair, Feather, Gamepad2, LaptopMinimal, Sparkle, Sparkles, Swords } from 'lucide-react';
import { AdvisorTrigger } from '@/components/AdvisorTrigger';
import { LaptopCatalog } from '@/components/LaptopCatalog';
import { ShoppingWidget } from '@/components/ShoppingWidget';
import { StoreNavigation } from '@/components/StoreNavigation';
import { loadGameRules, loadProducts } from '@/lib/data-loader';

const gameIcons = {
  'GAME-01': Swords,
  'GAME-02': Crosshair,
  'GAME-03': Sparkle,
  'GAME-04': Feather,
};

export default function HomePage() {
  const catalog = loadProducts();
  const games = loadGameRules().games;
  const items = catalog.items.map(({ sku_id, brand, model_name, catalog_type, specs, price }) =>
    ({ sku_id, brand, model_name, catalog_type, specs, price }));

  return (
    <ShoppingWidget priceDate={catalog.meta.price_captured_at} games={games.map(game => ({ id: game.game_id, name: game.game_name }))}>
      <a className="skip-link" href="#showroom">跳到选购内容</a>
      <header className="storebar">
        <div className="storebar-inner page-width">
          <a className="wordmark" href="#showroom" aria-label="机研社，选购首页">
            <span className="wordmark-icon"><LaptopMinimal aria-hidden="true" size={25} strokeWidth={2.1} /></span>
            <span className="wordmark-type"><b>机研社</b><span lang="en">LAPTOP LAB</span></span>
          </a>
          <StoreNavigation />
          <AdvisorTrigger className="header-advisor"><Sparkles size={16} aria-hidden="true" />AI 导购</AdvisorTrigger>
        </div>
      </header>
      <main className="page-width storefront-content">
        <section id="showroom" className="showroom" aria-labelledby="showroom-title" tabIndex={-1}>
          <Image src="/images/showroom-hero.webp" alt="" fill priority sizes="(max-width: 1360px) 100vw, 1240px" className="showroom-image" />
          <div className="showroom-copy">
            <h1 id="showroom-title">找到你的<br />下一台笔记本。</h1>
            <p>从预算、配置到想玩的游戏，<br className="hero-break" />让 AI 帮你把合适的机型挑出来。</p>
            <div className="hero-actions">
              <AdvisorTrigger className="hero-start">开始 AI 选购<ArrowRight size={17} aria-hidden="true" /></AdvisorTrigger>
              <a href="#catalog" className="hero-browse">浏览机型<ChevronRight size={16} aria-hidden="true" /></a>
            </div>
          </div>
        </section>
        <section className="game-strip" aria-labelledby="game-strip-title">
          <h2 id="game-strip-title"><Gamepad2 aria-hidden="true" size={21} strokeWidth={1.8} />按游戏选本</h2>
          <div className="game-links">
            {games.map(game => {
              const Icon = gameIcons[game.game_id];
              return (
                <AdvisorTrigger key={game.game_id} className="game-link" prompt={`我想玩《${game.game_name}》，有哪些合适的笔记本？`}>
                  <Icon size={18} strokeWidth={1.7} aria-hidden="true" />
                  <span>{game.game_name}</span>
                  <ChevronRight className="game-chevron" size={14} aria-hidden="true" />
                </AdvisorTrigger>
              );
            })}
          </div>
        </section>
        <LaptopCatalog items={items} priceDate={catalog.meta.price_captured_at} />
      </main>
      <footer className="store-footer">
        <div className="page-width"><span>机研社 <span lang="en">/ Laptop Lab</span></span><p>模拟电商选购演示 · 商品信息来自本地目录</p></div>
      </footer>
    </ShoppingWidget>
  );
}
