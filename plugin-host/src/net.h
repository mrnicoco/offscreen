// The way to the server: the login, and one WebSocket that this computer opens. Nothing listens on the home network.
#pragma once
#include <atomic>
#include <deque>
#include <functional>
#include <mutex>
#include <string>
#include "frames.h"

namespace offscreen {

struct Refused : Error { using Error::Error; };   // the server no longer knows this computer: log in again

struct Keys { std::string client, refresh; };     // to get a token without the person

// The person types the password in the browser, and the server returns to this program (OAuth 2.1 with PKCE).
// Returns empty keys if the server has no password, as on a computer where it is being developed.
Keys logIn(const std::string& server, const std::string& computer, const std::atomic<bool>& stop, std::string& token);
std::string renew(const std::string& server, Keys& keys);  // a new token. The keys change too, so keep them

// Files of a project. `path` starts with a slash. A lost line is tried again a few times.
// Without a token, a download may be sent on to another address, as GitHub does.
void download(const std::string& server, const std::string& token, const std::string& path, const std::string& file);
void upload(const std::string& server, const std::string& token, const std::string& path, const std::string& file, const std::atomic<bool>& stop);

class Link {
 public:
  Link();
  ~Link();
  // Stays until the connection ends, and throws the reason. `opened` comes first.
  void run(const std::string& server, const std::string& token, const std::function<void()>& opened,
           const std::function<void(std::string data, bool isText)>& heard);
  void send(std::string data, bool isText);       // from any thread. Lost if there is no connection
  size_t waiting() const { return waiting_; }     // bytes that have not left yet
  void stop();                                    // from any thread

 private:
  struct Out { std::string data; bool isText; };
  void* multi_;
  std::mutex lock_;
  std::deque<Out> queue_;
  std::atomic<size_t> waiting_ { 0 };
  std::atomic<bool> stop_ { false }, open_ { false };
};

}  // namespace offscreen
