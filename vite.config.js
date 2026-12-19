import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));

function getGitShortSha() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'local';
  }
}

function copyDirRecursive(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

function stripElementById(html, tagName, id) {
  const openRe = new RegExp(`<${tagName}\\b[^>]*\\bid="${id}"[^>]*>`, 'i');
  const match = openRe.exec(html);
  if (!match) return html;
  const start = match.index;
  const tagRe = new RegExp(`<(\\/?)${tagName}\\b[^>]*>`, 'gi');
  tagRe.lastIndex = start + match[0].length;
  let depth = 1;
  let token;
  while ((token = tagRe.exec(html)) !== null) {
    depth += token[1] === '/' ? -1 : 1;
    if (depth === 0) {
      let end = tagRe.lastIndex;
      if (html[end] === '\r') end += 1;
      if (html[end] === '\n') end += 1;
      let lineStart = start;
      while (lineStart > 0 && (html[lineStart - 1] === ' ' || html[lineStart - 1] === '\t')) {
        lineStart -= 1;
      }
      return html.slice(0, lineStart) + html.slice(end);
    }
  }
  return html;
}

function bestWeatherTargetPlugin(isIos) {
  const outDir = path.resolve(isIos ? 'dist-ios' : 'dist-web');
  return {
    name: 'best-weather-target-plugin',
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        let out = html
          // Remove manual ?v=... cache-busting so Vite resolves & hashes CSS/modules cleanly
          .replace(/href="style\.css\?v=[^"]+"/g, 'href="./styles/main.css"')
          .replace(/src="\.\/core\/updaterBoot\.js\?v=[^"]+"/g, 'src="./core/updaterBoot.js"')
          .replace(/src="\.\/core\/viewportSync\.js\?v=[^"]+"/g, 'src="./core/viewportSync.js"')
          .replace(/href="(apple-touch-icon\.png|favicon\.png|manifest\.json)\?v=[^"]+"/g, 'href="./$1"');

        if (isIos) {
          // Strip Web-PWA manifest & Service Worker updater references from iOS bundle
          out = out
            .replace(/^\s*<link[^>]*href="\.\/manifest\.json"[^>]*>\s*\n?/gm, '')
            .replace(/^\s*<link[^>]*rel="apple-touch-startup-image"[^>]*>\s*\n?/gm, '')
            .replace(/^\s*<meta[^>]*name="apple-mobile-web-app-[^"]*"[^>]*>\s*\n?/gm, '')
            .replace(/^\s*<script[^>]*src="\.\/core\/updaterBoot\.js"[^>]*><\/script>\s*\n?/gm, '');

          // Strip GitLab-only UI accordions & tooltips from the App Store bundle
          // (kept intact in the public Web-PWA build).
          out = stripElementById(out, 'details', 'notif-shortcut-accordion');
          out = stripElementById(out, 'details', 'notif-section-gitlab');
          out = out
            .replace(/<!--\s*GitLab OAuth 2\.0 PKCE & CI Backend Einstellungen\s*-->\s*\n?/g, '')
            .replace(/über GitLab CI & Apple APNs/g, 'über Apple-Mitteilungen')
            .replace(/über GitLab CI -> Apple APNs/g, 'über Apple-Mitteilungen');
        }
        return out;
      }
    },
    closeBundle() {
      const commonFiles = ['apple-touch-icon.png', 'favicon.png', 'logo.png'];
      for (const file of commonFiles) {
        if (fs.existsSync(file)) {
          fs.copyFileSync(file, path.join(outDir, file));
        }
      }

      // Copy classic <script> assets referenced directly by index.html
      copyDirRecursive(path.resolve('vendor/leaflet'), path.join(outDir, 'vendor/leaflet'));
      fs.mkdirSync(path.join(outDir, 'core'), { recursive: true });
      if (fs.existsSync('core/viewportSync.js')) {
        fs.copyFileSync('core/viewportSync.js', path.join(outDir, 'core/viewportSync.js'));
      }

      if (!isIos) {
        const assetsDir = path.join(outDir, 'assets');
        if (fs.existsSync(assetsDir)) {
          for (const f of fs.readdirSync(assetsDir)) {
            if (/^manifest-.*\.json$/.test(f)) {
              fs.unlinkSync(path.join(assetsDir, f));
            }
          }
        }
        const builtIndex = path.join(outDir, 'index.html');
        if (fs.existsSync(builtIndex)) {
          const rewritten = fs.readFileSync(builtIndex, 'utf8')
            .replace(/href="\.\/assets\/manifest-[^"]+\.json"/g, 'href="./manifest.json"');
          fs.writeFileSync(builtIndex, rewritten, 'utf8');
        }
        for (const pwaIcon of ['icon-192.png', 'icon-512.png']) {
          if (fs.existsSync(pwaIcon)) {
            fs.copyFileSync(pwaIcon, path.join(outDir, pwaIcon));
          }
        }
        if (fs.existsSync('manifest.json')) {
          fs.copyFileSync('manifest.json', path.join(outDir, 'manifest.json'));
        }
        if (fs.existsSync('sw.js')) {
          fs.copyFileSync('sw.js', path.join(outDir, 'sw.js'));
        }
        const versionInfo = {
          version: pkg.version,
          build: getGitShortSha(),
          builtAt: new Date().toISOString()
        };
        fs.writeFileSync(path.join(outDir, 'version.json'), JSON.stringify(versionInfo, null, 2) + '\n', 'utf8');
      }
    }
  };
}

export default defineConfig(({ mode }) => {
  const isIos = mode === 'ios';
  return {
    base: './',
    define: {
      __APP_TARGET__: JSON.stringify(isIos ? 'ios' : 'web'),
      __ENABLE_WEB_SW__: JSON.stringify(!isIos),
      __ENABLE_GITLAB_LEGACY__: JSON.stringify(!isIos),
      __APP_VERSION__: JSON.stringify(pkg.version)
    },
    plugins: [bestWeatherTargetPlugin(isIos)],
    css: {
      transformer: 'lightningcss',
      lightningcss: {
        targets: { safari: 15 << 16 }
      }
    },
    worker: {
      format: 'es'
    },
    build: {
      outDir: isIos ? 'dist-ios' : 'dist-web',
      emptyOutDir: true,
      target: 'safari15',
      cssMinify: 'lightningcss',
      sourcemap: isIos ? false : 'hidden',
      rollupOptions: {
        input: {
          main: path.resolve('index.html'),
          privacy: path.resolve('privacy.html')
        },
        output: {
          manualChunks(id) {
            if (id.includes('data/sample-tours')) return 'lazy-sample-tours';
            if (id.includes('features/sports')) return 'chunk-sports';
            if (id.includes('features/map/')) return 'chunk-map';
          }
        }
      }
    }
  };
});
