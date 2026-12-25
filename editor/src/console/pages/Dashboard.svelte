<script>
  // Dashboard: the user's applications (open one in the editor) and, when allowed, a new one.
  import Icon from '../../components/Icon.svelte'
  import Choice from '../../components/Choice.svelte'
  import { onMount } from 'svelte'
  import { session, svc } from '../../lib/service.svelte.js'
  import { STATUS, when, recipients } from '../messages.js'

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
  // sends of the active application in the last 7 days (today included, local days)
  const DAYS = 7
  let stats = $state(null)
  onMount(async () => {
    const app = session.activeApp
    if (!app) return
    const start = new Date()
    start.setHours(0, 0, 0, 0)
    start.setDate(start.getDate() - (DAYS - 1))
    try { stats = await svc.get(`/apps/${app.id}/stats?days=${DAYS}&since=${start.getTime()}`) } catch {}
  })
  const day = (t) => new Date(t).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
  const storageLabel = (a) => a.storage === 'db' ? 'database' : a.mapped ? 'mapped folder' : 'folder'
</script>

<h1>Hello{session.user.name ? `, ${session.user.name}` : ''}</h1>

{#if session.activeApp}
  <section aria-labelledby="sends-title" class="sends">
    <div class="head">
      <h2 id="sends-title">{session.activeApp.name}: sends in the last {DAYS} days</h2>
      <div class="links">
        <a href="/editor/"><Icon name="pencil" size={13} /> Editor</a>
        <a href="/history/"><Icon name="history" size={13} /> Send history</a>
        <a href="/admin/"><Icon name="settings" size={13} /> Admin</a>
      </div>
    </div>
    {#if stats}
      <ul class="tiles">
        {#each [['sent', stats.totals.sent], ['queued', stats.totals.queued + stats.totals.sending], ['bounced', stats.totals.bounced], ['failed', stats.totals.failed]] as [st, n]}
          <li class="tile {st}">
            <a href={`/history/?status=${st}`}>
              <span class="label"><Icon name={STATUS[st].icon} size={14} /> {STATUS[st].label}</span>
              <span class="n">{n}</span>
            </a>
          </li>
        {/each}
      </ul>
      <details>
        <summary>Per day</summary>
        <div class="scroll"><table class="data">
          <thead><tr><th scope="col">Day</th><th scope="col">Sent</th><th scope="col">Queued</th><th scope="col">Bounced</th><th scope="col">Failed</th></tr></thead>
          <tbody>
            {#each [...stats.perDay].reverse() as d (d.day)}
              <tr><th scope="row">{day(d.day)}</th><td>{d.sent}</td><td>{d.queued + d.sending}</td><td>{d.bounced}</td><td>{d.failed}</td></tr>
            {/each}
          </tbody>
        </table></div>
      </details>
      {#if stats.failures.length}
        <h3>Recent failures and bounces</h3>
        <ul class="list">
          {#each stats.failures as m (m.id)}
            <li><a href={`/history/#${m.id}`}>{m.subject || '(no subject)'}</a> <span class="muted small">{recipients(m)} · {when(m.createdAt)}</span></li>
          {/each}
        </ul>
      {/if}
    {:else}
      <p class="muted">Loading…</p>
    {/if}
  </section>
{/if}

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
  .sends { margin-bottom: 8px; }
  .links { display: flex; gap: 14px; flex-wrap: wrap; }
  .links a { display: inline-flex; align-items: center; gap: 5px; }
  .tiles { list-style: none; padding: 0; margin: 0 0 10px; display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 8px; }
  .tile a { display: grid; gap: 2px; padding: 12px 14px; background: var(--panel); border: 1px solid var(--border); border-left-width: 4px; border-radius: 8px; color: inherit; text-decoration: none; }
  .tile a:hover { background: var(--panel-2); }
  .tile a:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .tile.sent a { border-left-color: var(--ok); }
  .tile.queued a { border-left-color: var(--warn); }
  .tile.bounced a { border-left-color: #ea580c; }
  .tile.failed a { border-left-color: var(--danger); }
  .tile .label { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: #52525b; }
  .tile .n { font-size: 26px; font-weight: 600; font-variant-numeric: tabular-nums; }
  details { margin: 0 0 8px; }
  summary { cursor: pointer; font-size: 13px; color: #3f3f46; margin-bottom: 6px; }
  .list li { justify-content: flex-start; flex-wrap: wrap; }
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
