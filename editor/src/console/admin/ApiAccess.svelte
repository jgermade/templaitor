<script>
  // API access of the active application: API keys and API clients (private_key_jwt)
  import { onMount } from 'svelte'
  import Icon from '../../components/Icon.svelte'
  import Checkbox from '../../components/Checkbox.svelte'
  import Choice from '../../components/Choice.svelte'
  import { session, svc } from '../../lib/service.svelte.js'
  import { confirmDialog, promptDialog } from '../../lib/dialogs.svelte.js'
  import { notify } from '../../lib/notify.svelte.js'
  import { when } from '../messages.js'

  const SOURCE_OPTIONS = [
    { value: 'key', label: 'Public key', icon: 'key' },
    { value: 'jwks', label: 'JWKS URL', icon: 'link' },
  ]
  const base = `/apps/${session.activeApp.id}`
  let keys = $state([])
  let newKey = $state(null)
  let clients = $state([])
  let form = $state(null) // { name, scopes: { send, render, read }, source: 'key' | 'jwks', key, jwksUri }
  let busy = $state(false)

  async function run(fn) {
    busy = true
    try { await fn() } catch (e) { notify(e.message, 'error') } finally { busy = false }
  }
  const reload = async () => { [keys, clients] = await Promise.all([svc.get(`${base}/keys`), svc.get(`${base}/clients`)]) }

  const createKey = () => run(async () => {
    const name = await promptDialog({ title: 'New API key', label: 'Name', placeholder: 'backend (production)', okLabel: 'Create' })
    if (!name) return
    newKey = await svc.post(`${base}/keys`, { name })
    await reload()
  })
  const revokeKey = (k) => run(async () => {
    if (!(await confirmDialog({ title: 'Revoke API key', message: `${k.name} (tpl_${k.prefix}_…) stops working immediately.`, okLabel: 'Revoke', danger: true }))) return
    await svc.del(`${base}/keys/${k.id}`)
    await reload()
  })
  const newClient = () => { form = { name: '', scopes: { send: true, render: true, read: true }, source: 'key', key: '', jwksUri: '' } }
  const createClient = (e) => {
    e.preventDefault()
    run(async () => {
      const f = form
      const scopes = Object.keys(f.scopes).filter(k => f.scopes[k])
      const c = await svc.post(`${base}/clients`, { name: f.name, scopes, ...(f.source === 'key' ? { keys: [f.key.trim()] } : { jwksUri: f.jwksUri.trim() }) })
      form = null
      await reload()
      notify(`API client ${c.name} registered`, 'success')
    })
  }
  const toggleClient = (c) => run(async () => { await svc.patch(`${base}/clients/${c.id}`, { enabled: !c.enabled }); await reload() })
  const deleteClient = (c) => run(async () => {
    if (!(await confirmDialog({ title: 'Delete API client', message: `${c.name} (${c.id}) can no longer get access tokens; the ones it holds stop working.`, okLabel: 'Delete', danger: true }))) return
    await svc.del(`${base}/clients/${c.id}`)
    await reload()
  })
  const copy = (text) => navigator.clipboard?.writeText(text).then(() => notify('Copied', 'success'))
  const curl = (key) => `curl ${location.origin}/v1/send \\
  -H "Authorization: Bearer ${key}" \\
  -H "Content-Type: application/json" \\
  -d '{"template": "group/name", "lang": "en", "to": "someone@example.com", "data": {}}'`
  onMount(() => run(reload))
</script>

<h3>API keys</h3>
{#if newKey}
  <div class="ok-box" role="status">
    <p><b>Copy the key now</b>: it is not shown again.</p>
    <div class="row"><code class="newkey">{newKey.key}</code><button onclick={() => copy(newKey.key)}><Icon name="copy" size={13} /> Copy</button></div>
    <p class="small">Send an email with a hosted template:</p>
    <pre>{curl(newKey.key)}</pre>
  </div>
{/if}
<div class="scroll">
<table class="data">
  <thead><tr><th scope="col">Name</th><th scope="col">Key</th><th scope="col">Last used</th><th scope="col"><span class="sr">Actions</span></th></tr></thead>
  <tbody>
    {#each keys as k (k.id)}
      <tr class:off={k.revoked_at}>
        <td>{k.name}</td><td class="mono">tpl_{k.prefix}_…</td><td>{k.revoked_at ? 'revoked' : when(k.last_used_at)}</td>
        <td>{#if !k.revoked_at}<button class="ghost danger" onclick={() => revokeKey(k)} disabled={busy}>Revoke</button>{/if}</td>
      </tr>
    {:else}<tr><td colspan="4" class="muted">No API keys</td></tr>{/each}
  </tbody>
</table>
</div>
<button onclick={createKey} disabled={busy}><Icon name="plus" size={13} /> New API key</button>
<p class="note"><code>POST /v1/send</code> with <code>template</code> + <code>data</code> (hosted) or <code>subject</code> + <code>html</code> (raw) · <code>POST /v1/render</code> · <code>GET /v1/messages/:id</code> · <code>GET /v1/templates</code>.</p>

<h3>API clients <span class="muted small">(private_key_jwt)</span></h3>
<p class="note">Clients sign a short JWT with their private key and exchange it at <code>/oauth/token</code> for a 15-minute access token. Only the public key is stored here.</p>
<div class="scroll">
<table class="data">
  <thead><tr><th scope="col">Name</th><th scope="col">Client ID</th><th scope="col">Scopes</th><th scope="col">Keys (kid)</th><th scope="col">Last used</th><th scope="col"><span class="sr">Actions</span></th></tr></thead>
  <tbody>
    {#each clients as c (c.id)}
      <tr class:off={!c.enabled}>
        <td>{c.name}{c.enabled ? '' : ' (disabled)'}</td>
        <td><button class="ghost mono" title="Copy the client ID" onclick={() => copy(c.id)}>{c.id}</button></td>
        <td>{c.scopes.join(' ')}</td>
        <td>
          {#if c.jwksUri}<span title={c.jwksUri}>from its JWKS URL</span>
          {:else}{#each c.keys as k (k.id)}<button class="ghost mono kid" title={`Copy the kid ${k.kid} (${k.kty})`} onclick={() => copy(k.kid)}>{k.kid.length > 14 ? `${k.kid.slice(0, 12)}…` : k.kid}</button>{/each}{/if}
        </td>
        <td>{when(c.lastUsedAt)}</td>
        <td><div class="row">
          <button class="ghost" onclick={() => toggleClient(c)} disabled={busy}>{c.enabled ? 'Disable' : 'Enable'}</button>
          <button class="ghost danger" onclick={() => deleteClient(c)} disabled={busy}>Delete</button>
        </div></td>
      </tr>
    {:else}<tr><td colspan="6" class="muted">No API clients</td></tr>{/each}
  </tbody>
</table>
</div>
{#if form}
  <form class="box client-form" onsubmit={createClient} aria-label="New API client">
    <label class="field"><span>Name</span><input required maxlength="60" placeholder="billing backend" bind:value={form.name} /></label>
    <fieldset class="field">
      <legend>Scopes</legend>
      <div class="row">
        <Checkbox bind:checked={form.scopes.send}>send</Checkbox>
        <Checkbox bind:checked={form.scopes.render}>render</Checkbox>
        <Checkbox bind:checked={form.scopes.read}>read</Checkbox>
      </div>
    </fieldset>
    <div class="field"><span>Where its public key comes from</span><Choice label="Where its public key comes from" size="sm" bind:value={form.source} options={SOURCE_OPTIONS} /></div>
    {#if form.source === 'key'}
      <label class="field"><span>Public key (PEM or JWK: RSA ≥ 2048, EC P-256 or Ed25519)</span>
        <textarea required rows="5" class="mono" placeholder="-----BEGIN PUBLIC KEY-----" bind:value={form.key}></textarea>
      </label>
    {:else}
      <label class="field"><span>JWKS URL (https)</span><input type="url" required placeholder="https://example.com/.well-known/jwks.json" bind:value={form.jwksUri} /></label>
    {/if}
    <div class="row">
      <button class="primary" disabled={busy || !Object.values(form.scopes).some(Boolean)}>Register client</button>
      <button type="button" class="ghost" onclick={() => (form = null)}>Cancel</button>
    </div>
  </form>
{:else}
  <button onclick={newClient} disabled={busy}><Icon name="plus" size={13} /> New API client</button>
{/if}

<style>
  .newkey { flex: 1; word-break: break-all; }
  .kid { display: block; padding: 0 4px; }
  .client-form { display: grid; gap: 4px; margin-top: 8px; }
  .client-form textarea { width: 100%; }
</style>
