#include "Interfaces.h"
#include <memory>
#include <cstdio>
#include <cstring>

#ifndef _WIN32
#include <ifaddrs.h>
#include <net/if.h>
#include <sys/ioctl.h>
#ifdef __linux__
#include <netpacket/packet.h>
#else
#include <net/if_dl.h>
#endif
#endif

namespace OverTheWire {

static Napi::Value macAddress(Napi::Env env, const unsigned char* bytes, size_t size) {
  if (size != 6) {
    return env.Null();
  }
  char text[18];
  std::snprintf(text, sizeof(text), "%02x:%02x:%02x:%02x:%02x:%02x",
                bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]);
  return Napi::String::New(env, text);
}

Napi::Value getInterfaces(const Napi::CallbackInfo& info) {
  auto env = info.Env();
  auto result = Napi::Array::New(env);

#ifdef _WIN32
  MIB_IF_TABLE2* table = nullptr;
  DWORD error = GetIfTable2(&table);
  if (error != NO_ERROR) {
    throw Napi::Error::New(env, "GetIfTable2 failed: " + std::to_string(error));
  }
  std::unique_ptr<MIB_IF_TABLE2, decltype(&FreeMibTable)> release(table, FreeMibTable);
  for (ULONG i = 0; i < table->NumEntries; ++i) {
    const auto& row = table->Table[i];
    auto iface = Napi::Object::New(env);
    iface.Set("name", Napi::String::New(env, reinterpret_cast<const char16_t*>(row.Alias)));
    iface.Set("mtu", row.Mtu);
    iface.Set("mac", macAddress(env, row.PhysicalAddress, row.PhysicalAddressLength));
    iface.Set("up", row.AdminStatus == NET_IF_ADMIN_STATUS_UP);
    iface.Set("running", row.OperStatus == IfOperStatusUp);
    iface.Set("internal", row.Type == IF_TYPE_SOFTWARE_LOOPBACK);
    result.Set(i, iface);
  }
#else
  ifaddrs* list = nullptr;
  if (getifaddrs(&list) != 0) {
    throw Napi::Error::New(env, strerror(errno));
  }
  std::unique_ptr<ifaddrs, decltype(&freeifaddrs)> release(list, freeifaddrs);
  struct ControlSocket {
    int fd = socket(AF_INET, SOCK_DGRAM, 0);
    ~ControlSocket() {
      if (fd >= 0) close(fd);
    }
  } control;

  for (auto* entry = list; entry; entry = entry->ifa_next) {
#ifdef __linux__
    if (!entry->ifa_addr || entry->ifa_addr->sa_family != AF_PACKET) continue;
    auto* link = reinterpret_cast<sockaddr_ll*>(entry->ifa_addr);
    auto mac = macAddress(env, link->sll_addr, link->sll_halen);
#else
    if (!entry->ifa_addr || entry->ifa_addr->sa_family != AF_LINK) continue;
    auto* link = reinterpret_cast<sockaddr_dl*>(entry->ifa_addr);
    auto mac = macAddress(env, reinterpret_cast<unsigned char*>(LLADDR(link)), link->sdl_alen);
#endif
    auto iface = Napi::Object::New(env);
    iface.Set("name", entry->ifa_name);
    ifreq request{};
    std::strncpy(request.ifr_name, entry->ifa_name, IFNAMSIZ - 1);
    if (control.fd >= 0 && ioctl(control.fd, SIOCGIFMTU, &request) == 0) {
      iface.Set("mtu", request.ifr_mtu);
    } else {
      iface.Set("mtu", env.Null());
    }
    iface.Set("mac", mac);
    iface.Set("up", (entry->ifa_flags & IFF_UP) != 0);
    iface.Set("running", (entry->ifa_flags & IFF_RUNNING) != 0);
    iface.Set("internal", (entry->ifa_flags & IFF_LOOPBACK) != 0);
    result.Set(result.Length(), iface);
  }
#endif
  return result;
}

}
