import { useEffect, useState } from 'react';
import { Linking, Switch, Text, TextInput, View } from 'react-native';
import { useIsFocused } from 'expo-router';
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
  const { connection, overview, usingCachedOverview, error, hostStatus } = useCompanion();
  const [noteId, setNoteId] = useState<string>();
  const [legacy, setLegacy] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [alias, setAlias] = useState('');
  const [notes, setNotes] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [trying, setTrying] = useState(false);
  const [message, setMessage] = useState('');
  const workspaces = overview?.workspaces ?? [];
  const rosterKey = JSON.stringify(workspaces.map((w) => w.id).sort());
  const workspace = workspaces.find((w) => w.id === noteId);
  const available =
    hostStatus === 'connected' && !!workspaces.length && !usingCachedOverview && !error;
  const focused = useIsFocused();
  useEffect(() => {
    if (!focused) return;
    let current = true;
    void driveSetup()
      .then((setup) => {
        if (!current) return;
        setMessage('');
        const ready = !!setup && setup.connection.id === connection?.id;
        setEnabled(ready);
        setLegacy(ready && !setup.workspaceIds);
        setNoteId(ready ? setup.workspaceId : undefined);
        setChoosing(false);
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
  }, [connection, focused, rosterKey]);
  const setup = async () => {
    setBusy(true);
    setMessage('');
    try {
      if (enabled) {
        await disableDrive();
        setNotes(false);
        setAlias('');
        setNoteId(undefined);
        setLegacy(false);
        setEnabled(false);
      } else if (connection && available && (!notes || workspace)) {
        await enableDrive(
          connection,
          workspaces.map((w) => w.id),
          notes && workspace ? { workspaceId: workspace.id, alias: alias.trim() } : undefined,
        );
        setEnabled(true);
      }
    } catch (error) {
      setMessage(
        error instanceof Error &&
          /^(Allow |Drive Mode needs|On-device |This host allows)/.test(error.message)
          ? error.message
          : 'Check your connection and make sure your Mac is running Mezair 0.8.6 or later.',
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
  if (!driveBridge || !connection || (!enabled && hostStatus === 'unreachable')) return null;
  return (
    <Panel>
      <Text style={titleStyle}>CarPlay Drive Mode</Text>
      {enabled ? (
        <>
          <Text style={bodyStyle}>
            {legacy ? (workspace?.name ?? 'One workspace') : 'All workspaces'} ·{' '}
            {notes && workspace ? `Notes to ${workspace.name}` : 'Status only'}
          </Text>
          {legacy && (
            <Text style={subtleStyle}>
              Turn Drive Mode off and back on to include all workspaces.
            </Text>
          )}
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
            Hear counts across all workspaces on this Mac. Switching workspaces on your phone won’t
            interrupt Drive Mode.
          </Text>
          {!available && (
            <Text style={subtleStyle}>
              Connect to a Mac with at least one workspace to get started.
            </Text>
          )}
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
              onValueChange={(value) => {
                setNotes(value);
                setChoosing(false);
                setAlias('');
                setNoteId(value && workspaces.length === 1 ? workspaces[0].id : undefined);
              }}
            />
          </View>
          {notes && (
            <>
              <Text style={subtleStyle}>
                Choose where to save notes. Passengers can hear and confirm drafts.
              </Text>
              <ActionButton
                label={
                  choosing
                    ? 'Close list'
                    : workspace
                      ? `Save notes to ${workspace.name}`
                      : 'Choose where to save notes'
                }
                variant="secondary"
                disabled={busy}
                onPress={() => setChoosing(!choosing)}
              />
              {choosing &&
                workspaces.map((w) => (
                  <ActionButton
                    key={w.id}
                    label={w.name}
                    variant={w.id === noteId ? 'success' : 'secondary'}
                    onPress={() => {
                      if (noteId !== w.id) setAlias('');
                      setNoteId(w.id);
                      setChoosing(false);
                    }}
                  />
                ))}
              <TextInput
                style={inputStyle}
                value={alias}
                maxLength={24}
                editable={!busy}
                accessibilityLabel="Spoken workspace name"
                placeholder="Spoken name (optional)"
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
        disabled={busy || (!enabled && (!available || (notes && !workspace) || choosing))}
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
