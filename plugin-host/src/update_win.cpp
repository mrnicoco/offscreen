// A copy of the old program starts the installer of the new one, and stays until the new one works.
#include "update.h"
#include <filesystem>
#include <fstream>
#include "log.h"
#include "platform.h"
#include "wide.h"

namespace offscreen {
namespace {

namespace fs = std::filesystem;

fs::path self() { wchar_t s[32768]; GetModuleFileNameW(nullptr, s, 32768); return s; }

HANDLE start(const fs::path& program, const std::wstring& words, const fs::path& in) {
  auto line = L"\"" + program.wstring() + L"\" " + words;
  STARTUPINFOW info {};
  info.cb = sizeof info;
  PROCESS_INFORMATION p {};
  if (!CreateProcessW(program.c_str(), line.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, in.c_str(), &info, &p)) return nullptr;
  CloseHandle(p.hThread);
  return p.hProcess;
}
// The exit code, or -1 if it does not start or does not end.
int run(const fs::path& program, const std::wstring& words, const fs::path& in, DWORD milliseconds) {
  HANDLE p = start(program, words, in);
  if (!p) return -1;
  DWORD code = DWORD(-1);
  if (WaitForSingleObject(p, milliseconds) == WAIT_OBJECT_0) GetExitCodeProcess(p, &code);
  else TerminateProcess(p, 1);
  CloseHandle(p);
  return int(code);
}

}  // namespace

bool Updater::can() {
  static const bool yes = fs::exists(self().replace_filename(L"unins000.exe"));
  return yes;
}

bool startUpdate(const std::string& folder, const std::string& version) {
  fs::path in = wide(folder), before = in / L"before.exe";
  std::error_code e;
  fs::copy_file(self(), before, fs::copy_options::overwrite_existing, e);
  if (e) { log("Could not keep a copy of this version: " + e.message()); return false; }
  fs::remove(in / L"started.txt", e);
  HANDLE p = start(before, L"update \"" + wide(version) + L"\" \"" + self().wstring() + L"\"", in);
  if (p) CloseHandle(p);
  return p != nullptr;
}

int finishUpdate(const std::string& version, const std::string& program) {
  fs::path in = self().parent_path(), to = wide(program), setup = in / L"offscreen-plugins-setup.exe";
  startLog(dataFolder(), {});
  auto code = run(setup, L"/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /LOG=\"" + (in / L"setup.log").wstring() + L"\"", in, 300'000);
  for (int i = 0; code == 0 && i < 120; ++i) {
    std::string started;
    std::getline(std::ifstream(in / L"started.txt", std::ios::binary), started);
    if (started == version) {
      std::error_code e;
      fs::remove(setup, e);
      log("Updated to version " + version);
      return 0;
    }
    Sleep(500);
  }
  log("Version " + version + (code == 0 ? " did not start" : " could not be installed (" + std::to_string(code) + ")") + ", so the one before is back");
  std::ofstream(in / L"failed.txt", std::ios::binary) << version;
  wchar_t system[MAX_PATH];
  GetSystemDirectoryW(system, MAX_PATH);
  run(fs::path(system) / L"taskkill.exe", L"/f /im \"" + to.filename().wstring() + L"\"", in, 30'000);
  std::error_code e;
  for (int i = 0; i < 20; ++i) {                  // Windows lets go of the file a moment later
    fs::copy_file(self(), to, fs::copy_options::overwrite_existing, e);
    if (!e) break;
    Sleep(500);
  }
  if (e) log("The one before could not be put back: " + e.message());
  if (HANDLE p = start(to, L"quiet", to.parent_path())) CloseHandle(p);
  return 1;
}

}  // namespace offscreen
