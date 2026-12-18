#include "Mac.h"
#include <uv.h>
#include <cstdio>

namespace OverTheWire::Mac {

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  exports.Set("getMacAddress", Napi::Function::New(env, getMacAddress));
  exports.Set("getPermanentMacAddress", Napi::Function::New(env, getPermanentMacAddress));
  exports.Set("setMacAddress", Napi::Function::New(env, setMacAddress));
  return exports;
}

Failure failureOf(int systemError) {
  int libuvError = uv_translate_sys_error(systemError);
  return { uv_err_name(libuvError), uv_strerror(libuvError) };
}

Failure notSupported(const std::string& message) {
  return { "ENOTSUPPORTED", message };
}

static std::string toText(const address_t& address) {
  char text[ADDRESS_LENGTH * 3] = {};

  std::snprintf(
    text,
    sizeof(text),
    "%02x:%02x:%02x:%02x:%02x:%02x",
    address[0],
    address[1],
    address[2],
    address[3],
    address[4],
    address[5]
  );

  return text;
}

static std::optional<address_t> fromText(const std::string& text) {
  unsigned int bytes[ADDRESS_LENGTH] = {};
  char trailing = 0;

  int parsed = std::sscanf(
    text.c_str(),
    "%2x:%2x:%2x:%2x:%2x:%2x%c",
    &bytes[0],
    &bytes[1],
    &bytes[2],
    &bytes[3],
    &bytes[4],
    &bytes[5],
    &trailing
  );

  if (parsed != static_cast<int>(ADDRESS_LENGTH)) {
    return std::nullopt;
  }

  address_t address;

  for (size_t i{}; i < ADDRESS_LENGTH; ++i) {
    address[i] = static_cast<uint8_t>(bytes[i]);
  }

  return address;
}

static void throwFailure(Napi::Env env, const Failure& failure) {
  Napi::Error err = Napi::Error::New(env, failure.message);
  err.Set("code", Napi::String::New(env, failure.code));
  err.ThrowAsJavaScriptException();
}

static Napi::Value toJs(Napi::Env env, const Reading& reading) {
  if (reading.failure.has_value()) {
    throwFailure(env, *reading.failure);
    return env.Undefined();
  }

  if (!reading.address.has_value()) {
    return env.Null();
  }

  return Napi::String::New(env, toText(*reading.address));
}

Napi::Value getMacAddress(const Napi::CallbackInfo& info) {
  checkLength(info, 1);
  return toJs(info.Env(), currentAddress(info[0].As<Napi::String>().Utf8Value()));
}

Napi::Value getPermanentMacAddress(const Napi::CallbackInfo& info) {
  checkLength(info, 1);
  return toJs(info.Env(), permanentAddress(info[0].As<Napi::String>().Utf8Value()));
}

Napi::Value setMacAddress(const Napi::CallbackInfo& info) {
  checkLength(info, 2);
  Napi::Env env = info.Env();

  std::optional<address_t> address = fromText(info[1].As<Napi::String>().Utf8Value());

  if (!address.has_value()) {
    throwFailure(env, { "EINVAL", "Expected a MAC address like 02:00:00:aa:bb:cc" });
    return env.Undefined();
  }

  std::optional<Failure> failure = changeAddress(info[0].As<Napi::String>().Utf8Value(), *address);

  if (failure.has_value()) {
    throwFailure(env, *failure);
  }

  return env.Undefined();
}

}
