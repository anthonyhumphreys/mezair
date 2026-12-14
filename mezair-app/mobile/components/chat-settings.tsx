import { MaterialIcons } from '@react-native-vector-icons/material-icons';
import { useState } from 'react';
import { Keyboard, Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  CODEX_MODEL_OPTIONS,
  CODEX_REASONING_EFFORTS,
  getCodexModelOption,
  resolveCodexReasoningEffort,
} from '../../src/shared/codex-models';
import type { ChatCollaborationMode, ReasoningEffort } from '../../src/shared/types';
import { companionColors as colors } from './companion-ui';

export interface ChatSettings {
  model?: string;
  collaborationMode: ChatCollaborationMode;
  reasoningEffort: ReasoningEffort;
}

export function ChatSettingsPicker({
  value,
  onChange,
}: {
  value: ChatSettings;
  onChange: (value: ChatSettings) => void;
}) {
  const [open, setOpen] = useState(false);
  const insets = useSafeAreaInsets();
  const model = getCodexModelOption(value.model);
  const label = model?.label ?? 'Default';
  const mode = value.collaborationMode === 'plan' ? 'Plan' : 'Build';
  const close = () => setOpen(false);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Model: ${label}, ${mode}, ${value.reasoningEffort} reasoning`}
        onPress={() => {
          Keyboard.dismiss();
          setOpen(true);
        }}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44, flexShrink: 1 }}
      >
        <View style={{ flexShrink: 1 }}>
          <Text numberOfLines={1} style={{ color: colors.ink, fontSize: 14, fontWeight: '600' }}>
            Model · {label}
          </Text>
          <Text style={{ color: colors.subtle, fontSize: 12, textTransform: 'capitalize' }}>
            {mode} · {value.reasoningEffort}
          </Text>
        </View>
        <MaterialIcons name="expand-more" size={18} color={colors.subtle} />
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
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              paddingHorizontal: 20,
            }}
          >
            <Text style={{ fontSize: 21, fontWeight: '700', color: colors.ink }}>
              Chat settings
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={close}
              style={{ minHeight: 44, justifyContent: 'center' }}
            >
              <Text style={{ color: colors.blue, fontSize: 16, fontWeight: '600' }}>Done</Text>
            </Pressable>
          </View>
          <ScrollView
            contentContainerStyle={{ padding: 20, gap: 20, paddingBottom: insets.bottom + 20 }}
          >
            <View style={{ gap: 6 }}>
              <Text style={heading}>Model</Text>
              {[
                {
                  id: '',
                  label: 'Use host default',
                  description: 'Let the connected machine choose.',
                },
                ...CODEX_MODEL_OPTIONS,
              ].map((option) => {
                const checked = (value.model ?? '') === option.id;
                return (
                  <Pressable
                    key={option.id}
                    accessibilityRole="radio"
                    accessibilityState={{ checked }}
                    onPress={() =>
                      onChange({
                        ...value,
                        model: option.id || undefined,
                        reasoningEffort: resolveCodexReasoningEffort(
                          option.id,
                          value.reasoningEffort,
                        ),
                      })
                    }
                    style={{
                      backgroundColor: checked ? colors.blueSoft : colors.surface,
                      borderRadius: 12,
                      padding: 12,
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 12,
                    }}
                  >
                    <View style={{ flex: 1, gap: 3 }}>
                      <Text style={{ fontSize: 16, fontWeight: '600', color: colors.ink }}>
                        {option.label}
                      </Text>
                      <Text style={{ fontSize: 13, lineHeight: 18, color: colors.muted }}>
                        {option.description}
                      </Text>
                    </View>
                    {checked && <MaterialIcons name="check" size={22} color={colors.blue} />}
                  </Pressable>
                );
              })}
            </View>
            <Choices
              title="Mode"
              choices={['Build', 'Plan']}
              selected={mode}
              select={(choice) =>
                onChange({ ...value, collaborationMode: choice === 'Plan' ? 'plan' : 'default' })
              }
            />
            <Choices
              title="Reasoning"
              choices={model?.supportedReasoningEfforts ?? CODEX_REASONING_EFFORTS}
              selected={value.reasoningEffort}
              select={(reasoningEffort) => onChange({ ...value, reasoningEffort })}
            />
          </ScrollView>
        </View>
      </Modal>
    </>
  );
}

const heading = { color: colors.muted, fontSize: 15, fontWeight: '600' as const };

function Choices<T extends string>({
  title,
  choices,
  selected,
  select,
}: {
  title: string;
  choices: T[];
  selected: T;
  select: (choice: T) => void;
}) {
  return (
    <View style={{ gap: 8 }}>
      <Text style={heading}>{title}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {choices.map((choice) => (
          <Pressable
            key={choice}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected === choice }}
            onPress={() => select(choice)}
            style={{
              minHeight: 44,
              paddingHorizontal: 16,
              justifyContent: 'center',
              borderRadius: 12,
              backgroundColor: selected === choice ? colors.blueSoft : colors.surface,
            }}
          >
            <Text
              style={{
                color: selected === choice ? colors.blue : colors.muted,
                fontWeight: '600',
                textTransform: 'capitalize',
              }}
            >
              {choice}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}
