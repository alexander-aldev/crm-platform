"""Lists open at the view the user last used, and the CRM at the list they were last on.

The CRM keeps one default view per user and list (`is_default` on one of the user's
CRM View Settings) and opens it when a list is opened without a view type. Two things
it can't do:

- Make a public view one user's default: the flag is on the shared record, so it
  would be everyone's default. The Pipedrive pipelines are public views.
- Remember the last list: /crm (where login lands) opens the first list with a
  default, Leads before Deals.

So the last view of each list, and the last list, are also kept here, per user, in
Frappe's user settings (`__UserSettings`, under the CRM View Settings doctype).

- `visited`: masquetu.js reports each list view the user opens. It is remembered, and
  made the CRM default too when it is the user's own (as "Set As Default" would), so
  the sidebar opens it within the session.
- `open_last_view` (update_website_context): a page load of /crm goes to the last list,
  and of /crm/<list> to that list's last view, public ones included. Within a session
  the sidebar still follows the CRM default, so after a public view it opens the
  user's own default view of that list.
"""

import json
import re
from urllib.parse import urlencode

import frappe
from frappe import _
from frappe.model.utils.user_settings import get_user_settings, update_user_settings

from crm.api import check_app_permission
from crm.api.views import get_views
from crm.fcrm.doctype.crm_view_settings.crm_view_settings import (
	create_or_update_standard_view,
	set_as_default,
)

# URL segment under /crm -> (route name, doctype) of the list (apps/crm/frontend/src/router.js).
# The same table is LIST_PAGES in public/js/masquetu.js.
LISTS = {
	"leads": ("Leads", "CRM Lead"),
	"deals": ("Deals", "CRM Deal"),
	"tasks": ("Tasks", "CRM Task"),
	"notes": ("Notes", "FCRM Note"),
	"contacts": ("Contacts", "Contact"),
	"organizations": ("Organizations", "CRM Organization"),
	"call-logs": ("Call Logs", "CRM Call Log"),
	"data-import": ("Data Imports", "Data Import"),
}
VIEW_TYPES = ("list", "kanban", "group_by")
SETTINGS_DOCTYPE = "CRM View Settings"
SETTINGS_KEY = "masquetu_last_views"  # {"last": "deals", "lists": {"deals": {"type": "kanban", "view": "11"}}}
LIST_ROOT = re.compile(r"/crm/([^/]+)")


@frappe.whitelist(methods=["POST"])
def visited(page: str, view_type: str, view: str | None = None) -> dict:
	"""The user opened a list view: /crm/<page>/view/<view_type>, with ?view=<view> for a saved view.

	Returns whether the user's CRM default for the list changed, so the frontend can
	reload its views."""
	if not check_app_permission():
		frappe.throw(_("Not permitted"), frappe.PermissionError)
	if page not in LISTS or view_type not in VIEW_TYPES:
		frappe.throw(_("Unknown list view"))
	route, doctype = LISTS[page]
	views = get_views(doctype)  # the user's own views and the public ones
	record = None
	if view:
		record = _find(views, view)
		if not record:
			return {"default_changed": False}
		view = str(record.name)
	_remember(page, view_type, view)
	return {"default_changed": _make_default(views, route, doctype, view_type, record)}


def open_last_view(context):
	"""update_website_context: redirect a page load of /crm or /crm/<list> to the view last used."""
	request = getattr(frappe.local, "request", None)
	if (
		not isinstance(context.get("boot"), dict)  # only the CRM page has boot
		or not request
		or request.method != "GET"
		or request.query_string  # a link with filters opens as it says
		or frappe.session.user == "Guest"
	):
		return
	path = request.path.rstrip("/")
	if path == "/crm":
		page = _settings().get("last")
	else:
		match = LIST_ROOT.fullmatch(path)
		page = match and match[1]
	url = last_view_url(page)
	if not url:
		return
	frappe.local.flags.redirect_location = url
	# 302: the target changes with every visit, and v16 lets browsers cache a 301
	redirect = frappe.Redirect()
	redirect.http_status_code = 302
	raise redirect


def last_view_url(page):
	"""The URL of the view last used on a list, or None when there is none to go back to."""
	if page not in LISTS:
		return None
	last = (_settings().get("lists") or {}).get(page) or {}
	view_type, view = last.get("type"), last.get("view")
	if view_type not in VIEW_TYPES:
		return None
	url = f"/crm/{page}/view/{view_type}"
	if not view:
		return url
	record = frappe.db.get_value("CRM View Settings", view, ["dt", "user", "public"], as_dict=True)
	visible = record and record.dt == LISTS[page][1] and (record.public or record.user == frappe.session.user)
	return f"{url}?{urlencode({'view': view})}" if visible else None


def _find(views, name):
	return next((v for v in views if str(v.name) == str(name)), None)


def _current_default(views, route):
	# The CRM's views store keeps the last default it reads for a route, so the last one here
	defaults = [v for v in views if v.is_default and v.route_name == route]
	return defaults[-1] if defaults else None


def _make_default(views, route, doctype, view_type, record):
	"""Make the view the user's CRM default for the list, unless it is already, or can't be."""
	current = _current_default(views, route)
	if record:
		# Only the user's own views: a public view's flag would be everyone's default
		if record.dt != doctype or record.user != frappe.session.user:
			return False
		if current and str(current.name) == str(record.name):
			return False
		set_as_default(name=record.name)
		return True
	own = next(
		(
			v
			for v in views
			if v.is_standard and v.user == frappe.session.user and v.dt == doctype and (v.type or "list") == view_type
		),
		None,
	)
	if current:
		if own and str(own.name) == str(current.name):
			return False
	elif view_type == "list":
		return False  # with no default, the CRM opens the list view
	if not own:
		# route_name is passed: the CRM's own guess is wrong for some lists ("FCRM Notes")
		own = create_or_update_standard_view({"doctype": doctype, "type": view_type, "route_name": route})
	# By name: with only a type, set_as_default rebuilds the view and drops its filters,
	# columns and kanban settings
	set_as_default(name=own.name)
	return True


def _settings():
	try:
		settings = json.loads(get_user_settings(SETTINGS_DOCTYPE))
	except ValueError:
		return {}
	value = settings.get(SETTINGS_KEY) if isinstance(settings, dict) else None
	return value if isinstance(value, dict) else {}


def _remember(page, view_type, view):
	settings = _settings()
	lists = settings.get("lists") or {}
	entry = {"type": view_type, "view": view}
	if settings.get("last") == page and lists.get(page) == entry:
		return
	lists[page] = entry
	update_user_settings(SETTINGS_DOCTYPE, {SETTINGS_KEY: {"last": page, "lists": lists}})
	_write_through()


def _write_through():
	"""User settings live in the cache and reach the database hourly (sync_user_settings);
	write this user's row now, so a Redis restart can't lose it."""
	data = get_user_settings(SETTINGS_DOCTYPE)
	frappe.db.multisql(
		{
			"mariadb": """INSERT INTO `__UserSettings` (`user`, `doctype`, `data`)
				VALUES (%s, %s, %s) ON DUPLICATE KEY UPDATE `data`=%s""",
			"*": """INSERT INTO `__UserSettings` (`user`, `doctype`, `data`)
				VALUES (%s, %s, %s) ON CONFLICT (`user`, `doctype`) DO UPDATE SET `data`=%s""",
		},
		(frappe.session.user, SETTINGS_DOCTYPE, data, data),
	)
