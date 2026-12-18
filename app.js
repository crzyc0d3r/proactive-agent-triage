const $ = selector => document.querySelector(selector)
const lanes = { now: 'Now', today: 'Today', held: 'Held back', approved: 'Approved' }
const paths = {
  history: 'M3 4v6h6 M3 10a9 9 0 1 1 1 7 M12 7v5l3 2',
  refresh: 'M4 4v6h6 M4 10a8 8 0 0 1 14-3 M20 20v-6h-6 M20 14a8 8 0 0 1-14 3',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 7v5l3 2',
  lock: 'M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3 M12 15v2',
  urgent: 'M2 12h5l3-9 4 18 3-9h5',
  task: 'M4 5l8-3 8 3-8 3z M4 10l8 3 8-3 M4 15l8 4 8-4',
  approval: 'M5 3h10l4 4v14H5z M9 13l2 2 4-5',
  update: 'M4 6h16v15H4z M7 3v5 M17 3v5 M4 11h16',
  routine: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M8 12l3 3 5-6',
  raise: 'M12 21V4 M5 11l7-7 7 7',
  approve: 'M4 12l5 5L20 6'
}
function icon(key) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  const path = document.createElementNS(ns, 'path')
  for (const [attr, val] of Object.entries({viewBox:'0 0 24 24', width:18, height:18,
    fill:'none', stroke:'currentColor', 'stroke-width':1.8, 'stroke-linecap':'round',
    'stroke-linejoin':'round', 'aria-hidden':'true'})) svg.setAttribute(attr, val)
  path.setAttribute('d', paths[key])
  svg.append(path)
  return svg
}
document.querySelectorAll('[data-icon]').forEach(node => node.append(icon(node.dataset.icon)))

// Always attach report data as text, even in the audit log.
function el(tag, text, className) {
  const node = document.createElement(tag)
  if (text) node.textContent = text
  if (className) node.className = className
  return node
}
function button(text, handler, className) {
  const node = el('button', text, className)
  node.onclick = handler
  return node
}
function time(iso, date = false) {
  return new Date(iso).toLocaleString(undefined, {
    ...(date && {month: 'short', day:'numeric'}), hour:'numeric', minute:'2-digit'
  })
}
let state, lane = 'now', selected, pending = false, timer
function announce(text) {
  $('#notice').textContent = text
  clearTimeout(timer)
  timer = setTimeout(() => { $('#notice').textContent = '' }, 3500)
}
function activity() {
  const titles = new Map(state.items.map(item => [item.id, item.title]))
  $('#log').replaceChildren(...state.log.slice().reverse().map(entry => {
    const line = el('li')
    line.append(el('time', time(entry.at, true)), el('strong', titles.get(entry.id) ?? 'Check-in'),
                el('p', entry.detail))
    return line
  }))
}
function show(item) {
  const panel = $('#detail')
  panel.dataset.lane = lane
  panel.replaceChildren()
  if (!item) {
    panel.append(el('h2', 'Nothing here yet'), el('p', {
      now: 'Urgent reports and stalled tasks appear here.',
      today: 'Reports to review at the next check-in appear here.',
      held: 'Quiet reports appear here with a reason for each decision.',
      approved: 'Drafts you approve locally appear here.'
    }[lane]))
    return
  }
  const meta = el('div', '', 'meta')
  meta.append(el('span', item.source + ' · ' + item.topic), el('time', time(item.at, true)))
  const draft = el('section', '', 'draft')
  draft.append(el('h3', 'Suggested reply'), el('p', item.draft))
  panel.append(meta, el('h2', item.title), el('div', item.reason, 'reason'), el('p', item.detail), draft)
  if (lane !== 'approved') {
    const raise = lane === 'held'
    const action = raise ? 'raise' : 'approve'
    const confirm = button(raise ? 'Raise to Now' : 'Approve draft locally',
      () => sync(action, item.id), 'primary')
    confirm.prepend(icon(action))
    panel.append(confirm)
  }
  const rating = el('div', '', 'rating')
  rating.append(el('span', 'Was this finding useful?'))
  for (const [key, label, value] of [['useful','Useful',1], ['unhelpful','Not useful',-1]]) {
    const vote = button(label, () => sync(key, item.id))
    vote.setAttribute('aria-pressed', item.rating === value)
    rating.append(vote)
  }
  panel.append(rating)
}
function render() {
  const active = document.activeElement
  const keepIndex = [...document.querySelectorAll('.rating button')].indexOf(active)
  const counts = {}
  const tabs = $('.lanes')
  tabs.replaceChildren()
  for (const [key, label] of Object.entries(lanes)) {
    counts[key] = state.items.filter(item => item.lane === key).length
    const tab = button(label, () => {
      lane = key
      selected = null
      render()
    })
    tab.dataset.lane = key
    tab.append(el('span', String(counts[key])))
    tab.setAttribute('aria-pressed', key === lane)
    tabs.append(tab)
  }
  $('#source').textContent = (state.sample ? 'Sample workspace' : 'Local workspace') +
    ' · ' + new Date().toLocaleDateString(undefined,{weekday:'long',month:'long',day:'numeric'})
  $('#summary').textContent = (counts.now === 1 ? '1 finding needs' : counts.now + ' findings need') +
    ' you now. ' + counts.today + ' to review today.'
  $('#next').textContent = 'Next check at ' + time(state.next)
  $('#warning').hidden = !state.warning
  $('#warning').textContent = state.warning || ''
  const list = state.items.filter(item => item.lane === lane)
    .sort((a,b) => Date.parse(b.at) - Date.parse(a.at))
  const current = list.find(item => item.id === selected) ?? list[0]
  selected = current?.id
  $('#items').replaceChildren(...list.map(item => {
    const row = button('', () => {
      selected = item.id
      render()
      if (matchMedia('(max-width: 760px)').matches) $('#detail').focus()
    }, 'finding')
    const meta = el('div', '', 'meta')
    const who = el('span', item.source, 'who')
    who.prepend(icon(item.kind))
    meta.append(who, el('time', time(item.at)))
    row.append(meta, el('b', item.title))
    row.setAttribute('aria-current', selected === item.id)
    return row
  }))
  show(current)
  if (active.dataset.lane) $('.lanes [aria-pressed=true]').focus()
  if (active.classList.contains('finding')) $('.finding[aria-current=true]')?.focus()
  if (keepIndex >= 0) document.querySelectorAll('.rating button')[keepIndex]?.focus()
  if (active.classList.contains('primary')) $('#detail').focus()
  if ($('dialog').open) activity()
}

async function sync(action, id) {
  if (pending) return
  pending = true
  try {
    const res = action ? await fetch('/review', {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({action,id})
    }) : await fetch('/desk')
    if (!res.ok) throw new Error('Could not save. Refresh to see the latest review.')
    const fresh = await res.json()
    if (action === 'raise') { lane = 'now'; selected = id }
    if (!state || JSON.stringify(fresh) !== JSON.stringify(state) || !$('#warning').hidden) {
      if (state && !action && fresh.items.some(x => x.lane === 'now' &&
          !state.items.some(y => y.id === x.id && y.lane === 'now'))) announce('A new report needs you now.')
      state = fresh
      render()
    }
    if (action && !state.warning) announce({
      check: 'Checked all sources.', useful: 'Feedback saved for future reports.',
      unhelpful: 'Feedback saved for future reports.', approve: 'Approved locally. Nothing sent.',
      raise: 'Moved to Now.'
    }[action])
  } catch (error) {
    $('#warning').hidden = false
    $('#warning').textContent = error.message + ' Check that the local server is running.'
  } finally { pending = false }
}
$('#audit').onclick = () => {
  if (state) {
    activity()
    $('dialog').showModal()
  }
}
$('#check').onclick = () => sync('check')
sync()
setInterval(() => sync(), 5000)
