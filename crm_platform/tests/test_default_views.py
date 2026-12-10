import frappe

try:  # Frappe v16
	from frappe.tests import IntegrationTestCase as TestCase
except ImportError:  # Frappe v15
	from frappe.tests.utils import FrappeTestCase as TestCase

from crm.fcrm.doctype.crm_view_settings.crm_view_settings import (
	create_or_update_standard_view,
	set_as_default,
)

from crm_platform import default_views


def _user(*roles):
	email = f"views-{frappe.generate_hash(length=8)}@example.com"
	frappe.get_doc(
		{
			"doctype": "User",
			"email": email,
			"first_name": "Views Test",
			"send_welcome_email": 0,
			"roles": [{"role": role} for role in roles],
		}
	).insert(ignore_permissions=True)
	return email


def _default(user, route):
	return frappe.db.get_value(
		"CRM View Settings",
		{"is_default": 1, "route_name": route, "user": user},
		["name", "type", "is_standard", "dt"],
		as_dict=True,
	)


class TestKanbanDefaultViews(TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		self.user = _user("Sales User")
		frappe.set_user(self.user)

	def tearDown(self):
		frappe.set_user("Administrator")
		frappe.db.rollback()

	def test_kanban_becomes_the_default_of_each_board_list(self):
		self.assertEqual(default_views.seed(), ["CRM Lead", "CRM Deal", "CRM Task"])
		for doctype, route in default_views.KANBAN_LISTS.items():
			view = _default(self.user, route)
			self.assertEqual((view.type, view.is_standard, view.dt), ("kanban", 1, doctype))
		self.assertEqual(default_views.seed(), [])

	def test_a_default_the_user_has_is_kept(self):
		set_as_default(type="list", doctype="CRM Deal")
		self.assertEqual(default_views.seed(), ["CRM Lead", "CRM Task"])
		self.assertEqual(_default(self.user, "Deals").type, "list")

	def test_an_existing_board_view_is_reused_as_it_is(self):
		existing = create_or_update_standard_view(
			{"doctype": "CRM Deal", "type": "kanban", "route_name": "Deals", "kanban_fields": ["deal_owner"]}
		)
		default_views.seed()
		view = _default(self.user, "Deals")
		self.assertEqual(view.name, existing.name)
		self.assertEqual(
			frappe.parse_json(frappe.db.get_value("CRM View Settings", existing.name, "kanban_fields")),
			["deal_owner"],
		)

	def test_a_public_default_counts_as_a_default(self):
		frappe.get_doc(
			{
				"doctype": "CRM View Settings",
				"label": "Everyone's deals",
				"dt": "CRM Deal",
				"route_name": "Deals",
				"type": "list",
				"user": "",
				"public": 1,
				"is_default": 1,
			}
		).insert(ignore_permissions=True)
		self.assertEqual(default_views.seed(), ["CRM Lead", "CRM Task"])

	def test_login_seeds_crm_users_only(self):
		default_views.on_session_creation(login_manager=None)
		self.assertEqual(_default(self.user, "Leads").type, "kanban")

		frappe.set_user("Administrator")
		outsider = _user()
		frappe.set_user(outsider)
		default_views.on_session_creation(login_manager=None)
		self.assertIsNone(_default(outsider, "Leads"))

	def test_seed_all_runs_as_each_user_and_restores_the_session_user(self):
		frappe.set_user("Administrator")
		default_views.seed_all()
		self.assertEqual(frappe.session.user, "Administrator")
		self.assertEqual(_default(self.user, "Deals").type, "kanban")
