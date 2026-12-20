export function Wordmark() {
  return (
    <svg viewBox="0 0 202 40" width="162" height="32" role="img" aria-label="Open Guard">
      <path
        d="M23 6H7v20h16M25 6v6m0 8v6"
        transform="translate(0 4)"
        fill="none"
        stroke="var(--brand-accent)"
        strokeWidth="2.75"
        strokeLinecap="square"
      />
      <text x="39" y="28" fill="currentColor" fontSize="24" fontWeight="var(--brand-weight-title)" letterSpacing="-.7">
        Open Guard
      </text>
    </svg>
  )
}
