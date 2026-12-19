// electron-builder afterPack hook: puts the Glyphwave icon and name into Glyphwave.exe.
// Done in plain JavaScript (resedit), so it works the same when building on Windows, Mac or Linux.
const fs = require('fs');
const path = require('path');

exports.default = async function setExeIcon(context) {
  if (context.electronPlatformName !== 'win32') return;
  const ResEdit = await import('resedit');
  const PE = await import('pe-library');
  const exePath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.exe`);
  const exe = PE.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
  const res = PE.NtExecutableResource.from(exe);
  const ico = ResEdit.Data.IconFile.from(fs.readFileSync(path.join(__dirname, '..', 'assets', 'icon.ico')));
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  const id = groups.length ? groups[0].id : 1, lang = groups.length ? groups[0].lang : 1033;
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, id, lang, ico.icons.map((i) => i.data));
  const version = context.packager.appInfo.version;
  const vi = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
  for (const v of vi) {
    const [a, b, c] = version.split('.').map((n) => parseInt(n, 10) || 0);
    v.setFileVersion(a, b, c, 0, lang); v.setProductVersion(a, b, c, 0, lang);
    v.setStringValues({ lang, codepage: 1200 }, {
      FileDescription: 'Glyphwave', ProductName: 'Glyphwave', InternalName: 'Glyphwave',
      OriginalFilename: 'Glyphwave.exe', CompanyName: 'Glyphwave', LegalCopyright: '',
    });
    v.outputToResourceEntries(res.entries);
  }
  res.outputResource(exe);
  fs.writeFileSync(exePath, Buffer.from(exe.generate()));
  console.log('  • Glyphwave icon and name set on', path.basename(exePath));
};
