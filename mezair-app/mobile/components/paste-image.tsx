import { MaterialIcons } from '@react-native-vector-icons/material-icons';
import * as Clipboard from 'expo-clipboard';
import { Pressable } from 'react-native';
import type { ChatAttachmentInput } from '../../src/shared/types';
import { pastedImage } from '@/lib/pasted-image';
import { companionColors as colors } from './companion-ui';

/** Only read an image after a user gesture. Text paste stays with TextInput. */
export function PasteImage({
  onImage,
  onError,
}: {
  onImage: (image: ChatAttachmentInput) => void;
  onError: (message: string) => void;
}) {
  const accept = (data: string) => {
    try {
      onImage(pastedImage(data));
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Could not paste the image.');
    }
  };
  if (Clipboard.isPasteButtonAvailable) {
    return (
      <Clipboard.ClipboardPasteButton
        accessibilityLabel="Paste image"
        acceptedContentTypes={['image']}
        imageOptions={{ format: 'png' }}
        displayMode="iconOnly"
        style={{ width: 44, height: 44 }}
        onPress={(event) => {
          if (event.type === 'image') accept(event.data);
          else onError('Copy an image first.');
        }}
      />
    );
  }
  if (process.env.EXPO_OS === 'web') return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Paste image"
      style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
      onPress={async () => {
        try {
          const image = await Clipboard.getImageAsync({ format: 'png' });
          if (image) accept(image.data);
          else onError('Copy an image first.');
        } catch {
          onError('Could not paste the image. Check clipboard access or choose a photo.');
        }
      }}
    >
      <MaterialIcons name="content-paste" size={21} color={colors.ink} />
    </Pressable>
  );
}
