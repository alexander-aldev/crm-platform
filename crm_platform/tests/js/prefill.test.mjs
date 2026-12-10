// Tests for the planner that pre-fills new records from a list view's filters
// (planPrefill in public/js/masquetu.js).
//
//   CRM_FRONTEND=<bench>/apps/crm/frontend node --test crm_platform/tests/js/*.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

import { planPrefill, normalizeFilter, timespanRange } from '../../public/js/masquetu.js'

const frontend = process.env.CRM_FRONTEND
if (!frontend) throw new Error('set CRM_FRONTEND to the frontend folder of a frappe/crm checkout')
const require = createRequire(`${frontend}/package.json`)
const dayjs = require('dayjs')

const now = dayjs('2026-10-14 10:00:00') // a Wednesday
const USER = 'ana@example.com'

const STATUS = {
  fieldname: 'status',
  label: 'Status',
  fieldtype: 'Select',
  options: ['Qualification', 'Demo/Making', 'Proposal/Quotation', 'Negotiation', 'Won', 'Lost'].map((value) => ({
    label: value,
    value,
  })),
}
const SOURCE = { fieldname: 'source', label: 'Source', fieldtype: 'Select', options: '\nWeb\nReferral\nEvent' }
const ORGANIZATION = { fieldname: 'organization', label: 'Organization', fieldtype: 'Link', options: 'CRM Organization' }
const OWNER = { fieldname: 'deal_owner', label: 'Deal Owner', fieldtype: 'Link', options: 'User', link_filters: '{"enabled": 1}' }
const VALUE = { fieldname: 'deal_value', label: 'Deal Value', fieldtype: 'Currency' }
const CLOSE = { fieldname: 'close_date', label: 'Close Date', fieldtype: 'Date' }
const TITLE = { fieldname: 'title', label: 'Title', fieldtype: 'Data' }
const FIELDS = [STATUS, SOURCE, ORGANIZATION, OWNER, VALUE, CLOSE, TITLE]

const plan = (filters, doc = {}) => planPrefill({ filters, fields: FIELDS, doc, user: USER, now })

test('a single value is set and locked', () => {
  const p = plan({ organization: 'Acme', status: ['in', ['Won']], deal_owner: '@me' })
  assert.deepEqual(p.values, { organization: 'Acme', status: 'Won', deal_owner: USER })
  for (const fieldname of ['organization', 'status', 'deal_owner']) {
    assert.equal(p.overrides[fieldname].read_only, 1)
    assert.match(p.overrides[fieldname].tooltip, /this view's filter/)
  }
  assert.equal(p.validate({ organization: 'Acme', status: 'Won', deal_owner: USER }), null)
})

test('"is not set" locks an empty value', () => {
  const p = plan({ title: ['is', 'not set'] }, { title: 'x' })
  assert.equal(p.values.title, null)
  assert.equal(p.overrides.title.read_only, 1)
  assert.match(p.validate({ title: 'x' }), /Title must be empty/)
})

test('numbers and checks are set as numbers', () => {
  const p = planPrefill({
    filters: { deal_value: '100', converted: true },
    fields: [VALUE, { fieldname: 'converted', label: 'Converted', fieldtype: 'Check' }],
    user: USER,
  })
  assert.deepEqual(p.values, { deal_value: 100, converted: 1 })
})

test('a filter on a field not on the form: one value is set silently, others are ignored', () => {
  const p = plan({ converted: 0, probability: ['>', 10], lost_reason: ['is', 'not set'] })
  assert.deepEqual(p.values, { converted: 0 })
  assert.deepEqual(p.overrides, {})
  assert.equal(p.validate({}), null)
})

test('system fields and _assign are skipped', () => {
  const p = plan({ owner: USER, _assign: ['LIKE', '%@me%'], creation: ['>', '2026-01-01'], 'contacts.contact': 'X' })
  assert.deepEqual(p.values, {})
  assert.deepEqual(p.overrides, {})
})

test('Select "in" narrows the options and resets a value that is not allowed', () => {
  const p = plan({ status: ['in', ['Negotiation', 'Won']] }, { status: 'Qualification' })
  assert.deepEqual(p.overrides.status.options.map((o) => o.value), ['Negotiation', 'Won'])
  assert.equal(p.overrides.status.reqd, 1)
  assert.equal(p.values.status, 'Negotiation')
  assert.match(p.overrides.status.tooltip, /Status must be one of: Negotiation, Won/)
  assert.equal(p.validate({ status: 'Won' }), null)
  assert.match(p.validate({ status: 'Lost' }), /Status must be one of/)
})

test('Select "in" keeps a value that is allowed', () => {
  const p = plan({ status: ['in', 'Negotiation, Won'] }, { status: 'Won' })
  assert.equal('status' in p.values, false)
})

test('Select "not in" and "!=" leave the other options; text options stay text', () => {
  const p = plan({ status: ['not in', ['Won', 'Lost']], source: ['!=', 'Event'] }, { status: 'Qualification' })
  assert.deepEqual(p.overrides.status.options.map((o) => o.value), ['Qualification', 'Demo/Making', 'Proposal/Quotation', 'Negotiation'])
  assert.equal(p.overrides.source.options, '\nWeb\nReferral')
  assert.equal(p.overrides.source.reqd, undefined) // empty still passes "!="
  assert.equal('status' in p.values, false)
})

test('Select with one option left is locked; with none left, saving is blocked', () => {
  const one = plan({ status: ['not in', ['Qualification', 'Demo/Making', 'Proposal/Quotation', 'Negotiation', 'Lost']] })
  assert.equal(one.values.status, 'Won')
  assert.equal(one.overrides.status.read_only, 1)
  const none = plan({ status: ['like', '%Nothing%'] })
  assert.equal(none.overrides.status.options, undefined)
  assert.match(none.overrides.status.tooltip, /Status must contain "Nothing"/)
  assert.match(none.validate({ status: 'Won' }), /Status must contain/)
})

test('Link filters narrow the search, keep the field\'s own, and clear a value that breaks them', () => {
  const p = plan({ deal_owner: ['not in', ['a@x.com', 'b@x.com']], organization: ['like', '%acme%'] }, { deal_owner: 'a@x.com' })
  assert.deepEqual(p.overrides.deal_owner.link_filters, { enabled: 1, name: ['not in', ['a@x.com', 'b@x.com']] })
  assert.equal(p.values.deal_owner, null)
  assert.deepEqual(p.overrides.organization.link_filters, { name: ['like', '%acme%'] })
  assert.equal(p.validate({ organization: 'ACME Corp' }), null)
  assert.match(p.validate({ organization: 'Globex', deal_owner: 'c@x.com' }), /Organization must contain "acme"/)
})

test('number rules', () => {
  const p = plan({ deal_value: ['>', 10000] })
  assert.match(p.overrides.deal_value.tooltip, /Deal Value must be greater than 10000 \(this view's filter\)/)
  assert.match(p.validate({ deal_value: 500 }), /greater than 10000/)
  assert.match(p.validate({}), /greater than 10000/)
  assert.equal(p.validate({ deal_value: '20000' }), null)
  assert.equal(plan({ deal_value: ['<=', 5] }).validate({}), null) // empty counts as 0
  const between = plan({ deal_value: ['between', [10, 20]] })
  assert.equal(between.validate({ deal_value: 10 }), null)
  assert.equal(between.validate({ deal_value: 20 }), null)
  assert.ok(between.validate({ deal_value: 21 }))
})

test('text rules: like and not like', () => {
  assert.equal(plan({ title: ['LIKE', 'Big%'] }).validate({ title: 'big deal' }), null)
  assert.match(plan({ title: ['LIKE', 'Big%'] }).validate({ title: 'a big deal' }), /Title must start with "Big"/)
  assert.match(plan({ title: ['NOT LIKE', '%test%'] }).validate({ title: 'A Test deal' }), /must not contain "test"/)
  assert.equal(plan({ title: ['NOT LIKE', '%test%'] }).validate({}), null)
  assert.match(plan({ title: ['!=', 'X'] }).overrides.title.tooltip, /Title must not be X/)
})

test('"is set" makes the field required', () => {
  const p = plan({ title: ['is', 'set'] })
  assert.equal(p.overrides.title.reqd, 1)
  assert.match(p.validate({ title: '' }), /Title is required/)
  assert.equal(p.validate({ title: 'x' }), null)
})

test('date rules: comparisons, between and timespan', () => {
  assert.equal(plan({ close_date: ['>=', '2026-10-01'] }).validate({ close_date: '2026-10-01' }), null)
  assert.ok(plan({ close_date: ['>', '2026-10-01'] }).validate({ close_date: '2026-10-01' }))
  assert.ok(plan({ close_date: ['>', '2026-10-01'] }).validate({}))
  assert.equal(plan({ close_date: ['between', ['2026-10-01', '2026-10-31']] }).validate({ close_date: '2026-10-31' }), null)
  const thisWeek = plan({ close_date: ['timespan', 'this week'] })
  assert.match(thisWeek.overrides.close_date.tooltip, /Close Date must be in This week/)
  assert.equal(thisWeek.validate({ close_date: '2026-10-17' }), null)
  assert.ok(thisWeek.validate({ close_date: '2026-10-18' }))
  assert.ok(thisWeek.validate({}))
})

test('every broken rule is listed', () => {
  const p = plan({ deal_value: ['>', 10], title: ['is', 'set'] })
  assert.equal(p.validate({}).split('\n').length, 2)
})

test('timespans follow Frappe', () => {
  assert.deepEqual(timespanRange('this week', now), ['2026-10-11', '2026-10-17'])
  assert.deepEqual(timespanRange('this week', now, 'Monday'), ['2026-10-12', '2026-10-18'])
  assert.deepEqual(timespanRange('last week', now, 'Monday'), ['2026-10-05', '2026-10-11'])
  assert.deepEqual(timespanRange('next month', now), ['2026-11-01', '2026-11-30'])
  assert.deepEqual(timespanRange('this quarter', now), ['2026-10-01', '2026-12-31'])
  assert.deepEqual(timespanRange('last quarter', now), ['2026-07-01', '2026-09-30'])
  assert.deepEqual(timespanRange('last 6 months', now), ['2026-04-01', '2026-09-30'])
  assert.deepEqual(timespanRange('next 6 months', now), ['2027-01-01', '2027-06-30'])
  assert.deepEqual(timespanRange('yesterday', now), ['2026-10-13', '2026-10-13'])
  assert.deepEqual(timespanRange('next 7 days', now), ['2026-10-14', '2026-10-21'])
  assert.deepEqual(timespanRange('last year', now), ['2025-01-01', '2025-12-31'])
  assert.equal(timespanRange('someday', now), null)
})

test('filter shapes', () => {
  assert.deepEqual(normalizeFilter('Open', USER), { op: '=', value: 'Open' })
  assert.deepEqual(normalizeFilter(['in', 'a, b'], USER), { op: 'in', value: ['a', 'b'] })
  assert.deepEqual(normalizeFilter(['not in', ['a']], USER), { op: '!=', value: 'a' })
  assert.deepEqual(normalizeFilter(['is not', 'set'], USER), { op: 'is', value: 'not set' })
  assert.deepEqual(normalizeFilter(['LIKE', '%@me%'], USER), { op: 'like', value: `%${USER}%` })
  assert.deepEqual(normalizeFilter('bob@media.com', USER), { op: '=', value: 'bob@media.com' })
  assert.deepEqual(normalizeFilter(['between', '2026-01-01, 2026-02-01'], USER), { op: 'between', value: ['2026-01-01', '2026-02-01'] })
  assert.equal(normalizeFilter(['descendants of', 'x'], USER), null)
})

test('Kanban: only the columns the board shows are offered', () => {
  const columns = { field: 'status', values: ['Qualification', 'Negotiation', 'Won'] }
  const p = planPrefill({ filters: {}, columns, fields: FIELDS, doc: { status: 'Lost' }, user: USER })
  assert.deepEqual(p.overrides.status.options.map((o) => o.value), ['Qualification', 'Negotiation', 'Won'])
  assert.equal(p.values.status, 'Qualification')
  assert.match(p.overrides.status.tooltip, /Status must be one of: Qualification, Negotiation, Won \(the columns this board shows\)/)
  assert.equal(p.validate({ status: 'Won' }), null)
  assert.match(p.validate({ status: 'Lost' }), /the columns this board shows/)
})

test('Kanban: the columns and the view\'s filter both apply', () => {
  const columns = { field: 'status', values: ['Qualification', 'Negotiation', 'Won'] }
  const p = planPrefill({ filters: { status: ['not in', ['Won', 'Lost']] }, columns, fields: FIELDS, doc: { status: 'Negotiation' }, user: USER })
  assert.deepEqual(p.overrides.status.options.map((o) => o.value), ['Qualification', 'Negotiation'])
  assert.equal('status' in p.values, false)
  assert.match(p.overrides.status.tooltip, /one of: Qualification, Negotiation \(this view's filter and columns\)/)
  const one = planPrefill({ filters: { status: ['in', ['Won', 'Negotiation', 'Lost']] }, columns: { field: 'status', values: ['Won', 'Qualification'] }, fields: FIELDS, user: USER })
  assert.equal(one.values.status, 'Won')
  assert.equal(one.overrides.status.read_only, 1)
})

test('Kanban: no change when every column is shown, or the column is set by "+"', () => {
  const all = { field: 'status', values: STATUS.options.map((o) => o.value) }
  assert.deepEqual(planPrefill({ columns: all, fields: FIELDS, user: USER }).overrides, {})
  const plus = planPrefill({ filters: { status: 'Won' }, columns: { field: 'status', values: ['Won', 'Lost'] }, fields: FIELDS, user: USER })
  assert.deepEqual(plus.overrides.status, { read_only: 1, tooltip: "Set by this view's filter" })
  // a Link column field is left alone
  const owners = planPrefill({ columns: { field: 'deal_owner', values: ['a@x.com'] }, fields: FIELDS, user: USER })
  assert.deepEqual(owners.overrides, {})
})
