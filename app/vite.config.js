import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";

// Cloudscape ships "Open Sans" as the default font token and as the fallback in every
// var(--font-family-*, ...). Where a component renders before the theme token applies, English
// shows in Open Sans. Rename it to Ember Modern in Cloudscape's CSS and JS (the word only, so the
// surrounding quotes and escapes stay valid), and fail the build if any copy survives.
// Same rule as whats-new.awskr.net and reinvent.awskr.net.
function noOpenSans() {
  return {
    name: "no-open-sans",
    enforce: "pre",
    transform(code, id) {
      const file = id.split("?")[0].replace(/\\/g, "/");
      if (!file.includes("/node_modules/@cloudscape-design/") || !code.includes("Open Sans")) return null;
      return { code: code.replace(/\bOpen Sans\b/g, "Ember Modern Text UI"), map: null };
    },
    generateBundle(_, bundle) {
      const text = (f) => (f.type === "chunk" ? f.code : typeof f.source === "string" ? f.source : new TextDecoder().decode(f.source));
      const left = Object.values(bundle).filter((f) => /\.(css|js|html)$/.test(f.fileName) && text(f).includes("Open Sans"));
      if (left.length) this.error(`"Open Sans" still in ${left.map((f) => f.fileName).join(", ")}`);
    },
  };
}

// Single-file output keeps the current deploy model (one index.html on S3,
// opens from file://). The dataset is NOT bundled: build-standalone.mjs injects
// it as window.__PRICING__ afterwards; `vite dev` fetches ../web/pricing.json.
export default defineConfig(({ command }) => ({
  plugins: [react(), noOpenSans(), viteSingleFile()],
  publicDir: command === "serve" ? "../web" : false,
  build: { outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 4096 },
  server: { host: "127.0.0.1" },
}));
