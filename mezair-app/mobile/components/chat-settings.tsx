import { MaterialIcons } from '@react-native-vector-icons/material-icons';
import * as Haptics from 'expo-haptics';
import { useState, type ReactNode } from 'react';
import {
  Keyboard,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { getCodexModelOption, resolveCodexReasoningEffort } from '../../src/shared/codex-models';
import type { AgentProvider, MobileProviderOption } from '../../src/shared/types';
import { useCompanion } from '@/contexts/companion-context';
import {
  chooseProvider,
  effectiveProvider,
  selectedModel,
  type ChatSettings,
} from '@/lib/chat-options';
import { companionColors as colors, inputStyle } from './companion-ui';

const SEARCH_FROM = 10;

const effortLabel = (effort: string) =>
  effort === 'xhigh' ? 'Extra high' : effort.charAt(0).toUpperCase() + effort.slice(1);

/** Agent, model, mode and reasoning. Without a provider list it offers what older hosts accept. */
export function ChatSettingsPicker({
  value,
  onChange,
  providers,
  defaultProvider,
  providerLock,
  currentModel,
  prominent = false,
  compact = false,
}: {
  value: ChatSettings;
  onChange: (value: ChatSettings) => void;
  providers?: MobileProviderOption[];
  /** The thread's provider, or the host default for a new task. */
  defaultProvider?: AgentProvider;
  /** Why the agent cannot be changed right now. */
  providerLock?: string;
  /** The model this thread already runs on. A new task has none and follows the default. */
  currentModel?: string;
  prominent?: boolean;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const insets = useSafeAreaInsets();
  const provider = effectiveProvider(value, providers, defaultProvider);
  const legacy = !providers;
  const { refreshProviders, hostStatus } = useCompanion();
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await refreshProviders();
    } finally {
      setRefreshing(false);
    }
  };
  const catalogue = provider?.available ? provider.models : [];
  // The host may be running a model its catalogue does not list. Show it rather than "Default".
  const models =
    currentModel && provider?.available && !catalogue.some(({ id }) => id === currentModel)
      ? [{ id: currentModel, label: currentModel }, ...catalogue]
      : catalogue;
  const modelId = selectedModel(value, provider) ?? currentModel;
  const model = models.find((option) => option.id === modelId);
  const defaultModel = models.find((option) => option.id === provider?.defaultModel);
  const modelLabel = model?.label ?? 'Default model';
  const efforts =
    provider?.available && provider.reasoningEfforts.length
      ? (getCodexModelOption(modelId ?? provider.defaultModel)?.supportedReasoningEfforts ??
        provider.reasoningEfforts)
      : [];
  const mode = value.collaborationMode === 'plan' ? 'Plan' : 'Build';
  const agentLabel = legacy ? 'Computer default' : (provider?.label ?? 'Choose agent');
  const summary = [
    prominent ? null : mode,
    efforts.length ? `${effortLabel(value.reasoningEffort)} reasoning` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const needle = query.trim().toLowerCase();
  const visibleModels = [...(currentModel ? [] : [{ id: '', label: 'Default' }]), ...models].filter(
    (option) => !needle || option.label.toLowerCase().includes(needle),
  );

  const close = () => {
    setOpen(false);
    setQuery('');
  };
  const update = (next: ChatSettings) => {
    void Haptics.selectionAsync();
    onChange(next);
  };

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={['Agent and model: ' + agentLabel, modelLabel, summary]
          .filter(Boolean)
          .join(', ')}
        onPress={() => {
          Keyboard.dismiss();
          setOpen(true);
          void refresh();
        }}
        style={({ pressed }) => [
          styles.trigger,
          prominent && styles.prominent,
          compact && { width: 44, justifyContent: 'center', flexShrink: 0 },
          pressed && { opacity: 0.7 },
        ]}
      >
        {compact ? (
          <MaterialIcons
            name="tune"
            size={21}
            color={value.collaborationMode === 'plan' ? colors.accentInk : colors.subtle}
          />
        ) : (
          <>
            <View style={{ flexShrink: 1, flexGrow: prominent ? 1 : 0 }}>
              <Text numberOfLines={1} style={styles.triggerTitle}>
                {agentLabel} · {modelLabel}
              </Text>
              {summary !== '' && (
                <Text numberOfLines={1} style={styles.triggerDetail}>
                  {summary}
                </Text>
              )}
            </View>
            <MaterialIcons name="expand-more" size={18} color={colors.subtle} />
          </>
        )}
      </Pressable>
      <Modal
        visible={open}
        animationType="slide"
        onRequestClose={close}
        presentationStyle="pageSheet"
      >
        <View
          style={{
            flex: 1,
            backgroundColor: colors.screen,
            paddingTop: process.env.EXPO_OS === 'ios' ? 12 : insets.top,
          }}
        >
          <View style={styles.sheetHeader}>
            <Text accessibilityRole="header" style={styles.sheetTitle}>
              Agent and model
            </Text>
            <Pressable accessibilityRole="button" onPress={close} style={styles.done}>
              <Text style={{ color: colors.blue, fontSize: 16, fontWeight: '600' }}>Done</Text>
            </Pressable>
          </View>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            contentContainerStyle={{ padding: 20, gap: 24, paddingBottom: insets.bottom + 20 }}
          >
            <Pressable
              accessibilityRole="button"
              disabled={refreshing}
              onPress={() => void refresh()}
            >
              <Text style={{ color: colors.blue }}>
                {refreshing ? 'Checking agents and models…' : 'Refresh agents and models'}
              </Text>
            </Pressable>
            {hostStatus === 'unreachable' && (
              <Text style={styles.note}>
                Couldn’t reach your computer. Agent availability may be out of date.
              </Text>
            )}
            {legacy ? (
              !refreshing &&
              hostStatus === 'connected' && (
                <Text style={styles.note}>
                  This computer uses its default agent and model. Update Mezair Desktop to 0.8.10 or
                  later, then refresh to choose another agent.
                </Text>
              )
            ) : (
              <Group title="Agent" note={providerLock}>
                {providers.length === 0 && (
                  <Text style={[styles.note, { padding: 14 }]}>
                    Turn on an agent in Settings on your computer.
                  </Text>
                )}
                {providers.map((option) => {
                  const checked = option.id === provider?.id;
                  const disabled = !option.available || (Boolean(providerLock) && !checked);
                  return (
                    <Option
                      key={option.id}
                      label={option.label}
                      detail={option.available ? undefined : option.unavailableReason}
                      checked={checked}
                      disabled={disabled}
                      onPress={() => {
                        setQuery('');
                        update(chooseProvider({ ...value, provider: provider?.id }, option.id));
                      }}
                    />
                  );
                })}
              </Group>
            )}
            {/* A new task shows the mode on the form itself. */}
            {!prominent && (
              <Choices
                title="Mode"
                choices={['Plan', 'Build']}
                selected={mode}
                select={(choice) =>
                  update({ ...value, collaborationMode: choice === 'Plan' ? 'plan' : 'default' })
                }
                note={
                  mode === 'Plan'
                    ? 'The agent explores and proposes a plan. It does not change files.'
                    : 'The agent can change files, within the access set on your computer.'
                }
              />
            )}
            {efforts.length > 0 && (
              <Choices
                title="Reasoning"
                choices={efforts}
                selected={value.reasoningEffort}
                labelFor={effortLabel}
                select={(reasoningEffort) => update({ ...value, reasoningEffort })}
              />
            )}
            {provider?.available && (
              <Group title="Model">
                {models.length > SEARCH_FROM && (
                  <TextInput
                    accessibilityLabel="Search models"
                    value={query}
                    onChangeText={setQuery}
                    placeholder="Search models"
                    placeholderTextColor={colors.faint}
                    autoCapitalize="none"
                    autoCorrect={false}
                    style={[inputStyle, { margin: 10 }]}
                  />
                )}
                {visibleModels.map((option) => (
                  <Option
                    key={option.id}
                    label={option.label}
                    detail={option.id ? undefined : defaultModel?.label}
                    checked={(modelId ?? '') === option.id}
                    onPress={() =>
                      update({
                        ...value,
                        provider: provider.id,
                        model: option.id || undefined,
                        reasoningEffort: efforts.length
                          ? resolveCodexReasoningEffort(option.id, value.reasoningEffort)
                          : value.reasoningEffort,
                      })
                    }
                  />
                ))}
                {visibleModels.length === 0 && (
                  <Text style={[styles.note, { padding: 14 }]}>No models match.</Text>
                )}
              </Group>
            )}
          </ScrollView>
        </View>
      </Modal>
    </>
  );
}

function Group({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <View style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={styles.heading}>
        {title}
      </Text>
      {note && <Text style={styles.note}>{note}</Text>}
      <View style={styles.group}>{children}</View>
    </View>
  );
}

function Option({
  label,
  detail,
  checked,
  disabled = false,
  onPress,
}: {
  label: string;
  detail?: string;
  checked: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.option, pressed && { backgroundColor: colors.surfaceMuted }]}
    >
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[styles.optionLabel, disabled && { color: colors.faint }]}>{label}</Text>
        {detail && <Text style={styles.optionDetail}>{detail}</Text>}
      </View>
      {checked && <MaterialIcons name="check" size={22} color={colors.blue} />}
    </Pressable>
  );
}

export function Choices<T extends string>({
  title,
  choices,
  selected,
  select,
  labelFor,
  note,
}: {
  title: string;
  choices: T[];
  selected: T;
  select: (choice: T) => void;
  labelFor?: (choice: T) => string;
  note?: string;
}) {
  return (
    <View style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={styles.heading}>
        {title}
      </Text>
      <View accessibilityRole="radiogroup" style={styles.choices}>
        {choices.map((choice) => (
          <Pressable
            key={choice}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected === choice }}
            onPress={() => select(choice)}
            style={[
              styles.choice,
              { backgroundColor: selected === choice ? colors.blueSoft : colors.surface },
            ]}
          >
            <Text
              style={{
                color: selected === choice ? colors.blue : colors.muted,
                fontSize: 15,
                fontWeight: '600',
              }}
            >
              {labelFor?.(choice) ?? choice}
            </Text>
          </Pressable>
        ))}
      </View>
      {note && <Text style={styles.note}>{note}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  trigger: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44, flexShrink: 1 },
  prominent: {
    minHeight: 58,
    paddingHorizontal: 14,
    borderRadius: 14,
    borderCurve: 'continuous',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  triggerTitle: { color: colors.ink, fontSize: 14, fontWeight: '600' },
  triggerDetail: { color: colors.subtle, fontSize: 12 },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
  },
  sheetTitle: { fontSize: 20, fontWeight: '700', color: colors.ink },
  done: { minHeight: 44, justifyContent: 'center' },
  heading: { color: colors.muted, fontSize: 15, fontWeight: '600' },
  note: { color: colors.subtle, fontSize: 13, lineHeight: 18 },
  group: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  option: {
    minHeight: 48,
    paddingHorizontal: 14,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle,
  },
  optionLabel: { fontSize: 16, color: colors.ink },
  optionDetail: { fontSize: 13, lineHeight: 18, color: colors.subtle },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  choice: {
    minHeight: 44,
    paddingHorizontal: 16,
    justifyContent: 'center',
    borderRadius: 12,
    borderCurve: 'continuous',
  },
});
