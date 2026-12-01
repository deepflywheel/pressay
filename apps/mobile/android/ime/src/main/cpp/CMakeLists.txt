# Librime session core Android shell.
# The core conversation source file is located in mobile/ime/cpp, shared between both ends; only a layer of JNI type conversion is added here.
cmake_minimum_required(VERSION 3.13)
project(pressayime CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

set(LIBRIME "${PRESSAY_LIBRIME_DIR}/${ANDROID_ABI}")
if(NOT EXISTS "${LIBRIME}/lib/librime.a")
  message(FATAL_ERROR "librime 缺失：${LIBRIME}；先运行 node scripts/build-librime.mjs android")
endif()

find_package(opensslstatic REQUIRED CONFIG)
# QuickCrypto has not released Android prefab interfaces. The same ncrypto implementation is compiled directly into the locked package.
set(QUICK_CRYPTO "${PRESSAY_IME_CPP_DIR}/../../node_modules/react-native-quick-crypto")
add_library(pressaycontext SHARED ContextEnvelopeJni.cpp "${QUICK_CRYPTO}/deps/ncrypto/src/ncrypto.cpp")
target_compile_features(pressaycontext PRIVATE cxx_std_20)
target_compile_definitions(pressaycontext PRIVATE NCRYPTO_EVP_ONLY=1)
target_include_directories(pressaycontext PRIVATE "${QUICK_CRYPTO}/deps/ncrypto/include")
target_include_directories(pressaycontext PRIVATE "${PRESSAY_IME_CPP_DIR}/../../crypto")
target_compile_options(pressaycontext PRIVATE -ffunction-sections -fdata-sections)
target_link_libraries(pressaycontext PRIVATE opensslstatic::ssl opensslstatic::crypto)
set_target_properties(pressaycontext PROPERTIES CXX_VISIBILITY_PRESET hidden VISIBILITY_INLINES_HIDDEN YES)
target_link_options(pressaycontext PRIVATE "-Wl,--gc-sections" "-Wl,--exclude-libs,ALL")

add_library(pressayime SHARED
  "${PRESSAY_IME_CPP_DIR}/PressayRime.cpp"
  PressayRimeJni.cpp)
target_include_directories(pressayime PRIVATE "${PRESSAY_IME_CPP_DIR}" "${LIBRIME}/include")
# Librime comes first, dependencies follow: Static libraries are parsed from left to right according to the reference direction.
target_link_libraries(pressayime
  "${LIBRIME}/lib/librime.a"
  "${LIBRIME}/lib/libopencc.a"
  "${LIBRIME}/lib/libmarisa.a"
  "${LIBRIME}/lib/libleveldb.a"
  "${LIBRIME}/lib/libyaml-cpp.a")
target_link_options(pressayime PRIVATE "-Wl,--no-undefined")
