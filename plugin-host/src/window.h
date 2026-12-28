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
// `closed` is called when the person closes it, and `left` when another window comes forward. Throws if the plugin has no window.
std::unique_ptr<Window> openWindow(Plugin& plugin, const std::string& title, std::function<void()> closed, std::function<void()> left);

}  // namespace offscreen
