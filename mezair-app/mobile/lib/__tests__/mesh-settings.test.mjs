import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const require = createRequire(import.meta.url);
const screen = await build({
  entryPoints: [new URL('../../app/(tabs)/settings.tsx', import.meta.url).pathname],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  define: { __DEV__: 'false' },
  write: false,
  external: [
    'react',
    'expo-router',
    'expo-camera',
    'expo-application',
    'expo-updates',
    'react-native',
    '@react-native-vector-icons/*',
    '@/lib/*',
    '@/components/*',
    '@/contexts/*',
  ],
});

// Render the real screen with native controls reduced to their accessible text.
function render(hostStatus, hosts, devices, { signedIn = true, saved = true, updates } = {}) {
  const connection = { id: 'direct', baseUrl: 'http://169.254.16.59:47631' };
  const contents = ({ children }) => children;
  const stubs = {
    'expo-camera': { useCameraPermissions: () => [null] },
    'expo-updates': { isEnabled: !!updates, useUpdates: () => updates },
    'expo-application': { nativeApplicationVersion: '2.0.1', nativeBuildVersion: '11' },
    'expo-router': {},
    'react-native': {
      Platform: { OS: 'ios' },
      NativeModules: { MezairWidgetBridge: { enableAlerts: () => true } },
      View: contents,
      Text: contents,
      ScrollView: contents,
      TouchableOpacity: contents,
      TextInput: () => null,
    },
    '@react-native-vector-icons/material-icons': { MaterialIcons: () => null },
    '@/components/companion-ui': {
      Panel: contents,
      companionColors: {},
      ScreenHeader: ({ eyebrow }) => eyebrow,
      ActionButton: ({ label }) => createElement('button', null, label),
    },
    '@/components/drive-mode-setup': { DriveModeSetup: () => null },
    '@/contexts/companion-context': {
      useCompanion: () => ({
        connection: saved ? connection : null,
        connections: saved ? [connection] : [],
        hostStatus,
        accountHosts: {
          signedIn,
          hosts,
          devices,
          selfEnrollmentId: signedIn ? 'enr_0123456789abcdef' : undefined,
        },
      }),
    },
    '@/lib/account-dial': { hostGuidance: () => 'Ready', isTemporaryPairing: () => true },
  };
  const module = { exports: {} };
  Function(
    'module',
    'require',
    screen.outputFiles[0].text,
  )(module, (key) =>
    key.startsWith('react/') || key === 'react' ? require(key) : (stubs[key] ?? {}),
  );
  return renderToStaticMarkup(createElement(module.exports.default));
}

test('only unnamed Macs show instructions for naming the existing enrollment', () => {
  const host = { enrollmentId: 'mac', displayName: 'Mezair host 12345678', outcome: 'ready' };
  assert.match(
    render('unreachable', [{ ...host, unnamed: true }]),
    /Choose Rename next to This device/,
  );
  assert.doesNotMatch(render('unreachable', [{ ...host, displayName: 'Studio' }]), /Choose Rename/);
});

test('identifies the installed Mezair build and hides updates when disabled', () => {
  const html = render('connecting', [], [], { saved: false });
  assert.match(html, /Mezair account.*Mezair 2\.0\.1 · Build 11/);
  assert.doesNotMatch(html, /Check for updates/);
});

test('shows the running update separately from the native build and defers a pending update', () => {
  const updates = { currentlyRunning: { channel: 'preview', updateId: '12345678-90ab' } };
  const html = render('connecting', [], [], { updates });
  assert.match(html, /Build 11.*Preview · Update 12345678.*Check for updates/);
  const ready = render('connecting', [], [], { updates: { ...updates, isUpdatePending: true } });
  assert.match(ready, /Update ready.*reopen Mezair/);
  assert.doesNotMatch(ready, /Check for updates/);
});

test('a stale QR selection never hides the approved Mac’s Connect button', () => {
  const html = render('unreachable', [
    { enrollmentId: 'mac', displayName: 'Studio', outcome: 'ready' },
  ]);
  assert.match(html, /Mac unavailable/);
  assert.match(html, /temporary network address/);
  assert.match(html, /Studio.*<button>Connect<\/button>/);
  assert.doesNotMatch(html, /Connected|View activity|Active host/);
});

test('a registered device without a Mesh route is visible but cannot be selected', () => {
  const html = render(
    'connecting',
    [],
    [{ enrollmentId: 'mac', displayName: 'Studio', detail: 'Offline in Sync' }],
  );
  assert.match(html, /Studio.*Offline in Sync/);
  assert.doesNotMatch(html, /Connected|<button>Connect<\/button>/);
  assert.match(render('connected', []), /Connected.*Active host.*View activity/);
});

test('shows the current device ID and the Mac decision path ahead of alternate pairing', () => {
  const html = render(
    'connecting',
    [{ enrollmentId: 'mac', displayName: 'Studio', outcome: 'approval-required', unnamed: true }],
    [],
    { saved: false },
  );
  assert.match(
    html,
    /Mac found.*Device ID · enr_01234567.*Studio.*Waiting for approval on your Mac/,
  );
  assert.match(html, /Settings → Devices &amp; local setup → Account device access/);
  assert.match(html, /Match the device ID above and choose View, Approve or Control/);
  assert.match(
    html,
    /Stay signed in.*<button>Refresh devices<\/button>.*Sign out of account.*Pair directly by QR code/,
  );
  assert.doesNotMatch(
    html,
    /enr_0123456789abcdef|<button>Connect<\/button>|Choose Rename|Scan QR Code|Save Manual Connection/,
  );
});

test('puts Connect ahead of naming instructions and keeps QR setup visible when signed out', () => {
  const host = { enrollmentId: 'mac', displayName: 'Studio', outcome: 'ready', unnamed: true };
  const html = render('connecting', [host], [], { saved: false });
  assert.match(html, /Studio.*<button>Connect<\/button>.*Choose Rename/);
  assert.doesNotMatch(html, /Waiting for approval/);
  const signedOut = render('connecting', [], [], { signedIn: false, saved: false });
  assert.match(signedOut, /Sign in with WorkOS.*Scan QR Code/);
  assert.doesNotMatch(signedOut, /Device ID|Refresh devices|Sign out of account/);
});
