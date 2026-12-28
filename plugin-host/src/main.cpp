// Plays the VST 3 plugins of this computer for the Offscreen server.
#include <chrono>
#include <cstdio>
#include <fstream>
#include <iostream>
#include <thread>
#include "commands.h"
#include "host.h"
#include "log.h"
#include "update.h"
#ifdef _WIN32
#include "tray.h"
#include <windows.h>
#endif

using namespace offscreen;

namespace {

constexpr const char* kHelp =
  "offscreen-plugins                      stay on, and play plugins for the server (on Windows, beside the clock)\n"
  "offscreen-plugins connect <address>    the same without a window, for the server at this address\n"
  "offscreen-plugins list                 find the plugins of this computer, and print them as JSON\n";

// On Windows, a program without a window of its own has to ask for the one it was started from.
void useTerminal() {
#ifdef _WIN32
  if (GetFileType(GetStdHandle(STD_OUTPUT_HANDLE)) != FILE_TYPE_UNKNOWN || !AttachConsole(ATTACH_PARENT_PROCESS)) return;
  FILE* f;
  freopen_s(&f, "CONOUT$", "w", stdout), freopen_s(&f, "CONOUT$", "w", stderr);
#endif
}

int stayOn(const std::string& server) {
  startLog(dataFolder(), [](const std::string& s) { std::printf("%s\n", s.c_str()), std::fflush(stdout); });
  Host host(dataFolder(), [](const std::string&) {}, [](const std::string&, double) {});
  if (!server.empty()) host.connect(server);
  for (;;) std::this_thread::sleep_for(std::chrono::hours(1));
}

int list() {
  Library library(dataFolder());
  library.scan(false, [](const Progress& p) { if (!p.name.empty()) std::cerr << p.done + 1 << " of " << p.of << ": " << p.name << "\n"; }, [] {});
  std::cout << library.list().dump(2) << "\n";
  return 0;
}

}  // namespace

int main(int argc, char** argv) {
  auto args = arguments(argc, argv);
  auto command = args.empty() ? "" : args[0];
  try {
    if (command == "worker") return worker();
    if (command == "scan" && args.size() == 3) return scanFile(args[1], std::stoi(args[2]));
#ifdef _WIN32
    if (command == "update" && args.size() == 3) return finishUpdate(args[1], args[2]);
    if (command.empty() || command == "quiet") return tray(command == "quiet");
#else
    if (command.empty()) return stayOn("");
#endif
    useTerminal();
    if (command == "list") return list();
    if (command == "connect" && args.size() == 2) return stayOn(args[1]);
    std::fputs(kHelp, stderr);
    return 2;
  } catch (const std::exception& e) {
    std::fprintf(stderr, "offscreen-plugins: %s\n", e.what());
    return 1;
  }
}
