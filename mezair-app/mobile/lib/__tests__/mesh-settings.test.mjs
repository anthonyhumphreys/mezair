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
  write: false,
  external: [
    'react',
    'expo-router',
    'expo-camera',
    'react-native',
    '@react-native-vector-icons/*',
    '@/lib/*',
    '@/components/*',
    '@/contexts/*',
  ],
});

// Render the real screen with native controls reduced to their accessible text.
function render(hostStatus, hosts, devices) {
  const connection = { id: 'direct', baseUrl: 'http://169.254.16.59:47631' };
  const contents = ({ children }) => children;
  const stubs = {
    'expo-camera': { useCameraPermissions: () => [null] },
    'expo-router': {},
    'react-native': {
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
        connection,
        connections: [connection],
        hostStatus,
        accountHosts: { signedIn: true, hosts, devices },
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
  assert.match(render('unreachable', [{ ...host, unnamed: true }]), /Choose Rename next to This device/);
  assert.doesNotMatch(render('unreachable', [{ ...host, displayName: 'Studio' }]), /Choose Rename/);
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
