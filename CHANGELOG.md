# Changelog

All notable changes to InnerCider, newest first. The Options page reads this
file to show you what's new when an update is available.

## [1.31.0] - 2026-12-16
### Added (QC photos email)
- **Send QC photos** from a work order. On projects whose Files tab has a **QC Photos** folder, a
  teal **Send QC photos** button sits next to **Schedule page turn**: on a work order's page, and
  along the bottom of a work-order grid when one work order is checked. The number on the button
  is how many QC photos are filed for that work order.
- It opens an email with:
  - **To** filled with the external contacts from the project's **Project Team** in Innergy.
    **CC** gets the project's internal **project manager and coordinator**. Any other internal
    people on the project are offered underneath, one click to put them in To or CC. Click **→CC** / **→To** on a name to move it, **×** to remove it, or
    type to add anyone from your 365 contacts.
  - A subject and message with the **model, quantity, material, finish** and every other
    "Label: value" line from the work order's instructions. Edit anything before sending; your
    saved email signature goes underneath.
  - The work order's QC photos as thumbnails, all ticked. Photos are shrunk to 2000 px by default
    so a dozen phone photos fit in one email; untick that to send the originals (large files
    still attach).
- **Send** sends it from your Outlook (it lands in Sent Items), or **Save to Outlook drafts**
  leaves it in Drafts with an Open in Outlook link. If a photo can't be attached, the email is
  kept in Drafts instead of going out incomplete.
- Needs a one-time Microsoft consent for `Mail.ReadWrite`, `Mail.Send`, `People.Read` and
  `User.Read` (no admin needed). See Options → QC photos email, which also has the on/off switch
  (on by default).
- InnerCider learns how Innergy lists a project's files and contacts by watching Innergy load
  them. If the button doesn't appear on a project that has a QC Photos folder, open that
  project's Files tab once (and its page with the Project Team, if To comes up empty).

### Changed (meeting scheduler)
- The **Schedule page turn** buttons now share a centered row with other work-order buttons
  instead of positioning themselves, so the QC photos button can sit beside them. They look and
  sit the same as before when they're alone.

## [1.30.2] - 2026-12-16
### Changed (meeting scheduler)
- Both **"Schedule page turn"** buttons (the one on a WO grid and the one on the WO detail page)
  now **pulse five times with a blue gradient glow** when they first appear, so the prompt is
  easier to notice. Respects your system's reduced-motion setting.

## [1.30.1] - 2026-12-15
### Changed (meeting scheduler)
- The **Schedule page turn** button that appears when you check work orders on a grid now sits
  centered along the bottom of the screen instead of in the lower-left corner, matching where the
  button sits on a single work order's page.

## [1.30.0] - 2026-12-15
### Changed (all features)
- **InnerCider follows Innergy's dark mode.** When you turn on dark mode in Innergy, every
  InnerCider pop-up, button and panel goes dark too: the page-turn and Teams meeting scheduler,
  notifications sidebar, email drafts, time-tracking dialogs, change-order wizard, note drafts and
  file-path links. Inputs now stay readable (light text on a dark field) instead of turning dark
  gray on white. Switch back to light mode and everything returns to the usual look; no reload
  needed.

## [1.29.0] - 2026-12-14
### Added (meeting scheduler)
- A purple **Teams** button right of the company name (Cider Press Woodworks LLC) in Innergy's
  header schedules a **general Teams meeting** that isn't tied to any Innergy record. You type the
  subject and body; attendees, availability, room and auto-record work the same as page-turn
  meetings. No page-turn or work-order details are added, and the invite ends with
  "Powered by your InnerCider <version>". Shown when the meeting scheduler is turned on in Options.

## [1.28.1] - 2026-12-11
### Added (notifications sidebar)
- A **"View all"** button at the top of the notifications sidebar, next to **Mark all read**.
  It closes the sidebar and opens Innergy's full notifications page
  (`#/account/notifications/list`).

## [1.28.0] - 2026-12-07
### Added (CPW Utility)
- **CPW Utility can see which version you have.** When you open CPW Utility
  (https://cpw-utility.vercel.app) in Chrome, it asks InnerCider its version, update branch and
  whether "update when Chrome starts" is on, and saves them under your Microsoft sign-in, so the
  admins can see who needs to update (CPW Utility → Admin Tools → InnerCider). Only CPW Utility's
  pages can ask, and nothing else is shared: no Innergy data, no Microsoft sign-in, nothing about
  the pages you have open.

## [1.27.0] - 2026-12-01
### Changed (meeting scheduler)
- The scheduling pop-up now **requires a verified Microsoft connection before any of its fields
  can be used**. When you open it, it quietly checks whether you're already signed in; if not, it
  shows a single large **"Connect & verify access"** button and keeps the rest of the form (and the
  Create button) hidden until you connect. Clicking it opens Microsoft sign-in, verifies access,
  then reveals the form and loads your rooms, contacts and free/busy. If you're already connected,
  it goes straight to the form with no extra click.
- The per-capability **verify** in the extension's Options page is unchanged — it's still there for
  first-time setup and for the rooms admin-consent check.

## [1.26.0] - 2026-11-16
### Changed (meeting scheduler)
- A page-turn meeting can now span **multiple projects**. Previously a multi-WO selection only
  qualified when every work order shared the same parent project (1.23.0); a mixed selection was
  silently rejected. Now the button appears for any multi-selection, and the modal **groups the
  work orders under each project heading**, lists the project names in the subject, and prefixes
  each line of the invite body with its project when the selection crosses projects.
- Attendees are unchanged — they already come from your 365 contacts, independent of any project.

## [1.25.0] - 2026-11-05
### Added (Quick Change Order — sheet import, part 1)
- The wizard now starts with a **sheet step**: the location/product form is **locked** until a
  sheet is attached. Pick a blueprint (PDF/JPG/TIFF) and a sheet number (auto-derived from the
  CO, e.g. "CO003", editable), press **Upload & publish**, and the wizard drives Innergy's whole
  pipeline for you — upload → **analyze** (polls bursting status) → name/version → **publish** —
  showing live progress. When it's published, the form unlocks.
- **Commit is blocked** until a sheet is published (or selected). The published sheet is stored
  on the draft and passed to commit, and locations/products are placed on **that** sheet (on a
  freshly uploaded blank sheet they're laid out in-bounds so they're visible).
- If a sheet with that number already exists in the project, Upload **warns and asks** before
  publishing a new version.
- **Negative product prices** are now allowed (type a leading `-`) for issuing credits; they
  show as `-$…` and flow through to the takeoff as a negative fabrication price.
- Still to come (part 2): selecting an **existing** takeoff sheet instead of uploading.

## [1.24.0] - 2026-11-03
### Changed (Quick Change Order)
- Relabeled "Location" in the wizard form to **Line Item (takeoff location)** — the field,
  the per-item header ("Line Item 1"), the Add button, the status line and validation
  messages all use the new wording (takeoff records are still created as locations).
- Takeoff line-item names are now **prefixed with the change-order name** ("Kitchen" →
  "CO-3 - Kitchen"), which makes duplicate-name collisions far less likely.
- **Duplicate line-item name:** if a line item with that (prefixed) name still already exists
  in the takeoff, the commit stops and **closes the takeoff tab** so you land back on the
  change-order form, where the note tells you to rename the line item and commit again. (Your
  entries are kept.)
- **Occupied coordinates:** if the spot a new line item would be placed is already taken, it
  steps to the next clear cell and places there (products then nest inside the line item's
  actual placed rectangle) instead of failing.

## [1.23.0] - 2026-10-28
### Added (meeting scheduler)
- **Multiple work orders** can now be scheduled in one page-turn meeting — but only when
  every selected WO shares the **same parent project**. The button shows a count
  ("Schedule page turn · 3 WOs") for a valid multi-select and **stays hidden** if the
  selection spans different projects. The modal lists each WO (name + number + link) and
  puts them all in the invite body.
- Grid fields are now read precisely (Name / SequenceIdentifier / Project), so the subject
  fills correctly from the grid too: "Page-turn: <Project> - <name> (<number>)".
- **Auto-record & transcribe (AI notes)**, on by default: new meetings turn on automatic
  recording + transcription (which drives Teams AI notes / recap). Needs the new
  `OnlineMeetings.ReadWrite` consent (re-run Connect & verify) and your tenant's recording +
  Copilot policy; the meeting is still created if recording can't be enabled. Toggle under
  Options → Meetings.

## [1.22.4] - 2026-10-27
### Changed (meeting scheduler)
- The grid "Schedule page turn" button now uses the same **discrete** style as the one on
  the work-order detail page (subtle outlined pill instead of a large blue button).
- Default attendees now **resolve to their 365-contact names** when the scheduler opens
  (the saved emails are looked up and the chips show the person's name).

## [1.22.3] - 2026-10-27
### Added (meeting scheduler)
- A discrete **"Schedule page turn"** button now appears on a **work order's detail page**
  (`…/workOrder/<id>/details`), centered between **Created By** and **Modified By** at the
  bottom. It opens the same scheduling modal, with the work order's URL in the body and the
  subject filled from the page (project / name / number — verified live, e.g.
  "Page-turn: RWG PO#55555 TEST - desk (P-26-1050-003p)").
- Confirmed the project name resolves from `ProjectsPickerQuery` by the page's project id,
  so the subject's project part is now reliable on both the grid and the detail page.

## [1.22.2] - 2026-10-27
### Changed (meeting scheduler)
- Auto-filled subject is now **"Page-turn: Project Name - Work Order Name (Work Order
  Number)"** (parts omitted gracefully if unavailable; project name filled from the
  picker on the project-scoped grid). Edit it freely — manual edits aren't overwritten.
- Default **duration is now 30 minutes**, and a **15-minute** option was added.
- Higher-contrast, complementary availability colors (green / amber / coral / violet /
  steel) with stronger grid lines and a bolder selected-slot outline — clearer but still
  easy on the eyes.

## [1.22.1] - 2026-10-27
### Changed
- The page-turn meeting scheduler is now **opt-in (off by default)** — turn it on under
  Options → Meetings to show the "Schedule page-turn meeting" button on Work-Order grids.

## [1.22.0] - 2026-10-27
### Added — Page-turn meeting scheduler
- On a **Work-Order grid** (project grid or the global `#/workOrders/grid`), checking
  exactly one work order shows a **"Schedule page-turn meeting"** button. It opens a
  modal that creates a **Teams/Outlook meeting** via Microsoft Graph (same sign-in as
  the mail features):
  - **Recipients autocomplete from 365 contacts**; **default attendees** (Options)
    pre-fill every meeting; type a raw email + Enter to add one.
  - **Scheduling assistant**: a free/busy strip for attendees + the room over the chosen
    day — click a slot to set the start time.
  - **Room picker**: lists Teams Rooms and books the chosen one (added as a resource).
  - Subject/date/time/duration + an invite **body pre-filled with the work-order URL**.
  - Creating it sends the Teams invite to attendees (and the room) and shows the Join /
    Open-in-Outlook links.
- The single-selection + work-order URL are read from the DevExtreme grid in a MAIN-world
  companion (self-describing link-cell detection with a DOM fallback). Opt out under
  Options → Meetings. Needs the one-time Microsoft permissions from 1.21.0.

## [1.21.0] - 2026-10-27
### Added (preview — Meetings foundation)
- Groundwork for a Teams/Outlook **page-turn meeting** workflow, built on the existing
  Microsoft sign-in (same Azure Client ID) via a separate meeting-scoped token so it
  never disturbs mail-send users. Graph plumbing for: 365-contacts autocomplete
  (`People.Read`), attendee/room free-busy (`getSchedule`), Teams Rooms list
  (`Place.Read.All`), and Teams meeting creation (`Calendars.ReadWrite`).
- Options → **Meetings (Teams / Outlook)**: a "Connect & verify access" button that signs
  in and reports exactly which capabilities the tenant allows — surfacing the one-time
  Azure permission adds and the **admin consent needed for rooms** (`Place.Read.All`).
  Also a default-attendees list that will pre-fill every meeting.
- Note: the work-order grid trigger and the scheduling modal (recipients, scheduling
  assistant, room picker) are the next increment — this release proves the Graph access
  so that UI is built on verified calls.

## [1.20.0] - 2026-10-26
### Fixed
- Notifications sidebar: task **due dates** and the notification **created timestamps**
  were blank. Innergy sends datetimes with a short UTC offset like `-04` (no minutes),
  which the browser rejected as an invalid date. These now parse correctly, so the due
  date/time shows on tasks and every notification shows when it was created.
- Note deep-links: fixed the occasional **off-target / jumpy scroll** when opening a
  note. A note whose text didn't immediately match made the list re-scroll on every DOM
  change and never settle. The list scroll-search now runs at most once per note, and
  after landing, the view re-centers a few times as content loads (so the aim is right)
  and stops the moment you scroll yourself.

### Added
- Options: a **Reload extension** button (with a 3-2-1 countdown and a heads-up that the
  Options page closes). Options **reopens automatically after a reload** — opt out with
  the checkbox at the top ("Reopen this Options page after a reload").
- Options → Updates: **Auto-update InnerCider when Chrome is quit and reopened** (opt-in,
  off by default). On each Chrome launch it pulls the latest for the tracked branch via
  the helper and reloads only if the version changed.

## [1.19.5] - 2026-10-26
### Fixed
- Windows file-path links no longer change the on-screen layout. The link used to add
  a 📁 icon and let the path wrap, so paths that normally clip to one line in a grid
  cell expanded into multi-line rows (overlapping/jumbled task lists). Links are now
  rendered in place with no added characters and inherit the cell's own clipping, so
  the list looks exactly as it did before — the full path is still in the link target
  even when the visible text is clipped. A blue underline appears only on hover.

## [1.19.4] - 2026-10-21
### Fixed
- One-click update failing with `CERTIFICATE_VERIFY_FAILED` on macOS. python.org
  Python ships with no CA bundle until "Install Certificates.command" is run, so the
  native helper couldn't verify GitHub's certificate when downloading an update. The
  helper now uses certifi's CA bundle when available, and the macOS installer installs
  certifi for the host Python. (Re-run the installer to pick up the fix; or run
  `"/Applications/Python 3.12/Install Certificates.command"` once.)

## [1.19.3] - 2026-10-21
### Fixed
- Options page: widened the content column (520px → 780px) so longer labels and the
  helper install one-liner no longer clip.

## [1.19.2] - 2026-10-21
### Added
- Windows file-path links: an **"Open in real app"** option. When on, clicking a
  `W:\…`/`M:\…` path hands it to the InnerCider helper, which opens the folder in
  **Finder/Explorer** (and files in their **default app**) on any OS — the true
  native open, rather than a browser view. Off by default; opt in under **Windows
  file-path links** in Options.
- Options (Windows file-path links): a **helper setup** box with the install one-liner
  for your OS (Copy button) and a **"Check helper"** button that verifies the native
  helper is installed and reachable.
- Native helper: new `open_path` action (opens a folder/file/`smb://` URL in the OS
  default handler) and a `ping` action for the reachability check. Re-run the installer
  to pick up the updated helper.

## [1.19.1] - 2026-10-20
### Changed
- Windows file-path links now open the folder as a **Chrome file-browser tab**
  (`file:///…`) instead of only copying the path — browse subfolders and preview
  files right in the tab. Because an https page can't open `file://` itself, the
  extension's background worker opens the tab. Chrome requires its one-time per-
  extension **"Allow access to file URLs"** toggle (no code can flip it); when it's
  off, the first click shows a short prompt with a button to the extension's
  settings page and copies the path meanwhile. Once enabled, clicks just open the
  folder. Mac/Linux are unchanged (SMB → Finder/Files).

## [1.19.0] - 2026-10-20
### Added
- **Windows file-path links**: any `W:\…` or `M:\…` path written in Innergy (e.g. a
  work-order folder pasted into a note) is now a clickable link that opens that folder.
  The whole path is captured to the end of the line, so folder/file names with spaces
  stay intact.
  - On **Mac/Linux** the mapped drive opens over the network share: `W:\` →
    `smb://10.1.0.6/Projects-CPW`, `M:\` →
    `smb://10.1.0.6/Projects-CPW/CNC/Microvellum Data` (the rest of the path converted
    to a forward-slash, space-encoded SMB URL).
  - On **Windows** it opens the native path in File Explorer, and copies the path as a
    fallback (browsers block `file://` links from a web page).
  - On by default; opt out under **Windows file-path links** in Options. Makes no
    network requests.

## [1.18.8] - 2026-10-20
### Fixed
- Quick Change Order wizard: a commit whose takeoff tab was closed before it
  finished (e.g. no sheet was open) left the job stuck "in progress" and blocked all
  future commits ("there's already a commit, let it finish"). A stale job is now
  ignored after 90 seconds, so you can always retry. Also: if no sheet is open, the
  takeoff status card now tells you to open one instead of hanging, and never leaves
  the job stuck.

## [1.18.7] - 2026-10-20
### Fixed
- Quick Change Order wizard: products are now created with a **Product Type** ("PP")
  set — a required field real products carry. Without it the product rendered but
  showed blank in the takeoff's Budget → Products grid.

## [1.18.6] - 2026-10-20
### Fixed
- Quick Change Order wizard: product names, like location names, must be unique in a
  takeoff — a leftover product from a failed attempt made retries fail with "User
  Input Name has to be unique." The wizard now tracks the products it creates and, on
  a retry, removes and recreates its own leftover product (never a real one — it asks
  you to rename instead).

## [1.18.5] - 2026-10-20
### Fixed
- Quick Change Order wizard: re-committing after a failed attempt could stack
  duplicate copies of the same location, making the product fail with "Product
  intersects multiple Locations." The wizard now tracks the locations it creates and,
  on a retry, deletes and recreates its own leftover location cleanly — while never
  touching a real location that happens to share the name (it asks you to rename
  instead). Verified the full create chain end to end.

## [1.18.4] - 2026-10-20
### Fixed
- Quick Change Order wizard commit failed with "r is not defined" — a variable
  scoping regression from the previous fix. Product creation now works again.

## [1.18.3] - 2026-10-19
### Fixed
- Quick Change Order wizard commit: two reliability fixes. (1) It now reads the
  open sheet id from the takeoff's own sheet queries, so creating records no longer
  fails with "An error occurred while creating Location" when the sheet id couldn't
  be scraped. (2) Re-committing after a failed attempt no longer errors on "Location
  with this number and name already exists" — it reuses the existing location. Error
  messages are also more specific now, and new locations sit in a safer spot.

## [1.18.2] - 2026-10-19
### Fixed
- Quick Change Order wizard commit failed at "placing location" when the generated
  location rectangle overlapped existing products on the sheet ("Product intersects
  multiple Locations"). New locations are now placed as small rectangles in a clear
  area off to the side of the blueprint, so they never collide with existing work.

## [1.18.1] - 2026-10-19
### Fixed
- Quick Change Order wizard: typing in a location/product field lost focus every
  1–2 seconds. The commit-progress storage listener was re-rendering the panel on
  each keystroke-triggered autosave; it now re-renders only when the committed state
  actually changes (a real commit), so typing is uninterrupted.

## [1.18.0] - 2026-10-19
### Added
- **Quick Change Order wizard — Phase 2: commit creates the records.** Committing
  now opens the project's Takeoff and creates each location (name + scope) and
  product (name + price) there via the Takeoff API — headless, no sheet drawing. It
  maps your product price to the **Fixed Price · Unit Fabrication Pre-Sell-Tax
  Price**, places everything under the change order's origin, and marks the items
  locked when done. A status card in the takeoff shows progress. After it finishes,
  click **Recalculate direct costs and labor** in the takeoff to roll the pricing
  into the CO total (auto-recalc is the next phase). Implemented with a MAIN-world
  bridge (reuses the takeoff session's own request headers) + an isolated
  orchestrator that runs the verified command sequence.

## [1.17.4] - 2026-10-19
### Changed
- Quick Change Order wizard: the open icon is now a **form being auto-filled with a
  magic sparkle** (clearer that it fills out the change order) instead of a wand.
### Fixed
- The larger icon was stretching the grid row taller (looked glitchy). Sized the
  icon box to the row's line height (18px, `line-height:0`) so it no longer grows
  the row.

## [1.17.3] - 2026-10-19
### Changed
- Quick Change Order wizard: made the wand icon **bolder and more obviously a magic
  wand** — thicker handle, a big chunky sparkle-star at the tip plus two smaller
  sparkles, full black at 22px.

## [1.17.2] - 2026-10-19
### Changed
- Quick Change Order wizard: the open button is now a **black magician's wand with
  sparkles** (borderless) instead of a boxed button, and product **price** fields
  show as **US currency** ($1,234.56 — two decimals + thousands separators) when
  not being edited.

## [1.17.1] - 2026-10-19
### Fixed
- Quick Change Order wizard button didn't appear: reading the DevExtreme grid
  needs the page's own jQuery, which an isolated content script can't see. A
  MAIN-world helper now tags the qualifying change-order cells and the wizard
  injects its button onto those tags (same pattern as the other grid readers).

## [1.17.0] - 2026-10-19
### Added
- **Quick Change Order wizard — Phase 1** (on by default; opt out in Options). On a
  project's **Change Orders** grid, a wizard button now appears to the left of any
  change order that is **Pending** with a **$0 grand total cost**. It opens a wizard
  to build **locations** (name + scope) and the **products** (name + price) within
  each, then **Commit & lock** them. This phase is UI + local save/lock only —
  committing does not yet create records in Innergy (that, and the automatic
  takeoff recalculation, come in the next updates).

## [1.16.2] - 2026-10-19
### Changed
- Note drafts now **show images** in the preview. Images you paste into a note are
  uploaded by Innergy and kept as normal image links, so they were already saved
  in your drafts — but the preview only showed plain text. It now renders the
  draft's formatting and images (sanitized) in place, and **Copy** still restores
  them when you paste a draft back. (Same in the Options drafts list.)

## [1.16.1] - 2026-10-19
### Fixed
- Note draft autosave was re-reading storage and measuring layout on **every**
  DOM change (which happens on each keystroke), which could hang or crash a busy
  notes page ("Aw, Snap!"). It now caches drafts in memory, reads storage only on
  change, and debounces all re-evaluation. (For the record, this feature makes
  **no** network requests — it never contacts Innergy's servers.)
### Changed
- Note drafts now surface as a small blue **draft icon** at the bottom of a notes
  page; **hover** expands it into the banner, and its **×** collapses it back to
  the icon (rather than a persistent banner). The whole icon/banner (outside ×)
  opens the drafts view.
- The drafts card now shows the **latest draft prominently** and keeps earlier
  drafts **collapsed** — click one to unroll it.

## [1.16.0] - 2026-10-19
### Added
- **Note draft autosave** (on by default; opt out in Options). While you compose
  a note — a new post or a reply — it quietly snapshots the rich-text field on
  every **carriage return** and at least every **5 minutes**, keeping the **last
  3 drafts per notes page**. If a draft isn't already in an open editor, a
  dismissible blue banner appears at the bottom of the notes page; click it for a
  ~75%-width card to view, **copy** (formatting preserved), or **delete** each
  draft. Options lists **every** saved draft across all pages (copy/delete there
  too). Nothing is sent anywhere — drafts live only in your browser.
### Changed
- Notifications sidebar: clicking a notification's body, its context chip, or
  **Preview** now marks that notification read (a real update to Innergy), so
  opening something to look at it clears it like you'd expect.

## [1.15.4] - 2026-10-19
### Changed
- Notifications button: stronger, more obvious orange pulse, and the white bell
  icon now pulses its color too (white ↔ orange) in sync.

## [1.15.3] - 2026-10-19
### Changed
- Notifications button: also hides Innergy's green unread-count badge on its bell
  (by hiding the whole `.notification-wrapper`), not just the bell icon.

## [1.15.2] - 2026-10-19
### Changed
- Notifications button: hides Innergy's own header bell while ours is shown
  (restored if you disable the feature), and the circle + bell are half the size.

## [1.15.1] - 2026-10-19
### Changed
- Notifications button restyle: the bell icon is twice as large and white on a
  gray circle, with a wider (12px), softer orange pulse that fades toward the
  edges.

## [1.15.0] - 2026-10-19
### Added
- Notifications sidebar: the **project name** now shows in front of the
  project/work-order context link; **task** notifications show the current **due
  date + a status pill**; and the type filters are now **Mentioned / Replies /
  Assigned / Reports / Other** (Options defaults updated to match).
### Changed
- The notifications button now sits **over Innergy's own header bell** (top
  right), at ~2/3 the size, as an orange circle with a blue bell icon.

## [1.14.1] - 2026-10-18
### Changed
- Notifications sidebar: clicking outside the panel now closes it; the unread
  count refreshes more often (and on open/close); and the 🔔 button pulses an
  orange shadow while you have unread notifications.

## [1.14.0] - 2026-10-18
### Added
- **Notifications sidebar** (opt-in). A floating 🔔 button opens a right-docked
  panel that mirrors your Innergy notifications without leaving the page:
  read/unread/all filter, quick search, type filters (Notes / Tasks / Reports /
  Other), an unread-count badge, click to open the linked note/task/report, a
  context chip to the project/work order, an inline **Preview** of note replies,
  and **mark one / mark all read** (real updates to Innergy). Default filters are
  configurable in Options and seed each fresh open.

## [1.13.1] - 2026-10-18
### Changed
- Notes Enhancements: the linked-note highlight now outlines only that note's own
  card (not its whole reply thread), and uses an orange border with a pulsing
  orange shadow that stops once you hover inside it.

## [1.13.0] - 2026-10-18
### Added
- **Notes Enhancements** (on by default; opt out in Options). On a Note link that
  points at a specific note, scrolls that note into view (centered) and gives it
  a 2px red border. Also highlights every mention of your own name in the notes
  as bold red.

## [1.12.1] - 2026-10-11
### Changed
- PO email: the attached PDF now defaults to **Export Custom PDF** (your default
  report) instead of Innergy's standard Generate PDF. Switch back any time under
  Options → PO email. (Only affects the default; an explicit choice is kept.)

## [1.12.0] - 2026-10-11
### Added
- Options → PO email: editable **email header** and **footer** (with sensible
  defaults). The PO number, vendor, items, and notes are inserted between them.
- A **signature** you can paste formatted (keeps bold, links, etc.). It renders
  with formatting on the compose-and-send path (sent as HTML); plain mail apps
  get an auto plain-text version. Header/footer/signature apply to all paths.

## [1.11.0] - 2026-10-11
### Changed
- Time Tracking: a single selected segment now offers only **Add Segments**
  (per side), and that form opens with **one** segment ("+ Add segment" adds
  more).
### Added
- Add-segments (before/after a single segment): an **End/Start** toggle —
  **Keep original** (re-slice within the segment's own time) or **Extend** to an
  editable **clock-out** (after) / **clock-in** (before), defaulting to the next
  segment or end/start of day. Works on both sides.

## [1.10.1] - 2026-10-11
### Changed
- Time Tracking: gaps longer than **2 hours** are no longer treated as unpaid
  breaks — they aren't labeled, noted, or counted (a longer gap is off-shift
  time, not a break). Breaks of 1 min–2 h behave as before.

## [1.10.0] - 2026-10-11
### Added
- Options: each feature's category shows a **green dot + tint when it's enabled
  or configured**, so you can see what's in use while collapsed.
- Options: **Expand all / Collapse all** controls, and the page now opens with
  everything collapsed.
### Changed
- **PO email is now opt-in.** The "Draft Email w/ PDF" button only appears when
  you enable it under Options → PO email. (Turn it on after updating.)
- Options: the **Mail app** section moved to the end of the list and is grayed
  out until PO email (a compose feature) is enabled.

## [1.9.2] - 2026-10-11
### Changed
- Compose-and-send modal: recipients now behave like a desktop mail client —
  typing an address and pressing space, comma, Enter, or Tab turns it into a
  removable chip; click a chip to edit it, Backspace to pull the last one back.
- The compose window is now ~75% of the browser viewport, with the body growing
  to fill it.
- The PO email body uses a cleaner, more professional purchase-order layout.

## [1.9.1] - 2026-10-11
### Fixed
- Compose-and-send: corrected the Azure setup — the redirect URI must be
  registered under the **Single-page application** platform (not "Mobile and
  desktop"), otherwise sign-in fails with AADSTS9002326.
- Hid the device-code "Sign in" button for the compose-and-send option (it
  signs in automatically on first Send) to avoid a confusing error.

## [1.9.0] - 2026-10-11
### Added
- **Outlook on the web — compose & send here.** A new global mail-app option
  (any OS): clicking "Draft Email w/ PDF" opens a compose window inside Innergy
  (To / Subject / Body, editable, PO PDF attached). Click Send and it sends
  through your Microsoft 365 account via Graph, then the window clears; Discard
  or close to go back. Needs a one-time Azure setup (a redirect URI + the
  Mail.Send permission) shown in Options.

## [1.8.0] - 2026-10-11
### Added
- **In-app updates.** The Options page now checks GitHub for a newer version,
  shows an "update available" banner, lets you view this changelog, and can
  update in one click (downloads the latest and reloads the extension). Pick
  which branch to track from Options.

## [1.7.1] - 2026-10-11
### Added
- Time Tracking: the leading gap before your first new segment is now recorded
  as an unpaid break too (noted on the earlier existing segment).
### Changed
- Any save that resizes or annotates an existing time entry now asks for
  confirmation first, spelling out exactly what will change (shrink/grow + note).

## [1.7.0] - 2026-10-11
### Added
- Time Tracking: with a **single** segment selected, add segment(s) **before**
  (above) or **after** (below) it — shown only where there's room, bounded by the
  neighboring segment or midnight.
- You can shrink the selected segment to make room; that edits the entry while
  preserving its allocation.

## [1.6.0] - 2026-10-11
### Added
- Time Tracking: **Split by start/end time** (in addition to by hours) with
  flexible time entry (e.g. `4:30pm`, `430p`, `16:00`) and contextual AM/PM.
- Leaving a gap between segments records an **unpaid break** (not an entry),
  counted in the math and noted on the segment before it.

## [1.5.1] - 2026-10-11
### Changed
- Time Tracking: each split segment chooses its own Generic/Job allocation.
- Picker dropdowns widen to fit long work-order names.

## [1.5.0] - 2026-10-11
### Added
- Time Tracking: allocate a segment to a **Job → Work Order → Activity** (not just
  a generic labor item), with type-to-filter dropdowns and required-field hints.

## [1.4.0] - 2026-10-06
### Added
- **Time Tracking Tools** (opt-in): select two adjacent segments for the same
  employee to fill or split the gap between them (by hours).
- PO email: per-line-item notes and PO notes; optional line-item pricing; and
  "project - work order" in the subject when uniform.
### Changed
- Options reorganized into searchable, collapsible categories.
