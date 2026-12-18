set(MAC_SRC
  "${CMAKE_CURRENT_SOURCE_DIR}/Mac.cxx"
  "${CMAKE_CURRENT_SOURCE_DIR}/Platform.cxx"
)

set(MAC_HDR
  "${CMAKE_CURRENT_SOURCE_DIR}/Mac.h"
)

source_group("Source Files\\Mac" FILES ${MAC_SRC})
source_group("Header Files\\Mac" FILES ${MAC_HDR})

target_sources(${PROJECT_NAME} PRIVATE ${MAC_SRC} ${MAC_HDR})
