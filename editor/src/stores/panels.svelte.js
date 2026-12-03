// Widths of the editor's side panels (structure on the left, inspector / library / report on the right),
// resizable with the splitters and remembered in this browser.
const KEY = 'tpl:panels'
export const PANEL_DEFAULTS = { left: 400, right: 340 }

function load() {
  try { return { ...PANEL_DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') } } catch { return { ...PANEL_DEFAULTS } }
}

class Panels {
  left = $state(PANEL_DEFAULTS.left)
  right = $state(PANEL_DEFAULTS.right)

  constructor() {
    const v = load()
    this.left = Number(v.left) || PANEL_DEFAULTS.left
    this.right = Number(v.right) || PANEL_DEFAULTS.right
  }

  save() {
    try { localStorage.setItem(KEY, JSON.stringify({ left: this.left, right: this.right })) } catch {}
  }
}

export const panels = new Panels()
