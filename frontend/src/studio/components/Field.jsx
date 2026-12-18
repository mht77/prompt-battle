import { useId, useState } from 'react'

export default function Field({ label, errors = [], type = 'text', ...input }) {
  const id = useId()
  const [revealed, setRevealed] = useState(false)
  const isPassword = type === 'password'
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="field-control">
        <input
          id={id}
          type={isPassword && revealed ? 'text' : type}
          aria-invalid={errors.length > 0}
          aria-describedby={errors.length ? `${id}-error` : undefined}
          required
          {...input}
        />
        {isPassword && (
          <button type="button" className="field-reveal" aria-pressed={revealed} aria-label="Show password" onClick={() => setRevealed(!revealed)}>
            {revealed ? 'Hide' : 'Show'}
          </button>
        )}
      </div>
      {errors.length > 0 && <p className="field-error" id={`${id}-error`}>{errors.join(' ')}</p>}
    </div>
  )
}
