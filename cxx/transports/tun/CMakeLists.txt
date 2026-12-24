set(TUN_SRC
  "${CMAKE_CURRENT_SOURCE_DIR}/Tun.cxx"
)

set(TUN_HDR
  "${CMAKE_CURRENT_SOURCE_DIR}/Tun.h"
)

source_group("Source Files\\Tun" FILES ${TUN_SRC})
source_group("Header Files\\Tun" FILES ${TUN_HDR})

target_sources(${PROJECT_NAME} PRIVATE ${TUN_SRC} ${TUN_HDR})
