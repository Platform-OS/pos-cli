import { resolve } from 'node:path';
import { requireNamespace, toNamespace } from '@yeoman/namespace';
import EnvironmentBase from "./environment-base.js";
import { splitArgsFromString as splitArgumentsFromString } from "../util/args.js";
import { defaults, pick } from "../util/object.js";
class Environment extends EnvironmentBase {
    constructor(options = {}, adapterCompat) {
        if (adapterCompat) {
            options.adapter = adapterCompat;
        }
        super(options);
        this.loadSharedOptions(this.options);
        if (this.sharedOptions.skipLocalCache === undefined) {
            this.sharedOptions.skipLocalCache = true;
        }
    }
    /**
     * Load options passed to the Generator that should be used by the Environment.
     *
     * @param {Object} options
     */
    loadEnvironmentOptions(options) {
        const environmentOptions = pick(options, ['skipInstall', 'nodePackageManager']);
        defaults(this.options, environmentOptions);
        return environmentOptions;
    }
    /**
     * Load options passed to the Environment that should be forwarded to the Generator.
     *
     * @param {Object} options
     */
    loadSharedOptions(options) {
        const optionsToShare = pick(options, [
            'skipInstall',
            'forceInstall',
            'skipCache',
            'skipLocalCache',
            'skipParseOptions',
            'localConfigOnly',
            'askAnswered',
        ]);
        Object.assign(this.sharedOptions, optionsToShare);
        return optionsToShare;
    }
    /**
     * @protected
     * Returns the list of registered namespace.
     * @return {Array}
     */
    namespaces() {
        return this.store.namespaces();
    }
    /**
     * @protected
     * Returns stored generators meta
     * @return {Object}
     */
    getGeneratorsMeta() {
        return this.store.getGeneratorsMeta({ env: this.asEnvironment() });
    }
    /**
     * @protected
     * Get registered generators names
     *
     * @return {Array}
     */
    getGeneratorNames() {
        return [...new Set(Object.keys(this.getGeneratorsMeta()).map(namespace => toNamespace(namespace)?.packageNamespace))];
    }
    /**
     * Get last added path for a namespace
     *
     * @param  {String} - namespace
     * @return {String} - path of the package
     */
    getPackagePath(namespace) {
        if (namespace.includes(':')) {
            const generator = this.getGeneratorMeta(namespace);
            return generator?.packagePath;
        }
        const packagePaths = this.getPackagePaths(namespace) || [];
        return packagePaths[0];
    }
    /**
     * Get paths for a namespace
     *
     * @param - namespace
     * @return array of paths.
     */
    getPackagePaths(namespace) {
        return (this.store.getPackagesPaths()[namespace] || this.store.getPackagesPaths()[requireNamespace(this.alias(namespace)).packageNamespace]);
    }
    /**
     * Tries to locate and run a specific generator. The lookup is done depending
     * on the provided arguments, options and the list of registered generators.
     *
     * When the environment was unable to resolve a generator, an error is raised.
     */
    async run(arguments_, options = {}) {
        arguments_ = Array.isArray(arguments_) ? arguments_ : splitArgumentsFromString(arguments_);
        let name = arguments_.shift();
        if (!name) {
            throw new Error('Must provide at least one argument, the generator namespace to invoke.');
        }
        if (name.startsWith('.')) {
            name = resolve(name);
        }
        this.loadEnvironmentOptions(options);
        const generator = await this.create(name, {
            generatorArgs: arguments_,
            generatorOptions: options,
        });
        if (options.help) {
            console.log(generator.help());
            return;
        }
        return this.runGenerator(generator);
    }
}
export default Environment;
