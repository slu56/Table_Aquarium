// electron-builder afterAllArtifactBuild：
// 1) MSI 模板把安装完成页的复选框写死成英文 "Run 桌面鱼塘"，这里改成中文；
// 2) 给安装包生成自动更新用的版本信息 latest-win.json / latest-mac.json（要在第 1 步改完 MSI 之后算校验值）。
const { execFileSync } = require('child_process');
const path = require('path');
const { writeManifest } = require('./update-manifest');

module.exports = async (result) => {
  const msis = result.artifactPaths.filter((p) => p.toLowerCase().endsWith('.msi'));
  const dmgs = result.artifactPaths.filter((p) => p.toLowerCase().endsWith('.dmg'));
  if (process.platform === 'win32') {
    for (const file of msis) {
      execFileSync('cscript', ['//nologo', '//E:jscript', path.join(__dirname, 'msi-set-property.wsh.js'),
        file, 'WIXUI_EXITDIALOGOPTIONALCHECKBOXTEXT', '启动桌面鱼塘'], { stdio: 'inherit', windowsHide: true });
      console.log(`  • 已把安装完成页的复选框改成中文  file=${path.basename(file)}`);
    }
  }
  // 打包时用 -c.extraMetadata.version=x.y.z 临时改版本号的话，以那个为准
  const version = (result.configuration.extraMetadata && result.configuration.extraMetadata.version) || require('../package.json').version;
  const extra = [];
  for (const [list, platform] of [[msis, 'win'], [dmgs, 'mac']]) {
    if (!list.length) continue;
    const installer = list.find((p) => /x64|universal/i.test(path.basename(p))) || list[0];
    const out = await writeManifest(installer, version, platform);
    console.log(`  • 已生成自动更新信息  file=${path.basename(out)}  for=${path.basename(installer)}`);
    extra.push(out);
  }
  return extra;
};
