import test from 'node:test';
import assert from 'node:assert/strict';
import { checkImage, decodeImage, imageBytesFormat } from '../bridge/http.mjs';

const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
const jpeg = Buffer.from([255, 216, 255, 224]);
const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')]);

test('user images are recognised by their bytes, and an image whose bytes contradict its declared format is refused', () => {
  // Given PNG, JPEG and WebP bytes, and GIF bytes the service does not accept.
  // Then each format is recognised from its first bytes alone.
  assert.deepEqual([png, jpeg, webp, Buffer.from('GIF89a')].map(imageBytesFormat), ['png', 'jpeg', 'webp', undefined]);
  // When an upload declares PNG but carries JPEG bytes, Then it is refused rather than stored under the wrong format.
  assert.throws(() => decodeImage(`data:image/png;base64,${jpeg.toString('base64')}`), /图片内容与格式不匹配/);
  // When stored bytes match their format, Then they are accepted with that extension; empty bytes are refused.
  assert.equal(checkImage(webp, 'webp').extension, 'webp');
  assert.throws(() => checkImage(Buffer.alloc(0), 'png'), /图片为空或超过 8 MB/);
});
