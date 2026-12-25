import { useEffect, useState } from 'react';
import { Linking, Switch, Text, TextInput, View } from 'react-native';
import { useIsFocused } from 'expo-router';
import { useCompanion } from '@/contexts/companion-context';
import { driveBridge, driveSetup, enableDrive } from '@/lib/drive-mode-bridge';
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
  const [pinned, setPinned] = useState(false);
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
        setPinned(ready && !setup.workspaceIds);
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
      if (connection && available && (!notes || workspace)) {
        await enableDrive(
          connection,
          workspaces.map((w) => w.id),
          notes && workspace ? { workspaceId: workspace.id, alias: alias.trim() } : undefined,
          workspaces.map(({ id, name }) => ({ id, name })),
        );
        setEnabled(true);
        setPinned(false);
        setMessage('Saved CarPlay settings.');
      }
    } catch (error) {
      setMessage(
        error instanceof Error &&
          /^(Allow |Drive Mode needs|On-device |This host allows)/.test(error.message)
          ? error.message
          : 'Check your connection and make sure your Mac is running Mezair 0.8.15 or later.',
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
      <Text style={bodyStyle}>
        Choose Continue conversation to pick a thread. Or tap Conductor or a workspace to start
        listening, then say “Resume thread Website review.” A workspace searches only its own
        threads. Say “review approvals” to hear a request and “stop” to end voice chat.
      </Text>
      <Text style={subtleStyle}>
        Your iPhone recognises English speech locally. Your Mac’s configured model receives the
        transcript and relevant activity. Anyone in the car can hear replies, send tasks and confirm
        approvals. CarPlay can use this connection while locked after the first unlock.
      </Text>
      {!available && <Text style={subtleStyle}>Connect to a Mac with at least one workspace.</Text>}
      {enabled && (
        <ActionButton
          label={trying ? 'Stop sample' : 'Try a voice update'}
          variant="secondary"
          onPress={() => (trying ? driveBridge?.stopSample() : void sample())}
        />
      )}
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
      <ActionButton
        label={
          busy
            ? 'Updating…'
            : pinned
              ? 'Include Conductor and all workspaces'
              : enabled
                ? 'Save note preferences'
                : 'Check speech permissions'
        }
        variant={enabled ? 'secondary' : 'primary'}
        disabled={busy || !available || (notes && !workspace) || choosing}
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
