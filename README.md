# STM32 Flash No Debug

A lightweight VS Code extension to flash STM32 firmware with `STM32_Programmer_CLI` and auto-generate Cortex-Debug launch configurations from `.ioc`.

## Features

- Command: `STM32: Flash (Debug)`
- Command: `STM32: Flash (Release)`
- Command: `STM32: Select Flash Variant`
- Command: `STM32: Select Preferred Debug Variant`
- Command: `STM32: Select Probe Type`
- Command: `STM32: Toggle RTT View`
- Command: `STM32: Generate/Update Cortex launch.json`
- Command: `STM32: Open launch.json`
- Command: `STM32: Set STM32CubeProgrammer Path`
- Command: `STM32: Set OpenOCD Path`
- Command: `STM32: Set SEGGER J-Link Path`
- Command: `STM32: Set J-Link Device`
- Visual button in status bar: `STM32 Flash` to flash directly
- Variant switching moved to activity bar view (`STM32 Tools`)
- Probe switching in the activity bar: ST-Link uses OpenOCD and STM32CubeProgrammer; J-Link uses J-Link GDB Server and J-Link Commander; DAPLink uses OpenOCD CMSIS-DAP
- Optional RTT console view generation through Cortex-Debug `rttConfig`
- Activity bar container: `STM32` (quick access for launch generation/configuration)
- Uses `cmd.exe` + `chcp 437` so progress bars display like EIDE on many Windows setups
- Supports `.elf`, `.hex`, `.bin` (`.bin` uses configurable download address)
- Auto-detects firmware from common build folders when path is not configured
- Command-driven generation of the selected managed `cortex-debug` launch config
- Device/family inferred from `.ioc` (`Mcu.CPN` / `ProjectManager.DeviceId` / `Mcu.Family`)
- SVD auto-resolved from `STM32CubeProgrammer/SVD`

## Install and Run Locally

1. Open this folder in VS Code.
2. Go to Run and Debug, select `Run Extension` (from `.vscode/launch.json`), then press `F5`.
3. In the new window, open your STM32 project folder.
4. Run command: `STM32: Flash (Debug)` or `STM32: Flash (Release)`.

## Settings

- `stm32FlashNoDebug.cliPath`:
  Global full path to `STM32_Programmer_CLI.exe`. Synchronized for compatibility; flashing derives it from `stm32FlashNoDebug.cubeProgrammerPath`.
- `stm32FlashNoDebug.cubeProgrammerPath`:
  Global STM32CubeProgrammer install directory. The activity bar command writes this to user settings and updates the derived CLI path.
- `stm32FlashNoDebug.jlinkPath`:
  Global SEGGER J-Link install directory. The activity bar command writes this to user settings so it is shared across workspaces.
- `stm32FlashNoDebug.jlinkDevice`:
  J-Link device name for J-Link debugging/flashing. Full CubeMX part names are normalized automatically, e.g. `STM32F407VGT6` becomes `STM32F407VG`.
- `stm32FlashNoDebug.openOcdPath`:
  Global path or command name for `openocd`. Used by DAPLink/CMSIS-DAP debug and flash flows. If it is just `openocd`, the command is left unquoted so Windows can resolve it from `PATH`.
- `stm32FlashNoDebug.daplinkInterfaceConfig`:
  OpenOCD interface config for DAPLink/CMSIS-DAP, default `interface/cmsis-dap.cfg`.
- `stm32FlashNoDebug.firmwarePath`:
  Firmware path (optional). Supports `${workspaceFolder}` and `${workspaceFolderBasename}`.
- `stm32FlashNoDebug.connectArgs`:
  Arguments passed to `-c`, e.g. `port=SWD` or `port=SWD sn=55FF...`.
- `stm32FlashNoDebug.extraArgs`:
  Extra arguments, default `-v -rst`.
- `stm32FlashNoDebug.codePage`:
  Command code page, default `437`.
- `stm32FlashNoDebug.binAddress`:
  Address used for `.bin` files, default `0x08000000`.
- `stm32FlashNoDebug.preferHex`:
  Prefer `.hex` when auto-detecting firmware.
- `stm32FlashNoDebug.debugVariant`:
  Selected Debug/Release build variant for the generated Cortex-Debug launch configuration.
- `stm32FlashNoDebug.autoGenerateLaunchOnStartup`:
  Automatically generate/update managed Cortex-Debug launch configurations on extension startup. Disabled by default.
- `stm32FlashNoDebug.probeType`:
  Probe/debug server for generated Cortex-Debug launch configurations. `stlink` uses OpenOCD; `jlink` uses J-Link GDB Server; `daplink` uses OpenOCD CMSIS-DAP.
- `stm32FlashNoDebug.enableRttView`:
  Adds Cortex-Debug `rttConfig` to generated launch configurations to open the RTT console view.
- `stm32FlashNoDebug.autoStartRttAfterDaplinkFlash`:
  Starts an external RTT adapter after a successful DAPLink/OpenOCD flash when enabled.
- `stm32FlashNoDebug.rttBridgeScript`:
  Path to `RTT_To_TCP/start_bridge.py`. Leave empty to disable auto-start until configured.
- `stm32FlashNoDebug.rttPyocdTarget`:
  pyOCD target for the RTT adapter. Leave empty to infer from `.ioc` when possible.

## Package as VSIX

1. Install vsce:

```powershell
npm i -g @vscode/vsce
```

2. Package extension:

```powershell
vsce package
```

3. Install `.vsix` in VS Code: Extensions panel -> `...` -> `Install from VSIX...`.
