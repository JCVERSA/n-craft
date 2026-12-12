import type { ReactNode } from 'react';

interface PageHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

export function PageHeader({
  title,
  description,
  meta,
  actions,
  className = '',
}: PageHeaderProps) {
  return (
    <header
      className={`flex flex-col gap-4 border-b border-white/[0.06] pb-5 lg:flex-row lg:items-end lg:justify-between ${className}`}
    >
      <div className="min-w-0 space-y-1.5">
        {meta && <div className="flex flex-wrap items-center gap-2.5">{meta}</div>}
        <h2 className="nc-page-title">{title}</h2>
        {description && <p className="nc-description max-w-2xl">{description}</p>}
      </div>
      {actions && (
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 sm:gap-2.5 lg:shrink-0">{actions}</div>
      )}
    </header>
  );
}
