cmake_minimum_required(VERSION 3.25)
project(offscreen_plugins C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release)
endif()
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")  # one file that needs nothing else
option(OFFSCREEN_TEST_PLUGINS "Build the plugins that the tests use" OFF)

include(FetchContent)
FetchContent_Declare(json URL https://github.com/nlohmann/json/releases/download/v3.11.3/json.tar.xz
  URL_HASH SHA256=d6c65aca6b1ed68e7a182f4757257b107ae403032760ed6ef121c9d55e81757d)

# Steinberg's VST 3 kit, under the MIT licence. Only the parts that a host needs.
set(VST3_TAG v3.8.1_build_84)
function(vst3_part name repository hash)
  FetchContent_Declare(${name} URL https://codeload.github.com/steinbergmedia/${repository}/tar.gz/refs/tags/${VST3_TAG}
    URL_HASH SHA256=${hash} DOWNLOAD_NAME ${repository}.tar.gz SOURCE_DIR ${CMAKE_BINARY_DIR}/vst3/${name} SOURCE_SUBDIR none)
endfunction()
vst3_part(base vst3_base 3ac62b2e271b87863ce50399b40549c204fc21065134247f87d8b84381692ced)
vst3_part(pluginterfaces vst3_pluginterfaces 19e88e225b6ecb4a3c429d3ff2fd511be9c6c8b8b1c7e86b05949b45c0553e2d)
vst3_part(public.sdk vst3_public_sdk f683db0c831dd6603a1bb8c7747a6e1dd223ac3423e288b08c5706cf30b76ae8)
vst3_part(cmake vst3_cmake c44d53d89f826e62d4823c114e4922e08ba811db4c92c27a08ead33d9e4d9b3e)

# curl speaks HTTPS and WebSocket. On Windows it uses the encryption of Windows itself.
foreach(off BUILD_CURL_EXE BUILD_SHARED_LIBS BUILD_TESTING BUILD_LIBCURL_DOCS BUILD_MISC_DOCS ENABLE_CURL_MANUAL CURL_USE_LIBPSL CURL_USE_LIBSSH2
    USE_LIBIDN2 USE_NGHTTP2 CURL_BROTLI CURL_ZSTD CURL_ZLIB)
  set(${off} OFF CACHE BOOL "" FORCE)
endforeach()
foreach(protocol DICT FILE FTP GOPHER IMAP IPFS LDAP LDAPS MQTT POP3 RTSP SMB SMTP TELNET TFTP)
  set(CURL_DISABLE_${protocol} ON CACHE BOOL "" FORCE)
endforeach()
set(CURL_DISABLE_INSTALL ON CACHE BOOL "" FORCE)
if(WIN32)
  set(CURL_USE_SCHANNEL ON CACHE BOOL "" FORCE)
  set(CURL_STATIC_CRT ON CACHE BOOL "" FORCE)
endif()
FetchContent_Declare(curl URL https://codeload.github.com/curl/curl/tar.gz/refs/tags/curl-8_19_0 DOWNLOAD_NAME curl.tar.gz)
FetchContent_MakeAvailable(json base pluginterfaces public.sdk cmake curl)

set(SDK ${CMAKE_BINARY_DIR}/vst3)
file(GLOB PLUGINTERFACES ${SDK}/pluginterfaces/base/*.cpp)
set(HOSTING ${SDK}/public.sdk/source/vst/hosting)
add_library(vst3_host STATIC ${PLUGINTERFACES}
  ${SDK}/base/source/baseiids.cpp ${SDK}/base/source/fobject.cpp ${SDK}/base/source/fstring.cpp ${SDK}/base/source/fdebug.cpp ${SDK}/base/source/fbuffer.cpp ${SDK}/base/source/updatehandler.cpp ${SDK}/base/source/timer.cpp
  ${SDK}/base/thread/source/flock.cpp ${SDK}/public.sdk/source/common/commoniids.cpp ${SDK}/public.sdk/source/common/memorystream.cpp ${SDK}/public.sdk/source/common/commonstringconvert.cpp
  ${SDK}/public.sdk/source/vst/utility/stringconvert.cpp ${SDK}/public.sdk/source/vst/vstinitiids.cpp ${SDK}/public.sdk/source/vst/vstpresetfile.cpp
  ${HOSTING}/eventlist.cpp ${HOSTING}/hostclasses.cpp ${HOSTING}/module.cpp ${HOSTING}/parameterchanges.cpp
  ${HOSTING}/pluginterfacesupport.cpp ${HOSTING}/processdata.cpp
  $<IF:$<BOOL:${WIN32}>,${HOSTING}/module_win32.cpp,${HOSTING}/module_linux.cpp>)
target_include_directories(vst3_host SYSTEM PUBLIC ${SDK})
target_compile_definitions(vst3_host PUBLIC $<IF:$<CONFIG:Debug>,DEVELOPMENT=1,RELEASE=1>)
target_compile_features(vst3_host PRIVATE cxx_std_17)
set_target_properties(vst3_host PROPERTIES CXX_STANDARD 17)  # the kit reads UTF-8 paths correctly only in C++17
if(WIN32)
  target_compile_definitions(vst3_host PUBLIC NOMINMAX WIN32_LEAN_AND_MEAN UNICODE _UNICODE _WIN32_WINNT=0x0A00)
  target_link_libraries(vst3_host PUBLIC ole32 shell32 user32)
else()
  target_link_libraries(vst3_host PUBLIC ${CMAKE_DL_LIBS})
endif()

find_package(Threads REQUIRED)
if(WIN32)
  set(PLATFORM src/platform_win.cpp src/window_win.cpp src/screen_win.cpp src/tray_win.cpp src/update_win.cpp)
else()
  set(PLATFORM src/platform_posix.cpp)
endif()
add_library(host STATIC src/plugin.cpp src/player.cpp src/remote.cpp src/worker.cpp src/scan.cpp src/net.cpp src/host.cpp src/awake.cpp src/log.cpp src/sha256.cpp src/update.cpp src/version.cpp ${PLATFORM})
target_include_directories(host PUBLIC src)
target_link_libraries(host PUBLIC vst3_host nlohmann_json::nlohmann_json CURL::libcurl Threads::Threads)
if(MSVC)
  target_compile_options(host PRIVATE /W4 /utf-8 /wd4459)
  target_compile_definitions(host PRIVATE _CRT_SECURE_NO_WARNINGS)
else()
  target_compile_options(host PRIVATE -Wall -Wextra)
endif()

add_executable(offscreen-plugins src/main.cpp)
target_link_libraries(offscreen-plugins PRIVATE host)
set(OFFSCREEN_VERSION "own build" CACHE STRING "What the log calls this version")
set_source_files_properties(src/version.cpp PROPERTIES COMPILE_DEFINITIONS "OFFSCREEN_VERSION=\"${OFFSCREEN_VERSION}\"")
if(WIN32)
  set(NUMBERS 0,0,0,0)
  if(OFFSCREEN_VERSION MATCHES "^([0-9]+)-0?([0-9]+)-0?([0-9]+) ")
    set(NUMBERS ${CMAKE_MATCH_1},${CMAKE_MATCH_2},${CMAKE_MATCH_3},0)
  endif()
  configure_file(src/program.rc program.rc @ONLY)
  target_sources(offscreen-plugins PRIVATE src/app.manifest ${CMAKE_CURRENT_BINARY_DIR}/program.rc)
  set_source_files_properties(${CMAKE_CURRENT_BINARY_DIR}/program.rc PROPERTIES INCLUDE_DIRECTORIES ${CMAKE_CURRENT_SOURCE_DIR}/src)
  target_link_libraries(offscreen-plugins PRIVATE ws2_32 advapi32 gdi32 comctl32)
  target_link_options(offscreen-plugins PRIVATE /SUBSYSTEM:WINDOWS /ENTRY:mainCRTStartup)  # no black window beside the icon
endif()

if(OFFSCREEN_TEST_PLUGINS)
  add_subdirectory(tests)
endif()
