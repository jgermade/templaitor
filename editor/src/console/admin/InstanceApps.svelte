<script>
  // Every application of the instance (owner): open one, create one
  import { onMount } from 'svelte'
  import Icon from '../../components/Icon.svelte'
  import { session, svc } from '../../lib/service.svelte.js'
  import { promptDialog } from '../../lib/dialogs.svelte.js'
  import { notify } from '../../lib/notify.svelte.js'

  let apps = $state([])
  const load = async () => { apps = (await svc.get('/instance')).apps }
  /** Makes it the active application and opens its admin */
  const manage = async (a) => {
    await svc.post(`/apps/${a.id}/activate`)
    location.hash = '#application'
    location.reload()
  }
  async function create() {
    const name = await promptDialog({ title: 'New application', label: 'Name', okLabel: 'Create' })
    if (!name) return
    try { await svc.post('/apps', { name }); location.hash = '#application'; location.reload() } catch (e) { notify(e.message, 'error') }
  }
  onMount(() => { load().catch(e => notify(e.message, 'error')) })
</script>

<div class="scroll">
<table class="data">
  <thead><tr><th scope="col">Name</th><th scope="col">Slug</th><th scope="col">Members</th><th scope="col">Created</th><th scope="col"><span class="sr">Actions</span></th></tr></thead>
  <tbody>
    {#each apps as a (a.id)}
      <tr>
        <td>{a.name}</td><td class="mono">{a.slug}</td><td>{a.members}</td><td>{new Date(a.created_at).toLocaleDateString()}</td>
        <td>{#if a.id === session.activeApp?.id}<span class="muted">active</span>{:else}<button class="ghost" onclick={() => manage(a)} aria-label={`Manage ${a.name}`}>Manage</button>{/if}</td>
      </tr>
    {:else}<tr><td colspan="5" class="muted">No applications yet</td></tr>{/each}
  </tbody>
</table>
</div>
<button onclick={create}><Icon name="plus" size={13} /> New application</button>
