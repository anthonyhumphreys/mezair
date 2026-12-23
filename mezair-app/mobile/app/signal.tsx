import { Stack, useLocalSearchParams } from 'expo-router';
import { WorkspaceSignalDetail } from '@/components/workspace-signal-detail';

export default function SignalRoute() {
  const { signalId } = useLocalSearchParams<{ signalId?: string }>();
  return (
    <>
      <Stack.Screen options={{ title: 'Detail' }} />
      <WorkspaceSignalDetail signalId={signalId} />
    </>
  );
}
