import { useId } from 'react'

export function Logo({ size }: { size: number }) {
  const gradient = useId()
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
      <defs>
        <linearGradient id={gradient} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#7390ff" />
          <stop offset="1" stopColor="#a36bff" />
        </linearGradient>
      </defs>
      <rect width="40" height="40" rx="11" fill={`url(#${gradient})`} />
      <path d="M26 14.5C24.5 12.9 22.4 12 20 12c-3.3 0-6 1.8-6 4.5 0 6 12 3 12 9 0 2.7-2.7 4.5-6 4.5-2.4 0-4.5-.9-6-2.5" stroke="#fff" strokeWidth="3.2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
