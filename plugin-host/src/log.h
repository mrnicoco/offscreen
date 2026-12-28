// What happened lately, for the window of the program and for a file that can be sent to somebody.
#pragma once
#include <functional>
#include <string>

namespace offscreen {

// Writes to log.txt in this folder. `seen` gets each line too, from any thread.
void startLog(const std::string& folder, std::function<void(const std::string& line)> seen);
std::string logFile();
void log(const std::string& line);         // nothing happens before startLog

}  // namespace offscreen
