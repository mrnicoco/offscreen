// The window that a plugin draws for itself.
#pragma once
#include <functional>
#include <memory>
#include "plugin.h"

namespace offscreen {

class Window {
 public:
  virtual ~Window() = default;
  virtual void bringForward() = 0;
};
// `closed` is called when the person closes it. Throws if the plugin has no window.
std::unique_ptr<Window> openWindow(Plugin& plugin, const std::string& title, std::function<void()> closed);

}  // namespace offscreen
