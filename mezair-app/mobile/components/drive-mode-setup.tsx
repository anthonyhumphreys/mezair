import { useCallback, useState } from 'react';
import { Linking, Switch, Text, TextInput, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useCompanion } from '@/contexts/companion-context';
import { disableDrive, driveBridge, driveSetup, enableDrive } from '@/lib/drive-mode-bridge';
import {
  ActionButton,
  Panel,
  bodyStyle,
  companionColors,
  inputStyle,
  subtleStyle,
  titleStyle,
} from './companion-ui';

export function DriveModeSetup() {
  const { connection, overview, selectedWorkspaceId, selectWorkspace, usingCachedOverview } =
    useCompanion();
  const [alias, setAlias] = useState('');
  const [notes, setNotes] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [trying, setTrying] = useState(false);
  const [message, setMessage] = useState('');
  const workspace = overview?.workspaces.find((w) => w.id === selectedWorkspaceId);
  const refresh = useCallback(() => {
    let current = true;
    void driveSetup()
      .then((setup) => {
        if (!current) return;
        setMessage('');
        const ready =
          !!setup &&
          setup.connection.id === connection?.id &&
          setup.workspaceId === selectedWorkspaceId;
        setEnabled(ready);
        setAlias(ready ? setup.alias : '');
        setNotes(ready && setup.notes);
      })
      .catch(() => {
        if (current) setEnabled(false);
      });
    return () => {
      current = false;
      driveBridge?.stopSample();
    };
  }, [connection, selectedWorkspaceId]);
  useFocusEffect(refresh);
  const setup = async () => {
    setBusy(true);
    setMessage('');
    try {
      if (enabled) {
        await disableDrive();
        setNotes(false);
        setAlias('');
        setEnabled(false);
      } else if (connection && workspace) {
        await enableDrive(connection, workspace.id, alias.trim(), notes);
        setEnabled(true);
      }
    } catch (error) {
      setMessage(
        error instanceof Error &&
          /^(Allow |Drive Mode needs|On-device |This host allows)/.test(error.message)
          ? error.message
          : 'Couldn’t connect. Check the workspace and update Mezair on your Mac.',
      );
    } finally {
      setBusy(false);
    }
  };
  const sample = async () => {
    setTrying(true);
    setMessage('');
    try {
      if (!(await driveBridge?.sample()))
        setMessage('Disconnect CarPlay and check speech permissions before trying a sample.');
    } catch {
      setMessage('Speech is unavailable on this iPhone.');
    } finally {
      setTrying(false);
    }
  };
  if (!driveBridge || !connection) return null;
  return (
    <Panel>
      <Text style={titleStyle}>CarPlay Drive Mode</Text>
      {enabled ? (
        <>
          <Text style={bodyStyle}>
            {workspace?.name} · {notes ? 'Status and confirmed notes' : 'Status only'}
          </Text>
          <Text style={subtleStyle}>
            {trying
              ? 'Ask “What needs my attention?” after the cue. Say “stop” to finish.'
              : 'Try a spoken update while parked. The sample can’t save notes.'}
          </Text>
          <ActionButton
            label={trying ? 'Stop sample' : 'Try a voice update'}
            variant="secondary"
            onPress={() => (trying ? driveBridge?.stopSample() : void sample())}
          />
        </>
      ) : (
        <>
          <Text style={bodyStyle}>
            Set up while parked. Choose a workspace on the active Mac. Changing your selection turns
            Drive Mode off.
          </Text>
          {overview?.workspaces.map((w) => (
            <ActionButton
              key={w.id}
              label={(w.id === selectedWorkspaceId ? '✓ ' : '') + w.name}
              variant={w.id === selectedWorkspaceId ? 'success' : 'secondary'}
              disabled={busy || w.id === selectedWorkspaceId}
              onPress={() => void selectWorkspace(w.id)}
            />
          ))}
          <Text style={subtleStyle}>
            English speech stays on this iPhone. Anyone in the car can ask for counts. Enabling
            Drive Mode lets Mezair use{' '}
            {connection.authMode === 'account' ? 'your account session' : 'this pairing'} while
            locked after the first unlock.
          </Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <Text style={[bodyStyle, { flex: 1 }]}>Allow confirmed notes</Text>
            <Switch
              accessibilityLabel="Allow confirmed notes"
              value={notes}
              disabled={busy}
              onValueChange={setNotes}
            />
          </View>
          {notes && (
            <>
              <Text style={subtleStyle}>
                Passengers could hear and confirm drafts. Only confirmed text is sent to Workspace
                Notes. Give this workspace a short spoken name if you want.
              </Text>
              <TextInput
                style={inputStyle}
                value={alias}
                maxLength={24}
                editable={!busy}
                accessibilityLabel="Spoken workspace name"
                placeholder="Workspace"
                placeholderTextColor={companionColors.subtle}
                onChangeText={(text) => setAlias(text.replace(/[^a-zA-Z0-9 '-]/g, ''))}
              />
            </>
          )}
        </>
      )}
      <ActionButton
        label={busy ? 'Updating…' : enabled ? 'Turn off Drive Mode' : 'Enable Drive Mode'}
        variant={enabled ? 'secondary' : 'primary'}
        disabled={busy || (!enabled && (!workspace || usingCachedOverview))}
        onPress={() => void setup()}
      />
      {message ? (
        <Text accessibilityRole="alert" style={bodyStyle}>
          {message}
        </Text>
      ) : null}
      {message.startsWith('Allow ') && (
        <ActionButton
          label="Open Settings"
          variant="secondary"
          onPress={() => void Linking.openSettings()}
        />
      )}
    </Panel>
  );
}
