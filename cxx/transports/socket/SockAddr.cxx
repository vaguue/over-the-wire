#include "SockAddr.h"

#include <cstddef>
#include <cstring>

namespace OverTheWire::Transports::Socket {

Napi::Object SockAddr::Init(Napi::Env env, Napi::Object exports) {
  Napi::Function func = DefineClass(env, "SockAddr", {
    InstanceMethod<&SockAddr::toString>("toString", static_cast<napi_property_attributes>(napi_writable | napi_configurable)),
    InstanceMethod<&SockAddr::toBuffer>("toBuffer", static_cast<napi_property_attributes>(napi_writable | napi_configurable)),
    InstanceMethod<&SockAddr::toHuman>(Napi::Symbol::For(env, "nodejs.util.inspect.custom"), static_cast<napi_property_attributes>(napi_writable | napi_configurable)),
    InstanceAccessor<&SockAddr::getPort, &SockAddr::setPort>("port"),
    InstanceAccessor<&SockAddr::getIp, &SockAddr::setIp>("ip"),
    InstanceAccessor<&SockAddr::getDomain, &SockAddr::setDomain>("domain"),
  });

  auto& ctorRef = env.GetInstanceData<AddonData>()->SetClass(typeid(SockAddr), func);
  ctor() = &ctorRef;

  exports.Set("SockAddr", func);

  return exports;
}

Napi::Value SockAddr::fromRaw(Napi::Env env, addr_t&& addr) {
  Napi::EscapableHandleScope scope(env);
  Napi::Object obj = ctor()->New({ Napi::External<addr_t>::New(env, &addr) });
  return scope.Escape(napi_value(obj)).ToObject();
}

SockAddr::SockAddr(const Napi::CallbackInfo& info) : Napi::ObjectWrap<SockAddr>{info} {
  if (info.Length() > 0) {
    /* I'm keeping it, because it is a funny way to debug output, and I'll maybe need to use it again
    auto console = info[0].Env().Global().Get("console").As<Napi::Object>();
    auto log = console.Get("log").As<Napi::Function>();
    log.Call(console, { info[0] });
    */
    if (info[0].IsExternal()) {
      addr_t* addr = info[0].As<Napi::External<addr_t>>().Data();
      domain = addr->first->sa_family;
      if (domain == AF_INET) {
        sockaddr_in* cAddr = (sockaddr_in*)addr->first.get();
        port = ntohs(cAddr->sin_port);
      }
      else if (domain == AF_INET6) {
        sockaddr_in6* cAddr = (sockaddr_in6*)addr->first.get();
        port = ntohs(cAddr->sin6_port);
      }
      else {
        const uint8_t* bytes = reinterpret_cast<const uint8_t*>(addr->first.get());
        size_t length = addr->second < sizeof(sockaddr_storage) ? addr->second : sizeof(sockaddr_storage);
        raw.assign(bytes, bytes + length);
        return;
      }
      ip_name(addr->first.get(), name, INET6_ADDRSTRLEN);
      ip = std::string{name};
      return;
    }
    Napi::Object obj = info[0].As<Napi::Object>();
    if (obj.Has("raw")) {
      js_buffer_t bytes = obj.Get("raw").As<js_buffer_t>();
      if (bytes.Length() < offsetof(sockaddr, sa_data) || bytes.Length() > sizeof(sockaddr_storage)) {
        Napi::Error::New(info.Env(), "A raw address is a whole sockaddr, family first, at most sizeof(sockaddr_storage) bytes").ThrowAsJavaScriptException();
        return;
      }
      raw.assign(bytes.Data(), bytes.Data() + bytes.Length());
      domain = reinterpret_cast<const sockaddr*>(raw.data())->sa_family;
      return;
    }
    if (obj.Has("ip")) {
      ip = obj.Get("ip").As<Napi::String>().Utf8Value();
    }
    if (obj.Has("port")) {
      port = obj.Get("port").As<Napi::Number>().Int32Value();
    }
    if (obj.Has("domain")) {
      domain = obj.Get("domain").As<Napi::Number>().Int32Value();
    }
  }
}

SockAddr::~SockAddr() { }

bool SockAddr::isRaw() const {
  return raw.size() > 0;
}

std::pair<std::string, addr_t> SockAddr::addr() {
  auto res = std::make_pair(sockaddr_ptr_t{(sockaddr*)nullptr}, size_t{});
  std::string err = "";
  if (isRaw()) {
    sockaddr_storage* copy = new sockaddr_storage{};
    std::memcpy(copy, raw.data(), raw.size());
    res.first = sockaddr_ptr_t{(sockaddr*)copy};
    res.second = raw.size();
    return std::make_pair(err, std::move(res));
  }
  do {
    if (port < 0) {
      err = "Invalid port";
      break;
    }
    if (ip.size() == 0) {
      err = "Invalid destination";
      break;
    }
    if (domain == AF_INET6){
      res.second = sizeof(sockaddr_in6);
      res.first = sockaddr_ptr_t{(sockaddr*)new sockaddr_in6};
      int code = uv_ip6_addr(ip.c_str(), port, (sockaddr_in6*)res.first.get());
      if (code < 0) {
        err = getLibuvError(code);
        break;
      }
    }
    else if (domain == AF_INET) {
      res.second = sizeof(sockaddr_in);
      res.first = sockaddr_ptr_t{(sockaddr*)new sockaddr_in};
      int code =  uv_ip4_addr(ip.c_str(), port, (sockaddr_in*)res.first.get());
      if (code < 0) {
        err = getLibuvError(code);
        break;
      }
    }
    else {
      err = "Unknown domain";
      break;
    }
  } while(0);

  return std::make_pair(err, std::move(res));
}

//from https://github.com/libuv/libuv/pull/3368/files
int ip_name(const struct sockaddr *src, char *dst, size_t size) {
  switch (src->sa_family) {
  case AF_INET:
    return uv_inet_ntop(AF_INET, &((struct sockaddr_in *)src)->sin_addr,
                        dst, size);
  case AF_INET6:
    return uv_inet_ntop(AF_INET6, &((struct sockaddr_in6 *)src)->sin6_addr,
                        dst, size);
  default:
    return UV_EAFNOSUPPORT;
  }
}

bool SockAddr::genName(Napi::Env env, bool toThrow = true) {
  std::string err;
  sockaddr_ptr_t target;
  size_t size;
  std::forward_as_tuple(err, std::tie(target, size)) = addr();
  if (err.size() > 0) {
    if (toThrow) {
      Napi::Error::New(env, err).ThrowAsJavaScriptException();
    }
    return false;
  }
  int code = ip_name(target.get(), name, INET6_ADDRSTRLEN);
  if (code < 0) {
    if (toThrow) {
      Napi::Error::New(env, getLibuvError(code)).ThrowAsJavaScriptException();
    }
    return false;
  }

  return true;
}

Napi::Value SockAddr::toString(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  bool ok = genName(env);
  if (!ok) {
    return env.Undefined();
  }
  return Napi::String::New(env, name);
}

Napi::Value SockAddr::toBuffer(const Napi::CallbackInfo& info) {
  std::string err;
  sockaddr_ptr_t target;
  size_t size;
  std::forward_as_tuple(err, std::tie(target, size)) = addr();
  if (err.size() > 0) {
    Napi::Error::New(info.Env(), err).ThrowAsJavaScriptException();
    return info.Env().Undefined();
  }
  return js_buffer_t::Copy(info.Env(), reinterpret_cast<const uint8_t*>(target.get()), size);
}

Napi::Value SockAddr::toHuman(const Napi::CallbackInfo& info) {
  std::stringstream ss;
  Napi::Env env = info.Env();
  if (isRaw()) {
    ss << "<SockAddr | family " << domain << ", " << raw.size() << " bytes>";
    return Napi::String::New(env, ss.str());
  }
  bool ok = genName(env, false);
  if (!ok) {
    ss << "<SockAddr | " << "invalid" << ">";
  }
  else {
    ss << "<SockAddr | IP: " << name;
    if (port > 0) {
      ss << " port: " << port;
    }
    ss << '>';
  }
  return Napi::String::New(env, ss.str());
}

Napi::Value SockAddr::getPort(const Napi::CallbackInfo& info) {
  return Napi::Number::New(info.Env(), port);
}

void SockAddr::setPort(const Napi::CallbackInfo&, const Napi::Value& val) {
  port = val.As<Napi::Number>().Int32Value();
}

Napi::Value SockAddr::getIp(const Napi::CallbackInfo& info) {
  if (ip.size() == 0) {
    return info.Env().Null();
  }
  return Napi::String::New(info.Env(), ip);
}

void SockAddr::setIp(const Napi::CallbackInfo&, const Napi::Value& val) {
  ip = val.As<Napi::String>().Utf8Value();
}

Napi::Value SockAddr::getDomain(const Napi::CallbackInfo& info) {
  return Napi::Number::New(info.Env(), domain);
}

void SockAddr::setDomain(const Napi::CallbackInfo&, const Napi::Value& val) {
  domain = val.As<Napi::Number>().Int32Value();
}

};
