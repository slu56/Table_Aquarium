// electron-builder afterAllArtifactBuild：
// MSI 模板把安装完成页的复选框写死成英文 "Run 桌面鱼塘"，这里改成中文。
const { execFileSync } = require('child_process');
const path = require('path');

module.exports = async (result) => {
  if (process.platform !== 'win32') return [];
  for (const file of result.artifactPaths.filter((p) => p.toLowerCase().endsWith('.msi'))) {
    execFileSync('cscript', ['//nologo', '//E:jscript', path.join(__dirname, 'msi-set-property.wsh.js'),
      file, 'WIXUI_EXITDIALOGOPTIONALCHECKBOXTEXT', '启动桌面鱼塘'], { stdio: 'inherit', windowsHide: true });
    console.log(`  • 已把安装完成页的复选框改成中文  file=${path.basename(file)}`);
  }
  return [];
};
