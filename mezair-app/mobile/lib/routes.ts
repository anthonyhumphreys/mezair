import {
  useNavigation,
  type NativeStackNavigationProp,
  type RelativePathString,
} from 'expo-router';
import { useCallback } from 'react';

type RootStackParamList = {
  '(tabs)': undefined;
  thread: { threadId: string };
  'thread-inbox': undefined;
  preview: undefined;
  'new-task': { workspaceId?: string } | undefined;
  workspace: { workspaceId: string };
  'work-items': undefined;
  reviews: undefined;
  signal: { signalId: string };
};

type RootNavigation = NativeStackNavigationProp<RootStackParamList>;

/** Push a screen above the tabs, from any screen, with typed params. */
export function useRootPush(): RootNavigation['push'] {
  const navigation = useNavigation<RootNavigation>('/');
  return useCallback<RootNavigation['push']>((...args) => navigation.push(...args), [navigation]);
}

export function threadHref(
  threadId: string,
  settings?: { model?: string; collaborationMode: string; reasoningEffort?: string },
): RelativePathString {
  const options = settings
    ? `&model=${encodeURIComponent(settings.model ?? '')}&mode=${settings.collaborationMode}&effort=${settings.reasoningEffort ?? ''}`
    : '';
  return `/thread?threadId=${encodeURIComponent(threadId)}${options}` as RelativePathString;
}

export function useOpenThread(): (threadId: string) => void {
  const push = useRootPush();
  return useCallback((threadId: string) => push('thread', { threadId }), [push]);
}
