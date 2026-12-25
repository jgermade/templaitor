<script>
  // Email services (SMTP servers). `shared`: the owner's list, for every application; else the active application's
  // own list, with the shared ones, to choose which one it sends with.
  import { onMount } from 'svelte'
  import Icon from '../../components/Icon.svelte'
  import Choice from '../../components/Choice.svelte'
  import { session, svc } from '../../lib/service.svelte.js'
  import { confirmDialog, promptDialog } from '../../lib/dialogs.svelte.js'
  import { notify } from '../../lib/notify.svelte.js'
  import { PROVIDERS } from '../providers.js'
  import { SECURITY } from './security.js'

  let { shared = false } = $props()
  const app = session.activeApp
  const base = shared ? '/instance/services' : `/apps/${app.id}/services`
  const SYSTEM = { id: null, name: 'System SMTP', host: '', shared: true }

  let view = $state(null) // { current, system: { allowed, from }, services }
  let form = $state(null) // { id?, provider, name, host, port, security, user, password, from, hasPassword }
  let busy = $state(false)
  const rows = $derived(view ? [...view.services, ...(view.system?.allowed ? [{ ...SYSTEM, from: view.system.from }] : [])] : [])
  const none = $derived(!shared && view && !rows.some(s => s.id === view.current))
  const provider = $derived(PROVIDERS.find(p => p.id === form?.provider))

  async function run(fn) {
    busy = true
    try { await fn() } catch (e) { notify(e.message, 'error') } finally { busy = false }
  }
  const load = async () => { const r = await svc.get(base); view = shared ? { services: r } : r }

  const add = () => { form = { provider: '', name: '', host: '', port: 587, security: 'starttls', user: '', password: '', from: '' } }
  const edit = (s) => { form = { ...s, provider: '', password: '' } }
  function fill() {
    const p = PROVIDERS.find(x => x.id === form.provider)
    if (!p) return
    // the name follows the provider until it is written by hand
    const auto = !form.name || PROVIDERS.some(x => x.name === form.name)
    Object.assign(form, { host: p.host, port: p.port, security: p.security, user: p.user ?? '', name: auto ? p.name : form.name })
  }
  const save = (e) => {
    e.preventDefault()
    run(async () => {
      const { id, name, host, port, security, user, password, from } = form
      const body = { name, host, port, security, user, from, password: password || undefined }
      if (id) await svc.put(`${base}/${id}`, body)
      else await svc.post(base, body)
      form = null
      await load()
      notify(`${name} saved`, 'success')
    })
  }
  const use = (s) => run(async () => {
    view = await svc.put(`/apps/${app.id}/service`, { id: s.id })
    notify(`${app.name} now sends with ${s.name}`, 'success')
  })
  const test = (s) => run(async () => {
    const to = await promptDialog({ title: `Test ${s.name}`, label: 'Recipient', value: session.user.email, inputType: 'email', okLabel: 'Send' })
    if (!to) return
    await svc.post(`${base}/${s.id}/test`, { to })
    notify(`Test sent to ${to} with ${s.name}`, 'success')
  })
  const remove = (s) => run(async () => {
    const used = shared ? s.apps : s.id === view.current ? 1 : 0
    const message = used ? `${shared ? `${used === 1 ? '1 application sends' : `${used} applications send`}` : `${app.name} sends`} with it: choose another service, or emails will not go out.` : 'No application sends with it by default.'
    if (!(await confirmDialog({ title: `Delete ${s.name}`, message, okLabel: 'Delete', danger: true }))) return
    await svc.del(`${base}/${s.id}`)
    if (form?.id === s.id) form = null
    await load()
  })
  onMount(() => run(load))
</script>

<p class="note">
  {#if shared}Every application can send with these services, besides its own. Their admins see the name, the host and the sender, never the credentials.
  {:else}The send API and the editor's tests use the selected service. A request can name another one: <code>"service": "Marketing"</code>.{/if}
</p>
{#if view}
  {#if none}
    <p class="warn" role="note"><Icon name="alert" size={15} /> <span>{rows.length ? 'No service is selected' : 'There are no email services'}: this application cannot send emails.</span></p>
  {/if}
  <div class="scroll">
  <table class="data">
    <thead><tr><th scope="col">Name</th><th scope="col">Server</th><th scope="col">From</th>
      <th scope="col">{shared ? 'Applications' : 'In use'}</th><th scope="col"><span class="sr">Actions</span></th></tr></thead>
    <tbody>
      {#each rows as s (s.id ?? 'system')}
        <tr>
          <td>{s.name}{#if !shared && s.shared}{' '}<span class="muted small">(shared)</span>{/if}</td>
          <td class="mono">{s.host || '—'}</td>
          <td>{s.from || '—'}</td>
          <td>
            {#if shared}{s.apps}
            {:else if s.id === view.current}<span class="using"><Icon name="check" size={14} /> Selected</span>
            {:else}<button class="ghost" aria-label={`Send with ${s.name}`} onclick={() => use(s)} disabled={busy}>Select</button>{/if}
          </td>
          <td><div class="row actions">
            {#if s.id}<button class="ghost" aria-label={`Test ${s.name}`} onclick={() => test(s)} disabled={busy}>Test</button>{/if}
            {#if shared || !s.shared}
              <button class="ghost" aria-label={`Edit ${s.name}`} onclick={() => edit(s)} disabled={busy}>Edit</button>
              <button class="ghost danger" aria-label={`Delete ${s.name}`} onclick={() => remove(s)} disabled={busy}>Delete</button>
            {/if}
          </div></td>
        </tr>
      {:else}<tr><td colspan="5" class="muted">No email services</td></tr>{/each}
    </tbody>
  </table>
  </div>
  {#if !form}<button onclick={add} disabled={busy}><Icon name="plus" size={13} /> Add a service</button>{/if}
{/if}

{#if form}
  <form class="grid2 box" onsubmit={save} aria-label={form.id ? `Edit ${form.name}` : 'New email service'}>
    {#if !form.id}
      <label class="field span2"><span>Provider</span>
        <select bind:value={form.provider} onchange={fill}>
          <option value="">Other (any SMTP server)</option>
          {#each PROVIDERS as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
        </select>
      </label>
    {/if}
    {#if provider}<p class="note span2" role="status">{provider.hint}</p>{/if}
    <label class="field span2"><span>Name</span><input required maxlength="60" bind:value={form.name} placeholder="Transactional" /></label>
    <label class="field"><span>Host</span><input required bind:value={form.host} placeholder="smtp.example.com" /></label>
    <label class="field"><span>Port</span><input type="number" min="1" max="65535" bind:value={form.port} /></label>
    <div class="field span2"><span>Security</span><Choice label="Security" size="sm" bind:value={form.security} options={SECURITY} /></div>
    <label class="field"><span>User</span><input autocomplete="off" bind:value={form.user} /></label>
    <label class="field"><span>Password</span><input type="password" autocomplete="new-password" placeholder={form.hasPassword ? '•••••• (unchanged)' : ''} bind:value={form.password} /></label>
    <label class="field span2"><span>From</span><input required bind:value={form.from} placeholder="Acme <no-reply@acme.com>" /></label>
    <div class="row span2"><button class="primary" disabled={busy}>Save</button><button type="button" onclick={() => { form = null }} disabled={busy}>Cancel</button></div>
  </form>
{/if}

<style>
  .actions { flex-wrap: nowrap; }
  .using { display: inline-flex; align-items: center; gap: 4px; color: #166534; font-weight: 500; }
  .warn { display: flex; gap: 8px; align-items: center; background: #fffbeb; border: 1px solid #fcd34d; color: #78350f; border-radius: 8px; padding: 8px 12px; margin: 0 0 12px; }
  form { margin-top: 12px; }
  form .note { margin: 0 0 4px; }
</style>
