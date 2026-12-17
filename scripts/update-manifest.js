// 生成自动更新用的版本信息 latest-win.json / latest-mac.json（和安装包放在一起，一起传到 Release 上）。
// 鱼塘通过 https://github.com/<仓库>/releases/latest/download/latest-win.json 读它，见 src/main/updater.js。
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const NAMES = { win: 'latest-win.json', mac: 'latest-mac.json' };

function sha512Of(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha512');
    fs.createReadStream(file).on('error', reject).on('data', (d) => hash.update(d)).on('end', () => resolve(hash.digest('base64')));
  });
}

/** 给安装包 installer 写版本信息，返回写出的文件路径 */
async function writeManifest(installer, version, platform) {
  const name = NAMES[platform];
  if (!name) throw new Error(`不认识的平台：${platform}`);
  const manifest = {
    version,
    file: path.basename(installer),
    size: fs.statSync(installer).size,
    sha512: await sha512Of(installer),
    date: new Date().toISOString(),
  };
  const out = path.join(path.dirname(installer), name);
  fs.writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n');
  return out;
}

module.exports = { writeManifest, NAMES };
