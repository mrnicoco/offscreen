// What a person who is not at this computer needs of a plugin's window: its picture, and a hand on the mouse and the keys.
#pragma once
#include <memory>
#include <vector>
#include "frames.h"

namespace offscreen {

struct Area { int x, y, wide, high; };

// The window itself, or a menu or a dialog that the plugin opened beside it.
struct Pane {
  int64_t id;
  Area at;                                 // from the top left corner of what the plugin draws, in pixels
  std::vector<uint32_t> pixels;            // 0x00RRGGBB, from the top left
};

class Screen {
 public:
  virtual ~Screen() = default;
  virtual void begin() = 0;                // somebody looks from now on
  virtual void end() = 0;
  virtual std::vector<Pane> look() = 0;    // the window comes first. Empty if there is nothing to see right now
  virtual std::string picture(const Pane& pane, const Area& part) = 0;  // a file that a browser can show. `part` is inside the pane
  // {"do": "move", "x", "y", "keys"}, "down" and "up" with a "button" (0 left, 1 middle, 2 right), "wheel" with "across" and
  // "down" in notches, and "key" with a "key" as browsers call it. "keys" are held: 1 for Shift, 2 for Control, 4 for Alt.
  virtual void act(const Json& event) = 0;
  virtual void release() = 0;              // lets go of everything
};

}  // namespace offscreen
