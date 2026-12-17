/** Icons for the ferry and shipping viewers. Stroke colour follows the surrounding text. */
export function FerryIcon({ className = 'w-8 h-8 shrink-0 text-gray-700' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.7"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 15h20l-2.5 4.5H4.5z" />
      <path d="M6 15v-4h12v4" />
      <path d="M9 11V7h6v4" />
      <path d="M12 7V4" />
      <path d="M2 21c1.5 0 1.5-1 3-1s1.5 1 3 1 1.5-1 3-1 1.5 1 3 1 1.5-1 3-1 1.5 1 3 1" />
    </svg>
  )
}

export function ShippingIcon({ className = 'w-8 h-8 shrink-0 text-gray-700' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.7"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 12h16" />
      <path d="m8 8-4 4 4 4M16 8l4 4-4 4" />
    </svg>
  )
}
