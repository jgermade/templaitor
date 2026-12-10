// The setup page (`/setup/`): a self-contained HTML page (no editor bundle needed) that claims an instance
// with no owner: token + owner email + SMTP → a code by email → verify.

export function setupPage({ appName = 'templaitor' } = {}) {
  const name = esc(appName)
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Set up ${name}</title>
<style>
  :root { color-scheme: light; --accent: #4338ca; --border: #d4d4d8; --muted: #52525b; --danger: #b91c1c; --ok: #166534; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; background: #f4f4f5;
    font: 15px/1.5 Inter, system-ui, -apple-system, "Segoe UI", sans-serif; color: #18181b; }
  main { width: 100%; max-width: 520px; background: #fff; border: 1px solid #e4e4e7; border-radius: 12px; padding: 28px; }
  h1 { margin: 0 0 4px; font-size: 22px; }
  h2 { margin: 0 0 12px; font-size: 16px; }
  p { margin: 0 0 16px; }
  .muted { color: var(--muted); }
  form { display: grid; gap: 14px; }
  fieldset { border: 1px solid #e4e4e7; border-radius: 8px; padding: 14px; margin: 0; display: grid; gap: 12px; }
  legend { padding: 0 6px; font-weight: 600; }
  label, .field { display: grid; gap: 4px; font-weight: 500; }
  .hint { font-weight: 400; font-size: 13px; color: var(--muted); }
  input { font: inherit; padding: 8px 10px; border: 1px solid var(--border); border-radius: 6px; width: 100%; }
  input:focus-visible, button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .row { display: grid; grid-template-columns: 2fr 1fr; gap: 10px; }
  .choice { display: flex; gap: 0; }
  .choice button { flex: 1; font: inherit; font-size: 13px; padding: 6px 8px; border: 1px solid var(--border); background: #fff; color: #18181b; cursor: pointer; }
  .choice button + button { border-left: 0; }
  .choice button:first-child { border-radius: 6px 0 0 6px; }
  .choice button:last-child { border-radius: 0 6px 6px 0; }
  .choice button[aria-pressed="true"] { background: #eef2ff; border-color: var(--accent); color: var(--accent); font-weight: 600; }
  .actions { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
  .primary { font: inherit; font-weight: 600; padding: 9px 16px; border-radius: 6px; border: 1px solid var(--accent); background: var(--accent); color: #fff; cursor: pointer; }
  .primary[disabled] { opacity: .6; cursor: progress; }
  .link { font: inherit; background: none; border: 0; padding: 0; color: var(--accent); text-decoration: underline; cursor: pointer; }
  .error { color: var(--danger); margin: 0; }
  .status { color: var(--ok); margin: 0; }
  .hidden { display: none; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; background: #f4f4f5; padding: 1px 4px; border-radius: 4px; }
</style>
</head>
<body>
<main>
  <h1>Set up ${name}</h1>
  <p class="muted">This ${name} has no owner yet. Claim it with the setup token printed by the server
    (in its terminal or log: <code>docker logs</code>, <code>kubectl logs</code>…).</p>

  <form id="start" novalidate>
    <h2 id="start-title">1. Owner and email server</h2>
    <div class="field">
      <label for="token">Setup token</label>
      <input id="token" name="token" autocomplete="off" spellcheck="false" required aria-describedby="token-hint">
      <span class="hint" id="token-hint">The last one the server printed. It expires one hour after the server starts; restart the server for a new one.</span>
    </div>
    <div class="field">
      <label for="email">Owner email</label>
      <input id="email" name="email" type="email" autocomplete="email" required aria-describedby="email-hint">
      <span class="hint" id="email-hint">A code is sent here, through the SMTP server below.</span>
    </div>

    <fieldset id="smtp">
      <legend>SMTP server</legend>
      <p class="hint" style="margin:0">Used for the service's own emails: sign-in codes and invitations.</p>
      <div class="row">
        <label>Host <input name="host" autocomplete="off" spellcheck="false" placeholder="smtp.example.com" required></label>
        <label>Port <input name="port" type="number" min="1" max="65535" value="587" required></label>
      </div>
      <div>
        <span id="security-label" style="font-weight:500">Security</span>
        <div class="choice" role="group" aria-labelledby="security-label">
          <button type="button" data-security="starttls" aria-pressed="true">STARTTLS</button>
          <button type="button" data-security="tls" aria-pressed="false">TLS</button>
          <button type="button" data-security="none" aria-pressed="false">None</button>
        </div>
      </div>
      <div class="row">
        <label>User <input name="user" autocomplete="off" spellcheck="false"></label>
        <label>Password <input name="password" type="password" autocomplete="new-password"></label>
      </div>
      <label>Sender <input name="from" autocomplete="off" placeholder="${name} &lt;no-reply@example.com&gt;" required></label>
    </fieldset>
    <p id="smtp-config" class="hint hidden">The SMTP server comes from the server's configuration.</p>

    <p class="error" id="start-error" role="alert"></p>
    <div class="actions"><button class="primary" type="submit">Send the code</button></div>
  </form>

  <form id="verify" class="hidden" novalidate>
    <h2 id="verify-title" tabindex="-1">2. Confirm your email</h2>
    <p class="status" id="sent" role="status"></p>
    <label>Code
      <input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required>
    </label>
    <p class="error" id="verify-error" role="alert"></p>
    <div class="actions">
      <button class="primary" type="submit">Finish setup</button>
      <button class="link" type="button" id="back">Change the details or send a new code</button>
    </div>
  </form>
</main>
<script>
(() => {
  const $ = (id) => document.getElementById(id)
  const start = $('start'), verify = $('verify')
  let security = 'starttls'
  let smtpFromConfig = false

  const post = async (url, body) => {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status)
    return data
  }
  const busy = (form, on) => { form.querySelector('.primary').disabled = on }

  fetch('/setup/status').then(r => r.json()).then(s => {
    if (!s.setup) { location.href = '/'; return }
    smtpFromConfig = s.smtpFromConfig
    $('smtp').classList.toggle('hidden', smtpFromConfig)
    $('smtp-config').classList.toggle('hidden', !smtpFromConfig)
  })

  for (const b of document.querySelectorAll('[data-security]')) {
    b.addEventListener('click', () => {
      security = b.dataset.security
      for (const o of document.querySelectorAll('[data-security]')) o.setAttribute('aria-pressed', String(o === b))
      const port = start.elements.port
      if (security === 'tls' && port.value === '587') port.value = '465'
      if (security === 'starttls' && port.value === '465') port.value = '587'
    })
  }

  start.addEventListener('submit', async (e) => {
    e.preventDefault()
    const f = start.elements
    $('start-error').textContent = ''
    busy(start, true)
    try {
      const r = await post('/setup/start', {
        token: f.token.value, email: f.email.value,
        smtp: smtpFromConfig ? undefined : { host: f.host.value, port: Number(f.port.value), security, user: f.user.value, password: f.password.value, from: f.from.value },
      })
      start.classList.add('hidden')
      verify.classList.remove('hidden')
      $('sent').textContent = 'A code was sent to ' + r.email + '. It expires in 10 minutes.'
      $('verify-title').focus()
    } catch (err) {
      $('start-error').textContent = err.message
    } finally {
      busy(start, false)
    }
  })

  verify.addEventListener('submit', async (e) => {
    e.preventDefault()
    $('verify-error').textContent = ''
    busy(verify, true)
    try {
      await post('/setup/verify', { token: start.elements.token.value, code: verify.elements.code.value })
      location.href = '/'
    } catch (err) {
      $('verify-error').textContent = err.message
      busy(verify, false)
    }
  })

  $('back').addEventListener('click', () => {
    verify.classList.add('hidden')
    start.classList.remove('hidden')
    start.elements.token.focus()
  })
})()
</script>
</body>
</html>`
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
