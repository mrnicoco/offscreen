#include "screen.h"
#include <algorithm>
#include <cmath>
#include <map>
#include "window.h"
#include "wide.h"
#include <dwmapi.h>
#include <objbase.h>
#include <shlwapi.h>
#include <wincodec.h>
#include <wrl/client.h>
#pragma comment(lib, "dwmapi")
#pragma comment(lib, "shlwapi")
#pragma comment(lib, "windowscodecs")

namespace offscreen {
namespace {

using Microsoft::WRL::ComPtr;

void must(HRESULT r) { if (FAILED(r)) throw Error("Windows could not make a picture of the window"); }

bool isOurs(HWND w) {
  DWORD id = 0;
  return w && GetWindowThreadProcessId(w, &id) && id == GetCurrentProcessId();
}
bool isPluginWindow(HWND w) {
  wchar_t name[64] {};
  return GetClassNameW(w, name, 64) && std::wstring(name) == kPluginWindow;
}

// Something that Windows can draw in, with pixels that we can read.
class Paper {
 public:
  Paper(int wide, int high) : count_(size_t(wide) * size_t(high)) {
    BITMAPINFO b {};
    b.bmiHeader = { sizeof b.bmiHeader, wide, -high, 1, 32, BI_RGB, 0, 0, 0, 0, 0 };
    void* bits = nullptr;
    dc = CreateCompatibleDC(nullptr), map_ = CreateDIBSection(dc, &b, DIB_RGB_COLORS, &bits, nullptr, 0);
    if (!map_) { DeleteDC(dc); throw Error("Windows could not make a picture of the window"); }
    old_ = SelectObject(dc, map_), bits_ = static_cast<uint32_t*>(bits);
  }
  ~Paper() { SelectObject(dc, old_), DeleteObject(map_), DeleteDC(dc); }
  Paper(const Paper&) = delete;
  std::vector<uint32_t> pixels() const {
    GdiFlush();
    std::vector<uint32_t> out(bits_, bits_ + count_);
    for (auto& p : out) p &= 0xFFFFFF;
    return out;
  }
  HDC dc;

 private:
  HBITMAP map_;
  HGDIOBJ old_;
  uint32_t* bits_;
  size_t count_;
};

class WinScreen : public Screen {
 public:
  explicit WinScreen(HWND w) : window_(w) {}

  // While somebody looks, the window stays above the others, because a click must reach it and nothing else.
  void begin() override {
    if (IsIconic(window_)) ShowWindowAsync(window_, SW_RESTORE);
    RECT r;
    MONITORINFO m { sizeof m, {}, {}, 0 };
    if (!GetWindowRect(window_, &r) || !GetMonitorInfoW(MonitorFromWindow(window_, MONITOR_DEFAULTTONEAREST), &m)) return;
    auto x = std::max(m.rcWork.left, std::min(r.left, m.rcWork.right - (r.right - r.left)));
    auto y = std::max(m.rcWork.top, std::min(r.top, m.rcWork.bottom - (r.bottom - r.top)));
    SetWindowPos(window_, HWND_TOPMOST, x, y, 0, 0, SWP_NOSIZE | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS);
  }
  void end() override { SetWindowPos(window_, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS); }

  std::vector<Pane> look() override {
    RECT r;
    POINT zero {};
    if (!GetClientRect(window_, &r) || !ClientToScreen(window_, &zero) || IsIconic(window_) || r.right < 1 || r.bottom < 1) return {};
    SetThreadExecutionState(ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED);  // somebody is there, although they don't touch this computer
    std::vector<Pane> out;
    {
      Paper paper(r.right, r.bottom);
      if (!PrintWindow(window_, paper.dc, PW_CLIENTONLY | PW_RENDERFULLCONTENT)) return {};  // also what another window covers
      out.push_back({ id(window_), { 0, 0, r.right, r.bottom }, paper.pixels() });
    }
    struct Search { HWND main; std::vector<HWND> found; } search { window_, {} };
    EnumWindows([](HWND w, LPARAM p) -> BOOL {
      auto& s = *reinterpret_cast<Search*>(p);
      if (w != s.main && isOurs(w) && IsWindowVisible(w) && !IsIconic(w) && !isPluginWindow(w)) s.found.push_back(w);
      return TRUE;
    }, reinterpret_cast<LPARAM>(&search));
    std::reverse(search.found.begin(), search.found.end());  // the one in front comes last
    for (auto w : search.found) {
      auto owner = GetAncestor(w, GA_ROOTOWNER);
      if (owner != window_ && isPluginWindow(owner)) continue;  // it belongs to another plugin
      DWORD cloaked = 0;
      if (SUCCEEDED(DwmGetWindowAttribute(w, DWMWA_CLOAKED, &cloaked, sizeof cloaked)) && cloaked) continue;
      RECT at;
      if (FAILED(DwmGetWindowAttribute(w, DWMWA_EXTENDED_FRAME_BOUNDS, &at, sizeof at)) && !GetWindowRect(w, &at)) continue;
      int wide = at.right - at.left, high = at.bottom - at.top;
      DWORD_PTR hit = HTCLIENT;                    // a shadow lets every click through
      SendMessageTimeoutW(w, WM_NCHITTEST, 0, MAKELPARAM(at.left + wide / 2, at.top + high / 2), SMTO_ABORTIFHUNG, 50, &hit);
      if (wide < 8 || high < 8 || LRESULT(hit) == HTTRANSPARENT || out.size() > 12) continue;
      Paper paper(wide, high);
      auto screen = GetDC(nullptr);                // these are in front, and may be partly transparent
      bool good = BitBlt(paper.dc, 0, 0, wide, high, screen, at.left, at.top, SRCCOPY | CAPTUREBLT);
      ReleaseDC(nullptr, screen);
      if (good) out.push_back({ id(w), { at.left - zero.x, at.top - zero.y, wide, high }, paper.pixels() });
    }
    return out;
  }

  std::string picture(const Pane& pane, const Area& part) override {
    if (!maker_) {
      CoInitializeEx(nullptr, COINIT_MULTITHREADED);
      must(CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&maker_)));
    }
    UINT row = UINT(part.wide * 3);
    std::vector<BYTE> colours(size_t(row) * size_t(part.high));
    for (int y = 0; y < part.high; ++y) {
      auto* from = &pane.pixels[size_t(part.y + y) * size_t(pane.at.wide) + size_t(part.x)];
      auto* to = &colours[size_t(y) * row];
      for (int x = 0; x < part.wide; ++x, to += 3) to[0] = BYTE(from[x]), to[1] = BYTE(from[x] >> 8), to[2] = BYTE(from[x] >> 16);
    }
    ComPtr<IStream> out;
    ComPtr<IWICBitmapEncoder> file;
    ComPtr<IWICBitmapFrameEncode> frame;
    ComPtr<IPropertyBag2> options;
    out.Attach(SHCreateMemStream(nullptr, 0));
    if (!out) throw Error("there is no memory left for a picture");
    must(maker_->CreateEncoder(GUID_ContainerFormatJpeg, nullptr, &file));
    must(file->Initialize(out.Get(), WICBitmapEncoderNoCache));
    must(file->CreateNewFrame(&frame, &options));
    PROPBAG2 names[2] {};
    names[0].pstrName = const_cast<LPOLESTR>(L"ImageQuality"), names[1].pstrName = const_cast<LPOLESTR>(L"JpegYCrCbSubsampling");
    VARIANT values[2] {};
    values[0].vt = VT_R4, values[0].fltVal = 0.85f;
    values[1].vt = VT_UI1, values[1].bVal = WICJpegYCrCbSubsampling444;  // small coloured letters stay sharp
    must(options->Write(2, names, values));
    must(frame->Initialize(options.Get()));
    must(frame->SetSize(UINT(part.wide), UINT(part.high)));
    auto format = GUID_WICPixelFormat24bppBGR;
    must(frame->SetPixelFormat(&format));
    must(frame->WritePixels(UINT(part.high), row, UINT(colours.size()), colours.data()));
    must(frame->Commit()), must(file->Commit());
    STATSTG size {};
    must(out->Stat(&size, STATFLAG_NONAME)), must(out->Seek({}, STREAM_SEEK_SET, nullptr));
    std::string bytes(size_t(size.cbSize.QuadPart), 0);
    ULONG got = 0;
    must(out->Read(bytes.data(), ULONG(bytes.size()), &got));
    return bytes;
  }

  void act(const Json& e) override {
    auto what = e.at("do").get<std::string>();
    int keys = e.value("keys", 0);
    if (what == "key") return press(e.at("key"), keys);
    int button = e.value("button", 0);
    if (what == "up") return lift(button);
    POINT to { std::lround(e.at("x").get<double>()), std::lround(e.at("y").get<double>()) }, now {}, zero {};
    if (!ClientToScreen(window_, &zero)) return;
    POINT target { zero.x + to.x, zero.y + to.y };
    // Some plugins hide the mouse and put it back while a knob is held, so only the way it goes counts then.
    if (buttons_ && GetCursorPos(&now)) target = { now.x + to.x - last_.x, now.y + to.y - last_.y };
    bool moves = !buttons_ || to.x != last_.x || to.y != last_.y;
    last_ = to;
    if (!buttons_ && !reaches(target)) return;     // nothing but the plugin may feel this hand
    if (moves) SetCursorPos(target.x, target.y);
    hold(keys);
    if (what == "down") {
      send(MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_RIGHTDOWN, button);
      buttons_ |= 1 << button;
    } else if (what == "wheel") {
      if (auto n = e.value("down", 0.0)) mouse(MOUSEEVENTF_WHEEL, DWORD(std::lround(-n * WHEEL_DELTA)));
      if (auto n = e.value("across", 0.0)) mouse(MOUSEEVENTF_HWHEEL, DWORD(std::lround(n * WHEEL_DELTA)));
    }
  }
  void release() override {
    for (int b = 0; b < 3; ++b) lift(b);
    hold(0);
  }

 private:
  static int64_t id(HWND w) { return int64_t(reinterpret_cast<uintptr_t>(w)); }

  bool reaches(POINT p) {
    for (int tries = 0; tries < 2; ++tries) {
      if (isOurs(WindowFromPoint(p))) return true;
      if (tries) break;
      RECT r;
      if (!GetWindowRect(window_, &r) || !PtInRect(&r, p)) return false;
      begin(), Sleep(40);
    }
    return false;
  }
  static void mouse(DWORD flags, DWORD data = 0) {
    INPUT i {};
    i.type = INPUT_MOUSE, i.mi.dwFlags = flags, i.mi.mouseData = data;
    SendInput(1, &i, sizeof i);
  }
  static void send(DWORD left, DWORD middle, DWORD right, int button) {
    if (button != 1 && GetSystemMetrics(SM_SWAPBUTTON)) button = 2 - button;
    mouse(button == 0 ? left : button == 1 ? middle : right);
  }
  void lift(int button) {
    if (!(buttons_ & (1 << button))) return;
    send(MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_RIGHTUP, button);
    buttons_ &= ~(1 << button);
  }
  static void key(WORD code, WORD letter, bool up) {
    INPUT i {};
    i.type = INPUT_KEYBOARD, i.ki.wVk = code, i.ki.wScan = letter ? letter : WORD(MapVirtualKeyW(code, MAPVK_VK_TO_VSC));
    bool extended = code >= VK_PRIOR && code <= VK_DELETE;  // the block between the letters and the numbers
    i.ki.dwFlags = (letter ? KEYEVENTF_UNICODE : 0) | (extended ? KEYEVENTF_EXTENDEDKEY : 0) | (up ? KEYEVENTF_KEYUP : 0);
    SendInput(1, &i, sizeof i);
  }
  void hold(int keys) {
    constexpr WORD codes[] { VK_SHIFT, VK_CONTROL, VK_MENU };
    for (int i = 0; i < 3; ++i)
      if ((keys ^ keys_) & (1 << i)) key(codes[i], 0, !(keys & (1 << i)));
    keys_ = keys;
  }

  void press(const std::string& name, int keys) {
    static const std::map<std::string, WORD> known { { "Enter", VK_RETURN }, { "Escape", VK_ESCAPE }, { "Backspace", VK_BACK }, { "Delete", VK_DELETE }, { "Tab", VK_TAB },
      { "ArrowLeft", VK_LEFT }, { "ArrowRight", VK_RIGHT }, { "ArrowUp", VK_UP }, { "ArrowDown", VK_DOWN }, { "Home", VK_HOME }, { "End", VK_END }, { "PageUp", VK_PRIOR },
      { "PageDown", VK_NEXT }, { "Insert", VK_INSERT }, { "F1", VK_F1 }, { "F2", VK_F2 }, { "F3", VK_F3 }, { "F4", VK_F4 }, { "F5", VK_F5 }, { "F6", VK_F6 }, { "F7", VK_F7 },
      { "F8", VK_F8 }, { "F9", VK_F9 }, { "F10", VK_F10 }, { "F11", VK_F11 }, { "F12", VK_F12 } };
    if (!isOurs(GetForegroundWindow())) {
      SetForegroundWindow(window_);
      if (!isOurs(GetForegroundWindow())) return;
    }
    bool shortcut = keys & 6;
    if (auto it = known.find(name); it != known.end()) {
      if (shortcut && (it->second == VK_ESCAPE || it->second == VK_TAB || it->second == VK_F4)) return;  // these leave the plugin
      hold(keys), key(it->second, 0, false), key(it->second, 0, true);
    } else {
      auto letters = wide(name);
      if (letters.empty() || letters.size() > 2) return;
      if (shortcut) {
        auto code = VkKeyScanW(letters[0]);
        if (code == -1 || letters.size() > 1 || letters[0] == L' ') return;
        hold(keys), key(WORD(code & 255), 0, false), key(WORD(code & 255), 0, true);
      } else {                                     // whatever keyboard this computer has
        hold(0);
        for (auto c : letters) key(0, WORD(c), false), key(0, WORD(c), true);
      }
    }
    hold(0);
  }

  HWND window_;
  ComPtr<IWICImagingFactory> maker_;
  POINT last_ {};
  int buttons_ = 0, keys_ = 0;
};

}  // namespace

std::shared_ptr<Screen> screenOf(void* window) { return std::make_shared<WinScreen>(HWND(window)); }

}  // namespace offscreen
