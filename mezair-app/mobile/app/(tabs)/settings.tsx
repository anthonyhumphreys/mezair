import { router } from 'expo-router';
import { MaterialIcons } from '@react-native-vector-icons/material-icons';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  Alert,
  NativeModules,
  Platform,
  Linking,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import { nativeApplicationVersion, nativeBuildVersion } from 'expo-application';
import * as Updates from 'expo-updates';
import { enrollWithCode, signInWithWorkOS, signOutAccount } from '@/lib/mezair-account';
import { hostGuidance, isTemporaryPairing } from '@/lib/account-dial';
import { removeAccountConnections } from '@/lib/mezair-api';
import { mobileMeshSessions } from '@/lib/mesh-session';
import { meshPathLabel } from '@/lib/mesh-connection-status';
import {
  ActionButton,
  Panel,
  ScreenHeader,
  bodyStyle,
  companionColors,
  inputStyle,
  screenStyle,
  scrollContentStyle,
  subtleStyle,
  titleStyle,
} from '@/components/companion-ui';
import { useCompanion } from '@/contexts/companion-context';
import { DriveModeSetup } from '@/components/drive-mode-setup';

const subscribeMeshStatus = (listener: () => void) => mobileMeshSessions.onStatus(listener);

function CompanionUpdates() {
  const { isStartupProcedureRunning, isChecking, isDownloading, isUpdatePending, currentlyRunning } =
    Updates.useUpdates();
  const [result, setResult] = useState<'checking' | 'ready' | 'current' | 'failed'>();
  const pending = isUpdatePending || result === 'ready';
  const busy = isStartupProcedureRunning || isChecking || isDownloading || result === 'checking';

  async function check() {
    if (busy || pending) return;
    setResult('checking');
    try {
      // A single native fetch handles both new bundles and rollback directives.
      // Leave active chats, pairing and Drive Mode alone until the next cold start.
      const update = await Updates.fetchUpdateAsync();
      setResult(update.isNew || update.isRollBackToEmbedded ? 'ready' : 'current');
    } catch {
      setResult('failed');
    }
  }

  return (
    <View style={{ gap: 6 }}>
      <Text selectable style={subtleStyle}>
        {currentlyRunning.channel === 'preview' ? 'Preview · ' : ''}
        {currentlyRunning.isEmbeddedLaunch || !currentlyRunning.updateId
          ? 'Built-in version'
          : `Update ${currentlyRunning.updateId.slice(0, 8)}`}
      </Text>
      {pending ? (
        <Text accessibilityLiveRegion="polite" style={bodyStyle}>
          Update ready. Fully close and reopen Companion to apply it.
        </Text>
      ) : (
        <>
          {!busy && (result === 'current' || result === 'failed') && (
            <Text accessibilityLiveRegion="polite" style={subtleStyle}>
              {result === 'current' ? 'Up to date' : 'Couldn’t check for updates. Try again.'}
            </Text>
          )}
          <ActionButton
            variant="secondary"
            disabled={busy}
            label={isDownloading ? 'Downloading update…' : busy ? 'Checking…' : 'Check for updates'}
            onPress={() => void check()}
          />
        </>
      )}
    </View>
  );
}

export default function SettingsScreen() {
  const {
    accountHosts,
    hostStatus,
    connection,
    connections,
    error,
    pairFromQr,
    setManualConnection,
    selectHost,
    forgetHost,
    refreshConnections,
    refresh,
  } = useCompanion();
  const [permission, requestPermission] = useCameraPermissions();
  const [scanning, setScanning] = useState(false);
  const [showDirect, setShowDirect] = useState(false);
  const [showManual, setShowManual] = useState(false);
  const [pairing, setPairing] = useState(false);
  const pairingInFlightRef = useRef(false);
  const [deviceName, setDeviceName] = useState('Mezair Mobile');
  const [manualBaseUrl, setManualBaseUrl] = useState('');
  const [manualToken, setManualToken] = useState('');
  const { signedIn: account, refresh: refreshAccount } = accountHosts;
  const pending = accountHosts.hosts.some((host) => host.outcome === 'approval-required');
  const deviceId = accountHosts.selfEnrollmentId?.slice(0, 12);
  const hostName = (host: (typeof connections)[number]) =>
    (host.authMode === 'account' &&
      accountHosts.hosts.find((item) => item.enrollmentId === host.enrollmentId)?.displayName) ||
    host.deviceName ||
    hostLabel(host.baseUrl);
  const [accountApiUrl, setAccountApiUrl] = useState('');
  const [accountCode, setAccountCode] = useState('');
  const [accountBusy, setAccountBusy] = useState<'workos' | 'self-hosted' | null>(null);
  const [selfHostedSetup, setSelfHostedSetup] = useState(false);
  const [workosConfirmation, setWorkosConfirmation] = useState<{ userCode?: string } | null>(null);
  const accountSignIn = useRef<AbortController | null>(null);
  const [accountError, setAccountError] = useState<string | null>(null);
  const meshHostId = connection?.authMode === 'account' ? connection.enrollmentId : undefined;
  const readMeshStatus = useCallback(
    () => (meshHostId === undefined ? null : mobileMeshSessions.status(meshHostId)),
    [meshHostId],
  );
  const meshStatus = useSyncExternalStore(subscribeMeshStatus, readMeshStatus, () => null);

  useEffect(
    () => () => {
      accountSignIn.current?.abort();
      accountSignIn.current = null;
    },
    [],
  );

  const connectAccount = async (method: 'workos' | 'self-hosted') => {
    if (accountSignIn.current) return;
    const controller = new AbortController();
    accountSignIn.current = controller;
    setAccountBusy(method);
    setAccountError(null);
    try {
      if (method === 'workos') {
        await signInWithWorkOS({
          displayName: deviceName,
          signal: controller.signal,
          onChallenge: async (challenge) => {
            setWorkosConfirmation(
              challenge.verificationUriComplete ? {} : { userCode: challenge.userCode },
            );
            await Linking.openURL(
              challenge.verificationUriComplete ?? challenge.verificationUri,
            ).catch(() => {
              throw new Error('Could not open WorkOS sign-in. Try again.');
            });
          },
        });
      } else {
        await enrollWithCode(accountApiUrl, accountCode, deviceName, controller.signal);
      }
      if (accountSignIn.current !== controller) return;
      setAccountCode('');
      setWorkosConfirmation(null);
      await refreshAccount();
    } catch (err) {
      if (accountSignIn.current === controller && !controller.signal.aborted) {
        setAccountError(err instanceof Error ? err.message : 'Could not sign in to Mezair.');
      }
    } finally {
      if (accountSignIn.current === controller) {
        accountSignIn.current = null;
        setAccountBusy(null);
        setWorkosConfirmation(null);
      }
    }
  };

  const confirmSignOutAccount = () => {
    Alert.alert(
      'Sign out of account?',
      'This device will lose access to account-connected Macs. Signing in again can create a new device ID and require fresh approval.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Sign out',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              await signOutAccount();
              await removeAccountConnections();
              await refreshConnections();
              await refreshAccount();
            })();
          },
        },
      ],
    );
  };

  const handleBarcode = async (result: BarcodeScanningResult) => {
    if (!scanning || pairingInFlightRef.current) return;

    pairingInFlightRef.current = true;
    setPairing(true);
    setScanning(false);

    try {
      await pairFromQr(result.data, deviceName);
    } catch {
      // pairFromQr stores the user-facing error in companion context.
    } finally {
      pairingInFlightRef.current = false;
      setPairing(false);
    }
  };

  const startScan = async () => {
    if (!permission?.granted) {
      const nextPermission = await requestPermission();
      if (!nextPermission.granted) return;
    }
    setScanning(true);
  };

  const saveManual = async () => {
    if (!manualBaseUrl.trim() || !manualToken.trim()) return;
    await setManualConnection({
      baseUrl: manualBaseUrl.trim().replace(/\/+$/, ''),
      token: manualToken.trim(),
      deviceName,
    });
  };

  const confirmForgetHost = (connectionId: string, label: string) => {
    Alert.alert('Forget host?', `Remove ${label} from this device.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Forget',
        style: 'destructive',
        onPress: () => void forgetHost(connectionId),
      },
    ]);
  };

  const statusLabel = {
    connecting: 'Connecting…',
    connected: 'Connected',
    unreachable: 'Mac unavailable',
  }[hostStatus];
  const connected = hostStatus === 'connected';
  const unavailable = hostStatus === 'unreachable';
  const temporary =
    connection && connection.authMode !== 'account' && isTemporaryPairing(connection.baseUrl);
  const pairingPanel = (
    <Panel>
      <View style={panelHeaderStyle}>
        <View style={iconBoxStyle}>
          <MaterialIcons name="qr-code-scanner" size={18} color={companionColors.accentInk} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={titleStyle}>
            {unavailable ? 'Pair by QR again' : connection ? 'Pair another Mac' : 'Pair by QR'}
          </Text>
          <Text style={bodyStyle}>Use a direct connection over Wi-Fi or Tailscale.</Text>
        </View>
      </View>
      <TextInput
        value={deviceName}
        onChangeText={setDeviceName}
        placeholder="Device name"
        placeholderTextColor={companionColors.faint}
        style={inputStyle}
      />
      <View style={pairingStepsStyle}>
        <PairingStep index="1" label="On the Mac, open Settings → Devices &amp; local setup" />
        <PairingStep index="2" label="In Mobile Companion, choose Create QR code" />
        <PairingStep index="3" label="Scan it here" />
      </View>
      {scanning ? (
        <View style={scannerFrameStyle}>
          <CameraView
            style={{ flex: 1 }}
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={handleBarcode}
          />
        </View>
      ) : (
        <ActionButton
          label={pairing ? 'Pairing…' : 'Scan QR Code'}
          disabled={pairing}
          onPress={startScan}
        />
      )}
    </Panel>
  );

  return (
    <ScrollView
      style={screenStyle}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={[
        scrollContentStyle,
        { width: '100%', maxWidth: 680, alignSelf: 'center' },
      ]}
    >
      <ScreenHeader
        eyebrow={
          connection ? statusLabel : pending ? 'Mac found' : account ? 'Signed in' : 'Get started'
        }
        title="Connection"
        right={
          connection ? (
            <ActionButton
              label="Refresh"
              variant="secondary"
              disabled={accountHosts.checking || accountBusy !== null}
              onPress={() => {
                if (connection) void refresh();
                if (account) void refreshAccount();
              }}
              style={{ paddingVertical: 8 }}
            />
          ) : undefined
        }
      />

      {connection && (
        <Panel>
          <View style={panelHeaderStyle}>
            <View style={iconBoxStyle}>
              <MaterialIcons
                name={unavailable ? 'link-off' : 'link'}
                size={18}
                color={connected ? companionColors.green : companionColors.subtle}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={titleStyle}>{connected ? 'Active host' : 'Saved host'}</Text>
              <Text selectable style={bodyStyle}>
                {connection?.authMode === 'account'
                  ? `${hostName(connection)} · ${meshStatus ? meshPathLabel(meshStatus) : 'Connecting'}`
                  : connection.baseUrl}
              </Text>
            </View>
          </View>
          {unavailable && (
            <Text accessibilityLiveRegion="polite" style={bodyStyle}>
              {temporary
                ? 'This pairing uses a temporary network address. Connect through your account below or scan a new QR code on the same Wi-Fi as your Mac.'
                : error || 'Check the connection to your Mac and try again.'}
            </Text>
          )}
          {connected && (
            <ActionButton
              label="View activity"
              variant="secondary"
              onPress={() => router.navigate('/(tabs)')}
            />
          )}
        </Panel>
      )}

      <Panel>
        <View style={panelHeaderStyle}>
          <View style={iconBoxStyle}>
            <MaterialIcons
              name={account ? 'cloud-done' : 'cloud-off'}
              size={18}
              color={account ? companionColors.green : companionColors.subtle}
            />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={titleStyle}>Mezair account</Text>
            {account ? (
              <Text selectable style={bodyStyle}>
                {deviceId ? `Device ID · ${deviceId}` : 'Signed in'}
              </Text>
            ) : (
              <Text style={bodyStyle}>
                Sign in with the same account as your Mac. Approve this device on the Mac to connect
                without a QR code.
              </Text>
            )}
            {nativeBuildVersion != null && (
              <Text selectable style={subtleStyle}>
                Companion {nativeApplicationVersion} · Build {nativeBuildVersion}
              </Text>
            )}
            {Platform.OS !== 'web' && Updates.isEnabled && !__DEV__ && <CompanionUpdates />}
          </View>
        </View>
        {account ? (
          <>
            {accountHosts.hosts.map((host) => {
              const active =
                connection?.authMode === 'account' && connection.enrollmentId === host.enrollmentId;
              return (
                <View key={host.enrollmentId} style={accountDeviceRowStyle}>
                  <View style={{ gap: 6 }}>
                    <Text style={titleStyle}>{host.displayName}</Text>
                    {host.outcome === 'approval-required' && (
                      <Text
                        accessibilityLiveRegion="polite"
                        style={[bodyStyle, { color: companionColors.accentInk, fontWeight: '700' }]}
                      >
                        Waiting for approval on your Mac
                      </Text>
                    )}
                    {host.outcome === 'approval-required' ? (
                      <>
                        <Text style={bodyStyle}>
                          Open Settings → Devices &amp; local setup → Account device access on your
                          Mac.
                        </Text>
                        <Text style={bodyStyle}>
                          {deviceId ? 'Match the device ID above and choose' : 'Choose'} View,
                          Approve or Control.
                        </Text>
                      </>
                    ) : (
                      <Text style={bodyStyle}>
                        {active && connected && host.outcome === 'ready'
                          ? 'Active Mac'
                          : hostGuidance(host.outcome)}
                      </Text>
                    )}
                  </View>
                  {(!active || unavailable) && host.outcome === 'ready' && (
                    <ActionButton
                      label={active ? 'Retry' : 'Connect'}
                      variant="secondary"
                      onPress={() =>
                        active ? void refresh() : void selectHost(`acct:${host.enrollmentId}`)
                      }
                    />
                  )}
                  {host.unnamed && host.outcome === 'ready' && (
                    <Text style={subtleStyle}>
                      To name this Mac, open Settings → Sync &amp; Mesh → Account, devices, and
                      browser access on the Mac. Choose Rename next to This device.
                    </Text>
                  )}
                </View>
              );
            })}
            {!accountHosts.hosts.length &&
              !accountHosts.error &&
              !!accountHosts.devices?.length && (
                <View style={{ gap: 8 }}>
                  <Text style={titleStyle}>Other devices on this account</Text>
                  {accountHosts.devices.map((device) => (
                    <View key={device.enrollmentId}>
                      <Text style={bodyStyle}>{device.displayName || 'Unnamed device'}</Text>
                      <Text style={subtleStyle}>{device.detail}</Text>
                    </View>
                  ))}
                </View>
              )}
            {!accountHosts.hosts.length && !accountHosts.error && (
              <Text accessibilityLiveRegion="polite" style={bodyStyle}>
                {accountHosts.message}
              </Text>
            )}
            {pending && (
              <Text style={bodyStyle}>Stay signed in. After approval, tap Refresh devices.</Text>
            )}
            <ActionButton
              label={accountHosts.checking ? 'Checking devices…' : 'Refresh devices'}
              variant={pending ? 'primary' : 'secondary'}
              style={pending ? { backgroundColor: companionColors.accent } : undefined}
              textStyle={pending ? { color: companionColors.dark } : undefined}
              disabled={accountBusy !== null || accountHosts.checking}
              onPress={() => void refreshAccount()}
            />
            <TouchableOpacity
              accessibilityRole="button"
              onPress={confirmSignOutAccount}
              style={refreshLinkStyle}
            >
              <Text style={bodyStyle}>Sign out of account</Text>
            </TouchableOpacity>
          </>
        ) : (
          <>
            <ActionButton
              label={accountBusy === 'workos' ? 'Signing in…' : 'Sign in with WorkOS'}
              disabled={accountBusy !== null}
              onPress={() => void connectAccount('workos')}
            />
            {workosConfirmation ? (
              <View style={{ gap: 4 }} accessibilityLiveRegion="polite">
                {workosConfirmation.userCode ? (
                  <Text selectable style={titleStyle}>
                    WorkOS confirmation code: {workosConfirmation.userCode}
                  </Text>
                ) : null}
                <Text style={subtleStyle}>
                  Finish signing in in your browser, then return to Mezair.
                </Text>
              </View>
            ) : null}
            {accountBusy === 'workos' ? (
              <ActionButton
                label="Cancel sign-in"
                variant="secondary"
                onPress={() => accountSignIn.current?.abort()}
              />
            ) : (
              <ActionButton
                label={selfHostedSetup ? 'Hide self-hosted setup' : 'Use a self-hosted backend'}
                variant="secondary"
                disabled={accountBusy !== null}
                onPress={() => setSelfHostedSetup((open) => !open)}
              />
            )}
            {selfHostedSetup && accountBusy !== 'workos' ? (
              <>
                <TextInput
                  value={accountApiUrl}
                  onChangeText={setAccountApiUrl}
                  placeholder="https://your-mezair-backend/v1"
                  placeholderTextColor={companionColors.faint}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                  style={inputStyle}
                />
                <TextInput
                  value={accountCode}
                  onChangeText={setAccountCode}
                  placeholder="Enrollment code"
                  placeholderTextColor={companionColors.faint}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={inputStyle}
                />
                <Text style={subtleStyle}>
                  Use an enrollment code from your backend administrator.
                </Text>
                <ActionButton
                  label={
                    accountBusy === 'self-hosted' ? 'Connecting…' : 'Connect self-hosted account'
                  }
                  disabled={accountBusy !== null || !accountApiUrl.trim() || !accountCode.trim()}
                  onPress={() => void connectAccount('self-hosted')}
                />
              </>
            ) : null}
          </>
        )}
        {accountError || accountHosts.error ? (
          <Text selectable style={{ color: companionColors.red, fontWeight: '600' }}>
            {accountError || accountHosts.error}
          </Text>
        ) : null}
      </Panel>

      {unavailable && !account && pairingPanel}
      <DriveModeSetup />
      {Platform.OS === 'ios' && NativeModules.MezairWidgetBridge?.enableAlerts && (
        <Panel>
          <Text style={titleStyle}>Task notifications</Text>
          <Text style={{ color: companionColors.muted }}>
            Get alerts for approvals, questions, shared conversations and task results while
            connected. Message text stays private.
          </Text>
          <ActionButton
            label="Manage notifications"
            onPress={async () => {
              const ok = await NativeModules.MezairWidgetBridge.enableAlerts();
              if (ok)
                Alert.alert('Notifications enabled', 'You can change alerts in iPhone Settings.', [
                  { text: 'Done' },
                  { text: 'Settings', onPress: () => void Linking.openSettings() },
                ]);
              else void Linking.openSettings();
            }}
          />
        </Panel>
      )}

      {connections.length > 0 && (
        <Panel>
          <View style={panelHeaderStyle}>
            <View style={iconBoxStyle}>
              <MaterialIcons name="computer" size={18} color={companionColors.accentInk} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={titleStyle}>Saved hosts</Text>
              <Text style={bodyStyle}>Select the connection to use.</Text>
            </View>
          </View>
          {connections.map((host) => {
            const active = host.id === connection?.id;
            return (
              <View key={host.id} style={[hostRowStyle, active && activeHostRowStyle]}>
                <TouchableOpacity
                  disabled={active}
                  onPress={() => void selectHost(host.id)}
                  style={hostMainStyle}
                >
                  <View
                    style={[
                      hostIconStyle,
                      {
                        backgroundColor: active
                          ? companionColors.greenSoft
                          : companionColors.surfaceMuted,
                      },
                    ]}
                  >
                    <MaterialIcons
                      name={active ? 'radio-button-checked' : 'radio-button-unchecked'}
                      size={18}
                      color={active ? companionColors.green : companionColors.subtle}
                    />
                  </View>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text numberOfLines={1} style={titleStyle}>
                      {hostName(host)}
                    </Text>
                    <Text selectable numberOfLines={1} style={subtleStyle}>
                      {host.authMode === 'account' ? 'Account · Mesh' : host.baseUrl}
                    </Text>
                  </View>
                  {host.authMode === 'account' ? (
                    <MaterialIcons name="cloud-done" size={16} color={companionColors.accentInk} />
                  ) : null}
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => confirmForgetHost(host.id, hostName(host))}
                  style={forgetButtonStyle}
                >
                  <MaterialIcons name="delete-outline" size={20} color={companionColors.red} />
                </TouchableOpacity>
              </View>
            );
          })}
        </Panel>
      )}
      {account && (
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityState={{ expanded: showDirect }}
          onPress={() => {
            setScanning(false);
            setShowDirect(!showDirect);
          }}
          style={refreshLinkStyle}
        >
          <MaterialIcons name="qr-code-scanner" size={18} color={companionColors.muted} />
          <Text style={bodyStyle}>
            {showDirect ? 'Hide QR pairing' : 'Pair directly by QR code'}
          </Text>
        </TouchableOpacity>
      )}
      {(account ? showDirect : !unavailable) && pairingPanel}

      <TouchableOpacity
        accessibilityRole="button"
        accessibilityState={{ expanded: showManual }}
        onPress={() => setShowManual(!showManual)}
        style={refreshLinkStyle}
      >
        <MaterialIcons
          name={showManual ? 'expand-less' : 'expand-more'}
          size={20}
          color={companionColors.muted}
        />
        <Text style={bodyStyle}>Manual connection</Text>
      </TouchableOpacity>
      {showManual && (
        <Panel>
          <Text style={titleStyle}>Base URL and device token</Text>
          <TextInput
            value={manualBaseUrl}
            onChangeText={setManualBaseUrl}
            placeholder="http://100.x.y.z:47631"
            placeholderTextColor={companionColors.faint}
            autoCapitalize="none"
            style={inputStyle}
          />
          <TextInput
            value={manualToken}
            onChangeText={setManualToken}
            placeholder="Device token"
            placeholderTextColor={companionColors.faint}
            autoCapitalize="none"
            secureTextEntry
            style={inputStyle}
          />
          <ActionButton
            label="Save Manual Connection"
            variant="secondary"
            onPress={saveManual}
            disabled={!manualBaseUrl.trim() || !manualToken.trim()}
          />
        </Panel>
      )}

      {error && (!unavailable || temporary) && (
        <Panel tone="danger">
          <Text selectable style={{ color: companionColors.red, fontWeight: '600' }}>
            {error}
          </Text>
        </Panel>
      )}
    </ScrollView>
  );
}

const panelHeaderStyle = {
  flexDirection: 'row' as const,
  alignItems: 'flex-start' as const,
  gap: 12,
};
const iconBoxStyle = {
  alignItems: 'center' as const,
  justifyContent: 'center' as const,
  width: 38,
  height: 38,
  borderRadius: 10,
  backgroundColor: companionColors.accentSoft,
};
const scannerFrameStyle = {
  height: 320,
  overflow: 'hidden' as const,
  borderRadius: 8,
  borderWidth: 1,
  borderColor: companionColors.border,
};
const pairingStepsStyle = {
  gap: 8,
  borderWidth: 1,
  borderColor: companionColors.borderSubtle,
  borderRadius: 8,
  backgroundColor: companionColors.surfaceMuted,
  padding: 10,
};
const pairingStepStyle = {
  flexDirection: 'row' as const,
  alignItems: 'center' as const,
  gap: 9,
};
const pairingStepIndexStyle = {
  width: 22,
  height: 22,
  alignItems: 'center' as const,
  justifyContent: 'center' as const,
  borderRadius: 999,
  backgroundColor: companionColors.dark,
};
const pairingStepIndexTextStyle = {
  color: companionColors.onDark,
  fontSize: 12,
  fontWeight: '700' as const,
};
const pairingStepLabelStyle = {
  color: companionColors.muted,
  fontSize: 13,
  fontWeight: '700' as const,
  flex: 1,
};
const refreshLinkStyle = {
  minHeight: 44,
  flexDirection: 'row' as const,
  alignItems: 'center' as const,
  justifyContent: 'center' as const,
  gap: 8,
  paddingVertical: 8,
};
const hostRowStyle = {
  flexDirection: 'row' as const,
  alignItems: 'center' as const,
  gap: 8,
  borderRadius: 8,
  borderWidth: 1,
  borderColor: companionColors.borderSubtle,
  backgroundColor: companionColors.surface,
  padding: 10,
};
const activeHostRowStyle = {
  borderColor: companionColors.greenBorder,
  backgroundColor: companionColors.greenSoft,
};
const hostMainStyle = {
  flex: 1,
  flexDirection: 'row' as const,
  alignItems: 'center' as const,
  gap: 10,
};
const hostIconStyle = {
  alignItems: 'center' as const,
  justifyContent: 'center' as const,
  width: 34,
  height: 34,
  borderRadius: 9,
};
const accountDeviceRowStyle = {
  gap: 10,
  borderWidth: 1,
  borderColor: companionColors.borderSubtle,
  borderRadius: 8,
  backgroundColor: companionColors.surfaceMuted,
  padding: 10,
};
const forgetButtonStyle = {
  alignItems: 'center' as const,
  justifyContent: 'center' as const,
  width: 44,
  height: 44,
  borderRadius: 8,
  backgroundColor: companionColors.redSoft,
};

function hostLabel(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return 'Mezair host';
  }
}

function PairingStep({ index, label }: { index: string; label: string }) {
  return (
    <View style={pairingStepStyle}>
      <View style={pairingStepIndexStyle}>
        <Text style={pairingStepIndexTextStyle}>{index}</Text>
      </View>
      <Text style={pairingStepLabelStyle}>{label}</Text>
    </View>
  );
}
