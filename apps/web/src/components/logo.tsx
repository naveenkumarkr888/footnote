import { cn } from '@/lib/cn';

export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cn('size-7', className)} aria-hidden>
      <rect width="32" height="32" rx="8" fill="#1c1917" />
      <path d="M11 24V10.5c0-1.9 1.3-3 3.2-3H18" stroke="#fbfaf7" strokeWidth="2.6" strokeLinecap="round" fill="none" />
      <path d="M8.5 15h7" stroke="#fbfaf7" strokeWidth="2.6" strokeLinecap="round" />
      <circle cx="22.5" cy="11" r="3" fill="#818cf8" />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-2', className)}>
      <LogoMark />
      <span className="font-serif text-xl font-semibold tracking-tight">Footnote</span>
    </span>
  );
}
