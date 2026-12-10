// Toasts of the console pages (the editor has its own, in its store): `notify('Saved', 'success')`.
export const toasts = $state({ current: null })

export function notify(message, type = 'info') {
  toasts.current = { message, type, at: Date.now() } // a new object each time, so the same text shows again
}
