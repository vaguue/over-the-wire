#pragma once

#include "common.h"
#include <array>
#include <optional>

namespace OverTheWire::Mac {
  constexpr size_t ADDRESS_LENGTH = 6;

  using address_t = std::array<uint8_t, ADDRESS_LENGTH>;

  struct Failure {
    std::string code;
    std::string message;
  };

  struct Reading {
    std::optional<address_t> address;
    std::optional<Failure> failure;
  };

  Napi::Object Init(Napi::Env env, Napi::Object exports);

  Failure failureOf(int systemError);
  Failure notSupported(const std::string& message);

  Reading currentAddress(const std::string& iface);
  Reading permanentAddress(const std::string& iface);
  std::optional<Failure> changeAddress(const std::string& iface, const address_t& address);

  Napi::Value getMacAddress(const Napi::CallbackInfo& info);
  Napi::Value getPermanentMacAddress(const Napi::CallbackInfo& info);
  Napi::Value setMacAddress(const Napi::CallbackInfo& info);
}
