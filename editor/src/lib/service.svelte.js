// Hosted-service session. In local mode (`templaitor editor`, `make up`) the server has no
// /auth/session route: `mode` stays 'local' and the editor works without login.

async function request(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }))
  if (!res.ok || data?.error) throw new Error(data?.error || `HTTP ${res.status}`)
  return data
}

export const svc = {
  get: (url) => request('GET', url),
  post: (url, body = {}) => request('POST', url, body),
  put: (url, body = {}) => request('PUT', url, body),
  patch: (url, body = {}) => request('PATCH', url, body),
  del: (url, body = {}) => request('DELETE', url, body),
}

class Session {
  mode = $state('unknown') // unknown · local · service
  user = $state(null)
  apps = $state([])
  activeApp = $state(null)
  appName = $state('templaitor')
  signup = $state('open')
  canCreateApps = $state(false)

  isService = $derived(this.mode === 'service')
  // members and admins edit (project applications are read-only: their templates come from the repository)
  canEdit = $derived(!this.isService || (!!this.activeApp && !this.activeApp.readOnly))
  isAdmin = $derived(this.activeApp?.role === 'admin')
  /** Owner of the instance (an implicit admin of every application) */
  isOwner = $derived(!!this.user?.owner)
  // the owner deletes applications; so do admins when anyone may create them (self-service)
  canDeleteApp = $derived(this.isOwner || (this.isAdmin && this.canCreateApps))

  async load() {
    let data = null
    try {
      // relative: in local mode the editor may be mounted under a sub-path (e.g. `/templaitor/`)
      const res = await fetch('auth/session', { headers: { Accept: 'application/json' } })
      if (res.ok && (res.headers.get('content-type') || '').includes('json')) data = await res.json()
    } catch {}
    if (data?.mode !== 'service') { this.mode = 'local'; return }
    this.mode = 'service'
    this.user = data.user
    this.apps = data.apps || []
    this.activeApp = data.activeApp || null
    this.appName = data.appName || 'templaitor'
    this.signup = data.signup || 'open'
    this.canCreateApps = !!data.canCreateApps
  }

  async switchApp(id) {
    await svc.post(`/apps/${id}/activate`)
    location.hash = ''
    location.reload()
  }

  async logout() {
    await svc.post('/auth/logout')
    location.hash = ''
    location.reload()
  }
}

export const session = new Session()
