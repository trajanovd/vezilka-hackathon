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

export default defineConfig({
  // Vitest reads this file too, and its tests live all over the repository.
  root: process.env.VITEST ? import.meta.dirname : join(import.meta.dirname, "src/web"),
  cacheDir: join(import.meta.dirname, "node_modules/.vite"),
  publicDir: join(import.meta.dirname, "public"),
  plugins: [data],
  build: {
    outDir: join(import.meta.dirname, "dist"),
    emptyOutDir: true,
    target: "es2023",
    // Two pages: the sandbox at / and the landing page at /home.html.
    rolldownOptions: { input: { sandbox: join(import.meta.dirname, "src/web/index.html"), home: join(import.meta.dirname, "src/web/home.html") } },
  },
  server: { port: Number(process.env.WEB_PORT ?? 5173), strictPort: true, host: "127.0.0.1", proxy: { "/api": "http://127.0.0.1:8080" } },
});
