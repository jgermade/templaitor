<script>
  // Admin: the active application (settings, members, email services, bounces, API access) and, for the owner, the instance
  // (applications, users, shared email services, system SMTP, who signs up and creates applications, ownership). Section in the hash.
  import { onMount } from 'svelte'
  import { session } from '../../lib/service.svelte.js'
  import AppSettings from '../admin/AppSettings.svelte'
  import Members from '../admin/Members.svelte'
  import Services from '../admin/Services.svelte'
  import Bounces from '../admin/Bounces.svelte'
  import ApiAccess from '../admin/ApiAccess.svelte'
  import InstanceApps from '../admin/InstanceApps.svelte'
  import Users from '../admin/Users.svelte'
  import SystemSmtp from '../admin/SystemSmtp.svelte'
  import Access from '../admin/Access.svelte'

  const app = session.activeApp
  const GROUPS = [
    app && {
      title: app.name,
      sections: [
        { id: 'application', label: 'Application', component: AppSettings },
        { id: 'members', label: 'Members', component: Members },
        ...(session.isAdmin ? [{ id: 'services', label: 'Email services', component: Services }, { id: 'bounces', label: 'Bounces', component: Bounces }, { id: 'api', label: 'API access', component: ApiAccess }] : []),
      ],
    },
    session.isOwner && {
      title: 'Instance',
      sections: [
        { id: 'apps', label: 'Applications', component: InstanceApps },
        { id: 'users', label: 'Users', component: Users },
        { id: 'shared-services', label: 'Shared email services', component: Services, props: { shared: true } },
        { id: 'system-smtp', label: 'System SMTP', component: SystemSmtp },
        { id: 'access', label: 'Access and ownership', component: Access },
      ],
    },
  ].filter(Boolean)
  const all = GROUPS.flatMap(g => g.sections)
  const pick = () => all.find(s => s.id === location.hash.slice(1)) ?? all[0]
  let current = $state(pick())

  onMount(() => {
    const onHash = () => { current = pick() }
    addEventListener('hashchange', onHash)
    return () => removeEventListener('hashchange', onHash)
  })
  $effect(() => { document.title = `${current ? `${current.label} · ` : ''}Admin · ${session.appName}` })
</script>

<h1>Admin</h1>
{#if !all.length}
  <p class="box">Choose or create an application first, on the <a href="/">dashboard</a>.</p>
{:else}
  <div class="layout">
    <nav aria-label="Admin sections">
      {#each GROUPS as g}
        <h2>{g.title}</h2>
        <ul>
          {#each g.sections as s (s.id)}
            <li><a href={`/admin/#${s.id}`} aria-current={s.id === current.id ? 'page' : undefined}>{s.label}</a></li>
          {/each}
        </ul>
      {/each}
    </nav>
    <section aria-labelledby="section-title">
      <h2 id="section-title" class="stitle">{current.label}</h2>
      {#key current.id}<current.component {...current.props} />{/key}
    </section>
  </div>
{/if}

<style>
  .layout { display: grid; grid-template-columns: 200px 1fr; gap: 24px; align-items: start; }
  nav h2 { font-size: 12px !important; text-transform: uppercase; letter-spacing: .04em; color: #52525b; margin: 0 0 6px !important; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  nav ul { list-style: none; padding: 0; margin: 0 0 18px; display: grid; gap: 2px; }
  nav a { display: block; padding: 6px 10px; border-radius: var(--radius); color: #3f3f46; text-decoration: none; }
  nav a:hover { background: #f4f4f5; }
  nav a[aria-current="page"] { background: var(--accent-soft); color: #3730a3; font-weight: 500; }
  nav a:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  section { min-width: 0; }
  .stitle { margin-top: 0 !important; font-size: 17px !important; }
  @media (max-width: 720px) { .layout { grid-template-columns: minmax(0, 1fr); } }
</style>
