import { MaterialIcons } from '@react-native-vector-icons/material-icons';
import * as Clipboard from 'expo-clipboard';
import { Pressable } from 'react-native';
import type { ChatAttachmentInput } from '../../src/shared/types';
import { readPastedImage } from '@/lib/pasted-image';
import { companionColors as colors } from './companion-ui';

/** Only read an image after a user gesture. Text paste stays with TextInput. */
export function PasteImage({
  onImage,
  onError,
  onPendingChange,
}: {
  onImage: (image: ChatAttachmentInput) => void;
  onError: (message: string) => void;
  onPendingChange: (pending: boolean) => void;
}) {
  if (process.env.EXPO_OS === 'web') return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Paste image"
      style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
      onPress={() =>
        void readPastedImage(
          () => Clipboard.getImageAsync({ format: 'png' }),
          onPendingChange,
          onImage,
          onError,
        )
      }
    >
      <MaterialIcons name="content-paste" size={21} color={colors.ink} />
    </Pressable>
  );
}
