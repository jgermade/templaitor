<script>
  // Vertical splitter that resizes the panel on one side of it: drag it, or focus it and use the arrow keys
  // (Shift: larger steps, Home/End: min/max). Double-click restores the initial width.
  //   side: 'left'  → it sits on the right edge of a left panel (dragging right widens it)
  //         'right' → it sits on the left edge of a right panel (dragging left widens it)
  let { value = $bindable(), min = 200, max = 800, initial = value, side = 'left', label = 'Resize panel' } = $props()

  let start = null
  const clamp = (v) => Math.round(Math.min(max, Math.max(min, v)))

  function down(e) {
    if (e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    start = { x: e.clientX, value }
    document.body.classList.add('tpl-resizing') // iframes ignore the pointer while resizing
  }
  function move(e) {
    if (!start) return
    const dx = e.clientX - start.x
    value = clamp(start.value + (side === 'left' ? dx : -dx))
  }
  function up() {
    start = null
    document.body.classList.remove('tpl-resizing')
  }
  function key(e) {
    const step = e.shiftKey ? 40 : 10
    const grow = side === 'left' ? 1 : -1
    const next = { ArrowLeft: value - step * grow, ArrowRight: value + step * grow, Home: min, End: max }[e.key]
    if (next === undefined) return
    e.preventDefault()
    value = clamp(next)
  }
</script>

<!-- a focusable separator with a value is the ARIA "window splitter" pattern, an interactive widget -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div
  class="splitter {side}"
  role="separator"
  tabindex="0"
  aria-label={label}
  aria-orientation="vertical"
  aria-valuemin={min}
  aria-valuemax={max}
  aria-valuenow={value}
  title="Drag to resize · double-click to reset"
  onpointerdown={down}
  onpointermove={move}
  onpointerup={up}
  onpointercancel={up}
  onlostpointercapture={up}
  ondblclick={() => (value = clamp(initial))}
  onkeydown={key}
></div>

<style>
  .splitter {
    position: absolute; top: 0; bottom: 0; z-index: 5; width: 9px; cursor: col-resize; touch-action: none;
    background: linear-gradient(transparent, transparent) center / 3px 100% no-repeat;
  }
  .splitter { transform: translateX(-50%); } /* centered on the panel edge */
  .splitter:hover, .splitter:focus-visible, .splitter:active { background-image: linear-gradient(var(--accent), var(--accent)); }
  .splitter:focus-visible { outline: none; }
  :global(body.tpl-resizing) { cursor: col-resize; user-select: none; }
  :global(body.tpl-resizing iframe) { pointer-events: none; }
</style>
