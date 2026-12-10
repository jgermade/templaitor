<script>
  import Icon from './components/Icon.svelte'
  import StatusIcon from './components/StatusIcon.svelte'
  import Checkbox from './components/Checkbox.svelte'
  import { onMount } from 'svelte'
  import Topbar from './views/Topbar.svelte'
  import Sidebar from './views/Sidebar.svelte'
  import Canvas from './views/Canvas.svelte'
  import Inspector from './views/Inspector.svelte'
  import LibraryPanel from './views/LibraryPanel.svelte'
  import CodeView from './views/CodeView.svelte'
  import PdfView from './views/PdfView.svelte'
  import CompareView from './views/CompareView.svelte'
  import A11yReport from './views/A11yReport.svelte'
  import NewTemplateDialog from './views/NewTemplateDialog.svelte'
  import Toast from './components/Toast.svelte'
  import DialogHost from './components/DialogHost.svelte'
  import { store } from './stores/editor.svelte.js'
  import { panels, PANEL_DEFAULTS } from './stores/panels.svelte.js'
  import Splitter from './components/Splitter.svelte'
  import { api } from './lib/api.js'
  import { session } from './lib/service.svelte.js'

  let error = $state(null)
  let showNew = $state(false)
  let showIssues = $state(false)
  let showText = $state(false)

  // side panels: resizable, remembered; the canvas keeps at least CENTER_MIN px
  const CENTER_MIN = 360
  let vw = $state(typeof innerWidth === 'number' ? innerWidth : 1440)
  $effect(() => { void panels.left; void panels.right; panels.save() })

  // hosted service: signing in and choosing an application happen in the console (local mode: straight to
  // the editor)
  const gated = $derived(session.isService && (!session.user || !session.activeApp))
  onMount(async () => {
    await session.load()
    if (session.isService && !session.user) location.href = `/login/?next=${encodeURIComponent('/editor/' + location.hash)}`
    else if (gated) location.href = '/'
    else store.init().catch((e) => (error = e.message))
  })

  // Preview: recomputed (debounced) on any change of the draft
  let seq = 0
  $effect(() => {
    if (!store.doc) return
    const draft = {
      kind: store.kind,
      mjml: store.doc.mjml,
      yml: store.doc.yml,
      data: store.doc.data,
      lang: store.lang,
      mode: store.view === 'design' ? 'design' : 'preview',
    }
    void store.previewNonce
    const n = ++seq
    const t = setTimeout(async () => {
      store.loadingPreview = true
      try {
        const r = await api.preview(draft)
        if (n === seq) store.preview = r
      } catch (e) {
        if (n === seq) store.preview = { ...store.preview, errors: [e.message] }
      } finally {
        if (n === seq) store.loadingPreview = false
      }
    }, 160)
    return () => clearTimeout(t)
  })

  const issues = $derived([
    ...(store.preview.errors || []).map(m => ({ level: 'error', m })),
    ...(store.preview.warnings || []).map(m => ({ level: 'warn', m })),
    ...store.missing.map(x => ({ level: 'warn', m: `Missing $t('${x.key}') in ${x.lang}` })),
  ])
  const issueErrors = $derived(issues.filter(i => i.level === 'error').length)

  function isTyping(e) {
    const t = e.target
    return t.closest?.('input, textarea, select, .cm-editor, [contenteditable="true"]')
  }

  function onKeydown(e) {
    const mod = e.metaKey || e.ctrlKey
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); store.save(); return }
    if (isTyping(e)) return
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? store.redo() : store.undo() }
    else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); store.redo() }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && store.selectedId && store.view === 'design') { e.preventDefault(); store.removeSelected() }
    else if (e.key === 'Escape') store.selectedId = null
  }

  function onBeforeUnload(e) {
    if (store.dirty) { e.preventDefault(); e.returnValue = '' }
  }
</script>

<svelte:window bind:innerWidth={vw} onkeydown={onKeydown} onbeforeunload={onBeforeUnload} />

{#if session.mode === 'unknown'}
  <div class="fatal muted" aria-busy="true">Loading…</div>
{:else if gated}
  <div class="fatal muted" aria-busy="true">Opening the dashboard…</div>
{:else if error}
  <div class="fatal">
    <h2>Could not load the project</h2>
    <p class="mono">{error}</p>
  </div>
{:else}
  <div class="app">
    <Topbar onnew={() => (showNew = true)} />

    {#if store.doc && store.view !== 'code'}
      <div class="subject">
        <span class="label">{store.isComponent ? 'Component' : store.isLayout ? 'Layout' : store.isPdf ? 'Title' : 'Subject'}</span>
        {#if store.isComponent}
          <span class="rendered muted"><Icon name="component" size={12} /> {store.doc.name} — preview with the layout &lt;mj-head&gt;</span>
        {:else if store.isLayout}
          <span class="rendered muted"><Icon name="layout" size={13} /> {store.doc.id} — the dashed slot is <code>$content</code>, where each template goes</span>
        {:else if store.view === 'design'}
          <input
            value={store.i18n.subject?.[store.lang] ?? ''}
            placeholder={store.isPdf ? `Document title (${store.lang})` : `Email subject (${store.lang})`}
            oninput={(e) => store.setSubject(store.lang, e.currentTarget.value)}
          />
        {:else}
          <span class="rendered">{store.preview.subject}</span>
        {/if}
        {#if store.loadingPreview}<span class="spinner" aria-label="Updating"></span>{/if}
        <span class="grow"></span>
        {#if store.attachments.length && store.preview.attachments?.length}
          <ul class="attachments" aria-label="Attachments">
            {#each store.preview.attachments as a (a.index)}
              <li><button class="ghost chip" onclick={() => store.openAttachment(a.index)} title={a.type === 'url' ? a.url : `${a.template} (${a.locale}) rendered with the demo data`}><Icon name="paperclip" size={14} /> {a.filename}</button></li>
            {/each}
          </ul>
        {/if}
        {#if store.preview.a11yReport}
          {@const vp = store.view === 'pdf' && store.pdfValidation?.status === 'done' && !store.pdfValidation.stale ? store.pdfValidation.result : null}
          {@const fails = store.preview.a11yReport.checks.filter(c => c.status === 'fail').length + (vp && !vp.compliant ? 1 : 0)}
          {@const warns = store.preview.a11yReport.checks.filter(c => c.status === 'warn').length}
          <button class="ghost a11y" class:bad={fails} class:warn={!fails && warns} onclick={() => { if (store.view !== 'preview' && store.view !== 'pdf') store.view = 'preview' }} title="Accessibility report (WCAG 2.1 AA)">
            <StatusIcon mark="a11y" status={fails ? 'fail' : warns ? 'warn' : 'pass'} size={22} label={fails ? `Accessibility: ${fails} failing` : warns ? `Accessibility: ${warns} warnings` : 'Accessibility: passes'} />
            {#if fails}{fails}{:else if warns}{warns}{/if}
          </button>
        {/if}
        <div class="issues-wrap">
          <button class="ghost issues" class:has={issues.length} class:bad={issueErrors} aria-expanded={showIssues && !!issues.length}
            onclick={() => (showIssues = !showIssues)} title="MJML compilation: errors, warnings and missing translations">
            <StatusIcon mark="mjml" size={22} status={issueErrors ? 'fail' : issues.length ? 'warn' : 'pass'}
              label={issues.length ? `MJML: ${issues.length} issue(s)` : 'MJML: compiles without issues'} />
            {#if issues.length}{issues.length}{/if}
          </button>
          {#if showIssues && issues.length}
            <ul class="issue-list">
              {#each issues as i}<li class={i.level}>{i.m}</li>{/each}
            </ul>
          {/if}
        </div>
        <button class="ghost tab-btn" onclick={() => store.openPreviewTab()} title="Open the preview in a new tab (a URL you can reload and share)" aria-label="Open the preview in a new tab">
          <Icon name="eye" size={15} /><span>Preview</span><Icon name="external" size={11} />
        </button>
        {#if !store.isPdf}<Checkbox class="text-toggle" bind:checked={showText}>text</Checkbox>{/if}
      </div>
    {/if}

    <main>
      {#if !store.doc}
        <div class="empty-state">
          {#if store.project && !store.templates.length}
            <p>There are no templates in <code>{store.project.templatesDir}/</code>.</p>
            <button class="primary" onclick={() => (showNew = true)}>Create the first template</button>
          {:else}
            <p class="muted">Loading…</p>
          {/if}
        </div>
      {:else if store.view === 'code'}
        <CodeView />
      {:else if store.view === 'compare'}
        <CompareView />
      {:else}
        {@const report = store.view === 'preview' || store.view === 'pdf'}
        {@const right = (store.view === 'design' && !showText) || report}
        <div class="layout" class:with-inspector={right} style:--left={`${panels.left}px`} style:--right={`${panels.right}px`}>
          <Sidebar />
          <div class="split-at-left">
            <Splitter side="left" bind:value={panels.left} initial={PANEL_DEFAULTS.left} min={240}
              max={Math.max(240, vw - (right ? panels.right : 0) - CENTER_MIN)} label="Resize the structure panel" />
          </div>
          <div class="center">
            {#if store.view === 'pdf'}
              <PdfView />
            {:else if showText && !store.isPdf}
              <pre class="text">{store.preview.text}</pre>
            {:else}
              <Canvas mode={store.view === 'design' ? 'design' : 'preview'} />
            {/if}
          </div>
          {#if report}
            <A11yReport />
          {:else if store.view === 'design' && !showText}
            <!-- always there in Design: the selection's inspector, or the blocks and components to add -->
            {#if store.selected}<Inspector />{:else}<LibraryPanel />{/if}
          {/if}
          {#if right}
            <div class="split-at-right">
              <Splitter side="right" bind:value={panels.right} initial={PANEL_DEFAULTS.right} min={260}
                max={Math.max(260, vw - panels.left - CENTER_MIN)} label="Resize the side panel" />
            </div>
          {/if}
        </div>
      {/if}
    </main>
  </div>
{/if}

<NewTemplateDialog bind:open={showNew} />
<Toast toast={store.toast} />
<DialogHost />

<style>
  .app { display: flex; flex-direction: column; height: 100vh; }
  main { flex: 1; min-height: 0; }
  .layout { position: relative; display: grid; grid-template-columns: var(--left) minmax(0, 1fr); height: 100%; min-height: 0; }
  .layout.with-inspector { grid-template-columns: var(--left) minmax(0, 1fr) var(--right); }
  /* the splitters are out of the grid flow, on the panels' inner edges */
  .split-at-left, .split-at-right { position: absolute; top: 0; bottom: 0; width: 0; }
  .split-at-left { left: var(--left); }
  .split-at-right { right: var(--right); }
  .a11y { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; padding: 1px 6px; color: var(--ok); font-weight: 600; }
  .a11y.warn { color: var(--warn); }
  .a11y.bad { color: var(--danger); }
  .center { min-width: 0; min-height: 0; overflow: auto; background: #f4f4f5; }
  .subject {
    display: flex; align-items: center; gap: 14px; height: 52px; padding: 0 20px; flex: none;
    background: #f4f4f5; border-bottom: 1px solid #e4e4e7; font-size: 15px;
  }
  .subject .label { color: #3f3f46; min-width: 76px; }
  .subject input { flex: 1; max-width: 760px; border-color: transparent; background: transparent; font-size: 15px; padding: 4px 6px; }
  .subject input:hover { border-color: var(--border); background: #fff; }
  .attachments { display: flex; gap: 4px; list-style: none; margin: 0; padding: 0; min-width: 0; overflow: hidden; }
  .attachments .chip { font-size: 12px; padding: 2px 8px; border: 1px solid var(--border); border-radius: 999px; white-space: nowrap; max-width: 220px; overflow: hidden; text-overflow: ellipsis; }
  .subject .rendered { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .grow { flex: 1; }
  .tab-btn { padding: 3px 8px; color: #3f3f46; display: inline-flex; align-items: center; gap: 5px; font-size: 12px; font-weight: 500; }
  .tab-btn :global(.icon:last-child) { color: #71717a; }
  .subject :global(.text-toggle) { color: #3f3f46; }
  .spinner { width: 12px; height: 12px; flex: none; border: 2px solid #c7d2fe; border-top-color: var(--accent); border-radius: 50%; animation: spin .7s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  .issues-wrap { position: relative; display: flex; align-items: center; }
  .issues { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; font-weight: 600; padding: 1px 6px; color: var(--ok); }
  .issues.has { color: var(--warn); }
  .issues.bad { color: var(--danger); }
  .issue-list {
    position: absolute; right: 0; top: 30px; margin: 0; padding: 8px 12px; list-style: none; z-index: 20;
    background: #fff; border: 1px solid var(--border); border-radius: 8px; box-shadow: 0 8px 24px rgba(0,0,0,.12);
    max-height: 50vh; overflow: auto; width: min(520px, 90vw); font-size: 12px;
  }
  .issue-list li { padding: 3px 0; }
  .issue-list .error { color: var(--danger); }
  .issue-list .warn { color: var(--warn); }
  pre.text {
    margin: 24px auto; max-width: 680px; background: #fff; border: 1px solid var(--border); border-radius: 8px;
    padding: 20px 24px; white-space: pre-wrap; font: 13px/1.6 var(--mono);
  }
  .empty-state { display: grid; place-content: center; gap: 12px; height: 100%; text-align: center; }
  .fatal { padding: 40px; }
</style>
