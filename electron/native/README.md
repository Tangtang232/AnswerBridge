# 本机可选截图模块

此目录不包含第三方原生二进制。当前本机集成复用了用户提供的第三方软件中的模块，未附带其完整源码或公开再分发许可，因此本次只公开答桥的集成代码。

`electron/capture-native.cjs` 在独立的截图辅助进程中加载可选的 `affinity-native.win32-x64-msvc.node`，并校验 SHA-256。此文件仅供拥有相应使用和分发权利的本机集成场景使用，不通过本仓库或本次更新分发。公开源码无需此文件也能构建、运行；模块缺失时，`electron/enhanced-capture.cjs` 回退普通截图。

未附带模块的构建不具备受保护窗口兼容采集能力。答桥自身窗口的共享保护使用 Electron 与 Koffi 调用 Windows API，答题记录使用本地文件存储，均不依赖此模块。

`node-screenshots` 和 `koffi` 通过 npm 单独安装，具体版本固定在 `package-lock.json` 中。原生接口模拟测试包含在 `npm test` 中；需要该可选模块的 Windows 实机测试脚本不代表公开构建已经通过受保护窗口采集验收。
