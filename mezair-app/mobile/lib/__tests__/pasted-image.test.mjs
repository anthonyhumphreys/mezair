import assert from 'node:assert/strict';
import test from 'node:test';
import { pastedImage, readPastedImage, MAX_ATTACHMENT_BYTES } from '../pasted-image.ts';

test('uses the actual byte count and keeps the clipboard data URL intact', () => {
  for (const bytes of [1, 2, 3, 4, 512 * 1024]) {
    const dataUrl = 'data:image/png;base64,' + Buffer.alloc(bytes).toString('base64');
    const image = pastedImage(dataUrl);
    assert.equal(image.size, bytes);
    assert.equal(image.mimeType, 'image/png');
    assert.equal(image.dataUrl, dataUrl);
    assert.match(image.name, /\.png$/);
    assert.equal(image.path, undefined);
  }
});

test('removes Android base64 line breaks before counting and uploading', () => {
  const image = pastedImage('data:image/png;base64,YWJj\r\nZA==\n');
  assert.equal(image.dataUrl, 'data:image/png;base64,YWJjZA==');
  assert.equal(image.size, 4);
});

test('rejects empty, malformed and oversize pastes before adding them', () => {
  for (const data of [
    '',
    'data:image/png;base64,',
    'data:image/png;base64,X',
    'data:image/png;base64,!!!!',
    'data:text/plain;base64,YQ==',
  ]) {
    assert.throws(() => pastedImage(data), /Could not read/);
  }
  assert.throws(
    () =>
      pastedImage(
        'data:image/png;base64,' + Buffer.alloc(MAX_ATTACHMENT_BYTES + 1).toString('base64'),
      ),
    /25 MiB/,
  );
});

test('paste locks submission until the attachment or an error has been delivered', async () => {
  for (const result of [null, { data: 'data:image/png;base64,YQ==' }, new Error('denied')]) {
    const events = [];
    const pending = readPastedImage(
      async () => {
        if (result instanceof Error) throw result;
        return result;
      },
      (state) => events.push(state),
      () => events.push('attached'),
      () => events.push('error'),
    );
    assert.deepEqual(events, [true]);
    await pending;
    assert.deepEqual(events, [true, result?.data ? 'attached' : 'error', false]);
  }
});
