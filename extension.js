const vscode = require('vscode');
const fs = require('fs');
const path = require('path');

const EXTENSION_ID = 'stm32FlashNoDebug';
const MANAGED_BY = `${EXTENSION_ID}`;
const DEFAULT_CUBE_PROGRAMMER_PATH = 'C:\\Program Files\\STMicroelectronics\\STM32Cube\\STM32CubeProgrammer';

let flashTerminal;
let flashStatusItem;
let toolsProvider;

function normalizeVariant(value) {
  return value === 'release' ? 'release' : 'debug';
}

function variantLabel(variant) {
  return variant === 'release' ? 'Release' : 'Debug';
}

function getSelectedFlashVariant() {
  const cfg = vscode.workspace.getConfiguration(EXTENSION_ID);
  return normalizeVariant(cfg.get('flashVariant', cfg.get('selectedVariant', 'debug')));
}

function getSelectedDebugVariant() {
  const cfg = vscode.workspace.getConfiguration(EXTENSION_ID);
  return normalizeVariant(cfg.get('debugVariant', 'debug'));
}

async function setSelectedFlashVariant(variant) {
  const cfg = vscode.workspace.getConfiguration(EXTENSION_ID);
  const normalized = normalizeVariant(variant);
  await cfg.update('flashVariant', normalized, vscode.ConfigurationTarget.Workspace);
  // Backward compatibility with old setting key.
  await cfg.update('selectedVariant', normalized, vscode.ConfigurationTarget.Workspace);
}

async function setSelectedDebugVariant(variant) {
  const cfg = vscode.workspace.getConfiguration(EXTENSION_ID);
  await cfg.update('debugVariant', normalizeVariant(variant), vscode.ConfigurationTarget.Workspace);
}

function updateStatusBarItems() {
  const variant = getSelectedFlashVariant();
  const label = variantLabel(variant);

  if (flashStatusItem) {
    flashStatusItem.text = '$(rocket) STM32 Flash';
    flashStatusItem.tooltip = `Flash firmware (current variant: ${label})`;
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

function getWorkspaceFolder(options = {}) {
  const { showError = true } = options;
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    if (showError) {
      vscode.window.showErrorMessage('STM32 Flash: open a folder/workspace first.');
    }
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

function dirExists(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function ensureDir(p) {
  if (!dirExists(p)) {
    fs.mkdirSync(p, { recursive: true });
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

function findIocFile(workspacePath) {
  try {
    const rootEntries = fs.readdirSync(workspacePath, { withFileTypes: true });
    const rootIoc = rootEntries.find((e) => e.isFile() && e.name.toLowerCase().endsWith('.ioc'));
    if (rootIoc) {
      return path.join(workspacePath, rootIoc.name);
    }
  } catch {
    return undefined;
  }

  const stack = [workspacePath];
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
        const lower = entry.name.toLowerCase();
        if (lower === '.git' || lower === '.vscode' || lower === 'build') {
          continue;
        }
        stack.push(full);
        continue;
      }

      if (entry.isFile() && entry.name.toLowerCase().endsWith('.ioc')) {
        return full;
      }
    }
  }

  return undefined;
}

function parseIocFile(iocPath) {
  const text = fs.readFileSync(iocPath, 'utf8');
  const map = {};

  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) {
      continue;
    }
    const idx = line.indexOf('=');
    if (idx < 0) {
      continue;
    }
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (key) {
      map[key] = value;
    }
  }

  return map;
}

function normalizeDeviceToken(value) {
  return String(value || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function extractSeriesToken(deviceToken) {
  const m = deviceToken.match(/^(STM32[A-Z]\d{3})/);
  return m ? m[1] : '';
}

function getOpenOcdTargetByFamily(family) {
  const f = String(family || '').toUpperCase();
  if (f.startsWith('STM32F0')) return 'target/stm32f0x.cfg';
  if (f.startsWith('STM32F1')) return 'target/stm32f1x.cfg';
  if (f.startsWith('STM32F2')) return 'target/stm32f2x.cfg';
  if (f.startsWith('STM32F3')) return 'target/stm32f3x.cfg';
  if (f.startsWith('STM32F4')) return 'target/stm32f4x.cfg';
  if (f.startsWith('STM32F7')) return 'target/stm32f7x.cfg';
  if (f.startsWith('STM32G0')) return 'target/stm32g0x.cfg';
  if (f.startsWith('STM32G4')) return 'target/stm32g4x.cfg';
  if (f.startsWith('STM32H5')) return 'target/stm32h5x.cfg';
  if (f.startsWith('STM32H7')) return 'target/stm32h7x.cfg';
  if (f.startsWith('STM32L0')) return 'target/stm32l0.cfg';
  if (f.startsWith('STM32L1')) return 'target/stm32l1.cfg';
  if (f.startsWith('STM32L4')) return 'target/stm32l4x.cfg';
  if (f.startsWith('STM32L5')) return 'target/stm32l5x.cfg';
  if (f.startsWith('STM32U0')) return 'target/stm32u0x.cfg';
  if (f.startsWith('STM32U5')) return 'target/stm32u5x.cfg';
  if (f.startsWith('STM32WB')) return 'target/stm32wbx.cfg';
  if (f.startsWith('STM32WL')) return 'target/stm32wlx.cfg';
  return 'target/stm32f4x.cfg';
}

function chooseSvdFilePath(workspaceFolder, iocMap) {
  const cfg = vscode.workspace.getConfiguration(EXTENSION_ID);
  const configuredRoot = expandVars(cfg.get('cubeProgrammerPath', DEFAULT_CUBE_PROGRAMMER_PATH), workspaceFolder).trim();
  const svdRoot = path.join(configuredRoot, 'SVD');

  if (!dirExists(svdRoot)) {
    return '';
  }

  const files = fs.readdirSync(svdRoot, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.svd'))
    .map((e) => e.name);

  if (files.length === 0) {
    return '';
  }

  const upperToPath = new Map();
  for (const name of files) {
    upperToPath.set(name.toUpperCase(), path.join(svdRoot, name));
  }

  const cpn = normalizeDeviceToken(iocMap['Mcu.CPN']);
  const deviceId = normalizeDeviceToken(iocMap['ProjectManager.DeviceId']);
  const family = normalizeDeviceToken(iocMap['Mcu.Family']);

  const tokenCandidates = [];
  for (const token of [cpn, deviceId]) {
    if (!token) {
      continue;
    }
    tokenCandidates.push(token);
    tokenCandidates.push(token.replace(/X+$/, ''));
    const series = extractSeriesToken(token);
    if (series) {
      tokenCandidates.push(series);
    }
  }

  if (family) {
    tokenCandidates.push(`${family}XX`);
    tokenCandidates.push(family);
  }

  for (const token of tokenCandidates) {
    if (!token) {
      continue;
    }
    const exact = `${token}.SVD`;
    if (upperToPath.has(exact)) {
      return upperToPath.get(exact).replace(/\\/g, '/');
    }
  }

  const seriesHints = tokenCandidates
    .map((t) => extractSeriesToken(t))
    .filter(Boolean);

  for (const series of seriesHints) {
    const matches = files
      .filter((name) => name.toUpperCase().startsWith(series))
      .sort((a, b) => a.length - b.length);
    if (matches.length > 0) {
      return path.join(svdRoot, matches[0]).replace(/\\/g, '/');
    }
  }

  const familyMatches = files
    .filter((name) => family && name.toUpperCase().startsWith(family))
    .sort((a, b) => a.length - b.length);

  if (familyMatches.length > 0) {
    return path.join(svdRoot, familyMatches[0]).replace(/\\/g, '/');
  }

  return '';
}

function readLaunchJson(filePath) {
  if (!fileExists(filePath)) {
    return { version: '0.2.0', configurations: [] };
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!Array.isArray(parsed.configurations)) {
      parsed.configurations = [];
    }
    if (!parsed.version) {
      parsed.version = '0.2.0';
    }
    return parsed;
  } catch {
    return { version: '0.2.0', configurations: [] };
  }
}

function getProjectName(workspaceFolder, iocMap) {
  const byIoc = (iocMap['ProjectManager.ProjectName'] || '').trim();
  return byIoc || workspaceFolder.name || 'firmware';
}

function createManagedCortexConfig(params) {
  const { variant, projectName, device, family, svdFile } = params;
  const variantFolder = variant === 'release' ? 'Release' : 'Debug';
  const targetCfg = getOpenOcdTargetByFamily(family);

  const cfg = {
    name: `STM32 Cortex-Debug (${variantFolder})`,
    type: 'cortex-debug',
    request: 'launch',
    cwd: '${workspaceFolder}',
    executable: '${workspaceFolder}/build/' + variantFolder + '/' + projectName + '.elf',
    servertype: 'openocd',
    device: device || projectName,
    configFiles: [
      'interface/stlink.cfg',
      targetCfg
    ],
    liveWatch: {
      enabled: true,
      samplesPerSecond: 4
    },
    runToEntryPoint: 'main'
  };

  if (svdFile) {
    cfg.svdFile = svdFile;
  }

  return cfg;
}

function upsertManagedCortexConfigs(launchData, generatedConfigs) {
  const existing = Array.isArray(launchData.configurations) ? launchData.configurations : [];
  const managedNames = new Set(generatedConfigs.map((c) => c?.name).filter(Boolean));
  const kept = existing.filter((c) => {
    if (!c || typeof c !== 'object') {
      return true;
    }
    if (c.__managedBy === MANAGED_BY) {
      return false;
    }
    if (c.type === 'cortex-debug' && managedNames.has(c.name)) {
      return false;
    }
    return true;
  });
  launchData.configurations = [...kept, ...generatedConfigs];
  launchData.version = launchData.version || '0.2.0';
  return launchData;
}

async function ensureCortexLaunchForWorkspace(context, options = {}) {
  const { silent = false } = options;
  const folder = getWorkspaceFolder({ showError: !silent });
  if (!folder) {
    return false;
  }

  const workspacePath = folder.uri.fsPath;
  const iocPath = findIocFile(workspacePath);

  if (!iocPath) {
    if (!silent) {
      vscode.window.showWarningMessage('STM32: no .ioc file found in workspace. Skipped Cortex launch generation.');
    }
    return false;
  }

  let iocMap;
  try {
    iocMap = parseIocFile(iocPath);
  } catch {
    if (!silent) {
      vscode.window.showErrorMessage('STM32: failed to parse .ioc file.');
    }
    return false;
  }

  const deviceToken = normalizeDeviceToken(iocMap['Mcu.CPN'] || iocMap['ProjectManager.DeviceId']);
  const familyToken = normalizeDeviceToken(iocMap['Mcu.Family']);
  const projectName = getProjectName(folder, iocMap);
  const svdFile = chooseSvdFilePath(folder, iocMap);

  const generated = [
    createManagedCortexConfig({
      variant: 'debug',
      projectName,
      device: deviceToken,
      family: familyToken,
      svdFile
    }),
    createManagedCortexConfig({
      variant: 'release',
      projectName,
      device: deviceToken,
      family: familyToken,
      svdFile
    })
  ];

  const vscodeDir = path.join(workspacePath, '.vscode');
  const launchPath = path.join(vscodeDir, 'launch.json');
  ensureDir(vscodeDir);

  const previousText = fileExists(launchPath) ? fs.readFileSync(launchPath, 'utf8') : '';
  const launchData = readLaunchJson(launchPath);
  const merged = upsertManagedCortexConfigs(launchData, generated);
  const nextText = `${JSON.stringify(merged, null, 2)}\n`;

  if (previousText !== nextText) {
    fs.writeFileSync(launchPath, nextText, 'utf8');
    if (!silent) {
      vscode.window.showInformationMessage('STM32: launch.json updated with Cortex-Debug Debug/Release configurations.');
    }
  } else if (!silent) {
    vscode.window.showInformationMessage('STM32: Cortex-Debug configurations are already up to date.');
  }

  if (context) {
    await context.workspaceState.update(`${MANAGED_BY}.launchChecked`, true);
  }

  return true;
}

async function openWorkspaceLaunchJson() {
  const folder = getWorkspaceFolder();
  if (!folder) {
    return;
  }

  const launchPath = path.join(folder.uri.fsPath, '.vscode', 'launch.json');
  if (!fileExists(launchPath)) {
    await ensureCortexLaunchForWorkspace(undefined, { silent: true });
  }

  if (fileExists(launchPath)) {
    const doc = await vscode.workspace.openTextDocument(launchPath);
    await vscode.window.showTextDocument(doc, { preview: false });
  }
}

async function configureCubeProgrammerPath() {
  const folder = getWorkspaceFolder();
  if (!folder) {
    return;
  }

  const cfg = vscode.workspace.getConfiguration(EXTENSION_ID);
  const current = cfg.get('cubeProgrammerPath', DEFAULT_CUBE_PROGRAMMER_PATH);
  const input = await vscode.window.showInputBox({
    title: 'STM32CubeProgrammer Path',
    prompt: 'Enter STM32CubeProgrammer installation directory',
    value: current,
    ignoreFocusOut: true
  });

  if (input === undefined) {
    return;
  }

  await cfg.update('cubeProgrammerPath', input.trim(), vscode.ConfigurationTarget.Workspace);
  vscode.window.showInformationMessage('STM32: cubeProgrammerPath updated. You can regenerate launch.json now.');
}

async function flashNow(variant) {
  const folder = getWorkspaceFolder();
  if (!folder) {
    return;
  }

  const cfg = vscode.workspace.getConfiguration(EXTENSION_ID);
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
      const label = variant === 'release' ? 'Release' : 'Debug';
      vscode.window.showErrorMessage(`STM32 Flash: ${label} firmware not found. Build ${label} first or set stm32FlashNoDebug.firmwarePath.`);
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
  await flashNow(getSelectedFlashVariant());
}

async function selectFlashVariant() {
  const current = getSelectedFlashVariant();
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

  await setSelectedFlashVariant(pick.value);
  if (toolsProvider) {
    toolsProvider.refresh();
  }
  updateStatusBarItems();
  vscode.window.setStatusBarMessage(`STM32 Flash: variant set to ${pick.label}`, 2500);
}

async function selectDebugVariant() {
  const current = getSelectedDebugVariant();
  const pick = await vscode.window.showQuickPick(
    [
      {
        label: 'Debug',
        description: 'Prefer STM32 Cortex-Debug (Debug)',
        picked: current === 'debug',
        value: 'debug'
      },
      {
        label: 'Release',
        description: 'Prefer STM32 Cortex-Debug (Release)',
        picked: current === 'release',
        value: 'release'
      }
    ],
    {
      placeHolder: 'Select preferred debug variant'
    }
  );

  if (!pick) {
    return;
  }

  await setSelectedDebugVariant(pick.value);
  if (toolsProvider) {
    toolsProvider.refresh();
  }
  vscode.window.setStatusBarMessage(`STM32 Debug: preferred variant set to ${pick.label}`, 2500);
}

class Stm32ToolsProvider {
  constructor() {
    this._emitter = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._emitter.event;
  }

  refresh() {
    this._emitter.fire(undefined);
  }

  getTreeItem(element) {
    return element;
  }

  getChildren() {
    const flashVariant = variantLabel(getSelectedFlashVariant());
    const debugVariant = variantLabel(getSelectedDebugVariant());

    const flashVariantItem = new vscode.TreeItem(`Flash Variant: ${flashVariant}`, vscode.TreeItemCollapsibleState.None);
    flashVariantItem.command = {
      command: 'stm32FlashNoDebug.selectFlashVariant',
      title: 'Select Flash Variant'
    };
    flashVariantItem.iconPath = new vscode.ThemeIcon('symbol-constant');

    const debugVariantItem = new vscode.TreeItem(`Debug Variant: ${debugVariant}`, vscode.TreeItemCollapsibleState.None);
    debugVariantItem.command = {
      command: 'stm32FlashNoDebug.selectDebugVariant',
      title: 'Select Debug Variant'
    };
    debugVariantItem.iconPath = new vscode.ThemeIcon('debug');

    const generateItem = new vscode.TreeItem('Generate/Update launch.json', vscode.TreeItemCollapsibleState.None);
    generateItem.command = {
      command: 'stm32FlashNoDebug.generateLaunchJson',
      title: 'Generate/Update launch.json'
    };
    generateItem.iconPath = new vscode.ThemeIcon('debug-configure');

    const openItem = new vscode.TreeItem('Open launch.json', vscode.TreeItemCollapsibleState.None);
    openItem.command = {
      command: 'stm32FlashNoDebug.openLaunchJson',
      title: 'Open launch.json'
    };
    openItem.iconPath = new vscode.ThemeIcon('go-to-file');

    const pathItem = new vscode.TreeItem('Set CubeProgrammer Path', vscode.TreeItemCollapsibleState.None);
    pathItem.command = {
      command: 'stm32FlashNoDebug.configureCubeProgrammerPath',
      title: 'Set CubeProgrammer Path'
    };
    pathItem.iconPath = new vscode.ThemeIcon('settings-gear');

    return [flashVariantItem, debugVariantItem, generateItem, openItem, pathItem];
  }
}

function activate(context) {
  const disposableDebug = vscode.commands.registerCommand('stm32FlashNoDebug.flashDebug', () => flashNow('debug'));
  const disposableRelease = vscode.commands.registerCommand('stm32FlashNoDebug.flashRelease', () => flashNow('release'));
  const disposableSelected = vscode.commands.registerCommand('stm32FlashNoDebug.flashSelected', flashSelected);
  const disposableSelectFlashVariant = vscode.commands.registerCommand('stm32FlashNoDebug.selectFlashVariant', selectFlashVariant);
  // Backward compatibility with old command id.
  const disposableSelectVariantCompat = vscode.commands.registerCommand('stm32FlashNoDebug.selectVariant', selectFlashVariant);
  const disposableSelectDebugVariant = vscode.commands.registerCommand('stm32FlashNoDebug.selectDebugVariant', selectDebugVariant);
  const disposableGenerateLaunch = vscode.commands.registerCommand('stm32FlashNoDebug.generateLaunchJson', () => ensureCortexLaunchForWorkspace(context, { silent: false }));
  const disposableOpenLaunch = vscode.commands.registerCommand('stm32FlashNoDebug.openLaunchJson', openWorkspaceLaunchJson);
  const disposableConfigureCube = vscode.commands.registerCommand('stm32FlashNoDebug.configureCubeProgrammerPath', configureCubeProgrammerPath);

  context.subscriptions.push(
    disposableDebug,
    disposableRelease,
    disposableSelected,
    disposableSelectFlashVariant,
    disposableSelectVariantCompat,
    disposableSelectDebugVariant,
    disposableGenerateLaunch,
    disposableOpenLaunch,
    disposableConfigureCube
  );

  flashStatusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 101);
  flashStatusItem.command = 'stm32FlashNoDebug.flashSelected';
  flashStatusItem.show();
  context.subscriptions.push(flashStatusItem);

  toolsProvider = new Stm32ToolsProvider();
  const treeDisposable = vscode.window.registerTreeDataProvider('stm32FlashNoDebugView', toolsProvider);
  context.subscriptions.push(treeDisposable);

  const configWatcher = vscode.workspace.onDidChangeConfiguration((event) => {
    if (
      event.affectsConfiguration(`${EXTENSION_ID}.selectedVariant`) ||
      event.affectsConfiguration(`${EXTENSION_ID}.flashVariant`) ||
      event.affectsConfiguration(`${EXTENSION_ID}.debugVariant`)
    ) {
      updateStatusBarItems();
      if (toolsProvider) {
        toolsProvider.refresh();
      }
    }
  });
  context.subscriptions.push(configWatcher);

  updateStatusBarItems();
  vscode.window.setStatusBarMessage('STM32 Flash No Debug: status bar controls ready', 2500);

  ensureCortexLaunchForWorkspace(context, { silent: true }).catch(() => {
    // Keep extension startup resilient.
  });
}

function deactivate() {
  flashStatusItem = undefined;
  toolsProvider = undefined;
  if (flashTerminal) {
    flashTerminal.dispose();
    flashTerminal = undefined;
  }
}

module.exports = {
  activate,
  deactivate
};
