interface ScoutLogoProps {
  className?: string;
}

export function ScoutLogo({ className = 'w-7 h-7' }: ScoutLogoProps) {
  return (
    <svg
      viewBox="0 0 36 36"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <rect width="36" height="36" rx="9" fill="#0f172a" />
      <rect x="0.75" y="0.75" width="34.5" height="34.5" rx="8.25" stroke="#10b981" strokeOpacity="0.45" strokeWidth="1.5" />
      <circle cx="18" cy="18" r="8.5" stroke="#334155" strokeWidth="1.5" />
      <path
        d="M18 9.5A8.5 8.5 0 0 1 26.5 18"
        stroke="#10b981"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M21.8 14.2L19.4 19.4L14.2 21.8L16.6 16.6L21.8 14.2Z"
        fill="#10b981"
      />
      <circle cx="18" cy="18" r="1.4" fill="#0f172a" />
    </svg>
  );
}
