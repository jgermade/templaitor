<script>
  // Account: profile name and passkeys.
  import { onMount } from 'svelte'
  import Icon from '../../components/Icon.svelte'
  import { session, svc } from '../../lib/service.svelte.js'
  import { confirmDialog, promptDialog } from '../../lib/dialogs.svelte.js'

  let passkeys = $state([])
  let userName = $state(session.user.name || '')
  let busy = $state(false)
  let error = $state('')
  let notice = $state('')
  const when = (t) => t ? new Date(t).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '—'

  onMount(() => run(async () => { passkeys = await svc.get('/auth/passkeys') }))
  async function run(fn) {
    busy = true
    error = ''
    notice = ''
    try { await fn() } catch (e) { error = e.message } finally { busy = false }
  }
  const saveName = (e) => {
    e.preventDefault()
    run(async () => {
      await svc.patch('/auth/me', { name: userName })
      session.user = { ...session.user, name: userName }
      notice = 'Name saved'
    })
  }
  // the name of a new passkey is its provider, or the system: not repeated until it is renamed
  const details = (p) => [
    p.provider,
    p.browser && p.os ? `${p.browser} on ${p.os}` : p.browser || p.os,
    p.synced === null ? null : p.synced ? 'synced' : 'not synced',
    `added ${when(p.created_at)}`,
    p.last_used_at && `used ${when(p.last_used_at)}`,
  ].filter(d => d && d !== p.name).join(' · ')
  const addPasskey = () => run(async () => {
    const { startRegistration } = await import('@simplewebauthn/browser')
    const { options, challengeId } = await svc.post('/auth/passkeys/register/options')
    let response
    try { response = await startRegistration({ optionsJSON: options }) } catch (e) {
      throw new Error(e.name === 'NotAllowedError' ? 'Passkey creation was cancelled' : e.message)
    }
    await svc.post('/auth/passkeys/register', { challengeId, response })
    passkeys = await svc.get('/auth/passkeys')
    notice = 'Passkey added'
  })
  const renamePasskey = (p) => run(async () => {
    const name = await promptDialog({ title: 'Rename passkey', label: 'Name', value: p.name, okLabel: 'Save' })
    if (!name) return
    await svc.patch(`/auth/passkeys/${p.id}`, { name })
    passkeys = await svc.get('/auth/passkeys')
  })
  const removePasskey = (p) => run(async () => {
    if (!(await confirmDialog({ title: 'Remove passkey', message: p.name, okLabel: 'Remove', danger: true }))) return
    await svc.del(`/auth/passkeys/${p.id}`)
    passkeys = await svc.get('/auth/passkeys')
  })
</script>

<h1>Account</h1>
<p class="muted">{session.user.email}{session.isOwner ? ' · owner of this templaitor' : ''}</p>

<h2>Profile</h2>
<form class="row" onsubmit={saveName}>
  <label class="sr" for="name">Name</label>
  <input id="name" maxlength="80" placeholder="Your name" bind:value={userName} />
  <button disabled={busy}>Save</button>
</form>

<h2>Passkeys</h2>
<p class="muted small">Sign in with your fingerprint, face or device PIN instead of an email code.</p>
<ul class="list">
  {#each passkeys as p (p.id)}
    <li><span><Icon name="key" size={13} /> {p.name}<br><span class="muted small">{details(p)}</span></span>
      <span class="actions"><button class="ghost" onclick={() => renamePasskey(p)} aria-label={`Rename ${p.name}`}>Rename</button><button class="ghost danger" onclick={() => removePasskey(p)} aria-label={`Remove ${p.name}`}>Remove</button></span>
    </li>
  {:else}<li class="muted">No passkeys yet</li>{/each}
</ul>
<button onclick={addPasskey} disabled={busy || !window.PublicKeyCredential}><Icon name="plus" size={13} /> Add a passkey</button>

<p class="status" role="status">{notice}</p>
{#if error}<p class="error" role="alert">{error}</p>{/if}

<style>
  .actions { flex: none; }
  .row { display: flex; gap: 6px; max-width: 420px; }
  .row input { flex: 1; padding: 6px 8px; }
  .list { list-style: none; padding: 0; margin: 0 0 10px; max-width: 640px; }
  .list li { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 6px 0; border-bottom: 1px solid var(--border); }
  .small { font-size: 12px; }
  .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
  .status { color: #166534; min-height: 1em; }
  .error { color: #b91c1c; }
</style>
