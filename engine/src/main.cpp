// Command line: check, render and describe Offscreen projects.
#include <chrono>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include "engine.h"
#include "files.h"
#include "live.h"
#include "midi.h"
#include "wav.h"

using namespace offscreen;
namespace fs = std::filesystem;

namespace {

constexpr const char* kHelp =
  "offscreen check <project.json>                    find mistakes in a project\n"
  "offscreen settings <project.json>                 list the address and value of every setting\n"
  "offscreen catalogue                               list every source, effect and modulator, as JSON\n"
  "offscreen render <project.json> <out.wav>         calculate the sound\n"
  "    --from <seconds> --to <seconds>               only a part\n"
  "    --track <address>                             only one track, group, bus or layer, before the master\n"
  "    --headphones                                  put every track at its place around the head\n"
  "    --stems <folder>                              also write each track, group and bus\n"
  "    --threads <number>                            1 for a single core, all cores by default\n"
  "    --float                                       32-bit float files instead of 24-bit\n"
  "offscreen jobs <project.json>                     list the plugin layers, and what has to be baked, as JSON\n"
  "offscreen import-midi <file.mid> <new.json>       turn a MIDI file into a project\n"
  "    --into <project.json>                         or add it to a project, as a group\n"
  "    --at <seconds>                                where the group starts\n"
  "    --own-tempo                                   sound as in the file, whatever the tempo of the project\n"
  "offscreen export-midi <project.json> <new.mid>    write the notes of every synth that is not muted\n"
  "offscreen live [--threads <number>]               play and edit for another program, see live.h\n";

Json load(const std::string& path) {
  std::ifstream in(path);
  if (!in) throw Error("cannot open " + path);
  return Json::parse(in);
}
std::string folderOf(const std::string& path) {
  auto f = fs::path(path).parent_path().string();
  return f.empty() ? "." : f;
}

int render(const std::vector<std::string>& args) {
  std::string project, output, stems, track;
  double from = 0, to = -1;
  int threads = 0;
  bool asFloat = false, headphones = false;
  for (size_t i = 0; i < args.size(); ++i) {
    auto value = [&]() -> const std::string& { if (i + 1 >= args.size()) throw Error(args[i] + " needs a value"); return args[++i]; };
    if (args[i] == "--from") from = std::stod(value());
    else if (args[i] == "--to") to = std::stod(value());
    else if (args[i] == "--threads") threads = std::stoi(value());
    else if (args[i] == "--stems") stems = value();
    else if (args[i] == "--track") track = value();
    else if (args[i] == "--float") asFloat = true;
    else if (args[i] == "--headphones") headphones = true;
    else if (args[i].rfind("--", 0) == 0) throw Error("unknown option " + args[i]);
    else if (project.empty()) project = args[i];
    else if (output.empty()) output = args[i];
    else throw Error("unexpected " + args[i]);
  }
  if (output.empty()) throw Error("give a project and an output file");
  if (headphones && !stems.empty()) throw Error("--stems are the tracks before they get their place, so leave out --headphones");
  auto began = std::chrono::steady_clock::now();
  from = std::round(from / kTickSeconds) * kTickSeconds;  // the engine works in steps of 16 samples
  Workers workers(threads);
  Engine engine(load(project), folderOf(project), from, &workers, track, headphones);
  if (to < 0) to = engine.length();
  if (from < 0 || to <= from) throw Error("there is nothing to render between these times");

  WavWriter out(output, asFloat);
  std::vector<std::unique_ptr<WavWriter>> files;
  std::vector<std::vector<float>> parts;
  if (!stems.empty()) {
    fs::create_directories(stems);
    for (auto& name : engine.stems()) files.push_back(std::make_unique<WavWriter>((fs::path(stems) / (name + ".wav")).string(), asFloat));
    parts.resize(files.size());
    engine.captureStems(&parts);
  }
  constexpr size_t kBlock = 4800;
  std::vector<float> l(kBlock), r(kBlock);
  float peak = 0;
  auto total = size_t(std::llround((to - from) * kRate));
  for (size_t done = 0; done < total;) {
    size_t n = std::min(kBlock, total - done);
    engine.render(l.data(), r.data(), n);
    for (size_t i = 0; i < n; ++i) peak = std::max({ peak, std::abs(l[i]), std::abs(r[i]) });
    out.write(l.data(), r.data(), n);
    for (size_t s = 0; s < files.size(); ++s) {
      size_t frames = std::min(n, parts[s].size() / 2);
      std::vector<float> a(frames), b(frames);
      for (size_t i = 0; i < frames; ++i) a[i] = parts[s][2 * i], b[i] = parts[s][2 * i + 1];
      files[s]->write(a.data(), b.data(), frames);
      parts[s].erase(parts[s].begin(), parts[s].begin() + std::ptrdiff_t(2 * frames));
    }
    done += n;
  }
  out.close();
  for (auto& f : files) f->close();
  double took = std::chrono::duration<double>(std::chrono::steady_clock::now() - began).count();
  std::printf("%s: %.2f s of sound in %.2f s, peak %.1f dB%s\n", output.c_str(), double(total) / kRate, took, gainToDb(peak),
              peak > 1 && !asFloat ? ". It is too loud and was cut off: lower the mix or add a limiter" : "");
  for (auto& b : engine.bakes())
    if (b.state != "ready") std::printf("- %s %s\n", b.path.c_str(), b.state == "old" ? "still plays an older version of its plugins" : "is silent, because its plugins were not played yet");
  return 0;
}

// JSON with everything that fits on one line kept on one line.
std::string layout(const Json& j, size_t indent = 0) {
  auto line = j.dump();
  if (!j.is_structured() || line.size() + indent < 120) return line;
  std::string out(1, j.is_object() ? '{' : '['), gap(indent + 2, ' ');
  bool first = true;
  for (auto& [key, value] : j.items()) {
    out += (first ? "\n" : ",\n") + gap + (j.is_object() ? Json(key).dump() + ": " : "") + layout(value, indent + 2);
    first = false;
  }
  return out + "\n" + std::string(indent, ' ') + (j.is_object() ? '}' : ']');
}

int importMidi(const std::vector<std::string>& args) {
  std::string input, output, into;
  double at = 0;
  bool ownTempo = false;
  for (size_t i = 0; i < args.size(); ++i) {
    auto value = [&]() -> const std::string& { if (i + 1 >= args.size()) throw Error(args[i] + " needs a value"); return args[++i]; };
    if (args[i] == "--into") into = value();
    else if (args[i] == "--at") at = std::stod(value());
    else if (args[i] == "--own-tempo") ownTempo = true;
    else if (args[i].rfind("--", 0) == 0) throw Error("unknown option " + args[i]);
    else if (input.empty()) input = args[i];
    else if (output.empty()) output = args[i];
    else throw Error("unexpected " + args[i]);
  }
  if (output.empty()) throw Error("give a MIDI file and a project file to write");
  if (into.empty() && (at != 0 || ownTempo)) throw Error("--at and --own-tempo only work with --into");
  if (at < 0) throw Error("--at can't be before the start of the project");
  bool same = !into.empty() && fs::exists(output) && fs::equivalent(output, into);
  if (fs::exists(output) && !same) throw Error(output + " exists already. Choose another name");
  auto data = readFile(input);
  if (!data) throw Error("cannot open " + input);
  auto midi = readMidi(*data);
  auto name = fs::path(input).stem().string();
  auto project = into.empty() ? newProject(midi, name) : addMidi(load(into), midi, name, at, ownTempo);
  Engine engine(project, folderOf(output));  // refuses a project that could not be opened again
  auto draft = output + ".new";
  std::ofstream out(draft, std::ios::binary);
  out << layout(project) << "\n";
  out.close();
  if (!out) throw Error("cannot write " + draft);
  fs::rename(draft, output);
  size_t notes = 0;
  for (auto& p : midi.patterns) notes += p["notes"].size();
  std::printf("%s: %zu tracks, %zu notes, %.2f s\n", output.c_str(), midi.tracks.size(), notes, engine.length());
  for (auto& r : midi.remarks) std::printf("- %s\n", r.c_str());
  return 0;
}

int exportMidi(const std::vector<std::string>& args) {
  if (args.size() != 2) throw Error("give a project and a MIDI file to write");
  auto [data, remarks] = writeMidi(load(args[0]), folderOf(args[0]));
  std::ofstream out(args[1], std::ios::binary);
  out.write(data.data(), std::streamsize(data.size()));
  out.close();
  if (!out) throw Error("cannot write " + args[1]);
  std::printf("%s\n", args[1].c_str());
  for (auto& r : remarks) std::printf("- %s\n", r.c_str());
  return 0;
}

}  // namespace

int main(int argc, char** argv) {
  std::vector<std::string> args(argv + 1, argv + argc);
  try {
    if (args.empty() || args[0] == "help" || args[0] == "--help") { std::cout << kHelp; return args.empty(); }
    auto command = args[0];
    args.erase(args.begin());
    if (command == "render") return render(args);
    if (command == "live") {
      if (!args.empty() && (args.size() != 2 || args[0] != "--threads")) throw Error("live only takes --threads");
      return live(std::cin, std::cout, args.empty() ? 0 : std::stoi(args[1]));
    }
    if (command == "import-midi") return importMidi(args);
    if (command == "export-midi") return exportMidi(args);
    if (command == "catalogue") { std::cout << Engine::catalogue().dump(2) << "\n"; return 0; }
    if (command != "check" && command != "settings" && command != "jobs") throw Error("unknown command " + command + "\n" + kHelp);
    if (args.size() != 1) throw Error("give one project file");
    Engine engine(load(args[0]), folderOf(args[0]));
    auto all = engine.settings();
    if (command == "jobs") {
      Json list = Json::array();
      for (auto& b : engine.bakes()) list.push_back({ { "path", b.path }, { "key", b.key }, { "state", b.state }, { "job", b.job } });
      std::cout << layout(list) << "\n";
      return 0;
    }
    if (command == "settings") for (auto& s : all) std::printf("%s = %g %s\n", s.path.c_str(), s.value, s.spec.unit);
    else std::printf("%s is fine: %.2f s, %zu settings\n", args[0].c_str(), engine.length(), all.size());
    return 0;
  } catch (const std::exception& e) {
    std::cerr << "offscreen: " << e.what() << "\n";
    return 1;
  }
}
