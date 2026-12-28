// The files that a project names: read from the disk, or given by a program that has no disk, such as a web page.
#pragma once
#include <optional>
#include "sources.h"

namespace offscreen {

std::optional<std::string> readFile(const std::string& path);
bool hasFile(const std::string& path);
std::shared_ptr<const Recording> recordingAt(const std::string& path);  // shared, so an edit does not read the file again

void giveFile(const std::string& path, std::string data);
void giveLength(const std::string& path, size_t frames, int rate);  // enough to check a project, but it plays silence
void forgetFile(const std::string& path);

}  // namespace offscreen
