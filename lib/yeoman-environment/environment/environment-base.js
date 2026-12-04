import EventEmitter from 'node:events';
import { createRequire } from 'node:module';
import { isAbsolute, join, relative, resolve } from 'node:path';
import process from 'node:process';
import { QueuedAdapter } from '@yeoman/adapter';
import { create as createMemFs } from 'mem-fs';
import createdLogger from 'debug';
import GroupedQueue from 'grouped-queue';
import { isFilePending } from 'mem-fs-editor/state';
import { filePipeline, transform } from '@yeoman/transform';
import { toNamespace } from '@yeoman/namespace';
import chalk from 'chalk';
import { ComposedStore } from "./composed-store.js";
import { Store } from "../store/index.js";
import { UNKNOWN_NAMESPACE, UNKNOWN_RESOLVED, defaultQueues } from "../constants.js";
import { resolveModulePath } from "./resolve.js";
import { commitSharedFsTask } from "./commit.js";
import { packageManagerInstallTask } from "./package-manager.js";
import { splitArgsFromString as splitArgumentsFromString } from "../util/args.js";
import { defaults, pick } from "../util/object.js";
const require = createRequire(import.meta.url);
// The yeoman-environment release this copy was taken from; generators compare it with their requirements.
const ENVIRONMENT_VERSION = '8.9.0';
const debug = createdLogger('yeoman:environment');
const getInstantiateOptions = (firstArg, generatorOptions) => {
    // First argument can be an array of string, a string, a ComposeOptions, a GeneratorOptions, old variant of ComposeOptions.
    if (Array.isArray(firstArg) || typeof firstArg === 'string') {
        return { generatorArgs: splitArgumentsFromString(firstArg), generatorOptions };
    }
    if (firstArg !== undefined) {
        if ('generatorOptions' in firstArg || 'generatorArgs' in firstArg) {
            return firstArg;
        }
        if ('options' in firstArg || 'arguments' in firstArg || 'args' in firstArg) {
            // Backward compatibility
            const { args: insideArguments, arguments: generatorArguments = insideArguments, options: generatorOptions, ...remainingOptions } = firstArg;
            return { generatorArgs: splitArgumentsFromString(generatorArguments), generatorOptions: generatorOptions ?? remainingOptions };
        }
    }
    return { generatorOptions };
};
const getComposeOptions = (...varargs) => {
    if (varargs.filter(Boolean).length === 0)
        return {};
    const [arguments_, options, composeOptions] = varargs;
    if (typeof arguments_ === 'boolean') {
        return { schedule: arguments_ };
    }
    let generatorArguments;
    let generatorOptions;
    if (arguments_ !== undefined) {
        if (Array.isArray(arguments_)) {
            generatorArguments = arguments_;
        }
        else if (typeof arguments_ === 'string') {
            generatorArguments = splitArgumentsFromString(String(arguments_));
        }
        else if (typeof arguments_ === 'object') {
            if ('generatorOptions' in arguments_ || 'generatorArgs' in arguments_ || 'schedule' in arguments_) {
                return arguments_;
            }
            generatorOptions = arguments_;
        }
    }
    if (typeof options === 'boolean') {
        return { generatorArgs: generatorArguments, generatorOptions, schedule: options };
    }
    generatorOptions = generatorOptions ?? options;
    if (typeof composeOptions === 'boolean') {
        return { generatorArgs: generatorArguments, generatorOptions, schedule: composeOptions };
    }
    return {};
};
/**
 * Copy and remove null and undefined values
 * @param object
 * @returns
 */
export function removePropertiesWithNullishValues(object) {
    return Object.fromEntries(Object.entries(object).filter(([_key, value]) => value !== undefined && value !== null));
}
// eslint-disable-next-line unicorn/prefer-event-target
export default class EnvironmentBase extends EventEmitter {
    cwd;
    logCwd;
    adapter;
    sharedFs;
    conflicterOptions;
    sharedOptions;
    options;
    aliases = [];
    store;
    command;
    runLoop;
    composedStore;
    experimental;
    _rootGenerator;
    compatibilityMode;
    contextStore = new Map();
    constructor(options = {}) {
        super();
        this.setMaxListeners(100);
        const { cwd = process.cwd(), logCwd = cwd, sharedFs = createMemFs(), command, sharedOptions = {}, experimental, console: adapterConsole, stdin, stderr, stdout, adapter = new QueuedAdapter({ console: adapterConsole, stdin, stdout, stderr }), store, storeOptions, ...remainingOptions } = options;
        this.options = remainingOptions;
        this.adapter = adapter;
        this.cwd = resolve(cwd);
        this.logCwd = logCwd;
        const lookupOptions = { ...remainingOptions.generatorLookupOptions, ...storeOptions };
        // A store passed is cloned: what this environment looks up or registers does not change it.
        this.store = store ? store.clone(this, lookupOptions) : new Store(this, lookupOptions);
        this.command = command;
        this.runLoop = new GroupedQueue(defaultQueues, false);
        this.composedStore = new ComposedStore({ log: this.adapter.log });
        this.sharedFs = sharedFs;
        // Each composed generator might set listeners on these shared resources. Let's make sure
        // Node won't complain about event listeners leaks.
        this.runLoop.setMaxListeners(0);
        this.sharedFs.setMaxListeners(0);
        this.sharedOptions = sharedOptions;
        // Create a default sharedData.
        this.sharedOptions.sharedData = this.sharedOptions.sharedData ?? {};
        // Pass forwardErrorToEnvironment to generators.
        this.sharedOptions.forwardErrorToEnvironment = false;
        this.experimental = experimental || process.argv.includes('--experimental');
        this.alias(/^([^:]+)$/, '$1:app');
    }
    findFeature(featureName) {
        return this.composedStore.findFeature(featureName);
    }
    async applyTransforms(transformStreams, options = {}) {
        const { streamOptions = { filter: file => isFilePending(file) }, stream = this.sharedFs.stream(streamOptions), name = 'Transforming', } = options;
        if (!Array.isArray(transformStreams)) {
            transformStreams = [transformStreams];
        }
        await this.adapter.progress(async ({ step }) => {
            await filePipeline(stream, [
                ...transformStreams,
                transform(file => {
                    step('Completed', relative(this.logCwd, file.path));
                    // eslint-disable-next-line unicorn/no-useless-undefined
                    return undefined;
                }),
            ]);
        }, { name, disabled: !(options?.log ?? true) });
    }
    bindMeta(meta) {
        return this.store.bindMeta(meta, { env: this.asEnvironment() });
    }
    getStoreMeta(namespace) {
        return this.store.getMeta(namespace, { env: this.asEnvironment() });
    }
    asEnvironment() {
        return this;
    }
    /**
     * @param   namespaceOrPath
     * @return the generator meta registered under the namespace
     */
    findMeta(namespaceOrPath) {
        // Stop the recursive search if nothing is left
        if (!namespaceOrPath) {
            return;
        }
        const parsed = toNamespace(namespaceOrPath);
        if (typeof namespaceOrPath !== 'string' || parsed) {
            const ns = parsed.namespace;
            return this.getStoreMeta(ns) ?? this.getStoreMeta(this.alias(ns));
        }
        const maybeMeta = this.getStoreMeta(namespaceOrPath) ?? this.getStoreMeta(this.alias(namespaceOrPath));
        if (maybeMeta) {
            return maybeMeta;
        }
        try {
            const resolved = resolveModulePath(namespaceOrPath);
            if (resolved) {
                return this.store.add({ resolved, namespace: this.namespace(resolved) }, undefined, { env: this.asEnvironment() });
            }
        }
        catch {
            // ignore error
        }
        return undefined;
    }
    /**
     * Get a single generator from the registered list of generators. The lookup is
     * based on generator's namespace, "walking up" the namespaces until a matching
     * is found. Eg. if an `angular:common` namespace is registered, and we try to
     * get `angular:common:all` then we get `angular:common` as a fallback (unless
     * an `angular:common:all` generator is registered).
     *
     * @param   namespaceOrPath
     * @return the generator registered under the namespace
     */
    get(namespaceOrPath) {
        return this.findMeta(namespaceOrPath)?.importGenerator();
    }
    create(namespaceOrPath, ...arguments_) {
        const namespace = typeof namespaceOrPath === 'string' ? toNamespace(namespaceOrPath) : undefined;
        const meta = typeof namespaceOrPath === 'string' ? this.findMeta(namespaceOrPath) : undefined;
        const checkGenerator = (Generator) => {
            const generatorNamespace = meta?.namespace ?? Generator?.namespace;
            if (namespace && generatorNamespace && generatorNamespace !== namespace.namespace && generatorNamespace !== UNKNOWN_NAMESPACE) {
                // Update namespace object in case of aliased namespace.
                try {
                    namespace.namespace = generatorNamespace;
                }
                catch {
                    // Invalid namespace can be aliased to a valid one.
                }
            }
            if (typeof Generator !== 'function') {
                throw new TypeError(`${chalk.red(`You don't seem to have a generator with the name “${namespace?.generatorHint}” installed.`)}\n` +
                    `But help is on the way:\n\n` +
                    `You can see available generators via ${chalk.yellow('npm search yeoman-generator')} or via ${chalk.yellow('http://yeoman.io/generators/')}. \n` +
                    `Install them with ${chalk.yellow(`npm install ${namespace?.generatorHint}`)}.\n\n` +
                    `To see all your installed generators run ${chalk.yellow('yo --generators')}. ` +
                    `Adding the ${chalk.yellow('--help')} option will also show subgenerators. \n\n` +
                    `If ${chalk.yellow('yo')} cannot find the generator, run ${chalk.yellow('yo doctor')} to troubleshoot your system.`);
            }
            return Generator;
        };
        const instantiate = (Generator) => {
            const checked = checkGenerator(Generator);
            if (!namespace) {
                return meta
                    ? this.instantiate(checked, { ...getInstantiateOptions(...arguments_), meta })
                    : this.instantiate(checked, ...arguments_);
            }
            // Read after checkGenerator, which updates the namespace to the one of an aliased generator.
            return this.instantiate(checked, {
                ...getInstantiateOptions(...arguments_),
                namespaceId: namespace.complete,
                ...(meta && { meta }),
            });
        };
        if (typeof namespaceOrPath === 'string') {
            const constructor = meta?.importGenerator();
            if (namespace && !constructor) {
                // Await this.lookupLocalNamespaces(namespace);
                // constructor = await this.get(namespace);
            }
            if (constructor && 'then' in constructor) {
                return constructor.then(g => instantiate(g));
            }
            return instantiate(constructor);
        }
        else {
            return instantiate(namespaceOrPath);
        }
    }
    instantiate(constructor, ...arguments_) {
        const composeOptions = arguments_.length > 0 ? getInstantiateOptions(...arguments_) : {};
        const { meta: foundMeta, namespaceId } = composeOptions;
        const namespace = foundMeta?.namespace ?? composeOptions.namespace ?? constructor.namespace ?? UNKNOWN_NAMESPACE;
        const resolved = foundMeta?.resolved ?? composeOptions.resolved ?? constructor.resolved ?? UNKNOWN_RESOLVED;
        // The meta of the store may be shared: the generator gets the one bound to this environment.
        const _meta = this.bindMeta(foundMeta ?? constructor._meta);
        const environmentOptions = { env: this, resolved, namespace, _meta, ...(namespaceId && { namespaceId }) };
        const generator = new constructor(composeOptions.generatorArgs ?? [], {
            ...this.sharedOptions,
            ...composeOptions.generatorOptions,
            ...environmentOptions,
        });
        generator._meta ??= _meta;
        generator._environmentOptions = {
            ...this.options,
            ...this.sharedOptions,
            ...environmentOptions,
        };
        if (!composeOptions.generatorOptions?.help && generator._postConstruct) {
            return Promise.resolve(generator._postConstruct()).then(() => generator);
        }
        return generator;
    }
    async composeWith(generator, ...arguments_) {
        const options = getComposeOptions(...arguments_);
        const { schedule: passedSchedule = true, ...instantiateOptions } = options;
        const generatorInstance = await this.create(generator, instantiateOptions);
        // Convert to function to keep type compatibility with old @yeoman/types where schedule is boolean only
        const schedule = typeof passedSchedule === 'function' ? passedSchedule : () => passedSchedule;
        return this.queueGenerator(generatorInstance, { schedule: schedule(generatorInstance) });
    }
    /**
     * Given a String `filepath`, tries to figure out the relative namespace.
     *
     * ### Examples:
     *
     *     this.namespace('backbone/all/index.js');
     *     // => backbone:all
     *
     *     this.namespace('generator-backbone/model');
     *     // => backbone:model
     *
     *     this.namespace('backbone.js');
     *     // => backbone
     *
     *     this.namespace('generator-mocha/backbone/model/index.js');
     *     // => mocha:backbone:model
     *
     * @param {String} filepath
     * @param {Array} lookups paths
     */
    namespace(filepath, lookups) {
        return this.store.namespace(filepath, lookups);
    }
    /**
     * @deprecated Use the lookups of the store.
     */
    get lookups() {
        return this.store.lookups;
    }
    getVersion(packageName) {
        if (packageName && packageName !== 'yeoman-environment') {
            try {
                return require(`${packageName}/package.json`).version;
            }
            catch {
                return undefined;
            }
        }
        return ENVIRONMENT_VERSION;
    }
    /**
     * Queue generator run (queue itself tasks).
     *
     * @param {Generator} generator Generator instance
     * @param {boolean} [schedule=false] Whether to schedule the generator run.
     * @return {Generator} The generator or singleton instance.
     */
    async queueGenerator(generator, queueOptions) {
        const schedule = typeof queueOptions === 'boolean' ? queueOptions : (queueOptions?.schedule ?? false);
        const { added, identifier, generator: composedGenerator } = this.composedStore.addGenerator(generator);
        if (!added) {
            debug(`Using existing generator for namespace ${identifier}`);
            return composedGenerator;
        }
        this.emit('compose', identifier, generator);
        this.emit(`compose:${identifier}`, generator);
        const runGenerator = async () => {
            if (generator.queueTasks) {
                // Generator > 5
                this.once('run', () => generator.emit('run'));
                this.once('end', () => generator.emit('end'));
                await generator.queueTasks();
                return;
            }
            // Backward compatibility
            const oldGenerator = generator;
            if (!oldGenerator.options.forwardErrorToEnvironment) {
                oldGenerator.on('error', (error) => this.adapter.abort(error));
            }
            oldGenerator.promise = oldGenerator.run();
        };
        if (schedule) {
            this.queueTask('environment:run', async () => runGenerator());
        }
        else {
            await runGenerator();
        }
        return generator;
    }
    /**
     * Get the first generator that was queued to run in this environment.
     *
     * @return {Generator} generator queued to run in this environment.
     */
    rootGenerator() {
        return this._rootGenerator;
    }
    async runGenerator(generator) {
        generator = await this.queueGenerator(generator);
        this.compatibilityMode = generator.queueTasks ? false : 'v4';
        this._rootGenerator = this._rootGenerator ?? generator;
        return this.start(generator.options);
    }
    register(pathOrStub, meta, ...arguments_) {
        if (typeof pathOrStub === 'string') {
            if (typeof meta === 'object') {
                return this.registerGeneratorPath(pathOrStub, meta.namespace, meta.packagePath);
            }
            // Backward compatibility
            return this.registerGeneratorPath(pathOrStub, meta, ...arguments_);
        }
        if (pathOrStub) {
            if (typeof meta === 'object') {
                return this.registerStub(pathOrStub, meta.namespace, meta.resolved, meta.packagePath);
            }
            // Backward compatibility
            return this.registerStub(pathOrStub, meta, ...arguments_);
        }
        throw new TypeError('You must provide a generator name to register.');
    }
    /**
     * Queue tasks
     * @param {string} priority
     * @param {(...args: any[]) => void | Promise<void>} task
     * @param {{ once?: string, startQueue?: boolean }} [options]
     */
    queueTask(priority, task, options) {
        this.runLoop.add(priority, async (done, stop) => {
            try {
                await task();
                done();
            }
            catch (error) {
                stop(error);
            }
        }, {
            once: options?.once,
            run: options?.startQueue ?? false,
        });
    }
    /**
     * Add priority
     * @param {string} priority
     * @param {string} [before]
     */
    addPriority(priority, before) {
        if (this.runLoop.queueNames.includes(priority)) {
            return;
        }
        this.runLoop.addSubQueue(priority, before);
    }
    /**
     * Search for generators and their sub generators.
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
     */
    async lookup(options) {
        return this.store.lookupSync({ ...options, env: this.asEnvironment() });
    }
    /**
     * Verify if a package namespace already have been registered.
     *
     * @param  packageNS - namespace of the package.
     * @return true if any generator of the package has been registered
     */
    isPackageRegistered(packageNamespace) {
        const registeredPackages = this.getRegisteredPackages();
        return registeredPackages.includes(packageNamespace) || registeredPackages.includes(this.alias(packageNamespace).split(':', 2)[0]);
    }
    /**
     * Get all registered packages namespaces.
     *
     * @return array of namespaces.
     */
    getRegisteredPackages() {
        return this.store.getPackagesNS();
    }
    /**
     * Returns stored generators meta
     * @param namespace
     */
    getGeneratorMeta(namespace) {
        const meta = this.store.getMeta(namespace) ?? this.store.getMeta(this.alias(namespace));
        if (!meta) {
            return;
        }
        // A copy with the functions bound to this environment, the bound meta itself delegates to the meta of the store.
        const boundMeta = this.bindMeta(meta);
        return {
            ...meta,
            importGenerator: boundMeta.importGenerator,
            instantiate: boundMeta.instantiate,
            instantiateHelp: boundMeta.instantiateHelp,
        };
    }
    alias(match, value) {
        if (match && value) {
            // pos-cli only registers RegExp aliases; never build a pattern from a string.
            if (!(match instanceof RegExp)) {
                throw new TypeError('alias match must be a RegExp');
            }
            this.aliases.push({ match, value });
            return this;
        }
        if (typeof match !== 'string') {
            throw new TypeError('string is required');
        }
        const aliases = [...this.aliases].toReversed();
        return aliases.reduce((resolved, alias) => {
            if (!alias.match.test(resolved)) {
                return resolved;
            }
            return resolved.replace(alias.match, alias.value);
        }, match);
    }
    /**
     * Watch for package.json and queue package manager install task.
     */
    watchForPackageManagerInstall({ cwd, queueTask, installTask, } = {}) {
        if (cwd && !installTask) {
            throw new Error(`installTask is required when using a custom cwd`);
        }
        const npmCwd = cwd ?? this.cwd;
        const queueInstallTask = () => {
            this.queueTask('install', async () => {
                if (this.compatibilityMode === 'v4') {
                    debug('Running in generator < 5 compatibility. Package manager install is done by the generator.');
                    return;
                }
                const { adapter, sharedFs: memFs } = this;
                const { skipInstall, nodePackageManager } = this.options;
                await packageManagerInstallTask({
                    adapter,
                    memFs,
                    packageJsonLocation: npmCwd,
                    skipInstall,
                    nodePackageManager,
                    customInstallTask: installTask ?? this.composedStore.customInstallTask,
                });
            }, { once: `package manager install ${npmCwd}` });
        };
        this.sharedFs.on('change', file => {
            if (file === join(npmCwd, 'package.json')) {
                queueInstallTask();
            }
        });
        if (queueTask) {
            queueInstallTask();
        }
    }
    /**
     * Start Environment queue
     * @param {Object} options - Conflicter options.
     */
    async start(options) {
        return new Promise((resolve, reject) => {
            if (this.adapter.signal?.aborted) {
                return reject(this.adapter.signal.reason);
            }
            Object.assign(this.options, removePropertiesWithNullishValues(pick(options, ['skipInstall', 'nodePackageManager'])));
            this.logCwd = options.logCwd ?? this.logCwd;
            const conflicterOptionsProperties = ['force', 'bail', 'ignoreWhitespace', 'dryRun', 'skipYoResolve'];
            this.conflicterOptions = defaults({}, pick(this.options, conflicterOptionsProperties), pick(options, conflicterOptionsProperties));
            this.conflicterOptions.cwd = this.logCwd;
            this.queueCommit();
            this.queueTask('install', () => {
                // Postpone watchForPackageManagerInstall to install priority since env's cwd can be changed by generators
                this.watchForPackageManagerInstall({ queueTask: true });
            });
            /*
             * Listen to errors and reject if emmited.
             * Some cases the generator relied at the behavior that the running process
             * would be killed if an error is thrown to environment.
             * Make sure to not rely on that behavior.
             */
            let errorEmitted = false;
            this.on('error', error => {
                errorEmitted = true;
                this.adapter.abort(error);
            });
            this.once('end', async () => {
                await this.adapter.onIdle?.();
                resolve();
            });
            /*
             * For backward compatibility
             */
            this.on('generator:reject', error => this.adapter.abort(error));
            /*
             * For backward compatibility
             */
            this.on('generator:resolve', () => {
                this.emit('end');
            });
            this.runLoop.on('error', (error) => this.adapter.abort(error));
            this.runLoop.on('paused', () => {
                this.emit('paused');
            });
            /* If runLoop has ended, the environment has ended too. */
            this.runLoop.once('end', () => {
                this.emit('end');
            });
            this.adapter.signal?.addEventListener('abort', async () => {
                const reason = this.adapter.signal.reason;
                if (!errorEmitted) {
                    this.emit('error', reason);
                }
                this.runLoop.pause();
                await this.adapter.onIdle?.();
                reject(reason);
            });
            this.emit('run');
            this.runLoop.start();
        });
    }
    /**
     * Queue environment's commit task.
     */
    queueCommit() {
        const queueCommit = () => {
            debug('Queueing conflicts task');
            this.queueTask('environment:conflicts', async () => {
                debug('Adding queueCommit listener');
                // Conflicter can change files add listener before commit task.
                const changedFileHandler = (filePath) => {
                    const file = this.sharedFs.get(filePath);
                    if (isFilePending(file)) {
                        queueCommit();
                        this.sharedFs.removeListener('change', changedFileHandler);
                    }
                };
                this.sharedFs.on('change', changedFileHandler);
                debug('Running conflicts');
                const { customCommitTask = async () => commitSharedFsTask(this) } = this.composedStore;
                if (typeof customCommitTask === 'function') {
                    await customCommitTask();
                }
                else {
                    debug('Ignoring commit, custom commit was provided');
                }
            }, {
                once: 'write memory fs to disk',
            });
        };
        queueCommit();
    }
    /**
     * Registers a specific `generator` to this environment. This generator is stored under
     * provided namespace, or a default namespace format if none if available.
     *
     * @param   name      - Filepath to the a generator or a npm package name
     * @param   namespace - Namespace under which register the generator (optional)
     * @param   packagePath - PackagePath to the generator npm package (optional)
     * @return  environment - This environment
     */
    registerGeneratorPath(generatorPath, namespace, packagePath) {
        if (typeof generatorPath !== 'string') {
            throw new TypeError('You must provide a generator name to register.');
        }
        if (!isAbsolute(generatorPath)) {
            throw new Error(`An absolute path is required to register`);
        }
        namespace = namespace ?? this.namespace(generatorPath);
        if (!namespace) {
            throw new Error('Unable to determine namespace.');
        }
        // Generator is already registered and matches the current namespace.
        const generatorMeta = this.store.getMeta(namespace);
        if (generatorMeta && generatorMeta.resolved === generatorPath) {
            return this.bindMeta(generatorMeta);
        }
        const meta = this.store.add({ namespace, resolved: generatorPath, packagePath }, undefined, { env: this.asEnvironment() });
        debug('Registered %s (%s) on package %s (%s)', namespace, generatorPath, meta.packageNamespace, packagePath);
        return meta;
    }
    /**
     * Register a stubbed generator to this environment. This method allow to register raw
     * functions under the provided namespace. `registerStub` will enforce the function passed
     * to extend the Base generator automatically.
     *
     * @param  Generator  - A Generator constructor or a simple function
     * @param  namespace  - Namespace under which register the generator
     * @param  resolved - The file path to the generator
     * @param  packagePath - The generator's package path
     */
    registerStub(Generator, namespace, resolved = UNKNOWN_RESOLVED, packagePath) {
        if (typeof Generator !== 'function' && typeof Generator.createGenerator !== 'function') {
            throw new TypeError('You must provide a stub function to register.');
        }
        if (typeof namespace !== 'string') {
            throw new TypeError('You must provide a namespace to register.');
        }
        const meta = this.store.add({ namespace, resolved, packagePath }, Generator, { env: this.asEnvironment() });
        debug('Registered %s (%s) on package (%s)', namespace, resolved, packagePath);
        return meta;
    }
    /**
     * @experimental
     * Get a map to store shared data, usually a generator root path to share a map by path.
     */
    getContextMap(key, factory = () => new Map()) {
        if (this.contextStore.has(key)) {
            return this.contextStore.get(key);
        }
        const context = factory();
        this.contextStore.set(key, context);
        return context;
    }
}
