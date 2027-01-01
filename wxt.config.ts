import { defineConfig } from "wxt";
import { FEED_HOST_PERMISSIONS } from "./lib/capture/feed-hosts";

// Aftersee is deliberately local-first: no analytics, no accounts, no remote API.
// Every permission below is required by a feature the user can see and turn off.
export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  manifestVersion: 3,
  srcDir: ".",
  outDir: ".output",
  // AMO source is built by `pnpm package:source`, which adds the reviewer
  // build notes and packages only the listed project files.
  zip: {
    zipSources: false,
  },
  manifest: ({ browser }) => ({
    name: "Aftersee",
    short_name: "Aftersee",
    // Chrome/Edge cap the manifest description at 132 characters.
    description:
      "A browser extension that remembers posts you scroll past on social sites and pages you save, so you can find them again.",
    permissions: [
      "storage",
      "unlimitedStorage",
      "alarms",
      "contextMenus",
      "activeTab",
      "scripting",
      "declarativeNetRequest",
    ],
    // Supported feed hosts are requested at install because ambient capture needs
    // a content script on each feed, and because scripting.executeScript needs
    // explicit host access to re-attach an already-open feed tab.
    // Turning a platform off stops capture; it does not revoke the grant.
    // Keep this list derived from the content-script matches so the install
    // prompt and the re-attach pass can never drift apart.
    // sinaimg.cn serves Weibo images and requires a weibo.com Referer for
    // extension-origin fetches (declarativeNetRequest, scoped to that host).
    host_permissions: [
      ...FEED_HOST_PERMISSIONS,
      "*://*.sinaimg.cn/*",
    ],
    options_ui: {
      open_in_tab: true,
      page: "options.html",
    },
    commands: {
      "open-library": {
        suggested_key: { default: "Alt+Shift+K", mac: "Alt+Shift+K" },
        description: "Open the Aftersee library",
      },
      "save-page": {
        suggested_key: { default: "Alt+Shift+S", mac: "Alt+Shift+S" },
        description: "Save the current page to Aftersee",
      },
    },
    ...(browser === "firefox"
      ? {
          browser_specific_settings: {
            gecko: {
              // Anonymous, vendor-neutral ID for the first public release.
              id: "aftersee@fixicelo.ext",
              // AMO's validator treats Android as inheriting this minimum even
              // when gecko_android is absent. 142 is the first version that
              // supports data_collection_permissions there; desktop-only
              // support comes from leaving gecko_android undeclared.
              strict_min_version: "142.0",
              // Aftersee only processes and stores data in the local browser.
              // Firefox requires new extensions to declare this in the manifest.
              data_collection_permissions: { required: ["none"] },
            },
          },
        }
      : {}),
  }),
  hooks: {
    "build:manifestGenerated": (_wxt, manifest) => {
      if (manifest.options_ui) {
        manifest.options_ui.open_in_tab = true;
      }
    },
  },
  vite: () => ({
    build: {
      sourcemap: false,
    },
  }),
});
