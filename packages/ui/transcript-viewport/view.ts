import { copyVisibleMessages, unseenVisibleMessages, type VisibleMessage } from './model.ts'

export function mountTranscriptViewport(container: HTMLElement) {
  const doc = container.ownerDocument
  const shell = doc.createElement('section')
  shell.className = 'transcript-viewport'
  const viewport = doc.createElement('div')
  viewport.className = 'transcript-viewport__scroll'
  viewport.tabIndex = 0
  viewport.setAttribute('role', 'region')
  viewport.setAttribute('aria-label', 'Conversation transcript')
  const list = doc.createElement('ol')
  const empty = doc.createElement('p')
  const controls = doc.createElement('div')
  controls.className = 'transcript-viewport__controls'
  const status = doc.createElement('p')
  status.setAttribute('role', 'status')
  status.setAttribute('aria-atomic', 'true')
  const button = doc.createElement('button')
  button.type = 'button'
  button.textContent = 'Jump to latest'
  button.hidden = true
  controls.append(status, button)
  viewport.append(empty, list)
  shell.append(viewport, controls)
  container.append(shell)

  let rows: VisibleMessage[] = []
  let unseen = new Set<string>()
  let nodes = new Map<string, HTMLLIElement>()
  let following = true
  let lastLayoutTop = 0
  let activation = Symbol()
  let publication = Symbol()
  let disposed = false
  let drawing = Symbol()

  function updateControls() {
    const label = unseen.size === 1 ? '1 unseen message' :
      unseen.size > 1 ? `${unseen.size} unseen messages` : ''
    if (status.textContent !== label) status.textContent = label
    const restoreFocus = following && doc.activeElement === button
    button.hidden = following
    return restoreFocus
  }

  function draw(next: VisibleMessage[]) {
    const frame = drawing = Symbol()
    const capturedTop = viewport.scrollTop
    const edge = viewport.getBoundingClientRect().top + viewport.clientTop
    const anchors = rows.flatMap(row => {
      const rect = nodes.get(row.id)?.getBoundingClientRect()
      return rect && rect.bottom > edge ? [{ id: row.id, offset: rect.top - edge }] : []
    })
    const children = doc.createDocumentFragment()
    const updated = new Map<string, HTMLLIElement>()
    let dividerAdded = false
    for (const row of next) {
      const node = nodes.get(row.id) ?? doc.createElement('li')
      if (!dividerAdded && unseen.has(row.id)) {
        const divider = doc.createElement('li')
        divider.className = 'transcript-viewport__divider'
        divider.textContent = 'New messages'
        children.append(divider)
        dividerAdded = true
      }
      if (node.textContent !== row.text) node.textContent = row.text
      children.append(node)
      updated.set(row.id, node)
    }
    list.replaceChildren(children)
    empty.hidden = next.length > 0
    nodes = updated
    rows = next
    if (following) viewport.scrollTo({ top: viewport.scrollHeight, behavior: 'instant' })
    else {
      viewport.scrollTo({ top: capturedTop, behavior: 'instant' })
      const anchor = anchors.find(item => updated.has(item.id))
      const node = anchor && updated.get(anchor.id)
      if (anchor && node) viewport.scrollTo({
        top: viewport.scrollTop + node.getBoundingClientRect().top - edge - anchor.offset, behavior: 'instant',
      })
    }
    lastLayoutTop = viewport.scrollTop
    const restoreFocus = updateControls()
    if (restoreFocus && drawing === frame) viewport.focus({ preventScroll: true })
  }

  function setLatest() {
    following = true
    unseen.clear()
    draw(rows)
  }

  function onScroll() {
    const position = viewport.scrollTop
    const delta = position - lastLayoutTop
    if (Math.abs(delta) < 0.5) return
    lastLayoutTop = position
    const latest = viewport.scrollHeight - viewport.clientHeight - position <= 2
    if (delta > 0 && latest) setLatest()
    else if (delta < 0) {
      following = false
      updateControls()
    }
  }

  const resize = new ResizeObserver(() => {
    if (following && viewport.scrollHeight > viewport.clientHeight) {
      viewport.scrollTo({ top: viewport.scrollHeight, behavior: 'instant' })
      lastLayoutTop = viewport.scrollTop
    }
  })
  resize.observe(viewport)
  viewport.addEventListener('scroll', onScroll)
  button.addEventListener('click', setLatest)

  function resetScope(scope: symbol, label: string) {
    activation = scope
    rows = []
    nodes.clear()
    unseen.clear()
    following = true
    empty.textContent = label
    draw([])
  }

  function clear() {
    if (!disposed) resetScope(Symbol(), 'No conversation selected.')
  }

  clear()
  return {
    activate() {
      const scope = Symbol()
      if (!disposed) resetScope(scope, 'No visible messages.')
      return (snapshot: readonly VisibleMessage[]) => {
        if (disposed || activation !== scope) return false
        const current = publication = Symbol()
        const stillCurrent = () => !disposed && activation === scope && publication === current
        const next = copyVisibleMessages(snapshot)
        if (!stillCurrent()) return false
        if (!next) {
          resetScope(Symbol(), 'Transcript unavailable.')
          return false
        }
        if (Math.abs(viewport.scrollTop - lastLayoutTop) >= 0.5) onScroll()
        if (!stillCurrent()) return false
        unseen = following ? new Set<string>() : unseenVisibleMessages(rows, next, unseen)
        draw(next)
        return stillCurrent()
      }
    },
    clear,
    dispose() {
      if (disposed) return
      disposed = true
      activation = Symbol()
      drawing = Symbol()
      rows = []
      nodes.clear()
      unseen.clear()
      list.replaceChildren()
      resize.disconnect()
      viewport.removeEventListener('scroll', onScroll)
      button.removeEventListener('click', setLatest)
      shell.remove()
    },
  }
}
