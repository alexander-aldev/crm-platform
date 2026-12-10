from types import SimpleNamespace

import frappe

try:  # Frappe v16
	from frappe.tests import IntegrationTestCase as TestCase
except ImportError:  # Frappe v15
	from frappe.tests.utils import FrappeTestCase as TestCase

from crm.fcrm.doctype.crm_view_settings.crm_view_settings import (
	create_or_update_standard_view,
	set_as_default,
)

from crm_platform.api import views


def _user():
	email = f"lastview-{frappe.generate_hash(length=8)}@example.com"
	frappe.get_doc(
		{
			"doctype": "User",
			"email": email,
			"first_name": "Last View Test",
			"send_welcome_email": 0,
			"roles": [{"role": "Sales User"}],
		}
	).insert(ignore_permissions=True)
	return email


def _view(label, user, **fields):
	return frappe.get_doc(
		{
			"doctype": "CRM View Settings",
			"label": label,
			"dt": "CRM Deal",
			"route_name": "Deals",
			"type": "kanban",
			"user": user,
			**fields,
		}
	).insert(ignore_permissions=True)


def _default(user, route="Deals"):
	return frappe.db.get_value(
		"CRM View Settings", {"is_default": 1, "route_name": route, "user": user}, ["name", "type"], as_dict=True
	)


class TestLastView(TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		self.user = _user()
		self.pipeline = _view("Pipeline: Test", "", public=1)  # like the Pipedrive pipelines
		frappe.set_user(self.user)
		self.kanban = create_or_update_standard_view({"doctype": "CRM Deal", "type": "kanban", "route_name": "Deals"})
		set_as_default(name=self.kanban.name)

	def tearDown(self):
		frappe.set_user("Administrator")
		frappe.db.rollback()
		frappe.cache.hdel("_user_settings", f"{views.SETTINGS_DOCTYPE}::{self.user}")

	def _redirect(self, path, query=b""):
		"""Where open_last_view sends a page load of `path`, or None."""
		frappe.local.request = SimpleNamespace(path=path, method="GET", query_string=query)
		frappe.local.flags.redirect_location = None
		try:
			views.open_last_view({"boot": {}})
		except frappe.Redirect as redirect:
			self.assertEqual(redirect.http_status_code, 302)
			return frappe.local.flags.redirect_location
		finally:
			del frappe.local.request
		return None

	# ---- the CRM default ----

	def test_the_default_view_needs_no_change(self):
		self.assertEqual(views.visited("deals", "kanban"), {"default_changed": False})
		self.assertEqual(_default(self.user).name, self.kanban.name)

	def test_another_view_type_becomes_the_default(self):
		self.assertEqual(views.visited("deals", "group_by"), {"default_changed": True})
		self.assertEqual(_default(self.user).type, "group_by")
		# the existing board view is kept as it was, and reused when the user comes back
		self.assertEqual(views.visited("deals", "kanban"), {"default_changed": True})
		self.assertEqual(_default(self.user).name, self.kanban.name)

	def test_an_own_saved_view_becomes_the_default(self):
		mine = _view("Mine", self.user)
		self.assertEqual(views.visited("deals", "kanban", str(mine.name)), {"default_changed": True})
		self.assertEqual(_default(self.user).name, mine.name)

	def test_a_public_view_is_remembered_but_never_made_a_default(self):
		self.assertEqual(views.visited("deals", "kanban", str(self.pipeline.name)), {"default_changed": False})
		self.assertEqual(_default(self.user).name, self.kanban.name)
		self.assertFalse(frappe.db.get_value("CRM View Settings", self.pipeline.name, "is_default"))
		self.assertEqual(self._redirect("/crm/deals"), f"/crm/deals/view/kanban?view={self.pipeline.name}")

	def test_without_a_default_the_list_view_needs_none(self):
		frappe.db.set_value("CRM View Settings", self.kanban.name, "is_default", 0)
		self.assertEqual(views.visited("deals", "list"), {"default_changed": False})
		self.assertIsNone(_default(self.user))

	def test_an_unknown_view_or_another_users_view_is_ignored(self):
		frappe.set_user("Administrator")
		theirs = _view("Theirs", "Administrator")
		frappe.set_user(self.user)
		for name in ("999999", str(theirs.name)):
			self.assertEqual(views.visited("deals", "kanban", name), {"default_changed": False})
		self.assertIsNone(self._redirect("/crm"))

	def test_an_unknown_list_or_view_type_is_refused(self):
		self.assertRaises(frappe.ValidationError, views.visited, "settings", "list")
		self.assertRaises(frappe.ValidationError, views.visited, "deals", "calendar")

	# ---- the redirect ----

	def test_login_goes_back_to_the_last_list_and_view(self):
		self.assertIsNone(self._redirect("/crm"))  # nothing remembered: the CRM decides
		views.visited("leads", "list")
		views.visited("deals", "kanban", str(self.pipeline.name))
		self.assertEqual(self._redirect("/crm"), f"/crm/deals/view/kanban?view={self.pipeline.name}")
		self.assertEqual(self._redirect("/crm/"), f"/crm/deals/view/kanban?view={self.pipeline.name}")
		self.assertEqual(self._redirect("/crm/leads"), "/crm/leads/view/list")

	def test_the_last_view_is_stored_in_the_database(self):
		views.visited("deals", "kanban", str(self.pipeline.name))
		frappe.cache.hdel("_user_settings", f"{views.SETTINGS_DOCTYPE}::{self.user}")
		self.assertEqual(self._redirect("/crm"), f"/crm/deals/view/kanban?view={self.pipeline.name}")

	def test_no_redirect_for_other_pages_links_with_filters_or_a_deleted_view(self):
		views.visited("deals", "kanban", str(self.pipeline.name))
		self.assertIsNone(self._redirect("/crm/deals/view/list"))
		self.assertIsNone(self._redirect("/crm/deals/CRM-DEAL-2026-00001"))
		self.assertIsNone(self._redirect("/crm/tasks"))  # never visited
		self.assertIsNone(self._redirect("/crm/deals", b"status=Open"))
		frappe.delete_doc("CRM View Settings", self.pipeline.name, ignore_permissions=True, force=True)
		self.assertIsNone(self._redirect("/crm"))

	def test_no_redirect_outside_the_crm_page(self):
		views.visited("deals", "kanban")
		frappe.local.request = SimpleNamespace(path="/crm", method="GET", query_string=b"")
		try:
			views.open_last_view({})  # a website page without the CRM's boot
		finally:
			del frappe.local.request

	def test_remembered_per_user(self):
		views.visited("deals", "kanban")
		frappe.set_user("Administrator")
		other = _user()
		frappe.set_user(other)
		try:
			self.assertIsNone(views.last_view_url("deals"))
		finally:
			frappe.cache.hdel("_user_settings", f"{views.SETTINGS_DOCTYPE}::{other}")
		frappe.set_user(self.user)
		self.assertEqual(views.last_view_url("deals"), "/crm/deals/view/kanban")
