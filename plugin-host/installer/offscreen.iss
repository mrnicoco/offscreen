; Installs the plugin program for one person, without administrator rights. Inno Setup 6 makes it:
;   ISCC "/DVersion=2026-12-28 f2128a5" "/DFrom=C:\...\build\Release" offscreen.iss
#ifndef Version
  #define Version "own build"
#endif
#ifndef From
  #define From "..\..\build\Release"
#endif
#define Name "Offscreen Plugins"
#define Exe "offscreen-plugins.exe"

[Setup]
AppId={{6E0B7C53-52C3-4C55-9E3C-0D1D4F6C9A27}
AppName={#Name}
AppVersion={#Version}
AppVerName={#Name}
AppPublisher=Offscreen
AppPublisherURL=https://github.com/mrnicoco/offscreen
#if Version != "own build"
VersionInfoVersion={#Copy(Version, 1, 4)}.{#Copy(Version, 6, 2)}.{#Copy(Version, 9, 2)}
#endif
VersionInfoTextVersion={#Version}
VersionInfoProductTextVersion={#Version}
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
DefaultDirName={userpf}\{#Name}
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableFinishedPage=yes
CloseApplications=no
OutputDir={#From}
OutputBaseFilename=offscreen-plugins-setup
SetupIconFile=..\src\offscreen.ico
WizardSmallImageFile=logo.bmp
WizardStyle=modern
UninstallDisplayIcon={app}\{#Exe}
Compression=lzma2
SolidCompression=yes

[Files]
Source: "{#From}\{#Exe}"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{userprograms}\{#Name}"; Filename: "{app}\{#Exe}"

[Run]
Filename: "{app}\{#Exe}"; Flags: nowait; Check: not WizardSilent
Filename: "{app}\{#Exe}"; Parameters: "quiet"; Flags: nowait; Check: WizardSilent

[Code]
const
  RunKey = 'Software\Microsoft\Windows\CurrentVersion\Run';
  WM_COMMAND = $0111;
  Quit = 108;  // kQuit in tray_win.cpp, as if the person chose "Quit" beside the clock

// Also ends a program that was started from another folder, as before there was an installer.
function EndProgram: Boolean;
var
  Window: HWND;
  I, Code: Integer;
begin
  Window := FindWindowByClassName('OffscreenPlugins');
  if Window <> 0 then begin
    PostMessage(Window, WM_COMMAND, Quit, 0);
    for I := 1 to 50 do begin
      if FindWindowByClassName('OffscreenPlugins') = 0 then break;
      Sleep(100);
    end;
  end;
  // One that hangs, or that has no window. It answers 128 when there is none.
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/f /im {#Exe}', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Sleep(300);  // Windows lets go of the file a moment later
  Result := FindWindowByClassName('OffscreenPlugins') = 0;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  if not EndProgram then Result := 'The old program is still running. Quit it with its icon beside the clock, then try again.';
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  // "Start with Windows" is a choice in the program. Where it is on, it has to start this copy.
  if (CurStep = ssPostInstall) and RegValueExists(HKCU, RunKey, '{#Name}') then
    RegWriteStringValue(HKCU, RunKey, '{#Name}', ExpandConstant('"{app}\{#Exe}" quiet'));
end;

function InitializeUninstall: Boolean;
begin
  Result := EndProgram;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep <> usPostUninstall then exit;
  RegDeleteValue(HKCU, RunKey, '{#Name}');
  if not UninstallSilent then
    if MsgBox('Also delete the login, the list of plugins and the log? Your projects are on the server and stay.', mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
      DelTree(ExpandConstant('{localappdata}\{#Name}'), True, True, True);
end;
