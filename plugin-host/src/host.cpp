#include "host.h"
#include <algorithm>
#include <cstring>
#include <filesystem>
#include <fstream>
#include "log.h"
#include "sha256.h"

namespace offscreen {

namespace fs = std::filesystem;

namespace {

constexpr int kProtocol = 1;
constexpr int64_t kHead = 44;                     // bytes before the sound in a WAV file
constexpr size_t kAhead = 2 << 20;                // of sound that waits for the line, so that a new job is heard soon
constexpr auto kLoading = std::chrono::minutes(5);
constexpr auto kPlaying = std::chrono::seconds(60);
constexpr int64_t kOpen = -1, kClose = -2, kLive = -3;  // in place of a time, for a wish about a window or a direct line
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
std::string wavHead(int64_t frames) {
  std::string h = "RIFF";
  auto u16 = [&](unsigned x) { h += char(x & 255), h += char(x >> 8); };
  putSize(h, size_t(kHead - 8 + frames * 8)), h += "WAVEfmt ", putSize(h, 16), u16(3), u16(2), putSize(h, kRate), putSize(h, kRate * 8), u16(8), u16(32);
  return h += "data", putSize(h, size_t(frames * 8)), h;
}
bool isKey(const std::string& s) { return s.size() == 32 && s.find_first_not_of("0123456789abcdef") == std::string::npos; }
bool isHash(const std::string& s) { return s.size() == 64 && s.find_first_not_of("0123456789abcdef") == std::string::npos; }

}  // namespace

struct Host::Layer {
  std::string name;
  std::string project;
  Json job;
  std::string key;                                // of the job, and of the bake that comes out of it
  std::string failed;                             // the last key that made a plugin crash
  std::vector<std::string> places;                // what the server calls the plugins of the chain
  std::string place(size_t i) const { return i < places.size() ? places[i] : ""; }
  std::vector<std::string> files;                 // that the job needs, as the project calls them
  std::unique_ptr<Child> child;
  std::thread reader;
  int life = 0;                                   // tells the messages of this process from those of the one before
  int id = 0;                                     // of the job
  bool given = false, loaded = false;             // the job, to the process
  bool stale = false;                             // a knob was turned since, so this job no longer tells its sound
  struct Wish { Json ref; int64_t from, to; };
  std::deque<Wish> wishes;
  bool busy = false;                              // the process works on a part of the first wish
  int64_t until = 0;
  std::string bake;                               // the key to calculate, or empty
  Clock::time_point bakeAt {};                    // not before this
  fs::path draft;                                 // where it goes
  std::fstream file;
  int64_t baked = 0;                              // how much is there, from the start
  Clock::time_point began {};                     // to load
  Clock::time_point told {};                      // when its progress was last sent
  bool baking = false;                            // the process works for the bake, and not for a wish
  std::set<size_t> windows;
  std::string line;                               // of a page that plays it directly, or empty
  bool plays = false;                             // somebody does right now, so everything else waits
  Clock::time_point since = Clock::now();         // when the process last said something, or was asked
};

Settings Settings::load(const std::string& folder) {
  Settings s;
  auto j = Json::parse(contentOf(folder + "/settings.json"), nullptr, false);
  if (!j.is_object()) return s;
  s.server = j.value("server", ""), s.updates = j.value("updates", true), s.keys.client = j.value("client", ""), s.keys.refresh = unsealed(j.value("key", ""));
  return s;
}
void Settings::save(const std::string& folder) const {
  write(folder + "/settings.json", text({ { "server", server }, { "client", keys.client }, { "key", sealed(keys.refresh) }, { "updates", updates } }));
}

Host::Host(std::string folder, std::function<void(const std::string&)> status, std::function<void(const std::string&, double)> searching,
    std::function<void(const std::string&, bool)> awake)
    : folder_(std::move(folder)), status_(std::move(status)), searching_(std::move(searching)), library_(folder_), settings_(Settings::load(folder_)), awake_(folder_, std::move(awake)) {
  fs::create_directories(pathFrom(folder_ + "/cache"));
  std::error_code e;
  for (auto& f : fs::directory_iterator(pathFrom(folder_ + "/cache"), e))  // the server keeps the originals
    if (f.path().extension() == ".part" || f.path().extension() == ".new" || f.last_write_time(e) < fs::file_time_type::clock::now() - std::chrono::hours(24 * 60)) fs::remove(f.path(), e);
  log("Offscreen Plugins starts, version " + std::string(kVersion));
  wanted_ = settings_.server;
  small_ = std::make_unique<Carrier>(), large_ = std::make_unique<Carrier>();
  played_ = Clock::now().time_since_epoch().count();
  updater_ = std::make_unique<Updater>(folder_ + "/update", settings_.updates,
    [this] { return std::chrono::duration<double>(Clock::now().time_since_epoch() - Clock::duration(played_)).count(); },
    [this] { sayPlugins(looked_ ? "ready" : "plugins"); }, [this](const std::string& s) { say({ { "type", "problem" }, { "message", s } }); });
  thinker_ = std::thread([this] { think(); });
  looker_ = std::thread([this] { look(); });
  connector_ = std::thread([this] { stayConnected(); });
}

Host::~Host() {
  updater_ = nullptr;
  stop_ = abandon_ = true, link_.stop(), news_.notify_all();
  thinker_.join(), looker_.join(), connector_.join();
  small_ = nullptr, large_ = nullptr;
  for (auto& [name, l] : layers_) drop(*l);
}

void Host::tell(const std::string& s) {
  { std::lock_guard guard(lock_); if (s == said_) return; said_ = s; }
  log(s), status_(s);
}

void Host::connect(const std::string& server) {
  { std::lock_guard guard(lock_); wanted_ = server, changedServer_ = abandon_ = true; }
  link_.stop(), news_.notify_all();
}
void Host::scan() { again_ = true, news_.notify_all(); }

void Host::post(Task t) { { std::lock_guard guard(lock_); tasks_.push_back(std::move(t)); } news_.notify_all(); }

void Host::look() {
  while (!stop_) {
    if (again_.exchange(false)) {
      looked_ = false, searching_("Looking for plugins", 0);
      library_.scan(stop_, [this](const Progress& p) {
        { std::lock_guard guard(lock_); progress_ = p; }
        sayProgress(), awake_.used();
        if (!p.name.empty()) log("Checking plugin " + std::to_string(p.done + 1) + " of " + std::to_string(p.of) + ": " + p.name);
        if (!p.name.empty()) searching_("Checking plugin " + std::to_string(p.done + 1) + " of " + std::to_string(p.of) + ": " + p.name, double(p.done) / double(p.of));
      }, [this] { sayPlugins("plugins"); });
      if (stop_) return;
      { std::lock_guard guard(lock_); progress_ = {}; }
      looked_ = true, sayPlugins("ready"), searching_(summary(), 1), log(summary());
      for (auto& p : library_.list()) if (p.contains("problem")) log("Not used: " + p.value("name", "") + ", because " + p.value("problem", ""));
    }
    std::unique_lock guard(lock_);
    news_.wait_for(guard, std::chrono::seconds(1), [&] { return stop_ || again_; });
  }
}
void Host::update(bool alone) {
  updater_->alone(alone);
  small_->add([this, alone] { std::lock_guard guard(login_); settings_.updates = alone, settings_.save(folder_); });  // a login may hold them for long
}
Json Host::hello(const char* type) {
  Json j { { "type", type }, { "protocol", kProtocol }, { "shows", true }, { "live", true }, { "version", kVersion }, { "computer", computerName() }, { "plugins", library_.list() } };
  if (auto u = updater_ ? updater_->state() : Json(); !u.is_null()) j["update"] = u;
  return j;
}

void Host::sayProgress() {
  std::lock_guard guard(lock_);                   // also while it is said, or an older one could arrive after the last
  auto& p = progress_;
  if (p.of) say({ { "type", "scanning" }, { "done", p.done }, { "of", p.of }, { "name", p.name } });
}

std::string Host::summary() const {
  size_t good = 0, bad = 0;
  for (auto& p : library_.list()) ++(p.contains("problem") ? bad : good);
  return (good == 1 ? "1 plugin is ready" : std::to_string(good) + " plugins are ready") + (bad ? ", and " + std::to_string(bad) + " could not be used" : "");
}

void Host::stayConnected() {
  for (int tries = 0; !stop_;) {
    std::string server;
    {
      std::unique_lock guard(lock_);
      news_.wait_for(guard, std::chrono::seconds(1), [&] { return stop_ || !wanted_.empty(); });
      if (stop_) return;
      if (wanted_.empty()) continue;
      changedServer_ = abandon_ = false, server = wanted_;
    }
    bool wait = true;
    try {
      tell("Connecting to " + server);
      {
        std::lock_guard guard(login_);
        if (server != settings_.server) settings_ = { server, {}, settings_.updates }, tokenUntil_ = {};
        if (settings_.keys.client.empty()) {
          tell("Waiting for the login in your browser");
          settings_.keys = logIn(server, computerName(), abandon_, token_), settings_.save(folder_);
          tokenUntil_ = Clock::now() + std::chrono::minutes(45);
        }
      }
      link_.run(server, token(), [&] {
        if (stop_ || abandon_) throw Error("interrupted");
        tries = 0;
        tell("Connected to " + server);
        sayPlugins("hello");
        if (looked_) sayPlugins("ready"); else sayProgress();
        post([this] {                             // the server sends again what it still wants
          for (auto& [name, l] : layers_) l->wishes.clear();
        });
      }, [&](std::string data, bool isText) { post([this, data = std::move(data), isText] { heard(data, isText); }); });
      wait = false;
    } catch (const Refused& e) {
      { std::lock_guard guard(login_); settings_.keys = {}, tokenUntil_ = {}; }
      tell(e.what());
      wait = tries > 0;
    } catch (const std::exception& e) { tell(e.what()); }
    std::unique_lock guard(lock_);
    if (wait) news_.wait_for(guard, std::chrono::seconds(std::min(60, 1 << std::min(tries, 6))), [&] { return stop_ || changedServer_; });
    ++tries;
  }
}

std::string Host::server() { std::lock_guard guard(login_); return settings_.server; }
std::string Host::token() {
  std::lock_guard guard(login_);
  if (settings_.keys.client.empty()) return {};    // a server without a password
  if (Clock::now() > tokenUntil_) {
    token_ = renew(settings_.server, settings_.keys), settings_.save(folder_);
    tokenUntil_ = Clock::now() + std::chrono::minutes(45);
  }
  return token_;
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
    catch (const std::exception& e) { log(std::string("Problem: ") + e.what()), say({ { "type", "problem" }, { "message", e.what() } }); }
    if (!going_.empty() || std::any_of(layers_.begin(), layers_.end(), [](auto& l) { return l.second->plays; })) awake_.used();
    awake_.check();
    auto now = Clock::now();
    bool rests = looked_ && !again_ && leaving_ == 0 && coming_.empty() && going_.empty();
    for (auto& [name, l] : layers_) {
      pump(name, *l);
      rests = rests && !l->busy && l->wishes.empty() && l->bake.empty() && l->windows.empty() && l->line.empty() && !(l->given && !l->loaded);
      if (!l->child) continue;
      auto quiet = now - l->since;
      bool loading = l->given && !l->loaded;
      if (((loading && quiet > kLoading) || (l->busy && quiet > kPlaying)) && !l->child->showsWindow()) {
        drop(*l);
        problem(name, "a plugin stopped answering, so it was closed", true);
      } else if (!loading && !l->busy && l->wishes.empty() && l->bake.empty() && l->windows.empty() && l->line.empty() && quiet > kIdle) drop(*l);
    }
    if (!rests) played_ = now.time_since_epoch().count();
  }
}

void Host::heard(const std::string& data, bool isText) {
  awake_.reached();
  if (!isText || data == "pong") return;
  auto j = Json::parse(data);
  try { obey(j); }
  catch (const std::exception& e) {
    if (j.contains("layer")) problem(j["layer"], e.what());
    else throw;
  }
}

void Host::obey(const Json& j) {
  auto what = j.at("do").get<std::string>();
  // A page that only shows a window, and what the server repeats on each connection, must not keep the PC awake for ever.
  if (what == "render" || what == "live" || what == "window" || what == "describe" || (what == "hand" && !j.value("events", Json::array()).empty())) awake_.used();
  if (what == "scan") return scan();
  if (what == "update") return updater_->now();
  if (what == "list") return sayPlugins(looked_ ? "ready" : "plugins"), sayProgress();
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
  if (what == "live" && j.value("over", false)) {
    if (auto it = layers_.find(name); it != layers_.end()) {
      std::erase_if(it->second->wishes, [&](auto& w) { return w.from == kLive && w.ref["line"] == j["line"]; });
      if (it->second->child) it->second->child->write(packed({ { { "do", "live" }, { "line", j.at("line") } }, {} }));
    }
    return;
  }
  if (what == "hand") {
    auto it = layers_.find(name);
    auto at = j.at("at").get<std::string>();
    if (it != layers_.end() && it->second->child)
      for (auto i : it->second->windows) if (it->second->place(i) == at) {
        Json on = j;
        on.erase("layer"), on.erase("at"), on["index"] = i;
        return void(it->second->child->write(packed({ on, {} })));
      }
    if (!j.value("over", false)) say({ { "type", "window" }, { "layer", name }, { "at", at }, { "open", false } });
    return;
  }
  auto& slot = layers_[name];
  if (!slot) slot = std::make_unique<Layer>(), slot->name = name;
  auto& l = *slot;
  if (what == "job") {
    auto key = j.at("key").get<std::string>();
    if (!isKey(key)) throw Error("this is not the key of a job");
    l.places = j.value("places", std::vector<std::string>());
    if (key == l.key && j.at("project") == l.project && !j.value("again", false)) return;  // it is known, and whatever runs for it goes on
    l.key = key;
    l.project = j.at("project"), l.job = j.at("job"), ++l.id;
    std::erase_if(l.wishes, [](auto& w) { return w.from >= 0; });  // a window that is still on its way opens anyway
    l.given = l.loaded = l.stale = l.busy = false, l.files.clear(), l.bake.clear(), l.file.close(), l.baked = 0;
    for (auto& p : l.job.at("chain")) if (auto f = p.value("state", ""); !f.empty()) l.files.push_back(f);
    if (auto f = l.job.value("input", ""); !f.empty()) l.files.push_back(f);
    log("New job for " + called(name) + ", with " + std::to_string(l.job.value("notes", Json::array()).size()) + " notes");
  } else if (l.job.is_null()) throw Error("there is no job for this layer yet");
  else if (what == "render") {
    l.wishes.push_back({ j.value("ref", Json()), std::max<int64_t>(0, j.at("from")), j.at("to") });
  } else if (what == "live") {
    log("Somebody plays " + called(name) + " from a page");
    l.wishes.push_front({ { { "do", "live" }, { "line", j.at("line") }, { "offer", j.at("offer") } }, kLive, 0 });
  } else if (what == "bake") {
    if (l.stale) return;                          // the server hears of the change, and sends another job
    if (l.bake != l.key) log("Asked to record " + called(name));
    if (fs::exists(pathFrom(bakePath(l.key)))) return deliver(name, l.project, l.key);
    if (l.bake == l.key) return;
    l.bakeAt = Clock::now() + std::chrono::milliseconds(int64_t(1000 * std::clamp(j.value("after", 0.0), 0.0, 60.0)));
    l.file.close(), l.baked = 0, l.bake = l.key;
    l.draft = pathFrom(bakePath(l.key) + "." + std::to_string(++lives_) + ".part");
    l.file.open(l.draft, std::ios::binary | std::ios::in | std::ios::out | std::ios::trunc);
    l.file << wavHead(0);
  } else if (what == "window") {
    auto index = j.at("index").get<size_t>();
    log(std::string("Asked to ") + (j.value("open", true) ? "open" : "close") + " the window of plugin " + std::to_string(index + 1) + " in " + called(name));
    if (!l.child || !l.loaded) l.wishes.push_back({ {}, j.value("open", true) ? kOpen : kClose, int64_t(index) });  // once the plugin is there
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

void Host::fileCame(const std::string& project, const std::string& file, const std::string& why) {
  coming_.erase(cached(project, file));
  for (auto& [name, l] : layers_) {
    if (l->project != project || std::find(l->files.begin(), l->files.end(), file) == l->files.end()) continue;
    try {
      if (!why.empty()) throw Error(why);
      prepare(name, *l);
    } catch (const std::exception& e) { problem(name, e.what()); }
  }
}

void Host::deliver(const std::string& name, const std::string& project, const std::string& key) {
  if (!going_.insert(project + "/" + key).second) return;
  large_->add([this, name, project, key] {
    std::string why;
    try { upload(server(), token(), "/api/projects/" + project + "/baked/" + key + ".wav", bakePath(key), stop_); }
    catch (const std::exception& e) { why = e.what(); }
    post([this, name, project, key, why] {
      going_.erase(project + "/" + key);
      if (why.empty()) log("Recorded and sent " + called(name)), say({ { "type", "baked" }, { "layer", name }, { "project", project }, { "key", key } });
      else problem(name, why);
    });
  });
}

// Gives the job to the process, once its files are here.
void Host::prepare(const std::string& name, Layer& l) {
  if (l.given || l.job.is_null()) return;
  bool here = true;
  for (auto& f : l.files) {
    auto path = cached(l.project, f);
    if (fs::exists(pathFrom(path))) continue;
    here = false;
    if (!coming_.insert(path).second) continue;
    small_->add([this, project = l.project, f, path] {
      std::string why;
      try {
        std::string address = "/files/" + project + "/";
        for (unsigned char c : f)                 // as a web address
          if (std::isalnum(c) || std::strchr("-_.~/", c)) address += char(c);
          else address += '%', address += "0123456789ABCDEF"[c >> 4], address += "0123456789ABCDEF"[c & 15];
        download(server(), token(), address, path);
        auto stem = pathFrom(path).stem().string();
        if (pathFrom(f).stem().string() == stem && isHash(stem) && hex(sha256(contentOf(path))) != stem) fs::remove(pathFrom(path)), throw Error(f + " is damaged");
      } catch (const std::exception& e) { why = e.what(); }
      post([this, project, f, why] { fileCame(project, f, why); });
    });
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
    log("Starting a process for " + called(name));
    l.reader = std::thread([this, name, life = l.life, child = l.child.get()] {
      for (Message m; receive(*child, m); m = {}) post([this, name, life, m = std::move(m)]() mutable { answered(name, life, std::move(m)); });
      post([this, name, life] { ended(name, life); });
    });
  }
  l.child->write(packed({ { { "do", "job" }, { "id", l.id }, { "layer", name }, { "job", l.job }, { "paths", paths }, { "states", states }, { "input", file(l.job, "input") } }, {} }));
  l.given = true, l.since = l.began = Clock::now();
}

// Asks for one second at a time: first what somebody waits to hear, and only while the line keeps up, then the bake.
void Host::pump(const std::string& name, Layer& l) {
  if ((!l.wishes.empty() || !l.bake.empty()) && !l.given) {
    try { prepare(name, l); } catch (const std::exception& e) { l.bake.clear(), problem(name, e.what()); }
  }
  if (!l.loaded || !l.child || l.busy) return;
  auto ask = [&](int64_t from, int64_t to, bool baking) {
    l.child->write(packed({ { { "do", "render" }, { "id", l.id }, { "from", from }, { "to", l.until = to } }, {} }));
    l.busy = true, l.baking = baking, l.since = Clock::now();
  };
  while (!l.wishes.empty()) {
    auto& w = l.wishes.front();
    if (w.from == kLive) {
      l.child->write(packed({ w.ref, {} })), l.wishes.pop_front();
      continue;
    }
    if (w.from < 0) {
      l.child->write(packed({ { { "do", "window" }, { "id", l.id }, { "index", w.to }, { "open", w.from == kOpen } }, {} }));
      l.wishes.pop_front();
      continue;
    }
    if (l.plays) return;
    if (link_.waiting() > kAhead) break;          // the bake can go on meanwhile
    if (w.from >= w.to) { l.wishes.pop_front(); continue; }
    if (l.bake.empty() || w.from >= l.baked) {
      if (!l.bake.empty()) l.baked = 0;           // the plugins can't go on with the bake after a jump
      return ask(w.from, std::min(w.to, w.from + kRate), false);
    }
    auto frames = std::min({ w.to - w.from, l.baked - w.from, int64_t(kRate / 5) });
    std::string sound(size_t(frames * 8), 0);
    l.file.seekg(kHead + w.from * 8).read(sound.data(), std::streamsize(sound.size())), l.file.clear();
    link_.send(binary({ { { "type", "piece" }, { "layer", name }, { "ref", w.ref }, { "from", w.from }, { "frames", frames }, { "end", false } }, std::move(sound) }), false);
    w.from += frames;
  }
  if (!l.plays && !l.bake.empty() && Clock::now() >= l.bakeAt) ask(l.baked, l.baked + kRate, true);
}

void Host::answered(const std::string& name, int life, Message m) {
  auto it = layers_.find(name);
  if (it == layers_.end() || it->second->life != life) return;
  auto& l = *it->second;
  auto& j = m.json;
  auto type = j.at("type").get<std::string>();
  bool current = j.value("id", l.id) == l.id;
  l.since = Clock::now();
  if (type != "picture") awake_.used();
  if (type == "window") {
    auto index = j.at("index").get<size_t>();
    if (j.at("open")) l.windows.insert(index); else l.windows.erase(index);
    log(std::string(j["open"] ? "Opened" : "Closed") + " the window of plugin " + std::to_string(index + 1) + " in " + called(name));
    return say({ { "type", "window" }, { "layer", name }, { "index", index }, { "at", l.place(index) }, { "open", j["open"] } });
  }
  if (type == "live") {
    if (j.contains("plays")) {
      l.plays = j["plays"];
      if (l.plays) l.busy = false, l.baked = 0;   // the plugins start afresh afterwards
      return;
    }
    if (!j.value("over", false)) l.line = j.at("line");
    else if (log("Nobody plays " + called(name) + " any more: " + j.value("why", "")); l.line == j.at("line").get<std::string>()) l.line.clear();
    j["layer"] = name;
    return say(j);
  }
  if (type == "picture") {
    j["layer"] = name, j["at"] = l.place(j["index"].get<size_t>()), j.erase("index");
    return link_.send(binary(m), false);
  }
  if (!current) return;                           // about a job that was replaced
  if (type == "loaded") {
    l.loaded = true;
    log("Loaded " + called(name) + " in " + std::to_string(std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now() - l.began).count()) + " ms");
  }
  else if (type == "problem") l.busy = false, l.bake.clear(), problem(name, j.at("message"));
  else if (type == "piece" && l.busy && l.baking) {
    auto frames = j["frames"].get<int64_t>();
    if (m.bytes.empty()) m.bytes.assign(size_t(frames * 8), 0);
    l.file.seekp(kHead + l.baked * 8).write(m.bytes.data(), std::streamsize(m.bytes.size()));
    l.baked += frames;
    if (l.baked >= l.until || j["end"]) l.busy = false;
    if (!j["end"]) {
      if (auto now = Clock::now(); now - l.told > std::chrono::milliseconds(500)) {
        l.told = now;
        say({ { "type", "baking" }, { "layer", name }, { "project", l.project }, { "key", l.bake }, { "done", double(l.baked) / kRate / l.job.at("seconds").get<double>() } });
      }
      return;
    }
    auto key = std::exchange(l.bake, "");
    l.file.seekp(0) << wavHead(l.baked);
    bool good = bool(l.file.flush());
    l.file.close();
    if (!good) throw Error("the disk of this computer is full");
    fs::resize_file(l.draft, uintmax_t(kHead + l.baked * 8));
    fs::rename(l.draft, pathFrom(bakePath(key)));
    deliver(name, l.project, key);
  } else if (type == "piece" && l.busy && !l.wishes.empty()) {
    auto& w = l.wishes.front();
    link_.send(binary({ { { "type", "piece" }, { "layer", name }, { "ref", w.ref }, { "from", w.from }, { "frames", j["frames"] }, { "end", j["end"] } }, std::move(m.bytes) }), false);
    w.from += j["frames"].get<int64_t>();
    if (w.from >= l.until || j["end"]) l.busy = false;
    if (w.from >= w.to || j["end"]) l.wishes.pop_front();
  } else if (type == "changed") {
    l.wishes.clear(), l.busy = false, l.stale = true, l.bake.clear();
    Json news { { "type", "changed" }, { "layer", name }, { "project", l.project }, { "index", j["index"] }, { "at", l.place(j["index"]) }, { "moved", j["moved"] }, { "holding", j["holding"] } };
    if (j["holding"]) return say(news);
    log("A change in the window of " + called(name));
    auto mark = hex(sha256(m.bytes)), path = folder_ + "/cache/" + mark + ".vstpreset";
    write(path, m.bytes);
    news["state"] = "plugins/" + mark + ".vstpreset";
    ++leaving_;
    small_->add([this, name, news, path] {
      std::string why;
      try { upload(server(), token(), "/api/projects/" + news["project"].get<std::string>() + "/" + news["state"].get<std::string>(), path, stop_); }
      catch (const std::exception& e) { why = e.what(); }
      post([this, name, news, why] { --leaving_; if (why.empty()) say(news); else problem(name, why); });
    });
  }
}

void Host::ended(const std::string& name, int life) {
  auto it = layers_.find(name);
  if (it == layers_.end() || it->second->life != life || !it->second->child) return;
  auto& l = *it->second;
  auto bake = l.bake;
  drop(l);
  problem(name, "a plugin crashed. The others go on, and it starts again when it is needed", true);
  if (!bake.empty() && bake != l.failed) l.failed = bake, obey({ { "do", "bake" }, { "layer", name } });  // once more
}

void Host::drop(Layer& l) {
  if (l.child) l.child->kill();
  if (l.reader.joinable()) l.reader.join();
  if (!l.line.empty()) say({ { "type", "live" }, { "layer", l.name }, { "line", l.line }, { "over", true }, { "why", "the plugins were closed" } });
  l.line.clear(), l.plays = false;
  l.child = nullptr, l.life = 0, l.given = l.loaded = l.busy = l.stale = false, l.wishes.clear(), l.bake.clear(), l.file.close();
}

std::string Host::called(const std::string& name) const {
  auto it = layers_.find(name);
  std::string out;
  if (it != layers_.end() && it->second->job.is_object())
    for (auto& p : it->second->job["chain"]) out += (out.empty() ? "" : " + ") + library_.nameOf(p.value("plugin", ""));
  return out.empty() ? name : out + " (" + name + ")";
}

void Host::problem(const std::string& name, const std::string& message, bool crashed) {
  log("Problem with " + called(name) + ": " + message);
  say({ { "type", "problem" }, { "layer", name }, { "message", message }, { "crashed", crashed } });
  if (auto it = layers_.find(name); it != layers_.end()) {
    it->second->wishes.clear(), it->second->bake.clear();
    if (crashed) for (auto i : std::exchange(it->second->windows, {})) say({ { "type", "window" }, { "layer", name }, { "index", i }, { "at", it->second->place(i) }, { "open", false } });
  }
}

}  // namespace offscreen
