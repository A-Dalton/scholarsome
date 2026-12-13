/**
 * Redocusaurus' theme plugin defines `process.env.DEBUG` with
 * `JSON.stringify(process.env.DEBUG)`. When DEBUG is unset, that definition is
 * `undefined`, so debug's node implementation becomes:
 *
 *   (void 0) = namespaces;
 *
 * which is invalid JavaScript and breaks Docusaurus' server bundle/SSG.
 *
 * Its `process.env` definition also produces `{}.DEBUG` at the start of a
 * statement. Remove the DEBUG key and use a parenthesized empty object instead.
 */
module.exports = function redocDebugFix() {
  return {
    name: 'redoc-debug-fix',
    configureWebpack(config) {
      if (!config.plugins) {
        return {};
      }

      for (const plugin of config.plugins) {
        if (
          plugin &&
          plugin.definitions &&
          Object.prototype.hasOwnProperty.call(plugin.definitions, 'process.env.DEBUG')
        ) {
          delete plugin.definitions['process.env.DEBUG'];
          plugin.definitions['process.env'] = '({})';
        }
      }

      // Returning the mutated config itself would make Docusaurus merge it
      // back into the original config, duplicating webpack rules and plugins.
      return {};
    },
  };
};
