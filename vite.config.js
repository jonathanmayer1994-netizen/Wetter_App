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

function bestWeatherTargetPlugin(isIos) {
  let outDir = '';
  return {
    name: 'best-weather-target-plugin',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        let out = html
          // Ohne ?v=… findet Vite die Dateien und vergibt eigene Namen
          .replace(/src="\.\/core\/updaterBoot\.js\?v=[^"]+"/g, 'src="./core/updaterBoot.js"')
          .replace(/src="\.\/core\/pageStart\.js\?v=[^"]+"/g, 'src="./core/pageStart.js"')
          .replace(/href="(apple-touch-icon\.png|favicon\.png|manifest\.json)\?v=[^"]+"/g, 'href="./$1"');

        if (isIos) {
          // Die iOS-App braucht weder Manifest noch Service Worker
          out = out
            .replace(/^\s*<link[^>]*href="\.\/manifest\.json"[^>]*>\s*\n?/gm, '')
            .replace(/^\s*<link[^>]*rel="apple-touch-startup-image"[^>]*>\s*\n?/gm, '')
            .replace(/^\s*<meta[^>]*name="apple-mobile-web-app-[^"]*"[^>]*>\s*\n?/gm, '')
            .replace(/^\s*<script[^>]*src="\.\/core\/updaterBoot\.js"[^>]*><\/script>\s*\n?/gm, '');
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

      // Was die Seite ohne Vite lädt: Kartenzeichner, Lizenztexte und das Startskript im Kopf
      copyDirRecursive(path.resolve('vendor/protomaps-leaflet'), path.join(outDir, 'vendor/protomaps-leaflet'));
      fs.copyFileSync('vendor/LICENSES.txt', path.join(outDir, 'vendor/LICENSES.txt'));
      fs.mkdirSync(path.join(outDir, 'core'), { recursive: true });
      fs.copyFileSync('core/pageStart.js', path.join(outDir, 'core/pageStart.js'));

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
      __ENABLE_WEB_SW__: JSON.stringify(!isIos)
    },
    plugins: [bestWeatherTargetPlugin(isIos)],
    css: {
      transformer: 'lightningcss',
      lightningcss: {
        targets: { safari: 16 << 16 }
      }
    },
    worker: {
      format: 'es'
    },
    build: {
      outDir: isIos ? 'dist-ios' : 'dist-web',
      emptyOutDir: true,
      target: 'safari16',
      cssMinify: 'lightningcss',
      sourcemap: false, // Source-Maps würden den lesbaren Quellcode mit veröffentlichen
      rollupOptions: {
        input: {
          main: path.resolve('index.html'),
          privacy: path.resolve('privacy.html'),
          support: path.resolve('support.html')
        }
      }
    }
  };
});
