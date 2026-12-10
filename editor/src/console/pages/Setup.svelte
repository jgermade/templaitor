<script>
  // Setup: claims an instance with no owner. Token + owner email + SMTP → a code by email (through that SMTP,
  // which proves both) → verify → the owner is signed in.
  import { onMount, tick } from 'svelte'
  import Choice from '../../components/Choice.svelte'
  import { svc } from '../../lib/service.svelte.js'

  const SECURITY = [
    { value: 'starttls', label: 'STARTTLS' },
    { value: 'tls', label: 'TLS' },
    { value: 'none', label: 'None' },
  ]
  let status = $state(null)
  let step = $state('start') // start · verify
  let busy = $state(false)
  let error = $state('')
  let sentTo = $state('')
  let verifyTitle = $state()
  let f = $state({ token: '', email: '', host: '', port: 587, security: 'starttls', user: '', password: '', from: '' })
  let code = $state('')

  onMount(async () => {
    status = await fetch('/setup/status').then(r => r.json())
    if (!status.setup) location.href = '/'
    else document.title = `Set up ${status.appName}`
  })
  // the usual port of each security mode
  function setSecurity(v) {
    if (v === 'tls' && Number(f.port) === 587) f.port = 465
    if (v === 'starttls' && Number(f.port) === 465) f.port = 587
  }

  async function run(fn) {
    busy = true
    error = ''
    try { await fn() } catch (e) { error = e.message } finally { busy = false }
  }
  const start = (e) => {
    e.preventDefault()
    run(async () => {
      const r = await svc.post('/setup/start', {
        token: f.token.trim(), email: f.email,
        smtp: status.smtpFromConfig ? undefined : { host: f.host, port: Number(f.port), security: f.security, user: f.user, password: f.password, from: f.from },
      })
      sentTo = r.email
      step = 'verify'
      await tick()
      verifyTitle?.focus()
    })
  }
  const verify = (e) => {
    e.preventDefault()
    run(async () => {
      await svc.post('/setup/verify', { token: f.token.trim(), code: code.replace(/\s/g, '') })
      location.href = '/'
    })
  }
</script>

{#if status?.setup}
  <h1>Set up {status.appName}</h1>
  {#if step === 'start'}
    <p class="muted">This {status.appName} has no owner yet. Claim it with the setup token printed by the server
      (in its terminal or log: <code>docker logs</code>, <code>kubectl logs</code>…).</p>
    <form onsubmit={start}>
      <h2>1. Owner and email server</h2>
      <div class="field">
        <label for="token">Setup token</label>
        <input id="token" autocomplete="off" spellcheck="false" required aria-describedby="token-hint" bind:value={f.token} />
        <span class="hint" id="token-hint">The last one the server printed. It expires one hour after the server starts; restart the server for a new one.</span>
      </div>
      <div class="field">
        <label for="email">Owner email</label>
        <input id="email" type="email" autocomplete="email" required aria-describedby="email-hint" bind:value={f.email} />
        <span class="hint" id="email-hint">A code is sent here{status.smtpFromConfig ? '' : ', through the SMTP server below'}.</span>
      </div>
      {#if status.smtpFromConfig}
        <p class="hint">The SMTP server comes from the server's configuration.</p>
      {:else}
        <fieldset>
          <legend>SMTP server</legend>
          <p class="hint">Used for the service's own emails: sign-in codes and invitations.</p>
          <div class="two">
            <div class="field"><label for="host">Host</label><input id="host" autocomplete="off" spellcheck="false" placeholder="smtp.example.com" required bind:value={f.host} /></div>
            <div class="field"><label for="port">Port</label><input id="port" type="number" min="1" max="65535" required bind:value={f.port} /></div>
          </div>
          <div class="field"><span class="label">Security</span><Choice label="Security" size="sm" bind:value={f.security} options={SECURITY} onchange={setSecurity} /></div>
          <div class="two">
            <div class="field"><label for="user">User</label><input id="user" autocomplete="off" spellcheck="false" bind:value={f.user} /></div>
            <div class="field"><label for="password">Password</label><input id="password" type="password" autocomplete="new-password" bind:value={f.password} /></div>
          </div>
          <div class="field"><label for="from">Sender</label><input id="from" autocomplete="off" placeholder={`${status.appName} <no-reply@example.com>`} required bind:value={f.from} /></div>
        </fieldset>
      {/if}
      <button class="primary wide" disabled={busy}>Send the code</button>
    </form>
  {:else}
    <form onsubmit={verify}>
      <h2 tabindex="-1" bind:this={verifyTitle}>2. Confirm your email</h2>
      <p class="status" role="status">A code was sent to {sentTo}. It expires in 10 minutes.</p>
      <div class="field">
        <label for="code">Code</label>
        <input id="code" class="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" pattern="[0-9 ]{'{6,7}'}" required bind:value={code} />
      </div>
      <button class="primary wide" disabled={busy}>Finish setup</button>
      <button type="button" class="ghost wide" onclick={() => { step = 'start'; error = '' }}>Change the details or send a new code</button>
    </form>
  {/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
{/if}

<style>
  h1 { font-size: 20px; margin: 0 0 8px; }
  h2 { font-size: 15px; margin: 12px 0; }
  form { display: grid; gap: 4px; }
  .field { display: grid; gap: 3px; margin-bottom: 8px; }
  .field label, .label { font-weight: 500; font-size: 13px; }
  .field input { padding: 7px 8px; font-size: 14px; }
  .hint { font-size: 12px; color: #52525b; margin: 0 0 6px; }
  fieldset { border: 1px solid var(--border); border-radius: 8px; padding: 12px; margin: 0 0 10px; }
  legend { padding: 0 6px; font-weight: 600; }
  .two { display: grid; grid-template-columns: 2fr 1fr; gap: 10px; }
  .wide { width: 100%; padding: 8px; margin-top: 4px; }
  .code { font-family: var(--mono); font-size: 20px !important; letter-spacing: 6px; text-align: center; }
  .status { color: #166534; }
  .error { color: #b91c1c; margin: 12px 0 0; }
  code { font-family: var(--mono); font-size: 12px; background: #f4f4f5; padding: 1px 4px; border-radius: 4px; }
</style>
