// 用 Windows Installer COM 修改 MSI 的 Property 表。
// 这是 Windows Script Host 脚本，不是 Node 脚本：
//   cscript //nologo //E:jscript scripts/msi-set-property.wsh.js <file.msi> <Property> <Value>
var a = WScript.Arguments;
var wi = new ActiveXObject("WindowsInstaller.Installer");
var db = wi.OpenDatabase(a(0), 1); // msiOpenDatabaseModeTransact
var view = db.OpenView("UPDATE `Property` SET `Value` = ? WHERE `Property` = ?");
var rec = wi.CreateRecord(2);
rec.StringData(1) = a(2);
rec.StringData(2) = a(1);
view.Execute(rec);
view.Close();
db.Commit();
