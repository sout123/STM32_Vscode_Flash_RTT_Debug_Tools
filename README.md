# STM32 Flash No Debug

A lightweight VS Code extension to flash STM32 firmware with `STM32_Programmer_CLI` and auto-generate Cortex-Debug launch configurations from `.ioc`.

## Features

- Command: `STM32: Flash (Debug)`
- Command: `STM32: Flash (Release)`
- Command: `STM32: Select Flash Variant`
- Command: `STM32: Select Preferred Debug Variant`
- Command: `STM32: Generate/Update Cortex launch.json`
- Command: `STM32: Open launch.json`
- Command: `STM32: Set STM32CubeProgrammer Path`
- Visual button in status bar: `STM32 Flash` to flash directly
- Variant switching moved to activity bar view (`STM32 Tools`)
- Activity bar container: `STM32` (quick access for launch generation/configuration)
- Uses `cmd.exe` + `chcp 437` so progress bars display like EIDE on many Windows setups
- Supports `.elf`, `.hex`, `.bin` (`.bin` uses configurable download address)
- Auto-detects firmware from common build folders when path is not configured
- On activation, checks workspace `.ioc` and upserts two managed `cortex-debug` launch configs: `Debug` + `Release`
- Device/family inferred from `.ioc` (`Mcu.CPN` / `ProjectManager.DeviceId` / `Mcu.Family`)
- SVD auto-resolved from `STM32CubeProgrammer/SVD`

## Install and Run Locally

1. Open this folder in VS Code.
2. Go to Run and Debug, select `Run Extension` (from `.vscode/launch.json`), then press `F5`.
3. In the new window, open your STM32 project folder.
4. Run command: `STM32: Flash (Debug)` or `STM32: Flash (Release)`.

## Settings

- `stm32FlashNoDebug.cliPath`:
  Full path to `STM32_Programmer_CLI.exe`.
- `stm32FlashNoDebug.cubeProgrammerPath`:
  STM32CubeProgrammer install directory (used to locate `SVD/*.svd` for generated Cortex launch configs).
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
