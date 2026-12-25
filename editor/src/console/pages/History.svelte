<script>
  // Send history of the active application: filters (kept in the URL, so they can be linked to),
  // pages of 50, and a message's detail at `#<id>` (HTML / text preview, attempts, error, retry for admins).
  import { onMount } from 'svelte'
  import Icon from '../../components/Icon.svelte'
  import Choice from '../../components/Choice.svelte'
  import { session, svc } from '../../lib/service.svelte.js'
  import { notify } from '../../lib/notify.svelte.js'
  import { STATUS, when, recipients, sender } from '../messages.js'

  const PAGE = 50
  const STATUS_OPTIONS = [
    { value: '', label: 'All', icon: 'list' },
    { value: 'queued', label: 'Queued', icon: 'refresh' },
    { value: 'sent', label: 'Sent', icon: 'check' },
    { value: 'bounced', label: 'Bounced', icon: 'undo' },
    { value: 'failed', label: 'Failed', icon: 'alert' },
  ]
  const VIEW_OPTIONS = [
    { value: 'html', label: 'HTML', icon: 'eye' },
    { value: 'text', label: 'Text', icon: 'text' },
  ]

  const app = session.activeApp
  const base = app && `/apps/${app.id}`
  const params = new URLSearchParams(location.search)
  let filters = $state({ status: params.get('status') || '', template: params.get('template') || '', q: params.get('q') || '', from: params.get('from') || '', to: params.get('to') || '' })
  let rows = $state([])
  let more = $state(false)
  let templates = $state([])
  let loading = $state(false)
  let error = $state('')
  let detail = $state(null)
  let view = $state('html')
  let busy = $state(false)

  /** `yyyy-mm-dd` (local) → ms at the start of that day (`end`: of the next day) */
  const dayMs = (d, end = false) => {
    if (!d) return null
    const t = new Date(`${d}T00:00:00`)
    if (end) t.setDate(t.getDate() + 1)
    return t.getTime()
  }

  function query(before = null) {
    const q = new URLSearchParams({ limit: String(PAGE) })
    if (filters.status) q.set('status', filters.status)
    if (filters.template) q.set('template', filters.template)
    if (filters.q.trim()) q.set('q', filters.q.trim())
    if (filters.from) q.set('since', String(dayMs(filters.from)))
    if (filters.to) q.set('until', String(dayMs(filters.to, true)))
    if (before) q.set('before', String(before))
    return q
  }

  async function load(append = false) {
    loading = true
    error = ''
    try {
      const page = await svc.get(`${base}/messages?${query(append ? rows.at(-1)?.createdAt : null)}`)
      rows = append ? [...rows, ...page] : page
      more = page.length === PAGE
    } catch (e) { error = e.message } finally { loading = false }
  }

  /** Applies the filters: the URL keeps them (shareable, and the back button restores them) */
  function apply() {
    const u = new URLSearchParams()
    for (const [k, v] of Object.entries(filters)) if (String(v).trim()) u.set(k, String(v).trim())
    history.replaceState(null, '', `${location.pathname}${u.size ? `?${u}` : ''}${location.hash}`)
    return load()
  }
  let typing
  const applySoon = () => { clearTimeout(typing); typing = setTimeout(apply, 300) }
  const clear = () => { filters = { status: '', template: '', q: '', from: '', to: '' }; apply() }
  const filtered = $derived(Object.values(filters).some(v => String(v).trim()))

  async function openFromHash() {
    const id = decodeURIComponent(location.hash.slice(1))
    if (!id) { detail = null; return }
    try { detail = await svc.get(`${base}/messages/${encodeURIComponent(id)}`); view = detail.html ? 'html' : 'text' } catch (e) { detail = null; error = e.message }
  }

  let inPage = false // the detail was opened from the list (so "back" is the browser's back)
  function back(e) {
    e.preventDefault()
    if (inPage) return history.back()
    history.replaceState(null, '', location.pathname + location.search)
    detail = null
  }
  const onHash = () => { inPage = true; openFromHash() }

  async function retry() {
    busy = true
    try {
      await svc.post(`${base}/messages/${detail.id}/retry`)
      notify('Queued again: it is sent in a moment', 'success')
      setTimeout(async () => { await openFromHash(); load() }, 1500)
      detail = { ...detail, status: 'queued', attempts: 0 }
    } catch (e) { notify(e.message, 'error') } finally { busy = false }
  }

  onMount(() => {
    if (!app) return
    load()
    openFromHash()
    svc.get(`${base}/messages/templates`).then(t => (templates = t), () => {})
    addEventListener('hashchange', onHash)
    return () => removeEventListener('hashchange', onHash)
  })
</script>

{#if !app}
  <h1>Send history</h1>
  <p class="box">Choose or create an application first, on the <a href="/">dashboard</a>.</p>
{:else if detail}
  <p><a href={location.pathname + location.search} class="back" onclick={back}><Icon name="arrow-left" size={14} /> Send history</a></p>
  <h1>{detail.subject || '(no subject)'}</h1>
  <div class="detail-head">
    <span class="st {detail.status}"><Icon name={STATUS[detail.status]?.icon ?? 'dot'} size={12} /> {STATUS[detail.status]?.label ?? detail.status}</span>
    <span class="muted">{detail.attempts} {detail.attempts === 1 ? 'attempt' : 'attempts'}</span>
    {#if session.isAdmin && detail.status === 'failed' && !detail.purged}
      <button class="primary" onclick={retry} disabled={busy}><Icon name="refresh" size={13} /> Retry</button>
    {/if}
  </div>
  {#if detail.lastError}<p class="lasterr" role="note"><b>{detail.status === 'failed' ? 'Error' : 'Last error'}:</b> {detail.lastError}</p>{/if}
  {#if detail.bounces?.length}
    <section class="lasterr" aria-label="Bounces">
      <b>Not delivered to:</b>
      <ul>{#each detail.bounces as b (b.address)}<li><b>{b.address}</b> · {[b.status, b.reason].filter(Boolean).join(' · ') || 'no reason given'} <span class="small">({when(b.at)})</span></li>{/each}</ul>
    </section>
  {/if}
  <dl class="detail box">
    <dt>To</dt><dd>{detail.to.join(', ')}</dd>
    {#if detail.cc?.length}<dt>Cc</dt><dd>{detail.cc.join(', ')}</dd>{/if}
    {#if detail.bcc?.length}<dt>Bcc</dt><dd>{detail.bcc.join(', ')}</dd>{/if}
    <dt>Source</dt><dd>{detail.template ? `${detail.template}${detail.version ? ` · version ${detail.version.number ?? detail.version.short ?? ''}` : ''} · ${detail.locale}` : 'raw HTML'}</dd>
    <dt>Sent by</dt><dd>{sender(detail)}</dd>
    {#if detail.attachments.length}<dt>Attachments</dt><dd>{detail.attachments.join(', ')}</dd>{/if}
    <dt>Created</dt><dd>{when(detail.createdAt)}</dd>
    {#if detail.sentAt}<dt>Sent</dt><dd>{when(detail.sentAt)}</dd>{/if}
    {#if detail.service}<dt>Email service</dt><dd>{detail.service}</dd>{/if}
    {#if detail.nextAttemptAt}<dt>Next attempt</dt><dd>{when(detail.nextAttemptAt)}</dd>{/if}
    {#if detail.smtpMessageId}<dt>SMTP id</dt><dd class="mono">{detail.smtpMessageId}</dd>{/if}
    <dt>Message id</dt><dd class="mono">{detail.id}</dd>
  </dl>
  {#if detail.purged}
    <p class="box muted">The content of this message was removed by the retention policy; its metadata stays.</p>
  {:else}
    <div class="view"><Choice label="Preview" size="sm" bind:value={view} options={VIEW_OPTIONS} /></div>
    {#if view === 'html'}
      <iframe title={`Email: ${detail.subject}`} sandbox="" srcdoc={detail.html}></iframe>
    {:else}
      <pre class="text">{detail.text}</pre>
    {/if}
  {/if}
{:else}
  <div class="head">
    <h1>Send history <span class="muted app">· {app.name}</span></h1>
    <button class="ghost" onclick={() => load()} disabled={loading} aria-label="Refresh the send history" title="Refresh"><Icon name="refresh" size={15} /></button>
  </div>

  <form class="filters box" onsubmit={(e) => { e.preventDefault(); apply() }} aria-label="Filters">
    <div class="field"><span>Status</span><Choice label="Status" size="sm" bind:value={filters.status} options={STATUS_OPTIONS} onchange={apply} /></div>
    <label class="field"><span>Template</span>
      <select bind:value={filters.template} onchange={apply}>
        <option value="">All (and raw HTML)</option>
        {#each templates as t}<option value={t}>{t}</option>{/each}
      </select>
    </label>
    <label class="field"><span>Recipient</span><input type="search" placeholder="name@example.com" bind:value={filters.q} oninput={applySoon} /></label>
    <label class="field"><span>From</span><input type="date" bind:value={filters.from} max={filters.to || undefined} onchange={apply} /></label>
    <label class="field"><span>To</span><input type="date" bind:value={filters.to} min={filters.from || undefined} onchange={apply} /></label>
    {#if filtered}<button type="button" class="ghost clear" onclick={clear}><Icon name="x" size={13} /> Clear filters</button>{/if}
  </form>

  {#if error}<p class="error" role="alert">{error}</p>{/if}
  <div class="scroll">
  <table class="data" aria-busy={loading}>
    <caption class="sr">Sent messages, newest first</caption>
    <thead><tr><th scope="col">Created</th><th scope="col">To</th><th scope="col">Subject</th><th scope="col">Template</th><th scope="col">Status</th></tr></thead>
    <tbody>
      {#each rows as m (m.id)}
        <tr>
          <td class="nowrap">{when(m.createdAt)}</td>
          <td>{recipients(m)}</td>
          <td><a href={`${location.pathname}${location.search}#${m.id}`}>{m.subject || '(no subject)'}</a>{#if m.attachments.length} <Icon name="paperclip" size={12} label="with attachments" />{/if}</td>
          <td>{m.template ?? 'raw HTML'}</td>
          <td><span class="st {m.status}"><Icon name={STATUS[m.status]?.icon ?? 'dot'} size={12} /> {STATUS[m.status]?.label ?? m.status}</span></td>
        </tr>
      {:else}
        <tr><td colspan="5" class="muted">{loading ? 'Loading…' : filtered ? 'No message matches these filters' : 'Nothing sent yet'}</td></tr>
      {/each}
    </tbody>
  </table>
  </div>
  {#if more}<button onclick={() => load(true)} disabled={loading}>Load older messages</button>{/if}
{/if}

<style>
  .head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .head h1 { margin: 0 0 16px; }
  .app { font-weight: 400; }
  .filters { display: flex; flex-wrap: wrap; gap: 6px 14px; align-items: end; }
  .filters .field { margin: 0; }
  .filters input[type="search"] { width: 220px; }
  .clear { margin-bottom: 2px; }
  .nowrap { white-space: nowrap; }
  .view { width: max-content; }
  .back { display: inline-flex; align-items: center; gap: 6px; }
  .detail-head { display: flex; align-items: center; gap: 12px; margin: -6px 0 12px; }
  .lasterr { background: #fef2f2; border: 1px solid #fecaca; color: #7f1d1d; border-radius: 8px; padding: 8px 12px; margin: 0 0 12px; overflow-wrap: anywhere; }
  .lasterr ul { margin: 4px 0 0; padding-left: 18px; }
  .detail { display: grid; grid-template-columns: 120px 1fr; gap: 6px 12px; }
  .detail dt { color: #52525b; }
  .detail dd { margin: 0; overflow-wrap: anywhere; }
  iframe { display: block; width: 100%; height: 520px; margin-top: 10px; border: 1px solid var(--border); border-radius: 8px; background: #fff; }
  .text { margin-top: 10px; white-space: pre-wrap; background: var(--panel); color: var(--text); border: 1px solid var(--border); max-height: 520px; }
</style>
