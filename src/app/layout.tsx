import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: '机研社 Laptop Lab · 笔记本选购指南',
  description: '浏览笔记本机型与历史参考价，按预算、配置和游戏需求向 AI 导购咨询。',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="zh-CN"><body>{children}</body></html>;
}
