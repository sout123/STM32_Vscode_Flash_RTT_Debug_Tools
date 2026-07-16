const vscode = require('vscode');
const fs = require('fs');
const path = require('path');

const EXTENSION_ID = 'stm32FlashNoDebug';
const MANAGED_BY = `${EXTENSION_ID}`;
const DEFAULT_CUBE_PROGRAMMER_PATH = 'C:\\Program Files\\STMicroelectronics\\STM32Cube\\STM32CubeProgrammer';
const CUBE_PROGRAMMER_CLI_RELATIVE_PATH = ['bin', 'STM32_Programmer_CLI.exe'];
const DEFAULT_JLINK_PATH = 'C:\\Program Files\\SEGGER\\JLink';
const JLINK_GDB_SERVER_EXE = 'JLinkGDBServerCL.exe';
const JLINK_COMMANDER_EXE = 'JLink.exe';
const DEFAULT_OPENOCD_PATH = 'openocd';
const DAPLINK_INTERFACE_CFG = 'interface/cmsis-dap.cfg';
const DEFAULT_RTT_BRIDGE_SCRIPT = '';
const AUTO_START_RTT_STATE_KEY = `${MANAGED_BY}.autoStartRttAfterDaplinkFlash`;
const BUILD_ARTIFACT_EXTENSIONS = new Set(['.elf', '.hex', '.bin', '.map', '.axf', '.out', '.srec', '.uf2', '.dwarf', '.debug', '.pdb']);
const BUILD_INTERMEDIATE_EXTENSIONS = new Set(['.o', '.obj', '.d', '.dep', '.a', '.lib', '.rsp', '.i', '.ii', '.gcda', '.gcno']);
const BUILD_INTERMEDIATE_DIRECTORIES = new Set(['CMakeFiles', '.cmake', '.cache', 'Testing', '_deps']);
const BUILD_INTERMEDIATE_FILE_NAMES = new Set([
  '.ninja_deps',
  '.ninja_log',
  'build.ninja',
  'CMakeCache.txt',
  'cmake_install.cmake',
  'Makefile',
  'rules.ninja',
  'install_manifest.txt'
]);

let flashTerminal;
let rttAdapterTerminal;
let flashStatusItem;
let toolsProvider;
let extensionContext;

function normalizeVariant(value) {
  return value === 'release' ? 'release' : 'debug';
}

function normalizeProbeType(value) {
  const normalized = String(value || '').toLowerCase();
  if (normalized === 'jlink' || normalized === 'daplink') {
    return normalized;
  }
  return 'stlink';
}

function variantLabel(variant) {
  return variant === 'release' ? 'Release' : 'Debug';
}

function onOffLabel(value) {
  return value ? '开' : '关';
}

function probeTypeLabel(probeType) {
  if (probeType === 'daplink') {
    return 'DAPLink';
  }
  return probeType === 'jlink' ? 'J-Link' : 'ST-Link';
}

function getSelectedFlashVariant() {
  const cfg = vscode.workspace.getConfiguration(EXTENSION_ID);
  return normalizeVariant(cfg.get('flashVariant', cfg.get('selectedVariant', 'debug')));
}

function getSelectedDebugVariant() {
  const cfg = vscode.workspace.getConfiguration(EXTENSION_ID);
  return normalizeVariant(cfg.get('debugVariant', 'debug'));
}

function getSelectedProbeType() {
  const cfg = vscode.workspace.getConfiguration(EXTENSION_ID);
  return normalizeProbeType(cfg.get('probeType', 'stlink'));
}

function isRttViewEnabled() {
  const cfg = vscode.workspace.getConfiguration(EXTENSION_ID);
  return cfg.get('enableRttView', false) === true;
}

function isAutoStartRttAfterDaplinkFlashEnabled() {
  const cfg = vscode.workspace.getConfiguration(EXTENSION_ID);
  return cfg.get('autoStartRttAfterDaplinkFlash', extensionContext?.globalState.get(AUTO_START_RTT_STATE_KEY, false)) === true;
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

async function setSelectedProbeType(probeType) {
  const cfg = vscode.workspace.getConfiguration(EXTENSION_ID);
  await cfg.update('probeType', normalizeProbeType(probeType), vscode.ConfigurationTarget.Workspace);
}

async function setRttViewEnabled(enabled) {
  const cfg = vscode.workspace.getConfiguration(EXTENSION_ID);
  await cfg.update('enableRttView', enabled === true, vscode.ConfigurationTarget.Workspace);
}

async function refreshManagedLaunchIfPresent(context) {
  const folder = getWorkspaceFolder({ showError: false });
  if (!folder) {
    return;
  }

  const launchPath = path.join(folder.uri.fsPath, '.vscode', 'launch.json');
  if (!fileExists(launchPath)) {
    return;
  }

  await ensureCortexLaunchForWorkspace(context, { silent: true });
}

function updateStatusBarItems() {
  const variant = getSelectedFlashVariant();
  const label = variantLabel(variant);
  const probeType = probeTypeLabel(getSelectedProbeType());

  if (flashStatusItem) {
    flashStatusItem.text = '$(rocket) STM32 烧录';
    flashStatusItem.tooltip = `烧录固件（当前版本：${label}，烧录器：${probeType}）`;
  }
}

function quoteCmdArg(value) {
  return `"${String(value).replace(/"/g, '""')}"`;
}

function quoteExecutable(value) {
  const text = String(value || '').trim();
  if (!text) {
    return '';
  }
  return /[\\/:\s]/.test(text) ? quoteCmdArg(text) : text;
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

function getCubeProgrammerRoot(workspaceFolder) {
  const cfg = vscode.workspace.getConfiguration(EXTENSION_ID);
  const inspected = cfg.inspect('cubeProgrammerPath');
  return expandVars(inspected?.globalValue || DEFAULT_CUBE_PROGRAMMER_PATH, workspaceFolder).trim();
}

function getCubeProgrammerCliPath(cubeProgrammerRoot) {
  return path.join(cubeProgrammerRoot, ...CUBE_PROGRAMMER_CLI_RELATIVE_PATH);
}

function getConfiguredCliPath(workspaceFolder) {
  const cubeProgrammerRoot = getCubeProgrammerRoot(workspaceFolder);
  const derivedCliPath = getCubeProgrammerCliPath(cubeProgrammerRoot);

  return {
    cubeProgrammerRoot,
    cliPath: derivedCliPath,
    derivedCliPath
  };
}

function getJlinkRoot(workspaceFolder) {
  const cfg = vscode.workspace.getConfiguration(EXTENSION_ID);
  const inspected = cfg.inspect('jlinkPath');
  return expandVars(inspected?.globalValue || DEFAULT_JLINK_PATH, workspaceFolder).trim();
}

function getJlinkGdbServerPath(jlinkRoot) {
  return path.join(jlinkRoot, JLINK_GDB_SERVER_EXE);
}

function getJlinkCommanderPath(jlinkRoot) {
  return path.join(jlinkRoot, JLINK_COMMANDER_EXE);
}

function getConfiguredJlinkPaths(workspaceFolder) {
  const jlinkRoot = getJlinkRoot(workspaceFolder);
  return {
    jlinkRoot,
    gdbServerPath: getJlinkGdbServerPath(jlinkRoot),
    commanderPath: getJlinkCommanderPath(jlinkRoot)
  };
}

function normalizeJlinkDeviceName(value) {
  return String(value || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function toJlinkDeviceName(deviceToken) {
  const normalized = normalizeJlinkDeviceName(deviceToken);
  const match = normalized.match(/^(STM32[A-Z]\d{3}[A-Z0-9]{2})/);
  return match ? match[1] : normalized;
}

function getConfiguredJlinkDevice(workspaceFolder, deviceToken) {
  const cfg = vscode.workspace.getConfiguration(EXTENSION_ID);
  const configured = normalizeJlinkDeviceName(expandVars(cfg.get('jlinkDevice', ''), workspaceFolder));
  return toJlinkDeviceName(configured || deviceToken);
}

function getOpenOcdPath(workspaceFolder) {
  const cfg = vscode.workspace.getConfiguration(EXTENSION_ID);
  const inspected = cfg.inspect('openOcdPath');
  return expandVars(inspected?.globalValue || DEFAULT_OPENOCD_PATH, workspaceFolder).trim() || DEFAULT_OPENOCD_PATH;
}

function getDaplinkInterfaceConfig(workspaceFolder) {
  const cfg = vscode.workspace.getConfiguration(EXTENSION_ID);
  return expandVars(cfg.get('daplinkInterfaceConfig', DAPLINK_INTERFACE_CFG), workspaceFolder).trim() || DAPLINK_INTERFACE_CFG;
}

function getRttBridgeScript(workspaceFolder) {
  const cfg = vscode.workspace.getConfiguration(EXTENSION_ID);
  const configured = expandVars(cfg.get('rttBridgeScript', DEFAULT_RTT_BRIDGE_SCRIPT), workspaceFolder).trim();
  if (!configured) {
    return '';
  }
  if (dirExists(configured)) {
    return path.join(configured, 'start_bridge.py');
  }
  return configured;
}

function buildDaplinkRttAdapterCommand(workspaceFolder) {
  const cfg = vscode.workspace.getConfiguration(EXTENSION_ID);
  const script = getRttBridgeScript(workspaceFolder);
  if (!script) {
    return '';
  }
  if (!fileExists(script)) {
    return '';
  }

  const workspacePath = workspaceFolder?.uri?.fsPath || '';
  const inferredTarget = workspacePath
    ? getConfiguredJlinkDevice(workspaceFolder, getIocDeviceTokenFromWorkspace(workspacePath)).toLowerCase()
    : '';
  const target = cfg.get('rttPyocdTarget', '') || inferredTarget;
  if (!target) {
    return '';
  }
  const frequency = cfg.get('rttPyocdFrequency', '1000000');
  const connect = cfg.get('rttPyocdConnect', 'attach');
  const adapterPort = cfg.get('rttAdapterPort', 51001);
  const extraArgs = splitArgs(cfg.get('rttAdapterExtraArgs', ''));
  const parts = [
    'python',
    quoteCmdArg(script),
    '--backend',
    'daplink',
    '--adapter-only',
    '--adapter-port',
    String(adapterPort),
    '--target',
    quoteCmdArg(target),
    '--frequency',
    quoteCmdArg(frequency),
    '--connect',
    quoteCmdArg(connect),
    ...extraArgs.map(quoteCmdArg)
  ];
  return parts.join(' ');
}

function getDaplinkRttAdapterStatus(workspaceFolder) {
  const script = getRttBridgeScript(workspaceFolder);
  if (!script) {
    return '请设置 stm32FlashNoDebug.rttBridgeScript';
  }
  if (!fileExists(script)) {
    return `未找到 RTT bridge 脚本：${script}`;
  }

  const workspacePath = workspaceFolder?.uri?.fsPath || '';
  const cfg = vscode.workspace.getConfiguration(EXTENSION_ID);
  const inferredTarget = workspacePath
    ? getConfiguredJlinkDevice(workspaceFolder, getIocDeviceTokenFromWorkspace(workspacePath)).toLowerCase()
    : '';
  const target = cfg.get('rttPyocdTarget', '') || inferredTarget;
  if (!target) {
    return '请设置 stm32FlashNoDebug.rttPyocdTarget，或提供有效的 .ioc 文件';
  }
  return '';
}

function stripJsonComments(text) {
  let output = '';
  let inString = false;
  let stringQuote = '';
  let escaped = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];

    if (inString) {
      output += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === stringQuote) {
        inString = false;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      inString = true;
      stringQuote = ch;
      output += ch;
      continue;
    }

    if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') {
        i += 1;
      }
      output += '\n';
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        output += text[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      i += 1;
      continue;
    }

    output += ch;
  }

  return output;
}

function stripTrailingCommas(text) {
  let output = '';
  let inString = false;
  let stringQuote = '';
  let escaped = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (inString) {
      output += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === stringQuote) {
        inString = false;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      inString = true;
      stringQuote = ch;
      output += ch;
      continue;
    }

    if (ch === ',') {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) {
        j += 1;
      }
      if (text[j] === '}' || text[j] === ']') {
        continue;
      }
    }

    output += ch;
  }

  return output;
}

function parseJsonc(text) {
  return JSON.parse(stripTrailingCommas(stripJsonComments(text)));
}

function getWorkspaceFolder(options = {}) {
  const { showError = true } = options;
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    if (showError) {
      vscode.window.showErrorMessage('STM32 烧录：请先打开文件夹或工作区。');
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

function formatFileSize(bytes) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unitIndex]}`;
}

function getPathSize(targetPath) {
  try {
    const stat = fs.lstatSync(targetPath);
    if (stat.isSymbolicLink()) {
      return 0;
    }
    if (stat.isFile()) {
      return stat.size;
    }
    if (!stat.isDirectory()) {
      return 0;
    }

    return fs.readdirSync(targetPath, { withFileTypes: true })
      .reduce((total, entry) => total + getPathSize(path.join(targetPath, entry.name)), 0);
  } catch {
    return 0;
  }
}

function findIntermediateBuildEntries(buildRoot) {
  const entries = [];
  const stack = [buildRoot];

  while (stack.length > 0) {
    const current = stack.pop();
    let children;
    try {
      children = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const child of children) {
      const childPath = path.join(current, child.name);
      if (child.isSymbolicLink()) {
        continue;
      }
      if (child.isDirectory()) {
        if (BUILD_INTERMEDIATE_DIRECTORIES.has(child.name)) {
          entries.push({ path: childPath, type: 'directory', size: getPathSize(childPath) });
        } else {
          stack.push(childPath);
        }
        continue;
      }
      if (!child.isFile()) {
        continue;
      }

      const ext = path.extname(child.name).toLowerCase();
      if (
        !BUILD_ARTIFACT_EXTENSIONS.has(ext) &&
        (BUILD_INTERMEDIATE_FILE_NAMES.has(child.name) || BUILD_INTERMEDIATE_EXTENSIONS.has(ext))
      ) {
        entries.push({ path: childPath, type: 'file', size: getPathSize(childPath) });
      }
    }
  }

  return entries;
}

function removeEmptyBuildDirectories(directory) {
  let children;
  try {
    children = fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return;
  }

  for (const child of children) {
    if (!child.isDirectory() || child.isSymbolicLink()) {
      continue;
    }
    const childPath = path.join(directory, child.name);
    removeEmptyBuildDirectories(childPath);
    try {
      if (fs.readdirSync(childPath).length === 0) {
        fs.rmdirSync(childPath);
      }
    } catch {
      // A concurrently-created file or an inaccessible directory is left untouched.
    }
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

function getProjectNameCandidates(workspacePath) {
  const candidates = [path.basename(workspacePath)];
  const iocPath = findIocFile(workspacePath);
  if (iocPath) {
    try {
      const iocName = getProjectName({ name: path.basename(workspacePath) }, parseIocFile(iocPath));
      if (iocName) {
        candidates.unshift(iocName);
      }
    } catch {
      // Fall back to workspace folder name.
    }
  }
  return [...new Set(candidates.filter(Boolean))];
}

function makeFirmwareCandidates(workspacePath, folders, names) {
  const result = [];
  for (const folderName of folders) {
    for (const name of names) {
      for (const ext of ['.elf', '.hex', '.bin']) {
        result.push(path.join(workspacePath, ...folderName, `${name}${ext}`));
      }
    }
  }
  return result;
}

function autoDetectFirmware(workspacePath, preferHex) {
  const names = getProjectNameCandidates(workspacePath);
  const preferred = preferHex ? ['.hex', '.elf', '.bin'] : ['.elf', '.hex', '.bin'];

  const directCandidates = makeFirmwareCandidates(
    workspacePath,
    [['build', 'Debug'], ['build', 'Release'], ['build'], ['Debug'], ['Release']],
    names
  );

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
  const names = getProjectNameCandidates(workspacePath);
  const preferred = preferHex ? ['.hex', '.elf', '.bin'] : ['.elf', '.hex', '.bin'];
  const folderName = variant === 'release' ? 'Release' : 'Debug';

  const directCandidates = makeFirmwareCandidates(
    workspacePath,
    [['build', folderName], [folderName]],
    names
  );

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
      name: 'STM32 烧录',
      cwd,
      shellPath: 'C:\\Windows\\System32\\cmd.exe',
      shellArgs: ['/d', '/k']
    });
  }
  return flashTerminal;
}

function disposeRttAdapterTerminal() {
  if (rttAdapterTerminal) {
    rttAdapterTerminal.dispose();
    rttAdapterTerminal = undefined;
  }
}

function getRttAdapterTerminal(cwd) {
  if (!rttAdapterTerminal || rttAdapterTerminal.exitStatus) {
    rttAdapterTerminal = vscode.window.createTerminal({
      name: 'STM32 RTT 适配器',
      cwd,
      shellPath: 'C:\\Windows\\System32\\cmd.exe',
      shellArgs: ['/d', '/k']
    });
  }
  return rttAdapterTerminal;
}

function getDaplinkRttRestartMarkerPath(workspacePath) {
  const vscodeDir = path.join(workspacePath, '.vscode');
  ensureDir(vscodeDir);
  return path.join(vscodeDir, `${EXTENSION_ID}-daplink-rtt-ready.flag`);
}

function buildSignalFileCommand(markerPath) {
  return `type nul > ${quoteCmdArg(markerPath)}`;
}

function buildWaitForFileCommand(markerPath, delayMs, nextCommand) {
  const escapedMarker = markerPath.replace(/'/g, "''");
  const safeDelayMs = Math.max(0, Number(delayMs) || 0);
  const wait = `powershell -NoProfile -ExecutionPolicy Bypass -Command "while (!(Test-Path -LiteralPath '${escapedMarker}')) { Start-Sleep -Milliseconds 300 }; Start-Sleep -Milliseconds ${safeDelayMs}"`;
  return `${wait} && del ${quoteCmdArg(markerPath)} >nul 2>nul & ${nextCommand}`;
}

function getJlinkLoadCommand(firmware, binAddress) {
  const ext = path.extname(firmware).toLowerCase();
  if (ext === '.bin') {
    return `loadbin ${firmware.replace(/\\/g, '/')}, ${binAddress}`;
  }
  return `loadfile ${firmware.replace(/\\/g, '/')}`;
}

function writeJlinkFlashScript(workspacePath, device, firmware, binAddress) {
  const scriptPath = path.join(workspacePath, '.vscode', `${EXTENSION_ID}-jlink-flash.jlink`);
  ensureDir(path.dirname(scriptPath));

  const lines = [
    `device ${device}`,
    'if SWD',
    'speed 4000',
    'r',
    'h',
    getJlinkLoadCommand(firmware, binAddress),
    'r',
    'g',
    'q'
  ];
  fs.writeFileSync(scriptPath, `${lines.join('\n')}\n`, 'utf8');
  return scriptPath;
}

function getIocDeviceTokenFromWorkspace(workspacePath) {
  const iocPath = findIocFile(workspacePath);
  if (!iocPath) {
    return '';
  }

  try {
    const iocMap = parseIocFile(iocPath);
    return normalizeDeviceToken(iocMap['Mcu.CPN'] || iocMap['ProjectManager.DeviceId']);
  } catch {
    return '';
  }
}

function getOpenOcdProgramCommand(firmware, binAddress) {
  const normalizedFirmware = firmware.replace(/\\/g, '/').replace(/[{}]/g, '');
  const ext = path.extname(firmware).toLowerCase();
  if (ext === '.bin') {
    return `program {${normalizedFirmware}} ${binAddress} verify reset exit`;
  }
  return `program {${normalizedFirmware}} verify reset exit`;
}

function buildDaplinkOpenOcdCommand(openOcdPath, interfaceCfg, targetCfg, firmware, binAddress) {
  return [
    quoteExecutable(openOcdPath),
    '-f',
    quoteCmdArg(interfaceCfg),
    '-f',
    quoteCmdArg(targetCfg),
    '-c',
    quoteCmdArg(getOpenOcdProgramCommand(firmware, binAddress))
  ].join(' ');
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
  const svdRoot = path.join(getCubeProgrammerRoot(workspaceFolder), 'SVD');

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
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) {
      return { version: '0.2.0', configurations: [] };
    }
    const parsed = parseJsonc(raw);
    if (!Array.isArray(parsed.configurations)) {
      parsed.configurations = [];
    }
    if (!parsed.version) {
      parsed.version = '0.2.0';
    }
    return parsed;
  } catch (error) {
    throw new Error(`Failed to parse launch.json: ${error.message}`);
  }
}

function getProjectName(workspaceFolder, iocMap) {
  const byIoc = (iocMap['ProjectManager.ProjectName'] || '').trim();
  return byIoc || workspaceFolder.name || 'firmware';
}

function createManagedCortexConfig(params) {
  const { variant, projectName, device, family, svdFile, probeType, enableRttView, jlinkGdbServerPath, openOcdPath, daplinkInterfaceConfig } = params;
  const variantFolder = variant === 'release' ? 'Release' : 'Debug';
  const targetCfg = getOpenOcdTargetByFamily(family);
  const normalizedProbeType = normalizeProbeType(probeType);

  const cfg = {
    __managedBy: MANAGED_BY,
    name: `STM32 Cortex-Debug (${variantFolder}, ${probeTypeLabel(normalizedProbeType)})`,
    type: 'cortex-debug',
    request: 'launch',
    cwd: '${workspaceFolder}',
    executable: '${workspaceFolder}/build/' + variantFolder + '/' + projectName + '.elf',
    device: device || projectName,
    liveWatch: {
      enabled: true,
      samplesPerSecond: 4
    },
    runToEntryPoint: 'main'
  };

  if (normalizedProbeType === 'jlink') {
    cfg.servertype = 'jlink';
    cfg.interface = 'swd';
    if (jlinkGdbServerPath) {
      cfg.serverpath = jlinkGdbServerPath.replace(/\\/g, '/');
    }
  } else if (normalizedProbeType === 'daplink') {
    cfg.servertype = 'openocd';
    if (openOcdPath) {
      cfg.serverpath = openOcdPath.replace(/\\/g, '/');
    }
    cfg.configFiles = [
      daplinkInterfaceConfig || DAPLINK_INTERFACE_CFG,
      targetCfg
    ];
  } else {
    cfg.servertype = 'openocd';
    cfg.configFiles = [
      'interface/stlink.cfg',
      targetCfg
    ];
  }

  if (svdFile) {
    cfg.svdFile = svdFile;
  }

  if (enableRttView) {
    cfg.rttConfig = {
      enabled: true,
      address: 'auto',
      decoders: [
        {
          label: '',
          port: 0,
          type: 'console'
        }
      ]
    };
  }

  return cfg;
}

function upsertManagedCortexConfigs(launchData, generatedConfigs) {
  const existing = Array.isArray(launchData.configurations) ? launchData.configurations : [];
  const kept = existing.filter((c) => {
    if (!c || typeof c !== 'object') {
      return true;
    }
    if (c.__managedBy === MANAGED_BY) {
      return false;
    }
    return true;
  });

  const usedNames = new Set(kept.map((c) => c?.name).filter(Boolean));
  const uniqueGeneratedConfigs = generatedConfigs.map((config) => {
    if (!usedNames.has(config.name)) {
      usedNames.add(config.name);
      return config;
    }

    const renamed = { ...config, name: `${config.name} (Managed)` };
    let suffix = 2;
    while (usedNames.has(renamed.name)) {
      renamed.name = `${config.name} (Managed ${suffix})`;
      suffix += 1;
    }
    usedNames.add(renamed.name);
    return renamed;
  });

  launchData.configurations = [...kept, ...uniqueGeneratedConfigs];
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
      vscode.window.showWarningMessage('STM32：工作区中未找到 .ioc 文件，已跳过 Cortex 调试配置生成。');
    }
    return false;
  }

  let iocMap;
  try {
    iocMap = parseIocFile(iocPath);
  } catch {
    if (!silent) {
      vscode.window.showErrorMessage('STM32：解析 .ioc 文件失败。');
    }
    return false;
  }

  const deviceToken = normalizeDeviceToken(iocMap['Mcu.CPN'] || iocMap['ProjectManager.DeviceId']);
  const familyToken = normalizeDeviceToken(iocMap['Mcu.Family']);
  const projectName = getProjectName(folder, iocMap);
  const svdFile = chooseSvdFilePath(folder, iocMap);
  const probeType = getSelectedProbeType();
  const enableRttView = isRttViewEnabled();
  const { gdbServerPath } = getConfiguredJlinkPaths(folder);
  const debugDevice = probeType === 'jlink'
    ? getConfiguredJlinkDevice(folder, deviceToken)
    : deviceToken;
  const openOcdPath = getOpenOcdPath(folder);
  const daplinkInterfaceConfig = getDaplinkInterfaceConfig(folder);

  const selectedDebugVariant = getSelectedDebugVariant();
  const generated = [createManagedCortexConfig({
    variant: selectedDebugVariant,
    projectName,
    device: debugDevice,
    family: familyToken,
    svdFile,
    probeType,
    enableRttView,
    jlinkGdbServerPath: gdbServerPath,
    openOcdPath,
    daplinkInterfaceConfig
  })];

  const vscodeDir = path.join(workspacePath, '.vscode');
  const launchPath = path.join(vscodeDir, 'launch.json');
  ensureDir(vscodeDir);

  const previousText = fileExists(launchPath) ? fs.readFileSync(launchPath, 'utf8') : '';
  let launchData;
  try {
    launchData = readLaunchJson(launchPath);
  } catch (error) {
    if (!silent) {
      vscode.window.showErrorMessage(`STM32：${error.message}。现有 launch.json 未被修改。`);
    }
    return false;
  }
  const merged = upsertManagedCortexConfigs(launchData, generated);
  const nextText = `${JSON.stringify(merged, null, 2)}\n`;

  if (previousText !== nextText) {
    fs.writeFileSync(launchPath, nextText, 'utf8');
    if (!silent) {
      vscode.window.showInformationMessage(`STM32：已更新 launch.json，写入 Cortex-Debug ${probeTypeLabel(probeType)} ${variantLabel(selectedDebugVariant)} 配置。`);
    }
  } else if (!silent) {
    vscode.window.showInformationMessage('STM32：Cortex-Debug 配置已是最新。');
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

async function cleanIntermediateFiles() {
  const folder = getWorkspaceFolder();
  if (!folder) {
    return;
  }

  const buildRoot = path.join(folder.uri.fsPath, 'build');
  if (!dirExists(buildRoot)) {
    vscode.window.showInformationMessage('STM32：未找到 build 目录，无需清理中间文件。');
    return;
  }

  const entries = findIntermediateBuildEntries(buildRoot);
  if (entries.length === 0) {
    vscode.window.showInformationMessage('STM32：未找到可清理的中间文件。');
    return;
  }

  const totalSize = entries.reduce((total, entry) => total + entry.size, 0);
  const confirmation = await vscode.window.showWarningMessage(
    `STM32：将删除 ${entries.length} 项中间文件，预计释放 ${formatFileSize(totalSize)}。会保留烧录和调试产物（.elf、.hex、.bin、.map 等）。`,
    { modal: true },
    '清理中间文件'
  );
  if (confirmation !== '清理中间文件') {
    return;
  }

  let deletedCount = 0;
  let releasedBytes = 0;
  for (const entry of entries) {
    try {
      if (entry.type === 'directory') {
        fs.rmSync(entry.path, { recursive: true, force: true });
      } else {
        fs.unlinkSync(entry.path);
      }
      deletedCount += 1;
      releasedBytes += entry.size;
    } catch {
      // Continue with the remaining entries and report the actual deletion count.
    }
  }

  removeEmptyBuildDirectories(buildRoot);
  if (deletedCount === 0) {
    vscode.window.showWarningMessage('STM32：没有中间文件被删除，可能正在被其他程序占用。');
    return;
  }

  vscode.window.showInformationMessage(`STM32：已清理 ${deletedCount} 项中间文件，释放 ${formatFileSize(releasedBytes)}。`);
}

async function configureCubeProgrammerPath() {
  const folder = getWorkspaceFolder();
  if (!folder) {
    return;
  }

  const cfg = vscode.workspace.getConfiguration(EXTENSION_ID);
  const current = getCubeProgrammerRoot(folder);
  const input = await vscode.window.showInputBox({
    title: 'STM32CubeProgrammer 路径',
    prompt: '请输入 STM32CubeProgrammer 安装目录',
    value: current,
    ignoreFocusOut: true
  });

  if (input === undefined) {
    return;
  }

  const cubeProgrammerRoot = input.trim();
  if (!cubeProgrammerRoot) {
    vscode.window.showErrorMessage('STM32：CubeProgrammer 路径不能为空。');
    return;
  }

  const cliPath = getCubeProgrammerCliPath(cubeProgrammerRoot);
  await cfg.update('cubeProgrammerPath', cubeProgrammerRoot, vscode.ConfigurationTarget.Global);
  await cfg.update('cliPath', cliPath, vscode.ConfigurationTarget.Global);

  if (toolsProvider) {
    toolsProvider.refresh();
  }

  const message = fileExists(cliPath)
    ? 'STM32：已更新全局 CubeProgrammer 路径和 CLI 路径。现在可以重新生成 launch.json。'
    : 'STM32：已更新全局 CubeProgrammer 路径，但未在 bin 目录下找到 STM32_Programmer_CLI.exe。';
  vscode.window.showInformationMessage(message);
}

async function configureOpenOcdPath() {
  const folder = getWorkspaceFolder();
  if (!folder) {
    return;
  }

  const cfg = vscode.workspace.getConfiguration(EXTENSION_ID);
  const current = getOpenOcdPath(folder);
  const input = await vscode.window.showInputBox({
    title: 'OpenOCD 路径',
    prompt: '请输入 openocd 命令名或 openocd.exe 的完整路径',
    value: current,
    ignoreFocusOut: true
  });

  if (input === undefined) {
    return;
  }

  const openOcdPath = input.trim();
  if (!openOcdPath) {
    vscode.window.showErrorMessage('STM32：OpenOCD 路径不能为空。');
    return;
  }

  await cfg.update('openOcdPath', openOcdPath, vscode.ConfigurationTarget.Global);
  await refreshManagedLaunchIfPresent();
  if (toolsProvider) {
    toolsProvider.refresh();
  }
  vscode.window.showInformationMessage('STM32：已更新全局 OpenOCD 路径。如存在 launch.json，已尝试刷新。');
}

async function configureJlinkPath() {
  const folder = getWorkspaceFolder();
  if (!folder) {
    return;
  }

  const cfg = vscode.workspace.getConfiguration(EXTENSION_ID);
  const current = getJlinkRoot(folder);
  const input = await vscode.window.showInputBox({
    title: 'SEGGER J-Link 路径',
    prompt: '请输入 SEGGER J-Link 安装目录',
    value: current,
    ignoreFocusOut: true
  });

  if (input === undefined) {
    return;
  }

  const jlinkRoot = input.trim();
  if (!jlinkRoot) {
    vscode.window.showErrorMessage('STM32：J-Link 路径不能为空。');
    return;
  }

  await cfg.update('jlinkPath', jlinkRoot, vscode.ConfigurationTarget.Global);
  await refreshManagedLaunchIfPresent();
  if (toolsProvider) {
    toolsProvider.refresh();
  }

  const { gdbServerPath, commanderPath } = getConfiguredJlinkPaths(folder);
  const message = fileExists(gdbServerPath) && fileExists(commanderPath)
    ? 'STM32：已更新全局 J-Link 路径。如存在 launch.json，已尝试刷新。'
    : 'STM32：已更新全局 J-Link 路径，但未找到 JLinkGDBServerCL.exe 或 JLink.exe。';
  vscode.window.showInformationMessage(message);
}

async function configureJlinkDevice() {
  const folder = getWorkspaceFolder();
  if (!folder) {
    return;
  }

  const cfg = vscode.workspace.getConfiguration(EXTENSION_ID);
  const workspacePath = folder.uri.fsPath;
  const detected = getConfiguredJlinkDevice(folder, getIocDeviceTokenFromWorkspace(workspacePath));
  const current = getConfiguredJlinkDevice(folder, cfg.get('jlinkDevice', '')) || detected;
  const input = await vscode.window.showInputBox({
    title: 'J-Link 芯片型号',
    prompt: '请输入 J-Link 芯片型号，例如 STM32F407VG',
    value: current,
    placeHolder: detected || 'STM32F407VG',
    ignoreFocusOut: true
  });

  if (input === undefined) {
    return;
  }

  const device = toJlinkDeviceName(input);
  if (!device) {
    vscode.window.showErrorMessage('STM32：J-Link 芯片型号不能为空。');
    return;
  }

  await cfg.update('jlinkDevice', device, vscode.ConfigurationTarget.Workspace);
  await refreshManagedLaunchIfPresent();
  if (toolsProvider) {
    toolsProvider.refresh();
  }
  vscode.window.showInformationMessage(`STM32：J-Link 芯片型号已设置为 ${device}。`);
}

async function flashNow(variant) {
  const folder = getWorkspaceFolder();
  if (!folder) {
    return;
  }

  if (process.platform !== 'win32') {
    vscode.window.showErrorMessage('STM32 烧录：当前扩展仅支持在 Windows 上烧录。');
    return;
  }

  const cfg = vscode.workspace.getConfiguration(EXTENSION_ID);
  const configuredFirmware = expandVars(cfg.get('firmwarePath', ''), folder).trim();
  const connectArgs = cfg.get('connectArgs', 'port=SWD');
  const extraArgs = cfg.get('extraArgs', '-v -rst');
  const codePage = cfg.get('codePage', '437').trim();
  const binAddress = cfg.get('binAddress', '0x08000000').trim();
  const preferHex = cfg.get('preferHex', false);
  const probeType = getSelectedProbeType();

  if (!/^\d+$/.test(codePage)) {
    vscode.window.showErrorMessage('STM32 烧录：codePage 必须是数字，例如 437 或 65001。');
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
      vscode.window.showErrorMessage(`STM32 烧录：未找到 ${label} 固件。请先构建 ${label}，或设置 stm32FlashNoDebug.firmwarePath。`);
    } else {
      vscode.window.showErrorMessage('STM32 烧录：未找到固件文件。请设置 stm32FlashNoDebug.firmwarePath 或先构建工程。');
    }
    return;
  }

  if (probeType === 'jlink') {
    const { commanderPath } = getConfiguredJlinkPaths(folder);
    if (!commanderPath || !fileExists(commanderPath)) {
      vscode.window.showErrorMessage(`STM32 烧录：未找到 J-Link Commander。请检查 stm32FlashNoDebug.jlinkPath。期望路径：${commanderPath}`);
      return;
    }

    const deviceToken = getIocDeviceTokenFromWorkspace(workspacePath);
    const device = getConfiguredJlinkDevice(folder, deviceToken);
    if (!device) {
      vscode.window.showErrorMessage('STM32 烧录：无法从 .ioc 推导 J-Link 芯片型号。请设置 stm32FlashNoDebug.jlinkDevice 或使用“设置 J-Link 芯片型号”。');
      return;
    }

    const scriptPath = writeJlinkFlashScript(workspacePath, device, firmware, binAddress);
    const command = `chcp ${codePage}>nul && ${quoteCmdArg(commanderPath)} -CommanderScript ${quoteCmdArg(scriptPath)}`;
    const terminal = getTerminal(workspacePath);
    terminal.show(true);
    terminal.sendText(command, true);
    vscode.window.setStatusBarMessage(`STM32 烧录：J-Link 已启动（${path.basename(firmware)}）`, 3000);
    return;
  }

  if (probeType === 'daplink') {
    const iocPath = findIocFile(workspacePath);
    if (!iocPath) {
      vscode.window.showErrorMessage('STM32 烧录：未找到 .ioc 文件。DAPLink/OpenOCD 需要从 .ioc 推导 STM32 target 配置。');
      return;
    }

    let familyToken = '';
    try {
      familyToken = normalizeDeviceToken(parseIocFile(iocPath)['Mcu.Family']);
    } catch {
      vscode.window.showErrorMessage('STM32 烧录：解析 .ioc 失败，无法生成 DAPLink/OpenOCD target 配置。');
      return;
    }

    const openOcdPath = getOpenOcdPath(folder);
    const interfaceCfg = getDaplinkInterfaceConfig(folder);
    const targetCfg = getOpenOcdTargetByFamily(familyToken);
    const openOcdCommand = buildDaplinkOpenOcdCommand(openOcdPath, interfaceCfg, targetCfg, firmware, binAddress);
    const autoStartRtt = isAutoStartRttAfterDaplinkFlashEnabled();
    const rttStatus = autoStartRtt ? getDaplinkRttAdapterStatus(folder) : '';
    const rttCommand = autoStartRtt ? buildDaplinkRttAdapterCommand(folder) : '';
    if (rttStatus) {
      vscode.window.showWarningMessage(`STM32 烧录：已开启 DAPLink 烧录后启动 RTT，但适配器不会启动：${rttStatus}。`);
    }
    if (autoStartRtt) {
      disposeRttAdapterTerminal();
    }
    let markerPath = '';
    if (rttCommand) {
      markerPath = getDaplinkRttRestartMarkerPath(workspacePath);
      try {
        if (fileExists(markerPath)) {
          fs.unlinkSync(markerPath);
        }
      } catch {
        // Best effort: stale marker cleanup should not block flashing.
      }
      const rttTerminal = getRttAdapterTerminal(workspacePath);
      const rttRestartDelayMs = cfg.get('rttRestartDelayMs', 1500);
      rttTerminal.show(false);
      rttTerminal.sendText(buildWaitForFileCommand(markerPath, rttRestartDelayMs, rttCommand), true);
    }
    const command = rttCommand
      ? `chcp ${codePage}>nul && ${openOcdCommand} && ${buildSignalFileCommand(markerPath)}`
      : `chcp ${codePage}>nul && ${openOcdCommand}`;
    const terminal = getTerminal(workspacePath);
    terminal.show(true);
    terminal.sendText(command, true);
    vscode.window.setStatusBarMessage(
      autoStartRtt
        ? `STM32 烧录：DAPLink/OpenOCD 已启动，成功后将启动 RTT 适配器（${path.basename(firmware)}）`
        : `STM32 烧录：DAPLink/OpenOCD 已启动（${path.basename(firmware)}）`,
      3000
    );
    return;
  }

  const { cliPath, derivedCliPath } = getConfiguredCliPath(folder);
  if (!cliPath || !fileExists(cliPath)) {
    vscode.window.showErrorMessage(`STM32 烧录：CLI 路径无效。请检查 stm32FlashNoDebug.cubeProgrammerPath。期望路径：${derivedCliPath}`);
    return;
  }

  const ext = path.extname(firmware).toLowerCase();
  const writeTokens = ext === '.bin'
    ? ['-w', firmware, binAddress]
    : ['-w', firmware];

  const connectTokens = splitArgs(connectArgs);
  if (connectTokens.length === 0) {
    vscode.window.showErrorMessage('STM32 烧录：connectArgs 不能为空。');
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

  vscode.window.setStatusBarMessage(`STM32 烧录：已启动（${path.basename(firmware)}）`, 3000);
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
      placeHolder: '选择 STM32 烧录版本'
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
  vscode.window.setStatusBarMessage(`STM32 烧录：版本已设置为 ${pick.label}`, 2500);
}

async function selectDebugVariant(context) {
  const current = getSelectedDebugVariant();
  const pick = await vscode.window.showQuickPick(
    [
      {
        label: 'Debug',
        description: '优先使用 STM32 Cortex-Debug (Debug)',
        picked: current === 'debug',
        value: 'debug'
      },
      {
        label: 'Release',
        description: '优先使用 STM32 Cortex-Debug (Release)',
        picked: current === 'release',
        value: 'release'
      }
    ],
    {
      placeHolder: '选择调试版本'
    }
  );

  if (!pick) {
    return;
  }

  await setSelectedDebugVariant(pick.value);
  await refreshManagedLaunchIfPresent(context);
  if (toolsProvider) {
    toolsProvider.refresh();
  }
  vscode.window.setStatusBarMessage(`STM32 调试：已选择 ${pick.label}`, 2500);
}

async function selectProbeType(context) {
  const current = getSelectedProbeType();
  const pick = await vscode.window.showQuickPick(
    [
      {
        label: 'ST-Link',
        description: '调试服务器：OpenOCD；烧录：STM32CubeProgrammer',
        picked: current === 'stlink',
        value: 'stlink'
      },
      {
        label: 'J-Link',
        description: '调试服务器：J-Link GDB Server',
        picked: current === 'jlink',
        value: 'jlink'
      },
      {
        label: 'DAPLink',
        description: '调试/烧录服务器：OpenOCD CMSIS-DAP',
        picked: current === 'daplink',
        value: 'daplink'
      }
    ],
    {
      placeHolder: '选择调试/烧录器'
    }
  );

  if (!pick) {
    return;
  }

  await setSelectedProbeType(pick.value);
  await refreshManagedLaunchIfPresent(context);
  if (toolsProvider) {
    toolsProvider.refresh();
  }
  updateStatusBarItems();
  vscode.window.setStatusBarMessage(`STM32 烧录器：已选择 ${pick.label}`, 2500);
}

async function toggleRttView(context) {
  const enabled = !isRttViewEnabled();
  await setRttViewEnabled(enabled);
  await refreshManagedLaunchIfPresent(context);
  if (toolsProvider) {
    toolsProvider.refresh();
  }
  vscode.window.setStatusBarMessage(`STM32 RTT 视图：${enabled ? '已开启' : '已关闭'}`, 2500);
}

async function toggleAutoStartRttAfterFlash() {
  const cfg = vscode.workspace.getConfiguration(EXTENSION_ID);
  const enabled = !isAutoStartRttAfterDaplinkFlashEnabled();
  try {
    await cfg.update('autoStartRttAfterDaplinkFlash', enabled, vscode.ConfigurationTarget.Global);
  } catch (error) {
    await extensionContext?.globalState.update(AUTO_START_RTT_STATE_KEY, enabled);
    vscode.window.showWarningMessage(`STM32：VS Code 设置未接受 autoStartRttAfterDaplinkFlash，已改存到扩展状态中。${error.message}`);
  }
  if (toolsProvider) {
    toolsProvider.refresh();
  }
  vscode.window.setStatusBarMessage(`STM32 DAPLink 烧录后 RTT：${enabled ? '已开启' : '已关闭'}`, 2500);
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
    const probeType = probeTypeLabel(getSelectedProbeType());
    const rttView = onOffLabel(isRttViewEnabled());
    const rttAfterFlash = onOffLabel(isAutoStartRttAfterDaplinkFlashEnabled());
    const folder = vscode.workspace.workspaceFolders?.[0];
    const { cubeProgrammerRoot, cliPath } = folder
      ? getConfiguredCliPath(folder)
      : { cubeProgrammerRoot: DEFAULT_CUBE_PROGRAMMER_PATH, cliPath: getCubeProgrammerCliPath(DEFAULT_CUBE_PROGRAMMER_PATH) };
    const { jlinkRoot, gdbServerPath, commanderPath } = folder
      ? getConfiguredJlinkPaths(folder)
      : getConfiguredJlinkPaths({ uri: { fsPath: '' }, name: '' });
    const jlinkDevice = folder
      ? getConfiguredJlinkDevice(folder, getIocDeviceTokenFromWorkspace(folder.uri.fsPath))
      : '';
    const openOcdPath = folder ? getOpenOcdPath(folder) : DEFAULT_OPENOCD_PATH;
    const daplinkInterfaceConfig = folder ? getDaplinkInterfaceConfig(folder) : DAPLINK_INTERFACE_CFG;

    const flashVariantItem = new vscode.TreeItem(`烧录版本：${flashVariant}`, vscode.TreeItemCollapsibleState.None);
    flashVariantItem.command = {
      command: 'stm32FlashNoDebug.selectFlashVariant',
      title: '选择烧录版本'
    };
    flashVariantItem.iconPath = new vscode.ThemeIcon('symbol-constant');

    const debugVariantItem = new vscode.TreeItem(`调试版本：${debugVariant}`, vscode.TreeItemCollapsibleState.None);
    debugVariantItem.command = {
      command: 'stm32FlashNoDebug.selectDebugVariant',
      title: '选择调试版本'
    };
    debugVariantItem.iconPath = new vscode.ThemeIcon('debug');

    const probeTypeItem = new vscode.TreeItem(`烧录器：${probeType}`, vscode.TreeItemCollapsibleState.None);
    probeTypeItem.command = {
      command: 'stm32FlashNoDebug.selectProbeType',
      title: '选择烧录器'
    };
    probeTypeItem.iconPath = new vscode.ThemeIcon('plug');

    const rttViewItem = new vscode.TreeItem(`RTT 视图：${rttView}`, vscode.TreeItemCollapsibleState.None);
    rttViewItem.command = {
      command: 'stm32FlashNoDebug.toggleRttView',
      title: '开关 RTT 视图'
    };
    rttViewItem.iconPath = new vscode.ThemeIcon(isRttViewEnabled() ? 'eye' : 'eye-closed');

    const rttAfterFlashItem = new vscode.TreeItem(`DAPLink 烧录后 RTT：${rttAfterFlash}`, vscode.TreeItemCollapsibleState.None);
    rttAfterFlashItem.command = {
      command: 'stm32FlashNoDebug.toggleAutoStartRttAfterFlash',
      title: '开关 DAPLink 烧录后 RTT'
    };
    rttAfterFlashItem.tooltip = '开启后，DAPLink/OpenOCD 烧录成功会启动外部 RTT 适配器。';
    rttAfterFlashItem.iconPath = new vscode.ThemeIcon(isAutoStartRttAfterDaplinkFlashEnabled() ? 'radio-tower' : 'circle-slash');

    const generateItem = new vscode.TreeItem('生成/更新 launch.json', vscode.TreeItemCollapsibleState.None);
    generateItem.command = {
      command: 'stm32FlashNoDebug.generateLaunchJson',
      title: '生成/更新 launch.json'
    };
    generateItem.iconPath = new vscode.ThemeIcon('debug-configure');

    const openItem = new vscode.TreeItem('打开 launch.json', vscode.TreeItemCollapsibleState.None);
    openItem.command = {
      command: 'stm32FlashNoDebug.openLaunchJson',
      title: '打开 launch.json'
    };
    openItem.iconPath = new vscode.ThemeIcon('go-to-file');

    const cleanItem = new vscode.TreeItem('清理中间文件', vscode.TreeItemCollapsibleState.None);
    cleanItem.description = '保留固件和调试文件';
    cleanItem.tooltip = '删除 build 目录中的 CMake/Ninja 缓存、对象文件和依赖文件，保留 .elf、.hex、.bin、.map 等烧录和调试产物。';
    cleanItem.command = {
      command: 'stm32FlashNoDebug.cleanIntermediateFiles',
      title: '清理中间文件'
    };
    cleanItem.iconPath = new vscode.ThemeIcon('trash');

    const pathItem = new vscode.TreeItem('设置 CubeProgrammer 路径', vscode.TreeItemCollapsibleState.None);
    pathItem.description = path.basename(cubeProgrammerRoot);
    pathItem.tooltip = `安装路径：${cubeProgrammerRoot}\nCLI：${cliPath}`;
    pathItem.command = {
      command: 'stm32FlashNoDebug.configureCubeProgrammerPath',
      title: '设置 CubeProgrammer 路径'
    };
    pathItem.iconPath = new vscode.ThemeIcon('settings-gear');

    const jlinkPathItem = new vscode.TreeItem('设置 J-Link 路径', vscode.TreeItemCollapsibleState.None);
    jlinkPathItem.description = path.basename(jlinkRoot);
    jlinkPathItem.tooltip = `安装路径：${jlinkRoot}\nGDB Server：${gdbServerPath}\nCommander：${commanderPath}`;
    jlinkPathItem.command = {
      command: 'stm32FlashNoDebug.configureJlinkPath',
      title: '设置 J-Link 路径'
    };
    jlinkPathItem.iconPath = new vscode.ThemeIcon('settings-gear');

    const jlinkDeviceItem = new vscode.TreeItem(`J-Link 芯片：${jlinkDevice || '未设置'}`, vscode.TreeItemCollapsibleState.None);
    jlinkDeviceItem.command = {
      command: 'stm32FlashNoDebug.configureJlinkDevice',
      title: '设置 J-Link 芯片型号'
    };
    jlinkDeviceItem.iconPath = new vscode.ThemeIcon('chip');

    const openOcdItem = new vscode.TreeItem('DAPLink OpenOCD', vscode.TreeItemCollapsibleState.None);
    openOcdItem.description = openOcdPath;
    openOcdItem.tooltip = `OpenOCD：${openOcdPath}\n接口配置：${daplinkInterfaceConfig}`;
    openOcdItem.command = {
      command: 'stm32FlashNoDebug.configureOpenOcdPath',
      title: '设置 OpenOCD 路径'
    };
    openOcdItem.iconPath = new vscode.ThemeIcon('settings-gear');

    return [flashVariantItem, debugVariantItem, probeTypeItem, rttViewItem, rttAfterFlashItem, generateItem, openItem, cleanItem, pathItem, jlinkPathItem, jlinkDeviceItem, openOcdItem];
  }
}

function activate(context) {
  extensionContext = context;
  const disposableDebug = vscode.commands.registerCommand('stm32FlashNoDebug.flashDebug', () => flashNow('debug'));
  const disposableRelease = vscode.commands.registerCommand('stm32FlashNoDebug.flashRelease', () => flashNow('release'));
  const disposableSelected = vscode.commands.registerCommand('stm32FlashNoDebug.flashSelected', flashSelected);
  const disposableSelectFlashVariant = vscode.commands.registerCommand('stm32FlashNoDebug.selectFlashVariant', selectFlashVariant);
  // Backward compatibility with old command id.
  const disposableSelectVariantCompat = vscode.commands.registerCommand('stm32FlashNoDebug.selectVariant', selectFlashVariant);
  const disposableSelectDebugVariant = vscode.commands.registerCommand('stm32FlashNoDebug.selectDebugVariant', () => selectDebugVariant(context));
  const disposableSelectProbeType = vscode.commands.registerCommand('stm32FlashNoDebug.selectProbeType', () => selectProbeType(context));
  const disposableToggleRttView = vscode.commands.registerCommand('stm32FlashNoDebug.toggleRttView', () => toggleRttView(context));
  const disposableToggleAutoStartRtt = vscode.commands.registerCommand('stm32FlashNoDebug.toggleAutoStartRttAfterFlash', toggleAutoStartRttAfterFlash);
  const disposableGenerateLaunch = vscode.commands.registerCommand('stm32FlashNoDebug.generateLaunchJson', () => ensureCortexLaunchForWorkspace(context, { silent: false }));
  const disposableOpenLaunch = vscode.commands.registerCommand('stm32FlashNoDebug.openLaunchJson', openWorkspaceLaunchJson);
  const disposableCleanIntermediateFiles = vscode.commands.registerCommand('stm32FlashNoDebug.cleanIntermediateFiles', cleanIntermediateFiles);
  const disposableConfigureCube = vscode.commands.registerCommand('stm32FlashNoDebug.configureCubeProgrammerPath', configureCubeProgrammerPath);
  const disposableConfigureOpenOcd = vscode.commands.registerCommand('stm32FlashNoDebug.configureOpenOcdPath', configureOpenOcdPath);
  const disposableConfigureJlink = vscode.commands.registerCommand('stm32FlashNoDebug.configureJlinkPath', configureJlinkPath);
  const disposableConfigureJlinkDevice = vscode.commands.registerCommand('stm32FlashNoDebug.configureJlinkDevice', configureJlinkDevice);

  context.subscriptions.push(
    disposableDebug,
    disposableRelease,
    disposableSelected,
    disposableSelectFlashVariant,
    disposableSelectVariantCompat,
    disposableSelectDebugVariant,
    disposableSelectProbeType,
    disposableToggleRttView,
    disposableToggleAutoStartRtt,
    disposableGenerateLaunch,
    disposableOpenLaunch,
    disposableCleanIntermediateFiles,
    disposableConfigureCube,
    disposableConfigureOpenOcd,
    disposableConfigureJlink,
    disposableConfigureJlinkDevice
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
      event.affectsConfiguration(`${EXTENSION_ID}.debugVariant`) ||
      event.affectsConfiguration(`${EXTENSION_ID}.probeType`) ||
      event.affectsConfiguration(`${EXTENSION_ID}.enableRttView`) ||
      event.affectsConfiguration(`${EXTENSION_ID}.autoStartRttAfterDaplinkFlash`) ||
      event.affectsConfiguration(`${EXTENSION_ID}.cubeProgrammerPath`) ||
      event.affectsConfiguration(`${EXTENSION_ID}.jlinkPath`) ||
      event.affectsConfiguration(`${EXTENSION_ID}.jlinkDevice`) ||
      event.affectsConfiguration(`${EXTENSION_ID}.openOcdPath`) ||
      event.affectsConfiguration(`${EXTENSION_ID}.daplinkInterfaceConfig`) ||
      event.affectsConfiguration(`${EXTENSION_ID}.cliPath`)
    ) {
      updateStatusBarItems();
      if (toolsProvider) {
        toolsProvider.refresh();
      }
    }
  });
  context.subscriptions.push(configWatcher);

  updateStatusBarItems();
  vscode.window.setStatusBarMessage('STM32 烧录调试工具：状态栏控制已就绪', 2500);

  const cfg = vscode.workspace.getConfiguration(EXTENSION_ID);
  if (cfg.get('autoGenerateLaunchOnStartup', false)) {
    ensureCortexLaunchForWorkspace(context, { silent: true }).catch(() => {
      // Keep extension startup resilient.
    });
  }
}

function deactivate() {
  extensionContext = undefined;
  flashStatusItem = undefined;
  toolsProvider = undefined;
  if (flashTerminal) {
    flashTerminal.dispose();
    flashTerminal = undefined;
  }
  disposeRttAdapterTerminal();
}

module.exports = {
  activate,
  deactivate
};
