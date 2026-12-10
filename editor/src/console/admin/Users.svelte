<script>
  // Users of the instance (owner): who has an account, their applications, last sign-in; delete an account
  import { onMount } from 'svelte'
  import { session, svc } from '../../lib/service.svelte.js'
  import { confirmDialog } from '../../lib/dialogs.svelte.js'
  import { notify } from '../../lib/notify.svelte.js'
  import { when } from '../messages.js'

  let users = $state([])
  let filter = $state('')
  const load = async () => { users = await svc.get('/instance/users') }
  const shown = $derived(users.filter(u => !filter.trim() || `${u.email} ${u.name}`.toLowerCase().includes(filter.trim().toLowerCase())))
  async function remove(u) {
    if (!(await confirmDialog({ title: 'Delete user', message: `${u.email} loses access to every application and is signed out. They can sign in again later if sign-up is open or they are invited.`, okLabel: 'Delete', danger: true }))) return
    try { await svc.del(`/instance/users/${u.id}`); notify(`${u.email} deleted`, 'success'); await load() } catch (e) { notify(e.message, 'error') }
  }
  onMount(() => { load().catch(e => notify(e.message, 'error')) })
</script>

<label class="field search"><span>Find a user</span><input type="search" placeholder="email or name" bind:value={filter} /></label>
<div class="scroll">
<table class="data">
  <caption class="sr">{shown.length} of {users.length} users</caption>
  <thead><tr><th scope="col">Email</th><th scope="col">Name</th><th scope="col">Applications</th><th scope="col">Last sign-in</th><th scope="col"><span class="sr">Actions</span></th></tr></thead>
  <tbody>
    {#each shown as u (u.id)}
      <tr>
        <td>{u.email}{u.owner ? ' (owner)' : ''}{u.id === session.user.id ? ' (you)' : ''}</td>
        <td>{u.name || '—'}</td>
        <td>{u.apps}</td>
        <td>{u.lastLoginAt ? when(u.lastLoginAt) : 'never'}</td>
        <td>{#if !u.owner}<button class="ghost danger" onclick={() => remove(u)} aria-label={`Delete ${u.email}`}>Delete</button>{/if}</td>
      </tr>
    {:else}<tr><td colspan="5" class="muted">{users.length ? 'No user matches' : 'Loading…'}</td></tr>{/each}
  </tbody>
</table>
</div>

<style>
  .search { max-width: 320px; }
</style>
