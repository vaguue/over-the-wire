#ifdef _WIN32
#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <delayimp.h>
#endif

#include <cstdio>
#include <cstdlib>
#include <memory>
#include <string>
#include <string_view>
#include <vector>

#include <node.h>
#include <node_api.h>
#include <uv.h>

extern const unsigned char overTheWireBundle[];
extern const size_t overTheWireBundleLength;

extern "C" napi_value napi_register_module_v1(napi_env env, napi_value exports);

static const char* linkedBindingName = "over_the_wire";
static const int platformThreads = 4;

struct Runtime {
  std::unique_ptr<node::MultiIsolatePlatform> platform;

  Runtime() : platform{node::MultiIsolatePlatform::Create(platformThreads)} {
    v8::V8::InitializePlatform(platform.get());
    v8::V8::Initialize();
  }

  ~Runtime() {
    v8::V8::Dispose();
    v8::V8::DisposePlatform();
    node::TearDownOncePerProcess();
  }

  int run(const std::vector<std::string>& arguments) {
    std::vector<std::string> errors;
    std::vector<std::string> noExecArguments;
    std::unique_ptr<node::CommonEnvironmentSetup> setup = node::CommonEnvironmentSetup::Create(platform.get(), &errors, arguments, noExecArguments);

    if (!setup) {
      for (const std::string& error : errors) {
        fprintf(stderr, "otw: %s\n", error.c_str());
      }

      return 1;
    }

    v8::Isolate* isolate = setup->isolate();
    node::Environment* env = setup->env();
    int exitCode = 0;

    {
      v8::Locker locker(isolate);
      v8::Isolate::Scope isolateScope(isolate);
      v8::HandleScope handleScope(isolate);
      v8::Context::Scope contextScope(setup->context());

      napi_module binding = {
        NAPI_MODULE_VERSION,
        0,
        __FILE__,
        napi_register_module_v1,
        linkedBindingName,
        nullptr,
        {0},
      };

      node::AddLinkedBinding(env, binding);

      v8::MaybeLocal<v8::Value> loaded = node::LoadEnvironment(env, std::string_view(reinterpret_cast<const char*>(overTheWireBundle), overTheWireBundleLength));

      if (loaded.IsEmpty()) {
        return 1;
      }

      exitCode = node::SpinEventLoop(env).FromMaybe(1);
      node::Stop(env);
    }

    return exitCode;
  }
};

int start(int argc, char** argv) {
  argv = uv_setup_args(argc, argv);

  std::vector<std::string> arguments(argv, argv + argc);
  std::vector<std::string> onlyTheProgramName(arguments.begin(), arguments.begin() + 1);

  std::shared_ptr<node::InitializationResult> initialized = node::InitializeOncePerProcess(onlyTheProgramName, {
    node::ProcessInitializationFlags::kNoInitializeV8,
    node::ProcessInitializationFlags::kNoInitializeNodeV8Platform,
    node::ProcessInitializationFlags::kDisableNodeOptionsEnv,
    node::ProcessInitializationFlags::kNoPrintHelpOrVersionOutput,
  });

  for (const std::string& error : initialized->errors()) {
    fprintf(stderr, "otw: %s\n", error.c_str());
  }

  if (initialized->early_return() != 0) {
    return initialized->exit_code();
  }

  Runtime runtime;
  return runtime.run(arguments);
}

#ifdef _WIN32

static const wchar_t* npcapDirectoryName = L"\\Npcap";

static FARPROC WINAPI npcapIsMissing(unsigned notification, PDelayLoadInfo failed) {
  if (notification == dliFailLoadLib) {
    fprintf(stderr, "otw: %s was not found. Capturing and sending packets on Windows needs Npcap: https://npcap.com\n", failed->szDll);
    exit(1);
  }

  return nullptr;
}

extern "C" const PfnDliHook __pfnDliFailureHook2 = npcapIsMissing;

static void searchNpcapDirectory() {
  wchar_t systemDirectory[MAX_PATH];
  UINT length = GetSystemDirectoryW(systemDirectory, MAX_PATH);

  if (length == 0 || length >= MAX_PATH) {
    return;
  }

  std::wstring npcapDirectory = std::wstring(systemDirectory, length) + npcapDirectoryName;
  SetDllDirectoryW(npcapDirectory.c_str());
}

static std::string toUtf8(const wchar_t* wide) {
  int size = WideCharToMultiByte(CP_UTF8, 0, wide, -1, nullptr, 0, nullptr, nullptr);

  if (size <= 0) {
    return std::string();
  }

  std::string utf8(size, '\0');
  WideCharToMultiByte(CP_UTF8, 0, wide, -1, utf8.data(), size, nullptr, nullptr);
  utf8.resize(size - 1);

  return utf8;
}

int wmain(int argc, wchar_t** wideArguments) {
  searchNpcapDirectory();

  std::vector<std::string> utf8Arguments;

  for (int index = 0; index < argc; ++index) {
    utf8Arguments.push_back(toUtf8(wideArguments[index]));
  }

  std::vector<char*> argv;

  for (std::string& argument : utf8Arguments) {
    argv.push_back(argument.data());
  }

  argv.push_back(nullptr);

  return start(argc, argv.data());
}

#else

int main(int argc, char** argv) {
  return start(argc, argv);
}

#endif
