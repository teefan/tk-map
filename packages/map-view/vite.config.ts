import { defineConfig, type Plugin } from 'vite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Serves local map bundles from `~/.local/share/tk-master/maps` (or TK_MAP_BUNDLES_DIR)
 * under `/maps/*` in both dev and preview. Bundles contain game-derived assets and are
 * intentionally never part of this repository.
 */
function localMapsPlugin(): Plugin {
  const dir = path.resolve(process.env.TK_MAP_BUNDLES_DIR ?? path.join(os.homedir(), '.local/share/tk-master/maps'));
  const types: Record<string, string> = {
    '.json': 'application/json; charset=utf-8',
    '.bin': 'application/octet-stream',
    '.webp': 'image/webp',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.glb': 'model/gltf-binary',
    '.gltf': 'model/gltf+json',
  };
  const middleware = (req: any, res: any, next: () => void) => {
    const url: string = req.url ?? '';
    if (!url.startsWith('/maps/')) return next();
    const rel = decodeURIComponent(url.split('?')[0].slice('/maps/'.length));
    const filePath = path.resolve(dir, rel);
    if (!filePath.startsWith(dir + path.sep)) {
      res.statusCode = 403;
      res.end('Forbidden');
      return;
    }
    fs.stat(filePath, (err, st) => {
      if (err || !st.isFile()) {
        if (rel.endsWith('/') || !path.extname(rel)) {
          // Directory listing is not exposed; point at the bundles root.
          res.statusCode = 404;
          res.end(`Bundle file not found. Bundles live in ${dir}`);
          return;
        }
        next();
        return;
      }
      res.setHeader('Content-Type', types[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream');
      res.setHeader('Cache-Control', 'no-cache');
      fs.createReadStream(filePath).pipe(res);
    });
  };
  return {
    name: 'tk-map-local-bundles',
    configureServer(server) { server.middlewares.use(middleware); },
    configurePreviewServer(server) { server.middlewares.use(middleware); },
  };
}

export default defineConfig({
  plugins: [localMapsPlugin()],
  server: { fs: { strict: true } },
  build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
});
