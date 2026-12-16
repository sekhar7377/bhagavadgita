import { defineConfig } from "vite";
import { resolve } from "node:path";

// GitHub Pages serves the site from /bhagavadgita/; locally it is the root.
// Two pages: the Mahabharata home and the Kurukshetra (Gita) wall.
// Working notes live in HTML comments while we build; the published pages
// ship without them.
const stripComments = {
  name: "strip-html-comments",
  apply: "build" as const,
  transformIndexHtml(html: string) {
    return html.replace(/<!--(?!\[if)[\s\S]*?-->\s*/g, "");
  },
};

export default defineConfig({
  base: process.env.BASE_PATH ?? "/",
  plugins: [stripComments],
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, "index.html"),
        kurukshetra: resolve(__dirname, "kurukshetra/index.html"),
        hastinapura: resolve(__dirname, "hastinapura/index.html"),
        sabha: resolve(__dirname, "sabha/index.html"),
        vana: resolve(__dirname, "vana/index.html"),
        svarga: resolve(__dirname, "svarga/index.html"),
      },
    },
  },
});
