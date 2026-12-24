<script>
  import { store } from '../stores/editor.svelte.js'
  import { bridgeScript } from '../lib/bridge.js'
  import { describe } from '@shared/components.js'
  import { findNode } from '@shared/mjml-tree.js'
  import { chipify } from '@engine/design.js'
  import { session } from '../lib/service.svelte.js'
  import { inlineStaticImages } from '../lib/static-images.js'

  let { mode = 'design' } = $props()

  let iframe = $state()
  let ready = $state(false)
  const srcdoc = `<!doctype html><html><head><meta charset="utf-8"></head><body>${bridgeScript}</body></html>`

  const logicTags = (l) => [
    // compact notation: "? condition" · "↻ item in items" (the ↻ is drawn by the bridge as an SVG)
    ...(l?.if ? [{ kind: 'if', text: `? ${l.if}`, label: `Shown only if ${l.if}` }] : []),
    ...(l?.for ? [{ kind: 'for', text: `${l.for.item} in ${l.for.list}`, label: `Repeated for each ${l.for.item} in ${l.for.list}` }] : []),
  ]

  const post = (msg) => iframe?.contentWindow?.postMessage({ __tpl: true, ...msg }, '*')

  // content (hosted service: with its static images inlined, as the sandboxed iframe has no session)
  let updates = 0
  async function postContent(html, mode) {
    const n = ++updates
    if (session.isService) html = await inlineStaticImages(html)
    if (n === updates) post({ type: 'update', html, mode }) // (unless a newer one started meanwhile)
  }
  $effect(() => {
    const html = store.preview.html
    if (ready && html) postContent(html, mode)
  })

  // selection
  $effect(() => {
    const id = store.selectedId
    const node = id != null ? findNode(store.tree, id) : null
    const inst = store.instanceOf(node)
    const label = inst ? `Component ${inst.name} · double-click to edit` : node?.tag ? `${describe(node.tag).label} · ${node.tag}` : ''
    // display logic (show only if / repeat for each) goes in the selection badge, after the label
    const tags = id != null ? logicTags(store.logicOf(id)) : []
    if (ready) post({ type: 'select', id, label, tags, scroll: store.selectSource !== 'canvas' })
  })

  let dragged = null
  // display logic of every block, drawn by the iframe as floating tabs (the selected one goes in the badge)
  $effect(() => {
    const items = Object.entries(store.logic.byId).map(([id, l]) => ({ id, tags: logicTags(l) }))
    if (ready) post({ type: 'logic', items })
  })

  // a block or component dragged from the library: the canvas gets the valid drop targets (the iframe
  // draws the line)
  $effect(() => {
    const item = store.drag.item
    if (!ready) return
    if (item && mode === 'design') {
      dragged = item // dragend (in the library) may arrive before the iframe's drop message
      post({ type: 'dragtargets', targets: store.dropTargets(item), label: item.label })
    } else post({ type: 'dragend' })
  })

  // While a library item is dragged, a transparent layer over the canvas catches the drag (it is in the
  // same document as the drag source, so it works in every browser) and forwards the pointer to the
  // iframe, which draws where the item would land and answers `drop` with the target.
  let catching = $derived(!!store.drag.item && mode === 'design' && ready)
  let dropOk = false
  let pending = null
  function framePoint(e) {
    const r = iframe.getBoundingClientRect()
    const x = e.clientX - r.left - iframe.clientLeft
    const y = e.clientY - r.top - iframe.clientTop
    return x < 0 || y < 0 || x > iframe.clientWidth || y > iframe.clientHeight ? { x: null, y: null } : { x, y }
  }
  function catchOver(e) {
    e.preventDefault()
    e.dataTransfer.dropEffect = dropOk ? 'copy' : 'none'
    const p = framePoint(e)
    if (!pending) requestAnimationFrame(() => { post({ type: 'dragmove', ...pending }); pending = null })
    pending = p
  }
  function catchLeave(e) {
    if (e.currentTarget.contains(e.relatedTarget)) return
    dropOk = false
    post({ type: 'dragmove', x: null, y: null })
  }
  function catchDrop(e) {
    e.preventDefault()
    pending = null
    post({ type: 'dropat', ...framePoint(e) })
  }

  // variable insertion from the inspector
  $effect(() => {
    const req = store.insertRequest
    if (ready && req) post({ type: 'insert', html: chipify(req.src) })
  })

  function onMessage(e) {
    if (e.source !== iframe?.contentWindow || !e.data?.__tpl) return
    const msg = e.data
    switch (msg.type) {
      case 'ready':
        ready = true
        if (store.preview.html) postContent(store.preview.html, mode)
        post({ type: 'logic', items: Object.entries(store.logic.byId).map(([id, l]) => ({ id, tags: logicTags(l) })) })
        break
      case 'select':
        store.selectSource = 'canvas'
        store.selectedId = msg.id
        queueMicrotask(() => (store.selectSource = null))
        break
      case 'editstart':
        store.editing = msg.target
        break
      case 'editend':
        store.editing = null
        break
      case 'edit': {
        const [kind, ...rest] = msg.target.split(':')
        const ref = rest.join(':')
        if (kind === 't') store.setMessage(store.lang, ref, msg.value)
        else if (kind === 'c') store.setInner(ref, msg.value)
        break
      }
      case 'dropstate':
        dropOk = msg.ok
        break
      case 'drop':
        if (dragged && msg.id != null && store.dropItem(dragged, msg.id, msg.where)) {
          store.selectSource = 'canvas'
          queueMicrotask(() => (store.selectSource = null))
        }
        dragged = null
        store.drag.item = null
        break
      case 'opencomp': {
        const info = store.instanceOf(findNode(store.tree, msg.id))
        if (info?.comp) store.openComponent(info.comp.id)
        break
      }
      case 'key':
        if (msg.key === 'save') store.save()
        if (msg.key === 'undo') store.undo()
        if (msg.key === 'redo') store.redo()
        if (msg.key === 'delete') store.removeSelected()
        break
    }
  }
</script>

<svelte:window onmessage={onMessage} />

<div class="stage" class:mobile={store.device === 'mobile'}>
  <iframe bind:this={iframe} title="Canvas" {srcdoc} sandbox="allow-scripts"></iframe>
  {#if catching}
    <div class="catch" role="presentation" ondragover={catchOver} ondragleave={catchLeave} ondrop={catchDrop}></div>
  {/if}
</div>

<style>
  .stage { position: relative; height: 100%; display: flex; justify-content: center; overflow: hidden; background: #f4f4f5; }
  iframe { width: 100%; max-width: 100%; height: 100%; border: 0; background: #fff; transition: width .2s; }
  .catch { position: absolute; inset: 0; z-index: 1; }
  .mobile { padding: 16px 0; }
  .mobile iframe { width: 390px; border: 1px solid var(--border); border-radius: 16px; box-shadow: 0 4px 20px rgba(0,0,0,.08); }
</style>
