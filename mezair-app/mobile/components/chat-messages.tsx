import { MaterialIcons } from '@react-native-vector-icons/material-icons';
import { Image } from 'expo-image';
import { memo, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Linking,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
  type TextStyle,
} from 'react-native';
import { attachmentIcon, formatBytes } from '@/components/chat-composer';
import { companionColors } from '@/components/companion-ui';
import { parseChatMarkdown } from '../../src/shared/chat-markdown-parser';
import { parseWebLink } from '../../src/shared/markdown-link';
import { inlineRuns } from '@/lib/chat-inline';
import { parseMarkdownBlocks } from '@/lib/chat-markdown';
import type { OptimisticMessage } from '@/lib/chat-timeline';
import {
  chatAttachmentUrl,
  fetchChatAttachmentDataUrl,
  type CompanionConnection,
} from '@/lib/mezair-api';
import { messageTime } from '@/lib/time';
import type { ChatAttachment, ChatMessage } from '../../src/shared/types';

export const MessageBubble = memo(function MessageBubble({
  message,
  connection,
}: {
  message: ChatMessage;
  connection: CompanionConnection | null;
}) {
  const user = message.role === 'user';
  const hasMetadata = Boolean(message.citations?.length);

  return (
    <View style={[messageBubbleStyle, user && userBubbleStyle]}>
      <MarkdownBody content={message.content} />
      {message.attachments?.length ? (
        <MessageAttachmentGrid attachments={message.attachments} connection={connection} />
      ) : null}
      {user && (
        <Text style={[messageTimeStyle, { alignSelf: 'flex-end' }]}>
          {messageTime(message.timestamp)}
        </Text>
      )}
      {hasMetadata && (
        <View style={messageMetaStyle}>
          {message.citations?.length ? (
            <Text style={messageMetaTextStyle}>{message.citations.length} citations</Text>
          ) : null}
        </View>
      )}
    </View>
  );
});

export const OptimisticBubble = memo(function OptimisticBubble({
  message,
  onRetry,
}: {
  message: OptimisticMessage;
  onRetry: (message: OptimisticMessage) => void;
}) {
  return (
    <View
      style={[messageBubbleStyle, userBubbleStyle, message.state === 'failed' && failedBubbleStyle]}
    >
      <MarkdownBody content={message.content} />
      <View style={optimisticStatusStyle}>
        <Text accessibilityLiveRegion="polite" style={[messageTimeStyle, { flexShrink: 1 }]}>
          {message.state === 'sending'
            ? 'Sending…'
            : message.state === 'queued'
              ? 'Queued'
              : (message.error ?? 'Not sent')}
        </Text>
        {message.state === 'failed' && (
          <TouchableOpacity accessibilityRole="button" onPress={() => onRetry(message)} hitSlop={8}>
            <Text style={retryTextStyle}>Retry</Text>
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
});

function MarkdownBody({ content }: { content: string }) {
  const blocks = useMemo(() => parseMarkdownBlocks(content), [content]);
  return (
    <View style={{ gap: 8 }}>
      {blocks.map((block, index) => {
        if (block.kind === 'rule')
          return (
            <View
              key={index}
              style={{ height: 1, backgroundColor: companionColors.border, marginVertical: 6 }}
            />
          );
        if (block.kind === 'quote')
          return (
            <View
              key={index}
              style={{
                borderLeftWidth: 3,
                borderColor: companionColors.blue,
                paddingLeft: 12,
                paddingVertical: 4,
              }}
            >
              <Text selectable style={[messageTextStyle, { color: companionColors.muted }]}>
                {renderInlineMarkdown(block.content)}
              </Text>
            </View>
          );
        if (block.kind === 'table')
          return (
            <ScrollView
              key={index}
              horizontal
              nestedScrollEnabled
              style={{ borderWidth: 1, borderColor: companionColors.border, borderRadius: 12 }}
            >
              <View>
                {[block.headers, ...block.rows].map((row, r) => (
                  <View
                    key={r}
                    style={{
                      flexDirection: 'row',
                      backgroundColor:
                        r === 0 ? companionColors.surfaceMuted : companionColors.surface,
                      borderTopWidth: r ? 1 : 0,
                      borderColor: companionColors.borderSubtle,
                    }}
                  >
                    {row.map((cell, c) => (
                      <Text
                        key={c}
                        selectable
                        accessibilityRole={r === 0 ? 'header' : undefined}
                        style={{
                          width: c === 0 || c === row.length - 1 ? 172 : 120,
                          padding: 10,
                          fontSize: 14,
                          lineHeight: 20,
                          fontWeight: r === 0 ? '700' : '400',
                          color: companionColors.ink,
                        }}
                      >
                        {renderInlineMarkdown(cell)}
                      </Text>
                    ))}
                  </View>
                ))}
              </View>
            </ScrollView>
          );
        if (block.kind === 'code') {
          return (
            <View key={`${index}:${block.content.slice(0, 12)}`} style={codeBlockStyle}>
              {block.language ? <Text style={codeLanguageStyle}>{block.language}</Text> : null}
              <Text selectable style={codeTextStyle}>
                {block.content}
              </Text>
            </View>
          );
        }
        if (block.kind === 'heading') {
          return (
            <Text key={`${index}:${block.content}`} selectable style={markdownHeadingStyle}>
              {renderInlineMarkdown(block.content)}
            </Text>
          );
        }
        if (block.kind === 'list') {
          return (
            <View key={`${index}:${block.content}`} style={markdownListRowStyle}>
              <Text style={markdownBulletStyle}>{block.marker}</Text>
              <Text selectable style={[messageTextStyle, { flex: 1 }]}>
                {renderInlineMarkdown(block.content)}
              </Text>
            </View>
          );
        }
        return (
          <Text key={`${index}:${block.content.slice(0, 12)}`} selectable style={messageTextStyle}>
            {renderInlineMarkdown(block.content)}
          </Text>
        );
      })}
    </View>
  );
}

function renderInlineMarkdown(content: string) {
  if (!/[\\`*_~[<&:]/.test(content) && !content.includes('www.')) return content;
  return inlineRuns(parseChatMarkdown(content), content).map((run, index) => {
    const href = run.url && parseWebLink(run.url)?.href;
    return (
      <Text
        key={index}
        style={[
          run.bold && { fontWeight: '600' },
          run.italic && { fontStyle: 'italic' },
          run.code && inlineCodeStyle,
          href
            ? {
                color: companionColors.blue,
                textDecorationLine: run.deleted ? 'underline line-through' : 'underline',
              }
            : run.deleted && { textDecorationLine: 'line-through' },
        ]}
        accessibilityRole={href ? 'link' : undefined}
        accessibilityHint={href || undefined}
        onPress={
          href
            ? () => {
                void Linking.openURL(href).catch(() => Alert.alert('Could not open link', href));
              }
            : undefined
        }
      >
        {run.text}
      </Text>
    );
  });
}

function MessageAttachmentGrid({
  attachments,
  connection,
}: {
  attachments: ChatAttachment[];
  connection: CompanionConnection | null;
}) {
  return (
    <View style={messageAttachmentGridStyle}>
      {attachments.map((attachment) => (
        <MessageAttachmentCard
          key={attachment.id}
          attachment={attachment}
          connection={connection}
        />
      ))}
    </View>
  );
}

function MessageAttachmentCard({
  attachment,
  connection,
}: {
  attachment: ChatAttachment;
  connection: CompanionConnection | null;
}) {
  const isImage = attachment.kind === 'image' && connection;
  const accountImageKey =
    connection?.authMode === 'account'
      ? `${connection.id}:${connection.enrollmentId ?? ''}:${connection.baseUrl}:${attachment.id}`
      : null;
  const [resolvedImage, setResolvedImage] = useState<{ key: string; uri: string } | null>(null);

  useEffect(() => {
    let current = true;
    if (!accountImageKey || !connection || !isImage)
      return () => {
        current = false;
      };
    void fetchChatAttachmentDataUrl(connection, attachment.id)
      .then((uri) => {
        if (current) setResolvedImage({ key: accountImageKey, uri });
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [accountImageKey, attachment.id, connection, isImage]);

  const imageUri =
    connection?.authMode === 'account'
      ? resolvedImage?.key === accountImageKey
        ? resolvedImage.uri
        : null
      : isImage && connection
        ? chatAttachmentUrl(connection, attachment.id)
        : null;

  return (
    <View style={messageAttachmentCardStyle}>
      {isImage && imageUri ? (
        <Image
          source={{
            uri: imageUri,
            ...(connection.authMode === 'account'
              ? {}
              : { headers: { Authorization: `Bearer ${connection.token}` } }),
          }}
          contentFit="cover"
          transition={140}
          style={messageAttachmentImageStyle}
        />
      ) : (
        <View style={messageAttachmentIconStyle}>
          <MaterialIcons
            name={attachment.kind === 'image' ? 'image' : attachmentIcon(attachment)}
            size={22}
            color={companionColors.blue}
          />
        </View>
      )}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text selectable numberOfLines={1} style={messageAttachmentTitleStyle}>
          {attachment.name}
        </Text>
        <Text numberOfLines={1} style={messageAttachmentDetailStyle}>
          {formatBytes(attachment.size)} / {attachment.mimeType || 'file'}
        </Text>
      </View>
    </View>
  );
}

const messageBubbleStyle = { gap: 6, paddingVertical: 2 };
const userBubbleStyle = {
  alignSelf: 'flex-end' as const,
  maxWidth: '92%' as const,
  paddingHorizontal: 16,
  paddingVertical: 12,
  borderRadius: 22,
  borderCurve: 'continuous' as const,
  borderBottomRightRadius: 9,
  backgroundColor: companionColors.cyanSoft,
  borderWidth: 1,
  borderColor: companionColors.cyanBorder,
};
const failedBubbleStyle = { borderColor: companionColors.redBorder };
const messageTimeStyle = {
  color: companionColors.faint,
  fontSize: 12,
  fontVariant: ['tabular-nums'],
} satisfies TextStyle;
const messageTextStyle = { color: companionColors.ink, lineHeight: 25, fontSize: 17 };
const markdownHeadingStyle = {
  color: companionColors.ink,
  fontSize: 19,
  lineHeight: 25,
  marginTop: 6,
  fontWeight: '700' as const,
};
const markdownListRowStyle = {
  flexDirection: 'row' as const,
  gap: 8,
  alignItems: 'flex-start' as const,
};
const markdownBulletStyle = { color: companionColors.subtle, fontSize: 17, lineHeight: 20 };
const codeBlockStyle = {
  padding: 11,
  gap: 6,
  borderRadius: 8,
  borderCurve: 'continuous' as const,
  backgroundColor: companionColors.dark,
};
const codeLanguageStyle = {
  color: companionColors.darkMuted,
  fontSize: 11,
  fontWeight: '600' as const,
  textTransform: 'uppercase' as const,
};
const codeTextStyle = {
  color: companionColors.onDark,
  fontFamily: 'Menlo',
  fontSize: 13,
  lineHeight: 19,
};
const inlineCodeStyle = {
  color: companionColors.ink,
  fontFamily: 'Menlo',
  fontSize: 13,
  backgroundColor: companionColors.surfaceMuted,
};
const optimisticStatusStyle = {
  flexDirection: 'row' as const,
  justifyContent: 'flex-end' as const,
  alignItems: 'center' as const,
  gap: 12,
};
const retryTextStyle = { color: companionColors.red, fontSize: 12, fontWeight: '700' as const };
const messageAttachmentGridStyle = {
  gap: 8,
};
const messageAttachmentCardStyle = {
  flexDirection: 'row' as const,
  alignItems: 'center' as const,
  gap: 10,
  borderColor: companionColors.borderSubtle,
  borderWidth: 1,
  borderRadius: 8,
  padding: 8,
  backgroundColor: companionColors.surfaceMuted,
};
const messageAttachmentImageStyle = {
  width: 56,
  height: 56,
  borderRadius: 7,
  backgroundColor: companionColors.surface,
};
const messageAttachmentIconStyle = {
  width: 42,
  height: 42,
  borderRadius: 8,
  alignItems: 'center' as const,
  justifyContent: 'center' as const,
  backgroundColor: companionColors.blueSoft,
};
const messageAttachmentTitleStyle = {
  color: companionColors.ink,
  fontSize: 13,
  fontWeight: '700' as const,
};
const messageAttachmentDetailStyle = {
  color: companionColors.subtle,
  fontSize: 12,
};
const messageMetaStyle = {
  flexDirection: 'row' as const,
  gap: 8,
  flexWrap: 'wrap' as const,
};
const messageMetaTextStyle = {
  color: companionColors.subtle,
  fontSize: 12,
  fontWeight: '700' as const,
};
