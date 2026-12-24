#pragma once

#include <uv.h>

#include "common.h"
#include "error/Error.h"

namespace OverTheWire::Transports::Tun {

  Napi::Object Init(Napi::Env env, Napi::Object exports);

  struct Tun : public Napi::ObjectWrap<Tun> {
    static Napi::Object Init(Napi::Env, Napi::Object);
    Tun(const Napi::CallbackInfo& info);
    ~Tun();

    void openDevice(Napi::Env, const std::string&);
    void assignAddress(Napi::Env, const std::string&, uint32_t);
    void assignMtu(Napi::Env, int);
    void bringUp(Napi::Env);
    void handleReadable(int);
    void release();

    Napi::Value getName(const Napi::CallbackInfo&);
    Napi::Value start(const Napi::CallbackInfo&);
    Napi::Value stop(const Napi::CallbackInfo&);
    Napi::Value write(const Napi::CallbackInfo&);
    Napi::Value close(const Napi::CallbackInfo&);

    int fd = -1;
    std::string name = "";
    uv_poll_t* watcher = nullptr;
    Napi::FunctionReference onPacket;
    Napi::FunctionReference onFailure;
  };

}
