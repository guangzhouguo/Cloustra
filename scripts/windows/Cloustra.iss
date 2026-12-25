; Definitions are supplied by scripts/windows-installer.mjs after package verification.
#if VER < EncodeVer(7, 0, 0)
  #error "Inno Setup 7 or newer is required for the full Windows package's long paths."
#endif

[Setup]
AppId={#CloustraAppId}
AppName={cm:CloustraName}
AppVersion={#CloustraVersion}
AppPublisher=Cloustra
AppSupportURL=https://github.com/guangzhouguo/Cloustra/releases
DefaultDirName={localappdata}\Programs\{#CloustraAppName}
DefaultGroupName={#CloustraShortcutName}
DisableProgramGroupPage=yes
#if CloustraAppId == "Cloustra.Desktop"
; The transaction worker expects the installed directory name to be Cloustra.
DisableDirPage=yes
#endif
PrivilegesRequired=lowest
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
MinVersion=10.0
OutputDir={#CloustraOutput}
OutputBaseFilename=Cloustra-{#CloustraVersion}-Windows-x64-Setup
Compression=lzma2/fast
SolidCompression=yes
UninstallDisplayName={cm:CloustraName}
UninstallDisplayIcon={app}\Cloustra.exe
#if FileExists(CloustraSource + "\resources\cloustra.ico")
SetupIconFile={#CloustraSource}\resources\cloustra.ico
#endif
; Keep the uninstaller outside the app directory swapped by in-app updates.
UninstallFilesDir={app}-uninstall
Uninstallable=not IsUpdateStage
CreateUninstallRegKey=not IsUpdateStage
CloseApplications=no
RestartApplications=no
RestartIfNeededByRun=no
UsePreviousAppDir=no
WizardStyle=modern

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "zh"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"

[CustomMessages]
en.CloustraName={#CloustraAppName}
#if CloustraAppId == "Cloustra.Desktop"
zh.CloustraName=云舱
#else
zh.CloustraName={#CloustraAppName}
#endif
en.CloustraExists=The destination already exists. To update Cloustra, check for updates in the installed app.
zh.CloustraExists=目标已存在。请打开已安装的云舱，在应用菜单中检查更新。

[Tasks]
Name: desktopicon; Description: "{cm:CreateDesktopIcon}"; Flags: checkedonce; Check: not IsUpdateStage

[Files]
Source: "{#CloustraSource}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{userprograms}\{cm:CloustraName}"; Filename: "{app}\Cloustra.exe"; WorkingDir: "{app}"; Check: not IsUpdateStage
Name: "{userdesktop}\{cm:CloustraName}"; Filename: "{app}\Cloustra.exe"; WorkingDir: "{app}"; Check: not IsUpdateStage; Tasks: desktopicon

[Code]
{ Extract a signed update to a fresh directory without registering another
  application. Only the installed transaction worker may replace the app. }
function IsUpdateStage: Boolean;
begin
  Result := WizardSilent and (ExpandConstant('{param:CLOUSTRA_STAGE|0}') = '1');
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  { First installs must not replace an existing app or any existing directory.
    Updates use the app's signed, backed-up Windows update transaction. }
  if IsUpdateStage then
  begin
    if (ExtractFileName(ExpandConstant('{app}')) <> 'Cloustra-Update-Payload')
        or DirExists(ExpandConstant('{app}')) then
      Result := CustomMessage('CloustraExists');
    Exit;
  end;
  if DirExists(ExpandConstant('{app}')) or DirExists(ExpandConstant('{app}-uninstall'))
      or RegKeyExists(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{#CloustraAppId}_is1') then
    Result := CustomMessage('CloustraExists');
end;
