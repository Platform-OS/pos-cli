import { isAbsolute, join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import { requireNamespace, toNamespace } from '@yeoman/namespace';
import { findPackagesIn, getNpmPaths } from "./module-lookup.js";
import { defaultLookups, withNestedLookups } from "./namespace.js";
import Store from "./store.js";
export function lookupGenerator(namespace, options) {
    options = typeof options === 'boolean' ? { localOnly: options } : (options ?? {});
    const { packagePath: returnPackagePath, generatorPath: returnGeneratorPath, singleResult = true, ...lookupOptions } = options;
    const ns = requireNamespace(namespace);
    lookupOptions.packagePatterns = lookupOptions.packagePatterns ?? [ns.generatorHint];
    if (!lookupOptions.packagePaths) {
        // Looking the npm paths up runs the package managers, skip it when the packages are given.
        lookupOptions.npmPaths = lookupOptions.npmPaths ?? getNpmPaths({ localOnly: lookupOptions.localOnly }).toReversed();
        lookupOptions.packagePaths = findPackagesIn(lookupOptions.npmPaths, lookupOptions.packagePatterns);
    }
    // The generators are looked up by a store of their own, which keeps the ones asked for.
    const generators = new Store().lookupSync({
        filePatterns: withNestedLookups(defaultLookups, lookupOptions.nestedGenerators).map(prefix => join(prefix, '*/index.{js,ts}')),
        reverse: false,
        ...lookupOptions,
        lookups: defaultLookups,
        singleResult,
        filter: generator => generator.namespace === namespace || Boolean(returnPackagePath && toNamespace(generator.namespace)?.packageNamespace === namespace),
    });
    const paths = generators.map(({ filePath, packagePath }) => {
        // Version 2.6.0 returned pattern instead of modulePath for options.packagePath
        const returnPath = returnPackagePath ? packagePath : returnGeneratorPath ? posix.join(filePath, '../../') : filePath;
        return isAbsolute(returnPath) ? pathToFileURL(returnPath).toString() : returnPath;
    });
    return singleResult ? paths[0] : paths;
}
