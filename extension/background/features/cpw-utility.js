/* InnerCider — background: tell CPW Utility which version this is
 *
 * CPW Utility (https://cpw-utility.vercel.app) asks every browser that opens
 * it which InnerCider it has, and saves the answer under the person's
 * Microsoft sign-in, so its admins can see who needs to update (CPW Utility:
 * launcher → Admin Tools → InnerCider). The page sends
 * { type: "CPW_INNERCIDER_VERSION" } to this extension's fixed id; the
 * manifest's externally_connectable lets only CPW Utility's pages do that.
 *
 * It answers with the version, the update branch picked on the Options page
 * and whether "update when Chrome starts" is on. Nothing else: no Innergy
 * data, no Microsoft tokens, nothing about the pages open.
 */

export const CPW_VERSION_MESSAGE = "CPW_INNERCIDER_VERSION";

// The same list as externally_connectable in manifest.json (checked again here).
const CPW_UTILITY_ORIGINS = ["https://cpw-utility.vercel.app", "http://localhost:5173"];

function originOf(sender) {
  if (sender && sender.origin) return sender.origin;
  try { return new URL(sender.url).origin; } catch (e) { return ""; }
}

export function handleCpwUtilityVersion(msg, sender, sendResponse) {
  if (!CPW_UTILITY_ORIGINS.includes(originOf(sender))) {
    sendResponse({ ok: false, error: "Not CPW Utility." });
    return;
  }
  const manifest = chrome.runtime.getManifest();
  chrome.storage.local.get(["updateBranch", "autoUpdateOnStartup"], (d) => {
    sendResponse({
      ok: true,
      name: manifest.name,
      version: manifest.version,
      branch: (d && d.updateBranch) || "main",
      autoUpdate: !!(d && d.autoUpdateOnStartup === true),
    });
  });
}
