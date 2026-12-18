#include <cerrno>
#include <cstring>
#include <algorithm>
#include <unistd.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <net/if.h>
#include <linux/ethtool.h>
#include <linux/sockios.h>

namespace OverTheWire::Mac {

constexpr size_t PERMANENT_ADDRESS_CAPACITY = 32;

struct ControlSocket {
  int descriptor;

  ControlSocket() : descriptor{socket(AF_INET, SOCK_DGRAM, 0)} {}

  ~ControlSocket() {
    if (descriptor >= 0) {
      close(descriptor);
    }
  }
};

static bool named(struct ifreq& request, const std::string& iface) {
  if (iface.empty() || iface.size() >= IFNAMSIZ) {
    return false;
  }

  std::memset(&request, 0, sizeof(request));
  std::memcpy(request.ifr_name, iface.c_str(), iface.size());
  return true;
}

Reading currentAddress(const std::string& iface) {
  struct ifreq request;

  if (!named(request, iface)) {
    return { std::nullopt, failureOf(ENODEV) };
  }

  ControlSocket control;

  if (control.descriptor < 0 || ioctl(control.descriptor, SIOCGIFHWADDR, &request) < 0) {
    return { std::nullopt, failureOf(errno) };
  }

  address_t address;
  std::memcpy(address.data(), request.ifr_hwaddr.sa_data, ADDRESS_LENGTH);
  return { address, std::nullopt };
}

Reading permanentAddress(const std::string& iface) {
  struct ifreq request;

  if (!named(request, iface)) {
    return { std::nullopt, failureOf(ENODEV) };
  }

  std::array<uint8_t, sizeof(struct ethtool_perm_addr) + PERMANENT_ADDRESS_CAPACITY> storage{};
  struct ethtool_perm_addr* permanent = reinterpret_cast<struct ethtool_perm_addr*>(storage.data());
  permanent->cmd = ETHTOOL_GPERMADDR;
  permanent->size = PERMANENT_ADDRESS_CAPACITY;
  request.ifr_data = reinterpret_cast<char*>(storage.data());

  ControlSocket control;

  if (control.descriptor < 0) {
    return { std::nullopt, failureOf(errno) };
  }

  if (ioctl(control.descriptor, SIOCETHTOOL, &request) < 0) {
    if (errno == ENODEV) {
      return { std::nullopt, failureOf(errno) };
    }

    return { std::nullopt, std::nullopt };
  }

  if (permanent->size < ADDRESS_LENGTH) {
    return { std::nullopt, std::nullopt };
  }

  address_t address;
  std::memcpy(address.data(), permanent->data, ADDRESS_LENGTH);

  bool unset = std::all_of(address.begin(), address.end(), [](uint8_t byte) {
    return byte == 0;
  });

  if (unset) {
    return { std::nullopt, std::nullopt };
  }

  return { address, std::nullopt };
}

std::optional<Failure> changeAddress(const std::string& iface, const address_t& address) {
  struct ifreq request;

  if (!named(request, iface)) {
    return failureOf(ENODEV);
  }

  ControlSocket control;

  if (control.descriptor < 0 || ioctl(control.descriptor, SIOCGIFHWADDR, &request) < 0) {
    return failureOf(errno);
  }

  std::memcpy(request.ifr_hwaddr.sa_data, address.data(), ADDRESS_LENGTH);

  if (ioctl(control.descriptor, SIOCSIFHWADDR, &request) < 0) {
    return failureOf(errno);
  }

  return std::nullopt;
}

}
