/* InnerCider — background service worker (entry)
 *
 * Wires the shared native-messaging/session helpers and the two background
 * features (draft-email, graph-auth) behind a single chrome.runtime.onMessage
 * router. Adding a new background feature: give it a handler function, add
 * one line to `handlers` below. See docs/adding-a-feature.md.
 *
 * MV3 note: this worker can be terminated and restarted at any time (e.g.
 * mid-download). ES module imports resolve before this file's top-level code
 * runs, so registering listeners here — synchronously, at module load — is
 * safe on every restart.
 */

import { dbg, setDebugTab } from "./shared/log.js";
import {
  handleExportAndMail,
  handleExportPdfUrl,
  handleCompletedDownload,
} from "./features/draft-email.js";
import { handleGraphAuth } from "./features/graph-auth.js";
import { handleUpdateExtension } from "./features/update.js";
import {
  handleOpenLocalPath,
  handleOpenExtSettings,
  handleOpenPathNative,
  handlePingHost,
  handleOpenOptions,
  handleCloseSelfTab,
} from "./features/open-path.js";
import { registerLifecycle } from "./features/lifecycle.js";
import { CPW_VERSION_MESSAGE, handleCpwUtilityVersion } from "./features/cpw-utility.js";
import {
  handleMeetingVerify,
  handleMeetingStatus,
  handleMeetingPeopleSearch,
  handleMeetingGetSchedule,
  handleMeetingListRooms,
  handleMeetingCreate,
} from "./features/graph-meetings.js";
import {
  handleQcStatus,
  handleQcVerify,
  handleQcPeopleSearch,
  handleQcSend,
} from "./features/qc-photos.js";

registerLifecycle();

const handlers = {
  EXPORT_AND_MAIL: handleExportAndMail,
  EXPORT_PDF_URL: handleExportPdfUrl,
  GRAPH_AUTH: handleGraphAuth,
  UPDATE_EXTENSION: handleUpdateExtension,
  OPEN_LOCAL_PATH: handleOpenLocalPath,
  OPEN_EXT_SETTINGS: handleOpenExtSettings,
  OPEN_LOCAL_PATH_NATIVE: handleOpenPathNative,
  PING_HOST: handlePingHost,
  OPEN_OPTIONS: handleOpenOptions,
  CLOSE_SELF_TAB: handleCloseSelfTab,
  MEETING_VERIFY: handleMeetingVerify,
  MEETING_STATUS: handleMeetingStatus,
  MEETING_PEOPLE_SEARCH: handleMeetingPeopleSearch,
  MEETING_GET_SCHEDULE: handleMeetingGetSchedule,
  MEETING_LIST_ROOMS: handleMeetingListRooms,
  MEETING_CREATE: handleMeetingCreate,
  QC_STATUS: handleQcStatus,
  QC_VERIFY: handleQcVerify,
  QC_PEOPLE_SEARCH: handleQcPeopleSearch,
  QC_SEND: handleQcSend,
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const handler = msg && handlers[msg.type];
  if (!handler) return false;
  if (msg.type === "EXPORT_AND_MAIL") setDebugTab(sender.tab ? sender.tab.id : null);
  handler(msg, sender, sendResponse);
  return true; // every current handler responds asynchronously
});

// Messages from web pages (only those manifest.json's externally_connectable
// lists): CPW Utility asking which version this is.
chrome.runtime.onMessageExternal.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== CPW_VERSION_MESSAGE) return false;
  handleCpwUtilityVersion(msg, sender, sendResponse);
  return true; // answers after reading chrome.storage
});

chrome.downloads.onChanged.addListener((delta) => {
  const state = delta.state ? delta.state.current : null;
  dbg("downloads.onChanged", { id: delta.id, state });
  if (state !== "complete") return;
  handleCompletedDownload(delta.id).catch((e) => dbg("onChanged handler error", String(e)));
});
