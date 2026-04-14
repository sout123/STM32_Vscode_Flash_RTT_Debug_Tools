const vscode = require('vscode');
const fs = require('fs');
const path = require('path');

let flashTerminal;
let flashStatusItem;
let variantStatusItem;

function normalizeVariant(value) {
  return value === 'release' ? 'release' : 'debug';
}

function variantLabel(variant) {
  return variant === 'release' ? 'Release' : 'Debug';
}

function getSelectedVariant() {
  const cfg = vscode.workspace.getConfiguration('stm32FlashNoDebug');
  return normalizeVariant(cfg.get('selectedVariant', 'debug'));
}

async function setSelectedVariant(variant) {
  const cfg = vscode.workspace.getConfiguration('stm32FlashNoDebug');
  await cfg.update('selectedVariant', normalizeVariant(variant), vscode.ConfigurationTarget.Workspace);
}

function updateStatusBarItems() {
  const variant = getSelectedVariant();
  const label = variantLabel(variant);

  if (flashStatusItem) {
    flashStatusItem.text = `$(rocket) STM32 Flash ${label}`;
    flashStatusItem.tooltip = `Flash ${label} firmware`;
  }
  if (variantStatusItem) {
    variantStatusItem.text = `$(triangle-down) ${label}`;
    variantStatusItem.tooltip = 'Select STM32 flash variant (Debug/Release)';
  }
}

function quoteCmdArg(value) {
  return `"${String(value).replace(/"/g, '""')}"`;
}

function splitArgs(input) {
  const text = (input || '').trim();
  if (!text) {
    return [];
  }

  const args = [];
  const regex = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|(\S+)/g;
  let match;
  while ((match = regex.exec(text)) !== null) {
    args.push(match[1] ?? match[2] ?? match[3]);
  }
  return args;
}

function expandVars(raw, workspaceFolder) {
  if (!raw) {
    return '';
  }
  const ws = workspaceFolder?.uri?.fsPath || '';
  const base = workspaceFolder?.name || '';
  return raw
    .replace(/\$\{workspaceFolder\}/g, ws)
    .replace(/\$\{workspaceFolderBasename\}/g, base);
}

function getWorkspaceFolder() {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    vscode.window.showErrorMessage('STM32 Flash: open a folder/workspace first.');
    return undefined;
  }
  return folder;
}

function fileExists(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function findNewestByExt(rootDir, extList) {
  const candidates = [];
  const stack = [rootDir];

  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      const lower = entry.name.toLowerCase();
      if (extList.some((ext) => lower.endsWith(ext))) {
        try {
          const mtime = fs.statSync(full).mtimeMs;
          candidates.push({ full, mtime });
        } catch {
          // Ignore unreadable files.
        }
      }
    }
  }

  candidates.sort((a, b) => b.mtime - a.mtime);
  return candidates[0]?.full;
}

function autoDetectFirmware(workspacePath, preferHex) {
  const base = path.basename(workspacePath);
  const preferred = preferHex ? ['.hex', '.elf', '.bin'] : ['.elf', '.hex', '.bin'];

  const directCandidates = [
    path.join(workspacePath, 'build', 'Debug', `${base}.elf`),
    path.join(workspacePath, 'build', 'Debug', `${base}.hex`),
    path.join(workspacePath, 'build', 'Debug', `${base}.bin`),
    path.join(workspacePath, 'build', 'Release', `${base}.elf`),
    path.join(workspacePath, 'build', 'Release', `${base}.hex`),
    path.join(workspacePath, 'build', 'Release', `${base}.bin`),
    path.join(workspacePath, 'build', `${base}.elf`),
    path.join(workspacePath, 'build', `${base}.hex`),
    path.join(workspacePath, 'build', `${base}.bin`),
    path.join(workspacePath, 'Debug', `${base}.elf`),
    path.join(workspacePath, 'Debug', `${base}.hex`),
    path.join(workspacePath, 'Debug', `${base}.bin`),
    path.join(workspacePath, 'Release', `${base}.elf`),
    path.join(workspacePath, 'Release', `${base}.hex`),
    path.join(workspacePath, 'Release', `${base}.bin`)
  ];

  const direct = directCandidates.find(fileExists);
  if (direct) {
    return direct;
  }

  const buildDebug = path.join(workspacePath, 'build', 'Debug');
  const buildRelease = path.join(workspacePath, 'build', 'Release');
  const build = path.join(workspacePath, 'build');
  const debug = path.join(workspacePath, 'Debug');
  const release = path.join(workspacePath, 'Release');

  for (const ext of preferred) {
    const inBuildDebug = findNewestByExt(buildDebug, [ext]);
    if (inBuildDebug) {
      return inBuildDebug;
    }
    const inBuildRelease = findNewestByExt(buildRelease, [ext]);
    if (inBuildRelease) {
      return inBuildRelease;
    }
    const inBuild = findNewestByExt(build, [ext]);
    if (inBuild) {
      return inBuild;
    }
    const inDebug = findNewestByExt(debug, [ext]);
    if (inDebug) {
      return inDebug;
    }
    const inRelease = findNewestByExt(release, [ext]);
    if (inRelease) {
      return inRelease;
    }
  }

  return undefined;
}

function detectFirmwareInVariant(workspacePath, variant, preferHex) {
  const base = path.basename(workspacePath);
  const preferred = preferHex ? ['.hex', '.elf', '.bin'] : ['.elf', '.hex', '.bin'];
  const folderName = variant === 'release' ? 'Release' : 'Debug';

  const directCandidates = [
    path.join(workspacePath, 'build', folderName, `${base}.elf`),
    path.join(workspacePath, 'build', folderName, `${base}.hex`),
    path.join(workspacePath, 'build', folderName, `${base}.bin`),
    path.join(workspacePath, folderName, `${base}.elf`),
    path.join(workspacePath, folderName, `${base}.hex`),
    path.join(workspacePath, folderName, `${base}.bin`)
  ];

  const direct = directCandidates.find(fileExists);
  if (direct) {
    return direct;
  }

  const buildVariant = path.join(workspacePath, 'build', folderName);
  const variantDir = path.join(workspacePath, folderName);

  for (const ext of preferred) {
    const inBuildVariant = findNewestByExt(buildVariant, [ext]);
    if (inBuildVariant) {
      return inBuildVariant;
    }
    const inVariant = findNewestByExt(variantDir, [ext]);
    if (inVariant) {
      return inVariant;
    }
  }

  return undefined;
}

function getTerminal(cwd) {
  if (!flashTerminal || flashTerminal.exitStatus) {
    flashTerminal = vscode.window.createTerminal({
      name: 'STM32 Flash',
      cwd,
      shellPath: 'C:\\Windows\\System32\\cmd.exe',
      shellArgs: ['/d', '/k']
    });
  }
  return flashTerminal;
}

async function flashNow(variant) {
  const folder = getWorkspaceFolder();
  if (!folder) {
    return;
  }

  const cfg = vscode.workspace.getConfiguration('stm32FlashNoDebug');
  const cliPath = expandVars(cfg.get('cliPath', ''), folder).trim();
  const configuredFirmware = expandVars(cfg.get('firmwarePath', ''), folder).trim();
  const connectArgs = cfg.get('connectArgs', 'port=SWD');
  const extraArgs = cfg.get('extraArgs', '-v -rst');
  const codePage = cfg.get('codePage', '437').trim();
  const binAddress = cfg.get('binAddress', '0x08000000').trim();
  const preferHex = cfg.get('preferHex', false);

  if (!cliPath || !fileExists(cliPath)) {
    vscode.window.showErrorMessage('STM32 Flash: CLI path is invalid. Check setting stm32FlashNoDebug.cliPath.');
    return;
  }

  const workspacePath = folder.uri.fsPath;
  let firmware = configuredFirmware;

  if (!firmware) {
    if (variant === 'debug' || variant === 'release') {
      firmware = detectFirmwareInVariant(workspacePath, variant, preferHex) || '';
    } else {
      firmware = autoDetectFirmware(workspacePath, preferHex) || '';
    }
  }

  if (!firmware || !fileExists(firmware)) {
    if (variant === 'debug' || variant === 'release') {
      const variantLabel = variant === 'release' ? 'Release' : 'Debug';
      vscode.window.showErrorMessage(`STM32 Flash: ${variantLabel} firmware not found. Build ${variantLabel} first or set stm32FlashNoDebug.firmwarePath.`);
    } else {
      vscode.window.showErrorMessage('STM32 Flash: firmware file not found. Set stm32FlashNoDebug.firmwarePath or build first.');
    }
    return;
  }

  const ext = path.extname(firmware).toLowerCase();
  const writeTokens = ext === '.bin'
    ? ['-w', firmware, binAddress]
    : ['-w', firmware];

  const connectTokens = splitArgs(connectArgs);
  if (connectTokens.length === 0) {
    vscode.window.showErrorMessage('STM32 Flash: connectArgs cannot be empty.');
    return;
  }

  const extraTokens = splitArgs(extraArgs);

  const cliParts = [
    quoteCmdArg(cliPath),
    '-c',
    ...connectTokens.map(quoteCmdArg),
    ...writeTokens.map(quoteCmdArg),
    ...extraTokens.map(quoteCmdArg)
  ];

  const command = `chcp ${codePage}>nul && ${cliParts.join(' ')}`;

  const terminal = getTerminal(workspacePath);
  terminal.show(true);
  terminal.sendText(command, true);

  vscode.window.setStatusBarMessage(`STM32 Flash: started (${path.basename(firmware)})`, 3000);
}

async function flashSelected() {
  await flashNow(getSelectedVariant());
}

async function selectVariant() {
  const current = getSelectedVariant();
  const pick = await vscode.window.showQuickPick(
    [
      {
        label: 'Debug',
        description: 'build/Debug',
        picked: current === 'debug',
        value: 'debug'
      },
      {
        label: 'Release',
        description: 'build/Release',
        picked: current === 'release',
        value: 'release'
      }
    ],
    {
      placeHolder: 'Select STM32 flash variant'
    }
  );

  if (!pick) {
    return;
  }

  await setSelectedVariant(pick.value);
  updateStatusBarItems();
  vscode.window.setStatusBarMessage(`STM32 Flash: variant set to ${pick.label}`, 2500);
}

function activate(context) {
  const disposableDebug = vscode.commands.registerCommand('stm32FlashNoDebug.flashDebug', () => flashNow('debug'));
  const disposableRelease = vscode.commands.registerCommand('stm32FlashNoDebug.flashRelease', () => flashNow('release'));
  const disposableSelected = vscode.commands.registerCommand('stm32FlashNoDebug.flashSelected', flashSelected);
  const disposableSelectVariant = vscode.commands.registerCommand('stm32FlashNoDebug.selectVariant', selectVariant);
  context.subscriptions.push(disposableDebug, disposableRelease, disposableSelected, disposableSelectVariant);

  flashStatusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 101);
  flashStatusItem.command = 'stm32FlashNoDebug.flashSelected';
  flashStatusItem.show();
  context.subscriptions.push(flashStatusItem);

  variantStatusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  variantStatusItem.command = 'stm32FlashNoDebug.selectVariant';
  variantStatusItem.show();
  context.subscriptions.push(variantStatusItem);

  const configWatcher = vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration('stm32FlashNoDebug.selectedVariant')) {
      updateStatusBarItems();
    }
  });
  context.subscriptions.push(configWatcher);

  updateStatusBarItems();
  vscode.window.setStatusBarMessage('STM32 Flash No Debug: status bar controls ready', 2500);
}

function deactivate() {
  flashStatusItem = undefined;
  variantStatusItem = undefined;
  if (flashTerminal) {
    flashTerminal.dispose();
    flashTerminal = undefined;
  }
}

module.exports = {
  activate,
  deactivate
};
