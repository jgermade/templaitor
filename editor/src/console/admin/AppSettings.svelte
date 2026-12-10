<script>
  // The active application: name, storage, and the danger zone (delete)
  import { session, svc } from '../../lib/service.svelte.js'
  import { promptDialog } from '../../lib/dialogs.svelte.js'
  import { notify } from '../../lib/notify.svelte.js'

  const app = session.activeApp
  let name = $state(app.name)
  let busy = $state(false)

  async function save(e) {
    e.preventDefault()
    busy = true
    try {
      await svc.patch(`/apps/${app.id}`, { name })
      session.activeApp = { ...app, name }
      session.apps = session.apps.map(a => (a.id === app.id ? { ...a, name } : a))
      notify('Application renamed', 'success')
    } catch (err) { notify(err.message, 'error') } finally { busy = false }
  }
  async function remove() {
    const slug = await promptDialog({ title: `Delete ${app.name}`, message: 'This deletes its templates, members, API keys, API clients and send history.', label: `Type ${app.slug} to confirm`, okLabel: 'Delete' })
    if (slug == null) return
    try {
      await svc.del(`/apps/${app.id}`, { confirm: slug })
      location.href = '/'
    } catch (err) { notify(err.message, 'error') }
  }
  const storage = app.storage === 'db' ? 'the database' : app.mapped ? 'a mapped folder' : 'a folder'
</script>

<form onsubmit={save}>
  <label class="field"><span>Name</span>
    <div class="row"><input required maxlength="80" bind:value={name} disabled={!session.isAdmin} /><button class="primary" disabled={!session.isAdmin || busy || !name.trim() || name === app.name}>Save</button></div>
  </label>
</form>
<p class="note">Slug <code>{app.slug}</code> · your role: <b>{app.role}</b> · templates stored in <b>{storage}</b>{app.readOnly ? ' · read-only: its templates come from the deployed repository' : ''}.</p>
{#if !session.isAdmin}<p class="note">Only admins change the application.</p>{/if}

{#if session.canDeleteApp}
  <h3 class="danger-zone">Danger zone</h3>
  <button class="danger" onclick={remove}>Delete application</button>
{/if}
