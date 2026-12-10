<script>
  // Sign in: a code by email or a passkey, then back to `?next=` (a path of this site) or the dashboard.
  import Icon from '../../components/Icon.svelte'
  import { session, svc } from '../../lib/service.svelte.js'

  let step = $state('email') // email · code
  let email = $state('')
  let code = $state('')
  let busy = $state(false)
  let error = $state('')
  let info = $state('')
  const passkeysSupported = typeof window !== 'undefined' && !!window.PublicKeyCredential
  const next = (() => {
    const n = new URLSearchParams(location.search).get('next') || '/'
    return /^\/(?![/\\])/.test(n) && !n.startsWith('/login') ? n : '/' // a path of this site only
  })()
  const done = () => { location.href = next }

  async function run(fn) {
    busy = true
    error = ''
    try { await fn() } catch (e) { error = e.message } finally { busy = false }
  }

  const requestCode = (e) => {
    e.preventDefault()
    run(async () => {
      await svc.post('/auth/code', { email })
      info = `If ${email} can sign in, a 6-digit code is on its way.`
      step = 'code'
    })
  }
  const verify = (e) => {
    e.preventDefault()
    run(async () => {
      await svc.post('/auth/code/verify', { email, code: code.replace(/\s/g, '') })
      done()
    })
  }
  const passkey = () => run(async () => {
    const { startAuthentication } = await import('@simplewebauthn/browser')
    const { options } = await svc.post('/auth/passkeys/login/options')
    let response
    try { response = await startAuthentication({ optionsJSON: options }) } catch (e) {
      throw new Error(e.name === 'NotAllowedError' ? 'Passkey sign-in was cancelled' : e.message)
    }
    await svc.post('/auth/passkeys/login', { response })
    done()
  })
</script>

{#if step === 'email'}
  <h1>Sign in</h1>
  <form onsubmit={requestCode}>
    <label class="field"><span>Email</span>
      <!-- svelte-ignore a11y_autofocus -->
      <input type="email" autocomplete="username webauthn" required autofocus bind:value={email} placeholder="you@company.com" />
    </label>
    <button class="primary wide" disabled={busy}>Email me a code</button>
  </form>
  {#if passkeysSupported}
    <div class="or" aria-hidden="true">or</div>
    <button class="wide" onclick={passkey} disabled={busy}><Icon name="key" size={15} /> Sign in with a passkey</button>
  {/if}
  {#if session.signup === 'invite'}<p class="muted small">Only invited emails can sign in.</p>{/if}
{:else}
  <h1>Check your email</h1>
  <p class="muted" role="status">{info}</p>
  <form onsubmit={verify}>
    <label class="field"><span>Code</span>
      <!-- svelte-ignore a11y_autofocus -->
      <input class="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{'{6,7}'}" maxlength="7" required autofocus bind:value={code} />
    </label>
    <button class="primary wide" disabled={busy}>Sign in</button>
  </form>
  <button class="ghost wide" onclick={() => { step = 'email'; code = ''; error = '' }}><Icon name="arrow-left" size={14} /> Use another email</button>
{/if}
{#if error}<p class="error" role="alert">{error}</p>{/if}

<style>
  h1 { font-size: 18px; margin: 0 0 12px; }
  .wide { width: 100%; padding: 8px; margin-top: 4px; }
  .field input { padding: 8px; font-size: 14px; }
  .field > span { font-size: 12px; color: #52525b; }
  .code { font-family: var(--mono); font-size: 22px !important; letter-spacing: 6px; text-align: center; }
  .or { text-align: center; color: #52525b; margin: 12px 0 8px; font-size: 12px; }
  .error { color: #b91c1c; margin: 12px 0 0; }
  .small { font-size: 12px; margin: 12px 0 0; }
</style>
