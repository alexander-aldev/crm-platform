# crm_platform

The Másquetú companion app for Frappe CRM: a sibling app installed next to `crm` on every site. For now it holds the theme, the Kanban deal card and the board data behind it, and the read-only role of the platform services' service user. Seat limits, deal aging and webhooks to the Másquetú platform come later.

It reaches the CRM frontend through the extension interface added by `crm-patches/` (see `crm-patches/README.md` for the API and extension points).

## Repository layout

| Path | What it is |
|---|---|
| `crm_platform/` | The Frappe app (Python package, hooks, public assets, tests) |
| `crm-patches/` | The reviewed patch sets for `apps/crm`, one directory per upstream tag (`crm-patches/<tag>/`). Their tests are in `crm_platform/tests/crm_patches/` |
| `scripts/` | `gen_theme_tokens.py` (theme tokens) |
| `docs/` | The deal card spec and the Kanban design reference (`docs/kanban/`) |

## The app

| Path | What it is |
|---|---|
| `crm_platform/public/js/masquetu.js` | The Másquetú frontend extension: adds the stylesheet and registers the deal card (activity state, chips, owner, next-activity pop-up), column totals and board header for `CRM Deal`; reports each list view the user opens to `api/views.py`; pre-fills new records from the list view's filters (`create.prefill` of `crm-patches/0005`: single values set and locked, the Kanban column too, Select options narrowed to the filter and to the board's shown columns, every other filter a tooltip rule that blocks saving). A plain ES module, no build step |
| `crm_platform/public/css/masquetu-crm.css` | The theme: fonts, accent, and the board and deal card from `docs/kanban/`. Applies to light and dark mode |
| `crm_platform/public/css/_tokens.generated.css` | frappe-ui's light gray tokens re-pointed at the Másquetú warm ramp. Generated; don't edit |
| `crm_platform/extensions.py` | `update_website_context` hook: lists the apps' `crm_frontend_extensions` modules in the `/crm` page |
| `crm_platform/api/kanban.py` | `board_meta`: column totals, and per deal card the title, lead source, owner, primary contact and earliest open task (spec: `docs/deal-card-activity-indicator.md`) |
| `crm_platform/api/views.py` | Lists open at the view last used, and `/crm` (where login lands) at the list last used, in any browser. `visited` remembers each view per user (Frappe user settings) and makes the user's own views their CRM default; an `update_website_context` hook redirects a page load of `/crm` or `/crm/<list>`. Public views (the Pipedrive pipelines) can't be a CRM default, so within a session the sidebar opens the user's own default after one |
| `crm_platform/api/note_title.py` | The `crm_task_note_title` hook of `crm-patches/0003`: asks a Másquetú service (outside this repository, over HTTP) for a short subject for the note written when a task changes status. Site config `masquetu_note_title_url` and `masquetu_api_key`; off when unset |
| `crm_platform/api/note_title_mock.py` | A stand-in for that service for development: the note's first words. `masquetu_note_title_url` = `mock`, or its URL, in developer mode |
| `crm_platform/default_views.py` | Makes Kanban the default view of Leads, Deals and Tasks for each CRM user who has no default there yet, at login and after migrate. A default the user already has is kept |
| `crm_platform/service_roles.py` | The roles of `platform@<site>`, the user the Másquetú platform services (outside this repository) read a site with over REST. **Platform Digest Reader**: read only, on what the daily activity digest reports (leads, deals and their statuses, tasks, notes, calls, sent emails, ToDo, Version, User), listed under `crm_read_all_roles` so the sales hierarchy doesn't narrow it (`crm-patches/0006`). Also creates **Super Email User**, the role Frappe checks by name before listing other users' emails. Set up in code after install and migrate, adding only what is missing: `add_permission` keeps the DocTypes' other rules, which a Custom DocPerm fixture would not |
| `crm_platform/branding.py` | Sets the brand name in FCRM Settings on install and migrate, plus the logo and favicon once `public/images/logo.svg` and `favicon.png` exist |

## Installing

On a bench running Frappe CRM at a tag that has a `crm-patches/<tag>/` directory:

```bash
git -C apps/crm apply $(ls <path-to>/crm-patches/<tag>/*.patch)   # the extension interface, see crm-patches/README.md
bench get-app crm_platform <path-to-this-repository>
bench --site <site> install-app crm_platform
bench build --app crm
```

Changes to `public/js` or `public/css` need only a browser reload when the bench serves this folder through a symlink: the module URL carries the newest file time as its version.

## Tests

```bash
bench --site <site> run-tests --app crm_platform                           # board data, note titles, task notes, service roles (Python)
CRM_FRONTEND=<bench>/apps/crm/frontend node --test crm_platform/tests/js/*.test.mjs   # card formatting, last view used (JS)
CRM_FRONTEND=<bench>/apps/crm/frontend node --test crm_platform/tests/crm_patches/*.test.mjs   # note title formula (JS)
```

## After a frappe-ui upgrade

```bash
python3 scripts/gen_theme_tokens.py \
    <bench>/apps/crm/frontend/node_modules/frappe-ui/tailwind/tokens/colors.js
```

## Licence

AGPL-3.0, the same as Frappe CRM. See `LICENSE`. The Másquetú name and logo are not covered by it: see `TRADEMARKS.md`.
