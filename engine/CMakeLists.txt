cmake_minimum_required(VERSION 3.20)
project(offscreen_engine CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release)
endif()

find_package(nlohmann_json 3.11 QUIET)
if(NOT nlohmann_json_FOUND)
  include(FetchContent)
  FetchContent_Declare(json URL https://github.com/nlohmann/json/releases/download/v3.11.3/json.tar.xz
    URL_HASH SHA256=d6c65aca6b1ed68e7a182f4757257b107ae403032760ed6ef121c9d55e81757d)
  FetchContent_MakeAvailable(json)
endif()

find_package(Threads REQUIRED)
add_library(engine STATIC src/builder.cpp src/ear.cpp src/engine.cpp src/files.cpp src/headphones.cpp src/kit.cpp src/live.cpp src/midi.cpp src/pick.cpp src/plugin.cpp src/sampler.cpp src/score.cpp
  src/wav.cpp src/workers.cpp)
target_include_directories(engine PUBLIC src)
target_link_libraries(engine PUBLIC nlohmann_json::nlohmann_json Threads::Threads)
# Keeps the result of every sum independent of how the compiler groups the operations.
if(MSVC)
  target_compile_options(engine PRIVATE /W4)
else()
  target_compile_options(engine PRIVATE -Wall -Wextra -ffp-contract=off)
endif()

add_executable(offscreen src/main.cpp)
target_link_libraries(offscreen PRIVATE engine)

enable_testing()
add_executable(engine_tests tests/engine_tests.cpp)
target_link_libraries(engine_tests PRIVATE engine)
add_test(NAME engine COMMAND engine_tests)
