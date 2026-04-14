# STM32 Flash No Debug

A lightweight VS Code extension to flash STM32 firmware with `STM32_Programmer_CLI` without launching debug.

## Features

- Command: `STM32: Flash (Debug)`
- Command: `STM32: Flash (Release)`
- Visual button in status bar: `STM32 Flash <Variant>` to flash directly
- Visual dropdown in status bar to switch variant: `Debug` / `Release`
- Uses `cmd.exe` + `chcp 437` so progress bars display like EIDE on many Windows setups
- Supports `.elf`, `.hex`, `.bin` (`.bin` uses configurable download address)
- Auto-detects firmware from common build folders when path is not configured

## Install and Run Locally

1. Open this folder in VS Code.
2. Go to Run and Debug, select `Run Extension` (from `.vscode/launch.json`), then press `F5`.
3. In the new window, open your STM32 project folder.
4. Run command: `STM32: Flash (Debug)` or `STM32: Flash (Release)`.

## Settings

- `stm32FlashNoDebug.cliPath`:
  Full path to `STM32_Programmer_CLI.exe`.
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
