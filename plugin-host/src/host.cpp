#include "host.h"
#include <algorithm>
#include <filesystem>
#include <fstream>
#include "sha256.h"

namespace offscreen {

namespace fs = std::filesystem;
using Clock = std::chrono::steady_clock;

namespace {

constexpr int kProtocol = 1;
constexpr size_t kPart = 512 << 10;               // of a file, in one message
constexpr size_t kAhead = 2 << 20;                // of sound that waits for the line, so that a new job is heard soon
constexpr auto kLoading = std::chrono::minutes(5);
constexpr auto kPlaying = std::chrono::seconds(60);
constexpr auto kIdle = std::chrono::minutes(20);

fs::path pathFrom(const std::string& s) { return reinterpret_cast<const char8_t*>(s.c_str()); }
std::string contentOf(const std::string& path) {
  std::ifstream in(pathFrom(path), std::ios::binary);
  return { std::istreambuf_iterator<char>(in), {} };
}
void write(const std::string& path, const std::string& content) {
  auto draft = pathFrom(path + ".new");
  { std::ofstream out(draft, std::ios::binary); out << content; }
  fs::rename(draft, pathFrom(path));
}
bool isHash(const std::string& s) { return s.size() == 64 && s.find_first_not_of("0123456789abcdef") == std::string::npos; }

}  // namespace

struct Host::Layer {
  std::string project;
  Json job;
  std::vector<std::string> files;                 // that the job needs, as the project calls them
  std::unique_ptr<Child> child;
  std::thread reader;
  int life = 0;                                   // tells the messages of this process from those of the one before
  int id = 0;                                     // of the job
  bool given = false, loaded = false;             // the job, to the process
  bool stale = false;                             // a knob was turned since, so the server sends another job
  struct Wish { Json ref; int64_t from, to; };
  std::deque<Wish> wishes;
  bool busy = false;                              // the process works on a part of the first wish
  int64_t until = 0;
  std::set<size_t> windows;
  Clock::time_point since = Clock::now();         // when the process last said something, or was asked
};

Settings Settings::load(const std::string& folder) {
  Settings s;
  auto j = Json::parse(contentOf(folder + "/settings.json"), nullptr, false);
  if (!j.is_object()) return s;
  s.server = j.value("server", ""), s.keys.client = j.value("client", ""), s.keys.refresh = unsealed(j.value("key", ""));
  return s;
}
void Settings::save(const std::string& folder) const {
  write(folder + "/settings.json", text({ { "server", server }, { "client", keys.client }, { "key", sealed(keys.refresh) } }));
}

Host::Host(std::string folder, std::function<void(const std::string&)> status)
    : folder_(std::move(folder)), status_(std::move(status)), library_(folder_), settings_(Settings::load(folder_)) {
  fs::create_directories(pathFrom(folder_ + "/cache"));
  std::error_code e;
  for (auto& f : fs::directory_iterator(pathFrom(folder_ + "/cache"), e))  // the server keeps the originals
    if (f.path().extension() == ".part" || f.last_write_time(e) < fs::file_time_type::clock::now() - std::chrono::hours(24 * 60)) fs::remove(f.path(), e);
  wanted_ = settings_.server;
  thinker_ = std::thread([this] { think(); });
  looker_ = std::thread([this] { look(); });
  connector_ = std::thread([this] { stayConnected(); });
}

Host::~Host() {
  stop_ = true, link_.stop(), news_.notify_all();
  thinker_.join(), looker_.join(), connector_.join();
  for (auto& [name, l] : layers_) drop(*l);
}

void Host::tell(const std::string& s) {
  { std::lock_guard guard(lock_); if (s == said_) return; said_ = s; }
  status_(s);
}

void Host::connect(const std::string& server) {
  { std::lock_guard guard(lock_); wanted_ = server, changedServer_ = true; }
  link_.stop(), news_.notify_all();
}
void Host::scan() { again_ = true, news_.notify_all(); }

void Host::post(Task t) { { std::lock_guard guard(lock_); tasks_.push_back(std::move(t)); } news_.notify_all(); }

void Host::look() {
  while (!stop_) {
    if (again_.exchange(false)) {
      library_.scan(stop_, [this](const std::string&) { sayPlugins("plugins"); });
      sayPlugins("ready");
    }
    std::unique_lock guard(lock_);
    news_.wait_for(guard, std::chrono::seconds(1), [&] { return stop_ || again_; });
  }
}
void Host::sayPlugins(const char* type) { say({ { "type", type }, { "plugins", library_.list() } }); }

void Host::stayConnected() {
  std::string token;
  for (int tries = 0; !stop_;) {
    std::string server;
    {
      std::unique_lock guard(lock_);
      news_.wait_for(guard, std::chrono::seconds(1), [&] { return stop_ || !wanted_.empty(); });
      if (stop_) return;
      if (wanted_.empty()) continue;
      if (changedServer_ && wanted_ != settings_.server) settings_ = { wanted_, {} };
      changedServer_ = false, server = wanted_;
    }
    bool wait = true;
    try {
      tell("Connecting to " + server);
      bool first = settings_.keys.client.empty();
      if (!first) token = renew(server, settings_.keys), settings_.save(folder_);
      else {
        tell("Waiting for the login in your browser");
        settings_.keys = logIn(server, computerName(), stop_, token), settings_.save(folder_);
      }
      link_.run(server, token, [&] {
        tries = 0;
        tell("Connected to " + server);
        say({ { "type", "hello" }, { "protocol", kProtocol }, { "computer", computerName() }, { "plugins", library_.list() } });
        post([this] {                             // the server sends again what it still wants
          coming_.clear();
          for (auto& [name, l] : layers_) l->wishes.clear(), l->stale = true;
        });
      }, [&](std::string data, bool isText) { post([this, data = std::move(data), isText] { heard(data, isText); }); });
      wait = false;
    } catch (const Refused& e) {
      settings_.keys = {};
      tell(e.what());
      wait = tries > 0;
    } catch (const std::exception& e) { tell(e.what()); }
    std::unique_lock guard(lock_);
    if (wait) news_.wait_for(guard, std::chrono::seconds(std::min(60, 1 << std::min(tries, 6))), [&] { return stop_ || changedServer_; });
    ++tries;
  }
}

void Host::think() {
  while (!stop_) {
    Task task;
    {
      std::unique_lock guard(lock_);
      news_.wait_for(guard, std::chrono::milliseconds(50), [&] { return stop_ || !tasks_.empty(); });
      if (stop_) return;
      if (!tasks_.empty()) task = std::move(tasks_.front()), tasks_.pop_front();
    }
    try { if (task) task(); }
    catch (const std::exception& e) { say({ { "type", "problem" }, { "message", e.what() } }); }
    auto now = Clock::now();
    for (auto& [name, l] : layers_) {
      pump(name, *l);
      if (!l->child) continue;
      auto quiet = now - l->since;
      bool loading = l->given && !l->loaded;
      if (((loading && quiet > kLoading) || (l->busy && quiet > kPlaying)) && !l->child->showsWindow()) {
        drop(*l);
        problem(name, "a plugin stopped answering, so it was closed", true);
      } else if (!loading && !l->busy && l->wishes.empty() && l->windows.empty() && quiet > kIdle) drop(*l);
    }
  }
}

void Host::heard(const std::string& data, bool isText) {
  if (!isText) return fileCame(unbinary(data));
  auto j = Json::parse(data);
  try { obey(j); }
  catch (const std::exception& e) {
    if (j.contains("layer")) problem(j["layer"], e.what());
    else throw;
  }
}

void Host::obey(const Json& j) {
  auto what = j.at("do").get<std::string>();
  if (what == "scan") return scan();
  if (what == "describe") {
    auto uid = j.at("plugin").get<std::string>();
    auto all = library_.parameters(uid);
    for (size_t from = 0; from == 0 || from < all.size(); from += 500) {
      Json part = Json::array();
      for (size_t i = from; i < std::min(all.size(), from + 500); ++i) part.push_back(all[i]);
      say({ { "type", "described" }, { "plugin", uid }, { "from", from }, { "of", all.size() }, { "parameters", part } });
    }
    return;
  }
  auto name = j.at("layer").get<std::string>();
  if (what == "close") {
    if (auto it = layers_.find(name); it != layers_.end()) drop(*it->second), layers_.erase(it);
    return;
  }
  auto& slot = layers_[name];
  if (!slot) slot = std::make_unique<Layer>();
  auto& l = *slot;
  if (what == "job") {
    l.project = j.at("project"), l.job = j.at("job"), ++l.id;
    l.wishes.clear(), l.given = l.loaded = l.stale = l.busy = false, l.files.clear();
    for (auto& p : l.job.at("chain")) if (auto f = p.value("state", ""); !f.empty()) l.files.push_back(f);
    if (auto f = l.job.value("input", ""); !f.empty()) l.files.push_back(f);
  } else if (l.job.is_null()) throw Error("there is no job for this layer yet");
  else if (what == "render") {
    if (!l.stale) l.wishes.push_back({ j.value("ref", Json()), j.at("from"), j.at("to") });
  } else if (what == "window") {
    auto index = j.at("index").get<size_t>();
    if (!l.child || !l.loaded) l.wishes.push_back({ {}, -1, int64_t(index) });  // opens once the plugin is there
    else l.child->write(packed({ { { "do", "window" }, { "id", l.id }, { "index", index }, { "open", j.value("open", true) } }, {} }));
  }
  prepare(name, l);
}

std::string Host::cached(const std::string& project, const std::string& file) const {
  auto path = pathFrom(file);
  auto stem = path.stem().string();
  if (path.extension() == ".vstpreset" && isHash(stem)) return folder_ + "/cache/" + stem + ".vstpreset";
  return folder_ + "/cache/" + hex(sha256(project + "/" + file)) + (path.extension() == ".vstpreset" ? ".vstpreset" : ".wav");
}

void Host::need(const std::string& project, const std::string& file, int64_t from) { say({ { "type", "need" }, { "project", project }, { "file", file }, { "from", from } }); }

// A part of a file: {"do": "file", "project", "file", "from", "size"} or a "problem".
void Host::fileCame(const Message& m) {
  auto project = m.json.at("project").get<std::string>(), file = m.json.at("file").get<std::string>(), path = cached(project, file);
  auto it = coming_.find(path);
  if (it == coming_.end() || m.json.value("from", int64_t(0)) != it->second) return;
  std::string why = m.json.value("problem", "");
  bool complete = false;
  if (why.empty()) {
    std::ofstream out(pathFrom(path + ".part"), std::ios::binary | (it->second ? std::ios::app : std::ios::trunc));
    out.write(m.bytes.data(), std::streamsize(m.bytes.size()));
    if (!out.flush()) why = "the disk of this computer is full";
    it->second += int64_t(m.bytes.size());
    complete = it->second >= m.json.at("size").get<int64_t>();
    if (!complete && m.bytes.empty()) why = "the file is cut";
  }
  if (why.empty() && !complete) return need(project, file, it->second);
  coming_.erase(it);
  if (auto stem = pathFrom(path).stem().string(); why.empty() && pathFrom(file).stem().string() == stem && hex(sha256(contentOf(path + ".part"))) != stem) why = "it was damaged on the way";
  std::error_code e;
  if (why.empty()) fs::rename(pathFrom(path + ".part"), pathFrom(path), e);
  else fs::remove(pathFrom(path + ".part"), e);
  for (auto& [name, l] : layers_) {
    if (l->project != project || std::find(l->files.begin(), l->files.end(), file) == l->files.end()) continue;
    if (why.empty()) prepare(name, *l);
    else problem(name, "could not get " + file + ": " + why);
  }
}

// Gives the job to the process, once its files are here.
void Host::prepare(const std::string& name, Layer& l) {
  if (l.given || l.job.is_null()) return;
  bool here = true;
  for (auto& f : l.files) {
    auto path = cached(l.project, f);
    if (fs::exists(pathFrom(path))) continue;
    here = false;
    if (coming_.emplace(path, 0).second) need(l.project, f, 0);
  }
  if (!here) return;

  auto file = [&](const Json& from, const char* key) { auto f = from.value(key, ""); return f.empty() ? std::string() : cached(l.project, f); };
  Json paths = Json::array(), states = Json::array();
  for (auto& p : l.job["chain"]) {
    auto uid = p.at("plugin").get<std::string>();
    auto path = library_.pathOf(uid);
    if (path.empty()) throw Error("the plugin " + uid + " is not installed on " + computerName());
    paths.push_back(path), states.push_back(file(p, "state"));
  }
  if (!l.child) {
    l.child = startChild({ "worker" });
    if (!l.child) throw Error("could not start a process for the plugins");
    l.life = ++lives_;
    l.reader = std::thread([this, name, life = l.life, child = l.child.get()] {
      for (Message m; receive(*child, m); m = {}) post([this, name, life, m = std::move(m)]() mutable { answered(name, life, std::move(m)); });
      post([this, name, life] { ended(name, life); });
    });
  }
  l.child->write(packed({ { { "do", "job" }, { "id", l.id }, { "layer", name }, { "job", l.job }, { "paths", paths }, { "states", states }, { "input", file(l.job, "input") } }, {} }));
  l.given = true, l.since = Clock::now();
}

// Asks for one second at a time, and only while the line keeps up.
void Host::pump(const std::string& name, Layer& l) {
  if (!l.wishes.empty() && !l.given && !l.stale) {
    try { prepare(name, l); } catch (const std::exception& e) { l.wishes.clear(), problem(name, e.what()); }
  }
  while (l.loaded && l.child && !l.busy && !l.wishes.empty()) {
    auto& w = l.wishes.front();
    if (w.from < 0) {
      l.child->write(packed({ { { "do", "window" }, { "id", l.id }, { "index", w.to }, { "open", true } }, {} }));
      l.wishes.pop_front();
      continue;
    }
    if (link_.waiting() > kAhead) return;
    l.until = std::min(w.to, w.from + kRate);
    l.child->write(packed({ { { "do", "render" }, { "id", l.id }, { "from", w.from }, { "to", l.until } }, {} }));
    l.busy = true, l.since = Clock::now();
  }
}

void Host::answered(const std::string& name, int life, Message m) {
  auto it = layers_.find(name);
  if (it == layers_.end() || it->second->life != life) return;
  auto& l = *it->second;
  auto& j = m.json;
  auto type = j.at("type").get<std::string>();
  bool current = j.value("id", l.id) == l.id;
  l.since = Clock::now();
  if (type == "window") {
    auto index = j.at("index").get<size_t>();
    if (j.at("open")) l.windows.insert(index); else l.windows.erase(index);
    return say({ { "type", "window" }, { "layer", name }, { "index", index }, { "open", j["open"] } });
  }
  if (!current) return;                           // about a job that was replaced
  if (type == "loaded") l.loaded = true;
  else if (type == "problem") l.wishes.clear(), l.busy = false, problem(name, j.at("message"));
  else if (type == "piece" && l.busy && !l.wishes.empty()) {
    auto& w = l.wishes.front();
    link_.send(binary({ { { "type", "piece" }, { "layer", name }, { "ref", w.ref }, { "from", w.from }, { "frames", j["frames"] }, { "end", j["end"] } }, std::move(m.bytes) }), false);
    w.from += j["frames"].get<int64_t>();
    if (w.from >= l.until || j["end"]) l.busy = false;
    if (w.from >= w.to || j["end"]) l.wishes.pop_front();
  } else if (type == "changed") {
    l.wishes.clear(), l.busy = false, l.stale = true;
    auto state = std::move(m.bytes);
    auto mark = hex(sha256(state));
    write(folder_ + "/cache/" + mark + ".vstpreset", state);
    for (size_t from = 0; from == 0 || from < state.size(); from += kPart)
      link_.send(binary({ { { "type", "changed" }, { "layer", name }, { "index", j["index"] }, { "moved", j["moved"] }, { "holding", j["holding"] },
        { "state", mark }, { "from", from }, { "size", state.size() } }, state.substr(from, kPart) }), false);
  }
}

void Host::ended(const std::string& name, int life) {
  auto it = layers_.find(name);
  if (it == layers_.end() || it->second->life != life || !it->second->child) return;
  drop(*it->second);
  problem(name, "a plugin crashed. The others go on, and it starts again when it is needed", true);
}

void Host::drop(Layer& l) {
  if (l.child) l.child->kill();
  if (l.reader.joinable()) l.reader.join();
  l.child = nullptr, l.life = 0, l.given = l.loaded = l.busy = false, l.wishes.clear();
}

void Host::problem(const std::string& name, const std::string& message, bool crashed) {
  say({ { "type", "problem" }, { "layer", name }, { "message", message }, { "crashed", crashed } });
  if (auto it = layers_.find(name); it != layers_.end()) {
    it->second->wishes.clear();
    if (crashed) for (auto i : std::exchange(it->second->windows, {})) say({ { "type", "window" }, { "layer", name }, { "index", i }, { "open", false } });
  }
}

}  // namespace offscreen
