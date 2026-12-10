<script>
  // Dashboard: the user's applications (open one in the editor) and, when allowed, a new one.
  import Icon from '../../components/Icon.svelte'
  import Choice from '../../components/Choice.svelte'
  import { session, svc } from '../../lib/service.svelte.js'

  const STARTERS = [
    { value: 'blank', label: 'Blank project', icon: 'document', title: 'One layout and one template' },
    { value: 'demo', label: 'Demo project', icon: 'template', title: 'Emails, components and a PDF invoice' },
  ]
  let creating = $state(false)
  let name = $state('')
  let starter = $state('blank')
  let busy = $state(false)
  let error = $state('')

  async function run(fn) {
    busy = true
    error = ''
    try { await fn() } catch (e) { error = e.message; busy = false }
  }
  /** Makes the application the session's active one and opens the editor */
  const open = (app) => run(async () => {
    await svc.post(`/apps/${app.id}/activate`)
    location.href = '/editor/'
  })
  const create = (e) => {
    e.preventDefault()
    run(async () => {
      await svc.post('/apps', { name, starter }) // becomes the active application
      location.href = '/editor/'
    })
  }
  const storageLabel = (a) => a.storage === 'db' ? 'database' : a.mapped ? 'mapped folder' : 'folder'
</script>

<h1>Hello{session.user.name ? `, ${session.user.name}` : ''}</h1>

<section aria-labelledby="apps-title">
  <div class="head">
    <h2 id="apps-title">Applications</h2>
    {#if session.canCreateApps && !creating}
      <button onclick={() => (creating = true)}><Icon name="plus" size={13} /> New application</button>
    {/if}
  </div>

  {#if creating}
    <form class="new" onsubmit={create} aria-label="New application">
      <label class="field"><span>Name</span><!-- svelte-ignore a11y_autofocus --><input required maxlength="80" placeholder="Acme" autofocus bind:value={name} /></label>
      <div class="field"><span>Start with</span><Choice label="Start with" bind:value={starter} options={STARTERS} /></div>
      <div class="row">
        <button class="primary" disabled={busy || !name.trim()}>Create and open the editor</button>
        <button type="button" class="ghost" onclick={() => (creating = false)}>Cancel</button>
      </div>
    </form>
  {/if}

  {#if session.apps.length}
    <ul class="apps">
      {#each session.apps as a (a.id)}
        <li class="app" class:current={a.id === session.activeApp?.id}>
          <div class="info">
            <h3>{a.name}</h3>
            <p class="muted">{a.slug} · {a.role} · templates in a {storageLabel(a)}{a.readOnly ? ' · read-only (deployed project)' : ''}</p>
          </div>
          <button class="primary" onclick={() => open(a)} disabled={busy} aria-label={`Open ${a.name} in the editor`}><Icon name="pencil" size={13} /> Editor</button>
        </li>
      {/each}
    </ul>
  {:else if !creating}
    <p class="empty muted">
      {session.canCreateApps ? 'No applications yet: create the first one.' : 'You are not a member of any application yet: ask an admin of one to invite you, then sign in again.'}
    </p>
  {/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
</section>

<style>
  .head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .apps { list-style: none; padding: 0; margin: 0; display: grid; gap: 8px; }
  .app { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 14px; background: var(--panel); border: 1px solid var(--border); border-radius: 8px; }
  .app.current { border-color: #c7d2fe; }
  .app h3 { margin: 0 0 2px; font-size: 14px; }
  .app p { margin: 0; font-size: 12px; }
  .new { display: grid; gap: 4px; padding: 14px; margin: 0 0 12px; background: var(--panel); border: 1px solid var(--border); border-radius: 8px; max-width: 520px; }
  .field > span { font-size: 12px; color: #52525b; }
  .field input { padding: 7px 8px; font-size: 14px; }
  .row { display: flex; gap: 8px; }
  .empty { padding: 16px; background: var(--panel); border: 1px dashed var(--border); border-radius: 8px; }
  .error { color: #b91c1c; }
</style>
