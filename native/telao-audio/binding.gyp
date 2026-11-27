{
  "targets": [
    {
      "target_name": "telao_audio",
      "conditions": [
        [
          "OS=='win'",
          {
            "sources": [
              "src/addon.cpp",
              "src/process_loopback.cpp",
              "src/audio_sessions.cpp",
              "src/win_util.cpp"
            ],
            "include_dirs": ["<!(node -p \"require('node-addon-api').include_dir\")"],
            "defines": ["NAPI_VERSION=8", "NAPI_CPP_EXCEPTIONS", "UNICODE", "_UNICODE", "NOMINMAX", "WIN32_LEAN_AND_MEAN"],
            "libraries": ["Mmdevapi.lib", "ole32.lib", "user32.lib"],
            "msvs_settings": {
              "VCCLCompilerTool": {
                "ExceptionHandling": 1,
                "AdditionalOptions": ["/std:c++17", "/utf-8", "/W4", "/wd4127"]
              }
            }
          }
        ]
      ]
    }
  ]
}
