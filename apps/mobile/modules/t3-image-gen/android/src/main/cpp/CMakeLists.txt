cmake_minimum_required(VERSION 3.22.1)
project(t3imagegen)

set(QNN_SDK_ROOT "" CACHE PATH "QAIRT / QNN SDK root (must contain include/QNN)")

if(QNN_SDK_ROOT AND EXISTS "${QNN_SDK_ROOT}/include/QNN")
  message(STATUS "QNN SDK: ${QNN_SDK_ROOT}")
  add_compile_definitions(NPULAB_HAVE_QNN=1)
  set(QNN_INCLUDE_DIR "${QNN_SDK_ROOT}/include/QNN")
else()
  message(WARNING "QNN_SDK_ROOT missing or has no include/QNN — building with stubs (device-only SDK link at runtime)")
  set(QNN_INCLUDE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/qnn_stubs")
endif()

add_library(t3imagegen SHARED
  qnn_jni.cpp
  qnn_runtime.cpp
)

target_include_directories(t3imagegen PRIVATE
  ${CMAKE_CURRENT_SOURCE_DIR}
  ${QNN_INCLUDE_DIR}
)

target_compile_features(t3imagegen PRIVATE cxx_std_17)

find_library(log-lib log)
find_library(android-lib android)

target_link_libraries(t3imagegen
  ${log-lib}
  ${android-lib}
  dl
)