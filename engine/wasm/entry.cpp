// The engine for a program that runs JavaScript: one call takes a command and its data, and gives a reply and its data.
#include <emscripten.h>
#include "../src/live.h"

namespace {
offscreen::Session session(1);
std::string reply, result;
}  // namespace

extern "C" {

EMSCRIPTEN_KEEPALIVE void ask(const char* command, int commandSize, const char* data, int dataSize) {
  result.clear();
  try {
    reply = session.ask(offscreen::Json::parse(command, command + commandSize), std::string(data, size_t(dataSize)), result)
              .dump(-1, ' ', false, offscreen::Json::error_handler_t::replace);
  } catch (const std::exception& e) {
    result.clear();
    reply = offscreen::Json { { "error", e.what() } }.dump(-1, ' ', false, offscreen::Json::error_handler_t::replace);
  }
}
EMSCRIPTEN_KEEPALIVE const char* replyAt() { return reply.data(); }
EMSCRIPTEN_KEEPALIVE int replySize() { return int(reply.size()); }
EMSCRIPTEN_KEEPALIVE const char* resultAt() { return result.data(); }
EMSCRIPTEN_KEEPALIVE int resultSize() { return int(result.size()); }

}  // extern "C"
