'use client';

import { createContext, useContext, type ReactNode } from 'react';

export const AdvisorContext = createContext<((trigger: HTMLButtonElement, prompt?: string) => void) | null>(null);

export function AdvisorTrigger({ children, className, prompt, 'aria-label': ariaLabel }: {
  children: ReactNode; className?: string; prompt?: string; 'aria-label'?: string;
}) {
  const openAdvisor = useContext(AdvisorContext);
  return (
    <button
      type="button"
      className={className}
      disabled={!openAdvisor}
      aria-label={ariaLabel}
      aria-haspopup="dialog"
      onClick={event => openAdvisor?.(event.currentTarget, prompt)}
    >
      {children}
    </button>
  );
}
