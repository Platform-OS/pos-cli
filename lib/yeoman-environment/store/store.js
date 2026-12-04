var __rewriteRelativeImportExtension = (this && this.__rewriteRelativeImportExtension) || function (path, preserveJsx) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
        return path.replace(/\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i, function (m, tsx, d, ext, cm) {
            return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : (d + ext + "." + cm.toLowerCase() + "js");
        });
    }
    return path;
};
import { pathToFileURL } from 'node:url';
import { basename, dirname, extname, join, relative } from 'node:path';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { namespaceFromPackageName, toNamespace } from '@yeoman/namespace';
import createDebug from 'debug';
import { lookupGeneratorsSync } from "./lookup.js";
import { asNamespace, defaultLookups } from "./namespace.js";
const debug = createDebug('yeoman:environment:store');
const require = createRequire(import.meta.url);
const isInNodeModules = (packagePath) => packagePath.split(/[/\\]/).includes('node_modules');
// The operations of a meta, kept on the meta itself: the meta of a clone has the operations of the meta it was cloned from.
const operationsKey = Symbol('operations');
const setOperations = (meta, operations) => Object.defineProperty(meta, operationsKey, { value: operations });
const getOperations = (meta) => meta[operationsKey];
/** The functions loading the modules next to a generator module, with its extension. */
const createSiblingFunctions = (resolved) => {
    if (typeof resolved !== 'string' || !extname(resolved)) {
        return {};
    }
    const folder = dirname(resolved);
    const extension = extname(resolved);
    const siblingPath = (name) => {
        const filePath = join(folder, `${name}${extension}`);
        return existsSync(filePath) ? filePath : undefined;
    };
    const requireSibling = (name) => {
        const filePath = siblingPath(name);
        return filePath ? require(filePath) : undefined;
    };
    const importSibling = async (name) => {
        const filePath = siblingPath(name);
        if (!filePath) {
            return undefined;
        }
        try {
            return require(filePath);
        }
        catch (error) {
            if (error.code === 'ERR_REQUIRE_ESM' || error.code === 'ERR_REQUIRE_ASYNC_MODULE') {
                return import(__rewriteRelativeImportExtension(pathToFileURL(filePath).href));
            }
            throw error;
        }
    };
    return { requireSibling, importSibling };
};
/** The namespace of a generator package, like `@scope/foo` for `@scope/generator-foo`, undefined for another name. */
const namespaceOfPackage = (packageName) => {
    try {
        return namespaceFromPackageName(packageName).namespace;
    }
    catch {
        return undefined;
    }
};
/**
 * The Generator store
 * This is used to store generator (npm packages) reference and instantiate them when
 * requested.
 *
 * A store does not need an environment: generators are looked up and registered on their own, and the environment
 * that imports or instantiates one is passed at that time. The same store can then serve several environments: the
 * methods returning metas take `{ env }` and return metas bound to it.
 *
 * @experimental The Store API is not stable yet and may change in a minor release.
 */
export default class Store {
    _meta = {};
    // Cache parsed package.json by packagePath
    _packagesJson = new Map();
    // Store packages paths by ns
    _packagesPaths = {};
    // Store packages ns
    _packagesNS = [];
    // Metas bound to an environment, by the meta of the store.
    _boundMetas = new WeakMap();
    /** The environment used when none is passed to `importGenerator` or `instantiate`. */
    environment;
    /** Options passed to every lookup, so consecutive lookups share the same configuration. */
    lookupOptions;
    constructor(environment, lookupOptions = {}) {
        this.environment = environment;
        this.lookupOptions = lookupOptions;
    }
    /** The lookups shared by the store, or the default ones. */
    get lookups() {
        return this.lookupOptions.lookups ?? defaultLookups;
    }
    /**
     * Given a String `filepath`, tries to figure out the relative namespace.
     *
     * ### Examples:
     *
     *     store.namespace('backbone/all/index.js');
     *     // => backbone:all
     *
     *     store.namespace('generator-backbone/model');
     *     // => backbone:model
     *
     *     store.namespace('backbone.js');
     *     // => backbone
     *
     *     store.namespace('generator-mocha/backbone/model/index.js');
     *     // => mocha:backbone:model
     *
     * @param filepath
     * @param lookups - The lookups of the store if omitted
     */
    namespace(filepath, lookups = this.lookups) {
        return asNamespace(filepath, { lookups, nestedGenerators: this.lookupOptions.nestedGenerators });
    }
    /**
     * A copy of the store with the same generators, packages and lookup options, whose metas default to the given
     * environment. The generators already imported are shared, what is added after cloning goes only to its store.
     * @param environment - The environment of the clone, the environment of the store if omitted
     * @param options - Lookup options of the clone, merged over the ones of the store
     */
    clone(environment = this.environment, options) {
        const store = new Store(environment, { ...this.lookupOptions, ...options });
        for (const [namespace, meta] of Object.entries(this._meta)) {
            const operations = getOperations(meta);
            store._meta[namespace] = setOperations({
                ...meta,
                ...store.createMetaFunctions(operations, () => store.environment),
                getPackageJson: () => store.getPackageJson(meta.packagePath),
            }, operations);
        }
        for (const [packageNamespace, packagePaths] of Object.entries(this._packagesPaths)) {
            store._packagesPaths[packageNamespace] = [...packagePaths];
        }
        store._packagesNS.push(...this._packagesNS);
        return store;
    }
    /**
     * Store a module under the namespace key
     * @param meta
     * @param generator - A generator module or a module path
     * @param options.env - The environment to bind the returned meta to
     */
    add(meta, Generator, { env } = {}) {
        if (typeof meta.resolved === 'string') {
            if (extname(meta.resolved)) {
                meta.resolved = join(meta.resolved);
            }
            else {
                try {
                    // Resolve if meta.resolved is a package path.
                    meta.resolved = require.resolve(meta.resolved);
                }
                catch {
                    // Import must be a file, append index.js to directories
                    meta.resolved = join(meta.resolved, 'index.js');
                }
            }
        }
        if (meta.packagePath) {
            meta.packagePath = join(meta.packagePath);
        }
        let requireModule;
        let importModule;
        if (!Generator) {
            if (!meta.resolved) {
                throw new Error(`Generator Stub or resolved path is required for ${meta.namespace}`);
            }
            requireModule = () => require(meta.resolved);
            importModule = () => {
                try {
                    return requireModule();
                }
                catch (error) {
                    if (error.code === 'ERR_REQUIRE_ESM' || error.code === 'ERR_REQUIRE_ASYNC_MODULE') {
                        return import(__rewriteRelativeImportExtension(pathToFileURL(meta.resolved).href));
                    }
                    throw error;
                }
            };
        }
        let moduleImport;
        const importGeneratorModule = () => {
            if (!importModule || Generator) {
                return undefined;
            }
            if (moduleImport) {
                return moduleImport;
            }
            const maybeModule = importModule();
            if (maybeModule.then) {
                moduleImport = maybeModule
                    .then((module_) => {
                    Generator = module_;
                })
                    .finally(() => {
                    moduleImport = undefined;
                });
                return moduleImport;
            }
            Generator = maybeModule;
            return undefined;
        };
        // eslint-disable-next-line prefer-const
        let generatorMeta;
        // A generator exported as a class is the same for every environment.
        let generatorConstructor;
        // A `createGenerator(environment)` factory builds the generator for an environment, so its result is kept by environment.
        const createdGenerators = new WeakMap();
        const getGenerator = (environment) => {
            if (generatorConstructor) {
                return generatorConstructor;
            }
            const factory = this.getFactory(Generator);
            if (typeof factory !== 'function') {
                generatorConstructor = this._getGenerator(Generator, meta, generatorMeta);
                return generatorConstructor;
            }
            if (!environment) {
                throw new Error(`An environment is required to create the generator ${meta.namespace}`);
            }
            const created = createdGenerators.get(environment);
            if (created) {
                return created;
            }
            const creating = Promise.resolve(factory(environment)).then((module_) => {
                const generator = this._getGenerator(module_, meta, generatorMeta);
                createdGenerators.set(environment, generator);
                return generator;
            });
            createdGenerators.set(environment, creating);
            return creating;
        };
        const importGenerator = (environment) => {
            const importing = importGeneratorModule();
            return importing ? importing.then(() => getGenerator(environment)) : getGenerator(environment);
        };
        const instantiate = async (arguments_ = [], options = {}, environment) => {
            if (!environment) {
                throw new Error(`An environment is required to instantiate the generator ${meta.namespace}`);
            }
            return environment.instantiate(await importGenerator(environment), {
                generatorArgs: arguments_,
                generatorOptions: options,
                meta: generatorMeta,
            });
        };
        const operations = { importGenerator, instantiate };
        const getPackageJson = () => this.getPackageJson(meta.packagePath);
        const getPackageVersion = () => this.getPackageVersion(meta.packagePath);
        const { packageNamespace } = toNamespace(meta.namespace) ?? {};
        generatorMeta = {
            ...meta,
            ...this.createMetaFunctions(operations, () => this.environment),
            ...createSiblingFunctions(meta.resolved),
            requireModule,
            importModule,
            getPackageJson,
            getPackageVersion,
            packageNamespace,
        };
        setOperations(generatorMeta, operations);
        this._meta[meta.namespace] = generatorMeta;
        if (packageNamespace) {
            this.addPackageNamespace(packageNamespace);
            if (meta.packagePath) {
                this.addPackage(packageNamespace, meta.packagePath);
            }
        }
        return this.bindMeta(generatorMeta, { env });
    }
    bindMeta(meta, { env } = {}) {
        meta = this.ownMeta(meta);
        if (!meta || !env || env === this.environment) {
            return meta;
        }
        let boundMetas = this._boundMetas.get(meta);
        if (!boundMetas) {
            boundMetas = new WeakMap();
            this._boundMetas.set(meta, boundMetas);
        }
        let boundMeta = boundMetas.get(env);
        if (!boundMeta) {
            boundMeta = Object.assign(Object.create(meta), this.bindMetaFunctions(meta, env));
            boundMetas.set(env, boundMeta);
        }
        return boundMeta;
    }
    /**
     * Search for generators and their sub generators, and add them to the store.
     *
     * A generator is a `:lookup/:name/index.js` file placed inside an npm package.
     *
     * Defaults lookups are:
     *   - ./
     *   - generators/
     *   - lib/generators/
     *
     * So this index file `node_modules/generator-dummy/lib/generators/yo/index.js` would be
     * registered as `dummy:yo` generator.
     *
     * The options are merged over the lookup options the store was created with.
     */
    lookupSync(options) {
        const { registerToScope, customizeNamespace = (ns) => ns, usePackageName, filter, env, lookups = this.lookups, ...remainingOptions } = { ...this.lookupOptions, ...options };
        const lookupOptions = { ...remainingOptions, lookups };
        const generators = [];
        const { nestedGenerators } = lookupOptions;
        lookupGeneratorsSync(lookupOptions, ({ packagePath, filePath, lookups }) => {
            let namespace;
            try {
                const packageName = usePackageName && !isInNodeModules(packagePath) ? this.getPackageJson(packagePath)?.name : undefined;
                const packageNamespace = packageName ? namespaceOfPackage(packageName) : undefined;
                let foundNamespace;
                if (packageNamespace) {
                    // The namespace of the package, then the generator from its path in the package.
                    const generatorPath = join('generator-package', relative(packagePath, filePath));
                    foundNamespace = `${packageNamespace}${asNamespace(generatorPath, { lookups, nestedGenerators }).slice('package'.length)}`;
                }
                else if (packageName) {
                    foundNamespace = asNamespace(join(packageName, relative(packagePath, filePath)), { lookups, nestedGenerators });
                }
                else {
                    let repositoryPath = join(packagePath, '..');
                    if (basename(repositoryPath).startsWith('@')) {
                        // Scoped package
                        repositoryPath = join(repositoryPath, '..');
                    }
                    foundNamespace = asNamespace(relative(repositoryPath, filePath), { lookups, nestedGenerators });
                }
                namespace = customizeNamespace(foundNamespace);
                const resolved = realpathSync(filePath);
                if (!namespace) {
                    namespace = customizeNamespace(asNamespace(resolved, { lookups, nestedGenerators }));
                }
                namespace = namespace;
                if (registerToScope && !namespace.startsWith('@')) {
                    namespace = `@${registerToScope}/${namespace}`;
                }
                if (filter && !filter({ namespace, filePath, packagePath })) {
                    return false;
                }
                const meta = this.add({ namespace, packagePath, resolved });
                if (meta) {
                    const boundFunctions = env && env !== this.environment ? this.bindMetaFunctions(meta, env) : {};
                    generators.push({ ...meta, ...boundFunctions, filePath, packagePath, registered: true });
                    return Boolean(lookupOptions.singleResult);
                }
            }
            catch (error) {
                console.error('Unable to register %s (Error: %s)', filePath, error);
            }
            generators.push({ resolved: filePath, namespace: namespace, filePath, packagePath, registered: false });
            return false;
        });
        return generators;
    }
    /**
     * Get the module registered under the given namespace
     * @param  {String} namespace
     * @param  options.env - The environment to import the generator in
     * @return {Module}
     */
    async get(namespace, options) {
        return this.getMeta(namespace)?.importGenerator(options);
    }
    /**
     * Get the meta registered under the given namespace
     * @param  {String} namespace
     * @param  options.env - The environment to bind the meta to
     */
    getMeta(namespace, options) {
        return this.bindMeta(this._meta[namespace], options);
    }
    /**
     * Returns the list of registered namespace.
     * @return {Array} Namespaces array
     */
    namespaces() {
        return Object.keys(this._meta);
    }
    /**
     * Get the stored generators meta data
     * @param  options.env - The environment to bind the metas to
     * @return {Object} Generators metadata
     */
    getGeneratorsMeta(options) {
        const env = options?.env;
        if (!env || env === this.environment) {
            return this._meta;
        }
        // Bound as they are read. It is a view of the record of the store, as the record itself is what is returned
        // otherwise: what is set goes to the store.
        return new Proxy(this._meta, {
            get: (target, property, receiver) => {
                const meta = Reflect.get(target, property, receiver);
                return typeof property === 'string' && meta ? this.bindMeta(meta, { env }) : meta;
            },
        });
    }
    /**
     * Store a package under the namespace key
     * @param {String}     packageNS - The key under which the generator can be retrieved
     * @param {String}   packagePath - The package path
     */
    addPackage(packageNS, packagePath) {
        if (this._packagesPaths[packageNS]) {
            // Yo environment allows overriding, so the last added has preference.
            if (this._packagesPaths[packageNS][0] !== packagePath) {
                const packagePaths = this._packagesPaths[packageNS];
                debug('Overriding a package with namespace %s and path %s, with path %s', packageNS, this._packagesPaths[packageNS][0], packagePath);
                // Remove old packagePath
                const index = packagePaths.indexOf(packagePath);
                if (index !== -1) {
                    packagePaths.splice(index, 1);
                }
                packagePaths.splice(0, 0, packagePath);
            }
        }
        else {
            this._packagesPaths[packageNS] = [packagePath];
        }
    }
    /**
     * Get the stored packages namespaces with paths.
     * @return {Object} Stored packages namespaces with paths.
     */
    getPackagesPaths() {
        return this._packagesPaths;
    }
    /**
     * Store a package ns
     * @param {String} packageNS - The key under which the generator can be retrieved
     */
    addPackageNamespace(packageNS) {
        if (!this._packagesNS.includes(packageNS)) {
            this._packagesNS.push(packageNS);
        }
    }
    /**
     * Get the stored packages namespaces.
     * @return {Array} Stored packages namespaces.
     */
    getPackagesNS() {
        return this._packagesNS;
    }
    /**
     * The meta of the package of a namespace: of a package, at its last added path (see `addPackage`), or of a
     * generator, at its packagePath. A package keeps its paths when its generators are replaced, like by mocked ones.
     * @param namespace - namespace of a package or of a generator
     */
    getPackageMeta(namespace) {
        let packageNamespace;
        let packagePath;
        if (namespace.includes(':')) {
            ({ packageNamespace, packagePath } = this._meta[namespace] ?? {});
        }
        else {
            packageNamespace = namespace;
            packagePath = this._packagesPaths[namespace]?.[0];
        }
        if (!packageNamespace || !packagePath) {
            return undefined;
        }
        return {
            packageNamespace,
            packagePath,
            getPackageJson: () => this.getPackageJson(packagePath),
            getPackageVersion: () => this.getPackageVersion(packagePath),
        };
    }
    /**
     * `yeoman.meta.packageVersion` of the package.json of packagePath, or its `version`.
     */
    getPackageVersion(packagePath) {
        const packageJson = this.getPackageJson(packagePath);
        return packageJson?.yeoman?.meta?.packageVersion ?? packageJson?.version;
    }
    /**
     * Read a package.json from packagePath. Parsed results are cached by packagePath.
     */
    getPackageJson(packagePath) {
        if (!packagePath) {
            return undefined;
        }
        if (!this._packagesJson.has(packagePath)) {
            let packageJson;
            try {
                packageJson = JSON.parse(readFileSync(join(packagePath, 'package.json'), 'utf8'));
            }
            catch {
                packageJson = undefined;
            }
            this._packagesJson.set(packagePath, packageJson);
        }
        return this._packagesJson.get(packagePath);
    }
    /**
     * The meta of the store sharing its operations with the given meta, coming from the store it was cloned from or from
     * one of its clones, or the given meta.
     */
    ownMeta(meta) {
        if (!meta) {
            return meta;
        }
        const own = this._meta[meta.namespace];
        return own && own !== meta && getOperations(own) === getOperations(meta) ? own : meta;
    }
    /**
     * The functions of a meta that need an environment, defaulting to the given one.
     */
    bindMetaFunctions(meta, env) {
        return this.createMetaFunctions(getOperations(meta), () => env);
    }
    /**
     * The functions of a meta, running its operations in the environment passed as `{ env }`, or the default one.
     */
    createMetaFunctions(operations, getEnvironment) {
        return {
            importGenerator: (({ env = getEnvironment() } = {}) => operations.importGenerator(env)),
            instantiate: async (arguments_, options, { env = getEnvironment() } = {}) => operations.instantiate(arguments_, options, env),
            instantiateHelp: async ({ env = getEnvironment() } = {}) => operations.instantiate([], { help: true }, env),
        };
    }
    getFactory(module) {
        // CJS is imported in default, for backward compatibility we support a Generator exported as `module.exports = { default }`
        return module.createGenerator ?? module.default?.createGenerator ?? module.default?.default?.createGenerator;
    }
    _getGenerator(module, meta, generatorMeta) {
        const Generator = module.default?.default ?? module.default ?? module;
        if (typeof Generator !== 'function') {
            throw new TypeError("The generator doesn't provide a constructor.");
        }
        // Kept for compatibility, the environment instantiates from the meta: the class is shared by the metas of its module.
        Object.assign(Generator, meta);
        Generator._meta = generatorMeta;
        return Generator;
    }
}
