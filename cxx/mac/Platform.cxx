#include "Mac.h"
#if defined(__APPLE__)
#include "macOS.cxx"
#elif defined(__linux__)
#include "linux.cxx"
#else
namespace OverTheWire::Mac {
  static const char* NOT_HERE = "Reading and changing the MAC address is only implemented for Linux and macOS";

  Reading currentAddress(const std::string& iface) {
    return { std::nullopt, notSupported(NOT_HERE) };
  }

  Reading permanentAddress(const std::string& iface) {
    return { std::nullopt, notSupported(NOT_HERE) };
  }

  std::optional<Failure> changeAddress(const std::string& iface, const address_t& address) {
    return notSupported(NOT_HERE);
  }
}
#endif
