const fs = require('node:fs');
const ts = require('typescript');

// Each test file runs in its own process. Supply only the host modules it needs.
module.exports = function registerTypescript(hostModules = {}) {
  require.extensions['.ts'] = (module, filename) => {
    const load = module.require.bind(module);
    module.require = name => Object.hasOwn(hostModules, name) ? hostModules[name] : load(name);
    const source = fs.readFileSync(filename, 'utf8');
    const compilerOptions = { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 };
    module._compile(ts.transpileModule(source, { compilerOptions }).outputText, filename);
  };
};
