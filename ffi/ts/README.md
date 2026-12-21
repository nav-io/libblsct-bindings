# Navio BLS Confidential Transaction Library

TypeScript bindings for the `libblsct` library used by the
[Navio](https://nav.io/) blockchain to construct confidential transactions based
on the BLS12-381 curve.

## Features

- **Node.js**: Native C++ bindings for maximum performance
- **Browser**: WebAssembly (WASM) module for browser compatibility

## Requirements

### Node.js

- Node.js v18 or higher
- On Linux: cmake, git, python3, make, and a C and a C++ compiler (`cc` and
  `g++`, or the commands named by `CC` and `CXX` if you set them). If `CC` or
  `CXX` names `cc`, `gcc`, `c++` or `g++` (bare, or by a path in `/usr/bin` or
  `/bin`), a missing compiler is installed like any other tool; any other
  compiler, and a `ccache` or `sccache` wrapper in front of it, is checked and
  reported when missing, never installed. Any distribution works: the installer
  checks for these commands and only touches a package manager when one is
  missing. **Running as root installs them automatically**, with apt-get, dnf,
  yum, pacman, zypper or apk, and on Arch that means a full `pacman -Syu` system
  upgrade. As a normal user it prints the install command instead, or runs it
  through `sudo` when `BLSCT_BUILD_ALLOW_PKG_INSTALL=1` is set
  (`BLSCT_BUILD_ALLOW_APT=1` is still accepted): sudo asks for its password on
  the terminal, and without a terminal it runs as `sudo -n` and fails rather
  than hang. SWIG 4.1 or later is only needed to regenerate the bundled wrapper.
- On macOS: Xcode Command Line Tools for the compiler. When Homebrew is present,
  cmake, pkg-config and git are installed with it; otherwise they are assumed to
  be installed already.
- On Windows: Visual Studio 2022 (or its Build Tools) with the "Desktop
  development with C++" workload, CMake and git. SWIG is only needed to
  regenerate the bundled wrapper.

### Browser

- Modern browser with WebAssembly support
- No native dependencies required

## Installation

```bash
npm install navio-blsct
```

The npm package includes:

- **Pre-built WASM files** for browser/WebAssembly use (no additional build
  required)
- **Source code** for Node.js native bindings (automatically built during
  installation)

For Node.js, installation includes building native C++ libraries from source
(may take a few minutes). Browser/WASM usage works immediately without any build
step.

## Usage

### Node.js

```typescript
import { Scalar, Point, BlsctChain, setChain } from 'navio-blsct';

// Set the network
setChain(BlsctChain.Mainnet);

// Generate a random scalar
const scalar = Scalar.random();
console.log('Random scalar:', scalar.toHex());

// Generate a point from the scalar
const point = Point.fromScalar(scalar);
console.log('Point:', point.toHex());
```

### Browser

For browser usage, import from the `/browser` subpath and initialize the WASM
module first. **The WASM files are pre-built and included in the npm package**,
so no additional build steps are needed:

```typescript
import {
  loadBlsctModule,
  Scalar,
  Point,
  BlsctChain,
  setChain,
} from 'navio-blsct/browser';

// Initialize WASM module (required before using any functions)
// This loads the pre-built WASM files from the package
await loadBlsctModule();

// Now use the library as normal
setChain(BlsctChain.Mainnet);

const scalar = Scalar.random();
console.log('Random scalar:', scalar.toHex());
```

### Bundler Configuration

If your bundler automatically resolves the `browser` field in `package.json`,
you may be able to use the standard import:

```typescript
import { loadBlsctModule, Scalar } from 'navio-blsct';

await loadBlsctModule();
// ...
```

## API Reference

Full API reference and usage examples are available in the
[documentation](https://nav-io.github.io/libblsct-bindings/ts/).

## Building from Source

**Note:** Building from source is only needed for development or if you want to
modify the library. Users installing from npm get pre-built WASM files and don't
need to build them.

### Node.js (Native)

```bash
cd ffi/ts
npm install
```

### Browser (WASM)

**Pre-built WASM files are included in the npm package** for browser usage.
Building from source is only needed if you're developing or modifying the
library.

To build WASM files from source,
[Emscripten](https://emscripten.org/docs/getting_started/downloads.html) must be
installed and activated:

```bash
cd ffi/ts
npm install --ignore-scripts
npm run build:wasm
npm run build:browser
```

The WASM build process:

1. Clones the navio-core repository (if not already present)
2. Compiles the C++ source files to WebAssembly using Emscripten
3. Outputs `blsct.js` and `blsct.wasm` to the `wasm/` directory
4. These files are included when publishing to npm but are gitignored during
   development

## License

MIT
