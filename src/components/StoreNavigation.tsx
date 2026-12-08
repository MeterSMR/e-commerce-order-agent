'use client';

import { useEffect, useState } from 'react';

export function StoreNavigation() {
  const [inCatalog, setInCatalog] = useState(false);

  useEffect(() => {
    const catalog = document.getElementById('catalog');
    if (!catalog) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry) setInCatalog(entry.boundingClientRect.top < window.innerHeight * 0.4);
    }, { rootMargin: '0px 0px -60% 0px' });
    observer.observe(catalog);
    return () => observer.disconnect();
  }, []);

  return (
    <nav className="store-nav" aria-label="主要导航">
      <a href="#showroom" aria-current={inCatalog ? undefined : 'location'}>选购指南</a>
      <a href="#catalog" aria-current={inCatalog ? 'location' : undefined}>机型目录</a>
    </nav>
  );
}
