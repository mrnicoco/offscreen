#include "window.h"
#include <atomic>
#include "pluginterfaces/base/funknownimpl.h"
#include "pluginterfaces/gui/iplugviewcontentscalesupport.h"
#include "wide.h"

namespace offscreen {

using namespace Steinberg;

namespace {

class WinWindow : public Window, public U::ImplementsNonDestroyable<U::Directly<IPlugFrame>> {
 public:
  WinWindow(Plugin& plugin, const std::string& title, std::function<void()> closed, std::function<void()> left) : closed_(std::move(closed)), left_(std::move(left)), view_(plugin.view()) {
    if (!view_ || view_->isPlatformTypeSupported(kPlatformTypeHWND) != kResultTrue) throw Error(plugin.name() + " has no window");
    static bool known = [] {
      WNDCLASSW c {};
      c.lpfnWndProc = heard, c.hInstance = GetModuleHandleW(nullptr), c.lpszClassName = kPluginWindow;
      c.hCursor = LoadCursorW(nullptr, IDC_ARROW), c.hbrBackground = HBRUSH(GetStockObject(BLACK_BRUSH));
      return RegisterClassW(&c) != 0;
    }();
    (void)known;
    view_->setFrame(this);
    bool sizes = view_->canResize() == kResultTrue;
    style_ = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_CLIPCHILDREN | (sizes ? WS_THICKFRAME | WS_MAXIMIZEBOX : 0);
    window_ = CreateWindowExW(0, kPluginWindow, wide(title).c_str(), style_, CW_USEDEFAULT, CW_USEDEFAULT, 640, 480, nullptr, nullptr, GetModuleHandleW(nullptr), nullptr);
    if (!window_) throw Error("Windows did not open a window");
    SetWindowLongPtrW(window_, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(this));
    scale();
    ViewRect r;
    if (view_->getSize(&r) == kResultTrue) fit(r);
    if (view_->attached(window_, kPlatformTypeHWND) != kResultTrue) { end(); throw Error(plugin.name() + " did not open its window"); }
    if (view_->getSize(&r) == kResultTrue) fit(r);  // some only know their size now
    ShowWindow(window_, SW_SHOWNORMAL);
    bringForward();
  }
  ~WinWindow() override { view_->removed(), end(); }

  void bringForward() override {
    if (IsIconic(window_)) ShowWindow(window_, SW_RESTORE);
    // Windows does not let a program in the background come forward, but it may be on top for a moment.
    SetWindowPos(window_, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
    SetWindowPos(window_, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
    SetForegroundWindow(window_);
  }

  std::shared_ptr<Screen> screen() override { return screenOf(window_); }

  tresult PLUGIN_API resizeView(IPlugView* view, ViewRect* r) override {
    if (!r || view != view_) return kInvalidArgument;
    fit(*r);
    return view_->onSize(r);
  }

 private:
  void end() {
    view_->setFrame(nullptr);
    if (window_) SetWindowLongPtrW(window_, GWLP_USERDATA, 0), DestroyWindow(window_), window_ = nullptr;
  }
  void scale() {
    if (auto s = U::cast<IPlugViewContentScaleSupport>(view_)) s->setContentScaleFactor(float(GetDpiForWindow(window_)) / 96);
  }
  void fit(const ViewRect& r) {                    // the frame around what the plugin draws
    RECT outer { 0, 0, r.getWidth(), r.getHeight() };
    AdjustWindowRectExForDpi(&outer, style_, FALSE, 0, GetDpiForWindow(window_));
    fitting_ = true;
    SetWindowPos(window_, nullptr, 0, 0, outer.right - outer.left, outer.bottom - outer.top, SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
    fitting_ = false;
  }

  static LRESULT CALLBACK heard(HWND w, UINT m, WPARAM a, LPARAM b) {
    auto* self = reinterpret_cast<WinWindow*>(GetWindowLongPtrW(w, GWLP_USERDATA));
    if (!self) return DefWindowProcW(w, m, a, b);
    if (m == WM_CLOSE) return self->closed_(), 0;   // it goes once its last change is kept
    if (m == WM_ACTIVATE && LOWORD(a) == WA_INACTIVE) self->left_();
    if (m == WM_DPICHANGED) self->scale();
    if (m == WM_SIZE && !self->fitting_ && a != SIZE_MINIMIZED) {
      ViewRect r { 0, 0, LOWORD(b), HIWORD(b) };
      self->view_->onSize(&r);
    }
    if (m == WM_SIZING) {
      auto& r = *reinterpret_cast<RECT*>(b);
      RECT edge {};
      AdjustWindowRectExForDpi(&edge, self->style_, FALSE, 0, GetDpiForWindow(w));
      int frameWide = edge.right - edge.left, frameHigh = edge.bottom - edge.top;
      ViewRect want { 0, 0, int32(r.right - r.left - frameWide), int32(r.bottom - r.top - frameHigh) };
      if (self->view_->checkSizeConstraint(&want) == kResultTrue) {
        if (a == WMSZ_LEFT || a == WMSZ_TOPLEFT || a == WMSZ_BOTTOMLEFT) r.left = r.right - want.getWidth() - frameWide;
        else r.right = r.left + want.getWidth() + frameWide;
        if (a == WMSZ_TOP || a == WMSZ_TOPLEFT || a == WMSZ_TOPRIGHT) r.top = r.bottom - want.getHeight() - frameHigh;
        else r.bottom = r.top + want.getHeight() + frameHigh;
      }
      return TRUE;
    }
    return DefWindowProcW(w, m, a, b);
  }

  std::function<void()> closed_, left_;
  IPtr<IPlugView> view_;
  HWND window_ = nullptr;
  DWORD style_ = 0;
  bool fitting_ = false;
};

}  // namespace

std::unique_ptr<Window> openWindow(Plugin& plugin, const std::string& title, std::function<void()> closed, std::function<void()> left) {
  return std::make_unique<WinWindow>(plugin, title, std::move(closed), std::move(left));
}

}  // namespace offscreen
