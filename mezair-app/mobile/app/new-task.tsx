import { MaterialIcons } from '@react-native-vector-icons/material-icons';
import * as Haptics from 'expo-haptics';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { PasteImage } from '@/components/paste-image';
import { MAX_ATTACHMENT_COUNT } from '@/lib/pasted-image';
import { ChatSettingsPicker, Choices } from '@/components/chat-settings';
import {
  ActionButton,
  companionColors as colors,
  inputStyle,
  screenStyle,
} from '@/components/companion-ui';
import { useCompanion } from '@/contexts/companion-context';
import {
  chatRequestOptions,
  effectiveProvider,
  requiresBuild,
  selectedRepoIds,
  settingsForStart,
} from '@/lib/chat-options';
import { clearNewTaskDraft, loadNewTaskDraft, saveNewTaskDraft } from '@/lib/new-task-draft';
import { WorkspaceTrustCancelled } from '@/lib/workspace-trust';
import { threadHref } from '@/lib/routes';
import { needsWorkspaceSelection } from '@/lib/workspace-selection';

export default function NewTaskScreen() {
  const params = useLocalSearchParams<{ workspaceId?: string }>();
  const { overview, startWorkflow, selectWorkspace, selectedWorkspaceId } = useCompanion();
  const inputRef = useRef<TextInput>(null);
  const [draft, setDraft] = useState(() => loadNewTaskDraft().text);
  const [images, setImages] = useState(() => loadNewTaskDraft().images);
  const [settings, setSettings] = useState(() => loadNewTaskDraft().settings);
  const [chosenWorkspaceId, setChosenWorkspaceId] = useState(params.workspaceId);
  const [reposOff, setReposOff] = useState<{ workspaceId?: string; ids: string[] }>({ ids: [] });
  const [pasting, setPasting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    saveNewTaskDraft({ text: draft, images, settings });
  }, [draft, images, settings]);

  // Focusing during the opening transition scrolls the field under its header.
  useEffect(() => {
    const timer = setTimeout(() => inputRef.current?.focus(), 450);
    return () => clearTimeout(timer);
  }, []);

  const routeWorkspaceId = params.workspaceId;
  const needsRouteWorkspace = Boolean(
    routeWorkspaceId && overview && overview.activeWorkspace?.id !== routeWorkspaceId,
  );
  useEffect(() => {
    if (routeWorkspaceId && needsRouteWorkspace) void selectWorkspace(routeWorkspaceId);
    // Only when the form opens: after that, the chips choose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeWorkspaceId]);

  const workspaces = overview?.workspaces ?? [];
  const workspaceId = chosenWorkspaceId ?? overview?.activeWorkspace?.id;
  // The host lists repositories only for the selected workspace.
  const detail =
    overview?.activeWorkspace?.id === workspaceId ? overview?.activeWorkspace : undefined;
  const repos = detail?.repos ?? [];
  const repoIds = selectedRepoIds(repos, workspaceId, reposOff);
  const provider = effectiveProvider(settings, overview?.providers, overview?.defaultProvider);
  const buildOnly = requiresBuild(provider?.id);
  const blocked = !workspaceId
    ? 'Choose a workspace.'
    : detail && repos.length === 0
      ? 'Add a repository to this workspace on your computer.'
      : detail && repoIds.length === 0
        ? 'Choose at least one repository.'
        : provider?.id === 'muse' && repoIds.length !== 1
          ? 'Select one repository for Muse Code.'
          : buildOnly && settings.collaborationMode === 'plan'
            ? 'Choose Build or select an agent that supports Plan.'
            : overview?.providers && !provider
              ? 'Choose an agent.'
              : provider && !provider.available
                ? `${provider.label} is not ready. ${provider.unavailableReason ?? ''}`
                : null;

  const chooseWorkspace = (id: string) => {
    void Haptics.selectionAsync();
    setChosenWorkspaceId(id);
    if (needsWorkspaceSelection(id, overview?.activeWorkspace?.id, selectedWorkspaceId))
      void selectWorkspace(id);
  };

  const submit = async () => {
    const message =
      draft.trim() ||
      (images.length ? (images.length === 1 ? 'Review this image.' : 'Review these images.') : '');
    if (!message || !workspaceId || !detail || blocked || submitting || pasting) return;
    setSubmitting(true);
    setError(null);
    try {
      const options = chatRequestOptions(settings, provider);
      const result = await startWorkflow({
        message,
        attachments: images,
        workspaceId,
        repoIds,
        ...options,
      });
      setDraft('');
      setSettings({ collaborationMode: 'default' });
      setImages([]);
      clearNewTaskDraft();
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      router.replace(
        threadHref(result.thread.id, { ...options, collaborationMode: settings.collaborationMode }),
      );
    } catch (err) {
      setSubmitting(false);
      if (err instanceof WorkspaceTrustCancelled) return;
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      setError(err instanceof Error ? err.message : 'Could not start this task. Try again.');
    }
  };

  return (
    <ScrollView
      style={screenStyle}
      automaticallyAdjustKeyboardInsets
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      contentContainerStyle={{ padding: 16, gap: 20, paddingBottom: 34 }}
    >
      <Stack.Screen
        options={{
          headerLeft: () => (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close"
              hitSlop={10}
              onPress={() => router.back()}
              style={{ paddingHorizontal: 6 }}
            >
              <MaterialIcons name="close" size={22} color={colors.ink} />
            </Pressable>
          ),
        }}
      />
      <View style={{ gap: 8 }}>
        <View
          style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}
        >
          <Text style={labelStyle}>What should Mezair do?</Text>
          {!submitting && !pasting && images.length < MAX_ATTACHMENT_COUNT && (
            <PasteImage
              onPendingChange={setPasting}
              onError={setError}
              onImage={(image) => {
                setError(null);
                setImages((current) => [...current, image].slice(0, MAX_ATTACHMENT_COUNT));
              }}
            />
          )}
        </View>
        {images.length > 0 && (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {images.map((image, i) => (
              <Pressable
                key={image.id}
                disabled={submitting}
                accessibilityRole="button"
                accessibilityLabel={`Remove image ${i + 1}`}
                onPress={() =>
                  setImages((current) => current.filter((item) => item.id !== image.id))
                }
              >
                <Image
                  source={{ uri: image.dataUrl }}
                  style={{ width: 60, height: 60, borderRadius: 8 }}
                />
                <MaterialIcons
                  name="cancel"
                  size={20}
                  color={colors.ink}
                  style={{
                    position: 'absolute',
                    right: 0,
                    top: 0,
                    backgroundColor: colors.surface,
                    borderRadius: 10,
                  }}
                />
              </Pressable>
            ))}
          </View>
        )}
        <TextInput
          ref={inputRef}
          accessibilityLabel="Task instructions"
          value={draft}
          onChangeText={setDraft}
          placeholder="Review the failing build and fix the root cause"
          placeholderTextColor={colors.faint}
          multiline
          style={[
            inputStyle,
            {
              minHeight: 112,
              maxHeight: 220,
              borderRadius: 14,
              textAlignVertical: 'top',
              fontSize: 16,
              lineHeight: 23,
            },
          ]}
        />
        {!draft.trim() && !images.length && (overview?.quickActions.length ?? 0) > 0 && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ gap: 8 }}
          >
            {overview?.quickActions.map((action) => (
              <Chip key={action.id} label={action.title} onPress={() => setDraft(action.prompt)} />
            ))}
          </ScrollView>
        )}
      </View>

      <View style={{ gap: 8 }}>
        <Text style={labelStyle}>Workspace</Text>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ gap: 8 }}
        >
          {workspaces.map((workspace) => (
            <Chip
              key={workspace.id}
              role="radio"
              label={workspace.name}
              selected={workspace.id === workspaceId}
              onPress={() => chooseWorkspace(workspace.id)}
            />
          ))}
        </ScrollView>
      </View>

      {workspaceId && (repos.length !== 1 || repoIds.length === 0 || !detail) && (
        <View style={{ gap: 8 }}>
          <Text style={labelStyle}>
            {provider?.id === 'muse' ? 'Choose one repository' : 'Repositories'}
          </Text>
          {!detail ? (
            <ActivityIndicator color={colors.subtle} style={{ alignSelf: 'flex-start' }} />
          ) : (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {repos.map((repo) => {
                const single = provider?.id === 'muse';
                const selected = (!single || repoIds.length === 1) && repoIds.includes(repo.id);
                return (
                  <Chip
                    key={repo.id}
                    role={single ? 'radio' : 'checkbox'}
                    label={repo.name}
                    selected={selected}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      const kept = single
                        ? [repo.id]
                        : selected
                          ? repoIds.filter((id) => id !== repo.id)
                          : [...repoIds, repo.id];
                      setReposOff({
                        workspaceId,
                        ids: repos.map((item) => item.id).filter((id) => !kept.includes(id)),
                      });
                    }}
                  />
                );
              })}
            </View>
          )}
        </View>
      )}

      <View style={{ gap: 8 }}>
        <Text style={labelStyle}>Agent</Text>
        <ChatSettingsPicker
          prominent
          value={settingsForStart(settings, provider)}
          onChange={setSettings}
          providers={overview?.providers}
          defaultProvider={overview?.defaultProvider}
        />
      </View>

      <Choices
        title="Mode"
        choices={buildOnly ? ['Build'] : ['Build', 'Plan']}
        selected={settings.collaborationMode === 'plan' ? 'Plan' : 'Build'}
        select={(choice) =>
          setSettings((current) => ({
            ...current,
            collaborationMode: choice === 'Plan' ? 'plan' : 'default',
          }))
        }
        note={
          buildOnly
            ? 'This agent can edit files. Review tool requests individually.'
            : settings.collaborationMode === 'plan'
              ? 'Proposes a plan first. No files change.'
              : 'Starts making changes straight away.'
        }
      />

      {(error || (blocked && (draft.trim() || images.length > 0))) && (
        <Text
          accessibilityLiveRegion="polite"
          selectable
          style={{ color: colors.red, fontSize: 14, lineHeight: 20 }}
        >
          {error ?? blocked}
        </Text>
      )}
      <ActionButton
        label={submitting ? 'Starting…' : `Start${provider ? ` with ${provider.label}` : ' task'}`}
        disabled={
          submitting ||
          pasting ||
          (!draft.trim() && images.length === 0) ||
          !detail ||
          Boolean(blocked)
        }
        onPress={() => void submit()}
        style={{
          minHeight: 52,
          borderRadius: 14,
          backgroundColor: colors.accent,
          borderColor: colors.accent,
        }}
        textStyle={{ color: '#33200a' }}
      />
    </ScrollView>
  );
}

function Chip({
  label,
  selected = false,
  role = 'button',
  onPress,
}: {
  label: string;
  selected?: boolean;
  role?: 'button' | 'radio' | 'checkbox';
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityState={role === 'button' ? undefined : { checked: selected }}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 44,
        paddingHorizontal: 14,
        borderRadius: 12,
        borderCurve: 'continuous',
        justifyContent: 'center',
        opacity: pressed ? 0.7 : 1,
        backgroundColor: selected ? colors.accentSoft : colors.surface,
        borderWidth: 1,
        borderColor: selected ? colors.accent : colors.borderSubtle,
      })}
    >
      <Text style={{ color: selected ? colors.accentInk : colors.muted, fontWeight: '600' }}>
        {label}
      </Text>
    </Pressable>
  );
}

const labelStyle = { color: colors.muted, fontSize: 15, fontWeight: '600' as const };
