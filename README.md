# STM32 烧录调试工具

一个轻量级 VS Code 扩展，用于烧录 STM32 固件，并根据 `.ioc` 自动生成 Cortex-Debug 调试配置。

## 功能

- 命令：`STM32: 烧录 Debug`
- 命令：`STM32: 烧录 Release`
- 命令：`STM32: 选择烧录版本`
- 命令：`STM32: 选择调试版本`
- 命令：`STM32: 选择烧录/调试器`
- 命令：`STM32: 开关 RTT 视图`
- 命令：`STM32: 生成/更新 Cortex launch.json`
- 命令：`STM32: 打开 launch.json`
- 命令：`STM32: 清理中间文件`（仅删除 `.o`、`.d`、`.obj`、`.a` 等编译中间文件，保留 CMake/Ninja 配置及烧录和调试产物）
- 命令：`STM32: 设置 STM32CubeProgrammer 路径`
- 命令：`STM32: 设置 OpenOCD 路径`
- 命令：`STM32: 设置 SEGGER J-Link 路径`
- 命令：`STM32: 设置 J-Link 芯片型号`
- 状态栏按钮：`STM32 烧录`，可直接烧录当前选择版本
- 活动栏视图：`STM32 工具`，集中切换版本、烧录器和路径
- 支持 ST-Link：OpenOCD 调试，STM32CubeProgrammer 烧录
- 支持 J-Link：J-Link GDB Server 调试，J-Link Commander 烧录
- 支持 DAPLink：OpenOCD CMSIS-DAP 调试和烧录
- 支持生成 Cortex-Debug 的 RTT 视图配置
- 支持 DAPLink 烧录成功后自动重启外部 RTT Adapter
- 支持 `.elf`、`.hex`、`.bin`，其中 `.bin` 使用可配置下载地址
- 从常见构建目录自动检测固件
- 从 `.ioc` 推导芯片、系列、OpenOCD target 和 SVD 文件

## 本地运行

1. 在 VS Code 中打开本扩展目录。
2. 进入“运行和调试”，选择 `Run Extension`，按 `F5`。
3. 在新窗口中打开你的 STM32 工程目录。
4. 在活动栏中打开 `STM32`，选择烧录器、版本并生成 `launch.json`。

## 常用设置

- `stm32FlashNoDebug.cubeProgrammerPath`：全局 STM32CubeProgrammer 安装目录。
- `stm32FlashNoDebug.jlinkPath`：全局 SEGGER J-Link 安装目录。
- `stm32FlashNoDebug.openOcdPath`：全局 OpenOCD 命令名或完整路径。
- `stm32FlashNoDebug.probeType`：烧录/调试器类型，可选 `stlink`、`jlink`、`daplink`。
- `stm32FlashNoDebug.flashVariant`：状态栏烧录按钮使用的版本。
- `stm32FlashNoDebug.debugVariant`：生成调试配置使用的版本。
- `stm32FlashNoDebug.firmwarePath`：手动指定固件路径，留空则自动检测。
- `stm32FlashNoDebug.binAddress`：烧录 `.bin` 文件时使用的下载地址。
- `stm32FlashNoDebug.enableRttView`：生成 Cortex-Debug RTT 视图配置。
- `stm32FlashNoDebug.autoStartRttAfterDaplinkFlash`：DAPLink 烧录成功后自动启动 RTT Adapter。
- `stm32FlashNoDebug.rttBridgeScript`：`RTT_To_TCP/start_bridge.py` 路径，或包含该文件的目录。
- `stm32FlashNoDebug.rttPyocdTarget`：RTT Adapter 使用的 pyOCD target，留空时尽量从 `.ioc` 推导。
- `stm32FlashNoDebug.rttPyocdFrequency`：RTT Adapter 使用的 SWD 频率。
- `stm32FlashNoDebug.rttRestartDelayMs`：DAPLink 烧录成功后重启 RTT Adapter 前的延时。

## 打包 VSIX

1. 安装 vsce：

```powershell
npm i -g @vscode/vsce
```

2. 打包扩展：

```powershell
vsce package
```

3. 在 VS Code 扩展面板中选择 `...` -> `从 VSIX 安装...`。
