import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const IOS_SOURCES = path.resolve('../BestWeather-iOS/ios/BestWeather/Sources');
const hasIosSibling = fs.existsSync(IOS_SOURCES);

test('nativeBridge.js and Swift NativeBridge/WebViewContainer security contract', { skip: !hasIosSibling }, () => {
  const jsBridge = fs.readFileSync('core/nativeBridge.js', 'utf8');
  const swiftBridge = fs.readFileSync(path.join(IOS_SOURCES, 'NativeBridge.swift'), 'utf8');
  const swiftWebView = fs.readFileSync(path.join(IOS_SOURCES, 'WebViewContainer.swift'), 'utf8');

  // Shared actions must exist on both sides
  for (const action of [
    'openExternalUrl',
    'getNetworkStatus',
    'getLocationPermission',
    'getCurrentPosition',
    'getPushPermission',
    'requestPushPermission',
    'sendLocalNotification',
    'scheduleDailyBriefing',
    'fetchWarningFeed'
  ]) {
    assert.ok(swiftBridge.includes(`case "${action}":`), `NativeBridge.swift missing action ${action}`);
  }
  assert.ok(jsBridge.includes('sanitizeExternalUrl'), 'nativeBridge.js must sanitize external URLs');
  assert.ok(swiftBridge.includes('func cleanup()'), 'NativeBridge.swift must implement cleanup()');
  assert.ok(swiftBridge.includes('jsonStringLiteral'), 'NativeBridge.swift must JSON-encode URL literals');

  // Notruf-Links (tel:140, 1414, 112, 118) müssen in beiden WebView-Delegates geöffnet werden
  assert.equal(swiftWebView.split('Self.openExternal(url, from: webView)').length - 1, 2, 'both navigation delegates must hand allowed links to iOS');
  assert.ok(swiftBridge.includes('AppStoreConfig.isAllowedExternalURL(url)'), 'openExternalUrl must use the shared allow list');

  // WebView hardening invariants
  assert.ok(swiftWebView.includes('WeakScriptMessageHandler'), 'WebViewContainer.swift must use WeakScriptMessageHandler');
  assert.ok(swiftWebView.includes('dismantleUIView'), 'WebViewContainer.swift must implement dismantleUIView');
  assert.ok(swiftWebView.includes('webViewWebContentProcessDidTerminate'), 'WebViewContainer.swift must recover from WebContent crashes');
  assert.ok(swiftWebView.includes('hasSuffix("/")'), 'resolveSafeFileURL must guard trailing slash prefix');
});
