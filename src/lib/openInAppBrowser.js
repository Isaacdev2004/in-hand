import { Capacitor } from "@capacitor/core";

/**
 * Open HTTPS URL. Prefer Capacitor Browser (in-app sheet); fall back to system browser.
 * Never throws — Connect onboarding must not crash the app.
 */
export async function openInAppBrowser(url, { toolbarColor = "#2C3E50" } = {}) {
  if (!url) throw new Error("Missing URL");
  try {
    if (Capacitor.isNativePlatform()) {
      try {
        const { Browser } = await import("@capacitor/browser");
        await Browser.open({
          url,
          presentationStyle: "popover",
          toolbarColor,
        });
        return { mode: "browser" };
      } catch (e) {
        console.warn("In Hand: Browser plugin failed, using window.open", e);
      }
    }
  } catch (e) {
    console.warn("In Hand: openInAppBrowser native check failed", e);
  }
  window.open(url, "_blank", "noopener,noreferrer");
  return { mode: "window" };
}

export async function closeInAppBrowser() {
  try {
    if (!Capacitor.isNativePlatform()) return;
    const { Browser } = await import("@capacitor/browser");
    await Browser.close();
  } catch {
    /* ignore */
  }
}
