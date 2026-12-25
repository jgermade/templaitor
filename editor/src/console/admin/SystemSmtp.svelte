<script>
  // System SMTP (owner): sign-in codes and invitations. Read-only when it comes from the configuration.
  import { onMount } from 'svelte'
  import Checkbox from '../../components/Checkbox.svelte'
  import Choice from '../../components/Choice.svelte'
  import { SECURITY } from './security.js'
  import { session, svc } from '../../lib/service.svelte.js'
  import { promptDialog } from '../../lib/dialogs.svelte.js'
  import { notify } from '../../lib/notify.svelte.js'

  let smtp = $state(null)
  let password = $state('')
  let busy = $state(false)

  async function run(fn) {
    busy = true
    try { await fn() } catch (e) { notify(e.message, 'error') } finally { busy = false }
  }
  const save = (e) => {
    e.preventDefault()
    run(async () => {
      smtp = await svc.put('/instance/smtp', { ...smtp, password: password || undefined })
      password = ''
      notify('System SMTP saved', 'success')
    })
  }
  const test = () => run(async () => {
    const to = await promptDialog({ title: 'Test the system SMTP', label: 'Recipient', value: session.user.email, inputType: 'email', okLabel: 'Send' })
    if (!to) return
    const r = await svc.post('/instance/smtp/test', { to })
    notify(r.via ? `Test sent to ${r.to} through ${r.via}` : `No system SMTP: the test was printed in the server log`, r.via ? 'success' : 'warn')
  })
  const allowApps = (allow) => run(async () => {
    try { await svc.patch('/instance', { systemSmtpApps: allow }) } finally { smtp = { ...smtp, apps: (await svc.get('/instance/smtp')).apps } }
    notify(allow ? 'Applications can send with the system SMTP' : 'Applications can no longer send with the system SMTP', 'success')
  })
  onMount(() => run(async () => { smtp = await svc.get('/instance/smtp') }))
</script>

<p class="note">Sends the sign-in codes and the invitations of every application. Applications send their own emails with their email services.</p>
{#if smtp?.fromConfig}
  <div class="box">
    <p>It comes from the configuration (<code>templaitor.server.yml</code> or <code>TEMPLAITOR_SMTP_*</code>): change it there.</p>
    <dl class="kv">
      <dt>Host</dt><dd>{smtp.host}:{smtp.port}</dd>
      <dt>User</dt><dd>{smtp.user || '—'}</dd>
      <dt>From</dt><dd>{smtp.from || '—'}</dd>
    </dl>
  </div>
  <button onclick={test} disabled={busy}>Send a test</button>
{:else if smtp}
  <form class="grid2 box" onsubmit={save}>
    <label class="field"><span>Host</span><input required bind:value={smtp.host} placeholder="smtp.example.com" /></label>
    <label class="field"><span>Port</span><input type="number" min="1" max="65535" bind:value={smtp.port} /></label>
    <div class="field span2"><span>Security</span><Choice label="Security" size="sm" bind:value={smtp.security} options={SECURITY} /></div>
    <label class="field"><span>User</span><input autocomplete="off" bind:value={smtp.user} /></label>
    <label class="field"><span>Password</span><input type="password" autocomplete="new-password" placeholder={smtp.hasPassword ? '•••••• (unchanged)' : ''} bind:value={password} /></label>
    <label class="field span2"><span>From</span><input required bind:value={smtp.from} placeholder="templaitor <no-reply@example.com>" /></label>
    <div class="row span2"><button class="primary" disabled={busy}>Save</button><button type="button" onclick={test} disabled={busy || !smtp.host}>Send a test</button></div>
  </form>
  {#if !smtp.host}<p class="note">There is no system SMTP: sign-in codes are printed in the server log.</p>{/if}
{/if}
{#if smtp}
  <h3>Emails of the applications</h3>
  {#if smtp.appsFromConfig}
    <p>{smtp.apps ? 'Applications without an email service send with it' : 'Applications cannot send with it'}: set in the configuration (<code>smtp.apps</code> or <code>TEMPLAITOR_SMTP_APPS</code>).</p>
  {:else}
    <Checkbox bind:checked={smtp.apps} onchange={(e) => allowApps(e.currentTarget.checked)} disabled={busy}>Applications can send with the system SMTP</Checkbox>
    <p class="note">For applications without an email service. Their emails share the reputation and the limits of the sign-in codes: if the provider blocks the account, nobody can sign in with a code.</p>
  {/if}
{/if}

<style>
  .kv { display: grid; grid-template-columns: 80px 1fr; gap: 4px 12px; margin: 8px 0 0; }
  .kv dt { color: #52525b; }
  .kv dd { margin: 0; }
</style>
