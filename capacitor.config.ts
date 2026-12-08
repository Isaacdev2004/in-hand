import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.inhand.collector",
  appName: "In Hand",
  webDir: "build",
  server: {
    androidScheme: "https",
    iosScheme: "https",
    // Do NOT allowNavigation to Stripe — it can navigate the WKWebView off the app
    // and look like a crash. Stripe Elements use iframes; 3DS stays in-page via Card Element.
  },
  ios: {
    contentInset: "never",
    scrollEnabled: false,
    backgroundColor: "#f4f6f8",
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 0,
      launchAutoHide: true,
      backgroundColor: "#f4f6f8",
      androidSplashResourceName: "splash",
      showSpinner: false,
    },
    StatusBar: {
      style: "DARK",
      backgroundColor: "#f4f6f8",
    },
    Keyboard: {
      resize: "native",
      resizeOnFullScreen: true,
    },
  },
};

export default config;
