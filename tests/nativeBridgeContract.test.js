/** Seite und iOS-Hülle liegen in zwei Repositorys. Diese Prüfungen halten ihre Nachrichten und die Regeln des WebViews zusammen. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const IOS = path.resolve('../BestWeather-iOS/ios');
const skip = !fs.existsSync(IOS);
const swift = (file) => fs.readFileSync(path.join(IOS, file), 'utf8');
const swiftFiles = () => fs.readdirSync(IOS, { recursive: true }).map(String).filter((f) => f.endsWith('.swift') && !f.includes('Tests'));
const js = (file) => fs.readFileSync(file, 'utf8');

/** Das Skript, mit dem Swift `window.BestWeatherNative` anlegt, ausgeführt in einer leeren Umgebung */
function startBridge(sent = []) {
  const source = swift('BestWeather/Sources/NativeBridge.swift')
    .match(/\\\(backup\.restoreScript\(\)\)\n([\s\S]*?)\n\s*"""/)[1]
    .replace('\\(ProcessInfo.processInfo.isiOSAppOnMac ? "true" : "false")', 'false');
  const window = { webkit: { messageHandlers: { bestWeatherNative: { postMessage: (message) => sent.push(message) } } } };
  vm.runInNewContext(source, { window, Promise, Object, Date, String, Error, Boolean });
  return window;
}

test('iOS: jede Funktion, die die Seite aufruft, gibt es in der Hülle', { skip }, () => {
  const bridge = js('core/nativeBridge.js');
  const wanted = [...bridge.matchAll(/ask\('(\w+)'/g), ...bridge.matchAll(/native\(\)\.(\w+)\(/g)].map((m) => m[1]);
  const offered = Object.entries(startBridge().BestWeatherNative).filter(([, value]) => typeof value === 'function').map(([name]) => name);
  assert.deepEqual([...new Set(wanted)].sort(), offered.sort(), 'keine fehlt und keine liegt ungenutzt herum');
  for (const flag of ['isOnline', 'isNativeIosApp', 'isMac']) assert.ok(flag in startBridge().BestWeatherNative, flag);
});

test('iOS: Swift beantwortet jede Nachricht der Hülle', { skip }, () => {
  const sent = [];
  const native = startBridge(sent).BestWeatherNative;
  for (const value of Object.values(native)) if (typeof value === 'function') value({});
  const handled = [...swift('BestWeather/Sources/NativeBridge.swift').matchAll(/case "(\w+)":/g)].map((m) => m[1]);
  assert.deepEqual([...sent.map((m) => m.action), 'syncNavState'].sort(), handled.sort());
});

test('iOS: Antworten und Fehler kommen bei der Seite an', { skip }, async () => {
  const sent = [];
  const window = startBridge(sent);
  const position = window.BestWeatherNative.getCurrentPosition({ timeout: 1 });
  window.__bwNativeResolve(sent[0].reqId, { error: { code: 1, message: 'Nein' } });
  await assert.rejects(position, (err) => err.code === 1 && err.message === 'Nein');
  const permission = window.BestWeatherNative.getLocationPermission();
  window.__bwNativeResolve(sent[1].reqId, { state: 'granted' });
  assert.equal(await permission, 'granted');
});

test('iOS: die Seite hört auf alles, was die Hülle meldet', { skip }, () => {
  const events = swiftFiles().flatMap((f) => [...swift(f).matchAll(/"(bw:\w+)"|CustomEvent\('(bw:\w+)'/g)].map((m) => m[1] || m[2]));
  const listeners = ['features', 'core'].flatMap((dir) => fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.js')).map((f) => js(path.join(dir, f)))).join('\n');
  assert.ok(events.length >= 5);
  for (const event of new Set(events)) assert.ok(new RegExp(`'${event}'[^\\n]*addEventListener|addEventListener\\('${event}'`).test(listeners), event);
});

test('iOS: Tab-Leiste kennt dieselben Bereiche wie die Seite', { skip }, () => {
  const tabs = [...swift('BestWeather/Sources/NativeTabShell.swift').matchAll(/BestWeatherTabItem\(id: "([\w-]+)", label: "([^"]+)"/g)].map((m) => [m[1], m[2]]);
  const nav = js('index.html');
  assert.equal(tabs.length, 5);
  for (const [id] of tabs) assert.ok(nav.includes(`id="${id}"`), id);
  assert.match(swift('BestWeather/Sources/NativeTabShell.swift'), /body\["theme"\]/);
});

test('iOS: der WebView öffnet nur die mitgelieferte App', { skip }, () => {
  const web = swift('BestWeather/Sources/WebViewContainer.swift');
  const policy = web.slice(web.indexOf('decidePolicyFor'), web.indexOf('requestGeolocationPermission'));
  assert.equal(policy.split('decisionHandler(.allow)').length - 1, 1, 'erlaubt ist nur das eigene Schema');
  assert.match(policy, /scheme == AppConfig\.appScheme \{\s*decisionHandler\(\.allow\)/);
  assert.equal(web.split('AppConfig.isAllowedExternalURL(url)').length - 1, 2, 'Links gehen nur geprüft an iOS');
  for (const part of ['WeakScriptMessageHandler', 'dismantleUIView', 'webViewWebContentProcessDidTerminate', 'hasSuffix("/")']) assert.ok(web.includes(part), part);
});

test('iOS: Farben und Mindestversion stimmen mit der Web-App überein', { skip }, () => {
  const theme = swift('BestWeather/Sources/Theme.swift');
  const rgb = (hex) => hex.match(/\w\w/g).map((v) => `${parseInt(v, 16)} / 255`);
  const [light, dark] = js('core/pageStart.js').match(/'#(\w{6})' : '#(\w{6})'/).slice(1);
  for (const color of [light, dark]) assert.ok(theme.includes(`red: ${rgb(color)[0]}, green: ${rgb(color)[1]}, blue: ${rgb(color)[2]}`), color);
  assert.match(fs.readFileSync('../BestWeather-iOS/project.yml', 'utf8'), /iOS: "16\.0"/);
});
