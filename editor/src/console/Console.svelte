<script>
  // Console shell: picks the page from the path (each page is a full navigation, no client router).
  // The server redirects signed-out visitors to /login/ and everything to /setup/ until the instance has an owner.
  import { onMount } from 'svelte'
  import Icon from '../components/Icon.svelte'
  import DialogHost from '../components/DialogHost.svelte'
  import Toast from '../components/Toast.svelte'
  import { session } from '../lib/service.svelte.js'
  import { toasts } from '../lib/notify.svelte.js'
  import logo from '../../../assets/brand/logo.svg'
  import Login from './pages/Login.svelte'
  import Setup from './pages/Setup.svelte'
  import Dashboard from './pages/Dashboard.svelte'
  import Account from './pages/Account.svelte'
  import History from './pages/History.svelte'
  import Admin from './pages/Admin.svelte'
  import NotFound from './pages/NotFound.svelte'

  const PAGES = {
    '/': { component: Dashboard, title: 'Dashboard', nav: true },
    '/history/': { component: History, title: 'Send history', nav: true, app: true },
    '/admin/': { component: Admin, title: 'Admin', nav: true },
    '/account/': { component: Account, title: 'Account', nav: true },
    '/login/': { component: Login, title: 'Sign in', bare: true },
    '/setup/': { component: Setup, title: 'Set up', bare: true, noSession: true },
  }
  const path = location.pathname.endsWith('/') ? location.pathname : `${location.pathname}/`
  const page = PAGES[path] ?? { component: NotFound, title: 'Page not found', nav: true }
  const NAV = [['/', 'Dashboard', 'layout'], ['/editor/', 'Editor', 'pencil'], ['/history/', 'History', 'history'], ['/admin/', 'Admin', 'settings'], ['/account/', 'Account', 'key']]

  /** Makes another application the active one (the editor, the history and the admin pages follow it) */
  async function switchApp(e) {
    const id = e.currentTarget.value
    if (id && id !== session.activeApp?.id) await session.switchApp(id)
  }

  let ready = $state(!!page.noSession)
  onMount(async () => {
    // the hosted editor used to live at `/`: its links (`/#…`) open the editor
    if (path === '/' && location.hash.length > 1) { location.replace(`/editor/${location.hash}`); return }
    if (page.noSession) return
    await session.load()
    // signed out on a page that needs a session (e.g. it expired while the page was open)
    if (!page.bare && !session.user) { location.href = `/login/?next=${encodeURIComponent(location.pathname)}`; return }
    ready = true
  })
  $effect(() => { document.title = `${page.title} · ${session.appName}` })
</script>

{#if page.bare}
  <main class="bare">
    <div class="card">
      <div class="brand"><img src={logo} width="28" height="28" alt="" /><b>templ<span class="ai">ai</span>tor</b></div>
      {#if ready}<page.component />{/if}
    </div>
  </main>
{:else}
  <header class="top">
    <a class="brand" href="/"><img src={logo} width="24" height="24" alt="" /><b>templ<span class="ai">ai</span>tor</b></a>
    <nav aria-label="Console">
      {#each NAV as [href, label, icon]}
        <a {href} aria-current={href === path ? 'page' : undefined}><Icon name={icon} size={14} /> {label}</a>
      {/each}
    </nav>
    {#if session.apps.length > 1}
      <label class="switch"><span class="muted">Application</span>
        <select value={session.activeApp?.id} onchange={switchApp}>
          {#each session.apps as a (a.id)}<option value={a.id}>{a.name}</option>{/each}
        </select>
      </label>
    {/if}
    {#if session.user}
      <span class="who muted">{session.user.email}{session.isOwner ? ' · owner' : ''}</span>
      <button class="ghost" onclick={() => session.logout()}>Sign out</button>
    {/if}
  </header>
  <main class="page console" id="main">
    {#if ready}<page.component />{/if}
  </main>
{/if}
<DialogHost />
<Toast toast={toasts.current} />

<style>
  .bare { min-height: 100%; display: grid; place-items: center; padding: 24px 16px; }
  .card { width: 100%; max-width: 440px; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 24px; }
  .brand { display: flex; align-items: center; gap: 8px; font-size: 18px; color: inherit; text-decoration: none; }
  .card .brand { margin-bottom: 16px; }
  .brand .ai { background: linear-gradient(90deg, #8b5cf6, #ec4899); -webkit-background-clip: text; background-clip: text; color: transparent; }
  .top { display: flex; align-items: center; gap: 16px; padding: 8px 20px; background: var(--panel); border-bottom: 1px solid var(--border); flex-wrap: wrap; }
  nav { display: flex; gap: 4px; flex: 1; flex-wrap: wrap; }
  nav a { display: inline-flex; align-items: center; gap: 6px; padding: 6px 10px; border-radius: var(--radius); color: #3f3f46; text-decoration: none; font-weight: 500; }
  nav a:hover { background: #f4f4f5; }
  nav a[aria-current="page"] { background: var(--accent-soft); color: #3730a3; }
  nav a:focus-visible, .brand:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .who { font-size: 12px; }
  .switch { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; }
  .switch select { padding: 4px 6px; max-width: 200px; }
  .page { max-width: 1080px; margin: 0 auto; padding: 24px 20px 48px; }
  .page :global(h1) { font-size: 20px; margin: 0 0 16px; }
  .page :global(h2) { font-size: 15px; margin: 24px 0 10px; }
</style>
