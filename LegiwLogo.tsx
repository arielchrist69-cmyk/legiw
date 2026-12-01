export function LegiwMark({ className = 'w-7 h-7' }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <defs>
        <linearGradient id="legiwBrandGrad" x1="8" y1="6" x2="58" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1D4ED8" />
          <stop offset="100%" stopColor="#0F172A" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="14" fill="url(#legiwBrandGrad)" />
      <path
        d="M21 17C21 15.8954 21.8954 15 23 15H28.5C29.6046 15 30.5 15.8954 30.5 17V38.5H43C44.1046 38.5 45 39.3954 45 40.5V46C45 47.1046 44.1046 48 43 48H23C21.8954 48 21 47.1046 21 46V17Z"
        fill="#FFFFFF"
      />
      <circle cx="42.5" cy="21.5" r="5" fill="#38BDF8" />
    </svg>
  );
}

export function LegiwLogo({
  label = 'LEGIW',
  size = 'md',
  className = '',
}: {
  label?: string;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}) {
  const iconSize = size === 'sm' ? 'w-6 h-6' : size === 'lg' ? 'w-8 h-8' : 'w-7 h-7';
  const textSize = size === 'sm' ? 'text-sm' : size === 'lg' ? 'text-xl' : 'text-lg';
  return (
    <span className={`inline-flex items-center gap-2.5 whitespace-nowrap shrink-0 ${className}`}>
      <LegiwMark className={`${iconSize} shrink-0`} />
      <span className={`font-display font-bold tracking-tight text-slate-900 ${textSize}`}>
        {label}
      </span>
    </span>
  );
}
