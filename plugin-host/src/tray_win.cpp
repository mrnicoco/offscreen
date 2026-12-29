// The icon beside the clock, and the one question that the program asks: the address of the server.
#include "tray.h"
#include <algorithm>
#include <memory>
#include "host.h"
#include "log.h"
#include "wide.h"
#include <commctrl.h>
#include <shellapi.h>

namespace offscreen {
namespace {

constexpr const wchar_t* kName = L"Offscreen Plugins";
constexpr const wchar_t* kRun = L"Software\\Microsoft\\Windows\\CurrentVersion\\Run";
constexpr UINT kIcon = WM_APP + 1, kStatus = WM_APP + 2, kShow = WM_APP + 3, kSearch = WM_APP + 4, kLogged = WM_APP + 5, kAwake = WM_APP + 6;
enum { kField = 100, kConnect, kLine, kStart, kOpen, kScan, kSettings, kLog, kQuit = 108, kStay, kBattery, kSleep, kUpdate };  // the installer says kQuit too

std::wstring self() { wchar_t s[32768]; GetModuleFileNameW(nullptr, s, 32768); return s; }

bool startsWithWindows() { return RegGetValueW(HKEY_CURRENT_USER, kRun, kName, RRF_RT_REG_SZ, nullptr, nullptr, nullptr) == ERROR_SUCCESS; }
void startWithWindows(bool yes) {
  auto line = L"\"" + self() + L"\" quiet";
  if (yes) RegSetKeyValueW(HKEY_CURRENT_USER, kRun, kName, REG_SZ, line.c_str(), DWORD((line.size() + 1) * sizeof(wchar_t)));
  else RegDeleteKeyValueW(HKEY_CURRENT_USER, kRun, kName);
}

// "studio.example.com" is enough. Without HTTPS only this computer is accepted, because the login would be readable.
std::string addressFrom(std::string s) {
  while (!s.empty() && (s.back() == '/' || s.back() == ' ')) s.pop_back();
  s.erase(0, s.find_first_not_of(' ') == std::string::npos ? s.size() : s.find_first_not_of(' '));
  if (s.empty()) return s;
  if (s.find("://") == std::string::npos) s = (s.rfind("localhost", 0) == 0 || s.rfind("127.0.0.1", 0) == 0 ? "http://" : "https://") + s;
  auto end = s.find('/', s.find("://") + 3);
  if (end != std::string::npos) s.resize(end);
  bool local = s.rfind("http://localhost", 0) == 0 || s.rfind("http://127.0.0.1", 0) == 0;
  return local || s.rfind("https://", 0) == 0 ? s : std::string();
}

class Tray {
 public:
  int run(bool quiet) {
    HANDLE only = CreateMutexW(nullptr, TRUE, L"OffscreenPluginsOnlyOne");
    if (only && GetLastError() == ERROR_ALREADY_EXISTS) {
      if (HWND other = FindWindowW(L"OffscreenPlugins", nullptr); other && !quiet) AllowSetForegroundWindow(ASFW_ANY), PostMessageW(other, kShow, 0, 0);
      return 0;
    }
    WNDCLASSW c {};
    c.lpfnWndProc = [](HWND w, UINT m, WPARAM a, LPARAM b) -> LRESULT {
      auto* t = reinterpret_cast<Tray*>(GetWindowLongPtrW(w, GWLP_USERDATA));
      return t ? t->heard(w, m, a, b) : DefWindowProcW(w, m, a, b);
    };
    c.hInstance = GetModuleHandleW(nullptr), c.lpszClassName = L"OffscreenPlugins", c.hbrBackground = HBRUSH(COLOR_WINDOW + 1);
    c.hCursor = LoadCursorW(nullptr, IDC_ARROW), c.hIcon = LoadIconW(c.hInstance, MAKEINTRESOURCEW(1));
    RegisterClassW(&c);
    INITCOMMONCONTROLSEX bars { sizeof bars, ICC_PROGRESS_CLASS };
    InitCommonControlsEx(&bars);
    dpi_ = GetDpiForSystem();
    icon_ = HICON(LoadImageW(c.hInstance, MAKEINTRESOURCEW(1), IMAGE_ICON, GetSystemMetricsForDpi(SM_CXSMICON, dpi_), GetSystemMetricsForDpi(SM_CYSMICON, dpi_), 0));
    RECT r { 0, 0, px(560), px(516) };
    AdjustWindowRectExForDpi(&r, WS_CAPTION | WS_SYSMENU, FALSE, 0, dpi_);
    window_ = CreateWindowW(c.lpszClassName, kName, WS_CAPTION | WS_SYSMENU, CW_USEDEFAULT, CW_USEDEFAULT, r.right - r.left, r.bottom - r.top, nullptr, nullptr, c.hInstance, nullptr);
    SetWindowLongPtrW(window_, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(this));
    NONCLIENTMETRICSW metrics { sizeof metrics };
    SystemParametersInfoForDpi(SPI_GETNONCLIENTMETRICS, sizeof metrics, &metrics, 0, dpi_);
    font_ = CreateFontIndirectW(&metrics.lfMessageFont);
    add(L"STATIC", L"Address of your Offscreen server", 0, 20, 16, 380, 20, 0);
    field_ = add(L"EDIT", L"", WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL, 20, 40, 410, 26, kField);
    SendMessageW(field_, EM_SETCUEBANNER, TRUE, LPARAM(L"studio.example.com"));
    add(L"BUTTON", L"Connect", BS_DEFPUSHBUTTON | WS_TABSTOP, 440, 40, 100, 26, kConnect);
    line_ = add(L"STATIC", L"Not connected", 0, 20, 80, 520, 36, kLine);
    search_ = add(L"STATIC", L"", SS_NOPREFIX | SS_ENDELLIPSIS, 20, 116, 520, 20, 0);
    bar_ = add(PROGRESS_CLASSW, L"", 0, 20, 140, 520, 8, 0);
    SendMessageW(bar_, PBM_SETRANGE32, 0, 1000);
    add(L"STATIC", L"Keep this PC awake", 0, 20, 392, 140, 20, 0);
    stay_ = add(L"COMBOBOX", L"", CBS_DROPDOWNLIST | WS_VSCROLL | WS_TABSTOP, 165, 388, 375, 200, kStay);
    for (auto words : { L"No, Windows decides", L"While it is used, and 10 minutes longer", L"Until 2 hours after the last use", L"Until 8 hours after the last use", L"As long as this program is connected" })
      SendMessageW(stay_, CB_ADDSTRING, 0, LPARAM(words));  // in the order of AwakeWish::kChoices
    battery_ = add(L"BUTTON", L"Also on battery, until 20 % are left", BS_AUTOCHECKBOX | WS_TABSTOP, 165, 418, 375, 24, kBattery);
    awakeLine_ = add(L"STATIC", L"", SS_NOPREFIX | SS_ENDELLIPSIS, 20, 446, 520, 20, 0);
    start_ = add(L"BUTTON", L"Start with Windows", BS_AUTOCHECKBOX | WS_TABSTOP, 20, 476, 180, 24, kStart);
    update_ = add(L"BUTTON", L"Update automatically", BS_AUTOCHECKBOX | WS_TABSTOP | (Updater::can() ? 0 : WS_DISABLED), 210, 476, 200, 24, kUpdate);
    lines_ = add(L"EDIT", L"", WS_BORDER | WS_VSCROLL | WS_TABSTOP | ES_MULTILINE | ES_READONLY | ES_AUTOVSCROLL, 20, 160, 520, 215, 0);
    SendMessageW(lines_, EM_SETLIMITTEXT, 0, 0);
    add(L"BUTTON", L"Open the log", WS_TABSTOP, 420, 474, 120, 26, kLog);
    SendMessageW(start_, BM_SETCHECK, startsWithWindows() ? BST_CHECKED : BST_UNCHECKED, 0);

    restarted_ = RegisterWindowMessageW(L"TaskbarCreated");
    showIcon();
    auto folder = dataFolder();
    auto settings = Settings::load(folder);
    server_ = settings.server;
    SendMessageW(update_, BM_SETCHECK, Updater::can() && settings.updates ? BST_CHECKED : BST_UNCHECKED, 0);
    SetWindowTextW(field_, wide(server_).c_str());
    startLog(folder, [w = window_](const std::string& s) { PostMessageW(w, kLogged, 0, LPARAM(new std::wstring(wide(s)))); });
    host_ = std::make_unique<Host>(folder, [w = window_](const std::string& s) { PostMessageW(w, kStatus, 0, LPARAM(new std::wstring(wide(s)))); },
      [w = window_](const std::string& s, double done) { PostMessageW(w, kSearch, WPARAM(done * 1000), LPARAM(new std::wstring(wide(s)))); },
      [w = window_](const std::string& s, bool keeps) { PostMessageW(w, kAwake, keeps, LPARAM(new std::wstring(wide(s)))); });
    showWish();
    if (server_.empty() || !quiet) show();
    for (MSG m; GetMessageW(&m, nullptr, 0, 0) > 0;)
      if (!IsDialogMessageW(window_, &m)) TranslateMessage(&m), DispatchMessageW(&m);
    Shell_NotifyIconW(NIM_DELETE, &data_);
    std::_Exit(0);                               // the processes of the plugins end with this one
  }

 private:
  int px(int x) const { return MulDiv(x, int(dpi_), 96); }
  HWND add(const wchar_t* kind, const wchar_t* words, DWORD style, int x, int y, int w, int h, int id) {
    HWND c = CreateWindowW(kind, words, WS_CHILD | WS_VISIBLE | style, px(x), px(y), px(w), px(h), window_, HMENU(INT_PTR(id)), GetModuleHandleW(nullptr), nullptr);
    SendMessageW(c, WM_SETFONT, WPARAM(font_), TRUE);
    return c;
  }
  void show() { ShowWindow(window_, SW_SHOWNORMAL), SetForegroundWindow(window_); }
  void showIcon() {
    data_ = { sizeof data_ };
    data_.hWnd = window_, data_.uID = 1, data_.uFlags = NIF_ICON | NIF_MESSAGE | NIF_TIP, data_.uCallbackMessage = kIcon, data_.hIcon = icon_;
    wcscpy_s(data_.szTip, kName);
    Shell_NotifyIconW(NIM_ADD, &data_);
  }

  void showWish() {
    auto wish = host_->awake().wish();
    auto at = std::find(std::begin(AwakeWish::kChoices), std::end(AwakeWish::kChoices), wish.minutes) - std::begin(AwakeWish::kChoices);
    SendMessageW(stay_, CB_SETCURSEL, WPARAM(at), 0);
    SendMessageW(battery_, BM_SETCHECK, wish.onBattery ? BST_CHECKED : BST_UNCHECKED, 0);
    EnableWindow(battery_, wish.minutes != AwakeWish::kNever && power().battery);
  }
  void wishAwake() {
    auto at = SendMessageW(stay_, CB_GETCURSEL, 0, 0);
    if (at < 0) return;
    host_->awake().wish({ AwakeWish::kChoices[at], SendMessageW(battery_, BM_GETCHECK, 0, 0) == BST_CHECKED });
    showWish();
  }

  void tip() {                                   // what the mouse shows over the icon, 127 letters at most
    wcsncpy_s(data_.szTip, ((searching_ ? found_ : std::wstring(kName)) + (keeps_ ? L"\nKeeps this PC awake\n" : L"\n") + status_).c_str(), _TRUNCATE);
    Shell_NotifyIconW(NIM_MODIFY, &data_);
  }
  static std::wstring doubled(std::wstring s) {  // a menu underlines the letter after a single &
    for (size_t i = 0; (i = s.find(L'&', i)) != std::wstring::npos; i += 2) s.insert(i, 1, L'&');
    return s;
  }

  void menu() {
    HMENU m = CreatePopupMenu();
    AppendMenuW(m, MF_GRAYED, 0, status_.c_str());
    if (!found_.empty()) AppendMenuW(m, MF_GRAYED, 0, doubled(found_).c_str());
    AppendMenuW(m, MF_SEPARATOR, 0, nullptr);
    AppendMenuW(m, server_.empty() ? MF_GRAYED : 0, kOpen, L"Open Offscreen");
    AppendMenuW(m, searching_ ? MF_GRAYED : 0, kScan, L"Look for new plugins");
    if (keeps_) AppendMenuW(m, 0, kSleep, L"Let this PC sleep again");
    AppendMenuW(m, 0, kSettings, L"Settings");
    AppendMenuW(m, 0, kLog, L"Open the log");
    AppendMenuW(m, MF_SEPARATOR, 0, nullptr);
    AppendMenuW(m, 0, kQuit, L"Quit");
    POINT p;
    GetCursorPos(&p);
    SetForegroundWindow(window_);                // or the menu would stay when the person clicks elsewhere
    TrackPopupMenu(m, TPM_RIGHTBUTTON, p.x, p.y, 0, window_, nullptr);
    DestroyMenu(m);
  }

  void connect() {
    wchar_t words[1024];
    GetWindowTextW(field_, words, 1024);
    auto server = addressFrom(narrow(words));
    if (server.empty()) return void(SetWindowTextW(line_, L"This is not an address. It looks like studio.example.com"));
    server_ = server;
    SetWindowTextW(field_, wide(server).c_str());
    host_->connect(server);
  }

  LRESULT heard(HWND w, UINT m, WPARAM a, LPARAM b) {
    if (m == restarted_) showIcon();             // Explorer started again and lost the icons
    if (m == kShow) show();
    if (m == kIcon && LOWORD(b) == WM_LBUTTONUP) show();
    if (m == kIcon && LOWORD(b) == WM_RBUTTONUP) menu();
    if (m == kStatus) {
      std::unique_ptr<std::wstring> words(reinterpret_cast<std::wstring*>(b));
      status_ = *words;
      SetWindowTextW(line_, words->c_str());
      tip();
      return 0;
    }
    if (m == kLogged) {
      std::unique_ptr<std::wstring> words(reinterpret_cast<std::wstring*>(b));
      if (SendMessageW(lines_, EM_GETLINECOUNT, 0, 0) > 500) {  // the file has the rest
        SendMessageW(lines_, EM_SETSEL, 0, SendMessageW(lines_, EM_LINEINDEX, 250, 0));
        SendMessageW(lines_, EM_REPLACESEL, FALSE, LPARAM(L""));
      }
      auto end = WPARAM(GetWindowTextLengthW(lines_));
      SendMessageW(lines_, EM_SETSEL, end, LPARAM(end));
      SendMessageW(lines_, EM_REPLACESEL, FALSE, LPARAM(((end ? L"\r\n" : L"") + *words).c_str()));
      return 0;
    }
    if (m == kSearch) {
      std::unique_ptr<std::wstring> words(reinterpret_cast<std::wstring*>(b));
      found_ = *words, searching_ = a < 1000;
      SetWindowTextW(search_, words->c_str());
      SendMessageW(bar_, PBM_SETPOS, a, 0);
      ShowWindow(bar_, searching_ ? SW_SHOWNA : SW_HIDE);
      tip();
      return 0;
    }
    if (m == kAwake) {
      std::unique_ptr<std::wstring> words(reinterpret_cast<std::wstring*>(b));
      keeps_ = a != 0;
      SetWindowTextW(awakeLine_, words->c_str());
      tip();
      return 0;
    }
    if (m == WM_POWERBROADCAST && a == PBT_APMRESUMESUSPEND && host_) host_->awake().woke();
    if (m == WM_COMMAND) switch (LOWORD(a)) {
      case IDOK: case kConnect: connect(); break;
      case kStart: startWithWindows(SendMessageW(start_, BM_GETCHECK, 0, 0) == BST_CHECKED); break;
      case kUpdate: host_->update(SendMessageW(update_, BM_GETCHECK, 0, 0) == BST_CHECKED); break;
      case kStay: if (HIWORD(a) == CBN_SELCHANGE) wishAwake(); break;
      case kBattery: wishAwake(); break;
      case kSleep: SendMessageW(stay_, CB_SETCURSEL, 0, 0), wishAwake(); break;
      case kOpen: openInBrowser(server_); break;
      case kScan: host_->scan(); break;
      case kSettings: show(); break;
      case kLog: ShellExecuteW(nullptr, L"open", wide(logFile()).c_str(), nullptr, nullptr, SW_SHOWNORMAL); break;
      case kQuit: PostQuitMessage(0); break;
    }
    if (m == WM_CLOSE) return ShowWindow(w, SW_HIDE), 0;  // it goes on beside the clock
    if (m == WM_CTLCOLORSTATIC) return LRESULT(GetSysColorBrush(COLOR_WINDOW));
    return DefWindowProcW(w, m, a, b);
  }

  HWND window_ = nullptr, field_ = nullptr, line_ = nullptr, search_ = nullptr, lines_ = nullptr, bar_ = nullptr, start_ = nullptr, stay_ = nullptr, battery_ = nullptr, awakeLine_ = nullptr, update_ = nullptr;
  HFONT font_ = nullptr;
  HICON icon_ = nullptr;
  UINT dpi_ = 96, restarted_ = 0;
  NOTIFYICONDATAW data_ {};
  std::wstring status_ = L"Not connected", found_;
  bool searching_ = false;                       // for plugins
  bool keeps_ = false;                           // this PC awake
  std::string server_;
  std::unique_ptr<Host> host_;
};

}  // namespace

int tray(bool quiet) { return (new Tray)->run(quiet); }

}  // namespace offscreen
