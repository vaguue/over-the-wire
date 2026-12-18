#include <cerrno>
#include <cstring>
#include <unistd.h>
#include <ifaddrs.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <sys/sockio.h>
#include <net/if.h>
#include <net/if_dl.h>
#include <CoreFoundation/CoreFoundation.h>
#include <IOKit/IOKitLib.h>

namespace OverTheWire::Mac {

static const mach_port_t DEFAULT_IOKIT_PORT = 0;

struct ControlSocket {
  int descriptor;

  ControlSocket() : descriptor{socket(AF_INET, SOCK_DGRAM, 0)} {}

  ~ControlSocket() {
    if (descriptor >= 0) {
      close(descriptor);
    }
  }
};

Reading currentAddress(const std::string& iface) {
  struct ifaddrs* interfaces = nullptr;

  if (getifaddrs(&interfaces) < 0) {
    return { std::nullopt, failureOf(errno) };
  }

  Reading reading{ std::nullopt, failureOf(ENODEV) };

  for (struct ifaddrs* entry = interfaces; entry != nullptr; entry = entry->ifa_next) {
    if (entry->ifa_addr == nullptr || entry->ifa_addr->sa_family != AF_LINK || iface != entry->ifa_name) {
      continue;
    }

    struct sockaddr_dl* link = reinterpret_cast<struct sockaddr_dl*>(entry->ifa_addr);

    if (link->sdl_alen != ADDRESS_LENGTH) {
      reading = { std::nullopt, std::nullopt };
      break;
    }

    address_t address;
    std::memcpy(address.data(), LLADDR(link), ADDRESS_LENGTH);
    reading = { address, std::nullopt };
    break;
  }

  freeifaddrs(interfaces);
  return reading;
}

Reading permanentAddress(const std::string& iface) {
  CFMutableDictionaryRef matching = IOBSDNameMatching(DEFAULT_IOKIT_PORT, 0, iface.c_str());

  if (matching == nullptr) {
    return { std::nullopt, std::nullopt };
  }

  io_service_t networkInterface = IOServiceGetMatchingService(DEFAULT_IOKIT_PORT, matching);

  if (networkInterface == IO_OBJECT_NULL) {
    return { std::nullopt, std::nullopt };
  }

  io_registry_entry_t controller = IO_OBJECT_NULL;
  kern_return_t found = IORegistryEntryGetParentEntry(networkInterface, kIOServicePlane, &controller);
  IOObjectRelease(networkInterface);

  if (found != KERN_SUCCESS) {
    return { std::nullopt, std::nullopt };
  }

  CFTypeRef property = IORegistryEntryCreateCFProperty(controller, CFSTR("IOMACAddress"), kCFAllocatorDefault, 0);
  IOObjectRelease(controller);

  if (property == nullptr) {
    return { std::nullopt, std::nullopt };
  }

  Reading reading{ std::nullopt, std::nullopt };

  if (CFGetTypeID(property) == CFDataGetTypeID() && CFDataGetLength(static_cast<CFDataRef>(property)) == ADDRESS_LENGTH) {
    address_t address;
    CFDataGetBytes(static_cast<CFDataRef>(property), CFRangeMake(0, ADDRESS_LENGTH), address.data());
    reading.address = address;
  }

  CFRelease(property);
  return reading;
}

std::optional<Failure> changeAddress(const std::string& iface, const address_t& address) {
  struct ifreq request;

  if (iface.empty() || iface.size() >= IFNAMSIZ) {
    return failureOf(ENODEV);
  }

  std::memset(&request, 0, sizeof(request));
  std::memcpy(request.ifr_name, iface.c_str(), iface.size());
  request.ifr_addr.sa_len = ADDRESS_LENGTH;
  request.ifr_addr.sa_family = AF_LINK;
  std::memcpy(request.ifr_addr.sa_data, address.data(), ADDRESS_LENGTH);

  ControlSocket control;

  if (control.descriptor < 0 || ioctl(control.descriptor, SIOCSIFLLADDR, &request) < 0) {
    return failureOf(errno);
  }

  return std::nullopt;
}

}
