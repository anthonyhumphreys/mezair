import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { StatusBar } from 'expo-status-bar';

import { companionColors } from '@/components/companion-ui';
import { CompanionProvider } from '@/contexts/companion-context';
import { useColorScheme } from '@/hooks/use-color-scheme';

// Development-only synthetic host for screenshots (see lib/sample-host.ts). `__DEV__` is false in
// release bundles, so this branch and the fixture module are stripped from them.
if (__DEV__ && process.env.EXPO_PUBLIC_MEZAIR_SAMPLE_DATA === '1') {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@/lib/sample-host').installSampleHost();
}

export const unstable_settings = {
  anchor: '(tabs)',
};

export default function RootLayout() {
  const colorScheme = useColorScheme();

  return (
    <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
      <CompanionProvider>
        <Stack>
          <Stack.Screen name="(tabs)" options={{ headerShown: false, title: 'Home' }} />
          <Stack.Screen
            name="thread"
            options={{
              title: 'Thread',
              headerLargeTitle: false,
              headerBackButtonDisplayMode: 'minimal',
              contentStyle: { backgroundColor: companionColors.screen },
            }}
          />
          <Stack.Screen
            name="thread-inbox"
            options={{ title: 'Inbox', headerBackButtonDisplayMode: 'minimal' }}
          />
          <Stack.Screen
            name="preview"
            options={{ title: 'Live preview', headerBackButtonDisplayMode: 'minimal' }}
          />
          <Stack.Screen name="work-items" options={{ title: 'Work items' }} />
          <Stack.Screen
            name="workspace"
            options={{ title: 'Workspace', headerBackButtonDisplayMode: 'minimal' }}
          />
          <Stack.Screen
            name="signal"
            options={{ title: 'Detail', headerBackButtonDisplayMode: 'minimal' }}
          />
          <Stack.Screen
            name="reviews"
            options={{ title: 'Reviews & security', headerBackButtonDisplayMode: 'minimal' }}
          />
          <Stack.Screen
            name="new-task"
            options={{
              title: 'New task',
              presentation: 'modal',
            }}
          />
        </Stack>
        <StatusBar style="auto" />
      </CompanionProvider>
    </ThemeProvider>
  );
}
