/** Options of the security of an SMTP connection */
export const SECURITY = [
  { value: 'starttls', label: 'STARTTLS', icon: 'key', title: 'Port 587: upgrades to TLS' },
  { value: 'tls', label: 'TLS', icon: 'key', title: 'Port 465: TLS from the start' },
  { value: 'none', label: 'None', icon: 'x', title: 'Not required (local relays only)' },
]
