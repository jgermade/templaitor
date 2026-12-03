<script>
  import CodeEditor from '../components/CodeEditor.svelte'
  import Canvas from './Canvas.svelte'
  import Choice from '../components/Choice.svelte'
  import Icon from '../components/Icon.svelte'
  import { store, SYNTAX_LABELS } from '../stores/editor.svelte.js'
  import { api } from '../lib/api.js'
  import { confirmDialog, promptDialog } from '../lib/dialogs.svelte.js'

  let tab = $state('mjml')
  let auxPath = $state(null)
  let aux = $state({ content: '', saved: '' })

  const name = $derived(store.doc?.name)
  const TABS = $derived([
    ['mjml', `${name}.mjml`],
    ['yml', `${name}.yml`],
    ['data', `${name}.json5`],
    ...(store.isTemplate ? [['output', 'Output']] : []),
    ['files', 'Layouts and shared files'],
  ])

  // ── Compiled output (what `Compile` writes), in the chosen syntax ──
  let part = $state('html')
  let output = $state({ html: '', text: '', subject: '', warnings: [], error: null })
  const PARTS = $derived(store.isPdf
    ? [{ value: 'html', label: 'HTML', icon: 'code' }]
    : [{ value: 'html', label: 'HTML', icon: 'code' }, { value: 'text', label: 'Text', icon: 'text' }, { value: 'subject', label: 'Subject', icon: 'email' }])
  const SYNTAXES = Object.entries(SYNTAX_LABELS).map(([value, label]) => ({ value, label, icon: 'code', title: `${label} template syntax` }))
  const syntaxWarnings = $derived(output.warnings.filter(w => w.startsWith('Django: ')).map(w => w.slice(8)))

  $effect(() => {
    if (tab !== 'output' || !store.doc) return
    const draft = { kind: store.kind, mjml: store.doc.mjml, yml: store.doc.yml, data: store.doc.data, lang: store.lang, mode: 'raw', syntax: store.outputSyntax }
    let cancelled = false
    const t = setTimeout(() => {
      api.preview(draft).then(
        (r) => { if (!cancelled) output = { html: r.html, text: r.text, subject: r.subject, warnings: r.warnings || [], error: null } },
        (e) => { if (!cancelled) output = { ...output, error: e.message } },
      )
    }, 250)
    return () => { cancelled = true; clearTimeout(t) }
  })
  $effect(() => { if (store.isPdf && part !== 'html') part = 'html' })
  $effect(() => { if (tab === 'output' && !store.isTemplate) tab = 'mjml' })

  $effect(() => {
    if (tab === 'files' && !auxPath && store.project?.files?.length) openAux(store.project.files[0])
  })

  async function openAux(path) {
    if (aux.content !== aux.saved && !(await confirmDialog({ title: 'Unsaved changes', message: `${auxPath} has unsaved changes. Discard them?`, okLabel: 'Discard', danger: true }))) return
    const f = await api.file(path)
    auxPath = path
    aux = { content: f.content, saved: f.content }
  }

  async function saveAux() {
    try {
      await api.saveFile(auxPath, aux.content)
      aux = { ...aux, saved: aux.content }
      store.notify(`Saved ${auxPath}`)
      store.previewNonce++
      if (auxPath.endsWith('.yml')) store.refreshTemplates()
    } catch (e) { store.notify(e.message, 'error') }
  }

  const langOf = (p) => (p?.endsWith('.mjml') ? 'xml' : p?.match(/\.ya?ml$/) ? 'yaml' : 'json5')
</script>

<div class="code">
  <div class="editor">
    <nav>
      {#each TABS as [id, label]}
        <button class="tab" class:active={tab === id} onclick={() => (tab = id)}>{label}</button>
      {/each}
    </nav>
    <div class="cm">
      {#if tab === 'mjml'}
        <CodeEditor lang="xml" value={store.doc.mjml} onchange={(v) => store.update({ mjml: v }, 'code:mjml')} onsave={() => store.save()} />
      {:else if tab === 'yml'}
        <CodeEditor lang="yaml" value={store.doc.yml} onchange={(v) => store.update({ yml: v }, 'code:yml')} onsave={() => store.save()} />
      {:else if tab === 'data'}
        <CodeEditor lang="json5" value={store.doc.data} onchange={(v) => store.update({ data: v }, 'code:data')} onsave={() => store.save()} />
      {:else if tab === 'output'}
        <div class="auxbar">
          <Choice label="Output syntax" size="sm" value={store.outputSyntax} options={SYNTAXES} onchange={(v) => store.setSyntax(v)} />
          <Choice label="Part" size="sm" bind:value={part} options={PARTS} />
          <span class="grow"></span>
          <span class="muted small">Read-only · what Compile writes</span>
        </div>
        {#if output.error}
          <p class="note error" role="alert"><Icon name="alert" size={14} /> {output.error}</p>
        {:else if syntaxWarnings.length}
          <div class="note warn" role="status">
            <Icon name="alert" size={14} />
            <div>
              <strong>Kept as Jinja2 (no Django equivalent):</strong>
              <ul>{#each syntaxWarnings as w}<li>{w}</li>{/each}</ul>
            </div>
          </div>
        {/if}
        {#key part}
          <CodeEditor lang={part === 'html' ? 'xml' : 'text'} value={output[part] ?? ''} readonly />
        {/key}
      {:else}
        <div class="auxbar">
          <select value={auxPath} onchange={(e) => openAux(e.currentTarget.value)}>
            {#each store.project?.files || [] as f}<option value={f}>{f}</option>{/each}
          </select>
          <span class="grow"></span>
          <button class="primary" disabled={aux.content === aux.saved} onclick={saveAux}>Save file</button>
        </div>
        {#key auxPath}
          {#if auxPath}
            <CodeEditor lang={langOf(auxPath)} value={aux.content} onchange={(v) => (aux.content = v)} onsave={saveAux} />
          {/if}
        {/key}
      {/if}
    </div>
  </div>
  <div class="live">
    <Canvas mode="preview" />
  </div>
</div>

<style>
  .code { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); height: 100%; min-height: 0; }
  .editor { display: flex; flex-direction: column; min-height: 0; border-right: 1px solid var(--border); background: var(--panel); }
  nav { display: flex; gap: 2px; padding: 6px 8px 0; border-bottom: 1px solid var(--border); background: var(--panel-2); }
  .tab { border-radius: 6px 6px 0 0; border-bottom: 0; background: transparent; font-family: var(--mono); font-size: 12px; }
  .tab.active { background: #fff; border-color: var(--border); position: relative; top: 1px; }
  .cm { flex: 1; min-height: 0; display: flex; flex-direction: column; }
  .cm > :global(.cm-host) { flex: 1; }
  .auxbar { display: flex; gap: 8px; padding: 6px 8px; border-bottom: 1px solid var(--border); }
  .grow { flex: 1; }
  .auxbar { align-items: center; flex-wrap: wrap; }
  .small { font-size: 12px; }
  .note { display: flex; gap: 6px; align-items: flex-start; margin: 0; padding: 6px 10px; font-size: 12px; border-bottom: 1px solid var(--border); }
  .note ul { margin: 2px 0 0; padding-left: 16px; }
  .note.warn { background: #fffbeb; color: #78350f; }
  .note.error { background: #fef2f2; color: #991b1b; }
  .live { min-height: 0; }
</style>
