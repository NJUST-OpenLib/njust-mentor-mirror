'use strict';

// 照片转码。源站给的照片尺寸最大到 2000×2667，页面里显示宽度不到 100 像素，
// 保持原始尺寸只会浪费带宽，所以统一缩到最长边不超过 720 像素，再存成 WebP。
//
// 源站有 12 张照片扩展名是 .jpg，内容其实是 BMP（文件头 42 4d），sharp 自带的
// 解码器读不了，这批先交给 bmp-js 解成像素再交给 sharp。

const sharp = require('sharp');
const bmp = require('bmp-js');

const MAX_WIDTH = 720;
const MAX_HEIGHT = 900;
const QUALITY = 78;

/** 解码不了的文件。这类文件不产出照片，页面退回姓名首字。 */
class UnusablePhoto extends Error {}

function sniff(buffer) {
  if (buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return 'jpeg';
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e) return 'png';
  if (buffer.slice(0, 6).toString('latin1') === 'GIF89a') return 'gif';
  if (buffer.slice(0, 6).toString('latin1') === 'GIF87a') return 'gif';
  if (buffer.slice(0, 4).toString('latin1') === 'RIFF') return 'webp';
  if (buffer[0] === 0x42 && buffer[1] === 0x4d) return 'bmp';
  return null;
}

/**
 * 把一张照片转成 WebP。
 * @param {Buffer} buffer 源文件字节
 * @returns {Promise<Buffer>} WebP 字节
 */
async function toWebp(buffer) {
  const kind = sniff(buffer);
  if (!kind) throw new UnusablePhoto('不认识的文件头');

  let image;
  if (kind === 'bmp') {
    let decoded;
    try {
      decoded = bmp.decode(buffer);
    } catch (error) {
      throw new UnusablePhoto(`BMP 解码失败：${error.message}`);
    }
    image = sharp(decoded.data, {
      raw: { width: decoded.width, height: decoded.height, channels: 4 },
    });
  } else {
    // failOn 关掉：源站有一部分 JPEG 带畸形元数据，只是告警，画面本身可解。
    image = sharp(buffer, { failOn: 'none' });
  }

  try {
    return await image
      .resize({
        width: MAX_WIDTH,
        height: MAX_HEIGHT,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: QUALITY })
      .toBuffer();
  } catch (error) {
    throw new UnusablePhoto(error.message.split('\n')[0]);
  }
}

module.exports = { toWebp, UnusablePhoto, MAX_WIDTH, MAX_HEIGHT, QUALITY };
