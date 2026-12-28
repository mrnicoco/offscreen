#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#else
#include <arpa/inet.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>
#define closesocket close
#define WSAPoll poll
using SOCKET = int;
constexpr int INVALID_SOCKET = -1;
#endif
#include "net.h"
#include <chrono>
#include <curl/curl.h>
#include <filesystem>
#include <fstream>
#include <map>
#include <memory>
#include <thread>
#include "platform.h"
#include "sha256.h"

namespace offscreen {
namespace {

using Clock = std::chrono::steady_clock;

void begin() {
  static bool done = curl_global_init(CURL_GLOBAL_DEFAULT) == 0;
  if (!done) throw Error("the network part did not start");
}

struct Easy {
  Easy() { begin(), handle = curl_easy_init(); }
  ~Easy() { curl_easy_cleanup(handle), curl_slist_free_all(headers); }
  Easy(const Easy&) = delete;
  void header(const std::string& h) { headers = curl_slist_append(headers, h.c_str()), curl_easy_setopt(handle, CURLOPT_HTTPHEADER, headers); }
  CURL* handle;
  curl_slist* headers = nullptr;
  char why[CURL_ERROR_SIZE] {};
};

void common(Easy& e, const std::string& url) {
  curl_easy_setopt(e.handle, CURLOPT_URL, url.c_str());
  curl_easy_setopt(e.handle, CURLOPT_ERRORBUFFER, e.why);
  curl_easy_setopt(e.handle, CURLOPT_NOSIGNAL, 1L);
  curl_easy_setopt(e.handle, CURLOPT_CONNECTTIMEOUT, 15L);
  curl_easy_setopt(e.handle, CURLOPT_USERAGENT, "offscreen-plugins");
}

std::string escaped(const std::string& s) {
  std::string out;
  for (unsigned char c : s)
    if (std::isalnum(c) || c == '-' || c == '_' || c == '.' || c == '~') out += char(c);
    else out += '%', out += "0123456789ABCDEF"[c >> 4], out += "0123456789ABCDEF"[c & 15];
  return out;
}
std::string form(const std::map<std::string, std::string>& fields) {
  std::string out;
  for (auto& [k, v] : fields) out += (out.empty() ? "" : "&") + k + "=" + escaped(v);
  return out;
}

struct Reply { long status = 0; std::string body; };
Reply ask(const std::string& url, const std::string* body = nullptr, const char* type = "application/json", const std::string& token = {}, const char* verb = nullptr) {
  Easy e;
  Reply r;
  common(e, url);
  curl_easy_setopt(e.handle, CURLOPT_LOW_SPEED_LIMIT, 1L), curl_easy_setopt(e.handle, CURLOPT_LOW_SPEED_TIME, 30L);
  if (verb) curl_easy_setopt(e.handle, CURLOPT_CUSTOMREQUEST, verb);
  if (!token.empty()) e.header("Authorization: Bearer " + token);
  curl_easy_setopt(e.handle, CURLOPT_WRITEFUNCTION, +[](char* p, size_t size, size_t n, void* to) -> size_t {
    auto& s = *static_cast<std::string*>(to);
    if (s.size() + size * n > 1 << 20) return 0;
    s.append(p, size * n);
    return size * n;
  });
  curl_easy_setopt(e.handle, CURLOPT_WRITEDATA, &r.body);
  if (body) e.header(std::string("Content-Type: ") + type), curl_easy_setopt(e.handle, CURLOPT_POSTFIELDSIZE, long(body->size())), curl_easy_setopt(e.handle, CURLOPT_POSTFIELDS, body->c_str());
  if (curl_easy_perform(e.handle) != CURLE_OK) throw Error("the server does not answer: " + std::string(e.why));
  curl_easy_getinfo(e.handle, CURLINFO_RESPONSE_CODE, &r.status);
  return r;
}

std::string take(const std::string& server, Keys& keys, std::map<std::string, std::string> fields) {
  fields["client_id"] = keys.client;
  auto body = form(fields);
  auto r = ask(server + "/oauth/token", &body, "application/x-www-form-urlencoded");
  if (r.status == 400 || r.status == 401) throw Refused("this computer has to log in again");
  if (r.status != 200) throw Error("the server answered " + std::to_string(r.status));
  auto j = Json::parse(r.body);
  keys.refresh = j.at("refresh_token");
  return j.at("access_token");
}

// Waits on this computer's own address for the browser to come back.
class Door {
 public:
  Door() {
    begin();  // starts the network of Windows too
    socket_ = ::socket(AF_INET, SOCK_STREAM, 0);
    sockaddr_in at {};
    at.sin_family = AF_INET, at.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    socklen_t size = sizeof at;
    if (socket_ == INVALID_SOCKET || bind(socket_, reinterpret_cast<sockaddr*>(&at), sizeof at) || listen(socket_, 4) || getsockname(socket_, reinterpret_cast<sockaddr*>(&at), &size))
      throw Error("could not prepare the login");
    port = ntohs(at.sin_port);
  }
  ~Door() { closesocket(socket_); }

  std::map<std::string, std::string> wait(const std::string& state, const std::atomic<bool>& stop) {
    for (auto until = Clock::now() + std::chrono::minutes(10); Clock::now() < until && !stop;) {
      if (!ready(socket_, 300)) continue;
      SOCKET s = accept(socket_, nullptr, nullptr);
      if (s == INVALID_SOCKET) continue;
      std::string head;
      char part[4096];
      while (head.find("\r\n\r\n") == std::string::npos && head.size() < 16384 && ready(s, 3000)) {
        auto n = recv(s, part, sizeof part, 0);
        if (n <= 0) break;
        head.append(part, size_t(n));
      }
      auto fields = query(head);
      bool good = fields["state"] == state && (fields.count("code") || fields.count("error"));
      std::string page = good ? "<!DOCTYPE html><meta charset=utf-8><title>Offscreen</title><body style='font:18px system-ui;margin:18vh auto;max-width:24rem'><p>This computer is connected to Offscreen. You can close this page." : "Not found";
      auto answer = std::string("HTTP/1.1 ") + (good ? "200 OK" : "404 Not Found") + "\r\nContent-Type: text/html; charset=utf-8\r\nConnection: close\r\nContent-Length: " + std::to_string(page.size()) + "\r\n\r\n" + page;
      send(s, answer.data(), int(answer.size()), 0);
      closesocket(s);
      if (good) return fields;
    }
    throw Error("nobody logged in");
  }
  int port = 0;

 private:
  static bool ready(SOCKET s, int ms) { pollfd p { s, POLLIN, 0 }; return WSAPoll(&p, 1, ms) > 0; }
  static std::map<std::string, std::string> query(const std::string& head) {
    std::map<std::string, std::string> out;
    auto end = head.find(' ', 4), from = head.find('?');
    if (head.compare(0, 4, "GET ") || end == std::string::npos || from == std::string::npos || from > end) return out;
    std::string key, value, *to = &key;
    for (size_t i = from + 1; i <= end; ++i) {
      char c = head[i];
      if (c == '&' || i == end) out[key] = value, key.clear(), value.clear(), to = &key;
      else if (c == '=' && to == &key) to = &value;
      else if (c == '%' && i + 2 < end) *to += char(std::strtol(head.substr(i + 1, 2).c_str(), nullptr, 16)), i += 2;
      else *to += c == '+' ? ' ' : c;
    }
    return out;
  }
  SOCKET socket_;
};

}  // namespace

Keys logIn(const std::string& server, const std::string& computer, const std::atomic<bool>& stop, std::string& token) {
  token.clear();
  auto about = ask(server + "/.well-known/oauth-authorization-server");
  if (about.status == 404) return {};
  if (about.status != 200) throw Error("there is no Offscreen server at " + server);
  Door door;
  auto back = "http://127.0.0.1:" + std::to_string(door.port) + "/connected";
  auto body = text({ { "client_name", "Plugins on " + computer }, { "redirect_uris", { back } } });
  auto r = ask(server + "/oauth/register", &body);
  if (r.status != 201) throw Error("the server did not accept this computer");
  Keys keys { Json::parse(r.body).at("client_id"), {} };
  auto secret = base64url(randomBytes(32)), state = base64url(randomBytes(16));
  openInBrowser(server + "/oauth/authorize?" + form({ { "client_id", keys.client }, { "redirect_uri", back }, { "response_type", "code" },
    { "code_challenge", base64url(sha256(secret)) }, { "code_challenge_method", "S256" }, { "state", state } }));
  auto fields = door.wait(state, stop);
  if (!fields.count("code")) throw Error("the login was refused");
  token = take(server, keys, { { "grant_type", "authorization_code" }, { "code", fields["code"] }, { "redirect_uri", back }, { "code_verifier", secret } });
  return keys;
}

std::string renew(const std::string& server, Keys& keys) {
  return take(server, keys, { { "grant_type", "refresh_token" }, { "refresh_token", keys.refresh } });
}

void download(const std::string& server, const std::string& token, const std::string& path, const std::string& file) {
  std::filesystem::path to(reinterpret_cast<const char8_t*>(file.c_str())), draft = to;
  draft += ".part";
  std::string why;
  for (int tries = 0; tries < 4; ++tries) {
    if (tries) std::this_thread::sleep_for(std::chrono::seconds(tries * 2));
    std::ofstream out(draft, std::ios::binary);
    Easy e;
    common(e, server + path);
    if (!token.empty()) e.header("Authorization: Bearer " + token);
    else curl_easy_setopt(e.handle, CURLOPT_FOLLOWLOCATION, 1L), curl_easy_setopt(e.handle, CURLOPT_REDIR_PROTOCOLS_STR, server.rfind("https:", 0) == 0 ? "https" : "http,https");
    curl_easy_setopt(e.handle, CURLOPT_FAILONERROR, 1L);
    curl_easy_setopt(e.handle, CURLOPT_LOW_SPEED_LIMIT, 1L), curl_easy_setopt(e.handle, CURLOPT_LOW_SPEED_TIME, 60L);
    curl_easy_setopt(e.handle, CURLOPT_WRITEFUNCTION, +[](char* p, size_t size, size_t n, void* f) -> size_t { return static_cast<std::ofstream*>(f)->write(p, std::streamsize(size * n)) ? size * n : 0; });
    curl_easy_setopt(e.handle, CURLOPT_WRITEDATA, &out);
    auto code = curl_easy_perform(e.handle);
    long status = 0;
    curl_easy_getinfo(e.handle, CURLINFO_RESPONSE_CODE, &status);
    out.close();
    if (code == CURLE_OK && out) return std::filesystem::rename(draft, to);
    why = e.why[0] ? e.why : "the disk of this computer may be full";
    if (status >= 400 && status < 500) break;
  }
  std::error_code ignored;
  std::filesystem::remove(draft, ignored);
  throw Error("could not get " + path + ": " + why);
}

void upload(const std::string& server, const std::string& token, const std::string& path, const std::string& file, const std::atomic<bool>& stop) {
  constexpr int64_t kPart = 8 << 20;               // what Cloudflare takes in one piece, and all pieces must be equal
  std::filesystem::path from(reinterpret_cast<const char8_t*>(file.c_str()));
  auto size = int64_t(std::filesystem::file_size(from));
  std::ifstream in(from, std::ios::binary);
  std::string part;
  for (int64_t at = 0; at < size; at += kPart) {
    part.resize(size_t(std::min(kPart, size - at)));
    if (!in.seekg(at).read(part.data(), std::streamsize(part.size()))) throw Error("could not read " + file);
    auto url = server + path + (size > kPart ? "?from=" + std::to_string(at) + "&size=" + std::to_string(size) : "");
    for (int tries = 0;; ++tries) {
      if (stop) throw Error("the program is ending");
      std::string why;
      bool again = true;
      try {
        auto r = ask(url, &part, "application/octet-stream", token, "PUT");
        if (r.status == 200 || r.status == 201 || r.status == 202) break;
        again = r.status >= 500 || r.status == 429;
        why = "it answered " + std::to_string(r.status) + " " + r.body.substr(0, 200);
      } catch (const Error& e) { why = e.what(); }
      if (!again || tries == 5) throw Error("could not send " + path + ": " + why);
      for (int i = 0; i < (10 << tries) && !stop; ++i) std::this_thread::sleep_for(std::chrono::milliseconds(100));
    }
  }
}

Link::Link() { begin(), multi_ = curl_multi_init(); }
Link::~Link() { curl_multi_cleanup(multi_); }
void Link::stop() { stop_ = true, curl_multi_wakeup(multi_); }

void Link::send(std::string data, bool isText) {
  if (!open_) return;
  waiting_ += data.size();
  { std::lock_guard guard(lock_); queue_.push_back({ std::move(data), isText }); }
  curl_multi_wakeup(multi_);
}

void Link::run(const std::string& server, const std::string& token, const std::function<void()>& opened, const std::function<void(std::string, bool)>& heard) {
  stop_ = false;
  Easy e;
  common(e, "ws" + server.substr(4) + "/plugins");      // http becomes ws, and https wss
  curl_easy_setopt(e.handle, CURLOPT_PROTOCOLS_STR, "ws,wss");
  curl_easy_setopt(e.handle, CURLOPT_CONNECT_ONLY, 2L);
  if (!token.empty()) e.header("Authorization: Bearer " + token);
  if (auto code = curl_easy_perform(e.handle); code != CURLE_OK) {
    long status = 0;
    curl_easy_getinfo(e.handle, CURLINFO_RESPONSE_CODE, &status);
    if (status == 401 || status == 403) throw Refused("the server did not let this computer in");
    throw Error("no connection: " + std::string(e.why[0] ? e.why : curl_easy_strerror(code)));
  }
  curl_socket_t socket = CURL_SOCKET_BAD;
  curl_easy_getinfo(e.handle, CURLINFO_ACTIVESOCKET, &socket);

  { std::lock_guard guard(lock_); queue_.clear(), waiting_ = 0; }
  open_ = true;
  struct Closing { std::atomic<bool>& open; ~Closing() { open = false; } } closing { open_ };
  opened();
  std::string arriving;
  std::unique_ptr<Out> leaving;
  size_t gone = 0;
  auto lastHeard = Clock::now(), lastPing = lastHeard - std::chrono::minutes(1);  // the first one goes at once
  std::vector<char> part(1 << 16);
  auto lost = [&](CURLcode c) { return Error("the connection ended: " + std::string(curl_easy_strerror(c))); };

  while (!stop_) {
    for (;;) {                             // everything that has arrived
      size_t got = 0;
      const curl_ws_frame* frame = nullptr;
      auto c = curl_ws_recv(e.handle, part.data(), part.size(), &got, &frame);
      if (c == CURLE_AGAIN) break;
      if (c != CURLE_OK || !frame) throw lost(c);
      lastHeard = Clock::now();
      if (frame->flags & CURLWS_CLOSE) throw Error("the server closed the connection");
      if (!(frame->flags & (CURLWS_TEXT | CURLWS_BINARY | CURLWS_CONT))) continue;
      arriving.append(part.data(), got);
      if (arriving.size() > 64u << 20) throw Error("the server sent too much at once");
      if (frame->bytesleft == 0 && !(frame->flags & CURLWS_CONT)) heard(std::move(arriving), frame->flags & CURLWS_TEXT), arriving.clear();
    }
    bool full = false;
    while (!full) {                        // as much as the line takes
      if (!leaving) {
        std::lock_guard guard(lock_);
        if (queue_.empty()) break;
        leaving = std::make_unique<Out>(std::move(queue_.front())), queue_.pop_front(), gone = 0;
      }
      size_t sent = 0;
      auto c = curl_ws_send(e.handle, leaving->data.data() + gone, leaving->data.size() - gone, &sent, 0, leaving->isText ? CURLWS_TEXT : CURLWS_BINARY);
      if (c != CURLE_OK && c != CURLE_AGAIN) throw lost(c);
      gone += sent, waiting_ -= sent;
      if (gone == leaving->data.size() && c == CURLE_OK) leaving = nullptr;
      else full = true;
    }
    auto now = Clock::now();
    if (now - lastHeard > std::chrono::seconds(60)) throw Error("the server stopped answering");
    if (now - lastPing > std::chrono::seconds(20) && !leaving) {
      size_t sent = 0;
      curl_ws_send(e.handle, "", 0, &sent, 0, CURLWS_PING);
      curl_ws_send(e.handle, "ping", 4, &sent, 0, CURLWS_TEXT), lastPing = now;  // a server on Cloudflare only sees this one
    }
    curl_waitfd wait { socket, short(CURL_WAIT_POLLIN | (full ? CURL_WAIT_POLLOUT : 0)), 0 };
    curl_multi_poll(multi_, &wait, 1, 1000, nullptr);
  }
}

}  // namespace offscreen
