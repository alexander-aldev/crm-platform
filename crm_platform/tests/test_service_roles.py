"""The platform services' read-only role (crm_platform/service_roles.py)."""

import frappe

try:  # Frappe v16
	from frappe.tests import IntegrationTestCase as TestCase
except ImportError:  # Frappe v15
	from frappe.tests.utils import FrappeTestCase as TestCase

from crm_platform import service_roles
from crm_platform.service_roles import DIGEST_READS, PLATFORM_DIGEST_READER


def _user(*roles):
	email = f"roles-{frappe.generate_hash(length=8)}@example.com"
	frappe.get_doc(
		{
			"doctype": "User",
			"email": email,
			"first_name": "Roles Test",
			"send_welcome_email": 0,
			"roles": [{"role": role} for role in roles],
		}
	).insert(ignore_permissions=True)
	return email


def _names(doctype, **filters):
	return set(frappe.get_list(doctype, filters=filters, pluck="name"))


class TestPlatformDigestReader(TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		service_roles.apply()
		self.reader = _user(PLATFORM_DIGEST_READER, "Super Email User")
		self.seller = _user("Sales User")
		self.other_seller = _user("Sales User")

	def tearDown(self):
		frappe.set_user("Administrator")
		frappe.db.rollback()

	def test_role_is_an_api_role(self):
		self.assertEqual(frappe.db.get_value("Role", PLATFORM_DIGEST_READER, "desk_access"), 0)

	def test_reads_only(self):
		for doctype in DIGEST_READS:
			rules = frappe.get_all(
				"Custom DocPerm",
				filters={"parent": doctype, "role": PLATFORM_DIGEST_READER},
				fields=["permlevel", "read", "write", "create", "delete", "submit", "cancel", "amend", "export"],
			)
			self.assertEqual(len(rules), 1, doctype)
			rule = rules[0]
			self.assertEqual((rule.permlevel, rule.read), (0, 1), doctype)
			self.assertFalse(
				any(rule[p] for p in ("write", "create", "delete", "submit", "cancel", "amend", "export")), doctype
			)
		for doctype in ("CRM Deal", "CRM Task", "FCRM Note", "Version"):
			for ptype in ("write", "create", "delete", "export"):
				self.assertFalse(frappe.has_permission(doctype, ptype, user=self.reader), (doctype, ptype))
		# Every user's own User record is shared with them for writing, so ask about another one
		for ptype in ("write", "delete"):
			self.assertFalse(frappe.has_permission("User", ptype, doc=self.seller, user=self.reader), ptype)

	def test_apply_is_idempotent(self):
		before = frappe.db.count("Custom DocPerm", {"role": PLATFORM_DIGEST_READER})
		service_roles.apply()
		self.assertEqual(frappe.db.count("Custom DocPerm", {"role": PLATFORM_DIGEST_READER}), before)

	def test_other_roles_keep_their_rules(self):
		# The role's rule turned each DocType's standard permissions into Custom DocPerms;
		# the standard roles must have come along.
		for doctype in DIGEST_READS:
			standard = set(frappe.get_all("DocPerm", filters={"parent": doctype}, pluck="role"))
			custom = set(frappe.get_all("Custom DocPerm", filters={"parent": doctype}, pluck="role"))
			self.assertLessEqual(standard, custom, doctype)
		self.assertTrue(frappe.has_permission("Version", "read", user=_user("System Manager")))
		self.assertTrue(frappe.has_permission("CRM Task", "write", user=self.seller))

	def test_sees_other_users_records(self):
		todo = frappe.get_doc(
			{"doctype": "ToDo", "description": "Call back", "allocated_to": self.seller}
		).insert(ignore_permissions=True)
		email = frappe.get_doc(
			{
				"doctype": "Communication",
				"communication_type": "Communication",
				"communication_medium": "Email",
				"sent_or_received": "Sent",
				"sender": self.seller,
				"subject": "Proposal",
			}
		).insert(ignore_permissions=True)
		org = frappe.get_doc(
			{"doctype": "CRM Organization", "organization_name": f"Roles {frappe.generate_hash(length=6)}"}
		).insert()
		deal = frappe.get_doc({"doctype": "CRM Deal", "organization": org.name}).insert()
		task = frappe.get_doc(
			{
				"doctype": "CRM Task",
				"title": "Send the proposal",
				"assigned_to": self.seller,
				"reference_doctype": "CRM Deal",
				"reference_docname": deal.name,
			}
		).insert()
		# A status change, for a Version row
		deal.status = next(
			s
			for s in frappe.get_all("CRM Deal Status", filters={"type": ["in", ["Open", "Ongoing"]]}, pluck="name", order_by="position")
			if s != deal.status
		)
		deal.save()
		version = frappe.get_all(
			"Version", filters={"ref_doctype": "CRM Deal", "docname": deal.name}, pluck="name", limit=1
		)

		frappe.set_user(self.reader)
		self.assertIn(todo.name, _names("ToDo", name=todo.name))
		self.assertIn(email.name, _names("Communication", name=email.name))
		self.assertIn(task.name, _names("CRM Task", name=task.name))
		self.assertIn(self.seller, _names("User", name=self.seller))
		self.assertTrue(_names("CRM Deal Status"))
		if version:
			self.assertIn(version[0], _names("Version", name=version[0]))

		# Another Sales User, without the role, sees none of it
		frappe.set_user(self.other_seller)
		self.assertNotIn(todo.name, _names("ToDo", name=todo.name))
		self.assertNotIn(email.name, _names("Communication", name=email.name))
		self.assertFalse(frappe.has_permission("Version", "read"))
