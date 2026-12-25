<script>
  // Members and invitations of the active application (members see the list and may leave)
  import { onMount } from 'svelte'
  import Choice from '../../components/Choice.svelte'
  import { session, svc } from '../../lib/service.svelte.js'
  import { confirmDialog } from '../../lib/dialogs.svelte.js'
  import { notify } from '../../lib/notify.svelte.js'

  const ROLE_OPTIONS = [
    { value: 'member', label: 'Member', icon: 'pencil', title: 'Edits templates and reads the send history' },
    { value: 'admin', label: 'Admin', icon: 'settings', title: 'Also manages members, email services and API access' },
  ]
  const app = session.activeApp
  const base = `/apps/${app.id}`
  let data = $state({ members: [], invitations: [] })
  let email = $state('')
  let role = $state('member')
  let busy = $state(false)

  const reload = async () => { data = await svc.get(`${base}/members`) }
  async function run(fn) {
    busy = true
    try { await fn() } catch (e) { notify(e.message, 'error') } finally { busy = false }
  }
  const invite = (e) => {
    e.preventDefault()
    run(async () => {
      await svc.post(`${base}/invitations`, { email, role })
      notify(`Invitation sent to ${email}`, 'success')
      email = ''
      await reload()
    })
  }
  const setRole = (m, r) => run(async () => { await svc.patch(`${base}/members/${m.id}`, { role: r }); await reload() })
  const remove = (m) => run(async () => {
    const self = m.id === session.user.id
    if (!(await confirmDialog({ title: self ? 'Leave application' : 'Remove member', message: self ? `You will lose access to ${app.name}.` : m.email, okLabel: self ? 'Leave' : 'Remove', danger: true }))) return
    await svc.del(`${base}/members/${m.id}`)
    if (self) location.href = '/'
    else await reload()
  })
  const cancel = (i) => run(async () => { await svc.del(`${base}/invitations/${i.id}`); await reload() })
  onMount(() => { reload().catch(e => notify(e.message, 'error')) })
</script>

<div class="scroll">
<table class="data">
  <thead><tr><th scope="col">Email</th><th scope="col">Role</th><th scope="col"><span class="sr">Actions</span></th></tr></thead>
  <tbody>
    {#each data.members as m (m.id)}
      <tr>
        <td>{m.email}{m.id === session.user.id ? ' (you)' : ''}</td>
        <td>
          {#if session.isAdmin && m.id !== session.user.id}
            <Choice label={`Role of ${m.email}`} size="sm" value={m.role} options={ROLE_OPTIONS} disabled={busy} onchange={(r) => setRole(m, r)} />
          {:else}{m.role}{/if}
        </td>
        <td>{#if session.isAdmin || m.id === session.user.id}<button class="ghost danger" onclick={() => remove(m)} disabled={busy}>{m.id === session.user.id ? 'Leave' : 'Remove'}</button>{/if}</td>
      </tr>
    {:else}<tr><td colspan="3" class="muted">No members{session.isOwner ? ' (you administer it as the owner)' : ''}</td></tr>{/each}
  </tbody>
</table>
</div>

{#if session.isAdmin}
  {#if data.invitations.length}
    <h3>Pending invitations</h3>
    <ul class="list">
      {#each data.invitations as i (i.id)}<li><span>{i.email} <span class="muted">· {i.role}</span></span><button class="ghost danger" onclick={() => cancel(i)} disabled={busy}>Cancel</button></li>{/each}
    </ul>
  {/if}
  <h3>Invite</h3>
  <form class="row" onsubmit={invite}>
    <input type="email" required placeholder="email@company.com" aria-label="Email to invite" bind:value={email} />
    <Choice label="Role" size="sm" bind:value={role} options={ROLE_OPTIONS} />
    <button class="primary" disabled={busy}>Invite</button>
  </form>
  <p class="note">They sign in with that email (code or passkey) and join automatically. <b>Member</b>: edits templates, sends tests and reads the send history. <b>Admin</b>: also manages the application, its members, SMTP and API access. The owner of this templaitor administers every application.</p>
{/if}
