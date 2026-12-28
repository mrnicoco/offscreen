// The window that a plugin draws for itself.
#pragma once
#include <functional>
#include <memory>
#include "plugin.h"
#include "screen.h"

namespace offscreen {

class Window {
 public:
  virtual ~Window() = default;
  virtual void bringForward() = 0;
  virtual std::shared_ptr<Screen> screen() = 0;  // to look at it from elsewhere, also beside the main thread
};
// `closed` is called when the person closes it, and `left` when another window comes forward. Throws if the plugin has no window.
std::unique_ptr<Window> openWindow(Plugin& plugin, const std::string& title, std::function<void()> closed, std::function<void()> left);

#ifdef _WIN32
inline constexpr const wchar_t* kPluginWindow = L"OffscreenPlugin";  // the class of these windows
std::shared_ptr<Screen> screenOf(void* window);  // see screen_win.cpp
#endif

}  // namespace offscreen
