cmake_minimum_required(VERSION 3.22)
project(pressay_word_count LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)

if(NOT PRESSAY_WORD_COUNT_NODE)
  find_program(PRESSAY_WORD_COUNT_NODE NAMES node REQUIRED)
endif()
set(manifest "${CMAKE_CURRENT_SOURCE_DIR}/sources.json")
set(downloads "${CMAKE_CURRENT_BINARY_DIR}/downloads")
set(generator "${CMAKE_CURRENT_SOURCE_DIR}/../scripts/generate-native-data.mjs")
set(source_cache "${CMAKE_CURRENT_SOURCE_DIR}/../../../scripts/development/cache/native-source-cache.mjs")
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${manifest}" "${source_cache}")

execute_process(
  COMMAND "${PRESSAY_WORD_COUNT_NODE}" "${source_cache}" archives "${manifest}" "${downloads}"
  COMMAND_ERROR_IS_FATAL ANY
)
file(READ "${manifest}" sources)
string(JSON icu_url GET "${sources}" icu url)
string(JSON emoji_url GET "${sources}" emoji url)
string(JSON icu_sha GET "${sources}" icu sha256)
get_filename_component(icu_archive "${icu_url}" NAME)
get_filename_component(emoji_file "${emoji_url}" NAME)

set(unpacked "${CMAKE_CURRENT_BINARY_DIR}/icu-${icu_sha}")
if(NOT EXISTS "${unpacked}/complete")
  file(MAKE_DIRECTORY "${unpacked}")
  file(ARCHIVE_EXTRACT INPUT "${downloads}/${icu_archive}" DESTINATION "${unpacked}")
  file(TOUCH "${unpacked}/complete")
endif()
set(icu "${unpacked}/icu/source")
set(data "${icu}/data/in/icudt78l.dat")

add_custom_command(
  OUTPUT "${CMAKE_CURRENT_BINARY_DIR}/icu_data.cpp" "${CMAKE_CURRENT_BINARY_DIR}/emoji_sequences.h"
  COMMAND "${PRESSAY_WORD_COUNT_NODE}" "${generator}" "${data}" "${downloads}/${emoji_file}" "${CMAKE_CURRENT_BINARY_DIR}"
  DEPENDS "${generator}" "${data}" "${downloads}/${emoji_file}"
  VERBATIM
)

file(GLOB icu_sources CONFIGURE_DEPENDS "${icu}/common/*.cpp")
add_library(pressay_word_count_icu OBJECT ${icu_sources})
target_include_directories(pressay_word_count_icu PUBLIC "${icu}/common")
target_compile_definitions(pressay_word_count_icu PRIVATE U_COMMON_IMPLEMENTATION PUBLIC
  U_STATIC_IMPLEMENTATION UCONFIG_NO_FILE_IO=1 U_LIB_SUFFIX_C_NAME=_pressay U_HAVE_LIB_SUFFIX=1)
if(EMSCRIPTEN)
  target_compile_definitions(pressay_word_count_icu PRIVATE U_HAVE_TZNAME=0 U_HAVE_TIMEZONE=0 U_HAVE_TZSET=0)
endif()
set_target_properties(pressay_word_count_icu PROPERTIES CXX_VISIBILITY_PRESET hidden)

set(core_sources count_words.cpp "${CMAKE_CURRENT_BINARY_DIR}/icu_data.cpp" "${CMAKE_CURRENT_BINARY_DIR}/emoji_sequences.h")
if(EMSCRIPTEN)
  set(core pressay_word_count_wasm)
  add_executable(${core} ${core_sources})
  target_link_options(${core} PRIVATE
    "-sSINGLE_FILE=1" "-sWASM_ASYNC_COMPILATION=0" "-sENVIRONMENT=web" "-sALLOW_MEMORY_GROWTH=1"
    "-sEXPORTED_RUNTIME_METHODS=HEAPU16"
    "-sEXPORTED_FUNCTIONS=_pressay_count_words,_malloc,_free")
else()
  set(core pressay_word_count_core)
  add_library(${core} STATIC ${core_sources})
endif()
target_include_directories(${core} PUBLIC include PRIVATE "${CMAKE_CURRENT_BINARY_DIR}")
target_link_libraries(${core} PRIVATE pressay_word_count_icu)
set_target_properties(${core} PROPERTIES CXX_VISIBILITY_PRESET hidden)

if(ANDROID OR PRESSAY_WORD_COUNT_JVM)
  add_library(pressay_word_count SHARED jni.cpp)
  target_link_libraries(pressay_word_count PRIVATE pressay_word_count_core)
  if(PRESSAY_WORD_COUNT_JVM)
    if(WIN32)
      # Match System.mapLibraryName with both MinGW and MSVC.
      set_target_properties(pressay_word_count PROPERTIES PREFIX "")
    endif()
    find_package(JNI REQUIRED)
    target_link_libraries(pressay_word_count PRIVATE JNI::JNI)
  endif()
endif()
