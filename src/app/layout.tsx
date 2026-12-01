import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: '笔记本频道 · 游戏本 AI 导购',
  description: '基于本地商品目录与游戏配置要求的笔记本选购演示。',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="zh-CN"><body>{children}</body></html>;
}
