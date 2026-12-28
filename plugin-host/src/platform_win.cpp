#include "platform.h"
#include <filesystem>
#include <mutex>
#include "wide.h"
#include <avrt.h>
#include <bcrypt.h>
#include <dpapi.h>
#include <io.h>
#include <objbase.h>
#include <ole2.h>
#include <shellapi.h>
#include <shlobj.h>
#include <timeapi.h>
#pragma comment(lib, "avrt")
#pragma comment(lib, "bcrypt")
#pragma comment(lib, "crypt32")
#pragma comment(lib, "winmm")

namespace offscreen {
namespace {

HANDLE in = nullptr, out = nullptr;

bool writeAll(HANDLE to, const std::string& data) {
  for (size_t done = 0; done < data.size();) {
    DWORD n = 0;
    if (!WriteFile(to, data.data() + done, DWORD(std::min<size_t>(data.size() - done, 1 << 20)), &n, nullptr) || !n) return false;
    done += n;
  }
  return true;
}
size_t readSome(HANDLE from, char* to, size_t most) {
  DWORD n = 0;
  return ReadFile(from, to, DWORD(std::min<size_t>(most, 1 << 20)), &n, nullptr) ? n : 0;
}

// Windows ends everything in this job when the program ends, however that happens.
HANDLE family() {
  static HANDLE job = [] {
    HANDLE j = CreateJobObjectW(nullptr, nullptr);
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits {};
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    SetInformationJobObject(j, JobObjectExtendedLimitInformation, &limits, sizeof limits);
    return j;
  }();
  return job;
}

class WinChild : public Child {
 public:
  WinChild(PROCESS_INFORMATION p, HANDLE to, HANDLE from) : process_(p.hProcess), id_(p.dwProcessId), to_(to), from_(from) {}
  ~WinChild() override { kill(), WaitForSingleObject(process_, 5000), CloseHandle(to_), CloseHandle(from_), CloseHandle(process_); }
  bool write(const std::string& data) override { return writeAll(to_, data); }
  size_t read(char* to, size_t most) override { return readSome(from_, to, most); }
  void kill() override { TerminateProcess(process_, 1); }
  bool showsWindow() const override {
    struct Search { DWORD id; bool found; } search { id_, false };
    EnumWindows([](HWND w, LPARAM p) -> BOOL {
      auto& s = *reinterpret_cast<Search*>(p);
      DWORD id = 0;
      GetWindowThreadProcessId(w, &id);
      s.found = s.found || (id == s.id && IsWindowVisible(w));
      return !s.found;
    }, reinterpret_cast<LPARAM>(&search));
    return search.found;
  }

 private:
  HANDLE process_;
  DWORD id_;
  HANDLE to_, from_;
};

// A hidden window receives the calls, because Windows delivers them even while a menu or a window frame is held.
class WinLoop : public Loop {
 public:
  WinLoop() {
    WNDCLASSW c {};
    c.lpfnWndProc = [](HWND w, UINT m, WPARAM a, LPARAM b) -> LRESULT {
      auto* self = reinterpret_cast<WinLoop*>(GetWindowLongPtrW(w, GWLP_USERDATA));
      if (self && (m == WM_APP || m == WM_TIMER)) {
        if (m == WM_TIMER) KillTimer(w, 1);
        else self->called_ = false;
        if (self->step_) self->step_();
        return 0;
      }
      return DefWindowProcW(w, m, a, b);
    };
    c.hInstance = GetModuleHandleW(nullptr), c.lpszClassName = L"OffscreenLoop";
    RegisterClassW(&c);
    window_ = CreateWindowW(c.lpszClassName, L"", 0, 0, 0, 0, 0, HWND_MESSAGE, nullptr, c.hInstance, nullptr);
    SetWindowLongPtrW(window_, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(this));
  }
  ~WinLoop() override { DestroyWindow(window_); }
  void run(std::function<void()> step) override {
    step_ = std::move(step);
    wake();
    for (MSG m; GetMessageW(&m, nullptr, 0, 0) > 0;) TranslateMessage(&m), DispatchMessageW(&m);
  }
  void wake() override { if (!called_.exchange(true)) PostMessageW(window_, WM_APP, 0, 0); }
  void wakeIn(int ms) override { SetTimer(window_, 1, UINT(ms), nullptr); }
  void stop() override { PostMessageW(window_, WM_QUIT, 0, 0); }

 private:
  HWND window_ = nullptr;
  std::function<void()> step_;
  std::atomic<bool> called_ { false };
};

std::wstring quoted(const std::wstring& s) {       // as CommandLineToArgvW reads it
  std::wstring out = L"\"";
  size_t slashes = 0;
  for (auto c : s) {
    if (c == L'\\') { ++slashes; continue; }
    out.append(c == L'"' ? 2 * slashes + 1 : slashes, L'\\'), slashes = 0, out += c;
  }
  return out.append(2 * slashes, L'\\') + L'"';
}

}  // namespace

std::unique_ptr<Child> startChild(const std::vector<std::string>& arguments) {
  SECURITY_ATTRIBUTES inherit { sizeof inherit, nullptr, TRUE };
  HANDLE childIn, to, from, childOut;
  if (!CreatePipe(&childIn, &to, &inherit, 1 << 20)) return nullptr;
  if (!CreatePipe(&from, &childOut, &inherit, 1 << 20)) { CloseHandle(childIn), CloseHandle(to); return nullptr; }
  SetHandleInformation(to, HANDLE_FLAG_INHERIT, 0), SetHandleInformation(from, HANDLE_FLAG_INHERIT, 0);

  wchar_t self[32768];
  GetModuleFileNameW(nullptr, self, 32768);
  auto line = quoted(self);
  for (auto& a : arguments) line += L" " + quoted(wide(a));

  // Only these two pipes go to the child. Those of another child would keep them open after its end.
  SIZE_T size = 0;
  InitializeProcThreadAttributeList(nullptr, 1, 0, &size);
  std::vector<char> room(size);
  STARTUPINFOEXW start {};
  start.lpAttributeList = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(room.data());
  InitializeProcThreadAttributeList(start.lpAttributeList, 1, 0, &size);
  HANDLE shared[] { childIn, childOut };
  UpdateProcThreadAttribute(start.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, shared, sizeof shared, nullptr, nullptr);
  start.StartupInfo.cb = sizeof start, start.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  start.StartupInfo.hStdInput = childIn, start.StartupInfo.hStdOutput = childOut;
  PROCESS_INFORMATION p {};
  BOOL ok = CreateProcessW(self, line.data(), nullptr, nullptr, TRUE, CREATE_NO_WINDOW | CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT, nullptr, nullptr, &start.StartupInfo, &p);
  DeleteProcThreadAttributeList(start.lpAttributeList);
  CloseHandle(childIn), CloseHandle(childOut);
  if (!ok) { CloseHandle(to), CloseHandle(from); return nullptr; }
  AssignProcessToJobObject(family(), p.hProcess);
  SetPriorityClass(p.hProcess, BELOW_NORMAL_PRIORITY_CLASS);  // the rest of the computer stays quick
  ResumeThread(p.hThread), CloseHandle(p.hThread);
  return std::make_unique<WinChild>(p, to, from);
}

void takePipes() {
  in = GetStdHandle(STD_INPUT_HANDLE), out = GetStdHandle(STD_OUTPUT_HANDLE);
  SetStdHandle(STD_INPUT_HANDLE, nullptr), SetStdHandle(STD_OUTPUT_HANDLE, nullptr);
  SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX | SEM_NOOPENFILEERRORBOX);  // a crash ends at once, without a question
  _set_abort_behavior(0, _WRITE_ABORT_MSG | _CALL_REPORTFAULT);
  OleInitialize(nullptr);                          // for the plugins
}
bool pipeWrite(const std::string& data) {
  static std::mutex lock;
  std::lock_guard guard(lock);
  return writeAll(out, data);
}
size_t pipeRead(char* to, size_t most) { return readSome(in, to, most); }

std::unique_ptr<Loop> makeLoop() { return std::make_unique<WinLoop>(); }

struct WinPace : Pace {
  WinPace() {
    DWORD task = 0;
    AvSetMmThreadCharacteristicsW(L"Pro Audio", &task);
    timer_ = CreateWaitableTimerExW(nullptr, nullptr, CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, TIMER_ALL_ACCESS);
    if (!timer_) timer_ = CreateWaitableTimerExW(nullptr, nullptr, 0, TIMER_ALL_ACCESS), timeBeginPeriod(1);  // Windows before 2018
  }
  ~WinPace() override { CloseHandle(timer_); }
  void until(std::chrono::steady_clock::time_point t) override {
    LARGE_INTEGER wait;
    wait.QuadPart = -std::chrono::duration_cast<std::chrono::nanoseconds>(t - std::chrono::steady_clock::now()).count() / 100;
    if (wait.QuadPart < 0 && SetWaitableTimer(timer_, &wait, 0, nullptr, nullptr, FALSE)) WaitForSingleObject(timer_, 100);
  }
  HANDLE timer_;
};
std::unique_ptr<Pace> makePace() { return std::make_unique<WinPace>(); }
void hurry(bool yes) {
  SetPriorityClass(GetCurrentProcess(), yes ? HIGH_PRIORITY_CLASS : BELOW_NORMAL_PRIORITY_CLASS);
  PROCESS_POWER_THROTTLING_STATE s { PROCESS_POWER_THROTTLING_CURRENT_VERSION, yes ? PROCESS_POWER_THROTTLING_EXECUTION_SPEED : 0ul, 0 };  // no slow cores for a program without a window
  SetProcessInformation(GetCurrentProcess(), ProcessPowerThrottling, &s, sizeof s);
}

std::string dataFolder() {
  wchar_t set[32768];
  std::filesystem::path folder;
  if (GetEnvironmentVariableW(L"OFFSCREEN_PLUGINS_DATA", set, 32768)) folder = set;
  else {
    PWSTR local = nullptr;
    if (FAILED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &local))) throw Error("Windows has no folder for the files of this program");
    folder = std::filesystem::path(local) / L"Offscreen Plugins";
    CoTaskMemFree(local);
  }
  std::filesystem::create_directories(folder);
  return narrow(folder.wstring());
}
std::string computerName() {
  wchar_t name[256];
  DWORD size = 256;
  return GetComputerNameExW(ComputerNameDnsHostname, name, &size) ? narrow(name) : "Windows PC";
}
std::string randomBytes(size_t count) {
  std::string s(count, 0);
  if (BCryptGenRandom(nullptr, reinterpret_cast<PUCHAR>(s.data()), ULONG(count), BCRYPT_USE_SYSTEM_PREFERRED_RNG)) throw Error("Windows gave no random numbers");
  return s;
}

namespace {
template <class F> std::string through(F f, const std::string& s) {
  DATA_BLOB from { DWORD(s.size()), reinterpret_cast<BYTE*>(const_cast<char*>(s.data())) }, to {};
  if (s.empty() || !f(&from, &to)) return {};
  std::string result(reinterpret_cast<char*>(to.pbData), to.cbData);
  LocalFree(to.pbData);
  return result;
}
}  // namespace
std::string sealed(const std::string& s) {
  std::string hex;
  for (unsigned char c : through([](DATA_BLOB* a, DATA_BLOB* b) { return CryptProtectData(a, nullptr, nullptr, nullptr, nullptr, CRYPTPROTECT_UI_FORBIDDEN, b); }, s))
    hex += "0123456789abcdef"[c >> 4], hex += "0123456789abcdef"[c & 15];
  return hex;
}
std::string unsealed(const std::string& hex) {
  std::string s;
  for (size_t i = 0; i + 1 < hex.size(); i += 2) s += char(std::strtol(hex.substr(i, 2).c_str(), nullptr, 16));
  return through([](DATA_BLOB* a, DATA_BLOB* b) { return CryptUnprotectData(a, nullptr, nullptr, nullptr, nullptr, CRYPTPROTECT_UI_FORBIDDEN, b); }, s);
}

Power power() {
  SYSTEM_POWER_STATUS s {};
  if (!GetSystemPowerStatus(&s)) return {};
  bool battery = s.BatteryFlag != 255 && !(s.BatteryFlag & 128);
  return { s.ACLineStatus != 0, s.SystemStatusFlag == 1, battery, s.BatteryLifePercent <= 100 ? s.BatteryLifePercent : 0 };  // an unknown charge counts as low
}
bool keepAwake(bool yes) {
  static HANDLE request = [] {
    REASON_CONTEXT why {};
    why.Version = POWER_REQUEST_CONTEXT_VERSION, why.Flags = POWER_REQUEST_CONTEXT_SIMPLE_STRING;
    why.Reason.SimpleReasonString = const_cast<LPWSTR>(L"Plays plugins for the Offscreen Studio");  // "powercfg /requests" shows it
    return PowerCreateRequest(&why);
  }();
  if (request == INVALID_HANDLE_VALUE) return false;
  return yes ? PowerSetRequest(request, PowerRequestSystemRequired) : PowerClearRequest(request, PowerRequestSystemRequired);
}

void openInBrowser(const std::string& url) {
  if (GetEnvironmentVariableW(L"OFFSCREEN_PLUGINS_BROWSER", nullptr, 0)) { std::printf("open %s\n", url.c_str()), std::fflush(stdout); return; }  // the tests log in by themselves
  ShellExecuteW(nullptr, L"open", wide(url).c_str(), nullptr, nullptr, SW_SHOWNORMAL);
}

std::vector<std::string> arguments(int, char**) {
  int count = 0;
  auto** words = CommandLineToArgvW(GetCommandLineW(), &count);
  std::vector<std::string> out;
  for (int i = 1; i < count; ++i) out.push_back(narrow(words[i]));
  LocalFree(words);
  return out;
}

}  // namespace offscreen
