<script>
  // Who signs in, who creates applications, and the transfer of the ownership (owner)
  import { onMount } from 'svelte'
  import Choice from '../../components/Choice.svelte'
  import { session, svc } from '../../lib/service.svelte.js'
  import { confirmDialog } from '../../lib/dialogs.svelte.js'
  import { notify } from '../../lib/notify.svelte.js'

  const SIGNUP_OPTIONS = [
    { value: 'open', label: 'Anyone with an email', icon: 'globe' },
    { value: 'invite', label: 'Invited emails only', icon: 'email' },
  ]
  const CREATION_OPTIONS = [
    { value: 'owner', label: 'Only me (the owner)', icon: 'key' },
    { value: 'anyone', label: 'Anyone signed in', icon: 'globe' },
  ]
  let inst = $state(null)
  let newOwner = $state('')
  let busy = $state(false)

  async function patch(body, message) {
    busy = true
    try { inst = await svc.patch('/instance', body); notify(message, 'success') } catch (e) { notify(e.message, 'error') } finally { busy = false }
  }
  async function transfer(e) {
    e.preventDefault()
    const email = newOwner.trim()
    if (!(await confirmDialog({ title: 'Transfer the ownership', message: `${email} becomes the owner of this templaitor, and you lose the owner's powers (you keep your application memberships).`, okLabel: 'Transfer', danger: true }))) return
    try { await svc.post('/instance/owner', { email }); location.href = '/' } catch (err) { notify(err.message, 'error') }
  }
  onMount(async () => { try { inst = await svc.get('/instance') } catch (e) { notify(e.message, 'error') } })
</script>

{#if inst}
  <h3 id="signup-title">Who signs in</h3>
  <Choice label="Who signs in" value={inst.signup} options={SIGNUP_OPTIONS} disabled={busy}
    onchange={(v) => patch({ signup: v }, v === 'open' ? 'Anyone with an email can sign in' : 'Only invited emails can sign in')} />
  <p class="note">With invited emails only, people sign in once an admin of an application invites them (existing users always can). The configuration's default is <b>{inst.signupDefault}</b>.</p>

  <h3>Who creates applications</h3>
  <Choice label="Who creates applications" value={inst.appCreation} options={CREATION_OPTIONS} disabled={busy}
    onchange={(v) => patch({ appCreation: v }, v === 'anyone' ? 'Anyone signed in can create applications' : 'Only you create applications')} />
  <p class="note">When anyone signed in may create applications, they become the admin of the ones they create and may delete them.</p>

  <h3 class="danger-zone">Transfer the ownership</h3>
  <p class="note">The owner is now <b>{inst.owner?.email ?? session.user.email}</b>. The new owner needs an account here (they have signed in once). You can get the ownership back from the server with <code>templaitor owner --email …</code>.</p>
  <form class="row" onsubmit={transfer}>
    <input type="email" required placeholder="new-owner@company.com" aria-label="Email of the new owner" bind:value={newOwner} />
    <button class="danger" disabled={busy}>Transfer</button>
  </form>
{/if}
