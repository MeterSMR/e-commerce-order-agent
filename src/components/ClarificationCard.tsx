import { MessageCircleQuestion } from 'lucide-react';

export function ClarificationCard({ question }: { question: string }) {
  return <div className="notice-card clarification"><MessageCircleQuestion size={18} aria-hidden /><p>{question}</p></div>;
}
