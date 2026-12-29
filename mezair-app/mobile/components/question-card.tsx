import { MaterialIcons } from '@react-native-vector-icons/material-icons';
import { useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import type {
  AgentUIAnswerValue,
  AgentUIQuestion,
  AgentUIQuestionOption,
} from '../../src/shared/agent-ui-intents';
import type { MobileChatQuestion } from '../../src/shared/types';
import { useCompanion } from '@/contexts/companion-context';
import { ActionButton, companionColors as colors, inputStyle } from './companion-ui';

export function QuestionCard({
  request,
  onDesktop,
}: {
  request: MobileChatQuestion;
  onDesktop: () => void;
}) {
  const { answer, threads } = useCompanion();
  const [answers, setAnswers] = useState<Record<string, AgentUIAnswerValue>>({});
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const { sessionId, threadId, intentId, revision, questions } = request;
  const thread = threads.find((item) => item.id === threadId);
  const respond = async (action: 'submit' | 'cancel') => {
    setSending(true);
    setError(undefined);
    try {
      await answer({
        sessionId,
        threadId,
        intentId,
        revision,
        action,
        answers: action === 'submit' ? answers : {},
      });
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not send the answer. Refresh and retry.',
      );
    } finally {
      setSending(false);
    }
  };
  const ready = questions?.every((q) => {
    const value = answers[q.id];
    if (Array.isArray(value))
      return (!q.required && !value.length) || value.length >= (q.limits?.minSelections ?? 1);
    return !q.required || typeof value === 'boolean' || (typeof value === 'string' && value.trim());
  });
  return (
    <>
      <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
        <MaterialIcons name="help-outline" color={colors.accentInk} size={22} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ color: colors.ink, fontSize: 16, fontWeight: '700' }}>
            {request.title || 'Agent question'}
          </Text>
          {thread && <Text style={{ color: colors.muted, fontSize: 14 }}>{thread.title}</Text>}
        </View>
      </View>
      {questions ? (
        <>
          {questions.map((q) => (
            <QuestionField
              key={q.id}
              question={q}
              disabled={sending}
              value={answers[q.id]}
              onChange={(next) => setAnswers((previous) => ({ ...previous, [q.id]: next }))}
            />
          ))}
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
            <ActionButton
              label={sending ? 'Sending…' : 'Send answer'}
              disabled={!ready || sending}
              onPress={() => void respond('submit')}
              style={{ flexGrow: 1, minHeight: 46 }}
            />
            {questions.every((q) => !q.required || q.allowCancel) && (
              <ActionButton
                variant="secondary"
                label="Cancel"
                disabled={sending}
                onPress={() => void respond('cancel')}
                style={{ minHeight: 46 }}
              />
            )}
          </View>
          {!!error && (
            <Text accessibilityLiveRegion="polite" style={{ color: colors.red }}>
              {error}
            </Text>
          )}
        </>
      ) : (
        <>
          <Text style={{ color: colors.muted }}>This question needs review on your computer.</Text>
          <ActionButton variant="secondary" label="Review on computer" onPress={onDesktop} />
        </>
      )}
    </>
  );
}

function QuestionField({
  question: q,
  value,
  onChange,
  disabled,
}: {
  question: AgentUIQuestion;
  value?: AgentUIAnswerValue;
  onChange: (value: AgentUIAnswerValue) => void;
  disabled: boolean;
}) {
  const multiple = q.kind === 'multiple_choice';
  const selected = Array.isArray(value) ? value : [];
  const [typingOther, setTypingOther] = useState(false);
  const options: AgentUIQuestionOption[] =
    q.kind === 'yes_no'
      ? ['Yes', 'No'].map((label) => ({ id: label, label, value: label }))
      : (q.options ?? []);
  const custom = typeof value === 'string' && (q.kind === 'free_text' || typingOther) ? value : '';
  return (
    <View style={{ gap: 8 }}>
      <Text
        selectable
        style={{ color: colors.ink, fontSize: 16, lineHeight: 22, fontWeight: '600' }}
      >
        {q.question}
      </Text>
      {!!q.context && (
        <Text selectable style={{ color: colors.muted }}>
          {q.context}
        </Text>
      )}
      {multiple && (
        <Text style={{ color: colors.subtle }}>
          {q.limits
            ? q.limits.minSelections === q.limits.maxSelections
              ? `Choose ${q.limits.minSelections}`
              : `Choose ${q.limits.minSelections} to ${q.limits.maxSelections}`
            : 'Choose all that apply'}
        </Text>
      )}
      {options.map((option) => {
        const choice = q.kind === 'yes_no' ? option.value === 'Yes' : option.value;
        const checked = multiple
          ? selected.includes(option.value)
          : !typingOther && value === choice;
        const blocked =
          disabled ||
          Boolean(multiple && !checked && q.limits && selected.length >= q.limits.maxSelections);
        return (
          <Pressable
            key={option.id}
            accessibilityLabel={[
              option.label,
              option.recommended ? 'Recommended' : null,
              option.description,
              option.consequences,
            ]
              .filter(Boolean)
              .join('. ')}
            accessibilityRole={multiple ? 'checkbox' : 'radio'}
            accessibilityState={{ checked, disabled: blocked }}
            disabled={blocked}
            onPress={() => {
              setTypingOther(false);
              onChange(
                multiple
                  ? checked
                    ? selected.filter((v) => v !== option.value)
                    : [...selected, option.value]
                  : choice,
              );
            }}
            style={{
              backgroundColor: checked ? colors.blueSoft : colors.surfaceMuted,
              padding: 12,
              minHeight: 46,
              borderRadius: 10,
              flexDirection: 'row',
              gap: 10,
              opacity: blocked ? 0.6 : 1,
            }}
          >
            <MaterialIcons
              name={
                multiple
                  ? checked
                    ? 'check-box'
                    : 'check-box-outline-blank'
                  : checked
                    ? 'radio-button-checked'
                    : 'radio-button-unchecked'
              }
              color={checked ? colors.blue : colors.muted}
              size={20}
            />
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={{ color: colors.ink, fontWeight: '600' }}>
                {option.label}
                {option.recommended ? ' · Recommended' : ''}
              </Text>
              {!!option.description && (
                <Text style={{ color: colors.muted }}>{option.description}</Text>
              )}
              {!!option.consequences && (
                <Text style={{ color: colors.muted }}>{option.consequences}</Text>
              )}
            </View>
          </Pressable>
        );
      })}
      {(q.kind === 'free_text' || (q.kind === 'single_choice' && q.allowOther)) && (
        <TextInput
          accessibilityLabel={q.question}
          placeholder={q.kind === 'free_text' ? 'Type your answer' : 'Other answer'}
          editable={!disabled}
          value={custom}
          multiline
          maxLength={q.limits?.maxTextLength ?? 8000}
          onChangeText={(text) => {
            setTypingOther(true);
            onChange(text || null);
          }}
          style={[inputStyle, { minHeight: 60, fontSize: 16 }]}
        />
      )}
    </View>
  );
}
