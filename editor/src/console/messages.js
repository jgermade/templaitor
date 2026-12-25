// Helpers shared by the console pages that show sent messages (dashboard, send history).

/** Label and icon of each status (a status is never shown by its color alone) */
export const STATUS = {
  queued: { label: 'Queued', icon: 'refresh' },
  sending: { label: 'Sending', icon: 'send' },
  sent: { label: 'Sent', icon: 'check' },
  bounced: { label: 'Bounced', icon: 'undo' },
  failed: { label: 'Failed', icon: 'alert' },
}

export const when = (t) => (t ? new Date(t).toLocaleString() : '—')

/** "a@x.com, b@x.com +2" */
export function recipients(m) {
  const all = [...(m.to || []), ...(m.cc || []), ...(m.bcc || [])]
  return all.length > 2 ? `${all.slice(0, 2).join(', ')} +${all.length - 2}` : all.join(', ')
}

/** Who sent a message: an API client, an API key or a user of the editor (test sends) */
export function sender(m) {
  const s = m.sentBy
  if (!s) return '—'
  if (s.client) return `API client ${s.client}`
  if (s.key) return 'API key'
  return 'the editor (test send)'
}
