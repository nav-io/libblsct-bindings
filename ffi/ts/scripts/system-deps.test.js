// Run with: node --test 'ffi/ts/scripts/*.test.js'
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const assert = require('node:assert/strict')
const {
  requiredTools,
  SWIG_TOOL,
  PACKAGES,
  parseOsRelease,
  detectPackageManager,
  findMissingTools,
  packagesFor,
  buildInstallCommands,
  hasCommandOnPath,
  installAllowed,
  ensureTools,
} = require('./system-deps')

const OS_RELEASE = {
  debian: 'PRETTY_NAME="Debian GNU/Linux 12"\nID=debian\nVERSION_ID="12"\n',
  ubuntu: 'NAME="Ubuntu"\nID=ubuntu\nID_LIKE=debian\n',
  fedora: 'NAME="Fedora Linux"\nID=fedora\n',
  arch: 'NAME="Arch Linux"\nID=arch\nBUILD_ID=rolling\n',
  mint: 'NAME="Linux Mint"\nID=linuxmint\nID_LIKE="ubuntu debian"\n',
  manjaro: 'NAME="Manjaro Linux"\nID=manjaro\nID_LIKE=arch\n',
  rocky: 'ID="rocky"\nID_LIKE="rhel centos fedora"\n',
  leap: 'ID="opensuse-leap"\nID_LIKE="suse opensuse"\n',
  unknown: 'ID=plan9\n',
  // Neither ID is a known distro, only ID_LIKE says what it derives from.
  derivArch: 'ID=cachyos\nID_LIKE=arch\n',
  derivFedora: 'ID=nobara\nID_LIKE="rhel fedora"\n',
}

const withCommands = (...names) => (name) => names.includes(name)
const REQUIRED_TOOLS = requiredTools({})
const allToolCommands = REQUIRED_TOOLS.flatMap((tool) => tool.commands)

test('parseOsRelease reads ID and ID_LIKE', () => {
  assert.deepEqual(parseOsRelease(OS_RELEASE.debian), { id: 'debian', idLike: [] })
  assert.deepEqual(parseOsRelease(OS_RELEASE.ubuntu), { id: 'ubuntu', idLike: ['debian'] })
  assert.deepEqual(parseOsRelease(OS_RELEASE.fedora), { id: 'fedora', idLike: [] })
  assert.deepEqual(parseOsRelease(OS_RELEASE.arch), { id: 'arch', idLike: [] })
  assert.deepEqual(parseOsRelease(OS_RELEASE.mint), {
    id: 'linuxmint',
    idLike: ['ubuntu', 'debian'],
  })
  assert.deepEqual(parseOsRelease(OS_RELEASE.manjaro), { id: 'manjaro', idLike: ['arch'] })
  assert.deepEqual(parseOsRelease(OS_RELEASE.unknown), { id: 'plan9', idLike: [] })
  assert.deepEqual(parseOsRelease(''), { id: '', idLike: [] })
})

test('detectPackageManager follows os-release, including ID_LIKE', () => {
  const all = withCommands('apt-get', 'dnf', 'pacman', 'zypper', 'apk')
  const detect = (key) =>
    detectPackageManager({ osRelease: parseOsRelease(OS_RELEASE[key]), hasCommand: all })
  assert.equal(detect('debian'), 'apt')
  assert.equal(detect('ubuntu'), 'apt')
  assert.equal(detect('fedora'), 'dnf')
  assert.equal(detect('arch'), 'pacman')
  assert.equal(detect('manjaro'), 'pacman')
  assert.equal(detect('rocky'), 'dnf')
  assert.equal(detect('leap'), 'zypper')
  // all binaries exist, so only ID_LIKE can pick these.
  assert.equal(detect('derivArch'), 'pacman')
  assert.equal(detect('derivFedora'), 'dnf')
})

test('detectPackageManager falls back to binaries and can find nothing', () => {
  const osRelease = parseOsRelease(OS_RELEASE.unknown)
  assert.equal(detectPackageManager({ osRelease, hasCommand: withCommands('pacman') }), 'pacman')
  assert.equal(detectPackageManager({ osRelease, hasCommand: withCommands('zypper') }), 'zypper')
  assert.equal(detectPackageManager({ osRelease: null, hasCommand: withCommands('dnf') }), 'dnf')
  assert.equal(detectPackageManager({ osRelease, hasCommand: withCommands() }), null)
  // A known distro whose own manager is absent still falls back to what exists.
  assert.equal(
    detectPackageManager({
      osRelease: parseOsRelease(OS_RELEASE.arch),
      hasCommand: withCommands('dnf'),
    }),
    'dnf'
  )
})

test('detectPackageManager picks yum only when dnf is absent', () => {
  const rocky = parseOsRelease(OS_RELEASE.rocky)
  const amzn = parseOsRelease('ID=amzn\nID_LIKE="centos rhel fedora"\n')
  const unknown = parseOsRelease(OS_RELEASE.unknown)
  const detect = (osRelease, ...commands) =>
    detectPackageManager({ osRelease, hasCommand: withCommands(...commands) })
  assert.equal(detect(rocky, 'apt-get', 'dnf', 'yum'), 'dnf')
  assert.equal(detect(amzn, 'apt-get', 'yum'), 'yum')
  assert.equal(detect(unknown, 'yum'), 'yum')
})

test('every manager maps every tool to a package', () => {
  for (const manager of Object.keys(PACKAGES)) {
    assert.doesNotThrow(() => packagesFor(manager, [...REQUIRED_TOOLS, SWIG_TOOL]), manager)
  }
})

test('packagesFor maps missing tools per manager and dedupes', () => {
  assert.deepEqual(packagesFor('apt', REQUIRED_TOOLS), [
    'cmake',
    'git',
    'python3',
    'build-essential',
  ])
  assert.deepEqual(packagesFor('dnf', REQUIRED_TOOLS), [
    'cmake',
    'git',
    'python3',
    'make',
    'gcc',
    'gcc-c++',
  ])
  assert.deepEqual(packagesFor('pacman', REQUIRED_TOOLS), [
    'cmake',
    'git',
    'python',
    'make',
    'gcc',
  ])
  assert.deepEqual(packagesFor('zypper', REQUIRED_TOOLS), [
    'cmake',
    'git',
    'python3',
    'make',
    'gcc',
    'gcc-c++',
  ])
  assert.deepEqual(packagesFor('yum', REQUIRED_TOOLS), packagesFor('dnf', REQUIRED_TOOLS))
  for (const manager of Object.keys(PACKAGES)) {
    assert.deepEqual(packagesFor(manager, [SWIG_TOOL]), ['swig'])
  }
  assert.throws(() => packagesFor('brew', REQUIRED_TOOLS))
})

test('buildInstallCommands per manager as root', () => {
  const root = { root: true }
  assert.deepEqual(buildInstallCommands('apt', ['a', 'b'], root), [
    ['apt-get', 'update'],
    ['apt-get', 'install', '-y', 'a', 'b'],
  ])
  assert.deepEqual(buildInstallCommands('dnf', ['a'], root), [['dnf', 'install', '-y', 'a']])
  assert.deepEqual(buildInstallCommands('yum', ['a'], root), [['yum', 'install', '-y', 'a']])
  assert.deepEqual(buildInstallCommands('pacman', ['a'], root), [
    ['pacman', '-Syu', '--needed', '--noconfirm', 'a'],
  ])
  assert.deepEqual(buildInstallCommands('zypper', ['a'], root), [
    ['zypper', '--non-interactive', 'install', 'a'],
  ])
  assert.deepEqual(buildInstallCommands('apk', ['a'], root), [['apk', 'add', 'a']])
  assert.throws(() => buildInstallCommands('brew', ['a'], root))
})

test('buildInstallCommands prefixes sudo when not root', () => {
  assert.deepEqual(buildInstallCommands('apt', ['a'], { root: false }), [
    ['sudo', 'apt-get', 'update'],
    ['sudo', 'apt-get', 'install', '-y', 'a'],
  ])
  assert.deepEqual(buildInstallCommands('pacman', ['a'], { root: false }), [
    ['sudo', 'pacman', '-Syu', '--needed', '--noconfirm', 'a'],
  ])
})

test('buildInstallCommands uses sudo -n on request, never for root', () => {
  assert.deepEqual(buildInstallCommands('dnf', ['a'], { root: false, sudoNoPrompt: true }), [
    ['sudo', '-n', 'dnf', 'install', '-y', 'a'],
  ])
  assert.deepEqual(buildInstallCommands('dnf', ['a'], { root: true, sudoNoPrompt: true }), [
    ['dnf', 'install', '-y', 'a'],
  ])
})

test('installAllowed honours the old and the new variable', () => {
  assert.equal(installAllowed({}), false)
  assert.equal(installAllowed({ BLSCT_BUILD_ALLOW_APT: '1' }), true)
  assert.equal(installAllowed({ BLSCT_BUILD_ALLOW_PKG_INSTALL: '1' }), true)
  assert.equal(
    installAllowed({ BLSCT_BUILD_ALLOW_APT: '0', BLSCT_BUILD_ALLOW_PKG_INSTALL: 'yes' }),
    false
  )
})

test('findMissingTools reports the tools none of whose commands exist', () => {
  assert.deepEqual(findMissingTools(REQUIRED_TOOLS, withCommands(...allToolCommands)), [])
  const noCompilers = withCommands('cmake', 'git', 'python3', 'make')
  assert.deepEqual(
    findMissingTools(REQUIRED_TOOLS, noCompilers).map((t) => t.id),
    ['cc', 'c++']
  )
})

test('requiredTools defaults to cc and g++ unless CC/CXX say otherwise', () => {
  const commandsOf = (env, id) => requiredTools(env).find((t) => t.id === id).commands
  assert.deepEqual(commandsOf({}, 'c++'), ['g++'])
  assert.deepEqual(commandsOf({}, 'cc'), ['cc'])
  assert.deepEqual(commandsOf({ CXX: 'clang++ -stdlib=libc++' }, 'c++'), ['clang++'])
  assert.deepEqual(commandsOf({ CC: '/usr/bin/clang' }, 'cc'), ['/usr/bin/clang'])
  assert.deepEqual(commandsOf({ CC: '  ', CXX: '' }, 'cc'), ['cc'])
  assert.deepEqual(commandsOf({ CC: '  ', CXX: '' }, 'c++'), ['g++'])
})

test('a leading ccache or sccache wrapper is skipped when finding the compiler', () => {
  const commandsOf = (env, id) => requiredTools(env).find((t) => t.id === id).commands
  assert.deepEqual(commandsOf({ CC: 'ccache gcc' }, 'cc'), ['gcc'])
  assert.deepEqual(commandsOf({ CXX: '/usr/bin/sccache clang++ -O2' }, 'c++'), ['clang++'])
  assert.deepEqual(commandsOf({ CXX: 'ccache' }, 'c++'), ['ccache'])
})

test('a CC/CXX compiler that is missing is reported by name, never installed', () => {
  for (const manager of ['apt-get', 'pacman', 'dnf']) {
    const tools = requiredTools({ CXX: 'clang++' })
    const { result, calls } = harness({
      root: true,
      hasCommand: withCommands(manager, 'cmake', 'git', 'python3', 'make', 'cc'),
      tools,
    })
    assert.equal(result, false)
    assert.deepEqual(calls.run, [])
    assert.match(calls.err.join(''), /c\+\+ \(clang\+\+ from CXX\)/)
    assert.match(calls.err.join(''), /CXX names a command that is not on PATH/)
  assert.match(calls.err.join(''), /unset CXX/)
  }
})

test('CC=gcc CXX=g++ is a distro compiler: installed, not reported', () => {
  // A path to one counts too.
  const paths = requiredTools({ CC: '/usr/bin/gcc', CXX: '/bin/g++ -O2' })
  assert.deepEqual(paths.filter((t) => t.envVars), [])
  // A path anywhere else is some other compiler: reported, not installed.
  const elsewhere = requiredTools({ CC: '/opt/x/gcc', CXX: './g++' })
  assert.deepEqual(elsewhere.filter((t) => t.envVars).map((t) => t.id), ['cc', 'c++'])
  const rep = harness({
    root: true,
    tools: elsewhere,
    hasCommand: withCommands('apt-get', 'cmake', 'git', 'python3', 'make'),
  })
  assert.equal(rep.result, false)
  assert.deepEqual(rep.calls.run, [])
  assert.match(rep.calls.err.join(''), /cc \(\/opt\/x\/gcc from CC\)/)
  // Two variables: plural verb.
  assert.match(rep.calls.err.join(''), /CC and CXX name a command/)
  const plain = requiredTools({ CC: 'gcc', CXX: 'g++' })
  assert.deepEqual(plain.filter((t) => t.envVars), [])
  const present = ['pacman', ...allToolCommands.filter((c) => !['gcc', 'cc', 'g++'].includes(c))]
  const { result, calls } = harness({
    root: true,
    tools: plain,
    hasCommand: withCommands(...present),
    onRun: () => false,
  })
  assert.equal(result, false)
  assert.deepEqual(calls.run, [['pacman', '-Syu', '--needed', '--noconfirm', 'gcc']])
})

test('a missing ccache wrapper is reported, though the compiler after it exists', () => {
  const tools = requiredTools({ CXX: 'ccache g++' })
  assert.deepEqual(
    tools.find((t) => t.id === 'ccache'),
    { id: 'ccache', commands: ['ccache'], envVars: ['CXX'] }
  )
  const base = ['cmake', 'git', 'python3', 'make', 'cc', 'g++']
  const missing = findMissingTools(tools, withCommands(...base))
  assert.deepEqual(missing.map((t) => t.id), ['ccache'])
  assert.deepEqual(findMissingTools(tools, withCommands(...base, 'ccache')), [])
  const hasCommand = withCommands('apt-get', ...base)
  const { result, calls } = harness({ root: true, tools, hasCommand })
  assert.equal(result, false)
  assert.deepEqual(calls.run, [])
  assert.match(calls.err.join(''), /ccache \(ccache from CXX\)/)
  // One wrapper in both variables is listed once and names both.
  const both = requiredTools({ CC: 'ccache gcc', CXX: 'ccache g++' })
  assert.deepEqual(both.filter((t) => t.id === 'ccache').map((t) => t.envVars), [['CC', 'CXX']])
  // The message names each variable once.
  const shared = requiredTools({ CC: 'ccache gcc', CXX: 'ccache clang++' })
  const hasGcc = withCommands('apt-get', 'gcc', ...base)
  const r = harness({ root: true, tools: shared, hasCommand: hasGcc })
  assert.equal(r.result, false)
  const err = r.calls.err.join('')
  assert.match(err, /ccache \(ccache from CC and CXX\), c\+\+ \(clang\+\+ from CXX\)/)
  assert.match(err, /CC and CXX name a command that is not on PATH/)
  assert.match(err, /unset CC and CXX to use the default/)
})

test('a missing CC/CXX tool plus others lists the install command for the rest', () => {
  const tools = requiredTools({ CXX: 'clang++' })
  const { result, calls } = harness({
    root: true,
    tools,
    osRelease: parseOsRelease(OS_RELEASE.fedora),
    hasCommand: withCommands('dnf', 'cmake', 'python3', 'make', 'cc'),
  })
  assert.equal(result, false)
  assert.deepEqual(calls.run, [])
  const err = calls.err.join('')
  assert.match(err, /unset CXX/)
  assert.match(err, /\n {2}dnf install -y git\n/)
  // Without a package manager the rest are listed without a command.
  const none = harness({
    tools,
    osRelease: parseOsRelease(OS_RELEASE.unknown),
    hasCommand: withCommands('cmake', 'python3', 'make', 'cc'),
  })
  assert.match(none.calls.err.join(''), /other missing tools are: git\n/)
})

test('a clang-only machine lacks the C++ compiler node-gyp runs, unless CXX names it', () => {
  const clangOnly = withCommands('cmake', 'git', 'python3', 'make', 'cc', 'clang', 'clang++', 'c++')
  assert.deepEqual(findMissingTools(requiredTools({}), clangOnly).map((t) => t.id), ['c++'])
  assert.deepEqual(findMissingTools(requiredTools({ CXX: 'clang++' }), clangOnly), [])
  const noCxx = withCommands('cmake', 'git', 'python3', 'make', 'cc')
  assert.deepEqual(
    findMissingTools(requiredTools({ CXX: 'clang++' }), noCxx).map((t) => t.id),
    ['c++']
  )
})

// ensureTools with every side effect replaced.
function harness({ onRun = () => true, tools = REQUIRED_TOOLS, ...overrides }) {
  const calls = { run: [], out: [], err: [] }
  const result = ensureTools(tools, 'test', {
    env: {},
    root: false,
    osRelease: parseOsRelease(OS_RELEASE.arch),
    run: (argv) => (calls.run.push(argv), onRun(argv)),
    terminal: () => false,
    log: (m) => calls.out.push(m),
    logError: (m) => calls.err.push(m),
    ...overrides,
  })
  return { result, calls }
}

test('ensureTools needs no package manager when every tool is present', () => {
  // No package manager binary exists at all, and nothing may be run.
  const { result, calls } = harness({ hasCommand: withCommands(...allToolCommands) })
  assert.equal(result, true)
  assert.deepEqual(calls.run, [])
  assert.deepEqual(calls.err, [])
})

test('ensureTools prints the command and refuses without root or opt-in', () => {
  const { result, calls } = harness({ hasCommand: withCommands('pacman', 'sudo', 'cmake') })
  assert.equal(result, false)
  assert.deepEqual(calls.run, [])
  assert.match(calls.err.join(''), /sudo pacman -Syu --needed --noconfirm git python make gcc\n/)
  assert.match(calls.err.join(''), /BLSCT_BUILD_ALLOW_PKG_INSTALL=1/)
})

test('ensureTools lists the tools when no manager is known', () => {
  const { result, calls } = harness({
    osRelease: parseOsRelease(OS_RELEASE.unknown),
    hasCommand: withCommands('cmake'),
  })
  assert.equal(result, false)
  assert.match(calls.err.join(''), /git, python3, make, cc, c\+\+ \(g\+\+\)/)
})

test('ensureTools installs with sudo on either opt-in variable', () => {
  for (const variable of ['BLSCT_BUILD_ALLOW_APT', 'BLSCT_BUILD_ALLOW_PKG_INSTALL']) {
    const present = new Set(['apt-get', 'sudo', ...allToolCommands.filter((c) => c !== 'cmake')])
    const { result, calls } = harness({
      env: { [variable]: '1' },
      osRelease: parseOsRelease(OS_RELEASE.ubuntu),
      hasCommand: (name) => present.has(name),
      // Installing makes the tool appear.
      onRun: () => (present.add('cmake'), true),
    })
    assert.equal(result, true, variable)
    assert.deepEqual(calls.run, [
      ['sudo', '-n', 'apt-get', 'update'],
      ['sudo', '-n', 'apt-get', 'install', '-y', 'cmake'],
    ])
  }
})

test('ensureTools as root runs without sudo and needs no opt-in', () => {
  const present = new Set(['dnf', ...allToolCommands.filter((c) => c !== 'git')])
  const { result, calls } = harness({
    root: true,
    osRelease: parseOsRelease(OS_RELEASE.fedora),
    hasCommand: (name) => present.has(name),
    onRun: () => (present.add('git'), true),
  })
  assert.equal(result, true)
  assert.deepEqual(calls.run, [['dnf', 'install', '-y', 'git']])
})

test('ensureTools without sudo says to run as root, not to opt in', () => {
  const base = ['pacman', ...allToolCommands.filter((c) => c !== 'git')]
  for (const env of [{}, { BLSCT_BUILD_ALLOW_APT: '1' }]) {
    const { result, calls } = harness({ env, hasCommand: withCommands(...base) })
    assert.equal(result, false)
    assert.deepEqual(calls.run, [])
    const err = calls.err.join('')
    assert.match(err, /sudo is not available/)
    assert.match(err, /\n {2}pacman -Syu --needed --noconfirm git\n/)
    assert.doesNotMatch(err, /BLSCT_BUILD_ALLOW/)
  }
})

test('ensureTools stops at the first failing command and prints the manual command', () => {
  const present = ['apt-get', ...allToolCommands.filter((c) => c !== 'git')]
  const { result, calls } = harness({
    root: true,
    osRelease: parseOsRelease(OS_RELEASE.debian),
    hasCommand: withCommands(...present),
    onRun: () => false,
  })
  assert.equal(result, false)
  assert.deepEqual(calls.run, [['apt-get', 'update']])
  assert.match(calls.err.join(''), /Command failed: apt-get update/)
  assert.match(calls.err.join(''), /apt-get update && apt-get install -y git/)
})

test('ensureTools lets sudo prompt when a terminal is attached, and only then', () => {
  const present = ['apt-get', 'sudo', ...allToolCommands.filter((c) => c !== 'git')]
  for (const [terminal, sudo] of [
    [true, ['sudo']],
    [false, ['sudo', '-n']],
  ]) {
    const { result, calls } = harness({
      env: { BLSCT_BUILD_ALLOW_PKG_INSTALL: '1' },
      osRelease: parseOsRelease(OS_RELEASE.debian),
      hasCommand: withCommands(...present),
      terminal: () => terminal,
      onRun: () => false,
    })
    assert.equal(result, false)
    assert.deepEqual(calls.run, [[...sudo, 'apt-get', 'update']])
  }
})

test('ensureTools never probes the terminal, or uses sudo, as root', () => {
  const present = ['apt-get', ...allToolCommands.filter((c) => c !== 'git')]
  const { calls } = harness({
    root: true,
    osRelease: parseOsRelease(OS_RELEASE.debian),
    hasCommand: withCommands(...present),
    terminal: () => assert.fail('probed the terminal'),
    onRun: () => false,
  })
  assert.deepEqual(calls.run, [['apt-get', 'update']])
})

test('ensureTools prints the interactive sudo command when sudo -n fails', () => {
  const present = ['pacman', 'sudo', ...allToolCommands.filter((c) => c !== 'git')]
  const { result, calls } = harness({
    env: { BLSCT_BUILD_ALLOW_PKG_INSTALL: '1' },
    hasCommand: withCommands(...present),
    onRun: () => false,
  })
  assert.equal(result, false)
  assert.deepEqual(calls.run, [['sudo', '-n', 'pacman', '-Syu', '--needed', '--noconfirm', 'git']])
  assert.match(calls.err.join(''), /by hand[^]*\n {2}sudo pacman -Syu --needed --noconfirm git\n/)
})

test('ensureTools fails when the install leaves a tool missing', () => {
  const present = ['pacman', ...allToolCommands.filter((c) => c !== 'git')]
  const { result, calls } = harness({ root: true, hasCommand: withCommands(...present) })
  assert.equal(result, false)
  assert.match(calls.err.join(''), /still not on PATH: git/)
})

test('hasCommandOnPath wants an executable regular file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'system-deps-test-'))
  const cwd = process.cwd()
  try {
    fs.writeFileSync(path.join(dir, 'tool'), '#!/bin/sh\n', { mode: 0o755 })
    fs.writeFileSync(path.join(dir, 'plain'), 'data', { mode: 0o644 })
    fs.mkdirSync(path.join(dir, 'adir'), { mode: 0o755 })
    assert.equal(hasCommandOnPath('tool', dir), true)
    assert.equal(hasCommandOnPath('plain', dir), false)
    assert.equal(hasCommandOnPath('adir', dir), false)
    assert.equal(hasCommandOnPath('missing', dir), false)
    assert.equal(hasCommandOnPath('tool', `/nonexistent${path.delimiter}${dir}`), true)
    assert.equal(hasCommandOnPath(path.join(dir, 'tool'), ''), true)
    assert.equal(hasCommandOnPath(path.join(dir, 'adir'), ''), false)
    // An empty PATH entry must not mean the current directory.
    process.chdir(dir)
    assert.equal(hasCommandOnPath('tool', `${path.delimiter}/nonexistent`), false)
    assert.equal(hasCommandOnPath('tool', ''), false)
  } finally {
    process.chdir(cwd)
    fs.rmSync(dir, { recursive: true })
  }
})
