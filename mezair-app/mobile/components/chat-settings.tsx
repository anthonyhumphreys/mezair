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
import type { AgentProvider, MobileProviderOption } from '../../src/shared/types';
import { useCompanion } from '@/contexts/companion-context';
import {
  chatReasoning,
  chooseProvider,
  effectiveProvider,
  missingAntigravityModel,
  requiresBuild,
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
  const [expanded, setExpanded] = useState<'agent' | 'model' | null>(null);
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
  const models = provider?.available ? provider.models : [];
  const explicit = selectedModel(value, provider);
  const missing = missingAntigravityModel(value, provider);
  const modelId = explicit ?? missing ?? currentModel ?? provider?.defaultModel;
  const model = models.find((option) => option.id === modelId);
  const modelLabel = model?.label ?? (modelId || 'Computer default');
  const { efforts, selected } = chatReasoning(value, provider);
  const buildOnly = requiresBuild(provider?.id);
  const mode = value.collaborationMode === 'plan' ? 'Plan' : 'Build';
  const agentLabel = legacy ? 'Computer default' : (provider?.label ?? 'Choose agent');
  const summary = [prominent ? null : mode, selected ? `${effortLabel(selected)} reasoning` : null]
    .filter(Boolean)
    .join(' · ');
  const needle = query.trim().toLowerCase();
  const visibleModels = models.filter(
    (option) =>
      !needle || [option.label, option.id].some((text) => text.toLowerCase().includes(needle)),
  );
  const toggle = (section: 'agent' | 'model' | null) => {
    Keyboard.dismiss();
    setExpanded(expanded === section ? null : section);
    setQuery('');
  };
  const close = () => {
    setOpen(false);
    toggle(null);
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
            automaticallyAdjustKeyboardInsets
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            contentContainerStyle={{ padding: 20, gap: 18, paddingBottom: insets.bottom + 20 }}
          >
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
                <Selector
                  label={agentLabel}
                  expanded={expanded === 'agent'}
                  onPress={() => toggle('agent')}
                />
                {providers.length === 0 && (
                  <Text style={[styles.note, { padding: 14 }]}>
                    Turn on an agent in Settings on your computer.
                  </Text>
                )}
                {(expanded === 'agent' || !provider || !provider.available) &&
                  providers.map((option) => {
                    const checked = option.id === provider?.id;
                    const disabled = !option.available || (Boolean(providerLock) && !checked);
                    return (
                      <Option
                        key={option.id}
                        label={option.label}
                        detail={
                          !option.available
                            ? option.unavailableReason
                            : option.id === 'muse'
                              ? 'One repository · Build with your Muse subscription'
                              : option.id === 'agy'
                                ? 'Build with the Antigravity CLI on your computer'
                                : undefined
                        }
                        checked={checked}
                        disabled={disabled}
                        onPress={() => {
                          toggle(null);
                          if (checked) return;
                          update(chooseProvider({ ...value, provider: provider?.id }, option.id));
                        }}
                      />
                    );
                  })}
              </Group>
            )}
            {provider?.available && (
              <Group
                title="Model"
                note={
                  missing
                    ? 'That Antigravity model is unavailable. Refresh or choose another model.'
                    : currentModel && !model
                      ? 'This thread uses a model outside the current list. Choose a model to switch.'
                      : undefined
                }
              >
                <Selector
                  label={modelLabel}
                  detail={
                    !explicit && !missing && !currentModel && modelId
                      ? 'Computer default'
                      : undefined
                  }
                  expanded={expanded === 'model'}
                  onPress={() => toggle('model')}
                />
                {expanded === 'model' && (
                  <>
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
                        detail={
                          option.id === provider.defaultModel ? 'Computer default' : undefined
                        }
                        checked={modelId === option.id}
                        onPress={() => {
                          toggle(null);
                          if (option.id === value.model) return;
                          const next = { ...value, provider: provider.id, model: option.id };
                          update({
                            ...next,
                            reasoningEffort: chatReasoning(next, provider).selected,
                          });
                        }}
                      />
                    ))}
                    {visibleModels.length === 0 && (
                      <Text style={[styles.note, { padding: 14 }]}>
                        {needle ? 'No models match.' : 'No other models reported by your computer.'}
                      </Text>
                    )}
                  </>
                )}
              </Group>
            )}
            {/* A new task shows the mode on the form itself. */}
            {!prominent && (
              <Choices
                title="Mode"
                choices={buildOnly ? ['Build'] : ['Build', 'Plan']}
                selected={mode}
                select={(choice) =>
                  update({ ...value, collaborationMode: choice === 'Plan' ? 'plan' : 'default' })
                }
                note={
                  buildOnly
                    ? mode === 'Plan'
                      ? 'Choose Build to allow edits or select another agent for Plan.'
                      : 'Review tool requests individually. Plan is unavailable for this agent.'
                    : mode === 'Plan'
                      ? 'The agent explores and proposes a plan. It does not change files.'
                      : 'The agent can change files, within the access set on your computer.'
                }
              />
            )}
            {selected && (
              <Choices
                title="Reasoning"
                choices={efforts}
                selected={selected}
                labelFor={effortLabel}
                select={(reasoningEffort) => update({ ...value, reasoningEffort })}
              />
            )}
            <Pressable
              accessibilityRole="button"
              style={{ minHeight: 44, justifyContent: 'center' }}
              disabled={refreshing}
              onPress={() => void refresh()}
            >
              <Text style={{ color: colors.blue }}>
                {refreshing ? 'Checking agents and models…' : 'Refresh agents and models'}
              </Text>
            </Pressable>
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

function Selector({
  label,
  detail,
  expanded,
  onPress,
}: {
  label: string;
  detail?: string;
  expanded: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      onPress={onPress}
      style={styles.option}
    >
      <View style={{ flex: 1 }}>
        <Text style={[styles.optionLabel, { fontWeight: '600' }]}>{label}</Text>
        {detail && <Text style={styles.optionDetail}>{detail}</Text>}
      </View>
      <MaterialIcons
        name={expanded ? 'expand-less' : 'expand-more'}
        size={22}
        color={colors.blue}
      />
    </Pressable>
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
