<script>
  // SMTP of the active application (the send API and the editor's test sends use it)
  import { onMount } from 'svelte'
  import Checkbox from '../../components/Checkbox.svelte'
  import { session, svc } from '../../lib/service.svelte.js'
  import { promptDialog } from '../../lib/dialogs.svelte.js'
  import { notify } from '../../lib/notify.svelte.js'

  const base = `/apps/${session.activeApp.id}`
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
      smtp = await svc.put(`${base}/smtp`, { ...smtp, password: password || undefined })
      password = ''
      notify('SMTP saved', 'success')
    })
  }
  const test = () => run(async () => {
    const to = await promptDialog({ title: 'Send a test email', label: 'Recipient', value: session.user.email, inputType: 'email', okLabel: 'Send' })
    if (!to) return
    const m = await svc.post(`${base}/smtp/test`, { to })
    notify('Test queued: see it in the send history', 'success')
    return m
  })
  onMount(() => run(async () => { smtp = await svc.get(`${base}/smtp`) }))
</script>

<p class="note">Used by the send API and the editor's test sends. Works with any provider (SES, Postmark, Mailgun, Brevo, your own server…). The password is stored encrypted.</p>
{#if smtp}
  <form class="grid2 box" onsubmit={save}>
    <label class="field span2"><span>Host</span><input bind:value={smtp.host} placeholder="smtp.example.com" /></label>
    <label class="field"><span>Port</span><input type="number" min="1" max="65535" bind:value={smtp.port} /></label>
    <Checkbox bind:checked={smtp.secure} class="field check">TLS from the start (port 465)</Checkbox>
    <label class="field"><span>User</span><input autocomplete="off" bind:value={smtp.user} /></label>
    <label class="field"><span>Password</span><input type="password" autocomplete="new-password" placeholder={smtp.hasPassword ? '•••••• (unchanged)' : ''} bind:value={password} /></label>
    <label class="field span2"><span>From</span><input bind:value={smtp.from} placeholder="Acme <no-reply@acme.com>" /></label>
    <div class="row span2"><button class="primary" disabled={busy}>Save</button><button type="button" onclick={test} disabled={busy || !smtp.host}>Send a test</button></div>
  </form>
{/if}

<style>
  :global(.cb.check) { align-self: end; height: 32px; }
</style>
