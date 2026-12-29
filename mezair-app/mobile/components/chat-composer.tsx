import { MaterialIcons } from '@react-native-vector-icons/material-icons';
import * as Haptics from 'expo-haptics';
import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { Alert, Image, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { companionColors, subtleStyle } from '@/components/companion-ui';
import { PasteImage } from './paste-image';
import { MAX_ATTACHMENT_COUNT, MAX_ATTACHMENT_BYTES } from '@/lib/pasted-image';
import type { OutgoingMessage } from '@/lib/chat-timeline';
import type {
  ChatAttachmentInput,
  ChatFileMentionSearchResult,
  CodexRegisteredSkill,
  MobileCompanionFileMentionReference,
} from '../../src/shared/types';

type IconName = ComponentProps<typeof MaterialIcons>['name'];

interface ComposerAttachment extends ChatAttachmentInput {
  fileMention?: MobileCompanionFileMentionReference;
}

/** Unsent text by thread, so leaving a thread to check another does not lose it. */
const drafts = new Map<string, string>();

/** Owns the draft, so typing never re-renders the transcript. */
export const ChatComposer = memo(function ChatComposer({
  threadId,
  repoIds,
  accountMode,
  placeholder,
  sending,
  stopping,
  onSend,
  onStop,
  searchFiles,
  searchSkills,
  settings,
  notice,
}: {
  threadId: string;
  repoIds: string[];
  /** Account hosts resolve file mentions themselves and never expose paths. */
  accountMode: boolean;
  placeholder: string;
  sending: boolean;
  stopping: boolean;
  onSend: (input: OutgoingMessage, restoreCancelled: () => boolean) => void;
  /** Present only while an agent is working. */
  onStop?: () => void;
  searchFiles: (input: {
    repoIds: string[];
    query?: string;
    limit?: number;
  }) => Promise<ChatFileMentionSearchResult[]>;
  searchSkills: (query?: string) => Promise<CodexRegisteredSkill[]>;
  settings: ReactNode;
  notice?: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const [draft, setDraft] = useState(() => drafts.get(threadId) ?? '');
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [pickingAttachment, setPickingAttachment] = useState(false);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [fileSuggestions, setFileSuggestions] = useState<ChatFileMentionSearchResult[]>([]);
  const [skillSuggestions, setSkillSuggestions] = useState<CodexRegisteredSkill[]>([]);

  useEffect(() => {
    if (draft) drafts.set(threadId, draft);
    else drafts.delete(threadId);
  }, [draft, threadId]);

  const activeTrigger = useMemo(() => activeComposerTrigger(draft), [draft]);

  useEffect(() => {
    let cancelled = false;
    const loadSuggestions = async () => {
      if (!activeTrigger) {
        setFileSuggestions((current) => (current.length ? [] : current));
        setSkillSuggestions((current) => (current.length ? [] : current));
        return;
      }
      if (activeTrigger.kind === 'file') {
        setSkillSuggestions([]);
        if (repoIds.length === 0) {
          setFileSuggestions([]);
          return;
        }
        const results = await searchFiles({
          repoIds,
          query: activeTrigger.query,
          limit: 8,
        });
        if (!cancelled) setFileSuggestions(results);
        return;
      }
      setFileSuggestions([]);
      const results = await searchSkills(activeTrigger.query);
      if (!cancelled) setSkillSuggestions(results.slice(0, 8));
    };
    const timer = setTimeout(() => void loadSuggestions().catch(() => undefined), 160);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [activeTrigger, repoIds, searchFiles, searchSkills]);

  // The user can start typing the next message while the host prepares a question.
  // Only restore a cancelled send if this composer is still empty on the same thread.
  const emptyThread = useRef<string | null>(null);
  useLayoutEffect(() => {
    emptyThread.current = draft || attachments.length ? null : threadId;
    return () => {
      emptyThread.current = null;
    };
  }, [draft, attachments, threadId]);

  const sendDisabled = sending || pickingAttachment || (!draft.trim() && attachments.length === 0);
  const submit = () => {
    if (sendDisabled) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const fileMentions = accountMode
      ? attachments.flatMap((attachment) =>
          attachment.fileMention ? [attachment.fileMention] : [],
        )
      : [];
    onSend(
      {
        message: draft.trim() || attachmentOnlyMessage(attachments),
        attachments: attachments.flatMap((attachment) => {
          if (attachment.fileMention) return [];
          const { fileMention: _fileMention, ...input } = attachment;
          return [input];
        }),
        ...(fileMentions.length > 0 ? { fileMentions } : {}),
      },
      () => {
        if (emptyThread.current !== threadId) return false;
        setDraft(draft);
        setAttachments(attachments);
        return true;
      },
    );
    setDraft('');
    setAttachments([]);
    setAttachmentError(null);
  };

  const openComposerMenu = () => {
    Alert.alert('Attachments', 'Add context to your message.', [
      { text: 'Add file', onPress: () => void pickFiles() },
      { text: 'Add photo', onPress: () => void pickPhotos() },
      { text: 'Cancel', style: 'cancel' },
    ]);
  };

  const selectFileSuggestion = (file: ChatFileMentionSearchResult) => {
    setAttachments((current) =>
      current.some((attachment) =>
        accountMode
          ? attachment.fileMention?.repoId === file.repoId &&
            attachment.fileMention.relativePath === file.relativePath
          : attachment.path === file.path,
      )
        ? current
        : [
            ...current,
            {
              id: `workspace:${file.repoId}:${file.relativePath}`,
              name: file.name,
              size: file.size,
              ...(accountMode
                ? {
                    fileMention: {
                      repoId: file.repoId,
                      relativePath: file.relativePath,
                    },
                  }
                : { path: file.path }),
            },
          ],
    );
    setDraft((current) => replaceActiveTrigger(current, `@${file.relativePath} `));
    setFileSuggestions([]);
  };

  const pickPhotos = async () => {
    const [Haptics, ImagePicker] = await Promise.all([
      import('expo-haptics'),
      import('expo-image-picker'),
    ]);
    await Haptics.selectionAsync();
    setPickingAttachment(true);
    setAttachmentError(null);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsMultipleSelection: true,
        quality: 0.86,
        base64: false,
      });
      if (result.canceled) return;
      const nextAttachments = await Promise.all(
        result.assets.map((asset, index) =>
          attachmentFromUri({
            uri: asset.uri,
            name: asset.fileName ?? `photo-${Date.now()}-${index + 1}.jpg`,
            mimeType: asset.mimeType ?? 'image/jpeg',
            size: asset.fileSize,
          }),
        ),
      );
      appendAttachments(nextAttachments);
    } catch (err) {
      setAttachmentError(errorMessage(err));
    } finally {
      setPickingAttachment(false);
    }
  };

  const pickFiles = async () => {
    const [DocumentPicker, Haptics] = await Promise.all([
      import('expo-document-picker'),
      import('expo-haptics'),
    ]);
    await Haptics.selectionAsync();
    setPickingAttachment(true);
    setAttachmentError(null);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        multiple: true,
        copyToCacheDirectory: true,
      });
      if (result.canceled) return;
      const nextAttachments = await Promise.all(
        result.assets.map((asset) =>
          attachmentFromUri({
            uri: asset.uri,
            name: asset.name,
            mimeType: asset.mimeType ?? 'application/octet-stream',
            size: asset.size,
          }),
        ),
      );
      appendAttachments(nextAttachments);
    } catch (err) {
      setAttachmentError(errorMessage(err));
    } finally {
      setPickingAttachment(false);
    }
  };

  const appendAttachments = (nextAttachments: ChatAttachmentInput[]) => {
    if (nextAttachments.length === 0) return;
    setAttachments((current) => {
      const existingKeys = new Set(current.map(attachmentKey));
      const deduped = nextAttachments.filter(
        (attachment) => !existingKeys.has(attachmentKey(attachment)),
      );
      const availableSlots = MAX_ATTACHMENT_COUNT - current.length;
      if (availableSlots <= 0) {
        setAttachmentError(`Attach up to ${MAX_ATTACHMENT_COUNT} files at a time.`);
        return current;
      }
      const accepted = deduped.slice(0, availableSlots);
      if (accepted.length < deduped.length) {
        setAttachmentError(
          `Some files were skipped. Attach up to ${MAX_ATTACHMENT_COUNT} files at a time.`,
        );
      }
      return [...current, ...accepted];
    });
  };

  const selectSkillSuggestion = (skill: CodexRegisteredSkill) => {
    setDraft((current) => replaceActiveTrigger(current, `$${skill.name} `));
    setSkillSuggestions([]);
  };

  return (
    <View style={[composerBarStyle, { paddingBottom: Math.max(insets.bottom, 12) }]}>
      {notice}
      {attachments.length > 0 && (
        <View style={attachmentChipRowStyle}>
          {attachments.map((attachment) => (
            <TouchableOpacity
              key={attachmentKey(attachment)}
              accessibilityRole="button"
              accessibilityLabel={`Remove ${attachment.name}`}
              activeOpacity={0.72}
              onPress={() =>
                setAttachments((current) =>
                  current.filter(
                    (candidate) => attachmentKey(candidate) !== attachmentKey(attachment),
                  ),
                )
              }
              style={attachmentChipStyle}
            >
              {attachment.dataUrl && attachment.mimeType?.startsWith('image/') ? (
                <Image
                  source={{ uri: attachment.dataUrl }}
                  style={{ width: 30, height: 30, borderRadius: 4 }}
                />
              ) : (
                <MaterialIcons
                  name={attachmentIcon(attachment)}
                  size={14}
                  color={companionColors.blue}
                />
              )}
              <Text numberOfLines={1} style={attachmentChipTextStyle}>
                {attachment.name}
              </Text>
              <MaterialIcons name="close" size={13} color={companionColors.subtle} />
            </TouchableOpacity>
          ))}
        </View>
      )}
      {attachmentError && (
        <Text selectable style={[subtleStyle, { color: companionColors.red }]}>
          {attachmentError}
        </Text>
      )}
      {(fileSuggestions.length > 0 || skillSuggestions.length > 0) && (
        <View style={suggestionPanelStyle}>
          {fileSuggestions.map((file) => (
            <TouchableOpacity
              key={`${file.repoId}:${file.relativePath}`}
              activeOpacity={0.76}
              onPress={() => selectFileSuggestion(file)}
              style={suggestionRowStyle}
            >
              <MaterialIcons name="description" size={16} color={companionColors.blue} />
              <View style={{ flex: 1 }}>
                <Text numberOfLines={1} style={suggestionTitleStyle}>
                  {file.name}
                </Text>
                <Text numberOfLines={1} style={suggestionDetailStyle}>
                  {file.repoName} / {file.relativePath}
                </Text>
              </View>
              <Text style={suggestionHintStyle}>attach</Text>
            </TouchableOpacity>
          ))}
          {skillSuggestions.map((skill) => (
            <TouchableOpacity
              key={skill.id}
              activeOpacity={0.76}
              onPress={() => selectSkillSuggestion(skill)}
              style={suggestionRowStyle}
            >
              <MaterialIcons name="auto-awesome" size={16} color={companionColors.purple} />
              <View style={{ flex: 1 }}>
                <Text numberOfLines={1} style={suggestionTitleStyle}>
                  ${skill.name}
                </Text>
                {skill.description && (
                  <Text numberOfLines={1} style={suggestionDetailStyle}>
                    {skill.description}
                  </Text>
                )}
              </View>
              <Text style={suggestionHintStyle}>insert</Text>
            </TouchableOpacity>
          ))}
        </View>
      )}
      <View style={composerShellStyle}>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Add attachment"
          activeOpacity={0.72}
          onPress={openComposerMenu}
          disabled={pickingAttachment || attachments.length >= MAX_ATTACHMENT_COUNT}
          style={[composerIconButtonStyle, pickingAttachment && disabledToolButtonStyle]}
        >
          <MaterialIcons name="add" size={22} color={companionColors.ink} />
        </TouchableOpacity>
        {!pickingAttachment && attachments.length < MAX_ATTACHMENT_COUNT && (
          <PasteImage
            onPendingChange={setPickingAttachment}
            onError={setAttachmentError}
            onImage={(image) => {
              setAttachmentError(null);
              appendAttachments([image]);
            }}
          />
        )}
        <TextInput
          accessibilityLabel="Message"
          value={draft}
          onChangeText={setDraft}
          placeholder={placeholder}
          placeholderTextColor={companionColors.faint}
          multiline
          style={composerInputStyle}
        />
        {settings}
        {onStop && (
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Stop run"
            activeOpacity={0.72}
            disabled={stopping}
            onPress={onStop}
            style={[composerIconButtonStyle, stopping && disabledToolButtonStyle]}
          >
            <MaterialIcons name="stop" size={20} color={companionColors.red} />
          </TouchableOpacity>
        )}
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Send message"
          accessibilityState={{
            disabled: sendDisabled,
          }}
          activeOpacity={0.72}
          onPress={submit}
          disabled={sendDisabled}
          style={[sendIconButtonStyle, sendDisabled && disabledToolButtonStyle]}
        >
          <MaterialIcons name="arrow-upward" size={22} color={companionColors.dark} />
        </TouchableOpacity>
      </View>
    </View>
  );
});

function activeComposerTrigger(value: string): { kind: 'file' | 'skill'; query: string } | null {
  const match = value.match(/(?:^|\s)([@$])([^\s@$]*)$/);
  if (!match) return null;
  return {
    kind: match[1] === '@' ? 'file' : 'skill',
    query: match[2] ?? '',
  };
}

function replaceActiveTrigger(value: string, replacement: string): string {
  return value.replace(/(^|\s)([@$])([^\s@$]*)$/, (_match, prefix: string) => {
    return `${prefix}${replacement}`;
  });
}

async function attachmentFromUri(input: {
  uri: string;
  name: string;
  mimeType: string;
  size?: number | null;
}): Promise<ChatAttachmentInput> {
  const FileSystem = await import('expo-file-system/legacy');
  const fileInfo = await FileSystem.getInfoAsync(input.uri);
  const size = input.size ?? (fileInfo.exists ? fileInfo.size : undefined);
  if (typeof size === 'number' && size > MAX_ATTACHMENT_BYTES) {
    throw new Error(`${input.name} is larger than ${formatBytes(MAX_ATTACHMENT_BYTES)}.`);
  }

  const base64 = await FileSystem.readAsStringAsync(input.uri, {
    encoding: FileSystem.EncodingType.Base64,
  });

  return {
    id: `mobile:${Date.now()}:${Math.random().toString(36).slice(2)}`,
    name: input.name,
    mimeType: input.mimeType,
    size,
    dataUrl: `data:${input.mimeType};base64,${base64}`,
  };
}

function attachmentKey(attachment: ChatAttachmentInput): string {
  return attachment.id ?? attachment.path ?? `${attachment.name}:${attachment.size ?? 0}`;
}

export function attachmentIcon(attachment: ChatAttachmentInput): IconName {
  if (attachment.mimeType?.startsWith('image/')) return 'image';
  if (attachment.mimeType === 'application/pdf') return 'picture-as-pdf';
  return 'attach-file';
}

function attachmentOnlyMessage(attachments: ComposerAttachment[]): string {
  const imageCount = attachments.filter((attachment) =>
    (attachment.mimeType ?? '').startsWith('image/'),
  ).length;
  if (imageCount === attachments.length) {
    return `Review ${attachments.length === 1 ? 'this image' : 'these images'}.`;
  }
  return `Review ${attachments.length === 1 ? 'this file' : 'these files'}.`;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'The picker returned an unreadable file.';
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KB`;
  return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`;
}

const composerBarStyle = {
  backgroundColor: companionColors.screen,
  paddingHorizontal: 12,
  paddingTop: 10,
  gap: 8,
};
const attachmentChipRowStyle = {
  flexDirection: 'row' as const,
  gap: 6,
  flexWrap: 'wrap' as const,
};
const attachmentChipStyle = {
  flexDirection: 'row' as const,
  alignItems: 'center' as const,
  gap: 4,
  maxWidth: '48%' as const,
  borderColor: companionColors.blueBorder,
  borderWidth: 1,
  borderRadius: 999,
  paddingHorizontal: 9,
  paddingVertical: 6,
  backgroundColor: companionColors.blueSoft,
};
const attachmentChipTextStyle = {
  flexShrink: 1,
  color: companionColors.blue,
  fontSize: 12,
  fontWeight: '600' as const,
};
const suggestionPanelStyle = {
  borderWidth: 1,
  borderColor: companionColors.borderSubtle,
  borderRadius: 8,
  backgroundColor: companionColors.surface,
  overflow: 'hidden' as const,
};
const suggestionRowStyle = {
  flexDirection: 'row' as const,
  alignItems: 'center' as const,
  gap: 9,
  paddingHorizontal: 10,
  paddingVertical: 9,
  borderBottomColor: companionColors.borderSubtle,
  borderBottomWidth: 1,
};
const suggestionTitleStyle = {
  color: companionColors.ink,
  fontSize: 13,
  fontWeight: '700' as const,
};
const suggestionDetailStyle = {
  color: companionColors.subtle,
  fontSize: 12,
};
const suggestionHintStyle = {
  color: companionColors.faint,
  fontSize: 11,
  fontWeight: '700' as const,
};
const composerInputStyle = {
  minHeight: 44,
  maxHeight: 112,
  flex: 1,
  paddingHorizontal: 6,
  paddingVertical: 11,
  color: companionColors.ink,
  fontSize: 17,
  textAlignVertical: 'center' as const,
};
const composerShellStyle = {
  flexDirection: 'row' as const,
  alignItems: 'flex-end' as const,
  boxShadow: '0 3px 12px rgba(0,0,0,0.12)',
  borderWidth: 1,
  borderColor: companionColors.border,
  borderRadius: 28,
  borderCurve: 'continuous' as const,
  padding: 4,
  backgroundColor: companionColors.surface,
};
const composerIconButtonStyle = {
  width: 44,
  height: 44,
  alignItems: 'center' as const,
  justifyContent: 'center' as const,
  borderRadius: 22,
};
const sendIconButtonStyle = { ...composerIconButtonStyle, backgroundColor: companionColors.accent };
const disabledToolButtonStyle = { opacity: 0.5 };
