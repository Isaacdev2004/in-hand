import { Capacitor } from "@capacitor/core";
import { supabase } from "../lib/supabaseClient";
import {
  handleSupabaseAuthDeepLink,
  isAuthCallbackUrl,
  isPasswordRecoveryUrl,
} from "../lib/authRedirect";
import { isListingUrl, parseListingIdFromUrl } from "../lib/shareLinks";
import { keepStripeInApp } from "../lib/keepStripeInApp";

/** Deep-link handler: auth callback, listing share, or ?tab=browse|vault|wallet */
async function handleIncomingUrl(url) {
  if (!url || typeof window === "undefined") return;

  try {
    if (isAuthCallbackUrl(url) && supabase) {
      const recovery = isPasswordRecoveryUrl(url);
      const ok = await handleSupabaseAuthDeepLink(url, supabase);
      if (ok) {
        window.dispatchEvent(
          new CustomEvent("inhand:auth-complete", { detail: { recovery } })
        );
        return;
      }
    }

    if (isListingUrl(url)) {
      const listingId = parseListingIdFromUrl(url);
      if (listingId) {
        try {
          sessionStorage.setItem("inhand-pending-listing", listingId);
        } catch {
          /* ignore */
        }
        window.dispatchEvent(new CustomEvent("inhand:open-listing", { detail: { listingId } }));
        return;
      }
    }

    const parsed = new URL(url.replace(/^inhand:\/\//, "https://inhand.local/"));
    const tab = parsed.searchParams.get("tab");
    if (tab) {
      window.dispatchEvent(new CustomEvent("inhand:navigate", { detail: { tab } }));
    }
  } catch (e) {
    console.warn("In Hand: handleIncomingUrl", e);
  }
}

function forceLayoutRefresh() {
  try {
    window.dispatchEvent(new Event("resize"));
    document.documentElement.style.height = "100%";
    document.body.style.height = "100%";
    requestAnimationFrame(() => {
      window.scrollTo(0, 0);
    });
  } catch {
    /* ignore */
  }
}

export async function initCapacitor() {
  try {
    if (!Capacitor.isNativePlatform()) return;
  } catch {
    return;
  }

  try {
    keepStripeInApp();
  } catch (e) {
    console.warn("In Hand: keepStripeInApp", e);
  }

  try {
    document.documentElement.classList.add("capacitor-native");
    document.body.classList.add("capacitor-native");
  } catch {
    /* ignore */
  }

  // Dynamic imports so a missing/broken plugin never prevents app UI from loading
  try {
    const { StatusBar, Style } = await import("@capacitor/status-bar");
    await StatusBar.setOverlaysWebView({ overlay: true });
    await StatusBar.setStyle({ style: Style.Dark });
    await StatusBar.setBackgroundColor({ color: "#f4f6f8" });
  } catch (e) {
    console.warn("In Hand: StatusBar init skipped", e);
  }

  try {
    const { SplashScreen } = await import("@capacitor/splash-screen");
    await SplashScreen.hide({ fadeOutDuration: 200 });
    setTimeout(() => {
      SplashScreen.hide({ fadeOutDuration: 200 }).catch(() => {});
    }, 400);
  } catch (e) {
    console.warn("In Hand: SplashScreen hide skipped", e);
  }

  forceLayoutRefresh();

  try {
    const { Keyboard } = await import("@capacitor/keyboard");
    Keyboard.addListener("keyboardWillShow", (info) => {
      try {
        const h = Math.max(0, Number(info?.keyboardHeight) || 0);
        document.documentElement.classList.add("keyboard-open");
        document.body.classList.add("keyboard-open");
        document.documentElement.style.setProperty("--ih-keyboard-height", `${h}px`);
        const el = document.activeElement;
        if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) {
          setTimeout(() => {
            try {
              el.scrollIntoView({ block: "center", behavior: "smooth" });
            } catch {
              /* ignore */
            }
          }, 280);
        }
      } catch (err) {
        console.warn("In Hand: keyboard show handler", err);
      }
    });
    Keyboard.addListener("keyboardWillHide", () => {
      document.documentElement.classList.remove("keyboard-open");
      document.body.classList.remove("keyboard-open");
      document.documentElement.style.setProperty("--ih-keyboard-height", "0px");
    });
  } catch (e) {
    console.warn("In Hand: Keyboard listeners skipped", e);
  }

  document.addEventListener(
    "focusin",
    (e) => {
      const t = e.target;
      if (!t || !(t instanceof HTMLElement)) return;
      if (t.tagName !== "INPUT" && t.tagName !== "TEXTAREA" && !t.isContentEditable) return;
      setTimeout(() => {
        try {
          t.scrollIntoView({ block: "center", behavior: "smooth" });
        } catch {
          /* ignore */
        }
      }, 120);
    },
    true
  );

  try {
    const { App } = await import("@capacitor/app");
    const launch = await App.getLaunchUrl();
    if (launch?.url) await handleIncomingUrl(launch.url);
    App.addListener("appUrlOpen", (event) => {
      handleIncomingUrl(event.url);
    });
    App.addListener("appStateChange", ({ isActive }) => {
      if (!isActive) return;
      forceLayoutRefresh();
      window.dispatchEvent(new CustomEvent("inhand:app-resume"));
    });
  } catch (e) {
    console.warn("In Hand: App URL listeners skipped", e);
  }
}

export { Capacitor };
