// Tests for "lists open at the view last used" in public/js/masquetu.js: which
// list view a URL shows. What is remembered and made the default is decided on
// the server (crm_platform/api/views.py, tests in crm_platform/tests/test_views.py).
//
//   node --test crm_platform/tests/js/views.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { listPage } from '../../public/js/masquetu.js'

test('listPage: the list, view type and saved view of a URL', () => {
  assert.deepEqual(listPage('/crm/deals/view/kanban'), { page: 'deals', type: 'kanban', view: null })
  assert.deepEqual(listPage('/crm/deals/view/kanban/', '?view=11&status=Open'), { page: 'deals', type: 'kanban', view: '11' })
  assert.deepEqual(listPage('/crm/call-logs/view/list'), { page: 'call-logs', type: 'list', view: null })
  assert.equal(listPage('/crm/notes/view/group_by').page, 'notes')
})

test('listPage: null for other pages and for a view type the router will replace', () => {
  assert.equal(listPage('/crm'), null)
  assert.equal(listPage('/crm/deals'), null)
  assert.equal(listPage('/crm/deals/CRM-DEAL-2026-00001'), null)
  assert.equal(listPage('/crm/deals/view/Pipeline%3A%20Fleetmetrics'), null)
  assert.equal(listPage('/crm/settings/view/list'), null)
  assert.equal(listPage('/app/crm-deal/view/list'), null)
})
