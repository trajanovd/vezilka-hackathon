import { createReadStream, existsSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, type Plugin } from "vite";

/** In development the data files come straight from the repository, so the page works without the server. */
const data: Plugin = {
  name: "repo-data",
  configureServer(server) {
    // Outside the root, so a new world, pack or mission would otherwise need a restart.
    server.watcher.add(["packs", "worlds", "missions"].map((d) => join(import.meta.dirname, d)));
    server.middlewares.use((req, res, next) => {
      const path = (req.url ?? "").split("?")[0] ?? "";
      const m = /^\/(packs|worlds|missions)\/([a-z0-9-]+)\.yaml$/.exec(path);
      const file = m && join(import.meta.dirname, m[1]!, m[2]! + ".yaml");
      if (file && existsSync(file)) {
        res.setHeader("content-type", "text/yaml; charset=utf-8");
        createReadStream(file).pipe(res);
      } else next();
    });
  },
};

/**
 * The built site has two pages: the landing page (home.html) at / and the sandbox (index.html) at /sandbox/.
 * The source files keep their names, so in development the sandbox stays at / and the landing page is /home.html.
 */
const pages: Plugin = {
  name: "pages",
  apply: "build",
  enforce: "post",
  generateBundle: { order: "post", handler(_, bundle) {
    const move = (from: string, to: string) => {
      const page = bundle[from];
      if (page?.type !== "asset") throw new Error(`pages: ${from} was not built`);
      delete bundle[from];
      this.emitFile({ type: "asset", fileName: to, source: page.source });
    };
    move("index.html", "sandbox/index.html");
    move("home.html", "index.html");
  } },
};

export default defineConfig({
  // Vitest reads this file too, and its tests live all over the repository.
  root: process.env.VITEST ? import.meta.dirname : join(import.meta.dirname, "src/web"),
  cacheDir: join(import.meta.dirname, "node_modules/.vite"),
  publicDir: join(import.meta.dirname, "public"),
  plugins: [data, pages],
  build: {
    outDir: join(import.meta.dirname, "dist"),
    emptyOutDir: true,
    target: "es2023",
    rolldownOptions: { input: { index: join(import.meta.dirname, "src/web/index.html"), home: join(import.meta.dirname, "src/web/home.html") } },
  },
  server: { port: Number(process.env.WEB_PORT ?? 5173), strictPort: true, host: "127.0.0.1", proxy: { "/api": "http://127.0.0.1:8080" } },
});
