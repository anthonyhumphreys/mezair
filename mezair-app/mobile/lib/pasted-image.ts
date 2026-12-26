import type { ChatAttachmentInput } from '../../src/shared/types';

export const MAX_ATTACHMENT_COUNT = 10;
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

/** Expo provides a data URL and pixel dimensions. Mesh expects the decoded byte count. */
export function pastedImage(input: string): ChatAttachmentInput {
  // Android's Base64.DEFAULT inserts line breaks that Mesh data URLs cannot contain.
  const dataUrl = input.replace(/[\r\n]/g, '');
  const header = 'data:image/png;base64,';
  const length = dataUrl.length - header.length;
  if (
    !dataUrl.startsWith(header) ||
    length <= 0 ||
    length % 4 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(dataUrl.slice(header.length))
  ) {
    throw new Error('Could not read the copied image. Copy it again or add a photo.');
  }
  const padding = dataUrl.endsWith('==') ? 2 : dataUrl.endsWith('=') ? 1 : 0;
  const size = (length / 4) * 3 - padding;
  if (size > MAX_ATTACHMENT_BYTES) throw new Error('The copied image exceeds the 25 MiB limit.');
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return { id: 'mobile:' + id, name: `Screenshot-${id}.png`, mimeType: 'image/png', size, dataUrl };
}

// The iOS native paste control only reports completion. Start the read on the tap
// so both platforms can block Send during clipboard access and PNG conversion.
export async function readPastedImage(
  read: () => Promise<{ data: string } | null>,
  onPendingChange: (pending: boolean) => void,
  onImage: (image: ChatAttachmentInput) => void,
  onError: (message: string) => void,
) {
  onPendingChange(true);
  try {
    const image = await read();
    if (!image) return onError('Copy an image first or allow clipboard access.');
    try {
      onImage(pastedImage(image.data));
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Could not paste the image.');
    }
  } catch {
    onError('Could not paste the image. Check clipboard access or choose a photo.');
  } finally {
    onPendingChange(false);
  }
}
