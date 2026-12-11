// Másquetú extension for Frappe CRM: theme stylesheet, deal card, column totals,
// board header, lists that open at the view last used, and new items that follow
// the view's filters. Spec: docs/kanban/README.md and, for the deal
// card, docs/deal-card-activity-indicator.md.
//
// Loaded through the CRM's frontend extension interface (crm-patches/0001,
// apps/crm/frontend/src/extensions.js), listed by crm_platform's
// `crm_frontend_extensions` hook. A plain ES module with no build step: the
// components are render functions on the CRM's own Vue and frappe-ui, which the
// interface passes in. Styles live in ../css/masquetu-crm.css.

const STYLESHEET = '../css/masquetu-crm.css'
const BOARD_META = 'crm_platform.api.kanban.board_meta'
const DEALS = { doctype: 'CRM Deal' }

export default function setup(api) {
  if (api.version !== 1) {
    console.warn('[masquetu] unsupported extension API version', api.version)
    return
  }
  addStylesheet()
  forwardCardClicks()
  const fmt = makeFormatters({
    dayjsLocal: api.ui.dayjsLocal,
    translate: api.services.translate,
  })
  const store = makeBoardStore(api)
  api.register('kanban.board-head', boardHead(api, store, fmt), DEALS)
  api.register('kanban.column-meta', columnTotal(api, store, fmt), DEALS)
  api.register('kanban.card', dealCard(api, store, fmt), DEALS)
  api.register('create.prefill', prefillPlanner(api))
  rememberViews(api)
}

// The stylesheet sits next to this module; reuse its ?v= so both refresh together.
function addStylesheet() {
  if (document.querySelector('link[data-masquetu]')) return
  const here = new URL(import.meta.url)
  const href = new URL(STYLESHEET, here)
  href.search = here.search
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = href.toString()
  link.dataset.masquetu = ''
  document.head.appendChild(link)
}

// Every Kanban card is covered by a link to its record (`[data-part="card"] > a`).
// Vivaldi cancels a native drag that starts on a link, so no card could be
// dragged there. The stylesheet makes that link ignore the mouse (it keeps
// keyboard focus and Enter); this passes mouse clicks on the card on to it,
// with their modifiers, so a click still opens the record and Cmd/Ctrl-click
// a new tab. Buttons and links inside the card keep their own clicks.
function forwardCardClicks() {
  if (document.documentElement.dataset.masquetuCardClicks) return
  document.documentElement.dataset.masquetuCardClicks = ''
  const recordLink = (event) => {
    if (event.defaultPrevented) return null
    const target = event.target instanceof Element ? event.target : null
    const card = target?.closest('[data-part="card"]')
    if (!card || target.closest('a, button, input, select, textarea, label, [role="menuitem"]')) return null
    return card.querySelector(':scope > a[href]')
  }
  document.addEventListener('click', (event) => {
    const link = recordLink(event)
    if (!link || event.button !== 0) return
    const { ctrlKey, metaKey, shiftKey, altKey } = event
    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window, button: 0, ctrlKey, metaKey, shiftKey, altKey }))
  })
  document.addEventListener('auxclick', (event) => {
    const link = event.button === 1 && recordLink(event)
    if (link) window.open(link.href, '_blank', 'noopener')
  })
}

// ---------- Lists open at the view last used ----------
//
// Each list view the user opens is reported to crm_platform.api.views.visited,
// which remembers it and, for the user's own views, makes it their CRM default
// (what "Set As Default" does), so the sidebar opens it. A page load of /crm or
// /crm/<list> is redirected on the server to the last list and view, public ones
// included. The first default, Kanban on Leads, Deals and Tasks, is set at login:
// crm_platform/default_views.py.
//
// The extension interface has no router. The CRM's router calls
// history.pushState/replaceState on every navigation, so those are wrapped, and
// popstate covers back and forward.

const VISITED = 'crm_platform.api.views.visited'
const GET_VIEWS = 'crm.api.views.get_views'
const VIEWS_CACHE = 'crm-views' // the cache key of the CRM's views store (src/stores/views.js)
const VIEW_TYPES = ['list', 'kanban', 'group_by']

// URL segment under /crm -> the list's route name and doctype (src/router.js).
// The same table is LISTS in crm_platform/api/views.py.
export const LIST_PAGES = {
  leads: { route: 'Leads', doctype: 'CRM Lead' },
  deals: { route: 'Deals', doctype: 'CRM Deal' },
  tasks: { route: 'Tasks', doctype: 'CRM Task' },
  notes: { route: 'Notes', doctype: 'FCRM Note' },
  contacts: { route: 'Contacts', doctype: 'Contact' },
  organizations: { route: 'Organizations', doctype: 'CRM Organization' },
  'call-logs': { route: 'Call Logs', doctype: 'CRM Call Log' },
  'data-import': { route: 'Data Imports', doctype: 'Data Import' },
}

// The list view a URL shows, or null for any other page. A view type that is a
// saved view's name or label is skipped: the router replaces the URL with its
// type and ?view= straight away.
export function listPage(pathname, search = '') {
  const match = /^\/crm\/([^/]+)\/view\/([^/]+)\/?$/.exec(pathname)
  if (!match || !LIST_PAGES[match[1]] || !VIEW_TYPES.includes(match[2])) return null
  return { page: match[1], type: match[2], view: new URLSearchParams(search).get('view') || null }
}

function rememberViews({ ui }) {
  if (document.documentElement.dataset.masquetuViews) return
  document.documentElement.dataset.masquetuViews = ''
  let lastKey = null
  let crmViews = null
  let queue = Promise.resolve()

  async function handle() {
    // The router's first navigation can still be under way while extensions load
    await appMounted()
    const list = listPage(window.location.pathname, window.location.search)
    if (!list) return
    // Filter and sort changes also change the URL; only a different view is reported
    const key = [list.page, list.type, list.view].join('|')
    if (key === lastKey) return
    lastKey = key
    const result = await ui.call(VISITED, { page: list.page, view_type: list.type, view: list.view })
    if (!result?.default_changed) return
    // The CRM's views store would otherwise send the next sidebar click to the old
    // default. With its cache key, createResource returns the store's own resource
    // (and reloads it). The store exists by now: the app has mounted, and its
    // sidebar or the list page has created it.
    if (crmViews) crmViews.reload()
    else crmViews = ui.createResource({ url: GET_VIEWS, cache: VIEWS_CACHE })
  }

  const check = () => {
    queue = queue.then(handle).catch((error) => {
      lastKey = null
      console.error('[masquetu] remembering the view', error)
    })
  }
  for (const method of ['pushState', 'replaceState']) {
    const original = window.history[method]
    window.history[method] = function (...args) {
      const result = original.apply(this, args)
      check()
      return result
    }
  }
  window.addEventListener('popstate', check)
  check() // the page the CRM opens on
}

function appMounted() {
  const app = () => document.getElementById('app')?.childElementCount > 0
  if (app()) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setInterval(() => {
      if (app()) {
        clearInterval(timer)
        resolve()
      }
    }, 100)
  })
}

// ---------- New items follow the view's filters ----------
//
// A record created from a list view is pre-filled from the view's filters, so it
// shows in the view it was created in. The CRM side is crm-patches 0005
// (src/composables/createPrefill.js, the `create.prefill` extension point):
//
//   - a filter for one value (equals, "in" with one value, "@me", "is not set",
//     the Kanban column the "+" was clicked in) sets the field and locks it;
//   - on a Select field, the filter leaves only the options it allows, and one
//     option left is locked as above; on a Link field, it narrows the search;
//   - every filter is a rule: it shows as the field's tooltip, and a record that
//     breaks it can't be saved.
//
// A filter on a field that isn't on the create form is applied only if it is for
// one value, and then without showing it. Checks run in the browser only.

// Set by the system; never pre-filled
const PREFILL_SKIP = new Set(['name', 'owner', 'creation', 'modified', 'modified_by', 'docstatus', 'idx'])
const NUMBER_TYPES = new Set(['Int', 'Float', 'Currency', 'Percent', 'Duration', 'Rating', 'Check'])
const DATE_TYPES = new Set(['Date', 'Datetime'])
const OPERATORS = new Set(['=', '!=', 'in', 'not in', 'like', 'not like', '>', '<', '>=', '<=', 'between', 'timespan', 'is', 'is not'])
const LINK_OPERATORS = new Set(['!=', 'in', 'not in', 'like', 'not like'])
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

function prefillPlanner({ ui, services }) {
  return (context) =>
    planPrefill({
      ...context,
      now: ui.dayjs(),
      firstDayOfWeek: window.sysdefaults?.first_day_of_the_week,
      __: services.translate,
    })
}

const isEmpty = (value) => value === undefined || value === null || value === ''

// A filter as the list sends it -> { op, value }, or null if it can't be read.
// The shapes are those of the CRM's Filter.vue and quick filters: a bare value
// for "equals", else [operator, value].
export function normalizeFilter(raw, user) {
  const me = (value) => {
    if (value === '@me') return user
    if (value === '%@me%') return `%${user}%`
    return value
  }
  let op = '='
  let value = raw
  if (Array.isArray(raw)) {
    if (raw.length !== 2 || typeof raw[0] !== 'string') return null
    op = raw[0].toLowerCase()
    value = raw[1]
  }
  if (!OPERATORS.has(op)) return null
  if (op === 'in' || op === 'not in') {
    const list = (typeof value === 'string' ? value.split(',') : Array.isArray(value) ? value : [value])
      .map((item) => me(typeof item === 'string' ? item.trim() : item))
    if (list.length === 1) return { op: op === 'in' ? '=' : '!=', value: list[0] }
    return { op, value: list }
  }
  if (op === 'between') {
    const pair = typeof value === 'string' ? value.split(',').map((item) => item.trim()) : value
    if (!Array.isArray(pair) || pair.length !== 2) return null
    return { op, value: pair }
  }
  if (op === 'is' || op === 'is not') {
    const set = String(value).toLowerCase() === 'set'
    return { op: 'is', value: set === (op === 'is') ? 'set' : 'not set' }
  }
  if (value === true || value === false) value = value ? 1 : 0
  return { op, value: me(value) }
}

// The options of a Select field as [{ value, option }], where `option` is the
// entry to put back in a narrowed list
function selectOptions(field) {
  const options = field.options
  if (Array.isArray(options)) {
    return options.map((option) => ({ value: option?.value ?? option, option }))
  }
  return String(options || '')
    .split('\n')
    .map((value) => ({ value, option: value }))
}

// Comparable form of a value. Empty dates and numbers count as Frappe's
// ifnull() fills them in.
function comparable(value, field) {
  const type = field?.fieldtype
  if (NUMBER_TYPES.has(type)) return isEmpty(value) ? 0 : Number(value)
  if (DATE_TYPES.has(type)) {
    const text = isEmpty(value) ? '0001-01-01' : String(value)
    return text.length === 10 ? `${text} 00:00:00` : text
  }
  return isEmpty(value) ? '' : String(value)
}

const day = (value) => String(value).slice(0, 10)

function likeRegex(pattern) {
  const escaped = String(pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^${escaped.replace(/%/g, '.*').replace(/_/g, '.')}$`, 'i')
}

// [first, last] day of a timespan filter, as YYYY-MM-DD. Mirrors Frappe's
// get_timespan_date_range.
export function timespanRange(timespan, now, firstDayOfWeek = 'Sunday') {
  const weekStart = Math.max(0, WEEKDAYS.indexOf(firstDayOfWeek))
  const today = now.startOf('day')
  const week = (date) => {
    const start = date.subtract((date.day() - weekStart + 7) % 7, 'day')
    return [start, start.add(6, 'day')]
  }
  const month = (date) => [date.startOf('month'), date.endOf('month')]
  const quarterStart = (date) => date.startOf('month').month(Math.floor(date.month() / 3) * 3)
  const quarterEnd = (date) => quarterStart(date).add(2, 'month').endOf('month')
  const year = (date) => [date.startOf('year'), date.endOf('year')]
  const ranges = {
    'last 7 days': () => [today.subtract(7, 'day'), today],
    'last 14 days': () => [today.subtract(14, 'day'), today],
    'last 30 days': () => [today.subtract(30, 'day'), today],
    'last 90 days': () => [today.subtract(90, 'day'), today],
    'last week': () => week(today.subtract(7, 'day')),
    'last month': () => month(today.subtract(1, 'month')),
    'last quarter': () => [quarterStart(today.subtract(3, 'month')), quarterEnd(today.subtract(3, 'month'))],
    'last 6 months': () => [quarterStart(today.subtract(6, 'month')), quarterEnd(today.subtract(3, 'month'))],
    'last year': () => year(today.subtract(1, 'year')),
    yesterday: () => [today.subtract(1, 'day'), today.subtract(1, 'day')],
    today: () => [today, today],
    tomorrow: () => [today.add(1, 'day'), today.add(1, 'day')],
    'this week': () => week(today),
    'this month': () => month(today),
    'this quarter': () => [quarterStart(today), quarterEnd(today)],
    'this year': () => year(today),
    'next 7 days': () => [today, today.add(7, 'day')],
    'next 14 days': () => [today, today.add(14, 'day')],
    'next 30 days': () => [today, today.add(30, 'day')],
    'next week': () => week(today.add(7, 'day')),
    'next month': () => month(today.add(1, 'month')),
    'next quarter': () => [quarterStart(today.add(3, 'month')), quarterEnd(today.add(3, 'month'))],
    'next 6 months': () => [quarterStart(today.add(3, 'month')), quarterEnd(today.add(6, 'month'))],
    'next year': () => year(today.add(1, 'year')),
  }
  const range = ranges[String(timespan).toLowerCase()]?.()
  return range ? range.map((date) => date.format('YYYY-MM-DD')) : null
}

// Whether a value passes a filter, as the database would see it
export function passesFilter(filter, value, field, { now, firstDayOfWeek } = {}) {
  const { op } = filter
  const isDate = DATE_TYPES.has(field?.fieldtype)
  const equal = (a, b) => comparable(a, field) === comparable(b, field)
  switch (op) {
    case '=':
      return equal(value, filter.value)
    case '!=':
      return !equal(value, filter.value)
    case 'in':
      return filter.value.some((item) => equal(value, item))
    case 'not in':
      return !filter.value.some((item) => equal(value, item))
    case 'like':
      return likeRegex(filter.value).test(isEmpty(value) ? '' : String(value))
    case 'not like':
      return !likeRegex(filter.value).test(isEmpty(value) ? '' : String(value))
    case '>':
      return comparable(value, field) > comparable(filter.value, field)
    case '<':
      return comparable(value, field) < comparable(filter.value, field)
    case '>=':
      return comparable(value, field) >= comparable(filter.value, field)
    case '<=':
      return comparable(value, field) <= comparable(filter.value, field)
    case 'between': {
      if (isEmpty(value)) return false
      const [from, to] = filter.value
      if (isDate) return day(value) >= day(from) && day(value) <= day(to)
      const number = comparable(value, field)
      return number >= comparable(from, field) && number <= comparable(to, field)
    }
    case 'timespan': {
      if (isEmpty(value) || !now) return false
      const range = timespanRange(filter.value, now, firstDayOfWeek)
      return Boolean(range) && day(value) >= range[0] && day(value) <= range[1]
    }
    case 'is':
      return filter.value === 'set' ? !isEmpty(value) : isEmpty(value)
  }
  return true
}

// The rule a filter puts on a field, as a sentence
export function describeFilter(filter, label, __ = (text, args = []) => text.replace(/\{(\d)\}/g, (_, i) => args[i])) {
  const { op, value } = filter
  const list = (items) => items.map((item) => (isEmpty(item) ? __('(empty)') : item)).join(', ')
  const like = (pattern) => {
    const text = String(pattern)
    const inner = text.replace(/^%/, '').replace(/%$/, '')
    if (inner.includes('%') || inner.includes('_')) return null
    if (text.startsWith('%') && text.endsWith('%') && text.length > 1) return ['contain', inner]
    if (text.endsWith('%')) return ['start with', inner]
    if (text.startsWith('%')) return ['end with', inner]
    return ['be', inner]
  }
  const sentences = {
    '=': () => (isEmpty(value) ? __('{0} must be empty', [label]) : __('{0} must be {1}', [label, value])),
    '!=': () => (isEmpty(value) ? __('{0} is required', [label]) : __('{0} must not be {1}', [label, value])),
    in: () => __('{0} must be one of: {1}', [label, list(value)]),
    'not in': () => __('{0} must not be any of: {1}', [label, list(value)]),
    like: () => {
      const [verb, text] = like(value) || []
      if (verb === 'contain') return __('{0} must contain "{1}"', [label, text])
      if (verb === 'start with') return __('{0} must start with "{1}"', [label, text])
      if (verb === 'end with') return __('{0} must end with "{1}"', [label, text])
      return __('{0} must match "{1}"', [label, value])
    },
    'not like': () => {
      const [verb, text] = like(value) || []
      if (verb === 'contain') return __('{0} must not contain "{1}"', [label, text])
      if (verb === 'start with') return __('{0} must not start with "{1}"', [label, text])
      if (verb === 'end with') return __('{0} must not end with "{1}"', [label, text])
      return __('{0} must not match "{1}"', [label, value])
    },
    '>': () => __('{0} must be greater than {1}', [label, value]),
    '<': () => __('{0} must be less than {1}', [label, value]),
    '>=': () => __('{0} must be at least {1}', [label, value]),
    '<=': () => __('{0} must be at most {1}', [label, value]),
    between: () => __('{0} must be between {1} and {2}', [label, value[0], value[1]]),
    timespan: () => __('{0} must be in {1}', [label, __(String(value).replace(/^\w/, (c) => c.toUpperCase()))]),
    is: () => (value === 'set' ? __('{0} is required', [label]) : __('{0} must be empty', [label])),
  }
  return sentences[op]?.() || ''
}

function parseLinkFilters(linkFilters) {
  if (!linkFilters) return {}
  if (typeof linkFilters === 'object') return { ...linkFilters }
  try {
    return JSON.parse(linkFilters) || {}
  } catch {
    return {}
  }
}

// What a new record gets from its list's filters and, on a Kanban board, the
// columns it shows (`columns`: { field, values }):
// { values, overrides: { fieldname: field properties }, validate(doc) -> message | null }
export function planPrefill({ filters = {}, columns = null, fields = [], doc = {}, user, now, firstDayOfWeek, __ }) {
  __ = __ || ((text, args = []) => text.replace(/\{(\d)\}/g, (_, i) => args[i]))
  const byName = {}
  for (const field of fields) if (field?.fieldname && !byName[field.fieldname]) byName[field.fieldname] = field
  const values = {}
  const overrides = {}
  const rules = []
  const fromView = __("this view's filter")
  const withSource = (sentence) => `${sentence} (${fromView})`
  const lock = (fieldname, value) => {
    values[fieldname] = value
    overrides[fieldname] = { read_only: 1, tooltip: __("Set by this view's filter") }
  }
  // Offer only the allowed options of a Select field; one left is locked
  const narrowSelect = (fieldname, field, options, allowed, tooltip) => {
    if (allowed.length === 1) {
      lock(fieldname, allowed[0].value)
      return
    }
    overrides[fieldname] = { tooltip }
    if (!allowed.length || allowed.length === options.length) return
    overrides[fieldname].options = Array.isArray(field.options)
      ? allowed.map(({ option }) => option)
      : allowed.map(({ value }) => value).join('\n')
    if (!allowed.some(({ value }) => isEmpty(value))) overrides[fieldname].reqd = 1
    const current = doc[fieldname]
    if (!allowed.some(({ value }) => comparable(value, field) === comparable(current, field))) {
      values[fieldname] = (allowed.find(({ value }) => !isEmpty(value)) || allowed[0]).value
    }
  }
  const coerce = (field, value) => {
    if (isEmpty(value)) return null
    if (NUMBER_TYPES.has(field?.fieldtype) && !Number.isNaN(Number(value))) return Number(value)
    return value
  }

  for (const [fieldname, raw] of Object.entries(filters || {})) {
    if (PREFILL_SKIP.has(fieldname) || fieldname.startsWith('_') || fieldname.includes('.')) continue
    const filter = normalizeFilter(raw, user)
    if (!filter) continue
    const field = byName[fieldname]
    const single = filter.op === '=' || (filter.op === 'is' && filter.value === 'not set')

    if (!field) {
      if (filter.op === '=') values[fieldname] = filter.value
      continue
    }
    if (['Table', 'Table MultiSelect', 'Button', 'HTML'].includes(field.fieldtype)) continue

    const label = __(field.label || fieldname)
    const sentence = describeFilter(filter, label, __)
    rules.push({ fieldname, field, filter, message: withSource(sentence) })

    if (single) {
      lock(fieldname, filter.op === '=' ? coerce(field, filter.value) : null)
      continue
    }

    if (field.fieldtype === 'Select') {
      const options = selectOptions(field)
      const allowed = options.filter(({ value }) => passesFilter(filter, value, field, { now, firstDayOfWeek }))
      narrowSelect(fieldname, field, options, allowed, withSource(sentence))
      continue
    }

    overrides[fieldname] = { tooltip: withSource(sentence) }
    if (filter.op === 'is' && filter.value === 'set') overrides[fieldname].reqd = 1
    if (field.fieldtype === 'Link' && LINK_OPERATORS.has(filter.op)) {
      overrides[fieldname].link_filters = {
        ...parseLinkFilters(field.link_filters),
        name: [filter.op, filter.value],
      }
      const current = doc[fieldname]
      if (!isEmpty(current) && !passesFilter(filter, current, field)) values[fieldname] = null
    }
  }

  // On a Kanban board, a new record's column must be one the board shows: a
  // record in a hidden column would not be on it. Only for a Select column field
  // on the form, not already set by a filter, and only if a column is hidden.
  const board = columns?.field ? byName[columns.field] : null
  if (board?.fieldtype === 'Select' && Array.isArray(columns.values) && !overrides[board.fieldname]?.read_only) {
    const fieldname = board.fieldname
    const shown = { op: 'in', value: columns.values }
    const options = selectOptions(board)
    const onBoard = options.filter(({ value }) => passesFilter(shown, value, board))
    if (onBoard.length < options.length) {
      const filterRule = rules.find((rule) => rule.fieldname === fieldname)
      const allowed = filterRule
        ? onBoard.filter(({ value }) => passesFilter(filterRule.filter, value, board, { now, firstDayOfWeek }))
        : onBoard
      const label = __(board.label || fieldname)
      const describe = (items) => describeFilter({ op: 'in', value: items }, label, __)
      rules.push({
        fieldname,
        field: board,
        filter: shown,
        message: `${describe(columns.values)} (${__('the columns this board shows')})`,
      })
      const source = filterRule ? __("this view's filter and columns") : __('the columns this board shows')
      const listed = allowed.length ? allowed.map(({ value }) => value) : columns.values
      narrowSelect(fieldname, board, options, allowed, `${describe(listed)} (${source})`)
    }
  }

  function validate(record) {
    const broken = rules
      .filter(({ fieldname, field, filter }) => !passesFilter(filter, record?.[fieldname], field, { now, firstDayOfWeek }))
      .map(({ message }) => message)
    return broken.length ? broken.join('\n') : null
  }

  return { values, overrides, validate }
}

// ---------- Board data: totals and per-card data (crm_platform.api.kanban) ----------

function makeBoardStore({ vue, ui }) {
  const state = vue.reactive({ meta: null })
  let latest = 0
  let lastBoard = null

  async function load(board) {
    if (!board?.columnField) return
    lastBoard = board
    const request = ++latest
    try {
      const meta = await ui.call(BOARD_META, {
        doctype: board.doctype,
        column_field: board.columnField,
        filters: board.filters,
        default_filters: board.defaultFilters,
        names: board.columns.flatMap((column) => column.items),
      })
      if (request === latest) state.meta = meta
    } catch (error) {
      console.error('[masquetu] board data:', error)
    }
  }

  return { state, load, reload: () => load(lastBoard) }
}

// ---------- Components ----------

function boardHead({ vue, services }, store, fmt) {
  const { defineComponent, h, watch } = vue
  return defineComponent({
    name: 'MasquetuBoardHead',
    props: { board: { type: Object, required: true } },
    setup(props) {
      // `board` is a new object whenever the board reloads (filters, drag and drop, load more)
      watch(() => props.board, (board) => store.load(board), { immediate: true })
      return () => {
        const board = store.state.meta?.board
        if (!board) return null
        const __ = services.translate
        const total = fmt.value(board.total, board.currency)
        return h('div', { class: 'mq-board__head' }, [
          h('p', { class: 'mq-board__meta' }, [
            h('span', { class: 'mq-board__meta-full' },
              __('Open value {0} · {1} deals', [total, board.count])),
            h('span', { class: 'mq-board__meta-short' },
              __('{0} · {1} deals', [total, board.count])),
          ]),
        ])
      }
    },
  })
}

function columnTotal({ vue }, store, fmt) {
  const { defineComponent, h } = vue
  return defineComponent({
    name: 'MasquetuColumnTotal',
    props: {
      board: { type: Object, required: true },
      column: { type: Object, required: true },
    },
    setup(props) {
      return () => {
        const meta = store.state.meta
        if (!meta?.board) return null
        const total = meta.columns?.[props.column.name]?.total || 0
        return h('span', { class: 'mq-column__sum' }, fmt.compact(total, meta.board.currency))
      }
    },
  })
}

function dealCard({ vue, ui, services }, store, fmt) {
  const { defineComponent, h, computed } = vue
  const __ = services.translate
  const stop = (event) => {
    // the card is a link to the deal; the menu must not navigate
    event.stopPropagation()
    event.preventDefault()
  }

  function addTo(doctype, title, deal, defaults = {}) {
    services.showModal({
      doctype,
      title,
      defaults: { reference_doctype: 'CRM Deal', reference_docname: deal, ...defaults },
      callbacks: { afterInsert: store.reload, afterUpdate: store.reload },
    })
  }

  const NextActivity = nextActivity({ vue, services }, store, fmt, addTo)

  // Since CRM v16 the card body lets pointer events through to the card link
  // beneath it, except on buttons, links and `[data-slot=trigger]`: mark the
  // elements with a tooltip as triggers so hovering still shows it.
  function chip(c) {
    return h('span', {
      class: ['mq-chip', `mq-chip--${c.kind}`],
      title: c.tooltip || undefined,
      'data-slot': c.tooltip ? 'trigger' : undefined,
    }, c.text)
  }

  function avatar(owner) {
    return h('span', {
      class: 'mq-avatar',
      title: owner.full_name,
      'data-slot': 'trigger',
      role: 'img',
      'aria-label': owner.full_name,
    }, owner.image
      ? h('img', { src: owner.image, alt: '', loading: 'lazy' })
      : fmt.initials(owner.full_name))
  }

  return defineComponent({
    name: 'MasquetuDealCard',
    props: {
      board: { type: Object, required: true },
      column: { type: String, required: true },
      item: { type: Object, required: true },
    },
    setup(props) {
      const meta = computed(() => store.state.meta?.cards?.[props.item.name])
      const card = computed(() => fmt.card(props.item, meta.value))
      const actions = computed(() => [
        { label: __('New Note'), icon: 'file-text', onClick: () => addTo('FCRM Note', 'Note', props.item.name) },
        { label: __('New Task'), icon: 'check-square', onClick: () => addTo('CRM Task', 'Task', props.item.name) },
      ])
      return () => {
        const c = card.value
        const title = h('p', { class: 'mq-deal__title' }, c.title)
        const chips = c.chips.length
          ? h('div', { class: 'mq-deal__chips' }, c.chips.map(chip))
          : null
        const menu = h(ui.Dropdown, { options: actions.value, onClick: stop }, {
          default: () => h(ui.Button, {
            class: 'mq-deal__menu',
            icon: 'lucide-plus',
            variant: 'ghost',
            size: 'sm',
            'aria-label': __('Add a note or task'),
          }),
        })
        return h('div', { class: ['mq-deal', c.next && `mq-deal--${c.next.state}`] }, [
          // The menu sits in the card's corner, over the first row
          h('div', { class: 'mq-deal__top' }, [chips || title, menu]),
          chips ? title : null,
          c.contact ? h('p', { class: 'mq-deal__contact' }, c.contact) : null,
          h('div', { class: 'mq-deal__foot' }, [
            c.owner ? avatar(c.owner) : null,
            h('span', { class: 'mq-deal__value' }, c.value),
            c.next
              ? h(NextActivity, { deal: props.item.name, next: c.next, step: meta.value?.next_step, owner: c.owner })
              : null,
          ]),
        ])
      }
    },
  })
}

// The footer's next activity and its pop-up (spec §5). The pop-up is teleported
// to <body>, so clicks in it never reach the card link or the drag handler. It
// follows its card while the board scrolls (a click can itself scroll the card
// into view) and closes once the card is out of view.
function nextActivity({ vue, services }, store, fmt, addTo) {
  const { defineComponent, h, ref, nextTick, onBeforeUnmount, Teleport } = vue
  const __ = services.translate
  const GAP = 4
  const MARGIN = 8

  return defineComponent({
    name: 'MasquetuNextActivity',
    props: {
      deal: { type: String, required: true },
      next: { type: Object, required: true },
      step: { type: Object, default: null },
      owner: { type: Object, default: null },
    },
    setup(props) {
      const open = ref(false)
      const trigger = ref(null)
      const panel = ref(null)
      const position = ref({ top: 0, left: 0 })

      function place() {
        const t = trigger.value?.getBoundingClientRect()
        const p = panel.value
        if (!t || !p) return
        if (t.bottom < 0 || t.top > window.innerHeight || t.right < 0 || t.left > window.innerWidth) {
          hide()
          return
        }
        const { offsetWidth: w, offsetHeight: ph } = p
        const below = t.bottom + GAP
        const top = below + ph > window.innerHeight - MARGIN && t.top - GAP - ph > MARGIN
          ? t.top - GAP - ph
          : below
        const left = Math.min(Math.max(MARGIN, t.right - w), window.innerWidth - w - MARGIN)
        position.value = { top, left }
      }

      function show() {
        open.value = true
        document.addEventListener('pointerdown', onOutside, true)
        document.addEventListener('keydown', onKey, true)
        window.addEventListener('scroll', place, true)
        window.addEventListener('resize', place)
        nextTick(() => {
          place()
          panel.value?.focus({ preventScroll: true })
        })
      }

      function hide({ refocus = false } = {}) {
        if (!open.value) return
        open.value = false
        document.removeEventListener('pointerdown', onOutside, true)
        document.removeEventListener('keydown', onKey, true)
        window.removeEventListener('scroll', place, true)
        window.removeEventListener('resize', place)
        if (refocus) trigger.value?.focus()
      }

      function onOutside(event) {
        if (panel.value?.contains(event.target) || trigger.value?.contains(event.target)) return
        hide()
      }

      function onKey(event) {
        if (event.key !== 'Escape') return
        event.stopPropagation()
        hide({ refocus: true })
      }

      function toggle(event) {
        // the card is a link to the deal: don't navigate
        event.preventDefault()
        event.stopPropagation()
        open.value ? hide() : show()
      }

      // A press on the trigger must not start dragging the card
      const keep = (event) => event.stopPropagation()

      function then(action) {
        hide()
        action()
      }

      function openTask() {
        services.showModal({
          doctype: 'CRM Task',
          name: String(props.step.task),
          title: 'Task',
          callbacks: { afterInsert: store.reload, afterUpdate: store.reload },
        })
      }

      function schedule() {
        addTo('CRM Task', 'Task', props.deal, props.owner ? { assigned_to: props.owner.name } : {})
      }

      onBeforeUnmount(() => hide())

      function content() {
        const step = props.step
        if (!step) {
          return [
            h('p', { class: 'mq-pop__title' }, __('Nothing scheduled')),
            h('button', { type: 'button', class: 'mq-pop__action', onClick: () => then(schedule) },
              __('Schedule an activity')),
          ]
        }
        const details = fmt.activityDetails(step)
        return [
          h('p', { class: 'mq-pop__title' }, details.title),
          h('p', { class: 'mq-pop__meta' }, details.due),
          details.assignee
            ? h('p', { class: 'mq-pop__meta' }, __('Assigned to {0}', [details.assignee]))
            : null,
          details.description ? h('p', { class: 'mq-pop__desc' }, details.description) : null,
          h('button', { type: 'button', class: 'mq-pop__action', onClick: () => then(openTask) },
            __('Open task')),
        ]
      }

      return () => {
        const next = props.next
        const parts = [
          next.title ? h('span', { class: 'mq-next__title' }, next.title) : null,
          next.title ? h('span', { class: 'mq-next__sep', 'aria-hidden': 'true' }, ' · ') : null,
          h('span', { class: 'mq-next__when' }, next.when),
        ]
        if (next.state === 'closed') {
          return h('span', { class: 'mq-deal__next mq-deal__next--closed' }, parts)
        }
        return [
          h('button', {
            ref: trigger,
            type: 'button',
            class: ['mq-deal__next', `mq-deal__next--${next.state}`],
            title: next.tooltip || undefined,
            'aria-haspopup': 'dialog',
            'aria-expanded': String(open.value),
            onClick: toggle,
            onPointerdown: keep,
            onMousedown: keep,
            onTouchstart: keep,
          }, parts),
          open.value
            ? h(Teleport, { to: 'body' }, h('div', {
                ref: panel,
                class: 'mq-pop',
                role: 'dialog',
                'aria-label': __('Next activity'),
                tabindex: '-1',
                style: { top: `${position.value.top}px`, left: `${position.value.left}px` },
              }, content()))
            : null,
        ]
      }
    },
  })
}

// ---------- Formatting (exported for tests) ----------

export function makeFormatters({ dayjsLocal, translate: __ }) {
  function currencyFormat(currency, options = {}) {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: currency || 'EUR',
      currencyDisplay: 'narrowSymbol',
      maximumFractionDigits: 0,
      ...options,
    })
  }

  // Card value and board total: "€1,200"
  function value(amount, currency) {
    if (amount == null || amount === '') return ''
    try {
      return currencyFormat(currency).format(amount)
    } catch {
      return `${currency || ''} ${amount}`.trim() // unknown currency code
    }
  }

  // Column totals: "€14.2k", "€1.3M"; below 1,000 the full value
  function compact(amount, currency) {
    amount = amount || 0
    if (Math.abs(amount) < 1000) return value(amount, currency)
    try {
      return currencyFormat(currency, {
        notation: 'compact',
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      })
        .format(amount)
        .replace(/K$/, 'k')
    } catch {
      return value(amount, currency)
    }
  }

  // A due datetime with a time part other than midnight
  const hasTime = (dueDate) => !/^\d{4}-\d{2}-\d{2}( 00:00(:00(\.0+)?)?)?$/.test(dueDate)

  // Tasks with a time are converted to the user's timezone. A midnight due date
  // means "this day" and stays on that calendar day: converted, it would fall on
  // the day before for users west of the server's timezone.
  function dueAt(dueDate, now = dayjsLocal()) {
    if (hasTime(dueDate)) return dayjsLocal(dueDate)
    const [y, m, d] = dueDate.slice(0, 10).split('-').map(Number)
    return now.date(1).year(y).month(m - 1).date(d).startOf('day')
  }

  // Activity state of the deal's next activity (its earliest open CRM Task),
  // which sets the card's left border and the colour of the footer text:
  //   ok       due after today          "Call client · 27 Jan"
  //   today    due today                "Demo · today 15:00"
  //   none     no open task, or undated "Nothing scheduled" / "Send deck · no date"
  //   overdue  due before today         "Call client · overdue 2d"
  //   closed   deal is Won or Lost      "Closed"
  // Days are calendar days in the user's timezone.
  function nextStep(step, closed, now = dayjsLocal()) {
    if (closed) return { state: 'closed', title: '', when: __('Closed'), tooltip: '' }
    if (!step) return { state: 'none', title: '', when: __('Nothing scheduled'), tooltip: '' }

    const title = step.title || __('Task')
    if (!step.due_date) return { state: 'none', title, when: __('no date'), tooltip: title }

    const due = dueAt(step.due_date, now)
    const days = due.startOf('day').diff(now.startOf('day'), 'day')
    const tooltip = `${title} · ${dueFull(step.due_date)}`

    if (days < 0) return { state: 'overdue', title, when: __('overdue {0}d', [-days]), tooltip }
    if (days === 0) {
      const when = hasTime(step.due_date) ? __('today {0}', [due.format('HH:mm')]) : __('today')
      return { state: 'today', title, when, tooltip }
    }
    const when = days <= 6
      ? due.format('ddd')
      : due.format(due.year() === now.year() ? 'D MMM' : 'D MMM YYYY')
    return { state: 'ok', title, when, tooltip }
  }

  // "Tue 27 Jan 2027, 10:00"; no time when the task has none
  function dueFull(dueDate) {
    return dueAt(dueDate).format(hasTime(dueDate) ? 'ddd D MMM YYYY, HH:mm' : 'ddd D MMM YYYY')
  }

  // What the next-activity pop-up shows for a task
  function activityDetails(step) {
    return {
      title: step.title || __('Task'),
      due: step.due_date ? dueFull(step.due_date) : __('No due date'),
      assignee: step.assigned_to?.full_name || '',
      description: step.description || '',
    }
  }

  // Up to two initials: "John Smith" -> "JS"
  function initials(name) {
    return (name || '')
      .split(/[\s@._-]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((word) => word[0].toUpperCase())
      .join('')
  }

  // Lead source chip (the specific name if set, else the source) and direction chip
  function chips(meta) {
    const result = []
    const source = meta?.source
    const detail = meta?.source_detail
    if (detail || source) {
      result.push({
        kind: 'source',
        text: detail || source,
        tooltip: detail && source && detail !== source ? `${source} › ${detail}` : '',
      })
    }
    if (result.length && meta?.direction === 'Inbound') {
      result.push({ kind: 'direction', text: `↓ ${__('Inbound')}` })
    } else if (result.length && meta?.direction === 'Outbound') {
      result.push({ kind: 'direction', text: `↑ ${__('Outbound')}` })
    }
    return result
  }

  // View-model for one card. `meta` is the deal's entry from board_meta; `item`
  // is the board's own record, used until board_meta has loaded. Until then the
  // card shows no activity state, so cards don't flash amber.
  function card(item, meta) {
    return {
      title: meta?.title || item.name,
      contact: meta?.contact || '',
      chips: chips(meta),
      owner: meta?.owner || null,
      value: value(
        meta ? meta.value : item.expected_deal_value || item.deal_value,
        meta?.currency || item.currency,
      ),
      next: meta ? nextStep(meta.next_step, meta.closed) : null,
    }
  }

  return { value, compact, nextStep, activityDetails, initials, chips, card }
}
