"""Tests for crm-patches/<tag>/0006-read-all-roles.patch: the `crm_read_all_roles` hook.

They need a CRM with that patch applied and skip themselves on one without it.
crm_platform lists Platform Digest Reader under the hook (hooks.py).
"""

import unittest

import frappe

try:  # Frappe v16
	from frappe.tests import IntegrationTestCase as TestCase
except ImportError:  # Frappe v15
	from frappe.tests.utils import FrappeTestCase as TestCase

from crm.permissions import org_hierarchy

from crm_platform import service_roles
from crm_platform.service_roles import PLATFORM_DIGEST_READER

PATCHED = hasattr(org_hierarchy, "_reads_all")


def _user(*roles):
	email = f"readall-{frappe.generate_hash(length=8)}@example.com"
	frappe.get_doc(
		{
			"doctype": "User",
			"email": email,
			"first_name": "Read All Test",
			"send_welcome_email": 0,
			"roles": [{"role": role} for role in roles],
		}
	).insert(ignore_permissions=True)
	return email


def _visible(doctype, name):
	return bool(frappe.get_list(doctype, filters={"name": name}, pluck="name"))


@unittest.skipUnless(PATCHED, "crm-patches 0006-read-all-roles is not applied")
class TestReadAllRoles(TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		service_roles.apply()
		self.reader = _user(PLATFORM_DIGEST_READER)
		self.owner = _user("Sales User")
		self.other = _user("Sales User")
		org = frappe.get_doc(
			{"doctype": "CRM Organization", "organization_name": f"Read All {frappe.generate_hash(length=6)}"}
		).insert()
		self.deal = frappe.get_doc(
			{"doctype": "CRM Deal", "organization": org.name, "deal_owner": self.owner}
		).insert()
		self.lead = frappe.get_doc(
			{"doctype": "CRM Lead", "first_name": "Read All", "lead_owner": self.owner}
		).insert()

	def tearDown(self):
		frappe.set_user("Administrator")
		frappe.db.rollback()

	def test_hook_lists_the_role(self):
		self.assertIn(PLATFORM_DIGEST_READER, frappe.get_hooks("crm_read_all_roles"))

	def test_role_reads_every_lead_and_deal(self):
		frappe.set_user(self.reader)
		self.assertTrue(_visible("CRM Deal", self.deal.name))
		self.assertTrue(_visible("CRM Lead", self.lead.name))
		self.assertTrue(frappe.has_permission("CRM Deal", "read", doc=self.deal.name))
		self.assertTrue(frappe.has_permission("CRM Lead", "read", doc=self.lead.name))

	def test_role_does_not_write(self):
		for doctype, doc in (("CRM Deal", self.deal), ("CRM Lead", self.lead)):
			for ptype in ("write", "delete"):
				self.assertFalse(frappe.has_permission(doctype, ptype, doc=doc.name, user=self.reader))
			self.assertFalse(frappe.has_permission(doctype, "create", user=self.reader))

	def test_sales_users_unchanged(self):
		frappe.set_user(self.other)
		self.assertFalse(_visible("CRM Deal", self.deal.name))
		self.assertFalse(_visible("CRM Lead", self.lead.name))
		frappe.set_user(self.owner)
		self.assertTrue(_visible("CRM Deal", self.deal.name))
		self.assertTrue(frappe.has_permission("CRM Deal", "write", doc=self.deal.name))
