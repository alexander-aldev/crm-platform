"""Roles for the Másquetú platform services' service user (platform@<site>).

Services outside the CRM (the daily activity digest, ...) reach a site over its REST API
as one service user. That user should not be a System Manager (hosting-architecture
§4.3), so it gets a read-only role made for it:

Platform Digest Reader
	Reads what the daily activity digest reports on: every user's leads, deals, tasks,
	notes, calls, sent emails, assignments and status changes (Version), the deal and
	lead statuses, and users. No write, create or delete anywhere.

Two more things are needed for it to see every user's records, not only its own:

- Leads and deals: the role is listed under the `crm_read_all_roles` hook
  (crm-patches/<tag>/0006), so the sales hierarchy rules don't narrow its reads.
- Emails (Communication): Frappe lists other people's emails only to System Manager and
  Super Email User, by role name, so the service user also gets Super Email User. That
  role has no permissions of its own, and a new site doesn't have it: `apply` creates it.

Done in code rather than as fixtures: a role's first rule on a DocType replaces that
DocType's standard permissions with Custom DocPerms, and `frappe.permissions.add_permission`
copies the standard ones over first, where a Custom DocPerm fixture would leave every other
role without access. `apply` runs after install and after every migrate, and only adds
what is missing.
"""

import frappe
from frappe.permissions import add_permission

PLATFORM_DIGEST_READER = "Platform Digest Reader"
# Checked by name in frappe/core/doctype/communication/communication.py; not created by Frappe
SUPER_EMAIL_USER = "Super Email User"

# What services/digest reads (digest/collect.py in the platform repository). Keep in step.
DIGEST_READS = (
	"CRM Lead",
	"CRM Deal",
	"CRM Lead Status",
	"CRM Deal Status",
	"CRM Task",
	"CRM Call Log",
	"FCRM Note",
	"Communication",
	"ToDo",
	"Version",
	"User",
)

ROLES = {PLATFORM_DIGEST_READER: DIGEST_READS}


def apply():
	ensure_role(SUPER_EMAIL_USER)
	for role, doctypes in ROLES.items():
		ensure_role(role)
		for doctype in doctypes:
			grant_read(doctype, role)


def ensure_role(role: str):
	if frappe.db.exists("Role", role):
		return
	frappe.get_doc(
		{
			"doctype": "Role",
			"role_name": role,
			# An API account: no desk, and it doesn't make its user a System User
			"desk_access": 0,
		}
	).insert(ignore_permissions=True)


def grant_read(doctype: str, role: str):
	"""Read (permlevel 0) on doctype for role, keeping the DocType's other rules."""
	if not frappe.db.exists("DocType", doctype):
		return
	existing = frappe.db.get_value(
		"Custom DocPerm",
		{"parent": doctype, "role": role, "permlevel": 0, "if_owner": 0},
		["name", "read", "export"],
		as_dict=True,
	)
	if existing and existing.read and not existing.export:
		return
	name = existing.name if existing else add_permission(doctype, role, permlevel=0, ptype="read")
	# Read only: a new Custom DocPerm also turns export on
	frappe.db.set_value("Custom DocPerm", name, {"read": 1, "export": 0})
	frappe.clear_cache(doctype=doctype)
