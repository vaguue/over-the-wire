#include "Tun.h"

#include <cstring>

#ifndef _WIN32
#include <net/if.h>
#include <sys/ioctl.h>
#include <sys/uio.h>
#endif

#ifdef __linux__
#include <linux/if_tun.h>
#endif

#ifdef __APPLE__
#include <sys/kern_control.h>
#include <sys/sys_domain.h>
#include <net/if_utun.h>
#endif

namespace OverTheWire::Transports::Tun {

static const size_t largestPacket = 65535;
static const size_t packetsPerWakeUp = 64;
static const size_t familyHeaderLength = 4;
static const uint8_t versionOfIPv6 = 6;

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  return Tun::Init(env, exports);
}

Napi::Object Tun::Init(Napi::Env env, Napi::Object exports) {
  Napi::Function func = DefineClass(env, "Tun", {
    InstanceAccessor<&Tun::getName>("name"),
    InstanceMethod<&Tun::start>("start", static_cast<napi_property_attributes>(napi_writable | napi_configurable)),
    InstanceMethod<&Tun::stop>("stop", static_cast<napi_property_attributes>(napi_writable | napi_configurable)),
    InstanceMethod<&Tun::write>("write", static_cast<napi_property_attributes>(napi_writable | napi_configurable)),
    InstanceMethod<&Tun::close>("close", static_cast<napi_property_attributes>(napi_writable | napi_configurable)),
  });

  env.GetInstanceData<AddonData>()->SetClass(typeid(Tun), func);

  exports.Set("Tun", func);
  return exports;
}

#ifdef _WIN32

static void notOnWindows(Napi::Env env) {
  throw Napi::Error::New(env, "TUN devices are not available on Windows");
}

static void makeNonBlocking(Napi::Env, int) {
}

void Tun::openDevice(Napi::Env env, const std::string&) {
  notOnWindows(env);
}

void Tun::assignAddress(Napi::Env env, const std::string&, uint32_t) {
  notOnWindows(env);
}

void Tun::assignMtu(Napi::Env env, int) {
  notOnWindows(env);
}

void Tun::bringUp(Napi::Env env) {
  notOnWindows(env);
}

void Tun::handleReadable(int) {
}

void Tun::release() {
}

Napi::Value Tun::write(const Napi::CallbackInfo& info) {
  notOnWindows(info.Env());
  return info.Env().Undefined();
}

#else

struct ControlSocket {
  int fd = socket(AF_INET, SOCK_DGRAM, 0);

  ~ControlSocket() {
    if (fd >= 0) {
      ::close(fd);
    }
  }
};

static Napi::Error failure(Napi::Env env, const std::string& what) {
  return Napi::Error::New(env, what + ": " + getSystemError());
}

static sockaddr_in addressOf(Napi::Env env, const std::string& text) {
  sockaddr_in address{};
  address.sin_family = AF_INET;
#ifdef __APPLE__
  address.sin_len = sizeof(address);
#endif

  if (inet_pton(AF_INET, text.c_str(), &address.sin_addr) != 1) {
    throw Napi::Error::New(env, "Not an IPv4 address: " + text);
  }

  return address;
}

static sockaddr_in maskOf(uint32_t prefixLength) {
  sockaddr_in mask{};
  mask.sin_family = AF_INET;
#ifdef __APPLE__
  mask.sin_len = sizeof(mask);
#endif
  mask.sin_addr.s_addr = prefixLength == 0 ? 0 : htonl(~uint32_t{0} << (32 - prefixLength));
  return mask;
}

static void makeNonBlocking(Napi::Env env, int fd) {
  int flags = ::fcntl(fd, F_GETFL, 0);

  if (flags < 0 || ::fcntl(fd, F_SETFL, flags | O_NONBLOCK) < 0) {
    throw failure(env, "Cannot make the TUN device non-blocking");
  }

  ::fcntl(fd, F_SETFD, FD_CLOEXEC);
}

#ifdef __linux__

void Tun::openDevice(Napi::Env env, const std::string& wantedName) {
  if (wantedName.size() >= IFNAMSIZ) {
    throw Napi::Error::New(env, "The name of a TUN device is at most " + std::to_string(IFNAMSIZ - 1) + " characters: " + wantedName);
  }

  fd = ::open("/dev/net/tun", O_RDWR);

  if (fd < 0) {
    throw failure(env, "Cannot open /dev/net/tun");
  }

  ifreq request{};
  request.ifr_flags = IFF_TUN | IFF_NO_PI;
  std::strncpy(request.ifr_name, wantedName.c_str(), IFNAMSIZ - 1);

  if (ioctl(fd, TUNSETIFF, &request) < 0) {
    auto err = failure(env, "Cannot create the TUN device" + (wantedName.empty() ? std::string{} : " " + wantedName));
    release();
    throw err;
  }

  name = request.ifr_name;
}

void Tun::assignAddress(Napi::Env env, const std::string& address, uint32_t prefixLength) {
  ControlSocket control;
  ifreq request{};
  std::strncpy(request.ifr_name, name.c_str(), IFNAMSIZ - 1);

  auto local = addressOf(env, address);
  std::memcpy(&request.ifr_addr, &local, sizeof(local));

  if (ioctl(control.fd, SIOCSIFADDR, &request) < 0) {
    throw failure(env, "Cannot give " + name + " the address " + address);
  }

  auto mask = maskOf(prefixLength);
  std::memcpy(&request.ifr_netmask, &mask, sizeof(mask));

  if (ioctl(control.fd, SIOCSIFNETMASK, &request) < 0) {
    throw failure(env, "Cannot give " + name + " the prefix length " + std::to_string(prefixLength));
  }
}

static ssize_t readPacket(int fd, uint8_t* buffer, size_t size) {
  return ::read(fd, buffer, size);
}

static ssize_t writePacket(int fd, const uint8_t* buffer, size_t size) {
  return ::write(fd, buffer, size);
}

#else

static int unitOf(Napi::Env env, const std::string& wantedName) {
  static const std::string prefix = "utun";

  if (wantedName.empty()) {
    return 0;
  }

  bool named = wantedName.size() > prefix.size() && wantedName.compare(0, prefix.size(), prefix) == 0;
  bool numbered = named && wantedName.find_first_not_of("0123456789", prefix.size()) == std::string::npos;

  if (!numbered) {
    throw Napi::Error::New(env, "A TUN device of macOS is named utun and a number: " + wantedName);
  }

  return std::stoi(wantedName.substr(prefix.size())) + 1;
}

void Tun::openDevice(Napi::Env env, const std::string& wantedName) {
  int unit = unitOf(env, wantedName);

  fd = ::socket(PF_SYSTEM, SOCK_DGRAM, SYSPROTO_CONTROL);

  if (fd < 0) {
    throw failure(env, "Cannot open a control socket for utun");
  }

  ctl_info control{};
  std::strncpy(control.ctl_name, UTUN_CONTROL_NAME, sizeof(control.ctl_name) - 1);

  sockaddr_ctl address{};
  address.sc_len = sizeof(address);
  address.sc_family = AF_SYSTEM;
  address.ss_sysaddr = AF_SYS_CONTROL;
  address.sc_unit = unit;

  char givenName[IFNAMSIZ] = {};
  socklen_t givenNameLength = sizeof(givenName);

  bool created = ioctl(fd, CTLIOCGINFO, &control) == 0;

  if (created) {
    address.sc_id = control.ctl_id;
    created = ::connect(fd, reinterpret_cast<sockaddr*>(&address), sizeof(address)) == 0;
  }

  if (created) {
    created = ::getsockopt(fd, SYSPROTO_CONTROL, UTUN_OPT_IFNAME, givenName, &givenNameLength) == 0;
  }

  if (!created) {
    auto err = failure(env, "Cannot create the TUN device" + (wantedName.empty() ? std::string{} : " " + wantedName));
    release();
    throw err;
  }

  name = givenName;
}

void Tun::assignAddress(Napi::Env env, const std::string& address, uint32_t prefixLength) {
  ControlSocket control;
  ifaliasreq request{};
  std::strncpy(request.ifra_name, name.c_str(), IFNAMSIZ - 1);

  auto local = addressOf(env, address);
  auto mask = maskOf(prefixLength);
  std::memcpy(&request.ifra_addr, &local, sizeof(local));
  std::memcpy(&request.ifra_broadaddr, &local, sizeof(local));
  std::memcpy(&request.ifra_mask, &mask, sizeof(mask));

  if (ioctl(control.fd, SIOCAIFADDR, &request) < 0) {
    throw failure(env, "Cannot give " + name + " the address " + address);
  }
}

static ssize_t readPacket(int fd, uint8_t* buffer, size_t size) {
  uint32_t family = 0;
  iovec parts[2] = {
    { &family, familyHeaderLength },
    { buffer, size },
  };

  ssize_t received = ::readv(fd, parts, 2);

  if (received < 0) {
    return received;
  }

  return received < static_cast<ssize_t>(familyHeaderLength) ? 0 : received - familyHeaderLength;
}

static ssize_t writePacket(int fd, const uint8_t* buffer, size_t size) {
  uint32_t family = htonl((buffer[0] >> 4) == versionOfIPv6 ? AF_INET6 : AF_INET);
  iovec parts[2] = {
    { &family, familyHeaderLength },
    { const_cast<uint8_t*>(buffer), size },
  };

  ssize_t sent = ::writev(fd, parts, 2);

  if (sent < 0) {
    return sent;
  }

  return sent - familyHeaderLength;
}

#endif

void Tun::assignMtu(Napi::Env env, int mtu) {
  ControlSocket control;
  ifreq request{};
  std::strncpy(request.ifr_name, name.c_str(), IFNAMSIZ - 1);
  request.ifr_mtu = mtu;

  if (ioctl(control.fd, SIOCSIFMTU, &request) < 0) {
    throw failure(env, "Cannot give " + name + " the MTU " + std::to_string(mtu));
  }
}

void Tun::bringUp(Napi::Env env) {
  ControlSocket control;
  ifreq request{};
  std::strncpy(request.ifr_name, name.c_str(), IFNAMSIZ - 1);

  if (ioctl(control.fd, SIOCGIFFLAGS, &request) < 0) {
    throw failure(env, "Cannot read the flags of " + name);
  }

  request.ifr_flags |= IFF_UP | IFF_RUNNING;

  if (ioctl(control.fd, SIOCSIFFLAGS, &request) < 0) {
    throw failure(env, "Cannot bring " + name + " up");
  }
}

static void whenReadable(uv_poll_t* watcher, int status, int) {
  static_cast<Tun*>(watcher->data)->handleReadable(status);
}

void Tun::handleReadable(int status) {
  Napi::Env env = Env();
  Napi::HandleScope scope{env};

  try {
    if (status < 0) {
      onFailure.MakeCallback(Value(), { Napi::String::New(env, getLibuvError(status)) }, nullptr);
      return;
    }

    uint8_t packet[largestPacket];

    for (size_t taken = 0; taken < packetsPerWakeUp && fd >= 0; taken++) {
      ssize_t received = readPacket(fd, packet, sizeof(packet));

      if (received < 0 && (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR)) {
        return;
      }

      if (received < 0) {
        onFailure.MakeCallback(Value(), { Napi::String::New(env, getSystemError()) }, nullptr);
        return;
      }

      if (received > 0) {
        onPacket.MakeCallback(Value(), { js_buffer_t::Copy(env, packet, received) }, nullptr);
      }
    }
  }
  catch (const Napi::Error& thrown) {
    napi_fatal_exception(env, thrown.Value());
  }
}

void Tun::release() {
  if (watcher != nullptr) {
    uv_poll_stop(watcher);
    uv_close(reinterpret_cast<uv_handle_t*>(watcher), [](uv_handle_t* handle) {
      delete reinterpret_cast<uv_poll_t*>(handle);
    });
    watcher = nullptr;
  }

  if (fd >= 0) {
    ::close(fd);
    fd = -1;
  }
}

Napi::Value Tun::write(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  checkLength(info, 1);

  if (fd < 0) {
    throw Napi::Error::New(env, "The TUN device is closed");
  }

  auto [bytes, size] = toCxx(info[0]);

  if (size == 0) {
    return Napi::Boolean::New(env, true);
  }

  ssize_t sent = writePacket(fd, bytes, size);

  if (sent < 0 && (errno == EAGAIN || errno == EWOULDBLOCK || errno == ENOBUFS)) {
    return Napi::Boolean::New(env, false);
  }

  if (sent < 0) {
    throw failure(env, "Cannot write to " + name);
  }

  return Napi::Boolean::New(env, true);
}

#endif

Tun::Tun(const Napi::CallbackInfo& info) : Napi::ObjectWrap<Tun>{info} {
  Napi::Env env = info.Env();
  Napi::Object options = info.Length() > 0 && info[0].IsObject() ? info[0].As<Napi::Object>() : Napi::Object::New(env);

  std::string wantedName = options.Has("name") && options.Get("name").IsString() ? options.Get("name").As<Napi::String>().Utf8Value() : "";

  openDevice(env, wantedName);

  try {
    makeNonBlocking(env, fd);

    if (options.Has("address") && options.Get("address").IsString()) {
      uint32_t prefixLength = options.Has("prefixLength") ? options.Get("prefixLength").As<Napi::Number>().Uint32Value() : 32;
      assignAddress(env, options.Get("address").As<Napi::String>().Utf8Value(), prefixLength);
    }

    if (options.Has("mtu") && options.Get("mtu").IsNumber()) {
      assignMtu(env, options.Get("mtu").As<Napi::Number>().Int32Value());
    }

    bringUp(env);
  }
  catch (const Napi::Error&) {
    release();
    throw;
  }
}

Tun::~Tun() {
  release();
}

Napi::Value Tun::getName(const Napi::CallbackInfo& info) {
  return Napi::String::New(info.Env(), name);
}

Napi::Value Tun::start(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  checkLength(info, 2);

  if (fd < 0) {
    throw Napi::Error::New(env, "The TUN device is closed");
  }

  onPacket = Napi::Persistent(info[0].As<Napi::Function>());
  onFailure = Napi::Persistent(info[1].As<Napi::Function>());

#ifndef _WIN32
  if (watcher == nullptr) {
    uv_loop_t* loop = nullptr;
    napi_get_uv_event_loop(env, &loop);

    watcher = new uv_poll_t;
    watcher->data = this;

    int initResult = uv_poll_init(loop, watcher, fd);

    if (initResult != 0) {
      delete watcher;
      watcher = nullptr;
      throw Napi::Error::New(env, getLibuvError(initResult));
    }
  }

  int startResult = uv_poll_start(watcher, UV_READABLE, whenReadable);

  if (startResult != 0) {
    throw Napi::Error::New(env, getLibuvError(startResult));
  }
#endif

  return env.Undefined();
}

Napi::Value Tun::stop(const Napi::CallbackInfo& info) {
#ifndef _WIN32
  if (watcher != nullptr) {
    uv_poll_stop(watcher);
  }
#endif

  return info.Env().Undefined();
}

Napi::Value Tun::close(const Napi::CallbackInfo& info) {
  release();
  return info.Env().Undefined();
}

}
