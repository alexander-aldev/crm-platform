app_name = "crm_platform"
app_title = "CRM Platform"
app_publisher = "Másquetú"
app_description = "Másquetú companion app for Frappe CRM: theme, board data and branding"
app_license = "AGPLv3"

required_apps = ["crm"]

# The CRM frontend is a standalone SPA, so app_include_* hooks don't reach it.
# Instead, update_website_context puts the modules listed under
# crm_frontend_extensions (by any app) into the /crm page, and the CRM loads them
# through its extension interface (crm-patches/0001, src/extensions.js).
update_website_context = [
	"crm_platform.extensions.add_crm_extensions",
	# A page load of /crm or /crm/<list> goes to the list and view last used (api/views.py)
	"crm_platform.api.views.open_last_view",
]

# Másquetú theme, deal card, column totals and board header
crm_frontend_extensions = ["/assets/crm_platform/js/masquetu.js"]

# The title suggested for the note written when a task changes status (crm-patches/0003).
# The service behind it is configured per site, see crm_platform/api/note_title.py
crm_task_note_title = "crm_platform.api.note_title.suggest"

after_install = ["crm_platform.branding.apply", "crm_platform.service_roles.apply"]
after_migrate = [
	"crm_platform.branding.apply",
	"crm_platform.default_views.seed_all",
	"crm_platform.service_roles.apply",
]

# The platform services' read-only role (crm_platform/service_roles.py) reads every lead
# and deal, outside the sales hierarchy (crm-patches/0006)
crm_read_all_roles = ["Platform Digest Reader"]

# Kanban as each CRM user's first default view on Leads, Deals and Tasks
# (crm_platform/default_views.py); masquetu.js and api/views.py then keep the last view used.
on_session_creation = "crm_platform.default_views.on_session_creation"
