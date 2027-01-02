cmake_minimum_required(VERSION 3.11)
project(rnapp)

set(RNOH_APP_DIR "${CMAKE_CURRENT_SOURCE_DIR}")
set(NODE_MODULES "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../node_modules")
set(RNOH_CPP_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../../../oh_modules/@rnoh/react-native-openharmony/src/main/cpp")
set(RNOH_GENERATED_DIR "${CMAKE_CURRENT_SOURCE_DIR}/generated")
set(LOG_VERBOSITY_LEVEL 1)
set(CMAKE_ASM_FLAGS "-Wno-error=unused-command-line-argument -Qunused-arguments")
set(CMAKE_CXX_FLAGS "-fstack-protector-strong -Wl,-z,relro,-z,now,-z,noexecstack -s -fPIE -pie")
set(WITH_HITRACE_SYSTRACE ON)
set(WITH_HITRACE_REACT_MARKER ON)
set(OH_MODULES_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../../../oh_modules") # required by 'autolink_libraries'
# The JS engine stays on RNOH's default Hermes. Neither it nor the system JSVM ships Intl; the HarmonyOS bundle fills in
# the parts the app uses via harmony/js-polyfills/intl.js.

add_subdirectory("${RNOH_CPP_DIR}" ./rn)

include("${CMAKE_CURRENT_SOURCE_DIR}/autolinking.cmake")

# Recording Ogg/Opus codec: the same C implementation as Android / iOS (apps/mobile/audio/codec).
add_subdirectory("${CMAKE_CURRENT_SOURCE_DIR}/../../../../../audio/codec" ./pressay-codec)

file(GLOB GENERATED_CPP_FILES "${CMAKE_CURRENT_SOURCE_DIR}/generated/*.cpp") # this line is needed by codegen v1
add_library(rnoh_app SHARED
    ${GENERATED_CPP_FILES}
    "./PackageProvider.cpp"
    "./pressay/PressayRecordings.cpp"
    "${RNOH_CPP_DIR}/RNOHAppNapiBridge.cpp"
)
target_link_libraries(rnoh_app PUBLIC rnoh pressay-recording)

# The input method extension (no RN runtime) calls the same encoder directly via NAPI.
add_subdirectory("${CMAKE_CURRENT_SOURCE_DIR}/../../../../../../../packages/word-count/native" ./word-count)
add_library(pressay_codec SHARED "./pressay/CodecNapi.cpp")
target_link_libraries(pressay_codec PRIVATE pressay_word_count_core pressay-recording libace_napi.z.so)

# Pinyin engine for the input method extension: the librime session core shared with iOS / Android
# (apps/mobile/ime/cpp), behind a NAPI shell. librime and its deps are prebuilt static libraries
# (node scripts/build-librime.mjs ohos); link order matches build-librime.mjs ANDROID_LINK_ORDER.
set(PRESSAY_MOBILE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../../../..")
set(LIBRIME "${PRESSAY_MOBILE_DIR}/../../artifacts/mobile/librime/ohos/${OHOS_ARCH}")
if(NOT EXISTS "${LIBRIME}/lib/librime.a")
  message(FATAL_ERROR "librime 缺失：${LIBRIME}；先运行 node scripts/build-librime.mjs ohos")
endif()
add_library(pressay_ime SHARED
    "./pressay/ImeNapi.cpp"
    "${PRESSAY_MOBILE_DIR}/ime/cpp/PressayRime.cpp")
target_compile_features(pressay_ime PRIVATE cxx_std_17)
target_include_directories(pressay_ime PRIVATE "${PRESSAY_MOBILE_DIR}/ime/cpp" "${LIBRIME}/include")
target_link_libraries(pressay_ime PRIVATE
    "${LIBRIME}/lib/librime.a"
    "${LIBRIME}/lib/libopencc.a"
    "${LIBRIME}/lib/libmarisa.a"
    "${LIBRIME}/lib/libleveldb.a"
    "${LIBRIME}/lib/libyaml-cpp.a"
    libace_napi.z.so)
target_link_options(pressay_ime PRIVATE "-Wl,--no-undefined")

autolink_libraries(rnoh_app)

# react-native-reanimated's CSS sources use std::stringstream without including <sstream>. Debug builds get it
# through the Hermes debugger headers (HERMES_ENABLE_DEBUGGER); release builds do not, and fail to compile.
target_compile_options(rnoh_reanimated PRIVATE -include sstream)
