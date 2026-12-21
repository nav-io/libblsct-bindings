// Linux system-dependency handling for the native build (scripts/build.js).
//
// The build needs a handful of command-line tools, not particular packages,
// so the check is by command and works on any distro. A package manager is
// only involved when a tool is missing, to install it (or to tell the user
// how). The pure parts (os-release parsing, manager detection, tool to
// package mapping, install command construction) take everything they need
// as arguments so they can be unit tested; ensureTools() is the part with
// side effects.

const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')

// Tools the Linux build runs. `commands` lists alternative executable names
// for one tool: any one of them satisfies it.
//   cmake    configures and builds navio-core (BUILD_LIBBLSCT_ONLY)
//   git      clones the pinned navio-core commit
//   python3  needed by node-gyp, which builds the addon (navio-core's own
//            find_package(Python3) is not REQUIRED)
//   make     the generator of the CMake build and of node-gyp
//   cc, c++  C and C++ compilers (blst is C and assembly, the rest C++20).
//            node-gyp's makefiles run $(CC) and $(CXX), whose built-in make
//            defaults are cc and g++, so a different compiler only counts when
//            CC / CXX name it. See requiredTools().
// pkg-config is not needed: at the pinned navio-core only FindLibevent and
// FindZeroMQ call it, and both are off under BUILD_LIBBLSCT_ONLY.
const BASE_TOOLS = [
  { id: 'cmake', commands: ['cmake'] },
  { id: 'git', commands: ['git'] },
  { id: 'python3', commands: ['python3'] },
  { id: 'make', commands: ['make'] },
]

// Wrappers that prefix the real compiler in CC / CXX.
const COMPILER_WRAPPERS = ['ccache', 'sccache']

// Compiler commands the distro compiler packages provide, per tool id.
const DISTRO_COMPILERS = { cc: ['cc', 'gcc'], 'c++': ['c++', 'g++'] }

// Directories the distro compiler packages install into.
const DISTRO_BIN_DIRS = ['/usr/bin', '/bin']

// Whether `compiler` (a bare name or a path) is a command the distro compiler
// packages provide for tool `id`. A path elsewhere, such as /opt/x/gcc, is not.
function isDistroCompiler(id, compiler) {
  if (!DISTRO_COMPILERS[id].includes(path.basename(compiler))) return false
  return !compiler.includes('/') || DISTRO_BIN_DIRS.includes(path.dirname(compiler))
}

// Splits a CC / CXX value into the caching wrappers that prefix it and the
// compiler command after them (the first word: the value may carry flags).
// `compiler` is null when `value` names nothing.
function parseCompiler(value) {
  const words = (value || '').trim().split(/\s+/).filter(Boolean)
  const wrappers = []
  while (words.length > 1 && COMPILER_WRAPPERS.includes(path.basename(words[0]))) {
    wrappers.push(words.shift())
  }
  return { wrappers, compiler: words[0] || null }
}

// The tools one compiler variable adds. Without a value, make's default
// compiler. A compiler the distro packages provide is an ordinary tool. A
// wrapper, or any other compiler, is marked with the variable: no package is
// known to provide it, so it is reported rather than installed.
function compilerTools(id, envVar, env, fallback) {
  const { wrappers, compiler } = parseCompiler(env[envVar])
  if (!compiler) return [{ id, commands: [fallback] }]
  const wrapperTools = wrappers.map((wrapper) => ({
    id: path.basename(wrapper),
    commands: [wrapper],
    envVars: [envVar],
  }))
  const tool = isDistroCompiler(id, compiler)
    ? { id, commands: [compiler] }
    : { id, commands: [compiler], envVars: [envVar] }
  return [...wrapperTools, tool]
}

// All tools the build needs, with the compilers resolved against `env`. A
// wrapper named by both CC and CXX is listed once, naming both variables.
function requiredTools(env) {
  const tools = [
    ...BASE_TOOLS,
    ...compilerTools('cc', 'CC', env, 'cc'),
    ...compilerTools('c++', 'CXX', env, 'g++'),
  ]
  return tools.reduce((unique, tool) => {
    const same = unique.find((t) => t.id === tool.id && t.commands[0] === tool.commands[0])
    if (same && same.envVars) {
      const envVars = [...new Set([...same.envVars, ...tool.envVars])]
      return unique.map((t) => (t === same ? { ...t, envVars } : t))
    }
    return same ? unique : [...unique, tool]
  }, [])
}

// How a tool is named in messages: its id, and the command it was looked up
// as when that is not obvious.
function describeTool(tool) {
  const command = tool.commands[0]
  if (tool.envVars) return `${tool.id} (${command} from ${tool.envVars.join(' and ')})`
  return command === tool.id ? tool.id : `${tool.id} (${command})`
}

// Only needed when the SWIG wrapper has to be regenerated.
const SWIG_TOOL = { id: 'swig', commands: ['swig'] }

// Package names per package manager and tool id. Debian's build-essential
// stands in for the compilers and make: it also brings the C library headers,
// which a compiler binary alone does not guarantee.
const PACKAGES = {
  apt: {
    cmake: 'cmake',
    git: 'git',
    python3: 'python3',
    make: 'build-essential',
    cc: 'build-essential',
    'c++': 'build-essential',
    swig: 'swig',
  },
  dnf: {
    cmake: 'cmake',
    git: 'git',
    python3: 'python3',
    make: 'make',
    cc: 'gcc',
    'c++': 'gcc-c++',
    swig: 'swig',
  },
  pacman: {
    cmake: 'cmake',
    git: 'git',
    python3: 'python',
    make: 'make',
    cc: 'gcc',
    'c++': 'gcc',
    swig: 'swig',
  },
  zypper: {
    cmake: 'cmake',
    git: 'git',
    python3: 'python3',
    make: 'make',
    cc: 'gcc',
    'c++': 'gcc-c++',
    swig: 'swig',
  },
  apk: {
    cmake: 'cmake',
    git: 'git',
    python3: 'python3',
    make: 'build-base',
    cc: 'build-base',
    'c++': 'build-base',
    swig: 'swig',
  },
}

// yum (EL7, Amazon Linux 2) uses the same names as dnf.
PACKAGES.yum = PACKAGES.dnf

// os-release ID / ID_LIKE values to the manager of that distro family.
const MANAGER_BY_DISTRO = {
  debian: 'apt',
  ubuntu: 'apt',
  fedora: 'dnf',
  rhel: 'dnf',
  centos: 'dnf',
  rocky: 'dnf',
  almalinux: 'dnf',
  amzn: 'dnf',
  arch: 'pacman',
  manjaro: 'pacman',
  suse: 'zypper',
  opensuse: 'zypper',
  'opensuse-leap': 'zypper',
  'opensuse-tumbleweed': 'zypper',
  sles: 'zypper',
  alpine: 'apk',
}

// Managers of one family, in order of preference: the RPM distros use dnf
// where it exists and yum on older releases.
const MANAGER_FALLBACKS = { dnf: ['dnf', 'yum'] }

// Fallback when os-release is missing or names no known distro: the first
// manager whose binary is on PATH.
const MANAGER_BINARIES = [
  ['apt', 'apt-get'],
  ['dnf', 'dnf'],
  ['yum', 'yum'],
  ['pacman', 'pacman'],
  ['zypper', 'zypper'],
  ['apk', 'apk'],
]

const MANAGER_BINARY = Object.fromEntries(MANAGER_BINARIES)

// ============================================================================
// Pure functions
// ============================================================================

// Parses /etc/os-release text into { id, idLike }.
function parseOsRelease(text) {
  const fields = {}
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)=(.*)$/)
    if (!m) continue
    fields[m[1]] = m[2].trim().replace(/^(["'])(.*)\1$/, '$2')
  }
  const lower = (s) => (s || '').toLowerCase()
  return {
    id: lower(fields.ID),
    idLike: lower(fields.ID_LIKE).split(/\s+/).filter(Boolean),
  }
}

// Picks the package manager: the distro's own (ID, then ID_LIKE in order)
// when os-release names a known one and its binary exists, otherwise the
// first known manager binary on PATH. os-release goes first because it names
// the manager the system's packages come from even when a foreign one is also
// installed; the binary probe covers containers and minimal images that ship
// no os-release. Returns null when nothing matches.
function detectPackageManager({ osRelease, hasCommand }) {
  const parsed = osRelease || { id: '', idLike: [] }
  for (const distro of [parsed.id, ...parsed.idLike]) {
    const family = MANAGER_BY_DISTRO[distro]
    if (!family) continue
    const manager = (MANAGER_FALLBACKS[family] || [family]).find((m) =>
      hasCommand(MANAGER_BINARY[m])
    )
    if (manager) return manager
  }
  for (const [manager, binary] of MANAGER_BINARIES) {
    if (hasCommand(binary)) return manager
  }
  return null
}

// Tools from `tools` for which none of the commands exists.
function findMissingTools(tools, hasCommand) {
  return tools.filter((tool) => !tool.commands.some(hasCommand))
}

// Distinct package names that provide the given tools under `manager`.
function packagesFor(manager, tools) {
  const table = PACKAGES[manager]
  if (!table) throw new Error(`unknown package manager: ${manager}`)
  const packages = []
  for (const tool of tools) {
    const pkg = table[tool.id]
    if (!pkg) throw new Error(`no ${manager} package for tool: ${tool.id}`)
    if (!packages.includes(pkg)) packages.push(pkg)
  }
  return packages
}

// The commands that install `packages`, each as an argv array, prefixed with
// sudo unless running as root.
// With `sudoNoPrompt`, sudo is run as `sudo -n` so it fails instead of
// waiting for a password nobody can type (see hasTerminal()).
function buildInstallCommands(manager, packages, { root, sudoNoPrompt = false }) {
  let commands
  switch (manager) {
    case 'apt':
      commands = [
        ['apt-get', 'update'],
        ['apt-get', 'install', '-y', ...packages],
      ]
      break
    case 'dnf':
    case 'yum':
      commands = [[manager, 'install', '-y', ...packages]]
      break
    case 'pacman':
      // -Sy(u): the sync database is absent on a fresh image and may be stale
      // otherwise; installing without refreshing it is a partial-upgrade
      // setup Arch does not support.
      commands = [['pacman', '-Syu', '--needed', '--noconfirm', ...packages]]
      break
    case 'zypper':
      commands = [['zypper', '--non-interactive', 'install', ...packages]]
      break
    case 'apk':
      commands = [['apk', 'add', ...packages]]
      break
    default:
      throw new Error(`unknown package manager: ${manager}`)
  }
  const sudo = sudoNoPrompt ? ['sudo', '-n'] : ['sudo']
  return root ? commands : commands.map((argv) => [...sudo, ...argv])
}

// The commands as one line to print for the user. Package names and
// subcommands come from the tables above, so no quoting is needed.
function formatCommands(commands) {
  return commands.map((argv) => argv.join(' ')).join(' && ')
}

// Whether the environment opts in to installing packages as a non-root user.
// BLSCT_BUILD_ALLOW_APT is the original name and is kept for compatibility.
function installAllowed(env) {
  return (
    env.BLSCT_BUILD_ALLOW_PKG_INSTALL === '1' ||
    env.BLSCT_BUILD_ALLOW_APT === '1'
  )
}

// ============================================================================
// Side effects
// ============================================================================

// Whether `file` is a regular file the current user can execute.
function isExecutableFile(file) {
  try {
    if (!fs.statSync(file).isFile()) return false
    fs.accessSync(file, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

// Whether an executable called `name` is on PATH (or exists, for a name with
// a directory part). Walks PATH instead of running a shell, so `name` is never
// interpreted. Empty PATH entries are skipped, not read as the current
// directory.
function hasCommandOnPath(name, envPath = process.env.PATH) {
  if (name.includes('/')) return isExecutableFile(name)
  return (envPath || '')
    .split(path.delimiter)
    .some((dir) => dir !== '' && isExecutableFile(path.join(dir, name)))
}

// Whether there is a controlling terminal sudo could ask for a password on.
// It prompts on /dev/tty, so this works under npm, which hides script output
// but leaves the terminal attached.
function hasTerminal() {
  try {
    fs.closeSync(fs.openSync('/dev/tty', 'r'))
    return true
  } catch {
    return false
  }
}

function readOsRelease() {
  for (const file of ['/etc/os-release', '/usr/lib/os-release']) {
    try {
      return parseOsRelease(fs.readFileSync(file, 'utf8'))
    } catch {
      // try the next location
    }
  }
  return parseOsRelease('')
}

function runCommand(argv) {
  return spawnSync(argv[0], argv.slice(1), { stdio: 'inherit' }).status === 0
}

// Makes sure every tool in `tools` is available, installing what is missing
// when allowed. `purpose` names what the tools are for, in messages. Returns
// true when all of them are present afterwards; on false the reason has been
// printed. Nothing touches a package manager when every tool is present.
function ensureTools(tools, purpose, overrides = {}) {
  const {
    env = process.env,
    root = typeof process.getuid === 'function' && process.getuid() === 0,
    hasCommand = (name) => hasCommandOnPath(name, env.PATH),
    osRelease = readOsRelease(),
    run = runCommand,
    terminal = hasTerminal,
    log = console.log,
    logError = console.error,
  } = overrides

  const missing = findMissingTools(tools, hasCommand)
  if (missing.length === 0) {
    log('[navio-blsct] All required build tools are present.')
    return true
  }

  const names = missing.map(describeTool).join(', ')
  const manager = detectPackageManager({ osRelease, hasCommand })

  // A tool named through CC / CXX that is missing: no package is known to
  // provide it, so nothing is installed at all (one predictable outcome); the
  // message names it and what to run for the other missing tools.
  const fromEnv = missing.filter((tool) => tool.envVars)
  if (fromEnv.length > 0) {
    const envVars = [...new Set(fromEnv.flatMap((tool) => tool.envVars))]
    const vars = envVars.join(' and ')
    const others = missing.filter((tool) => !tool.envVars)
    let othersHint = ''
    if (others.length > 0) {
      const list = others.map(describeTool).join(', ')
      othersHint = manager
        ? `\nThe other missing tools (${list}) can be installed with:\n  ` +
          formatCommands(buildInstallCommands(manager, packagesFor(manager, others), { root })) +
          '\n'
        : `\nThe other missing tools are: ${list}\n`
    }
    const verb = envVars.length > 1 ? 'name' : 'names'
    logError(
      `[navio-blsct] Missing build tools for ${purpose}: ${names}\n` +
      `${vars} ${verb} a command that is not on PATH, ` +
      `and no package is known to provide it.\n` +
      `Install it, or unset ${vars} to use the default.\n` +
      othersHint
    )
    return false
  }

  if (!manager) {
    logError(
      `[navio-blsct] Missing build tools for ${purpose}: ${names}\n` +
      `No supported package manager (apt, dnf, yum, pacman, zypper, apk) was found.\n` +
      `Install these tools with your system's package manager and re-run.\n`
    )
    return false
  }

  const packages = packagesFor(manager, missing)
  // What a person types. What runs here uses `sudo -n` when there is no
  // terminal for sudo to prompt on.
  const manualCommand = formatCommands(buildInstallCommands(manager, packages, { root }))
  const sudoNoPrompt = !root && !terminal()
  const commands = buildInstallCommands(manager, packages, { root, sudoNoPrompt })

  if (!root && !hasCommand('sudo')) {
    logError(
      `[navio-blsct] Missing build tools for ${purpose}: ${names}\n` +
      `sudo is not available, so they cannot be installed from here.\n\n` +
      `Run the build as root, or install them manually:\n` +
      `  ${formatCommands(buildInstallCommands(manager, packages, { root: true }))}\n`
    )
    return false
  }

  if (!root && !installAllowed(env)) {
    logError(
      `[navio-blsct] Missing build tools for ${purpose}: ${names}\n` +
      `This build script will not install packages automatically without privileges.\n\n` +
      `Install them manually, e.g.:\n  ${manualCommand}\n\n` +
      `Or re-run with:\n  BLSCT_BUILD_ALLOW_PKG_INSTALL=1 npm install\n`
    )
    return false
  }

  log(
    `[navio-blsct] Installing missing build tools (${names}) via ${manager}: ` +
    packages.join(', ')
  )
  for (const argv of commands) {
    if (!run(argv)) {
      logError(
        `[navio-blsct] Command failed: ${argv.join(' ')}\n` +
        `Run it by hand to see why (sudo may need a password):\n  ${manualCommand}\n`
      )
      return false
    }
  }

  const stillMissing = findMissingTools(tools, hasCommand)
  if (stillMissing.length > 0) {
    logError(
      `[navio-blsct] Installed packages but these tools are still not on PATH: ` +
      `${stillMissing.map(describeTool).join(', ')}\n`
    )
    return false
  }
  log(`[navio-blsct] Installed missing build tools: ${names}`)
  return true
}

module.exports = {
  requiredTools,
  SWIG_TOOL,
  PACKAGES,
  parseOsRelease,
  detectPackageManager,
  findMissingTools,
  packagesFor,
  buildInstallCommands,
  formatCommands,
  installAllowed,
  hasCommandOnPath,
  ensureTools,
}
