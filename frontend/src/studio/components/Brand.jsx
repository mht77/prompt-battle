export default function Brand() {
  return (
    <span className="brand">
      <svg viewBox="0 0 32 32" aria-hidden="true">
        <path d="M8 0h18a6 6 0 0 1 6 6v18H20A12 12 0 0 1 8 12z" fill="#0e2550" />
        <path d="M6 0h2v12a12 12 0 0 0 12 12h12v2a6 6 0 0 1-6 6H6a6 6 0 0 1-6-6V6a6 6 0 0 1 6-6z" fill="#5fa9b4" />
        <circle cx="20" cy="16" r="6" fill="#fff" />
      </svg>
      <span className="brand-long">City Friends Studio</span>
      <span className="brand-short">CF Studio</span>
    </span>
  )
}
