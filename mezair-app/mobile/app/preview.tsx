import { useIsFocused } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import {
  AppState,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  Text,
  TextInput,
  View,
  type GestureResponderEvent,
} from 'react-native';
import { MaterialIcons } from '@react-native-vector-icons/material-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { companionColors as c, ActionButton } from '@/components/companion-ui';
import { useCompanion } from '@/contexts/companion-context';
import { requestPreview, type CompanionConnection } from '@/lib/mezair-api';
import type { PreviewFrame, PreviewInput, PreviewPoint } from '../../src/shared/companion-preview';

export default function Preview() {
  const { connection, overview, usingCachedOverview, hostStatus } = useCompanion();
  const workspace = overview?.activeWorkspace;
  const focused = useIsFocused();
  const [active, setActive] = useState(AppState.currentState === 'active');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setActive(s === 'active'));
    return () => sub.remove();
  }, []);
  if (!active || !focused) return <View style={{ flex: 1, backgroundColor: c.screen }} />;
  if (!connection || !workspace || usingCachedOverview || hostStatus !== 'connected')
    return (
      <Text style={{ padding: 24, color: c.ink }}>Connect to your Mac and choose a workspace.</Text>
    );
  return (
    <Mirror
      key={JSON.stringify([connection.id, connection.enrollmentId, workspace.id])}
      connection={connection}
      workspace={workspace.id}
      name={workspace.name}
    />
  );
}

function Mirror({
  connection,
  workspace,
  name,
}: {
  connection: CompanionConnection;
  workspace: string;
  name: string;
}) {
  const { bottom } = useSafeAreaInsets();
  const [frame, setFrame] = useState<PreviewFrame | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [paused, setPaused] = useState(false);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const gesture = useRef<{ point: PreviewPoint; target: string } | null>(null);
  const send = useRef<((target: string, input: PreviewInput) => void) | null>(null);
  useEffect(() => {
    if (paused) return;
    let timer: ReturnType<typeof setTimeout>;
    let busy = false;
    let version = 0;
    let revision: string | undefined;
    let unchanged = 0;
    let failures = 0;
    const controller = new AbortController();
    const run = async (action?: { target: string; input: PreviewInput }) => {
      const id = ++version;
      clearTimeout(timer);
      if (action) {
        busy = true;
        setSending(true);
      }
      let reading = false;
      try {
        if (action) {
          await requestPreview(connection, workspace, controller.signal, action);
          if (action.input.kind === 'text' && !controller.signal.aborted) setText('');
          await new Promise((r) => setTimeout(r, action.input.kind === 'reload' ? 350 : 100));
        }
        if (controller.signal.aborted) return;
        reading = true;
        const next = await requestPreview(
          connection,
          workspace,
          controller.signal,
          undefined,
          revision,
        );
        if (controller.signal.aborted || id !== version) return;
        if (!action) setSending(false);
        if (next) {
          revision = next.revision;
          setFrame(next);
        }
        failures = 0;
        unchanged = next || action ? 0 : unchanged + 1;
        setError('');
        const delay = next
          ? Math.max(550, next.jpeg.length / 80)
          : Math.min(4000, 550 * (1 + unchanged));
        timer = setTimeout(() => void run(), delay);
      } catch (e) {
        if (!controller.signal.aborted && id === version) {
          setError(e instanceof Error ? e.message : 'Preview unavailable.');
          setFrame(null);
          revision = undefined;
          // Reload can outlast the host's wait. Only retry reads, never a gesture.
          if (reading && ++failures <= 3) timer = setTimeout(() => void run(), 1000 * failures);
        }
      } finally {
        if (action && !controller.signal.aborted) {
          busy = false;
          setSending(false);
        }
      }
    };
    send.current = (target, input) => {
      if (!busy) void run({ target, input });
    };
    void run();
    return () => {
      controller.abort();
      clearTimeout(timer);
      send.current = null;
      gesture.current = null;
    };
  }, [connection, workspace, retry, paused]);
  const ratio = frame ? Math.min(size.width / frame.width, size.height / frame.height) : 0;
  const width = (frame?.width ?? 0) * ratio,
    height = (frame?.height ?? 0) * ratio;
  function point(e: GestureResponderEvent) {
    return {
      x: Math.min(1, Math.max(0, e.nativeEvent.locationX / width)),
      y: Math.min(1, Math.max(0, e.nativeEvent.locationY / height)),
    };
  }
  function submit(input: PreviewInput) {
    if (frame && !paused && !sending) send.current?.(frame.target, input);
  }
  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={90}
      style={{ flex: 1, backgroundColor: c.screen, paddingBottom: bottom + 8 }}
    >
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', padding: 12 }}>
        <View style={{ flex: 1 }}>
          <Text style={{ color: c.ink, fontWeight: '600', fontSize: 17 }} numberOfLines={1}>
            {name}
          </Text>
          <Text style={{ color: paused ? c.muted : c.green }}>
            {paused
              ? 'Paused'
              : frame
                ? (frame.mode === 'web' ? 'Web' : 'Simulator') +
                  ' · ' +
                  frame.width +
                  ' × ' +
                  frame.height
                : error
                  ? 'Unavailable'
                  : 'Connecting…'}
          </Text>
        </View>
        <Control
          label={paused ? 'Resume' : 'Pause'}
          icon={paused ? 'play-arrow' : 'pause'}
          onPress={() => setPaused(!paused)}
          disabled={!frame || sending}
        />
        <Control
          label="Reload on Mac"
          icon="refresh"
          onPress={() => submit({ kind: 'reload' })}
          disabled={!frame || paused || sending}
        />
      </View>
      <View
        onLayout={(e) => setSize(e.nativeEvent.layout)}
        style={{
          flex: 1,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: '#080a0d',
        }}
      >
        {frame && width > 0 ? (
          <View
            style={{ width, height }}
            onStartShouldSetResponder={() => !paused && !sending}
            onResponderGrant={(e) => {
              gesture.current = { point: point(e), target: frame.target };
            }}
            onResponderTerminate={() => {
              gesture.current = null;
            }}
            onResponderRelease={(e) => {
              const start = gesture.current;
              gesture.current = null;
              if (!start || start.target !== frame.target) return;
              const end = point(e);
              submit(
                Math.hypot((end.x - start.point.x) * width, (end.y - start.point.y) * height) < 6
                  ? { kind: 'tap', ...start.point }
                  : { kind: 'swipe', ...start.point, end },
              );
            }}
          >
            <View pointerEvents="none">
              <Image
                style={{ width, height }}
                resizeMode="stretch"
                source={{ uri: 'data:image/jpeg;base64,' + frame.jpeg }}
                fadeDuration={0}
              />
            </View>
          </View>
        ) : (
          <View style={{ padding: 24, gap: 16 }}>
            <Text style={{ color: c.onDark, textAlign: 'center' }}>
              {error || 'Waiting for the Mac preview…'}
            </Text>
            {!!error && (
              <>
                <Text style={{ color: c.darkMuted, textAlign: 'center' }}>
                  Open Web or Simulator in this workspace on your Mac. This device needs Control
                  access.
                </Text>
                <ActionButton
                  label="Try again"
                  onPress={() => {
                    setError('');
                    setRetry((n) => n + 1);
                  }}
                />
              </>
            )}
          </View>
        )}
      </View>
      {frame && (
        <View style={{ gap: 10, paddingHorizontal: 12, paddingTop: 12 }}>
          <Text style={{ color: c.muted, fontSize: 13 }}>
            {paused
              ? 'Resume to interact.'
              : frame.mode === 'web'
                ? 'Tap to click · Swipe to scroll'
                : 'Tap or swipe · Use the simulator keyboard'}
          </Text>
          {frame.mode === 'web' && (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <TextInput
                style={{
                  flex: 1,
                  padding: 12,
                  borderRadius: 22,
                  backgroundColor: c.surface,
                  color: c.ink,
                }}
                autoCorrect={false}
                autoCapitalize="none"
                placeholder="Type into focused field"
                placeholderTextColor={c.subtle}
                maxLength={1000}
                value={text}
                onChangeText={setText}
                editable={!paused && !sending}
              />
              <Control
                label="Backspace"
                icon="backspace"
                onPress={() => submit({ kind: 'backspace' })}
                disabled={paused || sending}
              />
              <Control
                label={text ? 'Insert text' : 'Enter'}
                icon={text ? 'arrow-upward' : 'keyboard-return'}
                onPress={() => {
                  submit(text ? { kind: 'text', text } : { kind: 'enter' });
                }}
                disabled={paused || sending}
              />
            </View>
          )}
        </View>
      )}
    </KeyboardAvoidingView>
  );
}

function Control({
  label,
  icon,
  onPress,
  disabled,
}: {
  label: string;
  icon: React.ComponentProps<typeof MaterialIcons>['name'];
  onPress: () => void;
  disabled: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        padding: 11,
        borderRadius: 22,
        backgroundColor: pressed ? c.surfaceMuted : c.surface,
        opacity: disabled ? 0.4 : 1,
      })}
    >
      <MaterialIcons name={icon} size={22} color={c.ink} />
    </Pressable>
  );
}
