"""Kanban as the starting view of the CRM lists that have a board: Leads, Deals and Tasks.

The CRM keeps one default view per user and list: `is_default` on one of the user's
CRM View Settings, matched to the list by its route_name. A list opened without a
view type (from the sidebar, or /crm) opens that view, or the list view when there
is none. This makes the Kanban board the default for each CRM user who has no
default on those lists yet. A default that is already there is left alone; from
then on public/js/masquetu.js moves it to the last view the user opened.

It runs as the user, through the CRM's own functions, so the views it makes are the
ones the CRM's "Set As Default" makes: at login for that user, and after migrate for
every CRM user. Not in masquetu.js: the CRM's router looks up the default before
extensions have loaded, so a first visit would still open the list view.
"""

import frappe

from crm.fcrm.doctype.crm_view_settings.crm_view_settings import (
	create_or_update_standard_view,
	set_as_default,
)

# Doctype -> the route name of its list (apps/crm/frontend/src/router.js)
KANBAN_LISTS = {"CRM Lead": "Leads", "CRM Deal": "Deals", "CRM Task": "Tasks"}
CRM_ROLES = {"System Manager", "Sales Manager", "Sales User"}  # crm.api.session.CRM_ALLOWED_ROLES
SAVEPOINT = "crm_platform_default_views"


def on_session_creation(login_manager):
	"""Login hook. The new session already belongs to the user: frappe.set_user here
	would overwrite the session's sid, so seed() runs as is."""
	user = frappe.session.user
	if user and user != "Guest" and is_crm_user(user):
		_seed_safely(user)


def seed_all():
	"""after_migrate: every enabled CRM user."""
	previous = frappe.session.user
	try:
		for user in crm_users():
			frappe.set_user(user)
			_seed_safely(user)
	finally:
		frappe.set_user(previous)


def seed():
	"""Make Kanban the session user's default on each board list that has no default.

	Returns the doctypes it changed."""
	user = frappe.session.user
	changed = []
	for doctype, route in KANBAN_LISTS.items():
		if has_default(user, route):
			continue
		name = frappe.db.get_value(
			"CRM View Settings",
			{"dt": doctype, "type": "kanban", "is_standard": 1, "user": user},
			"name",
		)
		# An existing board view is reused as it is: create_or_update_standard_view would
		# reset its columns, filters and kanban settings.
		if not name:
			name = create_or_update_standard_view({"doctype": doctype, "type": "kanban", "route_name": route}).name
		set_as_default(name=name)
		changed.append(doctype)
	return changed


def has_default(user, route):
	"""Whether the CRM would find a default for this list: one of the user's own views or a
	public one (no user), as crm.api.views.get_views returns them."""
	users = frappe.get_all(
		"CRM View Settings", filters={"is_default": 1, "route_name": route}, pluck="user"
	)
	return any(u in (None, "", user) for u in users)


def is_crm_user(user):
	return bool(CRM_ROLES & set(frappe.get_roles(user)))


def crm_users():
	users = frappe.get_all(
		"Has Role",
		filters={"parenttype": "User", "role": ["in", list(CRM_ROLES)]},
		pluck="parent",
		distinct=True,
	)
	if not users:
		return []
	return frappe.get_all(
		"User", filters={"name": ["in", users], "enabled": 1}, pluck="name", order_by="name asc"
	)


def _seed_safely(user):
	# Never fail a login or a migrate over a view: undo this user's part and log it.
	frappe.db.savepoint(SAVEPOINT)
	try:
		seed()
	except Exception:
		frappe.db.rollback(save_point=SAVEPOINT)
		frappe.log_error(title=f"crm_platform: Kanban default views for {user}")
