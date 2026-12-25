<script>
  // Bounces of the active application: the mailbox where they arrive and the addresses that get no more emails
  import { onMount } from 'svelte'
  import Icon from '../../components/Icon.svelte'
  import Choice from '../../components/Choice.svelte'
  import { session, svc } from '../../lib/service.svelte.js'
  import { confirmDialog } from '../../lib/dialogs.svelte.js'
  import { notify } from '../../lib/notify.svelte.js'
  import { when } from '../messages.js'

  const SECURITY = [
    { value: 'tls', label: 'TLS', icon: 'check', title: 'TLS from the start (port 993)' },
    { value: 'starttls', label: 'STARTTLS', icon: 'refresh', title: 'Starts plain and must switch to TLS (port 143)' },
    { value: 'none', label: 'None', icon: 'alert', title: 'Not encrypted: only inside a private network' },
  ]
  const LIMIT = 100
  const base = `/apps/${session.activeApp.id}`
  let s = $state(null)
  let password = $state('')
  let busy = $state(false)
  let list = $state(null)
  let q = $state('')

  async function run(fn) {
    busy = true
    try { await fn() } catch (e) { notify(e.message, 'error') } finally { busy = false }
  }
  const loadList = async () => { list = await svc.get(`${base}/suppressions?${new URLSearchParams({ limit: String(LIMIT), q: q.trim() })}`) }
  const save = (e) => {
    e.preventDefault()
    run(async () => {
      s = await svc.put(`${base}/bounces`, { ...s, password: password || undefined })
      password = ''
      notify('Bounce settings saved', 'success')
    })
  }
  const check = () => run(async () => {
    const r = await svc.post(`${base}/bounces/check`)
    s = r.settings
    if (!r.ok) return
    notify(r.recorded ? `New bounces: ${r.recorded}` : 'The mailbox works; no new bounces', 'success')
    if (r.recorded) await loadList()
  })
  const allow = (address) => run(async () => {
    const ok = await confirmDialog({ title: 'Send to this address again?', message: `${address} bounced before. If it still does not work, it is blocked again after the next message.`, okLabel: 'Allow' })
    if (!ok) return
    await svc.del(`${base}/suppressions/${encodeURIComponent(address)}`)
    await loadList()
    notify(`${address} can get emails again`, 'success')
  })
  let typing
  const searchSoon = () => { clearTimeout(typing); typing = setTimeout(() => run(loadList), 300) }
  /** The usual port of each security, unless another one was typed */
  const onSecurity = () => { if ([143, 993].includes(Number(s.port))) s.port = s.security === 'tls' ? 993 : 143 }
  onMount(() => run(async () => { s = await svc.get(`${base}/bounces`); await loadList() }))
</script>

<p class="note">When an email cannot be delivered, the recipient's server sends a notice back. templaitor reads those notices from a mailbox (IMAP), marks the message as bounced and stops sending to addresses that do not exist. The mailbox is only read: nothing in it is changed. Without one, only the addresses refused while sending are noticed.</p>
{#if s}
  <form class="grid2 box" onsubmit={save}>
    <div class="field span2">
      <label for="b-address">Bounce address</label>
      <input id="b-address" type="email" bind:value={s.address} placeholder="bounces@example.com" aria-describedby="b-address-hint" />
      <span class="note" id="b-address-hint">Where servers send the notices (the envelope sender). Empty: the From of the email service. Some providers choose this address themselves and ignore it.</span>
    </div>
    <label class="field"><span>IMAP host</span><input bind:value={s.host} placeholder="imap.example.com" /></label>
    <label class="field"><span>Port</span><input type="number" min="1" max="65535" bind:value={s.port} /></label>
    <div class="field span2"><span>Security</span><Choice label="Security" size="sm" bind:value={s.security} options={SECURITY} onchange={onSecurity} /></div>
    <label class="field"><span>User</span><input autocomplete="off" bind:value={s.user} /></label>
    <label class="field"><span>Password</span><input type="password" autocomplete="new-password" placeholder={s.hasPassword ? '•••••• (unchanged)' : ''} bind:value={password} /></label>
    <label class="field span2"><span>Folder</span><input bind:value={s.mailbox} placeholder="INBOX" /></label>
    <div class="row span2"><button class="primary" disabled={busy}>Save</button><button type="button" onclick={check} disabled={busy || !s.hasPassword}><Icon name="refresh" size={13} /> Check now</button></div>
  </form>
  <div role="status">
    {#if s.error}<p class="error"><Icon name="alert" size={13} /> The mailbox could not be read ({when(s.checkedAt)}): {s.error}</p>
    {:else if s.checkedAt}<p class="note">Last read: {when(s.checkedAt)}</p>{/if}
  </div>
{/if}

<h3 id="suppressed">Blocked addresses</h3>
<p class="note">They do not exist or are disabled. The send API leaves them out and says so in <code>warnings</code>.</p>
{#if list}
  {#if list.length || q}<label class="field search"><span>Search</span><input type="search" placeholder="name@example.com" bind:value={q} oninput={searchSoon} /></label>{/if}
  {#if list.length}
    <div class="scroll"><table class="data" aria-labelledby="suppressed">
      <thead><tr><th scope="col">Address</th><th scope="col">Reason</th><th scope="col">Since</th><th scope="col"><span class="sr">Actions</span></th></tr></thead>
      <tbody>
        {#each list as a (a.address)}
          <tr>
            <td class="wrap">{a.address}</td>
            <td class="wrap">{#if a.messageId}<a href={`/history/#${a.messageId}`}>{a.status ?? 'Bounced'}</a>{:else}{a.status ?? 'Bounced'}{/if} <span class="small">{a.reason}</span></td>
            <td>{when(a.createdAt)}</td>
            <td><button onclick={() => allow(a.address)} disabled={busy} aria-label={`Allow ${a.address} again`}>Allow</button></td>
          </tr>
        {/each}
      </tbody>
    </table></div>
    {#if list.length === LIMIT}<p class="note">The newest {LIMIT}: search to find others.</p>{/if}
  {:else}<p class="box muted">{q ? 'No blocked address matches' : 'None'}</p>{/if}
{/if}

<style>
  .wrap { overflow-wrap: anywhere; }
  .search { max-width: 320px; }
  .field > label { font-size: 12px; color: #52525b; }
</style>
