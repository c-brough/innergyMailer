/* InnerCider — background: Teams/Outlook meeting workflow via Microsoft Graph
 *
 * The Graph calls live in shared/meetings/graph.js (one copy, also used by CPW
 * Utility); this file gets the token and answers the content script.
 *
 * Reuses the per-person Azure Client ID through a dedicated meeting-scoped token
 * (getMeetingToken). All calls run here in the worker against graph.microsoft.com
 * with that bearer token — host-free, so it works on Mac/Windows/Linux.
 *
 * Capabilities:
 *   • peopleSearch  — 365 contacts autocomplete       (People.Read)
 *   • getSchedule   — attendee/room free-busy          (Calendars.ReadWrite)
 *   • listRooms     — Teams Rooms in the tenant         (Place.Read.All, admin consent)
 *   • createMeeting — Teams online meeting + invite     (Calendars.ReadWrite)
 *   • verify        — interactive sign-in, then probe each of the above so the
 *                     Options page can report exactly what the tenant allows
 *                     (surfacing the admin-consent requirement for rooms).
 *
 * Message types (router in background.js): MEETING_VERIFY, MEETING_PEOPLE_SEARCH,
 * MEETING_GET_SCHEDULE, MEETING_LIST_ROOMS, MEETING_CREATE.
 */

import { getMeetingToken } from "../shared/graph-identity.js";
// The Graph calls themselves are shared with CPW Utility: shared/meetings/graph.js.
import { me, peopleSearch, getSchedule, listRooms, createMeeting, probe } from "../../shared/meetings/graph.js";


// ---- message handlers -------------------------------------------------------
function run(sendResponse, fn) {
  (async () => {
    try {
      const cid = await clientId();
      if (!cid) { sendResponse({ ok: false, error: "No Azure Client ID is set in Options." }); return; }
      sendResponse({ ok: true, ...(await fn(cid)) });
    } catch (e) {
      sendResponse({ ok: false, error: String((e && e.message) || e), status: e && e.status });
    }
  })();
}

// Interactive sign-in, then probe each capability and report what works.
export function handleMeetingVerify(msg, sender, sendResponse) {
  run(sendResponse, async (cid) => {
    const token = await getMeetingToken(cid, true); // interactive — triggers consent
    const result = await probe(token);
    return { result };
  });
}

// Silent connection check for the scheduling modal's auth gate: try a cached/
// refreshed token (no interactive prompt) and confirm it works with a /me call.
// Always resolves ok:true with an `authenticated` flag so the modal can decide
// whether to show its Connect button; `needsClientId` distinguishes "not set up".
export function handleMeetingStatus(msg, sender, sendResponse) {
  (async () => {
    try {
      const cid = await clientId();
      if (!cid) { sendResponse({ ok: true, authenticated: false, needsClientId: true, error: "No Azure Client ID is set in Options." }); return; }
      const token = await getMeetingToken(cid, false); // silent — never prompts
      const user = await me(token).catch(() => null);
      sendResponse({ ok: true, authenticated: true, user });
    } catch (e) {
      sendResponse({ ok: true, authenticated: false, error: String((e && e.message) || e) });
    }
  })();
}

export function handleMeetingPeopleSearch(msg, sender, sendResponse) {
  run(sendResponse, async (cid) => ({ people: await peopleSearch(await getMeetingToken(cid, false), msg.q) }));
}

export function handleMeetingGetSchedule(msg, sender, sendResponse) {
  run(sendResponse, async (cid) => ({
    schedules: await getSchedule(await getMeetingToken(cid, false), msg.emails, msg.start, msg.end, msg.interval),
  }));
}

export function handleMeetingListRooms(msg, sender, sendResponse) {
  run(sendResponse, async (cid) => ({ rooms: await listRooms(await getMeetingToken(cid, false)) }));
}

export function handleMeetingCreate(msg, sender, sendResponse) {
  run(sendResponse, async (cid) => ({ meeting: await createMeeting(await getMeetingToken(cid, false), msg.meeting || {}) }));
}
