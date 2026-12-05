<script>
  import Icon from '../components/Icon.svelte'
  import Choice from '../components/Choice.svelte'
  // Real PDF of the draft with the demo data (re-rendered on edit) + engine and PDF/UA validation (a11y-pdf or veraPDF)
  import { untrack, onDestroy } from 'svelte'
  import { store } from '../stores/editor.svelte.js'
  import { api } from '../lib/api.js'

  let url = $state(null)
  let loading = $state(false)
  let error = $state(null)
  let note = $state(null) // e.g. the demo serves pre-generated PDFs
  let seq = 0

  const engines = $derived(store.project?.pdf?.engines || [])
  const configured = $derived(store.pdfSettings.engine || store.project?.pdf?.configured || 'auto')
  // validators installed here (a11y-pdf, veraPDF); the choice is shown when there are several
  const validators = $derived((store.project?.pdf?.validators || []).filter(v => v.available))
  const validator = $derived(validators.find(v => v.id === store.pdfValidator) ?? validators.find(v => v.id === store.project?.pdf?.defaultValidator) ?? validators[0] ?? null)
  const VALIDATOR_ICONS = { 'a11y-pdf': 'a11y', verapdf: 'check' }
  const draft = () => ({ kind: store.kind, name: store.doc.name, mjml: store.doc.mjml, yml: store.doc.yml, data: store.doc.data, lang: store.lang, engine: store.pdfEngine || undefined })

  let lastKey = null

  // Re-renders only when the draft (texts, language or engine) actually changes.
  // `url`, `loading`, etc. are read untracked so rendering never re-triggers itself.
  $effect(() => {
    if (!store.doc) return
    const d = draft()
    const key = JSON.stringify(d)
    if (key === untrack(() => lastKey)) return
    lastKey = key
    const n = ++seq
    const hasPdf = untrack(() => !!url)
    // the previous validation no longer matches the PDF (without subscribing to it)
    untrack(() => {
      const v = store.pdfValidation
      if (v?.status === 'done' && !v.stale && n > 1) store.pdfValidation = { ...v, stale: true }
    })
    const t = setTimeout(async () => {
      loading = true
      try {
        const { blob, engine, note: n2 } = await api.pdf(d)
        if (n !== seq) return
        const previous = url
        url = URL.createObjectURL(blob)
        if (previous) URL.revokeObjectURL(previous)
        store.pdfEngineUsed = engine
        note = n2
        error = null
      } catch (e) {
        if (n === seq) error = e.message
      } finally {
        if (n === seq) loading = false
      }
    }, hasPdf ? 900 : 0)
    return () => clearTimeout(t)
  })

  onDestroy(() => { if (url) URL.revokeObjectURL(url) })

  async function validate() {
    store.pdfValidation = { status: 'running' }
    try {
      const r = await api.validatePdf({ ...draft(), validator: validator?.id })
      store.pdfValidation = { status: 'done', result: r.validation, engine: r.engine, locale: r.locale }
    } catch (e) {
      store.pdfValidation = { status: 'error', error: e.message }
    }
  }
</script>

<div class="pdf">
  <div class="toolbar" role="toolbar" aria-label="PDF options">
    <label>
      Engine
      <select value={store.pdfEngine || ''} onchange={(e) => (store.pdfEngine = e.currentTarget.value || null)}>
        <option value="">Default ({configured})</option>
        {#each engines as e}
          <option value={e.id} disabled={!e.available}>{e.label}{e.pdfua ? ' · PDF/UA' : ' · no PDF/UA'}{e.available ? '' : ' (not installed)'}</option>
        {/each}
      </select>
    </label>
    {#if store.pdfEngineUsed}
      {@const used = engines.find(e => e.id === store.pdfEngineUsed)}
      <span class="badge" class:ok={used?.pdfua} class:no={used && !used.pdfua}>
        {used?.label ?? store.pdfEngineUsed}{used?.pdfua ? ' · PDF/UA-1' : ' · no PDF/UA'}
      </span>
    {/if}
    <span class="grow"></span>
    {#if validators.length > 1}
      <Choice label="PDF/UA validator" size="sm" value={validator?.id} onchange={(v) => (store.pdfValidator = v)}
        options={validators.map(v => ({ value: v.id, label: v.id === 'verapdf' ? 'veraPDF' : 'a11y-pdf', icon: VALIDATOR_ICONS[v.id], title: v.label }))} />
    {/if}
    <button onclick={validate} disabled={store.pdfValidation?.status === 'running' || !validator}
      title={validator ? `Validate with ${validator.label}` : 'No PDF validator available: install a11y-pdf or veraPDF (make verapdf)'}>
      {#if store.pdfValidation?.status === 'running'}Validating…{:else}<Icon name="check" size={14} /> Validate PDF/UA{validator ? ` (${validator.id === 'verapdf' ? 'veraPDF' : 'a11y-pdf'})` : ''}{/if}
    </button>
    {#if url}
      <a class="download" href={url} download={`${store.doc.name}.${store.project?.locales?.[store.lang] || store.lang}.pdf`}><Icon name="download" size={14} /> Download</a>
    {/if}
  </div>
  {#if note && !error}<p class="note" role="status"><Icon name="info" size={14} /> {note}</p>{/if}
  <div class="frame">
    {#if error}
      <div class="error">
        <b>Could not render the PDF</b>
        <p class="mono">{error}</p>
      </div>
    {:else if url}
      <iframe title="PDF" src={url}></iframe>
    {/if}
    {#if loading}<div class="loading"><span class="spinner"></span> Rendering PDF…</div>{/if}
  </div>
</div>

<style>
  .pdf { display: flex; flex-direction: column; height: 100%; background: #e4e4e7; }
  .toolbar { display: flex; align-items: center; gap: 6px 10px; flex-wrap: wrap; padding: 6px 12px; background: var(--panel); border-bottom: 1px solid var(--border); font-size: 12px; }
  .toolbar label { display: flex; align-items: center; gap: 6px; color: var(--muted); }
  .toolbar select { font-size: 12px; }
  .badge { white-space: nowrap; font-size: 11px; padding: 2px 8px; border-radius: 999px; background: #f4f4f5; color: #3f3f46; }
  .badge.ok { background: #dcfce7; color: #166534; }
  .badge.no { background: #fef3c7; color: #92400e; }
  .grow { flex: 1; }
  .download { white-space: nowrap; background: var(--accent); color: #fff; text-decoration: none; padding: 4px 12px; border-radius: 6px; font-weight: 600; }
  .note { display: flex; align-items: center; gap: 6px; margin: 0; padding: 6px 12px; font-size: 12px; background: var(--accent-soft); color: #3730a3; border-bottom: 1px solid var(--border); }
  .frame { position: relative; flex: 1; min-height: 0; }
  iframe { width: 100%; height: 100%; border: 0; display: block; }
  .loading {
    position: absolute; top: 12px; left: 50%; transform: translateX(-50%); display: flex; gap: 8px; align-items: center;
    background: #18181b; color: #fff; padding: 6px 12px; border-radius: 999px; font-size: 12px;
  }
  .spinner { width: 12px; height: 12px; border: 2px solid #52525b; border-top-color: #fff; border-radius: 50%; animation: spin .7s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  .error { padding: 32px; color: var(--danger); }
  .error p { color: var(--text); white-space: pre-wrap; }
</style>
