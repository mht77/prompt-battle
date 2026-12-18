import { hideToast } from '../actions/feedback'
import { navigate } from '../router'
import { useStore } from '../store'

export default function Toast() {
  const toast = useStore((state) => state.toast)
  return (
    <div className="toast-area" role="status">
      {toast && (
        <div className="toast">
          <p>{toast.text}</p>
          {toast.action && (
            <button
              type="button"
              className="text-button"
              onClick={() => {
                hideToast()
                navigate(toast.action.key)
              }}
            >
              {toast.action.label}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
